import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { AdminSidebar } from "../admin-sidebar";
import type { UserProfile } from "@/dal/types";

const mockUseAdminBadges = vi.fn();

vi.mock("@/features/admin/hooks/use-admin-badges", () => ({
  useAdminBadges: () => mockUseAdminBadges(),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/admin/dashboard" }));
vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: (props: { alt: string }) => <img alt={props.alt} />,
}));
vi.mock("@/hooks/use-mobile-sidebar-close", () => ({
  useMobileSidebarClose: () => undefined,
}));
vi.mock("../nav-user", () => ({ NavUser: () => null }));
vi.mock("@/components/ui/sidebar", async () => {
  const React = await import("react");
  const passthrough = ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  );
  return {
    Sidebar: passthrough,
    SidebarContent: passthrough,
    SidebarFooter: passthrough,
    SidebarGroup: passthrough,
    SidebarGroupContent: passthrough,
    SidebarHeader: passthrough,
    SidebarMenu: passthrough,
    SidebarMenuItem: passthrough,
    SidebarMenuButton: passthrough,
    SidebarMenuSub: passthrough,
    SidebarMenuSubItem: passthrough,
    SidebarMenuSubButton: passthrough,
  };
});

const user = { id: "admin-1" } as UserProfile;

function badges(overrides: Record<string, number> = {}) {
  mockUseAdminBadges.mockReturnValue({
    data: {
      pendingListingReviews: 0,
      pendingServiceReviews: 0,
      pendingDisputes: 0,
      openReports: 0,
      ...overrides,
    },
  });
}

describe("AdminSidebar reports item", () => {
  beforeEach(() => vi.clearAllMocks());

  it("links Reports to the queue", () => {
    badges();
    render(<AdminSidebar user={user} />);
    expect(screen.getByRole("link", { name: /^Reports/ })).toHaveAttribute(
      "href",
      "/admin/dashboard/reports",
    );
  });

  it("shows the open reports count badge", () => {
    badges({ openReports: 7 });
    render(<AdminSidebar user={user} />);
    expect(screen.getByTestId("reports-badge")).toHaveTextContent("7");
  });

  it("caps the badge at 99+", () => {
    badges({ openReports: 150 });
    render(<AdminSidebar user={user} />);
    expect(screen.getByTestId("reports-badge")).toHaveTextContent("99+");
  });

  it("hides the badge when nothing is open", () => {
    badges();
    render(<AdminSidebar user={user} />);
    expect(screen.queryByTestId("reports-badge")).not.toBeInTheDocument();
  });
});
