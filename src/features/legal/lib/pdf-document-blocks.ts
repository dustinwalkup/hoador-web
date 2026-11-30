/**
 * Rebuilds a legal document's structure (headings, paragraphs, bullet lists,
 * bold runs) from the text items PDF.js extracts, so the published PDF can be
 * shown as a web page. Pure: the PDF reading lives in
 * `services/legal-document-text.ts`.
 *
 * Works from layout alone, the way the admin-uploaded PDFs are written
 * (Google Docs exports): font size picks the heading level, a bullet glyph
 * starts a list item, and a bigger-than-usual vertical gap starts a new
 * paragraph. A document that breaks these rules still renders, just flatter.
 */

/** One PDF.js text item, reduced to what layout needs. */
export type PdfTextItem = {
  str: string;
  fontName: string;
  /** Font size in PDF units (0 for whitespace-only items). */
  height: number;
  /** Left edge, in PDF units. */
  x: number;
  width: number;
  /** Baseline, in PDF units from the bottom of the page. */
  y: number;
};

/** `text` keeps the PDF's deliberate line breaks as "\n". */
export type TextRun = { text: string; bold: boolean };

export type DocumentBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { type: "paragraph"; runs: TextRun[] }
  | { type: "list"; items: TextRun[][] };

type Line = {
  page: number;
  y: number;
  size: number;
  /** Right edge of the line's text. */
  right: number;
  items: PdfTextItem[];
};

