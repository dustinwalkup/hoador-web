import {
  and,
  asc,
  count,
  DrizzleQueryError,
  eq,
  gte,
  min,
  ne,
  sql,
  type SQL,
} from "drizzle-orm";

import {
  contentReportOutcomeEnum,
  contentReportReasonEnum,
  contentReportStatusEnum,
  contentReportTargetEnum,
  contentReports,
  type ContentReportRow,
  type NewContentReport,
} from "@/db/schemas/safety.schema";
import { user } from "@/db/schemas/user.schema";
import { listings } from "@/db/schemas/listings.schema";
import { serviceListings } from "@/db/schemas/services.schema";
import { neighborhoodNeeds } from "@/db/schemas/neighborhood-needs.schema";
import { blindReviews } from "@/db/schemas/blind-reviews.schema";
import { conversations } from "@/db/schemas/messages.schema";

import { BaseDAL } from "./base";
import { ConflictError } from "./errors";
import type { DbTransaction } from "./transaction";

export type ContentReportTargetType =
  (typeof contentReportTargetEnum.enumValues)[number];
export type ContentReportReason =
  (typeof contentReportReasonEnum.enumValues)[number];
export type ContentReportStatus =
  (typeof contentReportStatusEnum.enumValues)[number];
export type ContentReportOutcome =
  (typeof contentReportOutcomeEnum.enumValues)[number];

/** What `createReport` records for a new report (Req 1.4, 1.5). */
export type NewReportInput = Pick<
  NewContentReport,
  "targetType" | "targetId" | "reportedUserId" | "reason" | "note" | "snapshot"
> & { reporterId: string };

/** How an admin resolved the reports on one target (Req 3.6). */
export interface ReportResolution {
  outcome: ContentReportOutcome;
  resolvedBy: string;
  removalReason?: string | null;
  adminNote?: string | null;
}

export interface AdminReportListFilter {
  /** Omitted: open reports first, then resolved ones. */
  status?: ContentReportStatus;
  targetType?: ContentReportTargetType;
  /** The `id` of the last item on the previous page (`nextCursor`). */
  cursor?: string;
  /** Page size, 1 to 100. Default 50. */
  limit?: number;
}

export interface AdminReportListItem {
  id: string;
  targetType: ContentReportTargetType;
  targetId: string;
  reason: ContentReportReason;
  status: ContentReportStatus;
  outcome: ContentReportOutcome | null;
  reporterId: string | null;
  reportedUserId: string | null;
  createdAt: Date;
  resolvedAt: Date | null;
  /** Open reports on the same target, this one included if it is open. */
  openReportsOnTarget: number;
}

