"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  ContentReportStatus,
  ContentReportTargetType,
} from "@/dal/content-report.dal";
import {
  REPORT_OUTCOME_LABEL,
  REPORT_REASON_LABEL,
  REPORT_TARGET_LABEL,
} from "@/features/safety/lib/report-labels";
import { useAdminReports } from "@/features/admin/hooks/use-admin-reports";
import {
  formatReportAge,
  useNow,
  isReportOverdue,
} from "@/features/admin/lib/report-age";

const ALL_TARGETS = "all";

interface ReportsQueueProps {
  status: ContentReportStatus;
}

export function ReportsQueue({ status }: ReportsQueueProps) {
  const [targetType, setTargetType] = useState<ContentReportTargetType | "all">(
    ALL_TARGETS,
  );
  const {
    data,
    isLoading,
    error,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useAdminReports({
    status,
    targetType: targetType === ALL_TARGETS ? undefined : targetType,
  });

  const title = status === "open" ? "Open reports" : "Resolved reports";
  const reports = data?.pages.flatMap((page) => page.reports) ?? [];
  const now = useNow();

  const filter = (
    <Select
      value={targetType}
      onValueChange={(value) =>
        setTargetType(value as ContentReportTargetType | "all")
      }
    >
      <SelectTrigger className="w-48" aria-label="Target type">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL_TARGETS}>All target types</SelectItem>
        {Object.entries(REPORT_TARGET_LABEL).map(([value, label]) => (
          <SelectItem key={value} value={value}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  let body: React.ReactNode;
  if (isLoading) {
    body = (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="text-muted-foreground h-8 w-8 animate-spin" />
      </div>
    );
  } else if (error) {
    body = (
      <div className="text-destructive py-12 text-center">
        <p>Failed to load reports</p>
        <p className="text-muted-foreground mt-2 text-sm">{error.message}</p>
      </div>
    );
  } else if (reports.length === 0) {
    body = (
      <div className="text-muted-foreground py-12 text-center">
        <p>No {status} reports</p>
        <p className="mt-2 text-sm">
          {status === "open"
            ? "Nothing is waiting for review."
            : "No reports match this filter."}
        </p>
      </div>
    );
  } else {
    body = (
      <div className="space-y-3">
        {reports.map((report) => {
          const overdue =
            report.status === "open" && isReportOverdue(report.createdAt, now);
          return (
            <Link
              key={report.id}
              href={`/admin/dashboard/reports/${report.id}`}
              data-testid="report-row"
              className="hover:bg-muted/50 flex flex-col gap-2 rounded-lg border p-4 transition-colors sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">
                    {REPORT_TARGET_LABEL[report.targetType]}
                  </span>
                  <span className="text-muted-foreground text-sm">
                    {REPORT_REASON_LABEL[report.reason]}
                  </span>
                  {overdue && <Badge variant="destructive">Overdue</Badge>}
                </div>
                {report.status === "open" && (
                  <p className="text-muted-foreground text-sm">
                    {report.openReportsOnTarget} open on this target
                  </p>
                )}
              </div>
              <div className="flex items-center gap-3 text-sm">
                {report.outcome && (
                  <Badge variant="secondary">
                    {REPORT_OUTCOME_LABEL[report.outcome]}
                  </Badge>
                )}
                <span className="text-muted-foreground">
                  {formatReportAge(report.createdAt, now)}
                </span>
              </div>
            </Link>
          );
        })}
        {hasNextPage && (
          <div className="flex justify-center pt-2">
            <Button
              variant="outline"
              onClick={() => fetchNextPage()}
              disabled={isFetchingNextPage}
            >
              {isFetchingNextPage ? "Loading..." : "Load more"}
            </Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <CardTitle>{title}</CardTitle>
            <CardDescription>
              {status === "open"
                ? "Oldest first. Reports open more than 24 hours are overdue."
                : "Resolved reports, oldest first."}
            </CardDescription>
          </div>
          {filter}
        </div>
      </CardHeader>
      <CardContent>{body}</CardContent>
    </Card>
  );
}
