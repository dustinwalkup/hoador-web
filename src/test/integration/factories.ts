import { randomUUID } from "node:crypto";
import { and, eq, or } from "drizzle-orm";
import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import { startOfMarketToday } from "@/features/rentals/lib/availability";
import { toWallClock } from "@/features/schedule/lib/build-schedule";

const {
  user,
  communities,
  communityMemberships,
  communityVisibility,
  listingCategories,
  listings,
  rentalRequests,
  serviceListingCategories,
  serviceListings,
  serviceBookings,
} = schema;

/**
 * Thin insert helpers for the real-Postgres suite. Each returns the created
 * row; `overrides` replace any default. Defaults are the minimum the schema
 * requires, so a test states only what it cares about.
 *
 * Deliberately direct inserts, not DAL calls: a factory must not depend on the
 * code under test.
 */

const unique = () => randomUUID().slice(0, 8);

const DAY = 24 * 60 * 60 * 1000;
/**
 * Midnight of the day `days` after the MARKET's (Central) today, in the shape
 * a stored booked day has: what the app's day checks (`isPastDay`,
 * `isFutureDay`, `startOfMarketToday`) compare against.
 *
 * Not the runner's today: on a UTC runner from 7pm Central (6pm in winter) the
 * UTC day has already turned, so a rental "starting today" started tomorrow
 * as far as the app was concerned (HOA-124). Stepped with `setDate`, not in
 * 24-hour multiples, so a count across a DST change still lands on midnight.
 */
export const daysFromToday = (days: number) => {
  const d = startOfMarketToday();
  d.setDate(d.getDate() + days);
  return d;
};

export async function createUser(
  overrides: Partial<typeof user.$inferInsert> = {},
) {
  const id = overrides.id ?? `user-${unique()}`;
  const [row] = await db
    .insert(user)
    .values({
      id,
      name: "Test User",
      email: `${id}@integration.test`,
      emailVerified: true,
      firstName: "Test",
      lastName: "User",
      status: "active",
      ...overrides,
    })
    .returning();
  return row;
}

export async function createCommunity(
  overrides: Partial<typeof communities.$inferInsert> = {},
) {
  const [row] = await db
    .insert(communities)
    .values({ name: `Community ${unique()}`, ...overrides })
    .returning();
  return row;
}

/**
 * Make each user visible in `communityId` — what signup's visibility
 * initialization does. Quote, approve and accept require both parties to be
 * visible in the listing's community (BIZ-08).
 *
 * A user with no home yet also gets `communityId` as their primary
 * membership, as signup gives them: the member-based rule (SETTINGS-004)
 * reads each party's home community and fails closed without one. A user who
 * already has a home keeps it.
 */
export async function createVisibility(
  communityId: string,
  ...userIds: string[]
) {
  await db
    .insert(communityMemberships)
    .values(userIds.map((userId) => ({ userId, communityId, isPrimary: true })))
    .onConflictDoNothing();
  return db
    .insert(communityVisibility)
    .values(userIds.map((userId) => ({ userId, communityId, isVisible: true })))
    .returning();
}

export async function createListing(
  ownerId: string,
  overrides: Partial<typeof listings.$inferInsert> = {},
) {
  const communityId = overrides.communityId ?? (await createCommunity()).id;
  const categoryId =
    overrides.categoryId ??
    (
      await db
        .insert(listingCategories)
        .values({ name: `Category ${unique()}` })
        .returning()
    )[0].id;
  const [row] = await db
    .insert(listings)
    .values({
      ownerId,
      communityId,
      categoryId,
      name: "Pressure Washer",
      description: "Integration-test listing",
      condition: "good",
      dailyRate: "25.00",
      status: "available",
      approvalStatus: "approved",
      ...overrides,
    })
    .returning();
  return row;
}

