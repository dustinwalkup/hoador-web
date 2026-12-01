import { sendNotification } from "@/features/notifications/utils/send-notification";
import {
  generateListingRejectionEmailHtml,
  generateListingRejectionEmailText,
} from "@/features/notifications/utils/email-templates";

/**
 * Tell a listing owner their listing needs changes (in-app + email).
 * Shared by the admin reject route and, later, report resolution.
 */
export async function sendListingRejectedNotification(args: {
  ownerId: string;
  ownerEmail: string;
  ownerFirstName?: string | null;
  listingId: string;
  listingName: string;
  reason: string;
}): Promise<void> {
  const baseUrl =
    process.env.NEXT_PUBLIC_APP_URL || "https://hoador-web.vercel.app";
  const garageUrl = `${baseUrl}/dashboard/listings/rentals`;
  const ownerName = args.ownerFirstName || "there";

  await sendNotification({
    userId: args.ownerId,
    type: "listing_rejected",
    title: "Listing Needs Changes",
    message: `Your listing "${args.listingName}" requires changes before it can be approved.`,
    data: {
      listingId: args.listingId,
      listingName: args.listingName,
      rejectionReason: args.reason,
    },
    linkUrl: garageUrl,
    email: {
      to: args.ownerEmail,
      subject: `Your listing "${args.listingName}" needs changes`,
      html: generateListingRejectionEmailHtml({
        ownerName,
        listingName: args.listingName,
        rejectionReason: args.reason,
        garageUrl,
        baseUrl,
      }),
      text: generateListingRejectionEmailText({
        ownerName,
        listingName: args.listingName,
        rejectionReason: args.reason,
        garageUrl,
      }),
    },
  });
}
