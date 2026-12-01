import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * The detail endpoints against a REAL Postgres (HOA-127 task 3.4): a blocked
 * or suspended owner's listing, service listing, need, profile and reviews
 * respond exactly as a missing item does, in both block directions, while the
 * owner still sees their own items and reviews stay put (Req 5.4, 7.8).
 *
 * The real route handlers run end to end, `handleApiError` included, so "the
 * same body as a missing item" is checked on the real response. Only the
 * session (who is asking) and the request logger are mocked.
 *
 * Requirements: 5.1, 5.4, 7.2, 7.8; D-CS-11
 */

type SessionUser = { id: string; status: string; emailVerified: boolean };
let currentUser: SessionUser | null = null;

vi.mock("@/features/auth/utils/session", () => ({
  getCurrentUser: async () => currentUser,
  getCurrentUserId: async () => currentUser?.id ?? null,
  requireAuth: async () => currentUser,
  getAuthenticatedUser: async () =>
    currentUser
      ? { user: currentUser, userId: currentUser.id, isAdmin: false }
      : null,
}));

vi.mock("@/lib/api/with-request-logging", () => ({
  withRequestLogging: (handler: unknown) => handler,
}));

import { NotFoundError } from "@/dal/errors";
import {
  BLOCKED_DIRECTIONS,
  blockScenario,
  createBlindReview,
  createListing,
  createNeed,
  createServiceBooking,
  createServiceListing,
  suspend,
} from "@/test/integration/factories";
import { GET as getListing } from "@/app/api/listings/[listingId]/route";
import { GET as getServiceListing } from "@/app/api/services/listings/[id]/route";
import { GET as getNeed } from "@/app/api/needs/[id]/route";
import { GET as getProvider } from "@/app/api/services/providers/[userId]/route";
import { GET as getReviews } from "@/app/api/reviews/route";

const as = (userId: string) => {
  currentUser = { id: userId, status: "active", emailVerified: true };
};

const req = (path: string) => new NextRequest(`http://localhost${path}`);

async function respond(res: Response) {
  return { status: res.status, body: await res.json() };
}

/**
 * One endpoint: how to seed O's item, fetch it, and what a missing item's 404
 * body looks like at a given id (the response a blocked viewer must get).
 */
interface Endpoint {
  name: string;
  seed: (s: Awaited<ReturnType<typeof blockScenario>>) => Promise<string>;
  fetch: (id: string) => Promise<Response>;
  /** An id that names nothing: a uuid for content, a user id for profiles. */
  missingId: () => string;
  missingBody: (id: string) => { error: string };
}

const missingUuid = () => randomUUID();
const missingUserId = () => `user-missing-${randomUUID().slice(0, 8)}`;

const ENDPOINTS: Endpoint[] = [
  {
    name: "GET /api/listings/[listingId]",
    seed: async (s) =>
      (await createListing(s.o.id, { communityId: s.community.id })).id,
    fetch: (id) =>
      getListing(req(`/api/listings/${id}`), {
        params: Promise.resolve({ listingId: id }),
      }),
    missingId: missingUuid,
    missingBody: (id) => ({ error: new NotFoundError("listing", id).message }),
  },
  {
    name: "GET /api/services/listings/[id]",
    seed: async (s) =>
      (await createServiceListing(s.o.id, { communityId: s.community.id })).id,
    fetch: (id) =>
      getServiceListing(req(`/api/services/listings/${id}`), {
        params: Promise.resolve({ id }),
      }),
    missingId: missingUuid,
    missingBody: () => ({ error: "Listing not found" }),
  },
  {
    name: "GET /api/needs/[id]",
    seed: async (s) =>
      (await createNeed(s.o.id, { communityId: s.community.id })).id,
    fetch: (id) =>
      getNeed(req(`/api/needs/${id}`), { params: Promise.resolve({ id }) }),
    missingId: missingUuid,
    missingBody: () => ({ error: "Not found" }),
  },
  {
    // The profile: 404, never the visibility gate's 403 (D-CS-11).
    name: "GET /api/services/providers/[userId]",
    seed: async (s) => s.o.id,
    fetch: (userId) =>
      getProvider(req(`/api/services/providers/${userId}`), {
        params: Promise.resolve({ userId }),
      }),
    missingId: missingUserId,
    missingBody: () => ({ error: "User not found" }),
  },
  {
    name: "GET /api/reviews?revieweeId=",
    seed: async (s) => s.o.id,
    fetch: (userId) => getReviews(req(`/api/reviews?revieweeId=${userId}`)),
    missingId: missingUserId,
    missingBody: () => ({ error: "User not found" }),
  },
];