const BULLET = /^\s*[●•◦▪■]\s*/;
/** Text that ends a sentence, so a paragraph cut by a page break is done. */
const SENTENCE_END = /[.:;!?"”)]\s*$/;
/** A gap this many times the usual line spacing starts a new paragraph. */
const PARAGRAPH_GAP_RATIO = 1.35;

function groupLines(pages: PdfTextItem[][]): Line[] {
  const lines: Line[] = [];
  pages.forEach((items, page) => {
    let current: Line | null = null;
    for (const item of items) {
      if (item.str === "") continue;
      if (!current || Math.abs(item.y - current.y) > 1) {
        current = { page, y: item.y, size: 0, right: 0, items: [] };
        lines.push(current);
      }
      current.items.push(item);
      if (item.str.trim()) {
        current.size = Math.max(current.size, item.height);
        current.right = Math.max(current.right, item.x + item.width);
      }
    }
  });
  return lines.filter((line) => line.size > 0);
}

/** The most common value, weighted (e.g. by characters set at that size). */
function mode(weights: Map<number, number>): number {
  let best = 0;
  let bestWeight = -1;
  for (const [value, weight] of weights) {
    if (weight > bestWeight) [best, bestWeight] = [value, weight];
  }
  return best;
}

const round = (n: number) => Math.round(n * 2) / 2;

function lineText(line: Line): string {
  return line.items.map((item) => item.str).join("");
}

function textStart(line: Line): number {
  return line.items.find((item) => item.str.trim())?.x ?? 0;
}

export function textItemsToBlocks(pages: PdfTextItem[][]): DocumentBlock[] {
  const lines = groupLines(pages);
  if (lines.length === 0) return [];

  const sizeChars = new Map<number, number>();
  for (const line of lines) {
    const size = round(line.size);
    sizeChars.set(size, (sizeChars.get(size) ?? 0) + lineText(line).length);
  }
  const bodySize = mode(sizeChars);
  const headingSizes = [...sizeChars.keys()]
    .filter((size) => size > bodySize + 0.5)
    .sort((a, b) => b - a);
  const headingLevel = (line: Line) => {
    const index = headingSizes.indexOf(round(line.size));
    return index === -1 ? null : (Math.min(index + 1, 4) as 1 | 2 | 3 | 4);
  };

  // Bold is whichever font the headings are set in, when body text borrows it.
  const bodyFontChars = new Map<string, number>();
  const headingFonts = new Set<string>();
  for (const line of lines) {
    const isHeading = headingLevel(line) !== null;
    for (const item of line.items) {
      if (!item.str.trim()) continue;
      if (isHeading) headingFonts.add(item.fontName);
      else
        bodyFontChars.set(
          item.fontName,
          (bodyFontChars.get(item.fontName) ?? 0) + item.str.length,
        );
    }
  }
  let bodyFont = "";
  let bodyFontWeight = -1;
  for (const [font, chars] of bodyFontChars) {
    if (chars > bodyFontWeight) [bodyFont, bodyFontWeight] = [font, chars];
  }
  const isBold = (item: PdfTextItem) =>
    item.fontName !== bodyFont && headingFonts.has(item.fontName);

  // Spacing between the lines of one paragraph: the tightest gap that recurs
  // between body lines. Paragraph gaps are wider, and can outnumber it in a
  // document of short paragraphs, so this isn't simply the most common gap.
  const gaps = new Map<number, number>();
  for (let i = 1; i < lines.length; i++) {
    const [prev, line] = [lines[i - 1], lines[i]];
    if (prev.page !== line.page || headingLevel(prev) || headingLevel(line))
      continue;
    const gap = round(prev.y - line.y);
    if (gap > 0) gaps.set(gap, (gaps.get(gap) ?? 0) + 1);
  }
  const recurringGaps = [...gaps]
    .filter(([, count]) => count >= 2)
    .map(([gap]) => gap);
  const lineSpacing =
    recurringGaps.length > 0 ? Math.min(...recurringGaps) : bodySize * 1.5;

  // A wrapped line runs nearly to the right margin. One that stops well short
  // (an address, "Email: …") is a deliberate line break.
  const bodyLines = lines.filter((line) => !headingLevel(line));
  const left = Math.min(...bodyLines.map(textStart));
  const margin = Math.max(...bodyLines.map((line) => line.right));
  const shortLine = margin - (margin - left) * 0.2;

  const blocks: DocumentBlock[] = [];
  // The runs the next body line continues, if it's part of the same block.
  let open: TextRun[] | null = null;
  // A list item's wrapped lines line up with its text, not its bullet, so a
  // line further left is a new paragraph even with no gap (or a page) between.
  let openIndent: number | null = null;

  const appendLine = (
    runs: TextRun[],
    line: Line,
    { skipBullet = false, separator = " " } = {},
  ) => {
    let first = true;
    for (const item of line.items) {
      let text = item.str;
      if (first && skipBullet) {
        // The glyph and its spacer are items of their own.
        text = text.replace(BULLET, "");
        if (!text.trim()) continue;
      }
      if (first && runs.length > 0) text = `${separator}${text}`;
      first = false;
      const bold = isBold(item);
      const last = runs.at(-1);
      if (last && last.bold === bold) last.text += text;
      else runs.push({ text, bold });
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prev = lines[i - 1];
    const level = headingLevel(line);
    const text = lineText(line);

    if (level) {
      const last = blocks.at(-1);
      // A heading that wraps onto a second line.
      if (
        last?.type === "heading" &&
        last.level === level &&
        prev?.page === line.page &&
        prev.y - line.y < line.size * 1.6
      ) {
        last.text += ` ${text.trim()}`;
      } else {
        blocks.push({ type: "heading", level, text: text.trim() });
      }
      open = null;
      continue;
    }

    if (BULLET.test(text)) {
      const item: TextRun[] = [];
      appendLine(item, line, { skipBullet: true });
      const last = blocks.at(-1);
      if (last?.type === "list") last.items.push(item);
      else blocks.push({ type: "list", items: [item] });
      open = item;
      openIndent =
        line.items.find((it) => it.str.replace(BULLET, "").trim())?.x ?? null;
      continue;
    }

    const continues =
      open !== null &&
      prev !== undefined &&
      (openIndent === null || textStart(line) >= openIndent - 2) &&
      (prev.page === line.page
        ? prev.y - line.y <= lineSpacing * PARAGRAPH_GAP_RATIO
        : !SENTENCE_END.test(lineText(prev)));
    if (continues && open) {
      appendLine(open, line, {
        separator: prev.right < shortLine ? "\n" : " ",
      });
      continue;
    }

    const runs: TextRun[] = [];
    appendLine(runs, line);
    blocks.push({ type: "paragraph", runs });
    open = runs;
    openIndent = null;
  }

  return blocks.map(tidy);
}

/** Collapse the PDF's doubled spaces and trim each block's ends. */
function tidy(block: DocumentBlock): DocumentBlock {
  const tidyRuns = (runs: TextRun[]) => {
    const out = runs
      .map((run) => ({
        ...run,
        text: run.text.replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n"),
      }))
      .filter((run) => run.text !== "");
    if (out.length > 0) {
      out[0].text = out[0].text.trimStart();
      out[out.length - 1].text = out[out.length - 1].text.trimEnd();
    }
    return out.filter((run) => run.text !== "");
  };
  switch (block.type) {
    case "heading":
      return { ...block, text: block.text.replace(/\s+/g, " ").trim() };
    case "paragraph":
      return { ...block, runs: tidyRuns(block.runs) };
    case "list":
      return { ...block, items: block.items.map(tidyRuns) };
  }
}
