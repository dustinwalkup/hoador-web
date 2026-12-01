import { describe, it, expect, vi } from "vitest";
import { and, eq } from "drizzle-orm";

// The owner-edit path tells admins a listing is back in the queue. That sender
// would reach Resend; the test only needs the edit itself.
vi.mock(
  "@/features/services/notifications/service-notifications",
  async (o) => ({
    ...(await o<
      typeof import("@/features/services/notifications/service-notifications")
    >()),
    sendListingPendingAdminNotification: vi.fn().mockResolvedValue(undefined),
  }),
);

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import { listingDAL, serviceListingDAL } from "@/dal";
import { ServiceListingService } from "@/features/services/services/service-listing-service";
import {
  createListing,
  createServiceListing,
  createUser,
  createVisibility,
} from "@/test/integration/factories";

/**
 * HOA-127 task 5.2 against a REAL Postgres. Today's review-queue reject paths
 * refuse content that is already live (F3), so removal after a report needs
 * its own paths. These pin the status guards (live content moves, removed
 * content is left alone), the reason append, the review history row, and that
 * the change rides the caller's transaction.
 */

const { listings, serviceListings, reviewEvents } = schema;

const REASON = "Listing photos show a weapon for sale.";

async function setup() {
  const admin = await createUser({ userType: "admin" });
  const owner = await createUser();
  const viewer = await createUser();
  return { admin, owner, viewer };
}

async function eventsFor(entityId: string) {
  return db
    .select()
    .from(reviewEvents)
    .where(eq(reviewEvents.entityId, entityId));
}

const listingRow = async (id: string) =>
  (await db.select().from(listings).where(eq(listings.id, id)))[0];
const serviceRow = async (id: string) =>
  (
    await db.select().from(serviceListings).where(eq(serviceListings.id, id))
  )[0];

