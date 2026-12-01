import {
  blindReviewDAL,
  communityDAL,
  listingDAL,
  messagesDAL,
  neighborhoodNeedsDAL,
  serviceListingDAL,
  userDAL,
} from "@/dal";
import type { ContentReportTargetType } from "@/dal/content-report.dal";
import { DALError, NotFoundError } from "@/dal/errors";
import { canViewOwnerItem } from "@/features/community/utils/item-visibility";
import { SafetyService } from "@/features/safety/services/safety-service";
import type { ReportSnapshot } from "@/features/safety/types";

/**
 * Resolving the target of a new content report (HOA-127 task 4.2).
 *
 * A report may only name something the reporter can see (Req 1.7), so each
 * target goes through the same gates its detail route applies. Everything the
 * reporter can't see, for whatever reason, is the SAME `NotFoundError` a
 * missing target produces: a report must not become a way to probe for
 * content or for a block.
 *
 * The owner of a target always resolves it, whatever its state, so
 * `createReport` can refuse it as their own (Req 1.2) instead of a 404.
 *
 * Spec: specs/content-safety/2-design.md § 2 (`createReport` step 2)
 */

/** Who the report is against, and the copy stored with it (Req 1.4, 1.5). */
export interface ResolvedReportTarget {
  ownerId: string;
  ownerName: string;
  snapshot: ReportSnapshot;
}

/** Most recent messages kept with a conversation report (Req 1.6). */
export const CONVERSATION_SNAPSHOT_MESSAGES = 50;

/** Statuses a non-owner may see, as on listing detail. */
const BROWSEABLE_LISTING_STATUSES = new Set(["available", "rented"]);

/** One label per type, so a missing and a hidden target read the same. */
const NOT_FOUND_LABEL: Record<ContentReportTargetType, string> = {
  listing: "Listing",
  service_listing: "Service listing",
  need: "Need",
  review: "Review",
  profile: "User",
  conversation: "Conversation",
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `first last`, else the account name, else "Neighbor" (the inbox's rule). */
function personName(p: {
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
}): string {
  return (
    [p.firstName, p.lastName].filter(Boolean).join(" ").trim() ||
    p.name?.trim() ||
    "Neighbor"
  );
}

type Resolver = (
  reporterId: string,
  targetId: string,
  notFound: () => NotFoundError,
) => Promise<ResolvedReportTarget>;

/**
 * The owner-side gates every item target shares: the community rule
 * (`canViewOwnerItem`) and, as its sibling, the block and suspension check
 * (D-CS-1). Skipped for the owner.
 */
async function assertItemVisible(
  reporterId: string,
  ownerId: string,
  communityId: string,
  notFound: () => NotFoundError,
): Promise<void> {
  if (reporterId === ownerId) return;
  if (!(await canViewOwnerItem(reporterId, ownerId, communityId))) {
    throw notFound();
  }
  await assertReachable(reporterId, ownerId, notFound);
}

/** A block either way, or a suspended owner: `notFound()` (Req 5.1, 7.2). */
async function assertReachable(
  reporterId: string,
  ownerId: string,
  notFound: () => NotFoundError,
): Promise<void> {
  await readOrNotFound(
    () => SafetyService.assertOwnerReachable(reporterId, ownerId, "Owner"),
    notFound,
  );
}

/** Runs a read, turning a DAL "not found" or "not yours" into `notFound()`. */
async function readOrNotFound<T>(
  read: () => Promise<T>,
  notFound: () => NotFoundError,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof DALError && [403, 404].includes(error.statusCode)) {
      throw notFound();
    }
    throw error;
  }
}

const resolveListing: Resolver = async (reporterId, id, notFound) => {
  // No viewer id: `getListingById` counts a view when given one.
  const listing = await readOrNotFound(
    () => listingDAL.getListingById(id),
    notFound,
  );
  if (!listing) throw notFound();
  const ownerId = listing.owner.id;
  if (
    reporterId !== ownerId &&
    (!BROWSEABLE_LISTING_STATUSES.has(listing.status) ||
      listing.approvalStatus !== "approved")
  ) {
    throw notFound();
  }
  await assertItemVisible(reporterId, ownerId, listing.communityId, notFound);

  return {
    ownerId,
    ownerName: personName(listing.owner),
    snapshot: {
      targetType: "listing",
      title: listing.name,
      description: listing.description ?? null,
      imageUrls: (listing.images ?? []).map((image) => image.imageUrl),
    },
  };
};

const resolveServiceListing: Resolver = async (reporterId, id, notFound) => {
  const listing = await serviceListingDAL.getById(id);
  if (!listing) throw notFound();
  const ownerId = listing.providerId;
  if (reporterId !== ownerId && listing.status !== "active") throw notFound();
  await assertItemVisible(reporterId, ownerId, listing.communityId, notFound);

  return {
    ownerId,
    ownerName: personName(listing.provider),
    snapshot: {
      targetType: "service_listing",
      title: listing.title,
      description: listing.description ?? null,
      imageUrls: listing.photos ?? [],
    },
  };
};

