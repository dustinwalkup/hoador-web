import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReportsQueue } from "../reports-queue";
import { ReportsQueueTabs } from "../reports-queue-tabs";

const mockFetch = vi.fn();
global.fetch = mockFetch;

const NOW = new Date("2026-12-01T12:00:00.000Z");
const hoursAgo = (h: number, extraMinutes = 0) =>
  new Date(NOW.getTime() - h * 3600_000 - extraMinutes * 60_000).toISOString();

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    targetType: "listing",
    targetId: "22222222-2222-4222-8222-222222222222",
    reason: "spam_scam",
    status: "open",
    outcome: null,
    reporterId: "u1",
    reportedUserId: "u2",
    createdAt: hoursAgo(2),
    resolvedAt: null,
    openReportsOnTarget: 1,
    ...overrides,
  };
}

function respond(reports: unknown[], nextCursor: string | null = null) {
  return {
    ok: true,
    json: async () => ({
      reports,
      nextCursor,
      summary: { openCount: reports.length, oldestOpenAt: null },
    }),
  };
}

function renderWithClient(ui: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

describe("ReportsQueue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Only Date is faked, so promises and testing-library timers keep working.
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows target, reason, age and open count, linking to the detail page", async () => {
    mockFetch.mockResolvedValue(
      respond([row({ openReportsOnTarget: 3, createdAt: hoursAgo(5) })]),
    );
    renderWithClient(<ReportsQueue status="open" />);

    const link = await screen.findByRole("link", { name: /Listing/ });
    expect(link).toHaveAttribute(
      "href",
      "/admin/dashboard/reports/11111111-1111-4111-8111-111111111111",
    );
    expect(screen.getByText("Spam or scam")).toBeInTheDocument();
    expect(screen.getByText("5h")).toBeInTheDocument();
    expect(screen.getByText("3 open on this target")).toBeInTheDocument();
  });

  it("requests the status and target filter from the API", async () => {
    mockFetch.mockResolvedValue(respond([row()]));
    renderWithClient(<ReportsQueue status="resolved" />);
    await screen.findByRole("link", { name: /Listing/ });
    expect(mockFetch.mock.calls[0][0]).toContain("status=resolved");
    expect(mockFetch.mock.calls[0][0]).not.toContain("targetType");
  });

  it("flags a report open just over 24 hours as Overdue", async () => {
    mockFetch.mockResolvedValue(respond([row({ createdAt: hoursAgo(24, 1) })]));
    renderWithClient(<ReportsQueue status="open" />);
    expect(await screen.findByText("Overdue")).toBeInTheDocument();
  });

  it("does not flag a report open just under 24 hours", async () => {
    mockFetch.mockResolvedValue(
      respond([row({ createdAt: hoursAgo(23, 59) })]),
    );
    renderWithClient(<ReportsQueue status="open" />);
    await screen.findByRole("link", { name: /Listing/ });
    expect(screen.queryByText("Overdue")).not.toBeInTheDocument();
  });

  it("never flags a resolved report as Overdue and shows its outcome", async () => {
    mockFetch.mockResolvedValue(
      respond([
        row({
          status: "resolved",
          outcome: "content_removed",
          createdAt: hoursAgo(100),
          resolvedAt: hoursAgo(1),
        }),
      ]),
    );
    renderWithClient(<ReportsQueue status="resolved" />);
    expect(await screen.findByText("Content removed")).toBeInTheDocument();
    expect(screen.queryByText("Overdue")).not.toBeInTheDocument();
  });

  it("refetches with the chosen target type", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mockFetch.mockResolvedValue(respond([row()]));
    renderWithClient(<ReportsQueue status="open" />);
    await screen.findByRole("link", { name: /Listing/ });

    await user.click(screen.getByRole("combobox", { name: /target type/i }));
    await user.click(await screen.findByRole("option", { name: "Profile" }));

    await waitFor(() => {
      const urls = mockFetch.mock.calls.map((c) => c[0] as string);
      expect(urls.some((u) => u.includes("targetType=profile"))).toBe(true);
    });
  });

  it("shows an empty state", async () => {
    mockFetch.mockResolvedValue(respond([]));
    renderWithClient(<ReportsQueue status="open" />);
    expect(await screen.findByText("No open reports")).toBeInTheDocument();
  });

  it("shows an error state", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      json: async () => ({ error: "boom" }),
    });
    renderWithClient(<ReportsQueue status="open" />);
    expect(
      await screen.findByText("Failed to load reports"),
    ).toBeInTheDocument();
  });

  it("loads the next page with the cursor", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    mockFetch
      .mockResolvedValueOnce(respond([row()], "cursor-1"))
      .mockResolvedValueOnce(
        respond([row({ id: "33333333-3333-4333-8333-333333333333" })]),
      );
    renderWithClient(<ReportsQueue status="open" />);
    await user.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));
    expect(mockFetch.mock.calls[1][0]).toContain("cursor=cursor-1");
  });
});

describe("ReportsQueueTabs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("starts on Open and switches to Resolved", async () => {
    const user = userEvent.setup();
    mockFetch.mockResolvedValue(respond([]));
    renderWithClient(<ReportsQueueTabs />);

    expect(screen.getByRole("tab", { name: "Open" })).toHaveAttribute(
      "data-state",
      "active",
    );
    expect(await screen.findByText("No open reports")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Resolved" }));
    expect(await screen.findByText("No resolved reports")).toBeInTheDocument();
    expect(
      mockFetch.mock.calls.some((c) =>
        (c[0] as string).includes("status=resolved"),
      ),
    ).toBe(true);
  });
});
