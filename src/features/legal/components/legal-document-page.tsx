import Link from "next/link";
import { notFound } from "next/navigation";
import { Logo } from "@/components/logo";
import { legalDocumentDAL } from "@/dal";
import {
  getDocumentName,
  type LegalDocumentId,
} from "@/constants/legal-documents";
import { captureNonCriticalError } from "@/lib/api/route-helpers";
import type { DocumentBlock, TextRun } from "../lib/pdf-document-blocks";
import { getLegalDocumentBlocks } from "../services/legal-document-text";

const HEADING_STYLES = {
  1: "text-3xl font-semibold tracking-tight",
  2: "pt-6 text-xl font-semibold",
  3: "pt-2 text-lg font-semibold",
  4: "font-semibold",
} as const;

function Runs({ runs }: { runs: TextRun[] }) {
  return runs.map((run, i) =>
    run.bold ? <strong key={i}>{run.text}</strong> : run.text,
  );
}

function Block({ block }: { block: DocumentBlock }) {
  switch (block.type) {
    case "heading": {
      const Tag = `h${block.level}` as const;
      return <Tag className={HEADING_STYLES[block.level]}>{block.text}</Tag>;
    }
    case "paragraph":
      return (
        <p className="leading-7 whitespace-pre-line">
          <Runs runs={block.runs} />
        </p>
      );
    case "list":
      return (
        <ul className="list-disc space-y-1 pl-5 leading-7 whitespace-pre-line">
          {block.items.map((item, i) => (
            <li key={i}>
              <Runs runs={item} />
            </li>
          ))}
        </ul>
      );
  }
}

/**
 * The current version of a legal document as a web page, read from the PDF an
 * admin published, which is the same file users accept. The stores need the
 * privacy policy as a page: Google Play rejects a link to a PDF.
 *
 * If the PDF can't be read, the page falls back to a link to it, and the
 * failure goes to Sentry.
 */
export async function LegalDocumentPage({
  documentId,
}: {
  documentId: LegalDocumentId;
}) {
  const current = await legalDocumentDAL.getCurrentVersion(documentId);
  if (!current) notFound();

  let blocks: DocumentBlock[] = [];
  try {
    blocks = await getLegalDocumentBlocks(current.url);
  } catch (error) {
    captureNonCriticalError(error, {
      route: `/legal/${documentId}`,
      action: "read legal document PDF",
    });
  }

  const name = getDocumentName(documentId);

  return (
    <div className="bg-background min-h-screen">
      <header className="border-b">
        <div className="container mx-auto flex h-16 items-center px-4">
          <Link href="/" className="flex items-center gap-2">
            <Logo
              width={100}
              height={40}
              style={{ height: "1.5rem", width: "auto" }}
            />
            <span className="sr-only">Hoador home</span>
          </Link>
        </div>
      </header>

      <main className="container mx-auto max-w-3xl space-y-4 px-4 py-12">
        {blocks.length > 0 ? (
          blocks.map((block, i) => <Block key={i} block={block} />)
        ) : (
          <h1 className={HEADING_STYLES[1]}>{name}</h1>
        )}

        <p className="text-muted-foreground border-t pt-6 text-sm">
          Version {current.version}.{" "}
          <a href={current.url} className="text-primary font-medium">
            {blocks.length > 0
              ? `Download the ${name} as a PDF`
              : `Read the ${name} (PDF)`}
          </a>
        </p>
      </main>
    </div>
  );
}
