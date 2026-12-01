import { z } from "zod";
import type { ContentReportOutcome } from "@/dal/content-report.dal";

/**
 * Resolving a content report (HOA-127 task 5.5, Req 3.5). Free of server
 * imports, so the admin resolve dialog can share the outcome list and limits.
 *
 * Spec: specs/content-safety/2-design.md § 2 (`resolve` steps), § 3
 */

/** Every way an admin can resolve a report. */
export const REPORT_OUTCOMES = [
  "dismissed",
  "content_removed",
  "user_suspended",
  "content_removed_and_user_suspended",
] as const;

export type ReportOutcome = (typeof REPORT_OUTCOMES)[number];

// The list and the database enum must agree, both ways (a compile-time check).
const outcomesMatchEnum: [ReportOutcome, ContentReportOutcome] extends [
  ContentReportOutcome,
  ReportOutcome,
]
  ? true
  : never = true;
void outcomesMatchEnum;

/** Longest internal note an admin can record with a resolution. */
export const ADMIN_NOTE_MAX = 1000;

/** True when the outcome takes the reported content down. */
export function removesContent(outcome: ReportOutcome): boolean {
  return (
    outcome === "content_removed" ||
    outcome === "content_removed_and_user_suspended"
  );
}

/** True when the outcome suspends the reported user. */
export function suspendsUser(outcome: ReportOutcome): boolean {
  return (
    outcome === "user_suspended" ||
    outcome === "content_removed_and_user_suspended"
  );
}

/**
 * The resolve request body. Which outcomes a target allows, and whether a
 * removal reason is required, depend on the report, so `resolve` checks
 * those (a conversation can't be removed, Req 3.5; a removal needs a reason
 * shown to the owner, Req 4).
 */
export const resolveReportSchema = z.object({
  outcome: z.enum(REPORT_OUTCOMES),
  removalReason: z.string().optional(),
  adminNote: z
    .string()
    .trim()
    .max(
      ADMIN_NOTE_MAX,
      `The internal note must be at most ${ADMIN_NOTE_MAX} characters`,
    )
    .optional(),
});

export type ResolveReportInput = z.infer<typeof resolveReportSchema>;

/** What `POST /api/admin/reports/[reportId]/resolve` returns. */
export interface ResolveReportResult {
  /** Every report this resolution closed: all that were open on the target. */
  resolvedReportIds: string[];
  outcome: ReportOutcome;
  /** False when removal wasn't asked for, or the content was already gone. */
  contentRemoved: boolean;
  /** False when suspension wasn't asked for, or the user is gone. */
  userSuspended: boolean;
}
