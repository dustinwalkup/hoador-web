"use client";

import { useState, type ReactNode } from "react";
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
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  useAdminReport,
  type AdminReportDetailResponse,
} from "@/features/admin/hooks/use-admin-report";
import { ResolveReportDialog } from "@/features/admin/components/content-reports/resolve-report-dialog";
import {
  REPORT_OUTCOME_LABEL,
  REPORT_REASON_LABEL,
  REPORT_TARGET_LABEL,
} from "@/features/safety/lib/report-labels";
import type { ReportSnapshot } from "@/features/safety/types";

// Every user-supplied string below renders as a React text node, never HTML.

function formatDate(value: string | Date): string {
  return new Date(value).toLocaleString();
}

function Text({ children }: { children: string | null }) {
  if (!children) return <p className="text-muted-foreground text-sm">None</p>;
  return <p className="text-sm break-words whitespace-pre-wrap">{children}</p>;
}

function Images({ urls }: { urls: string[] }) {
  if (urls.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {urls.map((url, i) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={url}
          src={url}
          alt={`Snapshot ${i + 1}`}
          className="h-24 w-24 rounded-md object-cover"
        />
      ))}
    </div>
  );
}

function SnapshotView({ snapshot }: { snapshot: ReportSnapshot }) {
  switch (snapshot.targetType) {
    case "listing":
    case "service_listing":
      return (
        <div className="space-y-2">
          <p className="font-medium">{snapshot.title}</p>
          <Text>{snapshot.description}</Text>
          <Images urls={snapshot.imageUrls} />
        </div>
      );
    case "need":
      return (
        <div className="space-y-2">
          <p className="font-medium">{snapshot.title}</p>
          <Text>{snapshot.description}</Text>
        </div>
      );
    case "review":
      return (
        <div className="space-y-2">
          <p className="font-medium">{snapshot.rating} / 5</p>
          <Text>{snapshot.comment}</Text>
        </div>
      );
    case "profile":
      return (
        <div className="space-y-2">
          {snapshot.photoUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={snapshot.photoUrl}
              alt="Snapshot profile"
              className="h-16 w-16 rounded-full object-cover"
            />
          )}
          <p className="font-medium">{snapshot.name}</p>
          <Text>{snapshot.bio}</Text>
        </div>
      );
    case "conversation":
      return (
        <ol className="space-y-2">
          {snapshot.messages.map((m, i) => (
            <li key={i} className="rounded-md border p-2">
              <p className="text-muted-foreground text-xs">
                {m.senderId ? `User ${m.senderId.slice(0, 8)}` : "Deleted user"}
                {" · "}
                {formatDate(m.createdAt)}
              </p>
              <Text>{m.content}</Text>
            </li>
          ))}
        </ol>
      );
  }
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-1 text-sm">{children}</CardContent>
    </Card>
  );
}

function DetailBody({ data }: { data: AdminReportDetailResponse }) {
  const [resolveOpen, setResolveOpen] = useState(false);
  const { report, otherReports, currentState, reporter, reportedUser } = data;
  const snapshot = report.snapshot;
  const isOpen = report.status === "open";

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>
                {REPORT_TARGET_LABEL[report.targetType]} report
              </CardTitle>
              <CardDescription>
                {REPORT_REASON_LABEL[report.reason]} · filed{" "}
                {formatDate(report.createdAt)}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant={isOpen ? "default" : "secondary"}>
                {isOpen
                  ? "Open"
                  : report.outcome
                    ? REPORT_OUTCOME_LABEL[report.outcome]
                    : "Resolved"}
              </Badge>
              {isOpen && (
                <Button type="button" onClick={() => setResolveOpen(true)}>
                  Resolve
                </Button>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
          <h3 className="text-sm font-medium">Reporter&apos;s note</h3>
          <Text>{report.note}</Text>
          {!isOpen && report.removalReason && (
            <>
              <h3 className="text-sm font-medium">Reason shown to the owner</h3>
              <Text>{report.removalReason}</Text>
            </>
          )}
          {!isOpen && report.adminNote && (
            <>
              <h3 className="text-sm font-medium">Internal note</h3>
              <Text>{report.adminNote}</Text>
            </>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Panel title="Snapshot at the time of the report">
          <SnapshotView snapshot={snapshot} />
        </Panel>
        <Panel title="Current state">
          {currentState.exists ? (
            <>
              <p>Still exists</p>
              {currentState.moderationState && (
                <p>
                  Moderation state:{" "}
                  <Badge variant="outline">
                    {currentState.moderationState}
                  </Badge>
                </p>
              )}
              {currentState.title && (
                <p className="font-medium">{currentState.title}</p>
              )}
              {currentState.rating !== null && <p>{currentState.rating} / 5</p>}
              {currentState.text && <Text>{currentState.text}</Text>}
            </>
          ) : (
            <p>The content no longer exists.</p>
          )}
        </Panel>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Panel title="Reporter">
          {reporter ? (
            <>
              <Link
                href={`/admin/dashboard/user/${reporter.id}`}
                className="font-medium underline"
              >
                {reporter.name}
              </Link>
              <p>Reports filed: {reporter.reportsFiled}</p>
            </>
          ) : (
            <p className="text-muted-foreground">Account deleted</p>
          )}
        </Panel>
        <Panel title="Reported user">
          {reportedUser ? (
            <>
              <Link
                href={`/admin/dashboard/user/${reportedUser.id}`}
                className="font-medium underline"
              >
                {reportedUser.name}
              </Link>
              <p>
                Status:{" "}
                <Badge
                  variant={
                    reportedUser.status === "suspended"
                      ? "destructive"
                      : "outline"
                  }
                >
                  {reportedUser.status}
                </Badge>
              </p>
              <p>Role: {reportedUser.userType}</p>
              <p>Reports against: {reportedUser.reportsAgainst}</p>
            </>
          ) : (
            <p className="text-muted-foreground">Account deleted</p>
          )}
        </Panel>
      </div>

      <Panel title={`Other reports on this target (${otherReports.length})`}>
        {otherReports.length === 0 ? (
          <p className="text-muted-foreground">No other reports.</p>
        ) : (
          <ul className="space-y-1">
            {otherReports.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <Link
                  href={`/admin/dashboard/reports/${r.id}`}
                  className="underline"
                >
                  {REPORT_REASON_LABEL[r.reason]}
                </Link>
                <span className="text-muted-foreground">
                  {formatDate(r.createdAt)}
                </span>
                <Badge variant={r.status === "open" ? "default" : "secondary"}>
                  {r.status === "open"
                    ? "Open"
                    : r.outcome
                      ? REPORT_OUTCOME_LABEL[r.outcome]
                      : "Resolved"}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <ResolveReportDialog
        reportId={report.id}
        targetType={report.targetType}
        open={resolveOpen}
        onOpenChange={setResolveOpen}
      />
    </div>
  );
}

export function ReportDetail({ reportId }: { reportId: string }) {
  const { data, isLoading, error } = useAdminReport(reportId);

  if (isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="text-muted-foreground h-6 w-6 animate-spin" />
      </div>
    );
  }
  if (error || !data) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {error instanceof Error ? error.message : "Report not found"}
        </AlertDescription>
      </Alert>
    );
  }
  return <DetailBody data={data} />;
}
