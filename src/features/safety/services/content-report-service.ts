// Filing a report (task 4.3)
import { after } from "next/server";
import { contentReportDAL, userBlockDAL } from "@/dal";
import {
  CannotReportOwnContentError,
  ReportLimitReachedError,
} from "@/dal/errors";
import { resolveReportTarget } from "@/features/safety/lib/report-targets";
import { notifySupportOfReport } from "@/features/safety/notifications/report-created-email";
import type {
  CreateReportInput,
  CreateReportResult,
} from "@/features/safety/schemas/report.schema";
// Resolving a report (task 5.5)
import { db } from "@/db/db";
import type { ContentReportRow } from "@/db/schemas/safety.schema";
import {
  auditLogDAL,
  blindReviewDAL,
  listingDAL,
  neighborhoodNeedsDAL,
  serviceListingDAL,
  userDAL,
} from "@/dal";
import {
  NotFoundError,
  ReportAlreadyResolvedError,
  ValidationError,
} from "@/dal/errors";
import type { DbTransaction } from "@/dal/transaction";
import { rejectionReasonSchema } from "@/features/admin/schemas/listing-review.schema";
import {
  AdminUserService,
  type AdminActor,
} from "@/features/admin/services/admin-user-service";
import { sendListingRejectedNotification } from "@/features/listings/notifications/listing-rejected";
import { sendContentRemovedNotification } from "@/features/safety/notifications/content-removed";
import {
  removesContent,
  suspendsUser,
  type ResolveReportInput,
  type ResolveReportResult,
} from "@/features/safety/schemas/resolve-report.schema";
import { sendListingRejectedNotification as sendServiceListingRejectedNotification } from "@/features/services/notifications/service-notifications";
import { isOwnProfileImagePath } from "@/features/users/lib/profile-image";
import { captureNonCriticalError } from "@/lib/api/route-helpers";
import { deleteFromBlob, pathnameFromBlobUrl } from "@/services/vercel-blob";

/** What a removal did, for the notices and cleanup after the commit. */
interface Removal {
  removed: boolean;
  /** A cleared profile's photo URLs: deleted after commit if they're ours. */
  photoUrls?: (string | null)[];
}

/** Where post-commit failures are reported. Never carries report text. */
const RESOLVE_ROUTE = "POST /api/admin/reports/[reportId]/resolve";

/**
 * Content reports (HOA-127): members file them, admins resolve them.
 *
 * Spec: specs/content-safety/2-design.md § 2 (`content-report-service.ts`)
 */
export class ContentReportService {
  // ── Filing a report (task 4.3) ─────────────────────────────────────────────

  /** At most this many reports per reporter in any 24 hours (Req 1.9). */
  static readonly DAILY_REPORT_LIMIT = 20;
  static readonly REPORT_LIMIT_WINDOW_MS = 24 * 60 * 60 * 1000;

  /**
   * File a report (Req 1). In order: resolve the target through the gates the
   * reporter's own view applies (a 404 when it is missing or not visible,
   * Req 1.7); refuse the reporter's own content (Req 1.2); enforce the daily
   * cap by counting rows, which works outside production too (D-CS-5); then
   * insert, or return the reporter's open report on the same target
   * (`created: false`, Req 1.8).
   *
   * Nobody but support hears about a report: the owner of the target is never
   * notified (Req 1.12).
   *
   * `reportedUser.isBlocked` is only the reporter's own block on the owner, so
   * the app can offer "Also block" (Req 1.10) without disclosing a block the
   * other way.
   */
  static async createReport(
    reporterId: string,
    input: CreateReportInput,
  ): Promise<CreateReportResult> {
    const target = await resolveReportTarget(
      reporterId,
      input.targetType,
      input.targetId,
    );
    if (target.ownerId === reporterId) {
      throw new CannotReportOwnContentError();
    }

    const window = ContentReportService.REPORT_LIMIT_WINDOW_MS;
    const filedToday = await contentReportDAL.countByReporterSince(
      reporterId,
      new Date(Date.now() - window),
    );
    if (filedToday >= ContentReportService.DAILY_REPORT_LIMIT) {
      // The whole window: an upper bound, as the oldest report's age isn't read.
      throw new ReportLimitReachedError(window / 1000);
    }

    const { report, created } = await contentReportDAL.insertIfNoOpenDuplicate({
      reporterId,
      targetType: input.targetType,
      targetId: input.targetId,
      reportedUserId: target.ownerId,
      reason: input.reason,
      note: input.note?.trim() || null,
      snapshot: target.snapshot,
    });

    // Support hears about every new report, including another reporter's on
    // the same target (Req 2.1, 2.4), but not a duplicate. After the response,
    // and a failure never fails the report (Req 2.3).
    if (created) after(() => notifySupportOfReport(report));

    const isBlocked = await userBlockDAL.hasBlocked(reporterId, target.ownerId);

    return {
      reportId: report.id,
      created,
      reportedUser: { id: target.ownerId, name: target.ownerName, isBlocked },
    };
  }

