import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockGetVisibleCommunityIds = vi.fn();
const mockAreMutuallyVisible = vi.fn();
const mockFindByProvider = vi.fn();
const mockGetUserById = vi.fn();
const mockGetAggregate = vi.fn();
const mockFindReleasedByReviewee = vi.fn();
const mockGetPrimaryMembershipForUser = vi.fn();
const mockGetPairState = vi.fn();

vi.mock("@/dal", () => ({
  userBlockDAL: {
    getPairState: (...args: unknown[]) => mockGetPairState(...args),
  },
  communityDAL: {
    getVisibleCommunityIds: (...args: unknown[]) =>
      mockGetVisibleCommunityIds(...args),
    areMutuallyVisible: (...args: unknown[]) => mockAreMutuallyVisible(...args),
    getPrimaryMembershipForUser: (...args: unknown[]) =>
      mockGetPrimaryMembershipForUser(...args),
  },
  serviceListingDAL: {
    findByProvider: (...args: unknown[]) => mockFindByProvider(...args),
  },
  userDAL: {
    getUserById: (...args: unknown[]) => mockGetUserById(...args),
  },
  blindReviewDAL: {
    getAggregate: (...args: unknown[]) => mockGetAggregate(...args),
    findReleasedByReviewee: (...args: unknown[]) =>
      mockFindReleasedByReviewee(...args),
  },
}));

vi.mock("@/lib/api/with-request-logging", () => ({
  withRequestLogging: (handler: unknown) => handler,
}));

