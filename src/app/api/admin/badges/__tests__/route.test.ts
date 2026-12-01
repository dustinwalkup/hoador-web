import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * GET /api/admin/badges: the sidebar counts, now with open content reports
 * (HOA-127 task 5.6, Req 3.8). The session is mocked and the real route
 * helpers run.
 */

const mockRequireAuth = vi.fn();
vi.mock("@/features/auth/utils/session", () => ({
  requireAuth: (...a: unknown[]) => mockRequireAuth(...a),
  getCurrentUserId: vi.fn(),
  getCurrentUser: vi.fn(),
  getAuthenticatedUser: vi.fn(),
}));

vi.mock("@/lib/api/with-request-logging", () => ({
  withRequestLogging: (handler: unknown) => handler,
}));

const mockCountOpen = vi.fn();
vi.mock("@/dal", () => ({
  listingDAL: { countPendingReviews: vi.fn().mockResolvedValue(2) },
  serviceListingDAL: { countPendingApprovals: vi.fn().mockResolvedValue(3) },
  disputeDAL: { countPendingDisputes: vi.fn().mockResolvedValue(4) },
  contentReportDAL: { countOpen: (...a: unknown[]) => mockCountOpen(...a) },
}));

import { GET } from "../route";

const get = () =>
  GET(new NextRequest("http://localhost:3000/api/admin/badges"));

describe("GET /api/admin/badges", () => {
  beforeEach(() => {
    mockRequireAuth.mockResolvedValue({ id: "admin-1", userType: "admin" });
    mockCountOpen.mockResolvedValue({
      count: 5,
      oldestCreatedAt: new Date("2026-11-29T08:00:00.000Z"),
    });
  });

  it("is a 403 for a member who isn't an admin", async () => {
    mockRequireAuth.mockResolvedValue({ id: "user-1", userType: "standard" });

    const res = await get();

    expect(res.status).toBe(403);
  });

  it("adds the open report count to the other badges", async () => {
    const res = await get();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      pendingListingReviews: 2,
      pendingServiceReviews: 3,
      pendingDisputes: 4,
      openReports: 5,
    });
  });
});
