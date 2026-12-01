import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withRequestLogging } from "@/lib/api/with-request-logging";
import {
  getAuthenticatedUserResponse,
  handleApiError,
} from "@/lib/api/route-helpers";
import { neighborhoodNeedsDAL } from "@/dal";
import { canViewOwnerItem } from "@/features/community/utils/item-visibility";
import { SafetyService } from "@/features/safety/services/safety-service";
import {
  updateNeed,
  deleteNeed,
} from "@/features/neighborhood-needs/services/neighborhood-needs-service";

const updateNeedSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  description: z.string().min(1).optional(),
  categoryId: z.string().uuid().optional(),
  neededStartDate: z.string().date().nullable().optional(),
  neededEndDate: z.string().date().nullable().optional(),
});

type RouteContext = { params: Promise<{ id: string }> };

/**
 * GET /api/needs/[id]
 * Return need detail. Creator and admins can always view; others need network visibility.
 */
async function getHandler(_request: NextRequest, { params }: RouteContext) {
  try {
    const authResult = await getAuthenticatedUserResponse();
    if (authResult instanceof NextResponse) return authResult;
    const { userId, isAdmin } = authResult;

    const { id } = await params;

    const viewerLocation =
      await neighborhoodNeedsDAL.getUserPrimaryLocation(userId);

    // Linked listings leave out owners blocked with this viewer (HOA-127).
    const detail = await neighborhoodNeedsDAL.getNeedDetail(
      id,
      viewerLocation,
      userId,
    );
    if (!detail) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    if (!isAdmin && detail.createdByUserId !== userId) {
      // Symmetric visibility (same rule as the feed + listing detail): the need
      // is viewable only if BOTH the viewer and the creator are visible in its
      // community, and neither has hidden the other's home community. A
      // viewer-only check leaks needs whose creator is no longer visible (e.g.
      // stale community_visibility after a network move).
      const visible = await canViewOwnerItem(
        userId,
        detail.createdByUserId,
        detail.communityId,
      );
      if (!visible) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }

      // A block either way, or a suspended creator: the same 404 as a missing
      // need (HOA-127, Req 5.1, 7.2). A sibling of the visibility check, never
      // folded into it (D-CS-1). Admins bypass both, as before.
      if (
        !(await SafetyService.isOwnerReachable(userId, detail.createdByUserId))
      ) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }
    }

    return NextResponse.json(detail);
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * PATCH /api/needs/[id]
 * Edit a need. Owner or admin only.
 */
async function patchHandler(request: NextRequest, { params }: RouteContext) {
  try {
    const authResult = await getAuthenticatedUserResponse();
    if (authResult instanceof NextResponse) return authResult;
    const { userId, isAdmin } = authResult;

    const { id } = await params;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const parsed = updateNeedSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Validation failed", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const updated = await updateNeed(id, parsed.data, { userId, isAdmin });
    return NextResponse.json(updated);
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * DELETE /api/needs/[id]
 * Soft delete. Creator or admin (P-E13-4 — this was admin-only, while
 * Req 20.1.3 gives the creator delete alongside edit and close).
 */
async function deleteHandler(_request: NextRequest, { params }: RouteContext) {
  try {
    const authResult = await getAuthenticatedUserResponse();
    if (authResult instanceof NextResponse) return authResult;
    const { userId, isAdmin } = authResult;

    const { id } = await params;

    await deleteNeed(id, { userId, isAdmin });
    return NextResponse.json({ success: true });
  } catch (error) {
    return handleApiError(error);
  }
}

export const GET = withRequestLogging(getHandler, "GET /api/needs/[id]");
export const PATCH = withRequestLogging(patchHandler, "PATCH /api/needs/[id]");
export const DELETE = withRequestLogging(
  deleteHandler,
  "DELETE /api/needs/[id]",
);