export interface AdminReportList {
  items: AdminReportListItem[];
  /** Pass as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
}

/** Another report on the same target: everything but the snapshot. */
export type RelatedReport = Omit<ContentReportRow, "snapshot">;

export interface AdminReportDetail {
  report: ContentReportRow;
  /** Every other report on the same target, open and resolved, oldest first. */
  otherReports: RelatedReport[];
  reporter: { id: string; name: string; reportsFiled: number } | null;
  reportedUser: {
    id: string;
    name: string;
    status: string;
    userType: string;
    reportsAgainst: number;
  } | null;
}

/** A reported target as it is now (`getTargetState`, D-CS-13). */
export interface ReportTargetState {
  /** False when the target's row is gone (or its id can't name one). */
  exists: boolean;
  /**
   * Its moderation state now. Listing: `pending_review`, `approved`,
   * `rejected`, or `archived` once its owner archived it. Service listing:
   * its status. Need: `open`, `closed`, `deleted` (by its creator) or
   * `removed` (by an admin). Review: `unreleased`, `released` or `hidden`.
   * Profile: the account status. Null for a conversation and when gone.
   */
  moderationState: string | null;
  /** The owner of the target; null for a conversation and when gone. */
  ownerId: string | null;
  /** A listing's name, a service listing's or need's title, a profile's name. */
  title: string | null;
  /** A description, a review's comment or a profile's bio. */
  text: string | null;
  /** A review's rating. */
  rating: number | null;
  /** A profile's photo: the uploaded one, else the sign-in provider's. */
  photoUrl: string | null;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const GONE_TARGET: ReportTargetState = {
  exists: false,
  moderationState: null,
  ownerId: null,
  title: null,
  text: null,
  rating: null,
  photoUrl: null,
};

const DEFAULT_PAGE_SIZE = 50;

/**
 * Queue order (Req 3.2): open before resolved, then oldest first, then id so
 * reports created in the same instant still have a stable order to page by.
 */
const statusRank = sql<number>`CASE WHEN ${contentReports.status} = 'open' THEN 0 ELSE 1 END`;

/** Everything but the snapshot, which only the report's own detail needs. */
const relatedReportColumns = {
  id: contentReports.id,
  reporterId: contentReports.reporterId,
  targetType: contentReports.targetType,
  targetId: contentReports.targetId,
  reportedUserId: contentReports.reportedUserId,
  reason: contentReports.reason,
  note: contentReports.note,
  status: contentReports.status,
  outcome: contentReports.outcome,
  removalReason: contentReports.removalReason,
  adminNote: contentReports.adminNote,
  resolvedBy: contentReports.resolvedBy,
  resolvedAt: contentReports.resolvedAt,
  createdAt: contentReports.createdAt,
};

/**
 * Content reports (HOA-127). Auth-agnostic: the services decide who may file
 * or resolve a report.
 * See specs/content-safety/2-design.md § 1 `content-report.dal.ts`.
 */
export class ContentReportDAL extends BaseDAL {
  /**
   * Report rows hold private text: the reporter's note, the content snapshot
   * and the admin note (NFR 3). `DrizzleQueryError` repeats every bound value
   * in its message and `params`, and `BaseDAL.handleError` logs the error and
   * sends it to Sentry, so drop the values first. The driver error on `.cause`
   * keeps its `.code` for the mapping.
   */
  protected override handleError(error: unknown, operation: string): never {
    const redacted =
      error instanceof DrizzleQueryError
        ? new DrizzleQueryError(error.query, [], error.cause)
        : error;
    return super.handleError(redacted, operation);
  }

  /**
   * Record a report, unless this reporter already has an open report on the
   * same target, in which case return that one (Req 1.8).
   *
   * The guarantee is the partial unique index `content_reports_open_dedupe_idx`
   * (D-CS-6), so two concurrent submissions cannot both insert. `ON CONFLICT`
   * names the index's columns AND its `WHERE status = 'open'` predicate:
   * without the predicate Postgres cannot infer a partial index and the
   * insert fails instead of doing nothing.
   */
  async insertIfNoOpenDuplicate(
    input: NewReportInput,
  ): Promise<{ report: ContentReportRow; created: boolean }> {
    try {
      // Two passes cover the one gap: the open duplicate is resolved between
      // the conflicting insert and the select, so the retry inserts cleanly.
      for (let attempt = 0; attempt < 2; attempt++) {
        const [inserted] = await this.db
          .insert(contentReports)
          .values(input)
          .onConflictDoNothing({
            target: [
              contentReports.reporterId,
              contentReports.targetType,
              contentReports.targetId,
            ],
            where: sql`status = 'open'`,
          })
          .returning();
        if (inserted) return { report: inserted, created: true };

        const [existing] = await this.db
          .select()
          .from(contentReports)
          .where(
            and(
              eq(contentReports.reporterId, input.reporterId),
              eq(contentReports.targetType, input.targetType),
              eq(contentReports.targetId, input.targetId),
              eq(contentReports.status, "open"),
            ),
          )
          .limit(1);
        if (existing) return { report: existing, created: false };
      }
      throw new ConflictError("The report could not be recorded. Try again.");
    } catch (error) {
      this.handleError(error, "ContentReportDAL.insertIfNoOpenDuplicate");
    }
  }

