import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * GET /api/reviews with the DAL mocked (HOA-127 task 3.4). The profile mode
 * (`?revieweeId=`) is part of the profile surface, so a block either way or a
 * suspended person gets the profile's 404. The booking mode never consults
 * blocks (Req 7.8). Proven against real Postgres, with Req 5.4, in
 * `src/features/safety/__tests__/detail-endpoints.integration.test.ts`.
 *
 * Requirements: 5.1, 7.2, 7.8
 */

const mockGetCurrentUser = vi.fn();
vi.mock("@/features/auth/utils/session", () => ({
  getCurrentUser: () => mockGetCurrentUser(),
  getCurrentUserId: async () => (await mockGetCurrentUser())?.id ?? null,
  getAuthenticatedUser: async () => {
    const user = await mockGetCurrentUser();
    return user ? { user, userId: user.id, isAdmin: false } : null;
  },
}));

vi.mock("@/lib/api/with-request-logging", () => ({
  withRequestLogging: (handler: unknown) => handler,
}));

const mockGetPairState = vi.fn();
vi.mock("@/dal", () => ({
  userBlockDAL: {
    getPairState: (...a: unknown[]) => mockGetPairState(...a),
  },
}));

const mockGetUserReviews = vi.fn();
const mockGetBookingReviews = vi.fn();
const mockGetReviewStatus = vi.fn();
vi.mock("@/features/reviews/services/blind-review-service", () => ({
  BlindReviewService: {
    getUserReviews: (...a: unknown[]) => mockGetUserReviews(...a),
    getBookingReviews: (...a: unknown[]) => mockGetBookingReviews(...a),
    getReviewStatus: (...a: unknown[]) => mockGetReviewStatus(...a),
  },
}));

import { GET } from "../route";

const REACHABLE = {
  otherStatus: "active",
  blockedByViewer: false,
  blockedByOther: false,
};

type PairState = Partial<typeof REACHABLE>;

const BLOCKED_STATES: [string, PairState][] = [
  ["the viewer blocked the person", { blockedByViewer: true }],
  ["the person blocked the viewer", { blockedByOther: true }],
  ["both blocked each other", { blockedByViewer: true, blockedByOther: true }],
];

const USER_REVIEWS = {
  reviews: { data: [{ id: "review-1" }], total: 1 },
  aggregate: { averageRating: 5, totalReviews: 1 },
};

const req = (query: string) =>
  new NextRequest(`http://localhost/api/reviews?${query}`);

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentUser.mockResolvedValue({
    id: "viewer-1",
    status: "active",
    emailVerified: true,
  });
  mockGetPairState.mockResolvedValue(REACHABLE);
  mockGetUserReviews.mockResolvedValue(USER_REVIEWS);
  mockGetBookingReviews.mockResolvedValue([{ id: "review-1" }]);
  mockGetReviewStatus.mockResolvedValue({
    hasReviewed: true,
    canReview: false,
    reviewWindowEndAt: null,
  });
});

describe("GET /api/reviews?revieweeId=", () => {
  it("returns the person's reviews when nothing hides them", async () => {
    const res = await GET(req("revieweeId=person-1"));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(USER_REVIEWS);
    expect(mockGetPairState).toHaveBeenCalledWith("viewer-1", "person-1");
  });

  it.each<[string, PairState]>([
    ...BLOCKED_STATES,
    ["the person is suspended", { otherStatus: "suspended" }],
  ])("returns the profile's 404 when %s", async (_label, state) => {
    mockGetPairState.mockResolvedValue({ ...REACHABLE, ...state });

    const res = await GET(req("revieweeId=person-1"));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "User not found" });
    expect(mockGetUserReviews).not.toHaveBeenCalled();
  });

  it("returns the same 404 for a person who does not exist", async () => {
    mockGetPairState.mockResolvedValue(null);

    const res = await GET(req("revieweeId=person-1"));

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "User not found" });
  });

  it("shows a person their own reviews without a block lookup", async () => {
    const res = await GET(req("revieweeId=viewer-1"));

    expect(res.status).toBe(200);
    expect(mockGetPairState).not.toHaveBeenCalled();
  });
});

describe("GET /api/reviews?serviceBookingId= (Req 7.8)", () => {
  it.each(BLOCKED_STATES)(
    "still returns the booking's reviews when %s",
    async (_label, state) => {
      mockGetPairState.mockResolvedValue({ ...REACHABLE, ...state });

      const res = await GET(req("serviceBookingId=booking-1"));

      expect(res.status).toBe(200);
      expect((await res.json()).reviews).toEqual([{ id: "review-1" }]);
      expect(mockGetPairState).not.toHaveBeenCalled();
    },
  );
});
