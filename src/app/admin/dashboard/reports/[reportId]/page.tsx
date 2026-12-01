export const dynamic = "force-dynamic";

import { redirect } from "next/navigation";
import { requireAdmin } from "@/features/auth/utils/guards";
import { PageHeader } from "@/components/page-header";
import { ReportDetail } from "@/features/admin/components/content-reports/report-detail";

export const metadata = {
  title: "Admin - Report Detail",
  description: "Review and resolve a content report",
};

export default async function AdminReportDetailPage({
  params,
}: {
  params: Promise<{ reportId: string }>;
}) {
  try {
    await requireAdmin();
  } catch {
    redirect("/dashboard");
  }

  const { reportId } = await params;

  return (
    <div className="page-container">
      <PageHeader
        title="Report detail"
        description="Review the reported content and resolve the report"
      />
      <ReportDetail reportId={reportId} />
    </div>
  );
}
