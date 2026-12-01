export const dynamic = "force-dynamic";
import { notFound } from "next/navigation";
import { getCurrentUser } from "@/features/auth/utils/session";
import { ListingDetailView } from "@/features/listings/components/listing-detail-view";
import { TrackViewContent } from "@/components/analytics/track-view-content";
import { listingDAL } from "@/dal";
import { canViewOwnerItem } from "@/features/community/utils/item-visibility";
import { SafetyService } from "@/features/safety/services/safety-service";

export const metadata = {
  title: "Listing Details",
  description: "View detailed information about this listing",
};

interface ToolDetailPageProps {
  params: Promise<{ id: string }>;
}

const BROWSEABLE_STATUSES = new Set(["available", "rented"]);

export default async function ToolDetailPage({ params }: ToolDetailPageProps) {
  const currentUser = await getCurrentUser();
  if (!currentUser) return notFound();
  const { id } = await params;
  const listing = await listingDAL.getListingById(id, currentUser.id);

  if (!listing) {
    notFound();
  }

  const isOwner = currentUser.id === listing.owner.id;

  // Symmetric visibility (R5 + SETTINGS-004): a non-owner may view a
  // browseable listing only if both the viewer and the owner are visible in
  // the listing's home community and neither has hidden the other's home
  // community — the same rule the tool search applies.
  if (!isOwner) {
    if (!BROWSEABLE_STATUSES.has(listing.status)) {
      notFound();
    }
    const visible = await canViewOwnerItem(
      currentUser.id,
      listing.owner.id,
      listing.communityId,
    );
    if (!visible) {
      notFound();
    }
    // A block either way, or a suspended owner: not found, like a missing
    // listing (HOA-127, Req 5.1, 7.2). Never folded into the visibility check
    // (D-CS-1).
    if (
      !(await SafetyService.isOwnerReachable(currentUser.id, listing.owner.id))
    ) {
      notFound();
    }
  }

  return (
    <>
      <TrackViewContent contentId={listing.id} contentName={listing.name} />
      <ListingDetailView listing={listing} isOwner={isOwner} />
    </>
  );
}
