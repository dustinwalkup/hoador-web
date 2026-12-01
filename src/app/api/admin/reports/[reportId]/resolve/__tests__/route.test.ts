import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import {
  ForbiddenError,
  NotFoundError,
  ReportAlreadyResolvedError,
  ValidationError,
} from "@/dal/errors";

/**
 * POST /api/admin/reports/[reportId]/resolve (HOA-127 task 5.6, Req 3.5).
 * The session is mocked and the real route helpers run, so each status and
 * body below is what `handleApiError` really produces. What a resolution does
 * is `ContentReportService.resolve`'s job, tested with it.
 */

const mockRequireAuth = vi.fn();
const mockGetAuthenticatedUser = vi.fn();
vi.mock("@/features/auth/utils/session", () => ({
  requireAuth: (...a: unknown[]) => mockRequireAuth(...a),
  getAuthenticatedUser: (...a: unknown[]) => mockGetAuthenticatedUser(...a),
  getCurrentUserId: vi.fn(),
  getCurrentUser: vi.fn(),
}));

vi.mock("@/lib/api/with-request-logging", () => ({
  withRequestLogging: (handler: unknown) => handler,
}));

const mockResolve = vi.fn();
vi.mock("@/features/safety/services/content-report-service", () => ({
  ContentReportService: {
    resolve: (...a: unknown[]) => mockResolve(...a),
  },
}));

import { POST } from "../route";

const REPORT_ID = "8d2f4a61-0e3b-4f7a-b1c2-9e8d7f6a5b4c";
const REASON = "This listing breaks the community rules.";

function signedInAs(userType: "standard" | "admin" | "superadmin") {
  const user = {
    id: `${userType}-1`,
    userType,
    status: "active",
    emailVerified: true,
  };
  mockRequireAuth.mockResolvedValue(user);
  mockGetAuthenticatedUser.mockResolvedValue({
    user,
    userId: user.id,
    isAdmin: userType !== "standard",
  });
}

const post = (body: unknown, reportId = REPORT_ID) =>
  POST(
    new NextRequest(
      `http://localhost:3000/api/admin/reports/${encodeURIComponent(reportId)}/resolve`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      },
    ),
    { params: Promise.resolve({ reportId }) },
  );

describe("POST /api/admin/reports/[reportId]/resolve", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signedInAs("admin");
    mockResolve.mockResolvedValue({
      resolvedReportIds: [REPORT_ID, "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d"],
      outcome: "content_removed",
      contentRemoved: true,
      userSuspended: false,
    });
  });

  it("is a 401 without a session", async () => {
    mockRequireAuth.mockRejectedValue(new Error("Authentication required"));

    const res = await post({ outcome: "dismissed" });

    expect(res.status).toBe(401);
    expect(mockResolve).not.toHaveBeenCalled();
  });

  it("is a 403 for a member who isn't an admin (Req 3.1)", async () => {
    signedInAs("standard");

    const res = await post({ outcome: "dismissed" });

    expect(res.status).toBe(403);
    expect(mockResolve).not.toHaveBeenCalled();
  });

  it("resolves as the signed-in admin and returns the resolved report ids", async () => {
    const res = await post({
      outcome: "content_removed",
      removalReason: REASON,
      adminNote: "  Third report on this one  ",
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      resolvedReportIds: [REPORT_ID, "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d"],
      outcome: "content_removed",
      contentRemoved: true,
      userSuspended: false,
    });
    expect(mockResolve).toHaveBeenCalledWith(
      { id: "admin-1", isSuperAdmin: false },
      REPORT_ID,
      {
        outcome: "content_removed",
        removalReason: REASON,
        adminNote: "Third report on this one",
      },
    );
  });

  it("acts as a superadmin when the caller is one", async () => {
    signedInAs("superadmin");

    await post({ outcome: "user_suspended" });

    expect(mockResolve).toHaveBeenCalledWith(
      { id: "superadmin-1", isSuperAdmin: true },
      REPORT_ID,
      { outcome: "user_suspended" },
    );
  });

  it.each([
    ["outcome", {}],
    ["outcome", { outcome: "deleted" }],
    ["adminNote", { outcome: "dismissed", adminNote: "x".repeat(1001) }],
    ["removalReason", { outcome: "content_removed", removalReason: 42 }],
  ])("is a 400 naming %s for an invalid body", async (field, body) => {
    const res = await post(body);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ details: { field } });
    expect(mockResolve).not.toHaveBeenCalled();
  });

  it("is a 400 for a body that isn't JSON", async () => {
    const res = await post("{not json");

    expect(res.status).toBe(400);
    expect(mockResolve).not.toHaveBeenCalled();
  });

  it("accepts an internal note of exactly 1,000 characters", async () => {
    const res = await post({
      outcome: "dismissed",
      adminNote: "x".repeat(1000),
    });

    expect(res.status).toBe(200);
  });

  it("is a 404 for a report id that can't exist, without resolving", async () => {
    const res = await post({ outcome: "dismissed" }, "not-a-report");

    expect(res.status).toBe(404);
    expect(mockResolve).not.toHaveBeenCalled();
  });

  it("is a 404 for a report that doesn't exist", async () => {
    mockResolve.mockRejectedValue(new NotFoundError("Report", REPORT_ID));

    expect((await post({ outcome: "dismissed" })).status).toBe(404);
  });

  it("is a 400 naming the field when the service refuses the resolution", async () => {
    mockResolve.mockRejectedValue(
      new ValidationError(
        "A removal reason is required to remove content.",
        "removalReason",
      ),
    );

    const res = await post({ outcome: "content_removed" });

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "A removal reason is required to remove content.",
      details: { field: "removalReason" },
    });
  });

  it("is a 403 when an admin who isn't a superadmin suspends an admin", async () => {
    mockResolve.mockRejectedValue(
      new ForbiddenError(
        "Only superadmin can modify an admin or superadmin account",
      ),
    );

    const res = await post({ outcome: "user_suspended" });

    expect(res.status).toBe(403);
  });

  it("is a 409 with REPORT_ALREADY_RESOLVED when another admin got there first", async () => {
    mockResolve.mockRejectedValue(new ReportAlreadyResolvedError());

    const res = await post({ outcome: "dismissed" });

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "This report has already been resolved.",
      code: "REPORT_ALREADY_RESOLVED",
    });
  });
});
