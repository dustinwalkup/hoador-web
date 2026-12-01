import { NextRequest, NextResponse } from "next/server";
import { withRequestLogging } from "@/lib/api/with-request-logging";
import { tryCatch } from "@walkup/walkup-utils";
import {
  handleApiError,
  requireAuthResponse,
  getClientIP,
  getUserAgent,
  parseFormData,
  getCurrentUserId,
} from "@/lib/api/route-helpers";
import { serviceListingDAL } from "@/dal";
import { canViewOwnerItem } from "@/features/community/utils/item-visibility";
import { SafetyService } from "@/features/safety/services/safety-service";
import { patchServiceListingSchema } from "@/features/services/lib/service-api-schemas";
import { ServiceListingService } from "@/features/services/services/service-listing-service";
import { toServiceListingDetailResponse } from "@/features/services/lib/service-listing-response";

/**
 * GET /api/services/listings/[id]
 * Listing detail. Viewable by the provider always; otherwise only when the
 * listing is active AND both the viewer and the provider are visible in the
 * listing's home community (symmetric per-community visibility, R5).
 */
async function getHandler(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const authError = await requireAuthResponse();
    if (authError) return authError;

    const userId = await getCurrentUserId();
    if (!userId) {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401 },
      );
    }

    const { id } = await params;

    const { data: listing, error } = await tryCatch(
      serviceListingDAL.getById(id),
    );

    if (error) {
      return handleApiError(error);
    }

    if (!listing) {
      return NextResponse.json({ error: "Listing not found" }, { status: 404 });
    }

    const isProvider = listing.providerId === userId;
    let canView = isProvider;
    if (!canView && listing.status === "active") {
      // Both visible in the listing's community, and neither has hidden the
      // other's home community (SETTINGS-004).
      canView = await canViewOwnerItem(
        userId,
        listing.providerId,
        listing.communityId,
      );
    }
    if (!canView) {
      return NextResponse.json(
        { error: "You cannot view this listing" },
        { status: 403 },
      );
    }

    // A block either way, or a suspended provider: the same 404 as a missing
    // listing (HOA-127, Req 5.1, 7.2). A sibling of the visibility check,
    // never folded into it (D-CS-1).
    await SafetyService.assertOwnerReachable(
      userId,
      listing.providerId,
      "Listing",
    );

    // `isProvider` is decided here rather than left to the client comparing
    // `providerId` against its own session — the `isOwner` precedent from
    // P-E6-1, and the same reasoning as `viewerRole` on booking detail. It also
    // lets the booking CTA explain itself before someone walks into a
    // four-step flow the preview will then refuse (mobile P-E9-7, Req 11.1).
    //
    // Never the raw DAL row: moderation notes are provider-only (PRIV-03).
    return NextResponse.json({
      ...toServiceListingDetailResponse(listing, isProvider),
      isProvider,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * PATCH /api/services/listings/[id]
 * Provider updates their listing.
 */
async function patchHandler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const authError = await requireAuthResponse();
    if (authError) return authError;

    const userId = await getCurrentUserId();
    if (!userId) {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401 },
      );
    }

    const { id } = await params;
    const body = await parseFormData(request);
    const parsed = patchServiceListingSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Validation failed",
          details: parsed.error.flatten(),
        },
        { status: 400 },
      );
    }

    const ipAddress = getClientIP(request);
    const userAgent = getUserAgent(request);

    const d = parsed.data;
    const updates = {
      ...d,
      ...(d.price !== undefined ? { price: String(d.price) } : {}),
    } as Parameters<typeof ServiceListingService.editListing>[2];

    const { data, error } = await tryCatch(
      ServiceListingService.editListing(id, userId, updates, {
        ipAddress,
        userAgent,
      }),
    );

    if (error) {
      return handleApiError(error);
    }

    return NextResponse.json(data);
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * DELETE /api/services/listings/[id]
 * Provider deletes their listing when no bookings exist.
 */
async function deleteHandler(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const authError = await requireAuthResponse();
    if (authError) return authError;

    const userId = await getCurrentUserId();
    if (!userId) {
      return NextResponse.json(
        { error: "Authentication required" },
        { status: 401 },
      );
    }

    const { id } = await params;
    const ipAddress = getClientIP(request);
    const userAgent = getUserAgent(request);

    const { error } = await tryCatch(
      ServiceListingService.deleteListing(id, userId, {
        ipAddress,
        userAgent,
      }),
    );

    if (error) {
      return handleApiError(error);
    }

    return NextResponse.json({ success: true as const });
  } catch (error) {
    return handleApiError(error);
  }
}

export const GET = withRequestLogging(
  getHandler,
  "GET /api/services/listings/[id]",
);
export const PATCH = withRequestLogging(
  patchHandler,
  "PATCH /api/services/listings/[id]",
);
export const DELETE = withRequestLogging(
  deleteHandler,
  "DELETE /api/services/listings/[id]",
);
