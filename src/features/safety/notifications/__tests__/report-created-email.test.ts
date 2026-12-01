import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The support email for a new report (HOA-127 task 4.4). It says what was
 * reported and why, when, and where to look, and nothing else: no reported
 * content, note or message text, which stay behind admin sign-in (Req 2.2,
 * NFR 3). Each check below plants distinctive strings in the note and the
 * snapshot and looks for them in both bodies.
 *
 * Requirements: 2.1, 2.2, 2.3; NFR 3
 */

const mockSendEmail = vi.fn();
vi.mock("@/features/notifications/utils/send-email", () => ({
  sendEmail: (...a: unknown[]) => mockSendEmail(...a),
}));

import type { ContentReportRow } from "@/db/schemas/safety.schema";
import type { ReportSnapshot } from "@/features/safety/types";
import { sendReportCreatedEmail } from "../report-created-email";

const REPORT_ID = "9b2f7c1e-3d4a-4b5c-8d6e-7f8091a2b3c4";
const NOTE = "ZZNOTE the owner asked me to pay in cash";

/** A snapshot of each type, every text field a distinctive ZZ string. */
const SNAPSHOTS: Record<ReportSnapshot["targetType"], ReportSnapshot> = {
  listing: {
    targetType: "listing",
    title: "ZZTITLE listing",
    description: "ZZDESC listing",
    imageUrls: ["https://blob.example/ZZIMAGE.jpg"],
  },
  service_listing: {
    targetType: "service_listing",
    title: "ZZTITLE service",
    description: "ZZDESC service",
    imageUrls: ["https://blob.example/ZZIMAGE.jpg"],
  },
  need: {
    targetType: "need",
    title: "ZZTITLE need",
    description: "ZZDESC need",
  },
  review: {
    targetType: "review",
    rating: 1,
    comment: "ZZCOMMENT review",
    revieweeId: "ZZREVIEWEE",
  },
  profile: {
    targetType: "profile",
    name: "ZZNAME Person",
    bio: "ZZBIO profile",
    photoUrl: "https://blob.example/ZZPHOTO.jpg",
  },
  conversation: {
    targetType: "conversation",
    messages: [
      {
        senderId: "ZZSENDER",
        content: "ZZMESSAGE you will regret this",
        createdAt: "2026-11-30T15:00:00.000Z",
      },
    ],
  },
};

const report = (
  targetType: ReportSnapshot["targetType"] = "listing",
  over: Partial<ContentReportRow> = {},
): ContentReportRow => ({
  id: REPORT_ID,
  reporterId: "user-reporter",
  targetType,
  targetId: "11111111-1111-4111-8111-111111111111",
  reportedUserId: "user-owner",
  reason: "spam_scam",
  note: NOTE,
  snapshot: SNAPSHOTS[targetType],
  status: "open",
  outcome: null,
  removalReason: null,
  adminNote: null,
  resolvedBy: null,
  resolvedAt: null,
  createdAt: new Date("2026-11-30T21:05:00.000Z"),
  ...over,
});

/** The one email sent. */
function sent() {
  expect(mockSendEmail).toHaveBeenCalledTimes(1);
  return mockSendEmail.mock.calls[0][0] as {
    to: string;
    subject: string;
    html: string;
    text: string;
  };
}

const ENV_KEYS = ["CONTENT_REPORT_NOTIFY_EMAIL", "NEXT_PUBLIC_APP_URL"];
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  process.env.NEXT_PUBLIC_APP_URL = "https://app.hoador.test";
  delete process.env.CONTENT_REPORT_NOTIFY_EMAIL;
  mockSendEmail.mockResolvedValue({ success: true });
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe("sendReportCreatedEmail: recipient (Req 2.1)", () => {
  it("goes to support@hoador.com by default", async () => {
    await sendReportCreatedEmail(report());

    expect(sent().to).toBe("support@hoador.com");
  });

  it("goes to CONTENT_REPORT_NOTIFY_EMAIL when it is set", async () => {
    process.env.CONTENT_REPORT_NOTIFY_EMAIL = "reports@staging.test";

    await sendReportCreatedEmail(report());

    expect(sent().to).toBe("reports@staging.test");
  });
});

describe("sendReportCreatedEmail: what it says (Req 2.1)", () => {
  it.each([
    ["listing", "spam_scam", "New report: Listing (Spam or scam)"],
    [
      "service_listing",
      "harassment_hate",
      "New report: Service listing (Harassment or hate)",
    ],
    [
      "need",
      "sexual_inappropriate",
      "New report: Need (Sexual or inappropriate)",
    ],
    [
      "review",
      "dangerous_illegal",
      "New report: Review (Dangerous or illegal)",
    ],
    ["profile", "fake_misleading", "New report: Profile (Fake or misleading)"],
    ["conversation", "other", "New report: Conversation (Something else)"],
  ] as const)("titles a %s report for %s", async (type, reason, subject) => {
    await sendReportCreatedEmail(report(type, { reason }));

    expect(sent().subject).toBe(subject);
  });

  it("gives the target type, reason, time and a link to the report, in both bodies", async () => {
    await sendReportCreatedEmail(report("need", { reason: "fake_misleading" }));

    const { html, text } = sent();
    const link = `https://app.hoador.test/admin/dashboard/reports/${REPORT_ID}`;
    for (const body of [html, text]) {
      expect(body).toContain("Need");
      expect(body).toContain("Fake or misleading");
      // 21:05 UTC is 3:05 PM in Central time, where the market is.
      expect(body).toContain("Nov 30, 2026");
      expect(body).toContain("3:05");
      expect(body).toContain(link);
    }
    expect(html).toContain(`href="${link}"`);
  });

  it("has no em dashes in its copy", async () => {
    await sendReportCreatedEmail(report());

    const { subject, html, text } = sent();
    expect(`${subject}${html}${text}`).not.toContain("—");
  });
});

describe("sendReportCreatedEmail: no reported content (Req 2.2, NFR 3)", () => {
  it.each(Object.keys(SNAPSHOTS) as ReportSnapshot["targetType"][])(
    "carries neither the note nor any %s snapshot text",
    async (type) => {
      await sendReportCreatedEmail(report(type));

      const { subject, html, text } = sent();
      const everything = `${subject}\n${html}\n${text}`;
      expect(everything).not.toMatch(/ZZ/);
      expect(everything).not.toContain("cash");
      expect(everything).not.toContain("regret");
    },
  );

  it("doesn't name the reporter or the reported person either", async () => {
    await sendReportCreatedEmail(report());

    const { html, text } = sent();
    for (const body of [html, text]) {
      expect(body).not.toContain("user-reporter");
      expect(body).not.toContain("user-owner");
    }
  });
});

describe("sendReportCreatedEmail: failure (Req 2.3)", () => {
  it("throws when the email isn't sent, without the report text in the error", async () => {
    mockSendEmail.mockResolvedValue({ success: false, error: "Resend down" });

    const error = await sendReportCreatedEmail(report()).catch(
      (e: unknown) => e as Error,
    );

    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toContain("Resend down");
    expect(error?.message).not.toMatch(/ZZ|cash/);
  });
});
