import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * GET /api/admin/reports, the reports queue (HOA-127 task 5.6, Req 3.1, 3.2,
 * 3.8). The session is mocked and the real route helpers run, so the 401 and
 * 403 come from the actual admin guard. Ordering itself is SQL and is proven
 * in `content-report.integration.test.ts`.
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

const mockListForAdmin = vi.fn();
const mockCountOpen = vi.fn();
vi.mock("@/dal", () => ({
  contentReportDAL: {
    listForAdmin: (...a: unknown[]) => mockListForAdmin(...a),
    countOpen: (...a: unknown[]) => mockCountOpen(...a),
  },
}));

import { GET } from "../route";

const CURSOR = "5f0c7a52-3b1e-4c8e-9a51-2a1d6f0e9b21";
const OLDEST = new Date("2026-11-29T08:00:00.000Z");

const ITEM = {
  id: "8d2f4a61-0e3b-4f7a-b1c2-9e8d7f6a5b4c",
  targetType: "listing",
  targetId: "0b1c2d3e-4f50-4617-8899-aabbccddeeff",
  reason: "spam_scam",
  status: "open",
  outcome: null,
  reporterId: "user-r",
  reportedUserId: "user-o",
  createdAt: OLDEST,
  resolvedAt: null,
  openReportsOnTarget: 2,
};

const get = (query = "") =>
  GET(new NextRequest(`http://localhost:3000/api/admin/reports${query}`));

describe("GET /api/admin/reports", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAuth.mockResolvedValue({ id: "admin-1", userType: "admin" });
    mockListForAdmin.mockResolvedValue({ items: [ITEM], nextCursor: CURSOR });
    mockCountOpen.mockResolvedValue({ count: 7, oldestCreatedAt: OLDEST });
  });

  it("is a 401 without a session", async () => {
    mockRequireAuth.mockRejectedValue(new Error("Authentication required"));

    const res = await get();

    expect(res.status).toBe(401);
    expect(mockListForAdmin).not.toHaveBeenCalled();
  });

  it("is a 403 for a member who isn't an admin, and reads nothing (Req 3.1)", async () => {
    mockRequireAuth.mockResolvedValue({ id: "user-1", userType: "standard" });

    const res = await get();

    expect(res.status).toBe(403);
    expect(mockListForAdmin).not.toHaveBeenCalled();
    expect(mockCountOpen).not.toHaveBeenCalled();
  });

  it("returns the page, the next cursor and the open summary (Req 3.2, 3.8)", async () => {
    const res = await get();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      reports: [{ ...ITEM, createdAt: OLDEST.toISOString() }],
      nextCursor: CURSOR,
      summary: { openCount: 7, oldestOpenAt: OLDEST.toISOString() },
    });
    // No status: open reports first, then resolved, in one queue.
    expect(mockListForAdmin).toHaveBeenCalledWith({});
  });

  it("reports no oldest age when nothing is open", async () => {
    mockCountOpen.mockResolvedValue({ count: 0, oldestCreatedAt: null });

    const body = await (await get()).json();

    expect(body.summary).toEqual({ openCount: 0, oldestOpenAt: null });
  });

  it("passes the status, target type, cursor and page size filters through", async () => {
    await get(
      `?status=resolved&targetType=service_listing&cursor=${CURSOR}&limit=25`,
    );

    expect(mockListForAdmin).toHaveBeenCalledWith({
      status: "resolved",
      targetType: "service_listing",
      cursor: CURSOR,
      limit: 25,
    });
  });

  it.each([
    ["status", "?status=pending"],
    ["targetType", "?targetType=message"],
    ["cursor", "?cursor=not-a-report-id"],
    ["cursor", "?cursor=1' OR '1'='1"],
    ["limit", "?limit=0"],
    ["limit", "?limit=101"],
  ])("is a 400 naming %s for %s, and reads nothing", async (field, query) => {
    const res = await get(query);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ details: { field } });
    expect(mockListForAdmin).not.toHaveBeenCalled();
  });
});
