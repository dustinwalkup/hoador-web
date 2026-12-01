import { NextRequest, NextResponse } from "next/server";
import { withRequestLogging } from "@/lib/api/with-request-logging";
import {
  getAuthenticatedUserResponse,
  handleApiError,
  parseFormData,
} from "@/lib/api/route-helpers";
import { ValidationError } from "@/dal/errors";
import { createReportSchema } from "@/features/safety/schemas/report.schema";
import { ContentReportService } from "@/features/safety/services/content-report-service";

/**
 * POST /api/reports
 * Report a listing, service listing, need, review, profile or conversation
 * (HOA-127, Req 1). Body `{targetType, targetId, reason, note?}`.
 *
 * 201 `{reportId, reportedUser: {id, name, isBlocked}}` for a new report; 200
 * with the same body when the reporter already has an open report on the
 * target (Req 1.8).
 *
 * 400 with `details.field` for validation (a note is required for `other`, at
 * most 1,000 characters); 400 `CANNOT_REPORT_OWN_CONTENT`; 404 when the target
 * is missing or the reporter can't see it, identical either way (Req 1.7);
 * 429 `REPORT_LIMIT_REACHED` after 20 reports in 24 hours (Req 1.9).
 *
 * Spec: specs/content-safety/2-design.md § 3
 */
async function postHandler(request: NextRequest) {
  try {
    const authResult = await getAuthenticatedUserResponse();
    if (authResult instanceof NextResponse) return authResult;

    const parsed = createReportSchema.safeParse(await parseFormData(request));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.message ?? "Invalid request body",
        issue?.path[0] !== undefined ? String(issue.path[0]) : undefined,
      );
    }

    const { reportId, created, reportedUser } =
      await ContentReportService.createReport(authResult.userId, parsed.data);

    return NextResponse.json(
      { reportId, reportedUser },
      { status: created ? 201 : 200 },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
export const POST = withRequestLogging(postHandler, "POST /api/reports");
