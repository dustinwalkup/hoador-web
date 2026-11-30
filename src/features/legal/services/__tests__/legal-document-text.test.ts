import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetDocumentProxy = vi.fn();
vi.mock("unpdf", () => ({
  getDocumentProxy: (...a: unknown[]) => mockGetDocumentProxy(...a),
}));

import { getLegalDocumentBlocks } from "../legal-document-text";

const mockFetch = vi.fn();

function pdfWithText(lines: string[]) {
  return {
    numPages: 1,
    getPage: async () => ({
      getTextContent: async () => ({
        items: [
          { type: "beginMarkedContent" }, // not text: skipped
          ...lines.map((str, i) => ({
            str,
            fontName: "body",
            height: 11,
            width: 448,
            transform: [11, 0, 0, 11, 72, 700 - i * 40],
          })),
        ],
      }),
    }),
    loadingTask: { destroy: vi.fn(async () => {}) },
  };
}

describe("getLegalDocumentBlocks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", mockFetch);
    mockFetch.mockResolvedValue(
      new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 }),
    );
  });

  it("reads the PDF's text into blocks and frees the document", async () => {
    const pdf = pdfWithText(["First paragraph.", "Second paragraph."]);
    mockGetDocumentProxy.mockResolvedValue(pdf);

    const blocks = await getLegalDocumentBlocks("https://blob.test/a-1.0.pdf");

    expect(mockFetch).toHaveBeenCalledWith("https://blob.test/a-1.0.pdf", {
      cache: "force-cache",
    });
    expect(blocks).toEqual([
      { type: "paragraph", runs: [{ text: "First paragraph.", bold: false }] },
      { type: "paragraph", runs: [{ text: "Second paragraph.", bold: false }] },
    ]);
    expect(pdf.loadingTask.destroy).toHaveBeenCalled();
  });

  it("reads each URL once", async () => {
    mockGetDocumentProxy.mockResolvedValue(pdfWithText(["Policy."]));

    await getLegalDocumentBlocks("https://blob.test/b-1.0.pdf");
    await getLegalDocumentBlocks("https://blob.test/b-1.0.pdf");

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("throws on a failed fetch, and tries again on the next call", async () => {
    mockFetch.mockResolvedValueOnce(new Response("gone", { status: 404 }));

    await expect(
      getLegalDocumentBlocks("https://blob.test/c-1.0.pdf"),
    ).rejects.toThrow("404");

    mockGetDocumentProxy.mockResolvedValue(pdfWithText(["Policy."]));
    await expect(
      getLegalDocumentBlocks("https://blob.test/c-1.0.pdf"),
    ).resolves.toHaveLength(1);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
