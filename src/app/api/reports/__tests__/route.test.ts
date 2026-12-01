import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * POST /api/reports (HOA-127 task 4.3).
 *
 * The target resolution has its own unit tests (`report-targets.test.ts`) and
 * the database behavior its own real-Postgres test
 * (`create-report.integration.test.ts`); this covers the route's contract:
 * validation, status codes, error codes, the response shape, the daily cap
 * and that nobody but support hears about a report (Req 1.12).
 *
 * Requirements: 1.2, 1.3, 1.4, 1.8, 1.9, 1.10, 1.12
 */

const REPORTER = "user-reporter";
const OWNER = "user-owner";
const TARGET_ID = "11111111-1111-4111-8111-111111111111";

// Per CLAUDE.md: mock the session module so the route's real auth path runs.
const mockGetAuthenticatedUser = vi.fn();
vi.mock("@/features/auth/utils/session", () => ({
  getAuthenticatedUser: (...a: unknown[]) => mockGetAuthenticatedUser(...a),
  getCurrentUserId: vi.fn(),
  getCurrentUser: vi.fn(),
  getSession: vi.fn(),
  requireAuth: vi.fn(),
  requireVerifiedUser: vi.fn(),
  requireAuthenticatedUser: vi.fn(),
}));

const mockResolveReportTarget = vi.fn();
vi.mock("@/features/safety/lib/report-targets", () => ({
  resolveReportTarget: (...a: unknown[]) => mockResolveReportTarget(...a),
}));

const mockCountByReporterSince = vi.fn();
const mockInsertIfNoOpenDuplicate = vi.fn();
const mockHasBlocked = vi.fn();
vi.mock("@/dal", () => ({
  contentReportDAL: {
    countByReporterSince: (...a: unknown[]) => mockCountByReporterSince(...a),
    insertIfNoOpenDuplicate: (...a: unknown[]) =>
      mockInsertIfNoOpenDuplicate(...a),
  },
  userBlockDAL: { hasBlocked: (...a: unknown[]) => mockHasBlocked(...a) },
}));

const mockSendNotification = vi.fn();
vi.mock("@/features/notifications/utils/send-notification", () => ({
  sendNotification: (...a: unknown[]) => mockSendNotification(...a),
}));

vi.mock("@/lib/api/with-request-logging", () => ({
  withRequestLogging: (h: (...a: unknown[]) => unknown) => h,
}));

const mockSendEmail = vi.fn();
vi.mock("@/features/notifications/utils/send-email", () => ({
  sendEmail: (...a: unknown[]) => mockSendEmail(...a),
}));

const mockCaptureException = vi.fn();
vi.mock("@sentry/nextjs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/nextjs")>()),
  captureException: (...a: unknown[]) => mockCaptureException(...a),
}));

// `after()` runs its task inline, and `afterTasks()` waits for every one, so
// the support email is observable (test plan § 4).
const pendingAfter: Promise<unknown>[] = [];
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: Promise<unknown> | (() => unknown)) => {
    pendingAfter.push(
      Promise.resolve(typeof task === "function" ? task() : task),
    );
  },
}));
const afterTasks = async () => {
  await Promise.allSettled(pendingAfter.splice(0));
};

import { NotFoundError } from "@/dal/errors";
import { POST } from "../route";

const SNAPSHOT = {
  targetType: "listing",
  title: "Pressure Washer",
  description: "2000 PSI",
  imageUrls: [],
};

const target = (over: Record<string, unknown> = {}) => ({
  ownerId: OWNER,
  ownerName: "Olive Owner",
  snapshot: SNAPSHOT,
  ...over,
});

const reportRow = (over: Record<string, unknown> = {}) => ({
  id: "report-1",
  reporterId: REPORTER,
  targetType: "listing",
  targetId: TARGET_ID,
  reportedUserId: OWNER,
  reason: "spam_scam",
  status: "open",
  createdAt: new Date("2026-11-30T21:05:00.000Z"),
  ...over,
});

const validBody = {
  targetType: "listing",
  targetId: TARGET_ID,
  reason: "spam_scam",
};

const post = (body: unknown) =>
  POST(
    new NextRequest("http://localhost/api/reports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  pendingAfter.length = 0;
  mockSendEmail.mockResolvedValue({ success: true });
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockGetAuthenticatedUser.mockResolvedValue({
    user: { id: REPORTER, status: "active", emailVerified: true },
    userId: REPORTER,
    isAdmin: false,
  });
  mockResolveReportTarget.mockResolvedValue(target());
  mockCountByReporterSince.mockResolvedValue(0);
  mockInsertIfNoOpenDuplicate.mockResolvedValue({
    report: reportRow(),
    created: true,
  });
  mockHasBlocked.mockResolvedValue(false);
});

