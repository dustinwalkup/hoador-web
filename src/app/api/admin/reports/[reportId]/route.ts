import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withRequestLogging } from "@/lib/api/with-request-logging";
import { requireAdminResponse, handleApiError } from "@/lib/api/route-helpers";
import { contentReportDAL } from "@/dal";
import { NotFoundError } from "@/dal/errors";

type RouteContext = { params: Promise<{ reportId: string }> };

/**
 * GET /api/admin/reports/[reportId]
 *
 * One report for the admin detail (HOA-127, Req 3.4): the report with its
 * snapshot and the reporter's note, every other report on the same target
 * (open and resolved), the target's current state, the reporter with the
 * number of reports they've filed, and the reported user with their status,
 * role and the number of reports against them.
 *
 * `currentState` is read by id with no viewer filters (D-CS-13), so content a
 * viewer gate would hide still shows here, with its moderation state.
 *
 * Admins only. Snapshots and notes leave the server only through admin routes
 * like this one, and are never logged (NFR 3).
 */
async function getHandler(_request: NextRequest, context: RouteContext) {
  try {
    const adminError = await requireAdminResponse();
    if (adminError) return adminError;

    const { reportId } = await context.params;
    // A report id is a uuid; anything else names no report.
    if (!z.guid().safeParse(reportId).success) {
      throw new NotFoundError("Report", reportId);
    }

    const detail = await contentReportDAL.getForAdmin(reportId);
    if (!detail) throw new NotFoundError("Report", reportId);

    const currentState = await contentReportDAL.getTargetState(
      detail.report.targetType,
      detail.report.targetId,
    );

    return NextResponse.json({
      report: detail.report,
      otherReports: detail.otherReports,
      currentState,
      reporter: detail.reporter,
      reportedUser: detail.reportedUser,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export const GET = withRequestLogging(
  getHandler,
  "GET /api/admin/reports/[reportId]",
);
