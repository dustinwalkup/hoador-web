import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import { blindReviewDAL, neighborhoodNeedsDAL, userDAL } from "@/dal";
import {
  createBlindReview,
  createCommunity,
  createNeed,
  createServiceBooking,
  createServiceListing,
  createUser,
  createVisibility,
} from "@/test/integration/factories";

/**
 * HOA-127 task 5.3 against a REAL Postgres: removing a need, hiding a review
 * and clearing a profile. Each runs on the caller's transaction, and each
 * takes effect on the very next read (Req 4.6), so the reads are checked here
 * too: the `hidden_at IS NULL` filters are SQL, and only a real database can
 * show they hold.
 */

const { neighborhoodNeeds, blindReviews, user } = schema;

const MISSING_UUID = "00000000-0000-4000-8000-000000000000";

const needRow = async (id: string) =>
  (
    await db
      .select()
      .from(neighborhoodNeeds)
      .where(eq(neighborhoodNeeds.id, id))
  )[0];
const reviewRow = async (id: string) =>
  (await db.select().from(blindReviews).where(eq(blindReviews.id, id)))[0];
const userRow = async (id: string) =>
  (await db.select().from(user).where(eq(user.id, id)))[0];

describe("neighborhoodNeedsDAL.adminRemoveNeed (real DB)", () => {
  async function setup() {
    const community = await createCommunity();
    const creator = await createUser();
    const viewer = await createUser();
    await createVisibility(community.id, creator.id, viewer.id);
    const need = await createNeed(creator.id, { communityId: community.id });
    const feed = async () =>
      (
        await neighborhoodNeedsDAL.listFeed(
          viewer.id,
          [community.id],
          { openOnly: false },
          { page: 1, limit: 20 },
        )
      ).data.map((n) => n.id);
    return { community, creator, viewer, need, feed };
  }

  it("closes and deletes the need in one step, with close reason admin (Req 4.3)", async () => {
    const { need } = await setup();

    const result = await db.transaction((tx) =>
      neighborhoodNeedsDAL.adminRemoveNeed(need.id, tx),
    );

    expect(result).toEqual({ removed: true });
    const row = await needRow(need.id);
    expect(row).toMatchObject({
      status: "closed",
      closeReason: "admin",
      closedAt: expect.any(Date),
      deletedAt: expect.any(Date),
    });
    expect(row.closedAt).toEqual(row.deletedAt);
  });

  it("takes the need out of the feed and the detail on the next read (Req 4.6)", async () => {
    const { need, feed } = await setup();
    expect(await feed()).toEqual([need.id]);
    expect(await neighborhoodNeedsDAL.getNeedDetail(need.id)).not.toBeNull();

    await db.transaction((tx) =>
      neighborhoodNeedsDAL.adminRemoveNeed(need.id, tx),
    );

    expect(await feed()).toEqual([]);
    expect(await neighborhoodNeedsDAL.getNeedDetail(need.id)).toBeNull();
  });

  it("removes a need its creator had already closed", async () => {
    const { creator, community, feed } = await setup();
    const closed = await createNeed(creator.id, {
      communityId: community.id,
      status: "closed",
      closeReason: "manual",
      closedAt: new Date(Date.now() - 60_000),
    });

    const result = await db.transaction((tx) =>
      neighborhoodNeedsDAL.adminRemoveNeed(closed.id, tx),
    );

    expect(result).toEqual({ removed: true });
    expect(await needRow(closed.id)).toMatchObject({
      closeReason: "admin",
      deletedAt: expect.any(Date),
    });
    expect(await feed()).not.toContain(closed.id);
  });

  it("leaves a need the creator already deleted alone", async () => {
    const { creator } = await setup();
    const deleted = await createNeed(creator.id, {
      deletedAt: new Date(Date.now() - 60_000),
    });

    const result = await db.transaction((tx) =>
      neighborhoodNeedsDAL.adminRemoveNeed(deleted.id, tx),
    );

    expect(result).toEqual({ removed: false });
    expect(await needRow(deleted.id)).toEqual(deleted);
  });

  it("reports nothing removed for a need that does not exist", async () => {
    await expect(
      db.transaction((tx) =>
        neighborhoodNeedsDAL.adminRemoveNeed(MISSING_UUID, tx),
      ),
    ).resolves.toEqual({ removed: false });
  });

  it("is undone when the caller's transaction rolls back", async () => {
    const { need } = await setup();

    await expect(
      db.transaction(async (tx) => {
        await neighborhoodNeedsDAL.adminRemoveNeed(need.id, tx);
        throw new Error("later step failed");
      }),
    ).rejects.toThrow("later step failed");

    expect(await needRow(need.id)).toEqual(need);
  });
});

