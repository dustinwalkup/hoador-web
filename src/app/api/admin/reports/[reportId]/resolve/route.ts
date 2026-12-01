import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withRequestLogging } from "@/lib/api/with-request-logging";
import {
  requireAdminResponse,
  getAuthenticatedUserResponse,
  handleApiError,
} from "@/lib/api/route-helpers";
import { NotFoundError, ValidationError } from "@/dal/errors";
import { ContentReportService } from "@/features/safety/services/content-report-service";
import { resolveReportSchema } from "@/features/safety/schemas/resolve-report.schema";

type RouteContext = { params: Promise<{ reportId: string }> };

/**
 * POST /api/admin/reports/[reportId]/resolve
 *
 * Resolve a report, and every other open report on its target, as Dismiss,
 * Remove content, Suspend user, or both (HOA-127, Req 3.5, 3.6). Body:
 * `{outcome, removalReason?, adminNote?}`. Returns
 * `{resolvedReportIds, outcome, contentRemoved, userSuspended}`.
 *
 * Errors: 400 for an invalid body, a removal without a reason, or removing a
 * conversation (`details.field` names the field); 403 when an admin who isn't
 * a superadmin suspends an admin; 404 for an unknown report; 409
 * `REPORT_ALREADY_RESOLVED` when another admin resolved it first.
 */
async function postHandler(request: NextRequest, context: RouteContext) {
  try {
    const adminError = await requireAdminResponse();
    if (adminError) return adminError;

    const authResult = await getAuthenticatedUserResponse();
    if (authResult instanceof NextResponse) return authResult;
    const { user, userId } = authResult;

    const { reportId } = await context.params;
    // A report id is a uuid; anything else names no report.
    if (!z.guid().safeParse(reportId).success) {
      throw new NotFoundError("Report", reportId);
    }

    const parsed = resolveReportSchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.message ?? "Invalid resolution",
        issue?.path[0]?.toString() ?? "outcome",
      );
    }

    const result = await ContentReportService.resolve(
      { id: userId, isSuperAdmin: user.userType === "superadmin" },
      reportId,
      parsed.data,
    );
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}

export const POST = withRequestLogging(
  postHandler,
  "POST /api/admin/reports/[reportId]/resolve",
);