  // ── Resolving a report (task 5.5) ──────────────────────────────────────────

  /**
   * Resolve a report, and with it every other open report on the same target
   * (Req 3.5, 3.6).
   *
   * In one transaction: claim the target's open reports, remove the content
   * (Req 4), suspend the owner through `AdminUserService.setStatus` (its
   * superadmin rule, session revocation and audit row included), and write
   * the `content_report.resolved` audit row (Req 3.7). A refusal at any step,
   * such as a non-superadmin suspending an admin (403), rolls all of it back.
   *
   * The claim is the concurrency guard: of two admins resolving one target,
   * the second claims nothing and gets `REPORT_ALREADY_RESOLVED` (409). It is
   * also a 409 when this report was resolved already but a newer one on the
   * target is open: that one is left for its own decision.
   *
   * Content that is already gone, or already removed, is resolved without a
   * removal and without a notice. After the commit, never failing the
   * resolution: the owner's notice, and the deletion of a cleared profile
   * photo when it is our own blob (a sign-in provider's photo is only
   * cleared).
   */
  static async resolve(
    actor: AdminActor,
    reportId: string,
    input: ResolveReportInput,
  ): Promise<ResolveReportResult> {
    const detail = await contentReportDAL.getForAdmin(reportId);
    if (!detail) throw new NotFoundError("Report", reportId);
    const { report } = detail;

    const removalReason = ContentReportService.removalReasonFor(
      report.targetType,
      input,
    );
    const suspendedUserId = suspendsUser(input.outcome)
      ? report.reportedUserId
      : null;

    const { resolvedReportIds, removal } = await db.transaction(async (tx) => {
      const claimed = await contentReportDAL.claimOpenForTarget(
        report.targetType,
        report.targetId,
        {
          outcome: input.outcome,
          resolvedBy: actor.id,
          removalReason,
          adminNote: input.adminNote || null,
        },
        tx,
      );
      if (!claimed.includes(report.id)) throw new ReportAlreadyResolvedError();

      const removal: Removal = removalReason
        ? await ContentReportService.removeTarget(
            report,
            actor.id,
            removalReason,
            tx,
          )
        : { removed: false };

      if (suspendedUserId) {
        await AdminUserService.setStatus(actor, suspendedUserId, "suspended", {
          tx,
        });
      }

      // The decision, not its text: the note and the reason stay on the
      // report rows (NFR 3).
      await auditLogDAL.create(
        {
          entityType: "content_report",
          entityId: report.id,
          action: "content_report.resolved",
          userId: actor.id,
          metadata: {
            reportIds: claimed,
            outcome: input.outcome,
            targetType: report.targetType,
            targetId: report.targetId,
          },
        },
        tx,
      );

      return { resolvedReportIds: claimed, removal };
    });

    if (removalReason && removal.removed) {
      await Promise.all([
        ContentReportService.notifyOwnerOfRemoval(report, removalReason).catch(
          (error) =>
            captureNonCriticalError(error, {
              route: RESOLVE_ROUTE,
              action: "notify_owner_content_removed",
            }),
        ),
        ...ContentReportService.deleteOwnPhotos(report.targetId, removal),
      ]);
    }

    return {
      resolvedReportIds,
      outcome: input.outcome,
      contentRemoved: removal.removed,
      userSuspended: suspendedUserId !== null,
    };
  }

