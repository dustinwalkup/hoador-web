import { describe, it, expect } from "vitest";

/**
 * Block and suspension filtering in the needs feed and the dashboard pulse's
 * open-needs count, against a REAL Postgres (HOA-127 task 3.2). Both
 * predicates are SQL, so a mocked database would pass whatever they say.
 *
 * Every block case runs in each direction (and both ways at once), and the
 * control user X always keeps seeing O's need (test plan § 1). The feed is
 * checked on the page AND its total, which come from two queries sharing one
 * `WHERE`; the count query has no user join of its own.
 *
 * Requirements: 5.1, 5.5, 5.6, 7.1, 7.10
 */

import { neighborhoodNeedsDAL } from "@/dal";
import { AdminUserService } from "@/features/admin/services/admin-user-service";
import {
  BLOCKED_DIRECTIONS,
  blockScenario,
  createNeed,
  createUser,
  suspend,
  unsuspend,
} from "@/test/integration/factories";

const sorted = (...ids: string[]) => [...ids].sort();

/** V, O and X each have one open need in the shared community. */
async function scenario() {
  const s = await blockScenario();
  const communityId = s.community.id;
  const [vNeed, oNeed, xNeed] = await Promise.all(
    [s.v, s.o, s.x].map((u) => createNeed(u.id, { communityId })),
  );

  /** The needs feed as `viewerId` sees it: ids on the page, and the total. */
  async function feed(viewerId: string) {
    const result = await neighborhoodNeedsDAL.listFeed(
      viewerId,
      [communityId],
      {},
      { page: 1, limit: 20 },
    );
    return {
      ids: result.data.map((n) => n.id).sort(),
      total: result.pagination.total,
    };
  }

  /** The dashboard pulse's open-needs count for `viewerId`. */
  const count = (viewerId: string) =>
    neighborhoodNeedsDAL.countOpenVisibleNeeds(viewerId, [communityId]);

  return { ...s, vNeed, oNeed, xNeed, feed, count };
}

describe("neighborhoodNeedsDAL.listFeed: blocks (real DB)", () => {
  it("shows everyone's needs with no block", async () => {
    const s = await scenario();

    expect(await s.feed(s.v.id)).toEqual({
      ids: sorted(s.vNeed.id, s.oNeed.id, s.xNeed.id),
      total: 3,
    });
  });

  describe.each(BLOCKED_DIRECTIONS)("when %s", (direction) => {
    it("hides each person's needs from the other, on the page and in the total", async () => {
      const s = await scenario();
      await s.setDirection(direction);

      expect(await s.feed(s.v.id)).toEqual({
        ids: sorted(s.vNeed.id, s.xNeed.id),
        total: 2,
      });
      expect(await s.feed(s.o.id)).toEqual({
        ids: sorted(s.oNeed.id, s.xNeed.id),
        total: 2,
      });
      // The control user still sees both of them.
      expect(await s.feed(s.x.id)).toEqual({
        ids: sorted(s.vNeed.id, s.oNeed.id, s.xNeed.id),
        total: 3,
      });
    });
  });

  it("shows the needs again once the block is lifted (Req 8.2)", async () => {
    const s = await scenario();
    await s.setDirection("o_blocks_v");
    expect((await s.feed(s.v.id)).ids).not.toContain(s.oNeed.id);

    await s.setDirection("none");

    expect((await s.feed(s.v.id)).ids).toContain(s.oNeed.id);
  });
});

describe("neighborhoodNeedsDAL.listFeed: suspension (real DB)", () => {
  it("hides a suspended creator's needs from everyone, on the page and in the total (Req 5.1)", async () => {
    const s = await scenario();
    await suspend(s.o.id);

    expect(await s.feed(s.v.id)).toEqual({
      ids: sorted(s.vNeed.id, s.xNeed.id),
      total: 2,
    });
    expect(await s.feed(s.x.id)).toEqual({
      ids: sorted(s.vNeed.id, s.xNeed.id),
      total: 2,
    });
  });

  it("shows them again once the suspension is lifted (Req 5.5)", async () => {
    const s = await scenario();
    await suspend(s.o.id);
    await unsuspend(s.o.id);

    expect(await s.feed(s.v.id)).toEqual({
      ids: sorted(s.vNeed.id, s.oNeed.id, s.xNeed.id),
      total: 3,
    });
  });

  it("hides them when an admin suspends the creator from the user admin page (Req 5.6)", async () => {
    const s = await scenario();
    const admin = await createUser({ userType: "admin" });
    const actor = { id: admin.id, isSuperAdmin: false };

    await AdminUserService.setStatus(actor, s.o.id, "suspended");
    expect((await s.feed(s.v.id)).ids).not.toContain(s.oNeed.id);

    await AdminUserService.setStatus(actor, s.o.id, "active");
    expect((await s.feed(s.v.id)).ids).toContain(s.oNeed.id);
  });
});

describe("neighborhoodNeedsDAL.countOpenVisibleNeeds: blocks (real DB)", () => {
  it("counts everyone's open needs with no block", async () => {
    const s = await scenario();

    expect(await s.count(s.v.id)).toBe(3);
  });

  describe.each(BLOCKED_DIRECTIONS)("when %s", (direction) => {
    it("leaves the other person's needs out of the count, and matches the feed", async () => {
      const s = await scenario();
      await s.setDirection(direction);

      expect(await s.count(s.v.id)).toBe(2);
      expect(await s.count(s.o.id)).toBe(2);
      expect(await s.count(s.x.id)).toBe(3);
      expect(await s.count(s.v.id)).toBe((await s.feed(s.v.id)).total);
    });
  });
});

describe("neighborhoodNeedsDAL.countOpenVisibleNeeds: suspension (real DB)", () => {
  it("leaves a suspended creator's needs out of everyone's count (Req 5.1)", async () => {
    const s = await scenario();
    await suspend(s.o.id);

    expect(await s.count(s.v.id)).toBe(2);
    expect(await s.count(s.x.id)).toBe(2);
  });

  it("counts them again once the suspension is lifted (Req 5.5)", async () => {
    const s = await scenario();
    await suspend(s.o.id);
    await unsuspend(s.o.id);

    expect(await s.count(s.v.id)).toBe(3);
  });

  it("leaves them out when an admin suspends the creator from the user admin page (Req 5.6)", async () => {
    const s = await scenario();
    const admin = await createUser({ userType: "admin" });

    await AdminUserService.setStatus(
      { id: admin.id, isSuperAdmin: false },
      s.o.id,
      "suspended",
    );

    expect(await s.count(s.v.id)).toBe(2);
  });
});