  /** Reports this reporter filed at or after `since` (the daily cap, D-CS-5). */
  async countByReporterSince(reporterId: string, since: Date): Promise<number> {
    try {
      const [row] = await this.db
        .select({ total: count() })
        .from(contentReports)
        .where(
          and(
            eq(contentReports.reporterId, reporterId),
            gte(contentReports.createdAt, since),
          ),
        );
      return row.total;
    } catch (error) {
      this.handleError(error, "ContentReportDAL.countByReporterSince");
    }
  }

  /**
   * The admin queue (Req 3.2): open first, oldest first, optionally one
   * status and one target type, keyset-paged by report id. Each row carries
   * the number of open reports on its target.
   */
  async listForAdmin(filter: AdminReportListFilter): Promise<AdminReportList> {
    try {
      const limit = filter.limit ?? DEFAULT_PAGE_SIZE;
      this.validatePagination(1, limit);

      const conditions: (SQL | undefined)[] = [
        filter.status ? eq(contentReports.status, filter.status) : undefined,
        filter.targetType
          ? eq(contentReports.targetType, filter.targetType)
          : undefined,
        // Rows after the cursor row in queue order. Comparing against the
        // cursor row itself (not a client-supplied timestamp) keeps Postgres'
        // microsecond precision, which a JS Date would round away.
        filter.cursor
          ? sql`(${statusRank}, ${contentReports.createdAt}, ${contentReports.id}) > (
              SELECT CASE WHEN c.status = 'open' THEN 0 ELSE 1 END, c.created_at, c.id
              FROM content_reports c WHERE c.id = ${filter.cursor}::uuid)`
          : undefined,
      ];

      const rows = await this.db
        .select({
          id: contentReports.id,
          targetType: contentReports.targetType,
          targetId: contentReports.targetId,
          reason: contentReports.reason,
          status: contentReports.status,
          outcome: contentReports.outcome,
          reporterId: contentReports.reporterId,
          reportedUserId: contentReports.reportedUserId,
          createdAt: contentReports.createdAt,
          resolvedAt: contentReports.resolvedAt,
          // Spelled out, not `${contentReports.targetType}`: in a one-table
          // select Drizzle renders columns unqualified, and an unqualified
          // `target_type` here would bind to `o`, counting every open report.
          openReportsOnTarget: sql<number>`(
            SELECT count(*)::int FROM content_reports o
            WHERE o.target_type = content_reports.target_type
              AND o.target_id = content_reports.target_id
              AND o.status = 'open')`,
        })
        .from(contentReports)
        .where(and(...conditions))
        .orderBy(statusRank, asc(contentReports.createdAt), contentReports.id)
        .limit(limit + 1);

      const items = rows.slice(0, limit);
      return {
        items,
        nextCursor: rows.length > limit ? items[items.length - 1].id : null,
      };
    } catch (error) {
      this.handleError(error, "ContentReportDAL.listForAdmin");
    }
  }

  /**
   * One report for the admin detail (Req 3.4): the report and its snapshot,
   * every other report on the same target, and the reporter and the reported
   * user with their report counts. The target's current state is read by the
   * service, not here.
   */
  async getForAdmin(reportId: string): Promise<AdminReportDetail | null> {
    try {
      const [report] = await this.db
        .select()
        .from(contentReports)
        .where(eq(contentReports.id, reportId))
        .limit(1);
      if (!report) return null;

      const [otherReports, reporter, reportedUser] = await Promise.all([
        this.db
          .select(relatedReportColumns)
          .from(contentReports)
          .where(
            and(
              eq(contentReports.targetType, report.targetType),
              eq(contentReports.targetId, report.targetId),
              ne(contentReports.id, report.id),
            ),
          )
          .orderBy(asc(contentReports.createdAt), contentReports.id),
        report.reporterId ? this.getReporter(report.reporterId) : null,
        report.reportedUserId
          ? this.getReportedUser(report.reportedUserId)
          : null,
      ]);

      return { report, otherReports, reporter, reportedUser };
    } catch (error) {
      this.handleError(error, "ContentReportDAL.getForAdmin");
    }
  }

