import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetCurrentVersion = vi.fn();
vi.mock("@/dal", () => ({
  legalDocumentDAL: {
    getCurrentVersion: (...a: unknown[]) => mockGetCurrentVersion(...a),
  },
}));

const mockGetLegalDocumentBlocks = vi.fn();
vi.mock("@/features/legal/services/legal-document-text", () => ({
  getLegalDocumentBlocks: (...a: unknown[]) => mockGetLegalDocumentBlocks(...a),
}));

const mockCaptureNonCriticalError = vi.fn();
vi.mock("@/lib/api/route-helpers", () => ({
  captureNonCriticalError: (...a: unknown[]) =>
    mockCaptureNonCriticalError(...a),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

import { render, screen } from "@testing-library/react";
import PrivacyPolicyPage from "../page";

const PDF_URL = "https://blob.test/legal-documents/privacy/123-2.0.pdf";

async function renderPage() {
  const page = PrivacyPolicyPage();
  render(await page.type(page.props));
}

describe("/legal/privacy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentVersion.mockResolvedValue({
      id: "privacy",
      version: "2.0",
      url: PDF_URL,
      publishedAt: new Date("2026-06-30T12:00:00Z"),
    });
  });

  it("shows the current version's text as a web page", async () => {
    mockGetLegalDocumentBlocks.mockResolvedValue([
      { type: "heading", level: 1, text: "HOADOR INC. - PRIVACY POLICY" },
      { type: "heading", level: 2, text: "1. Scope" },
      {
        type: "paragraph",
        runs: [
          { text: "Hoador does ", bold: false },
          { text: "not", bold: true },
          { text: " store card numbers.", bold: false },
        ],
      },
      {
        type: "list",
        items: [
          [{ text: "Name", bold: false }],
          [{ text: "Email", bold: false }],
        ],
      },
    ]);

    await renderPage();

    expect(mockGetCurrentVersion).toHaveBeenCalledWith("privacy");
    expect(mockGetLegalDocumentBlocks).toHaveBeenCalledWith(PDF_URL);
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "HOADOR INC. - PRIVACY POLICY",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "1. Scope" }),
    ).toBeInTheDocument();
    expect(screen.getByText("not").tagName).toBe("STRONG");
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(
      ["Name", "Email"],
    );
    expect(
      screen.getByRole("link", {
        name: "Download the Privacy Policy as a PDF",
      }),
    ).toHaveAttribute("href", PDF_URL);
    expect(screen.getByText(/version 2\.0/i)).toBeInTheDocument();
  });

  it("falls back to a link to the PDF when it can't be read", async () => {
    const error = new Error("bad PDF");
    mockGetLegalDocumentBlocks.mockRejectedValue(error);

    await renderPage();

    expect(
      screen.getByRole("heading", { level: 1, name: "Privacy Policy" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Read the Privacy Policy (PDF)" }),
    ).toHaveAttribute("href", PDF_URL);
    expect(mockCaptureNonCriticalError).toHaveBeenCalledWith(error, {
      route: "/legal/privacy",
      action: "read legal document PDF",
    });
  });

  it("404s when no version has been published", async () => {
    mockGetCurrentVersion.mockResolvedValue(null);

    await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mockGetLegalDocumentBlocks).not.toHaveBeenCalled();
  });
});
