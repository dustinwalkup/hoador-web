import { describe, it, expect } from "vitest";

/**
 * Block and suspension filtering in listing search and service browse, against
 * a REAL Postgres (HOA-127 task 3.1). The two predicates are SQL, so a mocked
 * database would pass whatever they say.
 *
 * Every block case runs in each direction (and both ways at once), and the
 * control user X always keeps seeing O's items (test plan § 1). Listing search
 * is checked on the page AND the total, which come from two queries sharing
 * one `WHERE`.
 *
 * Requirements: 5.1, 5.5, 5.6, 7.1, 7.9, 7.10
 */

import { listingDAL, serviceListingDAL } from "@/dal";
import { AdminUserService } from "@/features/admin/services/admin-user-service";
import {
  BLOCKED_DIRECTIONS,
  blockScenario,
  createListing,
  createServiceListing,
  createUser,
  suspend,
  unsuspend,
} from "@/test/integration/factories";

const sorted = (...ids: string[]) => [...ids].sort();

/** V, O and X each own one approved listing and one active service. */
async function scenario() {
  const s = await blockScenario();
  const communityId = s.community.id;
  const [vItem, oItem, xItem] = await Promise.all(
    [s.v, s.o, s.x].map((u) => createListing(u.id, { communityId })),
  );
  const [vService, oService, xService] = await Promise.all(
    [s.v, s.o, s.x].map((u) => createServiceListing(u.id, { communityId })),
  );

  /** Listing search as `viewerId` sees it: ids on the page, and the total. */
  async function search(viewerId: string, isAdmin = false) {
    const result = await listingDAL.searchListings(
      {},
      { page: 1, limit: 10 },
      viewerId,
      [communityId],
      isAdmin,
      true,
    );
    return {
      ids: result.data.map((l) => l.id).sort(),
      total: result.pagination.total,
    };
  }

  /** Service browse as `viewerId` sees it, own services excluded (the route's call). */
  async function browse(viewerId: string) {
    const rows = await serviceListingDAL.findByCommunityForBrowse(
      viewerId,
      [communityId],
      { excludeProviderId: viewerId },
    );
    return rows.map((r) => r.id).sort();
  }

  return {
    ...s,
    vItem,
    oItem,
    xItem,
    vService,
    oService,
    xService,
    search,
    browse,
  };
}

describe("listingDAL.searchListings: blocks (real DB)", () => {
  it("shows everyone's listings with no block", async () => {
    const s = await scenario();

    expect(await s.search(s.v.id)).toEqual({
      ids: sorted(s.oItem.id, s.xItem.id),
      total: 2,
    });
    expect(await s.search(s.o.id)).toEqual({
      ids: sorted(s.vItem.id, s.xItem.id),
      total: 2,
    });
  });

  describe.each(BLOCKED_DIRECTIONS)("when %s", (direction) => {
    it("hides each person's listings from the other, on the page and in the total", async () => {
      const s = await scenario();
      await s.setDirection(direction);

      expect(await s.search(s.v.id)).toEqual({ ids: [s.xItem.id], total: 1 });
      expect(await s.search(s.o.id)).toEqual({ ids: [s.xItem.id], total: 1 });
      // The control user still sees both of them.
      expect(await s.search(s.x.id)).toEqual({
        ids: sorted(s.vItem.id, s.oItem.id),
        total: 2,
      });
    });
  });

  it("shows the listings again once the block is lifted, but not while the reverse block remains (Req 8.2)", async () => {
    const s = await scenario();
    await s.setDirection("o_blocks_v");
    expect((await s.search(s.v.id)).ids).toEqual([s.xItem.id]);

    await s.setDirection("none");

    expect((await s.search(s.v.id)).ids).toEqual(
      sorted(s.oItem.id, s.xItem.id),
    );
  });

  it("leaves the admin view alone (it skips both predicates)", async () => {
    const s = await scenario();
    await s.setDirection("both");
    await suspend(s.o.id);

    expect(await s.search(s.v.id, true)).toEqual({
      ids: sorted(s.oItem.id, s.xItem.id),
      total: 2,
    });
  });
});

