import { getDocumentProxy } from "unpdf";

import {
  textItemsToBlocks,
  type DocumentBlock,
  type PdfTextItem,
} from "../lib/pdf-document-blocks";

// Every published version is its own blob URL and never changes, so a URL's
// text only has to be read once per server instance.
const blocksByUrl = new Map<string, Promise<DocumentBlock[]>>();

/**
 * The structured text of a published legal document PDF (a version's `url`).
 * Throws when the PDF can't be fetched or read; a failed read is retried on
 * the next call.
 */
export function getLegalDocumentBlocks(url: string): Promise<DocumentBlock[]> {
  let blocks = blocksByUrl.get(url);
  if (!blocks) {
    blocks = readPdfBlocks(url);
    blocksByUrl.set(url, blocks);
    blocks.catch(() => blocksByUrl.delete(url));
  }
  return blocks;
}

async function readPdfBlocks(url: string): Promise<DocumentBlock[]> {
  const response = await fetch(url, { cache: "force-cache" });
  if (!response.ok) {
    throw new Error(`Fetching legal document PDF failed: ${response.status}`);
  }
  const pdf = await getDocumentProxy(
    new Uint8Array(await response.arrayBuffer()),
  );
  try {
    const pages: PdfTextItem[][] = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const { items } = await page.getTextContent();
      pages.push(
        items.flatMap((item) =>
          "str" in item
            ? [
                {
                  str: item.str,
                  fontName: item.fontName,
                  height: item.height,
                  x: item.transform[4],
                  width: item.width,
                  y: item.transform[5],
                },
              ]
            : [],
        ),
      );
    }
    return textItemsToBlocks(pages);
  } finally {
    await pdf.loadingTask.destroy();
  }
}
