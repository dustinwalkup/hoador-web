import type { ContentReportRow } from "@/db/schemas/safety.schema";
import type {
  ContentReportReason,
  ContentReportTargetType,
} from "@/dal/content-report.dal";
import { sendEmail } from "@/features/notifications/utils/send-email";
import { captureNonCriticalError } from "@/lib/api/route-helpers";
import { escapeHtml } from "@/lib/utils/escape-html";
import { MARKET_TIME_ZONE } from "@/lib/wall-clock-zone";

/**
 * The email support gets for each new report (HOA-127 task 4.4, Req 2).
 *
 * It says what kind of thing was reported, why, when, and where to look. It
 * never carries the reported content, the note or any message text, which
 * stay behind admin sign-in (Req 2.2, NFR 3). The parameter type takes only
 * those four fields, so a caller can't hand it the rest of the row by
 * accident.
 *
 * Spec: specs/content-safety/2-design.md § 2 "Support email"
 */

const DEFAULT_RECIPIENT = "support@hoador.com";

const TARGET_LABEL: Record<ContentReportTargetType, string> = {
  listing: "Listing",
  service_listing: "Service listing",
  need: "Need",
  review: "Review",
  profile: "Profile",
  conversation: "Conversation",
};

/** The report sheet's reasons (requirements Decision 6). */
const REASON_LABEL: Record<ContentReportReason, string> = {
  spam_scam: "Spam or scam",
  harassment_hate: "Harassment or hate",
  sexual_inappropriate: "Sexual or inappropriate",
  dangerous_illegal: "Dangerous or illegal",
  fake_misleading: "Fake or misleading",
  other: "Something else",
};

/** Market time (Central), where the queue is worked. */
const REPORTED_AT = new Intl.DateTimeFormat("en-US", {
  timeZone: MARKET_TIME_ZONE,
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

/** `CONTENT_REPORT_NOTIFY_EMAIL`, or support (an empty value counts as unset). */
function recipient(): string {
  return process.env.CONTENT_REPORT_NOTIFY_EMAIL?.trim() || DEFAULT_RECIPIENT;
}

/**
 * Email support about a new report. Called in `after()` for each report that
 * was created, including another reporter's report on the same target
 * (Req 2.4), but not for a duplicate.
 *
 * @throws Error when the email was not sent, so the caller can report it to
 *   Sentry (Req 2.3). `sendEmail` itself never throws.
 */
export async function sendReportCreatedEmail(
  report: Pick<ContentReportRow, "id" | "targetType" | "reason" | "createdAt">,
): Promise<void> {
  const target = TARGET_LABEL[report.targetType];
  const reason = REASON_LABEL[report.reason];
  const reportedAt = REPORTED_AT.format(new Date(report.createdAt));
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "";
  const link = `${appUrl}/admin/dashboard/reports/${encodeURIComponent(report.id)}`;

  const rows: [string, string][] = [
    ["What", target],
    ["Reason", reason],
    ["Reported", reportedAt],
  ];

  const html = `
    <h2 style="font-family:Arial,sans-serif;">New report</h2>
    <table style="border-collapse:collapse;font-family:Arial,sans-serif;">
      ${rows
        .map(
          ([label, value]) =>
            `<tr><td style="padding:4px 12px 4px 0;font-weight:bold;">${label}</td><td>${escapeHtml(value)}</td></tr>`,
        )
        .join("\n      ")}
    </table>
    <p style="font-family:Arial,sans-serif;margin-top:16px;">
      <a href="${escapeHtml(link)}">Open the report in the admin queue</a>
    </p>
    <p style="font-family:Arial,sans-serif;color:#666;font-size:12px;">
      Please review it within 24 hours. The reported content is only shown in the admin queue.
    </p>
  `;

  const text = [
    "New report",
    "",
    ...rows.map(([label, value]) => `${label}: ${value}`),
    "",
    `Open the report in the admin queue: ${link}`,
    "",
    "Please review it within 24 hours. The reported content is only shown in the admin queue.",
  ].join("\n");

  const result = await sendEmail({
    to: recipient(),
    subject: `New report: ${target} (${reason})`,
    html,
    text,
  });

  if (!result.success) {
    throw new Error(
      `Report email not sent: ${result.error ?? "unknown error"}`,
    );
  }
}

/**
 * `sendReportCreatedEmail` for `after()`: a failure is logged and sent to
 * Sentry, and never fails the report (Req 2.3). The captured error carries no
 * report text (NFR 3).
 */
export async function notifySupportOfReport(
  report: Pick<ContentReportRow, "id" | "targetType" | "reason" | "createdAt">,
): Promise<void> {
  try {
    await sendReportCreatedEmail(report);
  } catch (error) {
    captureNonCriticalError(error, {
      route: "POST /api/reports",
      action: "send_report_email",
    });
  }
}