vi.mock("@walkup/walkup-utils", () => ({
  tryCatch: async <T>(promise: Promise<T>) => {
    try {
      const data = await promise;
      return { data, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },
}));

vi.mock("@/lib/api/route-helpers", () => ({
  // Like the real one for a `DALError`: its status, its message.
  handleApiError: (err: unknown) => {
    const msg = err instanceof Error ? err.message : "Internal error";
    const status = (err as { statusCode?: number })?.statusCode ?? 500;
    return new Response(JSON.stringify({ error: msg }), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  },
  requireAuthResponse: vi.fn(),
  getCurrentUserId: vi.fn(),
  parseFormData: vi.fn(),
}));

import { GET } from "../route";

const reqFor = (userId = "provider-1") =>
  new NextRequest(`http://localhost:3000/api/services/providers/${userId}`);
const paramsFor = (userId = "provider-1") => ({
  params: Promise.resolve({ userId }),
});

/** `userBlockDAL.getPairState` for the person: no block, not suspended. */
const REACHABLE = {
  otherStatus: "active",
  blockedByViewer: false,
  blockedByOther: false,
};

const profileUser = {
  id: "provider-1",
  firstName: "Pat",
  lastName: "Provider",
  profileImageUrl: null,
  createdAt: new Date("2024-01-01"),
  bio: "hi",
};

const listingIn = (id: string, communityId: string) => ({
  id,
  providerId: "provider-1",
  communityId,
  title: id,
  status: "active" as const,
});

describe("GET /api/services/providers/[userId]", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { requireAuthResponse, getCurrentUserId } =
      await import("@/lib/api/route-helpers");
    vi.mocked(requireAuthResponse).mockResolvedValue(null);
    vi.mocked(getCurrentUserId).mockResolvedValue("viewer-1");
    mockGetUserById.mockResolvedValue(profileUser);
    mockGetAggregate.mockResolvedValue({ averageRating: 0, totalReviews: 0 });
    mockFindReleasedByReviewee.mockResolvedValue({ data: [] });
    mockGetPrimaryMembershipForUser.mockResolvedValue(null);
    mockGetPairState.mockResolvedValue(REACHABLE);
    mockAreMutuallyVisible.mockResolvedValue(true);
    mockFindByProvider.mockResolvedValue([
      listingIn("l-shared", "comm-shared"),
      listingIn("l-private", "comm-provider-only"),
      { ...listingIn("l-inactive", "comm-shared"), status: "inactive" },
    ]);
    // viewer is visible in comm-shared + comm-viewer-only; provider in comm-shared + comm-provider-only
    mockGetVisibleCommunityIds.mockImplementation(async (userId: string) =>
      userId === "viewer-1"
        ? ["comm-shared", "comm-viewer-only"]
        : ["comm-shared", "comm-provider-only"],
    );
  });

  it("returns 401 when requireAuthResponse blocks", async () => {
    const { requireAuthResponse } = await import("@/lib/api/route-helpers");
    vi.mocked(requireAuthResponse).mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );

    const res = await GET(reqFor(), paramsFor());
    expect(res.status).toBe(401);
    expect(mockGetUserById).not.toHaveBeenCalled();
  });

  it("returns 403 when the viewer and provider share no community where both are visible", async () => {
    mockGetVisibleCommunityIds.mockImplementation(async (userId: string) =>
      userId === "viewer-1" ? ["comm-viewer-only"] : ["comm-provider-only"],
    );

    const res = await GET(reqFor(), paramsFor());
    expect(res.status).toBe(403);
    expect(mockGetUserById).not.toHaveBeenCalled();
  });

  // SETTINGS-004: they still share visible communities (the network), but one
  // has hidden the other's home community. 403 is what the app renders as
  // "You can't see this profile" (14.1.2); nothing about the person is read.
  it("returns 403 when the viewer and the person have hidden each other's communities", async () => {
    mockAreMutuallyVisible.mockResolvedValue(false);

    const res = await GET(reqFor(), paramsFor());
    expect(res.status).toBe(403);
    expect(mockAreMutuallyVisible).toHaveBeenCalledWith(
      "viewer-1",
      "provider-1",
    );
    expect(mockGetUserById).not.toHaveBeenCalled();
    expect(mockFindReleasedByReviewee).not.toHaveBeenCalled();
  });

  it("returns 404 when the target user does not exist", async () => {
    mockGetUserById.mockResolvedValue(null);

    const res = await GET(reqFor(), paramsFor());
    expect(res.status).toBe(404);
  });

  // HOA-127 Req 7.2 and 5.1, D-CS-11: a block either way, or a suspended
  // person, gets the body a missing person gets: 404, never the visibility
  // gate's 403, so it is checked first and nothing else is read. Proven
  // against real Postgres in `detail-endpoints.integration.test.ts`.
  it.each([
    ["the viewer blocked the person", { blockedByViewer: true }],
    ["the person blocked the viewer", { blockedByOther: true }],
    [
      "both blocked each other",
      { blockedByViewer: true, blockedByOther: true },
    ],
    ["the person is suspended", { otherStatus: "suspended" }],
  ])("returns 404 like a missing person when %s", async (_label, state) => {
    // The visibility gate would refuse too: the 404 must win.
    mockAreMutuallyVisible.mockResolvedValue(false);
    mockGetPairState.mockResolvedValue({ ...REACHABLE, ...state });

    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "User not found" });
    expect(mockGetPairState).toHaveBeenCalledWith("viewer-1", "provider-1");
    expect(mockGetVisibleCommunityIds).not.toHaveBeenCalled();
    expect(mockGetUserById).not.toHaveBeenCalled();
    expect(mockFindReleasedByReviewee).not.toHaveBeenCalled();
  });

  it("returns the same 404 for a person who does not exist at all", async () => {
    mockGetPairState.mockResolvedValue(null);

    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "User not found" });
  });

  it("returns the profile with active listings scoped to the shared visible communities", async () => {
    const res = await GET(reqFor(), paramsFor());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.user.id).toBe("provider-1");
    expect(body.activeListings.map((l: { id: string }) => l.id)).toEqual([
      "l-shared",
    ]);
  });

  // Mobile Req 6.2.3 requires the provider profile to show a bio. `profile` was
  // hard-coded `null` here, so the bio this route's own PATCH writes could not
  // be read back by anyone.
  it("returns the provider's bio", async () => {
    const res = await GET(reqFor(), paramsFor());
    const body = await res.json();

    expect(body.profile).toEqual({ bio: "hi" });
  });

  it("returns bio: null (not a dropped field) when the provider has no bio", async () => {
    mockGetUserById.mockResolvedValue({ ...profileUser, bio: null });

    const res = await GET(reqFor(), paramsFor());
    const body = await res.json();

    expect(body.profile).toEqual({ bio: null });
  });

  // Mobile P-E14-3: the public profile's community badge.
  describe("community", () => {
    const membership = (verificationStatus: string) => ({
      membership: {
        id: "m-1",
        userId: "provider-1",
        communityId: "comm-home",
        isPrimary: true,
        verificationStatus,
      },
      community: {
        id: "comm-home",
        name: "Foxcroft",
        joinCode: "SECRET-CODE",
        address: "1 Home St",
      },
    });

    it("returns the home community's name and a verified flag", async () => {
      mockGetPrimaryMembershipForUser.mockResolvedValue(membership("verified"));

      const res = await GET(reqFor(), paramsFor());
      const body = await res.json();

      expect(mockGetPrimaryMembershipForUser).toHaveBeenCalledWith(
        "provider-1",
      );
      expect(body.community).toEqual({ name: "Foxcroft", verified: true });
    });

    it.each(["pending", "denied"])(
      "reports a %s membership as not verified",
      async (status) => {
        mockGetPrimaryMembershipForUser.mockResolvedValue(membership(status));

        const res = await GET(reqFor(), paramsFor());
        const body = await res.json();

        expect(body.community).toEqual({ name: "Foxcroft", verified: false });
      },
    );

    it("returns community: null (not a dropped field) without a membership", async () => {
      const res = await GET(reqFor(), paramsFor());
      const body = await res.json();

      expect(body).toHaveProperty("community", null);
    });

    it("never serializes the community's id, join code or address", async () => {
      mockGetPrimaryMembershipForUser.mockResolvedValue(membership("verified"));

      const res = await GET(reqFor(), paramsFor());
      const raw = await res.text();

      expect(raw).not.toContain("SECRET-CODE");
      expect(raw).not.toContain("1 Home St");
      expect(raw).not.toContain("comm-home");
    });

    it("is not read for a viewer the visibility gate refuses", async () => {
      mockGetVisibleCommunityIds.mockImplementation(async (userId: string) =>
        userId === "viewer-1" ? ["comm-viewer-only"] : ["comm-provider-only"],
      );

      const res = await GET(reqFor(), paramsFor());

      expect(res.status).toBe(403);
      expect(mockGetPrimaryMembershipForUser).not.toHaveBeenCalled();
    });
  });

  it("returns all active listings (no community filter) when the viewer is the provider", async () => {
    const { getCurrentUserId } = await import("@/lib/api/route-helpers");
    vi.mocked(getCurrentUserId).mockResolvedValue("provider-1");

    const res = await GET(reqFor(), paramsFor());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.activeListings.map((l: { id: string }) => l.id)).toEqual([
      "l-shared",
      "l-private",
    ]);
    expect(mockGetVisibleCommunityIds).not.toHaveBeenCalled();
    expect(mockGetPairState).not.toHaveBeenCalled();
  });
});
