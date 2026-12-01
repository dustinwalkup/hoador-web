import { NextRequest, NextResponse } from "next/server";
import { withRequestLogging } from "@/lib/api/with-request-logging";
import { tryCatch } from "@walkup/walkup-utils";

import {
  requireAdminResponse,
  handleApiError,
  parseFormData,
  getCurrentUserId,
} from "@/lib/api/route-helpers";
import { listingDAL } from "@/dal";
import { sendListingRejectedNotification } from "@/features/listings/notifications/listing-rejected";
import { rejectionReasonSchema } from "@/features/admin/schemas/listing-review.schema";
import { db } from "@/db/db";
import { user } from "@/db/schemas/user.schema";
import { eq } from "drizzle-orm";

/**
 * Reject a listing
 * Requires admin authentication
 */
async function postHandler(
  request: NextRequest,
  { params }: { params: Promise<{ listingId: string }> },
) {
  try {
    // Require admin authentication
    const adminError = await requireAdminResponse();
    if (adminError) {
      return adminError;
    }

    const { listingId } = await params;

    // Parse request body
    const body = await parseFormData(request);
    const { rejectionReason } = body;

    // Validate rejection reason
    if (!rejectionReason || typeof rejectionReason !== "string") {
      return NextResponse.json(
        { error: "Rejection reason is required" },
        { status: 400 },
      );
    }

    const validationResult = rejectionReasonSchema.safeParse(rejectionReason);

    if (!validationResult.success) {
      return NextResponse.json(
        {
          error:
            validationResult.error.issues[0]?.message ||
            "Invalid rejection reason",
        },
        { status: 400 },
      );
    }

    const sanitizedReason = validationResult.data;

    // Get listing details before updating (to get owner info for notification)
    const listing = await listingDAL.getListingById(listingId);

    if (!listing) {
      return NextResponse.json({ error: "Listing not found" }, { status: 404 });
    }

    // Get owner email
    const ownerUser = await db.query.user.findFirst({
      where: eq(user.id, listing.owner.id),
      columns: {
        email: true,
        firstName: true,
        lastName: true,
      },
    });

    if (!ownerUser) {
      return NextResponse.json(
        { error: "Listing owner not found" },
        { status: 404 },
      );
    }

    // Get admin ID
    const adminId = await getCurrentUserId();
    if (!adminId) {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401 },
      );
    }

    // Update approval status
    const { data: updateResult, error: updateError } = await tryCatch(
      listingDAL.updateApprovalStatus(
        listingId,
        "rejected",
        adminId,
        sanitizedReason,
      ),
    );

    if (updateError) {
      return handleApiError(updateError);
    }

    // Idempotent: listing was already rejected (e.g. retry after network error)
    if (!updateResult?.updated) {
      return NextResponse.json({ success: true });
    }

    await sendListingRejectedNotification({
      ownerId: listing.owner.id,
      ownerEmail: ownerUser.email,
      ownerFirstName: ownerUser.firstName,
      listingId: listing.id,
      listingName: listing.name,
      reason: sanitizedReason,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    return handleApiError(error);
  }
}
export const POST = withRequestLogging(
  postHandler,
  "POST /api/admin/listings/[listingId]/reject",
);
