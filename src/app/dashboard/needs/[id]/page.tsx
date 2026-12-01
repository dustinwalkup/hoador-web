export const dynamic = "force-dynamic";
import { notFound, redirect } from "next/navigation";
import { getAuthenticatedUser } from "@/features/auth/utils/session";
import { neighborhoodNeedsDAL } from "@/dal";
import { canViewOwnerItem } from "@/features/community/utils/item-visibility";
import { SafetyService } from "@/features/safety/services/safety-service";
import { NeedDetail } from "@/features/neighborhood-needs/components/need-detail";

interface NeedDetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function NeedDetailPage({ params }: NeedDetailPageProps) {
  const auth = await getAuthenticatedUser();
  if (!auth) redirect("/sign-in");

  const { id } = await params;
  const viewerLocation = await neighborhoodNeedsDAL.getUserPrimaryLocation(
    auth.userId,
  );
  // Linked listings leave out owners blocked with this viewer (HOA-127).
  const need = await neighborhoodNeedsDAL.getNeedDetail(
    id,
    viewerLocation,
    auth.userId,
  );

  if (!need || need.deletedAt) {
    notFound();
  }

  const isOwner = need.createdByUserId === auth.userId;

  // Creator and admins always have access; everyone else needs SYMMETRIC
  // visibility — both the viewer AND the creator must be visible in the need's
  // community, and neither may have hidden the other's home community
  // (mirrors the feed + listing-detail rule). A viewer-only check leaks needs
  // whose creator is no longer visible (stale community_visibility, e.g.
  // after a community changes networks).
  if (!isOwner && !auth.isAdmin) {
    const visible = await canViewOwnerItem(
      auth.userId,
      need.createdByUserId,
      need.communityId,
    );
    if (!visible) {
      notFound();
    }
    // A block either way, or a suspended creator: not found, like a missing
    // need (HOA-127, Req 5.1, 7.2). Never folded into the visibility check
    // (D-CS-1). Admins bypass both, as before.
    if (
      !(await SafetyService.isOwnerReachable(auth.userId, need.createdByUserId))
    ) {
      notFound();
    }
  }

  return (
    <div className="container max-w-3xl pb-10">
      <NeedDetail
        need={need}
        currentUserId={auth.userId}
        isAdmin={auth.isAdmin}
      />
    </div>
  );
}
