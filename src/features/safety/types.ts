/**
 * Content safety (HOA-127) shared types.
 * See specs/content-safety/2-design.md § Data Models.
 */

/**
 * Copy of the reported content at the moment of the report (Req 1.5, 1.6),
 * stored as `content_reports.snapshot` so the report stays reviewable after
 * the target is edited or deleted. Discriminated on `targetType`, which
 * always matches the row's `target_type` column.
 */
export type ReportSnapshot =
  | ListingReportSnapshot
  | ServiceListingReportSnapshot
  | NeedReportSnapshot
  | ReviewReportSnapshot
  | ProfileReportSnapshot
  | ConversationReportSnapshot;

export interface ListingReportSnapshot {
  targetType: "listing";
  title: string;
  description: string | null;
  imageUrls: string[];
}

export interface ServiceListingReportSnapshot {
  targetType: "service_listing";
  title: string;
  description: string | null;
  imageUrls: string[];
}

export interface NeedReportSnapshot {
  targetType: "need";
  title: string;
  description: string | null;
}

export interface ReviewReportSnapshot {
  targetType: "review";
  rating: number;
  comment: string | null;
  revieweeId: string;
}

export interface ProfileReportSnapshot {
  targetType: "profile";
  name: string;
  bio: string | null;
  photoUrl: string | null;
}

/** One message in a conversation snapshot. `createdAt` is an ISO string. */
export interface ReportSnapshotMessage {
  senderId: string | null;
  content: string;
  createdAt: string;
}

export interface ConversationReportSnapshot {
  targetType: "conversation";
  /** The most recent 50 messages, oldest first. */
  messages: ReportSnapshotMessage[];
}
