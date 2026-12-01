import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withRequestLogging } from "@/lib/api/with-request-logging";
import { requireAdminResponse, handleApiError } from "@/lib/api/route-helpers";
import { contentReportDAL } from "@/dal";
import { ValidationError } from "@/dal/errors";
import {
  contentReportStatusEnum,
  contentReportTargetEnum,
} from "@/db/schemas/safety.schema";

/**
 * Query for the queue. The cursor is a report id, compared in SQL, so it must
 * be a uuid: anything else is refused here rather than reaching Postgres.
 */
const listReportsQuerySchema = z.object({
  status: z.enum(contentReportStatusEnum.enumValues).optional(),
  targetType: z.enum(contentReportTargetEnum.enumValues).optional(),
  cursor: z.guid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * GET /api/admin/reports
 *
 * The content reports queue (HOA-127, Req 3.2): open reports first, oldest
 * first, each with the number of open reports on its target, filtered by
 * `status` and `targetType` and keyset-paged by `cursor` (the previous page's
 * `nextCursor`). `summary` is the dashboard's open count and the oldest open
 * report's time (Req 3.8).
 *
 * Admins only (Req 3.1). The items carry no note and no snapshot: those are
 * only in the detail (NFR 3).
 */
async function getHandler(request: NextRequest) {
  try {
    const adminError = await requireAdminResponse();
    if (adminError) return adminError;

    const params = Object.fromEntries(request.nextUrl.searchParams);
    const parsed = listReportsQuerySchema.safeParse(params);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.message ?? "Invalid reports query",
        issue?.path[0]?.toString(),
      );
    }

    const [page, open] = await Promise.all([
      contentReportDAL.listForAdmin(parsed.data),
      contentReportDAL.countOpen(),
    ]);

    return NextResponse.json({
      reports: page.items,
      nextCursor: page.nextCursor,
      summary: { openCount: open.count, oldestOpenAt: open.oldestCreatedAt },
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export const GET = withRequestLogging(getHandler, "GET /api/admin/reports");
