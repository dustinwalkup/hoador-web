export const dynamic = "force-dynamic";

import { redirect } from "next/navigation";
import { requireAdmin } from "@/features/auth/utils/guards";
import { PageHeader } from "@/components/page-header";
import { ReportsQueueTabs } from "@/features/admin/components/content-reports/reports-queue-tabs";

export const metadata = {
  title: "Admin - Reports",
  description: "Review reports of content and users",
};

export default async function AdminReportsPage() {
  try {
    await requireAdmin();
  } catch {
    redirect("/dashboard");
  }

  return (
    <div className="page-container">
      <PageHeader
        title="Reports"
        description="Review reports of content and users. Aim to act within 24 hours."
      />
      <ReportsQueueTabs />
    </div>
  );
}