const resolveNeed: Resolver = async (reporterId, id, notFound) => {
  // Soft-deleted needs are excluded here.
  const need = await neighborhoodNeedsDAL.getNeedById(id);
  if (!need) throw notFound();
  const ownerId = need.createdByUserId;
  await assertItemVisible(reporterId, ownerId, need.communityId, notFound);
  const creator = await readOrNotFound(
    () => userDAL.getUserById(ownerId),
    notFound,
  );

  return {
    ownerId,
    ownerName: personName(creator),
    snapshot: {
      targetType: "need",
      title: need.title,
      description: need.description ?? null,
    },
  };
};

/**
 * Released and not hidden. No block or suspension gate: reviews stay displayed
 * across both (Req 7.8, 5.4), so they stay reportable, including one written
 * about the reporter (Req 1.13).
 */
const resolveReview: Resolver = async (reporterId, id, notFound) => {
  const review = await blindReviewDAL.findById(id);
  if (!review) throw notFound();
  const ownerId = review.reviewerId;
  if (reporterId !== ownerId && (!review.releasedAt || review.hiddenAt)) {
    throw notFound();
  }
  const reviewer = await readOrNotFound(
    () => userDAL.getUserById(ownerId),
    notFound,
  );

  return {
    ownerId,
    ownerName: personName(reviewer),
    snapshot: {
      targetType: "review",
      rating: review.rating,
      comment: review.comment ?? null,
      revieweeId: review.revieweeId,
    },
  };
};

/**
 * The public profile's gates (`GET /api/services/providers/[userId]`): the
 * block and suspension check first, then a shared visible community and
 * neither having hidden the other. That route answers the second with 403;
 * here both are the same 404 (Req 1.7, D-CS-11).
 */
const resolveProfile: Resolver = async (reporterId, userId, notFound) => {
  const profile = await readOrNotFound(
    () => userDAL.getUserById(userId),
    notFound,
  );
  if (reporterId !== userId) {
    await assertReachable(reporterId, userId, notFound);
    const [reporterCommunities, profileCommunities, mutuallyVisible] =
      await Promise.all([
        communityDAL.getVisibleCommunityIds(reporterId),
        communityDAL.getVisibleCommunityIds(userId),
        communityDAL.areMutuallyVisible(reporterId, userId),
      ]);
    const theirs = new Set(profileCommunities);
    if (!mutuallyVisible || !reporterCommunities.some((c) => theirs.has(c))) {
      throw notFound();
    }
  }

  const name = personName(profile);
  return {
    ownerId: userId,
    ownerName: name,
    snapshot: {
      targetType: "profile",
      name,
      bio: profile.bio ?? null,
      photoUrl: profile.profileImageUrl ?? profile.image ?? null,
    },
  };
};

/**
 * Participants only (Req 1.6); the owner is the other participant. Messages
 * come back oldest first, as the thread renders them.
 */
const resolveConversation: Resolver = async (reporterId, id, notFound) => {
  const details = await readOrNotFound(
    () =>
      messagesDAL.getConversationDetails(id, reporterId, {
        limit: CONVERSATION_SNAPSHOT_MESSAGES,
      }),
    notFound,
  );
  const ownerId = details.otherUser.id;

  return {
    ownerId,
    ownerName: details.otherUser.name,
    snapshot: {
      targetType: "conversation",
      messages: details.messages.map((message) => ({
        senderId: message.sender === "me" ? reporterId : ownerId,
        content: message.content,
        createdAt: new Date(message.time).toISOString(),
      })),
    },
  };
};

const RESOLVERS: Record<ContentReportTargetType, Resolver> = {
  listing: resolveListing,
  service_listing: resolveServiceListing,
  need: resolveNeed,
  review: resolveReview,
  profile: resolveProfile,
  conversation: resolveConversation,
};

/**
 * The owner of a reported target and a snapshot of it, as the reporter sees
 * it now.
 *
 * @throws NotFoundError when the target is missing or the reporter can't see
 *   it, with the same message either way.
 */
export async function resolveReportTarget(
  reporterId: string,
  targetType: ContentReportTargetType,
  targetId: string,
): Promise<ResolvedReportTarget> {
  const notFound = () =>
    new NotFoundError(NOT_FOUND_LABEL[targetType], targetId);
  // Every id but a profile's (a user id) is a uuid; anything else can't exist,
  // and Postgres would reject it as a 500 rather than a 404.
  if (targetType !== "profile" && !UUID_RE.test(targetId)) throw notFound();

  return RESOLVERS[targetType](reporterId, targetId, notFound);
}
