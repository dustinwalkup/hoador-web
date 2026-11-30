import { describe, it, expect } from "vitest";
import { textItemsToBlocks, type PdfTextItem } from "../pdf-document-blocks";

// Shaped like the admin-uploaded Google Docs exports: 11pt body text with
// 19pt line spacing, headings in a separate (bold) font, a "●" glyph and a
// spacer item before each bullet's text, which is indented to x=108.
const BODY = "body";
const BOLD = "bold";
const SYMBOL = "symbol";

function t(
  str: string,
  y: number,
  {
    x = 72,
    font = BODY,
    size = 11,
    width = 448, // a full line: runs to the 520 right margin
  }: { x?: number; font?: string; size?: number; width?: number } = {},
): PdfTextItem {
  return { str, fontName: font, height: size, x, width, y };
}

function bullet(str: string, y: number, width = 200): PdfTextItem[] {
  return [
    t("●", y, { x: 90, font: SYMBOL, width: 7 }),
    t(" ", y, { x: 97, font: SYMBOL, size: 0, width: 15 }),
    t(str, y, { x: 108, width }),
  ];
}

describe("textItemsToBlocks", () => {
  it("returns nothing for a PDF without text", () => {
    expect(textItemsToBlocks([])).toEqual([]);
    expect(textItemsToBlocks([[t("", 700)]])).toEqual([]);
  });

  it("picks heading levels by font size, largest first", () => {
    const blocks = textItemsToBlocks([
      [
        t("HOADOR - POLICY", 700, { font: BOLD, size: 23, width: 300 }),
        t("Some body text that wraps", 660),
        t("onto a second line.", 641, { width: 80 }),
        t("1. Scope", 600, { font: BOLD, size: 17, width: 80 }),
        t("A. Identifiers", 570, { font: BOLD, size: 13, width: 80 }),
        t("More body text that wraps", 540),
        t("again here.", 521, { width: 50 }),
      ],
    ]);

    expect(blocks.filter((b) => b.type === "heading")).toEqual([
      { type: "heading", level: 1, text: "HOADOR - POLICY" },
      { type: "heading", level: 2, text: "1. Scope" },
      { type: "heading", level: 3, text: "A. Identifiers" },
    ]);
  });

  it("joins wrapped lines and splits paragraphs on a wider gap", () => {
    const blocks = textItemsToBlocks([
      [
        t("The first paragraph runs", 700),
        t("onto a second line.", 681, { width: 80 }),
        t("The second paragraph runs", 650),
        t("onto a second line too.", 631, { width: 90 }),
      ],
    ]);

    expect(blocks).toEqual([
      {
        type: "paragraph",
        runs: [
          {
            text: "The first paragraph runs onto a second line.",
            bold: false,
          },
        ],
      },
      {
        type: "paragraph",
        runs: [
          {
            text: "The second paragraph runs onto a second line too.",
            bold: false,
          },
        ],
      },
    ]);
  });

  it("builds a list from bullets, keeping a wrapped item together", () => {
    const blocks = textItemsToBlocks([
      [
        t("We collect:", 700, { width: 60 }),
        ...bullet("Name", 669, 30),
        ...bullet("Messages between users, and the", 650, 412),
        t("photos attached to them", 631, { x: 108, width: 100 }),
        // Same gap as the wrapped line, but back at the margin: not the item.
        t("Payments are handled by Stripe.", 612, { width: 150 }),
      ],
    ]);

    expect(blocks).toEqual([
      { type: "paragraph", runs: [{ text: "We collect:", bold: false }] },
      {
        type: "list",
        items: [
          [{ text: "Name", bold: false }],
          [
            {
              text: "Messages between users, and the photos attached to them",
              bold: false,
            },
          ],
        ],
      },
      {
        type: "paragraph",
        runs: [{ text: "Payments are handled by Stripe.", bold: false }],
      },
    ]);
  });

  it("marks body text set in the headings' font as bold", () => {
    const blocks = textItemsToBlocks([
      [
        t("1. Scope", 720, { font: BOLD, size: 17, width: 80 }),
        t("Hoador does", 690, { width: 50 }),
        t(" ", 690, { x: 122, size: 0, width: 3 }),
        t("not", 690, { x: 125, font: BOLD, width: 15 }),
        t(" ", 690, { x: 140, font: BOLD, size: 0, width: 3 }),
        t("store card numbers but", 690, { x: 143, width: 377 }),
        t("may receive:", 671, { width: 60 }),
        t("Another line of text that", 640),
        t("wraps here.", 621, { width: 50 }),
      ],
    ]);

    expect(blocks[1]).toEqual({
      type: "paragraph",
      runs: [
        { text: "Hoador does ", bold: false },
        { text: "not ", bold: true },
        { text: "store card numbers but may receive:", bold: false },
      ],
    });
  });

  it("joins a word the PDF splits around a ligature", () => {
    const blocks = textItemsToBlocks([
      [
        t("Device identi", 700, { width: 52 }),
        t("fi", 700, { x: 124, width: 5 }),
        t("ers", 700, { x: 129, width: 12 }),
      ],
    ]);

    expect(blocks).toEqual([
      {
        type: "paragraph",
        runs: [{ text: "Device identifiers", bold: false }],
      },
    ]);
  });

  it("keeps a deliberate line break where a line stops short", () => {
    const blocks = textItemsToBlocks([
      [
        t("A paragraph long enough to", 700),
        t("wrap onto a second line.", 681, { width: 100 }),
        t("Another paragraph long enough", 650),
        t("to wrap as well.", 631, { width: 70 }),
        t("Hoador, Inc.", 600, { width: 59 }),
        t("Email: support@hoador.com", 585, { width: 139 }),
      ],
    ]);

    expect(blocks.at(-1)).toEqual({
      type: "paragraph",
      runs: [{ text: "Hoador, Inc.\nEmail: support@hoador.com", bold: false }],
    });
  });

  it("carries an unfinished paragraph across a page break", () => {
    const blocks = textItemsToBlocks([
      [
        t("Line one of a paragraph that", 120),
        t("reaches the bottom of the page and", 101),
        t("A finished sentence at the bottom.", 60, { width: 150 }),
      ],
      [
        t("Not a continuation: it starts fresh", 700),
        t("and wraps once.", 681, { width: 70 }),
      ],
    ]);

    expect(blocks.map((b) => b.type === "paragraph" && b.runs[0].text)).toEqual(
      [
        "Line one of a paragraph that reaches the bottom of the page and",
        "A finished sentence at the bottom.",
        "Not a continuation: it starts fresh and wraps once.",
      ],
    );

    const continued = textItemsToBlocks([
      [
        t("Line one of a paragraph that", 120),
        t("reaches the bottom of the page and", 101),
      ],
      [
        t("goes on over the page.", 700, { width: 100 }),
        t("A new paragraph that wraps", 669),
        t("onto a second line.", 650, { width: 80 }),
      ],
    ]);

    expect(continued[0]).toEqual({
      type: "paragraph",
      runs: [
        {
          text: "Line one of a paragraph that reaches the bottom of the page and goes on over the page.",
          bold: false,
        },
      ],
    });
    expect(continued).toHaveLength(2);
  });
});