  /**
   * The removal reason the owner will see, or null when the outcome removes
   * nothing. A removal needs one, under the review queue's rules (10 to 1,000
   * characters); a conversation can't be removed (Req 3.5).
   */
  private static removalReasonFor(
    targetType: ContentReportRow["targetType"],
    input: ResolveReportInput,
  ): string | null {
    if (!removesContent(input.outcome)) return null;
    if (targetType === "conversation") {
      throw new ValidationError(
        "A conversation can't be removed. Dismiss the report or suspend the user.",
        "outcome",
      );
    }
    if (!input.removalReason?.trim()) {
      throw new ValidationError(
        "A removal reason is required to remove content.",
        "removalReason",
      );
    }
    const parsed = rejectionReasonSchema.safeParse(input.removalReason);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.issues[0]?.message ?? "Invalid removal reason",
        "removalReason",
      );
    }
    return parsed.data;
  }

  /** Take the target down on the resolve transaction (Req 4.1-4.5). */
  private static async removeTarget(
    report: ContentReportRow,
    adminId: string,
    reason: string,
    tx: DbTransaction,
  ): Promise<Removal> {
    const { targetId } = report;
    switch (report.targetType) {
      case "listing":
        return listingDAL.adminRemoveListing(targetId, adminId, reason, tx);
      case "service_listing":
        return serviceListingDAL.adminRemove(targetId, adminId, reason, tx);
      case "need":
        return neighborhoodNeedsDAL.adminRemoveNeed(targetId, tx);
      case "review": {
        const { hidden, revieweeId } = await blindReviewDAL.hide(
          targetId,
          adminId,
          reason,
          tx,
        );
        // The cached rating must never show the hidden review after commit.
        if (hidden && revieweeId) {
          await userDAL.updateReviewAggregate(revieweeId, tx);
        }
        return { removed: hidden };
      }
      case "profile": {
        const cleared = await userDAL.adminClearProfile(targetId, tx);
        return {
          removed: cleared.cleared,
          photoUrls: [cleared.previousProfileImageUrl, cleared.previousImage],
        };
      }
      case "conversation":
        // `removalReasonFor` refuses this before the transaction opens.
        throw new ValidationError(
          "A conversation can't be removed.",
          "outcome",
        );
    }
  }

  /**
   * Tell the owner their content was removed, and why (Req 4). Listings and
   * service listings get each one's existing "needs changes" notice, so the
   * owner can edit and resubmit; needs, reviews and profiles get
   * `content_removed` (D-CS-8). The reporter is never told (Req 1.12).
   */
  private static async notifyOwnerOfRemoval(
    report: ContentReportRow,
    reason: string,
  ): Promise<void> {
    const { targetType, targetId } = report;
    switch (targetType) {
      case "listing": {
        const listing = await contentReportDAL.getTargetState(
          targetType,
          targetId,
        );
        if (!listing.ownerId) return;
        const owner = await userDAL.getUserById(listing.ownerId);
        await sendListingRejectedNotification({
          ownerId: owner.id,
          ownerEmail: owner.email,
          ownerFirstName: owner.firstName,
          listingId: targetId,
          listingName: listing.title ?? "your listing",
          reason,
        });
        return;
      }
      case "service_listing": {
        const listing = await serviceListingDAL.getById(targetId);
        if (!listing) return;
        await sendServiceListingRejectedNotification(
          listing.providerId,
          listing,
          reason,
        );
        return;
      }
      case "need":
      case "review":
      case "profile": {
        const target = await contentReportDAL.getTargetState(
          targetType,
          targetId,
        );
        if (!target.ownerId) return;
        await sendContentRemovedNotification({
          userId: target.ownerId,
          targetType,
          reason,
        });
        return;
      }
      case "conversation":
        return;
    }
  }

  /**
   * Delete a cleared profile's photos that are our own blobs under the user's
   * prefix. A sign-in provider's photo URL is only cleared, never fetched.
   * Each deletion's failure is captured; none rejects.
   */
  private static deleteOwnPhotos(
    userId: string,
    removal: Removal,
  ): Promise<void>[] {
    const ownPhotos = new Set(
      (removal.photoUrls ?? []).filter(
        (url): url is string => !!url && isOwnProfileImagePath(url, userId),
      ),
    );
    return [...ownPhotos].map((url) =>
      deleteFromBlob(pathnameFromBlobUrl(url)).catch((error) =>
        captureNonCriticalError(error, {
          route: RESOLVE_ROUTE,
          action: "delete_removed_profile_photo",
        }),
      ),
    );
  }
}
