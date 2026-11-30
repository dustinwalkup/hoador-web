import type { Metadata } from "next";
import { LEGAL_DOCUMENT_IDS } from "@/constants/legal-documents";
import { LegalDocumentPage } from "@/features/legal/components/legal-document-page";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "How Hoador collects, uses and shares personal data.",
  alternates: { canonical: "/legal/privacy" },
};

// Reads the current version from the database, so publishing a new one shows
// here at once (the same rule as /legal/[documentId]).
export const dynamic = "force-dynamic";

/**
 * The privacy policy as a web page: the URL for App Store Connect and the Play
 * Console. Takes precedence over the `/legal/[documentId]` PDF redirect, so
 * the app's and the footer's existing /legal/privacy links land here too.
 */
export default function PrivacyPolicyPage() {
  return <LegalDocumentPage documentId={LEGAL_DOCUMENT_IDS.PRIVACY} />;
}