/** `Rejection reason (<ISO time>): <text>`, the review queue's format. */
const reasonChunk = (text: string) =>
  new RegExp(
    `Rejection reason \\(\\d{4}-\\d{2}-\\d{2}T[\\d:.]+Z\\): ${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
  );

describe("listingDAL.adminRemoveListing (real DB)", () => {
  it.each(["approved", "pending_review"] as const)(
    "rejects a %s listing with the reason and a review event (Req 4.1)",
    async (approvalStatus) => {
      const { admin, owner } = await setup();
      const listing = await createListing(owner.id, { approvalStatus });

      const result = await db.transaction((tx) =>
        listingDAL.adminRemoveListing(listing.id, admin.id, REASON, tx),
      );

      expect(result).toEqual({ removed: true });
      const row = await listingRow(listing.id);
      expect(row.approvalStatus).toBe("rejected");
      expect(row.rejectionReason).toMatch(reasonChunk(REASON));
      expect(row.reviewedBy).toBe(admin.id);
      expect(row.reviewedAt).toBeInstanceOf(Date);
      expect(await eventsFor(listing.id)).toEqual([
        expect.objectContaining({
          entityKind: "tool_listing",
          eventType: "rejected",
          actorUserId: admin.id,
          note: REASON,
        }),
      ]);
    },
  );

  it("appends to an earlier reason instead of replacing it", async () => {
    const { admin, owner } = await setup();
    const listing = await createListing(owner.id, {
      rejectionReason: "Rejection reason (2026-01-01T00:00:00.000Z): blurry",
    });

    await db.transaction((tx) =>
      listingDAL.adminRemoveListing(listing.id, admin.id, REASON, tx),
    );

    const { rejectionReason } = await listingRow(listing.id);
    expect(rejectionReason).toMatch(
      /^Rejection reason \(2026-01-01T00:00:00\.000Z\): blurry\n\n---\n/,
    );
    expect(rejectionReason).toMatch(reasonChunk(REASON));
  });

  it("leaves an already rejected listing alone", async () => {
    const { admin, owner } = await setup();
    const listing = await createListing(owner.id, {
      approvalStatus: "rejected",
      rejectionReason: "Rejection reason (2026-01-01T00:00:00.000Z): old",
    });

    const result = await db.transaction((tx) =>
      listingDAL.adminRemoveListing(listing.id, admin.id, REASON, tx),
    );

    expect(result).toEqual({ removed: false });
    expect(await listingRow(listing.id)).toEqual(listing);
    expect(await eventsFor(listing.id)).toEqual([]);
  });

  it("reports nothing removed for a listing that no longer exists", async () => {
    const { admin } = await setup();

    await expect(
      db.transaction((tx) =>
        listingDAL.adminRemoveListing(
          "00000000-0000-4000-8000-000000000000",
          admin.id,
          REASON,
          tx,
        ),
      ),
    ).resolves.toEqual({ removed: false });
  });

  it("is undone when the caller's transaction rolls back", async () => {
    const { admin, owner } = await setup();
    const listing = await createListing(owner.id);

    await expect(
      db.transaction(async (tx) => {
        await listingDAL.adminRemoveListing(listing.id, admin.id, REASON, tx);
        throw new Error("later step failed");
      }),
    ).rejects.toThrow("later step failed");

    expect((await listingRow(listing.id)).approvalStatus).toBe("approved");
    expect(await eventsFor(listing.id)).toEqual([]);
  });

  it("drops the listing from search on the next read (Req 4.6)", async () => {
    const { admin, owner, viewer } = await setup();
    const listing = await createListing(owner.id);
    await createVisibility(listing.communityId, owner.id, viewer.id);
    const search = () =>
      listingDAL.searchListings(
        {},
        { page: 1, limit: 10 },
        viewer.id,
        [listing.communityId],
        false,
        true,
      );
    expect((await search()).data.map((l) => l.id)).toEqual([listing.id]);

    await db.transaction((tx) =>
      listingDAL.adminRemoveListing(listing.id, admin.id, REASON, tx),
    );

    expect((await search()).data).toEqual([]);
  });

  it("goes back to review when the owner edits it afterwards", async () => {
    const { admin, owner } = await setup();
    const listing = await createListing(owner.id);
    await db.transaction((tx) =>
      listingDAL.adminRemoveListing(listing.id, admin.id, REASON, tx),
    );

    await listingDAL.updateListing(
      listing.id,
      { description: "Now without the weapon" },
      owner.id,
    );

    const row = await listingRow(listing.id);
    expect(row.approvalStatus).toBe("pending_review");
    expect(row.rejectionReason).toBeNull();
    expect((await eventsFor(listing.id)).map((e) => e.eventType)).toEqual([
      "rejected",
      "provider_resubmitted",
    ]);
  });
});

describe("serviceListingDAL.adminRemove (real DB)", () => {
  it.each(["active", "inactive", "pending_approval"] as const)(
    "denies a %s service listing with the reason and a review event (Req 4.2)",
    async (status) => {
      const { admin, owner } = await setup();
      const service = await createServiceListing(owner.id, { status });

      const result = await db.transaction((tx) =>
        serviceListingDAL.adminRemove(service.id, admin.id, REASON, tx),
      );

      expect(result).toEqual({ removed: true });
      const row = await serviceRow(service.id);
      expect(row.status).toBe("denied");
      expect(row.rejectionReason).toMatch(reasonChunk(REASON));
      expect(await eventsFor(service.id)).toEqual([
        expect.objectContaining({
          entityKind: "service_listing",
          eventType: "rejected",
          actorUserId: admin.id,
          note: REASON,
        }),
      ]);
    },
  );

  it("leaves an already denied service listing alone", async () => {
    const { admin, owner } = await setup();
    const service = await createServiceListing(owner.id, {
      status: "denied",
      rejectionReason: "Rejection reason (2026-01-01T00:00:00.000Z): old",
    });

    const result = await db.transaction((tx) =>
      serviceListingDAL.adminRemove(service.id, admin.id, REASON, tx),
    );

    expect(result).toEqual({ removed: false });
    expect(await serviceRow(service.id)).toEqual(service);
    expect(await eventsFor(service.id)).toEqual([]);
  });

  it("reports nothing removed for a service listing that no longer exists", async () => {
    const { admin } = await setup();

    await expect(
      db.transaction((tx) =>
        serviceListingDAL.adminRemove(
          "00000000-0000-4000-8000-000000000000",
          admin.id,
          REASON,
          tx,
        ),
      ),
    ).resolves.toEqual({ removed: false });
  });

  it("is undone when the caller's transaction rolls back", async () => {
    const { admin, owner } = await setup();
    const service = await createServiceListing(owner.id);

    await expect(
      db.transaction(async (tx) => {
        await serviceListingDAL.adminRemove(service.id, admin.id, REASON, tx);
        throw new Error("later step failed");
      }),
    ).rejects.toThrow("later step failed");

    expect((await serviceRow(service.id)).status).toBe("active");
    expect(await eventsFor(service.id)).toEqual([]);
  });

  it("drops the service listing from browse on the next read (Req 4.6)", async () => {
    const { admin, owner, viewer } = await setup();
    const service = await createServiceListing(owner.id);
    await createVisibility(service.communityId, owner.id, viewer.id);
    const browse = () =>
      serviceListingDAL.findByCommunityForBrowse(viewer.id, [
        service.communityId,
      ]);
    expect((await browse()).map((s) => s.id)).toEqual([service.id]);

    await db.transaction((tx) =>
      serviceListingDAL.adminRemove(service.id, admin.id, REASON, tx),
    );

    expect(await browse()).toEqual([]);
  });

  it("goes back to review when the owner edits it afterwards", async () => {
    const { admin, owner } = await setup();
    const service = await createServiceListing(owner.id);
    await db.transaction((tx) =>
      serviceListingDAL.adminRemove(service.id, admin.id, REASON, tx),
    );

    await ServiceListingService.editListing(
      service.id,
      owner.id,
      { description: "Lawn mowing, no extras" },
      { ipAddress: null, userAgent: null },
    );

    const row = await serviceRow(service.id);
    expect(row.status).toBe("pending_approval");
    expect(row.rejectionReason).toBeNull();
    const events = await db
      .select()
      .from(reviewEvents)
      .where(
        and(
          eq(reviewEvents.entityId, service.id),
          eq(reviewEvents.eventType, "provider_resubmitted"),
        ),
      );
    expect(events).toHaveLength(1);
  });
});
