import { NextRequest, NextResponse } from "next/server";
import { withRequestLogging } from "@/lib/api/with-request-logging";
import {
  getAuthenticatedUserResponse,
  handleApiError,
} from "@/lib/api/route-helpers";
import { SafetyService } from "@/features/safety/services/safety-service";

type RouteContext = { params: Promise<{ userId: string }> };

/**
 * GET /api/blocks/[userId]
 * Block preflight for the confirmation sheet (Req 6.2, 6.3).
 *
 * 200 `{blocked, sharedActiveTransaction}`. `blocked` is only the caller's own
 * block on this person, never theirs on the caller. 404 for an unknown user.
 *
 * Spec: specs/content-safety/2-design.md § 3
 */
async function getHandler(_request: NextRequest, { params }: RouteContext) {
  try {
    const authResult = await getAuthenticatedUserResponse();
    if (authResult instanceof NextResponse) return authResult;

    const { userId } = await params;
    const preflight = await SafetyService.getBlockPreflight(
      authResult.userId,
      userId,
    );
    return NextResponse.json(preflight);
  } catch (error) {
    return handleApiError(error);
  }
}
export const GET = withRequestLogging(getHandler, "GET /api/blocks/[userId]");

/**
 * DELETE /api/blocks/[userId]
 * Unblock (Req 8.2): removes the caller's own block. 204, idempotent, and the
 * same for a user the caller never blocked.
 */
async function deleteHandler(_request: NextRequest, { params }: RouteContext) {
  try {
    const authResult = await getAuthenticatedUserResponse();
    if (authResult instanceof NextResponse) return authResult;

    const { userId } = await params;
    await SafetyService.unblock(authResult.userId, userId);
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return handleApiError(error);
  }
}
export const DELETE = withRequestLogging(
  deleteHandler,
  "DELETE /api/blocks/[userId]",
);