describe("POST /api/reports: success", () => {
  it("returns 401 without a session", async () => {
    mockGetAuthenticatedUser.mockResolvedValue(null);

    const res = await post(validBody);

    expect(res.status).toBe(401);
    expect(mockInsertIfNoOpenDuplicate).not.toHaveBeenCalled();
  });

  it("records a new report and answers 201 with the reported user (Req 1.4, 1.10)", async () => {
    const res = await post({
      ...validBody,
      note: "  Asks for payment off-app  ",
    });

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      reportId: "report-1",
      reportedUser: { id: OWNER, name: "Olive Owner", isBlocked: false },
    });
    expect(mockResolveReportTarget).toHaveBeenCalledWith(
      REPORTER,
      "listing",
      TARGET_ID,
    );
    expect(mockInsertIfNoOpenDuplicate).toHaveBeenCalledWith({
      reporterId: REPORTER,
      targetType: "listing",
      targetId: TARGET_ID,
      reportedUserId: OWNER,
      reason: "spam_scam",
      note: "Asks for payment off-app",
      snapshot: SNAPSHOT,
    });
  });

  it("stores no note when the note is blank", async () => {
    await post({ ...validBody, note: "   " });

    expect(mockInsertIfNoOpenDuplicate).toHaveBeenCalledWith(
      expect.objectContaining({ note: null }),
    );
  });

  it("answers 200 with the same shape for an open duplicate (Req 1.8)", async () => {
    mockInsertIfNoOpenDuplicate.mockResolvedValue({
      report: reportRow({ id: "report-earlier" }),
      created: false,
    });

    const res = await post(validBody);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      reportId: "report-earlier",
      reportedUser: { id: OWNER, name: "Olive Owner", isBlocked: false },
    });
  });

  it("says when the reporter already blocked the owner, so the app hides Also block", async () => {
    mockHasBlocked.mockResolvedValue(true);

    const res = await post(validBody);

    expect((await res.json()).reportedUser.isBlocked).toBe(true);
    expect(mockHasBlocked).toHaveBeenCalledWith(REPORTER, OWNER);
  });

  it("does not tell the owner of the target, for a new report or a duplicate (Req 1.12)", async () => {
    await post(validBody);
    mockInsertIfNoOpenDuplicate.mockResolvedValue({
      report: reportRow(),
      created: false,
    });
    await post(validBody);

    expect(mockSendNotification).not.toHaveBeenCalled();
  });
});

describe("POST /api/reports: validation (Req 1.3)", () => {
  it.each([
    ["targetType", { ...validBody, targetType: "message" }],
    ["targetId", { ...validBody, targetId: "" }],
    ["reason", { ...validBody, reason: "rude" }],
    ["reason", { targetType: "listing", targetId: TARGET_ID }],
  ])("names %s when it is missing or unknown", async (field, body) => {
    const res = await post(body);

    expect(res.status).toBe(400);
    expect((await res.json()).details).toEqual({ field });
    expect(mockResolveReportTarget).not.toHaveBeenCalled();
  });

  it("accepts a note of exactly 1,000 characters", async () => {
    const res = await post({ ...validBody, note: "a".repeat(1000) });

    expect(res.status).toBe(201);
  });

  it("refuses a note of 1,001 characters, on the note", async () => {
    const res = await post({ ...validBody, note: "a".repeat(1001) });

    expect(res.status).toBe(400);
    expect((await res.json()).details).toEqual({ field: "note" });
    expect(mockInsertIfNoOpenDuplicate).not.toHaveBeenCalled();
  });

  it.each([undefined, "", "   "])(
    "requires a note for Something else (note %j)",
    async (note) => {
      const res = await post({ ...validBody, reason: "other", note });

      expect(res.status).toBe(400);
      expect((await res.json()).details).toEqual({ field: "note" });
      expect(mockInsertIfNoOpenDuplicate).not.toHaveBeenCalled();
    },
  );

  it("accepts Something else with a note", async () => {
    const res = await post({
      ...validBody,
      reason: "other",
      note: "Listing is a scam",
    });

    expect(res.status).toBe(201);
  });
});