export async function createRentalRequest(
  listingId: string,
  renterId: string,
  ownerId: string,
  overrides: Partial<typeof rentalRequests.$inferInsert> = {},
) {
  const [row] = await db
    .insert(rentalRequests)
    .values({
      listingId,
      renterId,
      ownerId,
      startDate: daysFromToday(3),
      endDate: daysFromToday(5),
      totalDays: 3,
      dailyRate: "25.00",
      totalAmount: "81.00",
      expiresAt: new Date(Date.now() + 3 * DAY),
      ...overrides,
    })
    .returning();
  return row;
}

export async function createServiceListing(
  providerId: string,
  overrides: Partial<typeof serviceListings.$inferInsert> = {},
) {
  const communityId = overrides.communityId ?? (await createCommunity()).id;
  const categoryId =
    overrides.categoryId ??
    (
      await db
        .insert(serviceListingCategories)
        .values({ name: `Service category ${unique()}` })
        .returning()
    )[0].id;
  const [row] = await db
    .insert(serviceListings)
    .values({
      providerId,
      communityId,
      categoryId,
      title: "Lawn mowing",
      description: "Integration-test service",
      pricingType: "fixed",
      price: "50.00",
      status: "active",
      ...overrides,
    })
    .returning();
  return row;
}

export async function createServiceBooking(
  listing: { id: string; providerId: string; communityId: string },
  requesterId: string,
  overrides: Partial<typeof serviceBookings.$inferInsert> = {},
) {
  const [row] = await db
    .insert(serviceBookings)
    .values({
      listingId: listing.id,
      providerId: listing.providerId,
      communityId: listing.communityId,
      requesterId,
      proposedDate: toWallClock(daysFromToday(3), { dateOnly: true }),
      proposedTime: "10:00",
      servicePrice: "50.00",
      serviceFee: "4.00",
      totalAmount: "54.00",
      expiresAt: new Date(Date.now() + 3 * DAY),
      ...overrides,
    })
    .returning();
  return row;
}

// ── Content safety: blocks (HOA-127, lane W1) ────────────────────────────────

/** The four block states every block test runs (test plan § 1). */
export type BlockDirection = "none" | "v_blocks_o" | "o_blocks_v" | "both";

/** The three states in which a block exists between V and O. */
export const BLOCKED_DIRECTIONS = ["v_blocks_o", "o_blocks_v", "both"] as const;

/**
 * Viewer V, owner O and control user X in one community, all visible to each
 * other, with no blocks yet. `setDirection` replaces whatever block exists
 * between V and O with the given state; X is never blocked, so X always sees
 * O's content (test plan § 3).
 *
 * Blocks are direct inserts, not `userBlockDAL` calls, like every factory here.
 */
export async function blockScenario() {
  const community = await createCommunity();
  const v = await createUser({ name: "Viewer V", firstName: "Viewer" });
  const o = await createUser({ name: "Owner O", firstName: "Owner" });
  const x = await createUser({ name: "Control X", firstName: "Control" });
  await createVisibility(community.id, v.id, o.id, x.id);

  const { userBlocks } = schema;

  async function setDirection(direction: BlockDirection) {
    await db
      .delete(userBlocks)
      .where(
        or(
          and(eq(userBlocks.blockerId, v.id), eq(userBlocks.blockedId, o.id)),
          and(eq(userBlocks.blockerId, o.id), eq(userBlocks.blockedId, v.id)),
        ),
      );
    const rows = [
      ...(direction === "v_blocks_o" || direction === "both"
        ? [{ blockerId: v.id, blockedId: o.id }]
        : []),
      ...(direction === "o_blocks_v" || direction === "both"
        ? [{ blockerId: o.id, blockedId: v.id }]
        : []),
    ];
    if (rows.length > 0) await db.insert(userBlocks).values(rows);
  }

  return { community, v, o, x, setDirection };
}

// ── Content safety: reports and removable content (HOA-127, lane W3) ─────────

type NewReportRow = typeof schema.contentReports.$inferInsert;
type ReportTargetType = NewReportRow["targetType"];

