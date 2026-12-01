import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";

/**
 * `contentReportDAL.getTargetState` against a REAL Postgres (HOA-127 task
 * 5.6, D-CS-13): the admin report detail shows the target as it is now, read
 * by id with no viewer filters, so content a viewer gate would hide (a
 * rejected listing, a suspended owner, a hidden review) still shows here, with
 * its moderation state.
 */

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import { contentReportDAL } from "@/dal";
import {
  createBlindReview,
  createListing,
  createNeed,
  createServiceListing,
  createUser,
  suspend,
} from "@/test/integration/factories";

const MISSING_UUID = "00000000-0000-4000-8000-000000000000";

const GONE = {
  exists: false,
  moderationState: null,
  ownerId: null,
  title: null,
  text: null,
  rating: null,
  photoUrl: null,
};

describe("contentReportDAL.getTargetState (real DB)", () => {
  it("reads a listing, rejected or archived included", async () => {
    const owner = await createUser();
    const listing = await createListing(owner.id, {
      name: "Pressure washer",
      description: "Barely used",
      approvalStatus: "rejected",
    });

    expect(
      await contentReportDAL.getTargetState("listing", listing.id),
    ).toEqual({
      exists: true,
      moderationState: "rejected",
      ownerId: owner.id,
      title: "Pressure washer",
      text: "Barely used",
      rating: null,
      photoUrl: null,
    });

    const archived = await createListing(owner.id, { isActive: false });
    expect(
      await contentReportDAL.getTargetState("listing", archived.id),
    ).toMatchObject({ exists: true, moderationState: "archived" });
  });

  it("reads a service listing whose provider is suspended", async () => {
    const provider = await createUser();
    const service = await createServiceListing(provider.id, {
      title: "Lawn mowing",
      description: "Weekly",
      status: "denied",
    });
    await suspend(provider.id);

    expect(
      await contentReportDAL.getTargetState("service_listing", service.id),
    ).toEqual({
      exists: true,
      moderationState: "denied",
      ownerId: provider.id,
      title: "Lawn mowing",
      text: "Weekly",
      rating: null,
      photoUrl: null,
    });
  });

  it("reads a need, open, closed, deleted by its creator or removed by an admin", async () => {
    const creator = await createUser();
    const open = await createNeed(creator.id, {
      title: "Need a ladder",
      description: "Gutters",
    });
    const closed = await createNeed(creator.id, {
      status: "closed",
      closeReason: "manual",
    });
    const deleted = await createNeed(creator.id, { deletedAt: new Date() });
    const removed = await createNeed(creator.id, {
      status: "closed",
      closeReason: "admin",
      deletedAt: new Date(),
    });

    expect(await contentReportDAL.getTargetState("need", open.id)).toEqual({
      exists: true,
      moderationState: "open",
      ownerId: creator.id,
      title: "Need a ladder",
      text: "Gutters",
      rating: null,
      photoUrl: null,
    });
    const stateOf = async (id: string) =>
      (await contentReportDAL.getTargetState("need", id)).moderationState;
    expect(await stateOf(closed.id)).toBe("closed");
    expect(await stateOf(deleted.id)).toBe("deleted");
    expect(await stateOf(removed.id)).toBe("removed");
  });

  it("reads a review, released, unreleased or hidden", async () => {
    const reviewer = await createUser();
    const reviewee = await createUser();
    const released = await createBlindReview({
      reviewerId: reviewer.id,
      revieweeId: reviewee.id,
      rating: 2,
      comment: "Late and rude",
    });
    const unreleased = await createBlindReview({
      reviewerId: reviewer.id,
      revieweeId: reviewee.id,
      releasedAt: null,
    });
    const hidden = await createBlindReview({
      reviewerId: reviewer.id,
      revieweeId: reviewee.id,
      hiddenAt: new Date(),
    });

    expect(
      await contentReportDAL.getTargetState("review", released.id),
    ).toEqual({
      exists: true,
      moderationState: "released",
      ownerId: reviewer.id,
      title: null,
      text: "Late and rude",
      rating: 2,
      photoUrl: null,
    });
    const stateOf = async (id: string) =>
      (await contentReportDAL.getTargetState("review", id)).moderationState;
    expect(await stateOf(unreleased.id)).toBe("unreleased");
    expect(await stateOf(hidden.id)).toBe("hidden");
  });

  it("reads a profile, a suspended one included, preferring the uploaded photo", async () => {
    const person = await createUser({
      name: "Pat Doe",
      bio: "Handy with tools",
      profileImageUrl: "https://x.public.blob.vercel-storage.com/p.jpg",
      image: "https://lh3.googleusercontent.com/a/photo",
    });
    await suspend(person.id);

    expect(await contentReportDAL.getTargetState("profile", person.id)).toEqual(
      {
        exists: true,
        moderationState: "suspended",
        ownerId: person.id,
        title: "Pat Doe",
        text: "Handy with tools",
        rating: null,
        photoUrl: "https://x.public.blob.vercel-storage.com/p.jpg",
      },
    );

    const googleOnly = await createUser({
      image: "https://lh3.googleusercontent.com/a/photo",
    });
    expect(
      await contentReportDAL.getTargetState("profile", googleOnly.id),
    ).toMatchObject({ photoUrl: "https://lh3.googleusercontent.com/a/photo" });
  });

  it("reads whether a conversation still exists, and nothing of its text", async () => {
    const a = await createUser();
    const b = await createUser();
    const [conversation] = await db
      .insert(schema.conversations)
      .values({ user1Id: a.id, user2Id: b.id })
      .returning();

    expect(
      await contentReportDAL.getTargetState("conversation", conversation.id),
    ).toEqual({ ...GONE, exists: true });
  });

  it.each([
    ["listing", MISSING_UUID],
    ["service_listing", MISSING_UUID],
    ["need", MISSING_UUID],
    ["review", MISSING_UUID],
    ["conversation", MISSING_UUID],
    ["profile", `user-${randomUUID()}`],
  ] as const)("reports a %s that is gone", async (targetType, targetId) => {
    expect(await contentReportDAL.getTargetState(targetType, targetId)).toEqual(
      GONE,
    );
  });

  it("treats a target id that is not a uuid as gone, instead of failing", async () => {
    expect(
      await contentReportDAL.getTargetState("listing", "not-a-uuid"),
    ).toEqual(GONE);
  });
});
