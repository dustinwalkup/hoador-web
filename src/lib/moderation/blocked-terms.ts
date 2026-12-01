/**
 * Blocked-term text filter (HOA-127, Req 9, D-CS-9).
 *
 * A deliberately short, conservative list of slurs and explicit sexual terms
 * for a neighborhood marketplace. Matching is whole-word only (Unicode word
 * boundaries), so everyday words that merely contain a term ("Scunthorpe",
 * "stopcock", "cocktail") pass. This is a guard rail, not a moderation system;
 * reporting (Req 1) is the real backstop.
 *
 * Automated tests and UAT type the harmless sentinel instead of a real slur.
 */
import { ContentNotAllowedError } from "@/dal/errors";

export const SENTINEL_BLOCKED_TERM = "hoadorblockedtermtest";

export const BLOCKED_TERMS: readonly string[] = [
  SENTINEL_BLOCKED_TERM,
  // Slurs
  "nigger",
  "niggers",
  "nigga",
  "niggas",
  "faggot",
  "faggots",
  "kike",
  "kikes",
  // Not "spic" ("Spic and Span") or "chink(s)" ("a chink in the fence"):
  // their everyday meanings would block ordinary posts.
  "spics",
  "tranny",
  "trannies",
  // Explicit sexual terms
  "cunt",
  "cunts",
  "porn",
  "porno",
  "pornography",
  "blowjob",
  "blowjobs",
  "handjob",
  "handjobs",
  "cumshot",
  "dildo",
  "dildos",
];

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// One compiled regex. Longest terms first so the alternation prefers them.
const BLOCKED_REGEX = new RegExp(
  `(?<![\\p{L}\\p{N}])(${[...BLOCKED_TERMS]
    .map(normalize)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|")})(?![\\p{L}\\p{N}])`,
  "u",
);

/** Returns the first blocked term found in `text`, or null. */
export function findBlockedTerm(text: string): string | null {
  if (!text) return null;
  const match = BLOCKED_REGEX.exec(normalize(text));
  return match ? match[1] : null;
}

/**
 * Throws `ContentNotAllowedError` naming the first field that contains a
 * blocked term. Null, undefined and empty values are skipped.
 */
export function assertAllowedText(
  fields: Record<string, string | null | undefined>,
): void {
  for (const [field, value] of Object.entries(fields)) {
    if (typeof value === "string" && findBlockedTerm(value) !== null) {
      throw new ContentNotAllowedError(field);
    }
  }
}