/** A minimal snapshot of the right shape for `targetType`. */
function defaultReportSnapshot(
  targetType: ReportTargetType,
): NewReportRow["snapshot"] {
  switch (targetType) {
    case "listing":
    case "service_listing":
      return {
        targetType,
        title: "Reported item",
        description: "Integration-test content",
        imageUrls: [],
      };
    case "need":
      return {
        targetType,
        title: "Reported need",
        description: "Integration-test need",
      };
    case "review":
      return {
        targetType,
        rating: 1,
        comment: "Integration-test review",
        revieweeId: "user-unknown",
      };
    case "profile":
      return { targetType, name: "Reported User", bio: null, photoUrl: null };
    case "conversation":
      return { targetType, messages: [] };
  }
}

/**
 * One content report, open unless `overrides.status` says otherwise. A new
 * reporter is created unless `reporterId` is given; the target id is random
 * unless `targetId` is given. Direct insert, so it bypasses the open-duplicate
 * guard only where the database itself allows it (the partial unique index
 * still applies).
 */
export async function makeReport(overrides: Partial<NewReportRow> = {}) {
  const targetType = overrides.targetType ?? "listing";
  const reporterId =
    overrides.reporterId !== undefined
      ? overrides.reporterId
      : (await createUser()).id;
  const [row] = await db
    .insert(schema.contentReports)
    .values({
      targetId: randomUUID(),
      reason: "spam_scam",
      snapshot: defaultReportSnapshot(targetType),
      ...overrides,
      targetType,
      reporterId,
    })
    .returning();
  return row;
}

/**
 * `n` open reports on one target, each from a different new reporter (one
 * reporter can hold only one open report per target). Inserted one after
 * another, so `createdAt` ascends in array order.
 */
export async function makeOpenReports(
  n: number,
  target: {
    targetType: ReportTargetType;
    targetId: string;
    reportedUserId?: string | null;
  },
) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push(await makeReport({ ...target, status: "open" }));
  }
  return rows;
}

/**
 * An open rental need by `creatorId`. Its community is new unless
 * `communityId` is given; the category id is random (needs carry no category
 * FK).
 */
export async function createNeed(
  creatorId: string,
  overrides: Partial<typeof schema.neighborhoodNeeds.$inferInsert> = {},
) {
  const communityId = overrides.communityId ?? (await createCommunity()).id;
  const [row] = await db
    .insert(schema.neighborhoodNeeds)
    .values({
      createdByUserId: creatorId,
      communityId,
      type: "rental",
      categoryId: randomUUID(),
      title: "Need a ladder",
      description: "Integration-test need",
      ...overrides,
    })
    .returning();
  return row;
}

/**
 * A released blind review by `reviewerId` about `revieweeId`. Without a
 * booking id it gets its own service booking (reviewee as provider), so the
 * one-booking check constraint holds. Released an hour ago unless
 * `releasedAt` says otherwise.
 */
export async function createBlindReview(
  overrides: Partial<typeof schema.blindReviews.$inferInsert> & {
    reviewerId: string;
    revieweeId: string;
  },
) {
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
  let serviceBookingId = overrides.serviceBookingId;
  if (!serviceBookingId && !overrides.rentalId) {
    const service = await createServiceListing(overrides.revieweeId);
    serviceBookingId = (
      await createServiceBooking(service, overrides.reviewerId)
    ).id;
  }
  const [row] = await db
    .insert(schema.blindReviews)
    .values({
      rating: 5,
      comment: "Integration-test review",
      releasedAt: hourAgo,
      reviewWindowEndAt: hourAgo,
      ...overrides,
      serviceBookingId,
    })
    .returning();
  return row;
}

/**
 * Suspends or reactivates a user by setting `status` directly. Enough for the
 * Req 5 visibility checks, which only read `user.status`. A test of the admin
 * path itself (Req 5.6) goes through `AdminUserService.setStatus` instead.
 */
export async function suspend(userId: string) {
  await db.update(user).set({ status: "suspended" }).where(eq(user.id, userId));
}

export async function unsuspend(userId: string) {
  await db.update(user).set({ status: "active" }).where(eq(user.id, userId));
}