describe("blindReviewDAL.hide (real DB)", () => {
  /**
   * Reviewee R has two released reviews: a 5 from A (on A's booking with R)
   * and a 1 from C (on its own booking). R's 4 about A sits on the same
   * booking as A's review. The tests hide the 1 or R's 4.
   */
  async function setup() {
    const admin = await createUser({ userType: "admin" });
    const r = await createUser();
    const a = await createUser();
    const c = await createUser();
    const service = await createServiceListing(r.id);
    const booking = await createServiceBooking(service, a.id);
    const kept = await createBlindReview({
      reviewerId: a.id,
      revieweeId: r.id,
      serviceBookingId: booking.id,
      rating: 5,
    });
    const counterpart = await createBlindReview({
      reviewerId: r.id,
      revieweeId: a.id,
      serviceBookingId: booking.id,
      rating: 4,
    });
    const target = await createBlindReview({
      reviewerId: c.id,
      revieweeId: r.id,
      rating: 1,
    });
    return { admin, r, a, c, booking, kept, counterpart, target };
  }

  const profileIds = async (revieweeId: string) => {
    const page = await blindReviewDAL.findReleasedByReviewee(revieweeId, {
      limit: 10,
      offset: 0,
    });
    return { ids: page.data.map((x) => x.id), total: page.pagination.total };
  };

  it("hides the review, keeps the row, and returns the reviewee (Req 4.4)", async () => {
    const { admin, r, target } = await setup();

    const result = await db.transaction((tx) =>
      blindReviewDAL.hide(target.id, admin.id, "Abusive language", tx),
    );

    expect(result).toEqual({ hidden: true, revieweeId: r.id });
    expect(await reviewRow(target.id)).toEqual({
      ...target,
      hiddenAt: expect.any(Date),
      hiddenBy: admin.id,
      hiddenReason: "Abusive language",
    });
  });

  it("drops a hidden review from the profile list and its total", async () => {
    const { admin, r, kept, target } = await setup();
    expect((await profileIds(r.id)).total).toBe(2);

    await db.transaction((tx) =>
      blindReviewDAL.hide(target.id, admin.id, "Abusive language", tx),
    );

    expect(await profileIds(r.id)).toEqual({ ids: [kept.id], total: 1 });
    const services = await blindReviewDAL.findReleasedByReviewee(r.id, {
      limit: 10,
      offset: 0,
      context: "service",
    });
    expect(services.data.map((x) => x.id)).toEqual([kept.id]);
  });

  it("drops a hidden review from its booking's detail", async () => {
    const { admin, booking, kept, counterpart } = await setup();

    await db.transaction((tx) =>
      blindReviewDAL.hide(counterpart.id, admin.id, "Abusive language", tx),
    );

    const reviews = await blindReviewDAL.findReleasedByBooking({
      serviceBookingId: booking.id,
    });
    expect(reviews.map((x) => x.id)).toEqual([kept.id]);
  });

  it("leaves a hidden review out of the live aggregate", async () => {
    const { admin, r, target } = await setup();
    expect(await blindReviewDAL.getAggregate(r.id)).toEqual({
      averageRating: 3,
      totalReviews: 2,
    });

    await db.transaction((tx) =>
      blindReviewDAL.hide(target.id, admin.id, "Abusive language", tx),
    );

    expect(await blindReviewDAL.getAggregate(r.id)).toEqual({
      averageRating: 5,
      totalReviews: 1,
    });
    expect(await blindReviewDAL.getAggregate(r.id, "service")).toEqual({
      averageRating: 5,
      totalReviews: 1,
    });
  });

  it("recomputes the cached aggregate without it, in the same transaction", async () => {
    const { admin, r, target } = await setup();
    await userDAL.updateReviewAggregate(r.id);
    expect(await userRow(r.id)).toMatchObject({
      reviewAggregateRating: "3.00",
      reviewCount: 2,
    });

    await db.transaction(async (tx) => {
      const { revieweeId } = await blindReviewDAL.hide(
        target.id,
        admin.id,
        "Abusive language",
        tx,
      );
      await userDAL.updateReviewAggregate(revieweeId!, tx);
    });

    expect(await userRow(r.id)).toMatchObject({
      reviewAggregateRating: "5.00",
      reviewCount: 1,
    });
  });

  it("leaves an already hidden review alone", async () => {
    const { admin, target } = await setup();
    await db.transaction((tx) =>
      blindReviewDAL.hide(target.id, admin.id, "First reason", tx),
    );
    const before = await reviewRow(target.id);

    const result = await db.transaction((tx) =>
      blindReviewDAL.hide(target.id, admin.id, "Second reason", tx),
    );

    expect(result).toEqual({ hidden: false, revieweeId: null });
    expect(await reviewRow(target.id)).toEqual(before);
  });

  it("reports nothing hidden for a review that does not exist", async () => {
    const admin = await createUser({ userType: "admin" });

    await expect(
      db.transaction((tx) =>
        blindReviewDAL.hide(MISSING_UUID, admin.id, "Abusive language", tx),
      ),
    ).resolves.toEqual({ hidden: false, revieweeId: null });
  });

  it("is undone when the caller's transaction rolls back", async () => {
    const { admin, target } = await setup();

    await expect(
      db.transaction(async (tx) => {
        await blindReviewDAL.hide(target.id, admin.id, "Abusive language", tx);
        throw new Error("later step failed");
      }),
    ).rejects.toThrow("later step failed");

    expect(await reviewRow(target.id)).toEqual(target);
  });
});