  /**
   * Resolve every OPEN report on one target, inside the caller's transaction
   * (Req 3.6). The `status = 'open'` condition is the concurrency guard: of
   * two admins resolving the same target, one claims the rows and the other
   * gets an empty list, which the service turns into a 409.
   *
   * @returns The ids of the reports this call resolved.
   */
  async claimOpenForTarget(
    targetType: ContentReportTargetType,
    targetId: string,
    resolution: ReportResolution,
    tx: DbTransaction,
  ): Promise<string[]> {
    try {
      const rows = await tx
        .update(contentReports)
        .set({
          status: "resolved",
          outcome: resolution.outcome,
          removalReason: resolution.removalReason ?? null,
          adminNote: resolution.adminNote ?? null,
          resolvedBy: resolution.resolvedBy,
          resolvedAt: sql`now()`,
        })
        .where(
          and(
            eq(contentReports.targetType, targetType),
            eq(contentReports.targetId, targetId),
            eq(contentReports.status, "open"),
          ),
        )
        .returning({ id: contentReports.id });
      return rows.map((r) => r.id);
    } catch (error) {
      this.handleError(error, "ContentReportDAL.claimOpenForTarget");
    }
  }

  /** Open reports and the oldest one's age, for the dashboard (Req 3.8). */
  async countOpen(): Promise<{ count: number; oldestCreatedAt: Date | null }> {
    try {
      const [row] = await this.db
        .select({
          count: count(),
          oldestCreatedAt: min(contentReports.createdAt),
        })
        .from(contentReports)
        .where(eq(contentReports.status, "open"));
      return { count: row.count, oldestCreatedAt: row.oldestCreatedAt };
    } catch (error) {
      this.handleError(error, "ContentReportDAL.countOpen");
    }
  }

  /** Every report naming this user as the owner of the target, any status. */
  async countAgainstUser(userId: string): Promise<number> {
    try {
      const [row] = await this.db
        .select({ total: count() })
        .from(contentReports)
        .where(eq(contentReports.reportedUserId, userId));
      return row.total;
    } catch (error) {
      this.handleError(error, "ContentReportDAL.countAgainstUser");
    }
  }

  /** Every report this user has filed, any status. */
  async countByReporter(userId: string): Promise<number> {
    try {
      const [row] = await this.db
        .select({ total: count() })
        .from(contentReports)
        .where(eq(contentReports.reporterId, userId));
      return row.total;
    } catch (error) {
      this.handleError(error, "ContentReportDAL.countByReporter");
    }
  }

