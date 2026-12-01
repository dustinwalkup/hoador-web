import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReportDetail } from "../report-detail";
import type { ReportTargetState } from "@/dal/content-report.dal";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: (p: { src: string; alt: string }) => <img src={p.src} alt={p.alt} />,
}));

const mockFetch = vi.fn();
global.fetch = mockFetch;

const ID = "11111111-1111-4111-8111-111111111111";

function makeDetail(
  snapshot: unknown,
  overrides: Record<string, unknown> = {},
) {
  const targetType = (snapshot as { targetType: string }).targetType;
  return {
    report: {
      id: ID,
      targetType,
      targetId: "22222222-2222-4222-8222-222222222222",
      reportedUserId: "u2",
      reporterId: "u1",
      reason: "spam_scam",
      note: "plain note",
      snapshot,
      status: "open",
      outcome: null,
      removalReason: null,
      adminNote: null,
      createdAt: "2026-11-30T10:00:00.000Z",
      resolvedAt: null,
      ...overrides,
    },
    otherReports: [
      {
        id: "33333333-3333-4333-8333-333333333333",
        reason: "harassment_hate",
        status: "open",
        outcome: null,
        createdAt: "2026-11-30T11:00:00.000Z",
      },
    ],
    currentState: {
      exists: true,
      moderationState: "approved",
      ownerId: "u2",
      title: "Current title",
      text: "Current text",
      rating: null,
      photoUrl: null,
    } as ReportTargetState,
    reporter: { id: "u1", name: "Rita Reporter", reportsFiled: 3 },
    reportedUser: {
      id: "u2",
      name: "Sam Suspect",
      status: "suspended",
      userType: "standard",
      reportsAgainst: 4,
    },
  };
}

function renderDetail(detail: unknown) {
  mockFetch.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => detail,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ReportDetail reportId={ID} />
    </QueryClientProvider>,
  );
}

describe("ReportDetail", () => {
  beforeEach(() => mockFetch.mockReset());

  it("renders a note containing markup as literal text", async () => {
    const note = '<script>alert(1)</script><img src=x onerror="boom()">';
    renderDetail(
      makeDetail(
        { targetType: "need", title: "T", description: "D" },
        { note },
      ),
    );
    expect(await screen.findByText(note)).toBeTruthy();
    expect(document.querySelector("script")).toBeNull();
    expect(document.querySelector("img[onerror]")).toBeNull();
  });

  it("renders a listing snapshot", async () => {
    renderDetail(
      makeDetail({
        targetType: "listing",
        title: "Snap listing",
        description: "Snap desc",
        imageUrls: ["https://example.com/a.jpg"],
      }),
    );
    expect(await screen.findByText("Snap listing")).toBeTruthy();
    expect(screen.getByText("Snap desc")).toBeTruthy();
    expect(screen.getByAltText(/snapshot 1/i)).toBeTruthy();
  });

  it("renders a service listing snapshot", async () => {
    renderDetail(
      makeDetail({
        targetType: "service_listing",
        title: "Snap service",
        description: "Svc desc",
        imageUrls: [],
      }),
    );
    expect(await screen.findByText("Snap service")).toBeTruthy();
  });

  it("renders a need snapshot", async () => {
    renderDetail(
      makeDetail({ targetType: "need", title: "Snap need", description: "n" }),
    );
    expect(await screen.findByText("Snap need")).toBeTruthy();
  });

  it("renders a review snapshot", async () => {
    renderDetail(
      makeDetail({
        targetType: "review",
        rating: 2,
        comment: "Snap comment",
        revieweeId: "u2",
      }),
    );
    expect(await screen.findByText("Snap comment")).toBeTruthy();
    expect(screen.getByText(/2 \/ 5/)).toBeTruthy();
  });

  it("renders a profile snapshot", async () => {
    renderDetail(
      makeDetail({
        targetType: "profile",
        name: "Snap name",
        bio: "Snap bio",
        photoUrl: null,
      }),
    );
    expect(await screen.findByText("Snap name")).toBeTruthy();
    expect(screen.getByText("Snap bio")).toBeTruthy();
  });

  it("renders a conversation snapshot with its messages", async () => {
    renderDetail(
      makeDetail({
        targetType: "conversation",
        messages: [
          {
            senderId: "u2",
            content: "first message",
            createdAt: "2026-11-30T09:00:00.000Z",
          },
          {
            senderId: null,
            content: "second message",
            createdAt: "2026-11-30T09:01:00.000Z",
          },
        ],
      }),
    );
    expect(await screen.findByText("first message")).toBeTruthy();
    expect(screen.getByText("second message")).toBeTruthy();
  });

  it("shows current state, panels and other reports", async () => {
    renderDetail(
      makeDetail({ targetType: "need", title: "T", description: "D" }),
    );
    expect(await screen.findByText(/still exists/i)).toBeTruthy();
    expect(screen.getByText("Current text")).toBeTruthy();
    expect(screen.getByText("Rita Reporter")).toBeTruthy();
    expect(screen.getByText("Sam Suspect")).toBeTruthy();
    expect(screen.getByText(/suspended/i)).toBeTruthy();
    expect(screen.getByText("Harassment or hate")).toBeTruthy();
  });

  it("says so when the content is gone", async () => {
    const d: ReturnType<typeof makeDetail> = makeDetail({
      targetType: "need",
      title: "T",
      description: "D",
    });
    d.currentState = {
      ...d.currentState,
      exists: false,
      text: null,
      title: null,
      moderationState: null,
    };
    renderDetail(d);
    expect(await screen.findByText(/no longer exists/i)).toBeTruthy();
  });

  it("hides the resolve button once the report is resolved", async () => {
    renderDetail(
      makeDetail(
        { targetType: "need", title: "T", description: "D" },
        { status: "resolved", outcome: "dismissed" },
      ),
    );
    await screen.findByText("Rita Reporter");
    expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
  });
});
