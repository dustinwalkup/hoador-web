import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withRequestLogging } from "@/lib/api/with-request-logging";
import {
  getAuthenticatedUserResponse,
  handleApiError,
  parseFormData,
} from "@/lib/api/route-helpers";
import { userBlockDAL } from "@/dal";
import { ValidationError } from "@/dal/errors";
import { SafetyService } from "@/features/safety/services/safety-service";

const blockUserSchema = z.object({
  userId: z.string().min(1, "userId is required"),
});

/**
 * GET /api/blocks
 * The people the caller blocked, newest first (Req 8.1). Only blocks the
 * caller created; who blocked them is never listed (Req 8.4).
 *
 * 200 `{blocks: [{user: {id, name, firstName, lastName, avatar}, blockedAt}]}`
 *
 * Spec: specs/content-safety/2-design.md § 3
 */
async function getHandler() {
  try {
    const authResult = await getAuthenticatedUserResponse();
    if (authResult instanceof NextResponse) return authResult;

    const blocks = await userBlockDAL.listBlockedBy(authResult.userId);
    return NextResponse.json({ blocks });
  } catch (error) {
    return handleApiError(error);
  }
}
export const GET = withRequestLogging(getHandler, "GET /api/blocks");

/**
 * POST /api/blocks
 * Block a user (Req 6.4). Body `{userId}`.
 *
 * 201 `{blocked: true}` for a new block; 200 with the same body when already
 * blocked. 400 `CANNOT_BLOCK_SELF`; 404 for an unknown user. The blocked
 * person is not notified (Req 6.6).
 */
async function postHandler(request: NextRequest) {
  try {
    const authResult = await getAuthenticatedUserResponse();
    if (authResult instanceof NextResponse) return authResult;

    const parsed = blockUserSchema.safeParse(await parseFormData(request));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.message ?? "Invalid request body",
        "userId",
      );
    }

    const { created } = await SafetyService.block(
      authResult.userId,
      parsed.data.userId,
    );
    return NextResponse.json(
      { blocked: true },
      { status: created ? 201 : 200 },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
export const POST = withRequestLogging(postHandler, "POST /api/blocks");