  /**
   * The reported target as it is NOW, for the admin detail (Req 3.4, D-CS-13):
   * read by id with no viewer filters, so content a viewer gate would hide (a
   * rejected listing, a suspended owner, a hidden review) still shows, with its
   * moderation state. A conversation reports only whether it still exists.
   */
  async getTargetState(
    targetType: ContentReportTargetType,
    targetId: string,
  ): Promise<ReportTargetState> {
    // Every target but a profile has a uuid id. Anything else names nothing,
    // and Postgres would reject it outright rather than find no row.
    if (targetType !== "profile" && !UUID_PATTERN.test(targetId)) {
      return GONE_TARGET;
    }
    try {
      switch (targetType) {
        case "listing": {
          const [row] = await this.db
            .select({
              ownerId: listings.ownerId,
              title: listings.name,
              text: listings.description,
              approvalStatus: listings.approvalStatus,
              isActive: listings.isActive,
            })
            .from(listings)
            .where(eq(listings.id, targetId))
            .limit(1);
          if (!row) return GONE_TARGET;
          return {
            ...GONE_TARGET,
            exists: true,
            moderationState: row.isActive ? row.approvalStatus : "archived",
            ownerId: row.ownerId,
            title: row.title,
            text: row.text,
          };
        }
        case "service_listing": {
          const [row] = await this.db
            .select({
              ownerId: serviceListings.providerId,
              title: serviceListings.title,
              text: serviceListings.description,
              status: serviceListings.status,
            })
            .from(serviceListings)
            .where(eq(serviceListings.id, targetId))
            .limit(1);
          if (!row) return GONE_TARGET;
          return {
            ...GONE_TARGET,
            exists: true,
            moderationState: row.status,
            ownerId: row.ownerId,
            title: row.title,
            text: row.text,
          };
        }
        case "need": {
          const [row] = await this.db
            .select({
              ownerId: neighborhoodNeeds.createdByUserId,
              title: neighborhoodNeeds.title,
              text: neighborhoodNeeds.description,
              status: neighborhoodNeeds.status,
              closeReason: neighborhoodNeeds.closeReason,
              deletedAt: neighborhoodNeeds.deletedAt,
            })
            .from(neighborhoodNeeds)
            .where(eq(neighborhoodNeeds.id, targetId))
            .limit(1);
          if (!row) return GONE_TARGET;
          const deletedAs = row.closeReason === "admin" ? "removed" : "deleted";
          return {
            ...GONE_TARGET,
            exists: true,
            moderationState: row.deletedAt ? deletedAs : row.status,
            ownerId: row.ownerId,
            title: row.title,
            text: row.text,
          };
        }
        case "review": {
          const [row] = await this.db
            .select({
              ownerId: blindReviews.reviewerId,
              text: blindReviews.comment,
              rating: blindReviews.rating,
              releasedAt: blindReviews.releasedAt,
              hiddenAt: blindReviews.hiddenAt,
            })
            .from(blindReviews)
            .where(eq(blindReviews.id, targetId))
            .limit(1);
          if (!row) return GONE_TARGET;
          const visibleAs = row.releasedAt ? "released" : "unreleased";
          return {
            ...GONE_TARGET,
            exists: true,
            moderationState: row.hiddenAt ? "hidden" : visibleAs,
            ownerId: row.ownerId,
            text: row.text,
            rating: row.rating,
          };
        }
        case "profile": {
          const [row] = await this.db
            .select({
              ownerId: user.id,
              title: user.name,
              text: user.bio,
              status: user.status,
              profileImageUrl: user.profileImageUrl,
              image: user.image,
            })
            .from(user)
            .where(eq(user.id, targetId))
            .limit(1);
          if (!row) return GONE_TARGET;
          return {
            ...GONE_TARGET,
            exists: true,
            moderationState: row.status,
            ownerId: row.ownerId,
            title: row.title,
            text: row.text,
            photoUrl: row.profileImageUrl ?? row.image,
          };
        }
        case "conversation": {
          const [row] = await this.db
            .select({ id: conversations.id })
            .from(conversations)
            .where(eq(conversations.id, targetId))
            .limit(1);
          return row ? { ...GONE_TARGET, exists: true } : GONE_TARGET;
        }
      }
    } catch (error) {
      this.handleError(error, "ContentReportDAL.getTargetState");
    }
  }

  private async getReporter(
    userId: string,
  ): Promise<AdminReportDetail["reporter"]> {
    const [row] = await this.db
      .select({ id: user.id, name: user.name })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    if (!row) return null;
    return { ...row, reportsFiled: await this.countByReporter(userId) };
  }

  private async getReportedUser(
    userId: string,
  ): Promise<AdminReportDetail["reportedUser"]> {
    const [row] = await this.db
      .select({
        id: user.id,
        name: user.name,
        status: user.status,
        userType: user.userType,
      })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    if (!row) return null;
    return { ...row, reportsAgainst: await this.countAgainstUser(userId) };
  }
}