describe("POST /api/reports: refusals", () => {
  it("refuses the reporter's own content with CANNOT_REPORT_OWN_CONTENT (Req 1.2)", async () => {
    mockResolveReportTarget.mockResolvedValue(target({ ownerId: REPORTER }));

    const res = await post(validBody);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "CANNOT_REPORT_OWN_CONTENT",
    });
    expect(mockInsertIfNoOpenDuplicate).not.toHaveBeenCalled();
  });

  it("answers 404 for a target that is missing or not visible (Req 1.7)", async () => {
    mockResolveReportTarget.mockRejectedValue(
      new NotFoundError("Listing", TARGET_ID),
    );

    const res = await post(validBody);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: `Listing with id ${TARGET_ID} not found`,
    });
    expect(mockInsertIfNoOpenDuplicate).not.toHaveBeenCalled();
  });
});

describe("POST /api/reports: the daily cap (Req 1.9, D-CS-5)", () => {
  it("counts the reporter's reports over the last 24 hours", async () => {
    const before = Date.now();
    await post(validBody);

    const [reporterId, since] = mockCountByReporterSince.mock.calls[0];
    const day = 24 * 60 * 60 * 1000;
    expect(reporterId).toBe(REPORTER);
    expect(since.getTime()).toBeGreaterThanOrEqual(before - day);
    expect(since.getTime()).toBeLessThanOrEqual(Date.now() - day);
  });

  it("allows the 20th report in 24 hours", async () => {
    mockCountByReporterSince.mockResolvedValue(19);

    const res = await post(validBody);

    expect(res.status).toBe(201);
  });

  it("refuses the 21st with 429 REPORT_LIMIT_REACHED and records nothing", async () => {
    mockCountByReporterSince.mockResolvedValue(20);

    const res = await post(validBody);

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: "You've sent a lot of reports today. Please try again tomorrow.",
      code: "REPORT_LIMIT_REACHED",
    });
    expect(res.headers.get("Retry-After")).toEqual(expect.any(String));
    expect(mockInsertIfNoOpenDuplicate).not.toHaveBeenCalled();
  });
});

describe("POST /api/reports: the support email (Req 2, task 4.4)", () => {
  const NOTE = "ZZNOTE they asked for cash";

  it("emails support once for a new report", async () => {
    const res = await post({ ...validBody, note: NOTE });
    await afterTasks();

    expect(res.status).toBe(201);
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "support@hoador.com",
        subject: "New report: Listing (Spam or scam)",
      }),
    );
    const { html, text } = mockSendEmail.mock.calls[0][0];
    expect(`${html}${text}`).toContain("/admin/dashboard/reports/report-1");
    expect(`${html}${text}`).not.toContain("ZZNOTE");
  });

  it("sends nothing for the same reporter's duplicate", async () => {
    mockInsertIfNoOpenDuplicate.mockResolvedValue({
      report: reportRow(),
      created: false,
    });

    const res = await post(validBody);
    await afterTasks();

    expect(res.status).toBe(200);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("emails again when another reporter reports the same target (Req 2.4)", async () => {
    await post(validBody);
    mockGetAuthenticatedUser.mockResolvedValue({
      user: { id: "user-second", status: "active", emailVerified: true },
      userId: "user-second",
      isAdmin: false,
    });
    mockInsertIfNoOpenDuplicate.mockResolvedValue({
      report: reportRow({ id: "report-2", reporterId: "user-second" }),
      created: true,
    });
    await post(validBody);
    await afterTasks();

    expect(mockSendEmail).toHaveBeenCalledTimes(2);
    expect(mockSendEmail.mock.calls[1][0].text).toContain(
      "/admin/dashboard/reports/report-2",
    );
  });

  it("sends nothing when the report is refused", async () => {
    mockCountByReporterSince.mockResolvedValue(20);

    await post(validBody);
    await afterTasks();

    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it.each([
    [
      "is not sent",
      () =>
        mockSendEmail.mockResolvedValue({
          success: false,
          error: "Resend down",
        }),
    ],
    ["throws", () => mockSendEmail.mockRejectedValue(new Error("Resend down"))],
  ])(
    "still answers 201 when the email %s, and reports it without the note (Req 2.3)",
    async (_case, arrange) => {
      arrange();

      const res = await post({ ...validBody, note: NOTE });
      await afterTasks();

      expect(res.status).toBe(201);
      expect(mockCaptureException).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          tags: expect.objectContaining({ action: "send_report_email" }),
        }),
      );
      expect(JSON.stringify(mockCaptureException.mock.calls)).not.toContain(
        "ZZNOTE",
      );
    },
  );
});