beforeEach(() => {
  currentUser = null;
});

describe.each(ENDPOINTS)("$name (real DB)", (endpoint) => {
  it("shows O's item to V with no block, and a missing id gets the not-found body", async () => {
    const s = await blockScenario();
    const id = await endpoint.seed(s);
    as(s.v.id);

    expect((await endpoint.fetch(id)).status).toBe(200);

    const missingId = endpoint.missingId();
    expect(await respond(await endpoint.fetch(missingId))).toEqual({
      status: 404,
      body: endpoint.missingBody(missingId),
    });
  });

  // Req 7.2: in both directions, the item looks exactly like a missing one.
  it.each(BLOCKED_DIRECTIONS)(
    "404s with the missing-item body when the block is %s",
    async (direction) => {
      const s = await blockScenario();
      const id = await endpoint.seed(s);
      await s.setDirection(direction);

      as(s.v.id);
      expect(await respond(await endpoint.fetch(id))).toEqual({
        status: 404,
        body: endpoint.missingBody(id),
      });

      // X has no block with O and still sees it.
      as(s.x.id);
      expect((await endpoint.fetch(id)).status).toBe(200);
    },
  );

  // Req 5.1: a suspended owner's item is gone for everyone else.
  it("404s with the missing-item body for every viewer while O is suspended", async () => {
    const s = await blockScenario();
    const id = await endpoint.seed(s);
    await suspend(s.o.id);

    for (const viewer of [s.v, s.x]) {
      as(viewer.id);
      expect(await respond(await endpoint.fetch(id))).toEqual({
        status: 404,
        body: endpoint.missingBody(id),
      });
    }
  });

  it("still shows O their own item when blocks exist both ways", async () => {
    const s = await blockScenario();
    const id = await endpoint.seed(s);
    await s.setDirection("both");

    as(s.o.id);
    expect((await endpoint.fetch(id)).status).toBe(200);
  });

  // Req 8.2: unblocking ends the effect immediately.
  it("shows the item again once the block is removed", async () => {
    const s = await blockScenario();
    const id = await endpoint.seed(s);
    await s.setDirection("v_blocks_o");
    as(s.v.id);
    expect((await endpoint.fetch(id)).status).toBe(404);

    await s.setDirection("none");

    expect((await endpoint.fetch(id)).status).toBe(200);
  });
});

describe("reviews and blocks (real DB)", () => {
  // Req 5.4: suspension hides the suspended user's own profile and content,
  // not the reviews they wrote about other people.
  it("keeps a review a suspended user wrote on its reviewee's profile", async () => {
    const s = await blockScenario();
    const review = await createBlindReview({
      reviewerId: s.o.id,
      revieweeId: s.x.id,
      comment: "Great neighbor",
    });
    await suspend(s.o.id);
    as(s.v.id);

    const reviews = await respond(
      await getReviews(req(`/api/reviews?revieweeId=${s.x.id}`)),
    );
    const profile = await respond(
      await getProvider(req(`/api/services/providers/${s.x.id}`), {
        params: Promise.resolve({ userId: s.x.id }),
      }),
    );

    expect(reviews.status).toBe(200);
    expect(reviews.body.reviews.data.map((r: { id: string }) => r.id)).toEqual([
      review.id,
    ]);
    expect(profile.status).toBe(200);
    expect(JSON.stringify(profile.body)).toContain(review.id);
  });

  // Req 7.8: a block changes nothing on the pair's own booking.
  it.each(BLOCKED_DIRECTIONS)(
    "still returns both reviews on the pair's booking when the block is %s",
    async (direction) => {
      const s = await blockScenario();
      const service = await createServiceListing(s.o.id, {
        communityId: s.community.id,
      });
      const booking = await createServiceBooking(service, s.v.id, {
        status: "completed",
        completedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      });
      const byV = await createBlindReview({
        reviewerId: s.v.id,
        revieweeId: s.o.id,
        serviceBookingId: booking.id,
      });
      const byO = await createBlindReview({
        reviewerId: s.o.id,
        revieweeId: s.v.id,
        serviceBookingId: booking.id,
      });
      await s.setDirection(direction);

      for (const viewer of [s.v, s.o]) {
        as(viewer.id);
        const res = await respond(
          await getReviews(req(`/api/reviews?serviceBookingId=${booking.id}`)),
        );

        expect(res.status).toBe(200);
        expect(
          res.body.reviews.map((r: { id: string }) => r.id).sort(),
        ).toEqual([byV.id, byO.id].sort());
      }
    },
  );
});
