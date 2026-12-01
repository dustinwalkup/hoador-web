import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReportsSummaryWidget } from "../reports-summary-widget";

const mockFetch = vi.fn();
global.fetch = mockFetch;

const NOW = new Date("2026-12-01T12:00:00.000Z");
const hoursAgo = (h: number, m = 0) =>
  new Date(NOW.getTime() - h * 3600_000 - m * 60_000).toISOString();

function respond(openCount: number, oldestOpenAt: string | null) {
  mockFetch.mockResolvedValue({
    ok: true,
    json: async () => ({
      reports: [],
      nextCursor: null,
      summary: { openCount, oldestOpenAt },
    }),
  });
}

function renderWidget() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ReportsSummaryWidget />
    </QueryClientProvider>,
  );
}

describe("ReportsSummaryWidget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the open count and links to the queue", async () => {
    respond(4, hoursAgo(3));
    renderWidget();
    expect(await screen.findByText("4")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /View all reports/ }),
    ).toHaveAttribute("href", "/admin/dashboard/reports");
    expect(screen.getByTestId("reports-summary-widget")).toHaveAttribute(
      "data-overdue",
      "false",
    );
    expect(screen.queryByText(/over 24 hours/i)).not.toBeInTheDocument();
  });

  it("highlights when the oldest open report is over 24 hours", async () => {
    respond(2, hoursAgo(24, 1));
    renderWidget();
    expect(await screen.findByText(/over 24 hours/i)).toBeInTheDocument();
    expect(screen.getByTestId("reports-summary-widget")).toHaveAttribute(
      "data-overdue",
      "true",
    );
  });

  it("does not highlight just under 24 hours", async () => {
    respond(2, hoursAgo(23, 59));
    renderWidget();
    await screen.findByText("2");
    expect(screen.getByTestId("reports-summary-widget")).toHaveAttribute(
      "data-overdue",
      "false",
    );
  });

  it("shows an all-clear state with no open reports", async () => {
    respond(0, null);
    renderWidget();
    expect(await screen.findByText("No open reports")).toBeInTheDocument();
  });
});