describe("userDAL.adminClearProfile (real DB)", () => {
  const PHOTO = "https://abc.public.blob.vercel-storage.com/avatars/me.jpg";
  const GOOGLE = "https://lh3.googleusercontent.com/a/photo";

  it("clears bio, profile photo and image and returns the old photo URLs (Req 4.5)", async () => {
    const owner = await createUser({
      bio: "Call me at 555-0100",
      profileImageUrl: PHOTO,
      image: GOOGLE,
    });

    const result = await db.transaction((tx) =>
      userDAL.adminClearProfile(owner.id, tx),
    );

    expect(result).toEqual({
      cleared: true,
      previousProfileImageUrl: PHOTO,
      previousImage: GOOGLE,
    });
    const row = await userRow(owner.id);
    expect(row).toMatchObject({
      bio: null,
      profileImageUrl: null,
      image: null,
    });
    expect(row.name).toBe(owner.name);
    const profile = await userDAL.getUserById(owner.id);
    expect(profile).toMatchObject({
      bio: null,
      profileImageUrl: null,
      image: null,
    });
  });

  it("reports nothing cleared for a profile with no bio or photo", async () => {
    const owner = await createUser({
      bio: null,
      profileImageUrl: null,
      image: null,
    });

    await expect(
      db.transaction((tx) => userDAL.adminClearProfile(owner.id, tx)),
    ).resolves.toEqual({
      cleared: false,
      previousProfileImageUrl: null,
      previousImage: null,
    });
  });

  it("reports nothing cleared for a user that does not exist", async () => {
    await expect(
      db.transaction((tx) => userDAL.adminClearProfile("user-missing", tx)),
    ).resolves.toEqual({
      cleared: false,
      previousProfileImageUrl: null,
      previousImage: null,
    });
  });

  it("is undone when the caller's transaction rolls back", async () => {
    const owner = await createUser({ bio: "Hello", profileImageUrl: PHOTO });

    await expect(
      db.transaction(async (tx) => {
        await userDAL.adminClearProfile(owner.id, tx);
        throw new Error("later step failed");
      }),
    ).rejects.toThrow("later step failed");

    expect(await userRow(owner.id)).toMatchObject({
      bio: "Hello",
      profileImageUrl: PHOTO,
    });
  });
});
