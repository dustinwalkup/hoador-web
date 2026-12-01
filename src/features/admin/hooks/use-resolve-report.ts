import { useQueryClient } from "@tanstack/react-query";
import { useCreateMutation } from "@/lib/react-query/mutation-helpers";
import type {
  ReportOutcome,
  ResolveReportResult,
} from "@/features/safety/schemas/resolve-report.schema";

export interface ResolveReportVariables {
  reportId: string;
  outcome: ReportOutcome;
  removalReason?: string;
  adminNote?: string;
}

/** A failed resolve, with what the dialog needs to place the message. */
export class ResolveReportError extends Error {
  readonly suppressToast = true;
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "ResolveReportError";
  }
}

/** Resolve a report (and every open report on its target). */
export function useResolveReport() {
  const queryClient = useQueryClient();

  return useCreateMutation<ResolveReportResult, ResolveReportVariables>({
    mutationFn: async ({ reportId, ...body }) => {
      const response = await fetch(`/api/admin/reports/${reportId}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new ResolveReportError(
          data.error || "Failed to resolve report",
          response.status,
          data.code,
          data.details?.field,
        );
      }
      return response.json();
    },
    invalidateQueryKeys: [
      ["admin", "reports"],
      ["admin", "badges"],
    ],
    // The dialog shows field errors and the 409 message inline.
    onError: (error) => {
      if (error instanceof ResolveReportError && error.status === 409) {
        // Another admin resolved it first: show the current state.
        queryClient.invalidateQueries({ queryKey: ["admin", "reports"] });
      }
    },
  });
}
