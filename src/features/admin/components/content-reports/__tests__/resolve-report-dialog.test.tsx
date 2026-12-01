import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ResolveReportDialog } from "../resolve-report-dialog";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const mockFetch = vi.fn();
global.fetch = mockFetch;

const REPORT_ID = "11111111-1111-4111-8111-111111111111";
const REASON = "This listing breaks the rules.";

function renderDialog(
  targetType: "listing" | "conversation" = "listing",
  onOpenChange = vi.fn(),
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  render(
    <QueryClientProvider client={queryClient}>
      <ResolveReportDialog
        reportId={REPORT_ID}
        targetType={targetType}
        open
        onOpenChange={onOpenChange}
      />
    </QueryClientProvider>,
  );
  return { invalidate, onOpenChange };
}

function jsonResponse(status: number, body: unknown) {
  return { ok: status < 400, status, json: async () => body };
}

describe("ResolveReportDialog", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("offers every outcome for a listing", () => {
    renderDialog("listing");
    expect(screen.getAllByRole("radio")).toHaveLength(4);
  });

  it("offers no removal outcomes for a conversation", () => {
    renderDialog("conversation");
    const labels = screen.getAllByRole("radio").map((r) => r.id);
    expect(labels).toEqual(["outcome-dismissed", "outcome-user_suspended"]);
  });

  it("hides the removal reason until a removal outcome is chosen", async () => {
    const user = userEvent.setup();
    renderDialog();
    expect(screen.queryByLabelText(/shown to the owner/i)).toBeNull();
    await user.click(screen.getByRole("radio", { name: "Content removed" }));
    expect(screen.getByLabelText(/shown to the owner/i)).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "User suspended" }));
    expect(screen.queryByLabelText(/shown to the owner/i)).toBeNull();
  });

  it("requires a removal reason of at least 10 characters", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("radio", { name: "Content removed" }));
    const submit = screen.getByRole("button", { name: "Resolve report" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText(/shown to the owner/i), "short");
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.type(
      screen.getByLabelText(/shown to the owner/i),
      " enough now",
    );
    expect((submit as HTMLButtonElement).disabled).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("submits and invalidates reports and badges on success", async () => {
    const user = userEvent.setup();
    mockFetch.mockResolvedValue(
      jsonResponse(200, {
        resolvedReportIds: [REPORT_ID],
        outcome: "content_removed",
        contentRemoved: true,
        userSuspended: false,
      }),
    );
    const { invalidate, onOpenChange } = renderDialog();
    await user.click(screen.getByRole("radio", { name: "Content removed" }));
    await user.type(screen.getByLabelText(/shown to the owner/i), REASON);
    await user.type(screen.getByLabelText(/internal note/i), "checked");
    await user.click(screen.getByRole("button", { name: "Resolve report" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(`/api/admin/reports/${REPORT_ID}/resolve`);
    expect(JSON.parse(init.body)).toEqual({
      outcome: "content_removed",
      removalReason: REASON,
      adminNote: "checked",
    });
    const keys = invalidate.mock.calls.map((c) => c[0]?.queryKey);
    expect(keys).toContainEqual(["admin", "reports"]);
    expect(keys).toContainEqual(["admin", "badges"]);
  });

  it("omits the removal reason for a dismissal", async () => {
    const user = userEvent.setup();
    mockFetch.mockResolvedValue(jsonResponse(200, { resolvedReportIds: [] }));
    renderDialog();
    await user.click(screen.getByRole("button", { name: "Resolve report" }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
      outcome: "dismissed",
    });
  });

  it("shows a server field error under the right field", async () => {
    const user = userEvent.setup();
    mockFetch.mockResolvedValue(
      jsonResponse(400, {
        error: "The internal note must be at most 1000 characters",
        details: { field: "adminNote" },
      }),
    );
    renderDialog();
    await user.type(screen.getByLabelText(/internal note/i), "x");
    await user.click(screen.getByRole("button", { name: "Resolve report" }));
    const message = await screen.findByText(/internal note must be at most/i);
    expect(message.closest("[data-field='adminNote']")).not.toBeNull();
  });

  it("on a 409 shows a short message and refetches the report", async () => {
    const user = userEvent.setup();
    mockFetch.mockResolvedValue(
      jsonResponse(409, {
        error: "already resolved",
        code: "REPORT_ALREADY_RESOLVED",
      }),
    );
    const { invalidate } = renderDialog();
    await user.click(screen.getByRole("button", { name: "Resolve report" }));
    expect(
      await screen.findByText(/another admin already resolved/i),
    ).toBeTruthy();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["admin", "reports"] });
  });
});
