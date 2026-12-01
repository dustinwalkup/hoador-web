/**
 * Append a review note onto an accumulating "latest display" scalar such as
 * `rejection_reason`, keeping earlier entries. Each entry is
 * `${label} (${ISO timestamp}): ${text}`, entries separated by `\n\n---\n`;
 * `parseAppendReviewScalar` reads the format back. The durable moderation
 * history is `review_events`, not this column.
 *
 * Shared by the listing and service-listing review queues and the
 * content-safety removal paths (HOA-127).
 */
export function appendReviewScalar(
  existing: string | null | undefined,
  next: string,
  label: string,
): string {
  const trimmed = next.trim();
  if (!trimmed) return existing ?? "";

  const timestamp = new Date().toISOString();
  const nextChunk = `${label} (${timestamp}): ${trimmed}`;

  if (!existing || existing.trim().length === 0) return nextChunk;
  return `${existing}\n\n---\n${nextChunk}`;
}
