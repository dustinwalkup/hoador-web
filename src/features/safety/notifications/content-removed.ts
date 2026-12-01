import { sendNotification } from "@/features/notifications/utils/send-notification";

/** The removed-content kinds this notice covers (D-CS-8). */
export type ContentRemovedTargetType = "need" | "review" | "profile";

/**
 * Copy per target. Short and plain, no em dashes (UI copy rule). Listings and
 * service listings are not here: their removal reuses each one's existing
 * "needs changes" notice, so owners can edit and resubmit as they do today.
 */
const COPY: Record<ContentRemovedTargetType, { title: string; lead: string }> =
  {
    need: {
      title: "Your need was removed",
      lead: "We removed one of your needs.",
    },
    review: {
      title: "Your review was removed",
      lead: "We removed one of your reviews.",
    },
    profile: {
      title: "Your profile was changed",
      lead: "We removed your bio and profile photo.",
    },
  };

/**
 * Tell the owner an admin removed their need, review or profile content after
 * a report, and why (Req 4.3, 4.4, 4.5). In-app and push (the `bookings`
 * category, like the listing rejection notices); the in-app row is always
 * written.
 *
 * Throws if the in-app row could not be written. `sendNotification` reports
 * that as `{ success: false }` rather than rejecting, which would let the
 * caller's `.catch(captureNonCriticalError)` miss a lost moderation notice.
 */
export async function sendContentRemovedNotification(args: {
  userId: string;
  targetType: ContentRemovedTargetType;
  reason: string;
}): Promise<void> {
  const copy = COPY[args.targetType];

  const result = await sendNotification({
    userId: args.userId,
    type: "content_removed",
    title: copy.title,
    message: `${copy.lead} Reason: ${args.reason}`,
    data: { targetType: args.targetType },
  });

  if (!result.success) {
    throw new Error(
      `content_removed notification not created: ${result.error ?? "unknown error"}`,
    );
  }
}
