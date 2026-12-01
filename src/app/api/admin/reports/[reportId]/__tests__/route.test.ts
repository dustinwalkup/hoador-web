import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * GET /api/admin/reports/[reportId], the report detail (HOA-127 task 5.6,
 * Req 3.4). The session is mocked and the real route helpers run. The target's
 * current state comes from `getTargetState`, which reads by id with no viewer
 * filters (D-CS-13, proven in `report-target-state.integration.test.ts`).
 * Snapshots and notes are returned here and only on admin routes (NFR 3).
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

const mockGetForAdmin = vi.fn();
const mockGetTargetState = vi.fn();
vi.mock("@/dal", () => ({
  contentReportDAL: {
    getForAdmin: (...a: unknown[]) => mockGetForAdmin(...a),
    getTargetState: (...a: unknown[]) => mockGetTargetState(...a),
  },
}));

import { GET } from "../route";

const REPORT_ID = "8d2f4a61-0e3b-4f7a-b1c2-9e8d7f6a5b4c";
const TARGET_ID = "0b1c2d3e-4f50-4617-8899-aabbccddeeff";
const CREATED = new Date("2026-11-29T08:00:00.000Z");

const REPORT = {
  id: REPORT_ID,
  reporterId: "user-r",
  targetType: "listing",
  targetId: TARGET_ID,
  reportedUserId: "user-o",
  reason: "other",
  note: "Asked me to pay outside the app",
  snapshot: {
    targetType: "listing",
    title: "Pressure washer",
    description: "Cash only",
    imageUrls: [],
  },
  status: "open",
  outcome: null,
  removalReason: null,
  adminNote: null,
  resolvedBy: null,
  resolvedAt: null,
  createdAt: CREATED,
};

const DETAIL = {
  report: REPORT,
  otherReports: [
    {
      ...REPORT,
      id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
      reporterId: "user-r2",
      reason: "spam_scam",
      note: null,
      snapshot: undefined,
      status: "resolved",
      outcome: "dismissed",
    },
  ],
  reporter: { id: "user-r", name: "Rae Reporter", reportsFiled: 3 },
  reportedUser: {
    id: "user-o",
    name: "Owen Owner",
    status: "active",
    userType: "standard",
    reportsAgainst: 4,
  },
};

const CURRENT = {
  exists: true,
  moderationState: "approved",
  ownerId: "user-o",
  title: "Pressure washer",
  text: "Cash only, no app",
  rating: null,
  photoUrl: null,
};

const get = (reportId: string) =>
  GET(
    new NextRequest(
      `http://localhost:3000/api/admin/reports/${encodeURIComponent(reportId)}`,
    ),
    { params: Promise.resolve({ reportId }) },
  );

describe("GET /api/admin/reports/[reportId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAuth.mockResolvedValue({ id: "admin-1", userType: "admin" });
    mockGetForAdmin.mockResolvedValue(DETAIL);
    mockGetTargetState.mockResolvedValue(CURRENT);
  });

  it("is a 403 for a member who isn't an admin, and reads nothing (Req 3.1, NFR 3)", async () => {
    mockRequireAuth.mockResolvedValue({ id: "user-1", userType: "standard" });

    const res = await get(REPORT_ID);

    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toContain("outside the app");
    expect(mockGetForAdmin).not.toHaveBeenCalled();
  });

  it("returns the report with its snapshot and note, the other reports, the current state and both people's counts (Req 3.4)", async () => {
    const res = await get(REPORT_ID);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      report: { ...REPORT, createdAt: CREATED.toISOString() },
      otherReports: [
        expect.objectContaining({
          reporterId: "user-r2",
          outcome: "dismissed",
        }),
      ],
      currentState: CURRENT,
      reporter: { id: "user-r", name: "Rae Reporter", reportsFiled: 3 },
      reportedUser: {
        id: "user-o",
        name: "Owen Owner",
        status: "active",
        userType: "standard",
        reportsAgainst: 4,
      },
    });
    expect(mockGetForAdmin).toHaveBeenCalledWith(REPORT_ID);
    expect(mockGetTargetState).toHaveBeenCalledWith("listing", TARGET_ID);
  });

  it("shows a target that is gone as not existing", async () => {
    mockGetTargetState.mockResolvedValue({ ...CURRENT, exists: false });

    const body = await (await get(REPORT_ID)).json();

    expect(body.currentState.exists).toBe(false);
  });

  it("is a 404 for a report that doesn't exist", async () => {
    mockGetForAdmin.mockResolvedValue(null);

    const res = await get(REPORT_ID);

    expect(res.status).toBe(404);
    expect(mockGetTargetState).not.toHaveBeenCalled();
  });

  it.each(["not-a-uuid", "1' OR '1'='1"])(
    "is a 404 for a report id that can't exist (%s), without a query",
    async (reportId) => {
      const res = await get(reportId);

      expect(res.status).toBe(404);
      expect(mockGetForAdmin).not.toHaveBeenCalled();
    },
  );
});
