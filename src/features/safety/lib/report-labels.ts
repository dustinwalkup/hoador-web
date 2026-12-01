import type {
  ContentReportOutcome,
  ContentReportReason,
  ContentReportTargetType,
} from "@/dal/content-report.dal";

/**
 * Display labels for content reports (HOA-127), shared by the support email and
 * the admin reports queue. Type-only imports, so client components can use it.
 */

export const REPORT_TARGET_LABEL: Record<ContentReportTargetType, string> = {
  listing: "Listing",
  service_listing: "Service listing",
  need: "Need",
  review: "Review",
  profile: "Profile",
  conversation: "Conversation",
};

/** The report sheet's reasons (requirements Decision 6). */
export const REPORT_REASON_LABEL: Record<ContentReportReason, string> = {
  spam_scam: "Spam or scam",
  harassment_hate: "Harassment or hate",
  sexual_inappropriate: "Sexual or inappropriate",
  dangerous_illegal: "Dangerous or illegal",
  fake_misleading: "Fake or misleading",
  other: "Something else",
};

export const REPORT_OUTCOME_LABEL: Record<ContentReportOutcome, string> = {
  dismissed: "Dismissed",
  content_removed: "Content removed",
  user_suspended: "User suspended",
  content_removed_and_user_suspended: "Content removed and user suspended",
};
