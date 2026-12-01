import { NextResponse } from "next/server";
import { withRequestLogging } from "@/lib/api/with-request-logging";
import { requireAdminResponse, handleApiError } from "@/lib/api/route-helpers";
import {
  listingDAL,
  disputeDAL,
  serviceListingDAL,
  contentReportDAL,
} from "@/dal";

export interface AdminBadges {
  pendingListingReviews: number;
  pendingServiceReviews: number;
  pendingDisputes: number;
  /** Open content reports (HOA-127, Req 3.8). */
  openReports: number;
}

/**
 * GET /api/admin/badges
 *
 * Single-round-trip consolidation of the sidebar counts (pending listing
 * reviews, pending service reviews, pending disputes, open content reports).
 * Pays the admin auth tax once instead of three times.
 */
async function getHandler() {
  try {
    const adminError = await requireAdminResponse();
    if (adminError) return adminError;

    const [
      pendingListingReviews,
      pendingServiceReviews,
      pendingDisputes,
      openReports,
    ] = await Promise.all([
      listingDAL.countPendingReviews(),
      serviceListingDAL.countPendingApprovals(),
      disputeDAL.countPendingDisputes(),
      contentReportDAL.countOpen().then((open) => open.count),
    ]);

    return NextResponse.json({
      pendingListingReviews,
      pendingServiceReviews,
      pendingDisputes,
      openReports,
    } satisfies AdminBadges);
  } catch (error) {
    return handleApiError(error);
  }
}

export const GET = withRequestLogging(getHandler, "GET /api/admin/badges");
