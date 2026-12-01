"use client";

import { useState } from "react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { useAdminBadges } from "@/features/admin/hooks/use-admin-badges";
import { ReportsQueue } from "./reports-queue";

export function ReportsQueueTabs() {
  const [activeTab, setActiveTab] = useState("open");
  const { data: badges } = useAdminBadges();
  const openCount = badges?.openReports ?? 0;

  return (
    <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
      <TabsList className="max-w-96">
        <TabsTrigger value="open" className="flex items-center gap-2">
          Open
          {openCount > 0 && (
            <Badge variant="destructive" className="h-5 min-w-5 px-1.5 text-xs">
              {openCount > 99 ? "99+" : openCount}
            </Badge>
          )}
        </TabsTrigger>
        <TabsTrigger value="resolved">Resolved</TabsTrigger>
      </TabsList>

      <TabsContent value="open" className="mt-6">
        <ReportsQueue status="open" />
      </TabsContent>
      <TabsContent value="resolved" className="mt-6">
        <ReportsQueue status="resolved" />
      </TabsContent>
    </Tabs>
  );
}
