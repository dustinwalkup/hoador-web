import { useInfiniteQuery } from "@tanstack/react-query";
import type {
  AdminReportListItem,
  ContentReportStatus,
  ContentReportTargetType,
} from "@/dal/content-report.dal";

/** Prefix for every admin reports query; invalidate it after a resolve. */
export const ADMIN_REPORTS_QUERY_KEY = ["admin", "reports"] as const;

/** A queue row as it arrives over JSON: dates are ISO strings. */
export type AdminReportRow = Omit<
  AdminReportListItem,
  "createdAt" | "resolvedAt"
> & {
  createdAt: string;
  resolvedAt: string | null;
};

export interface AdminReportsPage {
  reports: AdminReportRow[];
  nextCursor: string | null;
  summary: { openCount: number; oldestOpenAt: string | null };
}

export interface AdminReportsFilter {
  status?: ContentReportStatus;
  targetType?: ContentReportTargetType;
}

const PAGE_SIZE = 50;

/** The content reports queue, keyset-paged by the API's `nextCursor`. */
export function useAdminReports(filter: AdminReportsFilter = {}) {
  return useInfiniteQuery<AdminReportsPage, Error>({
    queryKey: [...ADMIN_REPORTS_QUERY_KEY, "list", filter],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (filter.status) params.set("status", filter.status);
      if (filter.targetType) params.set("targetType", filter.targetType);
      if (pageParam) params.set("cursor", pageParam as string);

      const response = await fetch(`/api/admin/reports?${params}`);
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || "Failed to fetch reports");
      }
      return response.json() as Promise<AdminReportsPage>;
    },
    getNextPageParam: (last) => last.nextCursor,
    staleTime: 10 * 1000,
    refetchOnWindowFocus: true,
  });
}
