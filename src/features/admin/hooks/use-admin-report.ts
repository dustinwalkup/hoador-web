import { useQuery } from "@tanstack/react-query";
import type {
  AdminReportDetail,
  ReportTargetState,
} from "@/dal/content-report.dal";

/** `GET /api/admin/reports/[reportId]` (HOA-127, Req 3.4). */
export interface AdminReportDetailResponse extends AdminReportDetail {
  currentState: ReportTargetState;
}

/** Fetch one report for the admin detail page: snapshot, state, panels. */
export function useAdminReport(reportId: string) {
  return useQuery<AdminReportDetailResponse>({
    queryKey: ["admin", "reports", reportId],
    queryFn: async () => {
      const response = await fetch(`/api/admin/reports/${reportId}`);
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || "Failed to fetch report");
      }
      return response.json();
    },
    staleTime: 30 * 1000,
  });
}
