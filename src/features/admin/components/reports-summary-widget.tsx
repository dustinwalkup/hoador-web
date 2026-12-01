"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Flag, Loader2 } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ADMIN_REPORTS_QUERY_KEY } from "@/features/admin/hooks/use-admin-reports";
import type { AdminReportsPage } from "@/features/admin/hooks/use-admin-reports";
import {
  formatReportAge,
  useNow,
  isReportOverdue,
} from "@/features/admin/lib/report-age";

export function ReportsSummaryWidget() {
  const now = useNow();
  const {
    data: summary,
    isLoading,
    error,
  } = useQuery<AdminReportsPage["summary"]>({
    queryKey: [...ADMIN_REPORTS_QUERY_KEY, "summary"],
    queryFn: async () => {
      const response = await fetch("/api/admin/reports?status=open&limit=1");
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "Failed to fetch reports summary");
      }
      return ((await response.json()) as AdminReportsPage).summary;
    },
    staleTime: 60 * 1000,
    refetchOnWindowFocus: true,
  });

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Flag className="h-5 w-5" />
            Content Reports
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-center py-8">
            <Loader2 className="text-muted-foreground h-8 w-8 animate-spin" />
          </div>
        </CardContent>
      </Card>
    );
  }

  if (error || !summary) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Flag className="h-5 w-5" />
            Content Reports
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-destructive py-8 text-center">
            <p>Failed to load reports summary</p>
            <p className="text-muted-foreground mt-2 text-sm">
              {error instanceof Error ? error.message : "Unknown error"}
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  const overdue =
    summary.openCount > 0 &&
    summary.oldestOpenAt !== null &&
    isReportOverdue(summary.oldestOpenAt, now);

  return (
    <Card
      data-testid="reports-summary-widget"
      data-overdue={overdue ? "true" : "false"}
      className={
        overdue
          ? "border-red-300 bg-red-50/50 dark:border-red-800 dark:bg-red-950/10"
          : undefined
      }
    >
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle
              className={`flex items-center gap-2 ${
                overdue ? "text-red-700 dark:text-red-400" : ""
              }`}
            >
              <Flag className="h-5 w-5" />
              Content Reports
            </CardTitle>
            <CardDescription>Reports waiting for review</CardDescription>
          </div>
          {overdue && <Badge variant="destructive">Overdue</Badge>}
        </div>
      </CardHeader>
      <CardContent>
        {summary.openCount === 0 ? (
          <p className="text-muted-foreground">No open reports</p>
        ) : (
          <div className="space-y-1">
            <p className="text-2xl font-bold">{summary.openCount}</p>
            <p className="text-muted-foreground text-sm">
              open, oldest {formatReportAge(summary.oldestOpenAt!, now)} old
            </p>
            {overdue && (
              <p className="text-sm font-medium text-red-700 dark:text-red-400">
                The oldest report has been open over 24 hours.
              </p>
            )}
          </div>
        )}
      </CardContent>
      <CardFooter>
        <Button asChild variant="outline" className="w-full">
          <Link href="/admin/dashboard/reports">
            View all reports
            <ArrowRight className="ml-2 h-4 w-4" />
          </Link>
        </Button>
      </CardFooter>
    </Card>
  );
}
