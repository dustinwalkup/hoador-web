import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The new-need fan-out skips anyone with a block with the poster, in either
 * direction (HOA-127 task 3.3, Req 7.7), against a REAL Postgres: the in-app
 * `INSERT … SELECT` and the push-target join both filter in SQL, so a mocked
 * database would pass whatever they say. An unblocked neighbor still gets both.
 *
 * Expo is mocked; every database statement is real.
 */

// Held, not run, so a test runs the fan-out exactly when it wants to.
let pendingAfter: (() => Promise<void>) | undefined;
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (fn: () => Promise<void>) => {
    pendingAfter = fn;
  },
}));

const mockSendPushNotificationsAsync = vi.fn();
vi.mock("expo-server-sdk", () => ({
  Expo: class {
    chunkPushNotifications(messages: unknown[]) {
      return [messages];
    }
    sendPushNotificationsAsync(chunk: { to: string }[]) {
      return mockSendPushNotificationsAsync(chunk);
    }
  },
}));

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import {
  neighborhoodNeedsDAL,
  notificationsDAL,
  pushSubscriptionDAL,
} from "@/dal";
import { createNeed } from "@/features/neighborhood-needs/services/neighborhood-needs-service";
import {
  BLOCKED_DIRECTIONS,
  blockScenario,
  createListing,
  createServiceListing,
} from "@/test/integration/factories";

const { listingCategories, notifications, pushSubscriptions } = schema;

/** An active native push subscription for `userId`. */
async function nativeSub(userId: string) {
  const token = `ExponentPushToken[${userId}]`;
  const [row] = await db
    .insert(pushSubscriptions)
    .values({ userId, endpoint: token, platform: "ios", token })
    .returning();
  return row;
}

/**
 * O posts; V is the neighbor a block may sit between; X is the unblocked
 * control. V and X have a push subscription (Needs push is on by default).
 */
async function scenario() {
  const s = await blockScenario();
  const vSub = await nativeSub(s.v.id);
  const xSub = await nativeSub(s.x.id);

  const fanOutParams = {
    communityId: s.community.id,
    excludeUserId: s.o.id,
    posterId: s.o.id,
  };
  const inAppRecipients = async () => {
    await notificationsDAL.bulkCreateForVisibleCommunity({
      ...fanOutParams,
      type: "neighborhood_need_created",
      title: "New need",
      message: "A neighbor posted a need",
      data: {},
    });
    const rows = await db.select().from(notifications);
    return rows.map((r) => r.userId).sort();
  };
  const pushTargets = async () =>
    (
      await pushSubscriptionDAL.getPushTargetsInCommunity({
        ...fanOutParams,
        category: "neighborhood_needs",
      })
    )
      .map((t) => t.id)
      .sort();

  return { ...s, vSub, xSub, inAppRecipients, pushTargets };
}

const sorted = (...ids: string[]) => [...ids].sort();

beforeEach(() => {
  vi.clearAllMocks();
  pendingAfter = undefined;
  mockSendPushNotificationsAsync.mockImplementation(
    async (chunk: { to: string }[]) =>
      chunk.map((m) => ({ status: "ok", id: `ticket-${m.to}` })),
  );
});

describe("notificationsDAL.bulkCreateForVisibleCommunity: blocks (real DB)", () => {
  it("writes a row for every neighbor with no block", async () => {
    const s = await scenario();

    expect(await s.inAppRecipients()).toEqual(sorted(s.v.id, s.x.id));
  });

  it.each(BLOCKED_DIRECTIONS)(
    "skips the neighbor when %s, and still writes the control's row",
    async (direction) => {
      const s = await scenario();
      await s.setDirection(direction);

      expect(await s.inAppRecipients()).toEqual([s.x.id]);
    },
  );
});

describe("pushSubscriptionDAL.getPushTargetsInCommunity: blocks (real DB)", () => {
  it("returns every neighbor's device with no block", async () => {
    const s = await scenario();

    expect(await s.pushTargets()).toEqual(sorted(s.vSub.id, s.xSub.id));
  });

  it.each(BLOCKED_DIRECTIONS)(
    "skips the neighbor's device when %s, and still returns the control's",
    async (direction) => {
      const s = await scenario();
      await s.setDirection(direction);

      expect(await s.pushTargets()).toEqual([s.xSub.id]);
    },
  );
});

describe("createNeed fan-out: blocks (real DB)", () => {
  it.each(BLOCKED_DIRECTIONS)(
    "when %s, the blocked neighbor gets neither an in-app row nor a push; the unblocked one gets both",
    async (direction) => {
      const s = await scenario();
      await s.setDirection(direction);
      const [category] = await db
        .insert(listingCategories)
        .values({ name: `Tools ${s.o.id}` })
        .returning();

      await createNeed(s.o.id, {
        type: "rental",
        categoryId: category.id,
        title: "Need a ladder",
        description: "For the gutters",
      });
      await pendingAfter?.();

      const inApp = await db.select().from(notifications);
      expect(inApp.map((r) => r.userId)).toEqual([s.x.id]);
      expect(mockSendPushNotificationsAsync).toHaveBeenCalledTimes(1);
      expect(
        mockSendPushNotificationsAsync.mock.calls[0][0].map(
          (m: { to: string }) => m.to,
        ),
      ).toEqual([`ExponentPushToken[${s.x.id}]`]);
    },
  );
});

describe("neighborhoodNeedsDAL.getListingOwnerId (real DB)", () => {
  it("returns a rental listing's owner and a service listing's provider", async () => {
    const s = await scenario();
    const listing = await createListing(s.o.id, {
      communityId: s.community.id,
    });
    const service = await createServiceListing(s.x.id, {
      communityId: s.community.id,
    });

    expect(
      await neighborhoodNeedsDAL.getListingOwnerId("rental", listing.id),
    ).toBe(s.o.id);
    expect(
      await neighborhoodNeedsDAL.getListingOwnerId("service", service.id),
    ).toBe(s.x.id);
  });

  it("returns null for a listing that is gone, or of the other type", async () => {
    const s = await scenario();
    const listing = await createListing(s.o.id, {
      communityId: s.community.id,
    });

    expect(
      await neighborhoodNeedsDAL.getListingOwnerId(
        "rental",
        "00000000-0000-4000-8000-000000000000",
      ),
    ).toBeNull();
    expect(
      await neighborhoodNeedsDAL.getListingOwnerId("service", listing.id),
    ).toBeNull();
  });
});