describe("listingDAL.searchListings: suspension (real DB)", () => {
  it("hides a suspended owner's listings from everyone, on the page and in the total (Req 5.1)", async () => {
    const s = await scenario();
    await suspend(s.o.id);

    expect(await s.search(s.v.id)).toEqual({ ids: [s.xItem.id], total: 1 });
    expect(await s.search(s.x.id)).toEqual({ ids: [s.vItem.id], total: 1 });
  });

  it("shows them again, in their earlier moderation state, once the suspension is lifted (Req 5.5)", async () => {
    const s = await scenario();
    const pending = await createListing(s.o.id, {
      communityId: s.community.id,
      approvalStatus: "pending_review",
    });
    await suspend(s.o.id);
    expect((await s.search(s.v.id)).ids).toEqual([s.xItem.id]);

    await unsuspend(s.o.id);

    // The approved listing is back; the pending one is still not in search.
    const after = await s.search(s.v.id);
    expect(after.ids).toEqual(sorted(s.oItem.id, s.xItem.id));
    expect(after.ids).not.toContain(pending.id);
  });

  it("hides them when an admin suspends the owner from the user admin page (Req 5.6)", async () => {
    const s = await scenario();
    const admin = await createUser({ userType: "admin" });
    const actor = { id: admin.id, isSuperAdmin: false };

    await AdminUserService.setStatus(actor, s.o.id, "suspended");
    expect(await s.search(s.v.id)).toEqual({ ids: [s.xItem.id], total: 1 });

    await AdminUserService.setStatus(actor, s.o.id, "active");
    expect((await s.search(s.v.id)).ids).toEqual(
      sorted(s.oItem.id, s.xItem.id),
    );
  });
});

describe("serviceListingDAL.findByCommunityForBrowse: blocks (real DB)", () => {
  it("shows everyone's services with no block", async () => {
    const s = await scenario();

    expect(await s.browse(s.v.id)).toEqual(
      sorted(s.oService.id, s.xService.id),
    );
    expect(await s.browse(s.o.id)).toEqual(
      sorted(s.vService.id, s.xService.id),
    );
  });

  describe.each(BLOCKED_DIRECTIONS)("when %s", (direction) => {
    it("hides each person's services from the other", async () => {
      const s = await scenario();
      await s.setDirection(direction);

      expect(await s.browse(s.v.id)).toEqual([s.xService.id]);
      expect(await s.browse(s.o.id)).toEqual([s.xService.id]);
      expect(await s.browse(s.x.id)).toEqual(
        sorted(s.vService.id, s.oService.id),
      );
    });
  });

  it("shows the services again once the block is lifted", async () => {
    const s = await scenario();
    await s.setDirection("v_blocks_o");
    expect(await s.browse(s.v.id)).toEqual([s.xService.id]);

    await s.setDirection("none");

    expect(await s.browse(s.v.id)).toEqual(
      sorted(s.oService.id, s.xService.id),
    );
  });
});

describe("serviceListingDAL.findByCommunityForBrowse: suspension (real DB)", () => {
  it("hides a suspended provider's services from everyone (Req 5.1)", async () => {
    const s = await scenario();
    await suspend(s.o.id);

    expect(await s.browse(s.v.id)).toEqual([s.xService.id]);
    expect(await s.browse(s.x.id)).toEqual([s.vService.id]);
  });

  it("shows them again once the suspension is lifted (Req 5.5)", async () => {
    const s = await scenario();
    await suspend(s.o.id);
    await unsuspend(s.o.id);

    expect(await s.browse(s.v.id)).toEqual(
      sorted(s.oService.id, s.xService.id),
    );
  });

  it("hides them when an admin suspends the provider from the user admin page (Req 5.6)", async () => {
    const s = await scenario();
    const admin = await createUser({ userType: "admin" });
    const actor = { id: admin.id, isSuperAdmin: false };

    await AdminUserService.setStatus(actor, s.o.id, "suspended");
    expect(await s.browse(s.v.id)).toEqual([s.xService.id]);

    await AdminUserService.setStatus(actor, s.o.id, "active");
    expect(await s.browse(s.v.id)).toEqual(
      sorted(s.oService.id, s.xService.id),
    );
  });
});
