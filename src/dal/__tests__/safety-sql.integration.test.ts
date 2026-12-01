import { describe, it, expect } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

/**
 * `notBlockedWith` and `ownerNotSuspended` against a REAL Postgres (HOA-127
 * task 2.2). Each test runs a small fixture query shaped like a feed: the
 * owner column filtered against a fixed viewer. The feed sites in task 3 add
 * these same predicates to their own queries.
 *
 * Every block case runs in both directions (and both ways at once), and the
 * control user X always keeps seeing everything (test plan § 1).
 *
 * Requirements: 5.1, 7.1, 7.10; D-CS-1, D-CS-2
 */

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import { notBlockedWith, ownerNotSuspended } from "../safety-sql";
import {
  BLOCKED_DIRECTIONS,
  blockScenario,
  createListing,
} from "@/test/integration/factories";

const { user, listings, communityVisibility } = schema;

/** V, O and X each own one listing in the shared community. */
async function scenarioWithListings() {
  const s = await blockScenario();
  const [vItem, oItem, xItem] = await Promise.all(
    [s.v, s.o, s.x].map((u) =>
      createListing(u.id, { communityId: s.community.id }),
    ),
  );
  return { ...s, vItem, oItem, xItem };
}

/** Bound viewer id, Drizzle owner column: the listing-search shape. */
async function feedFor(viewerId: string) {
  const rows = await db
    .select({ id: listings.id })
    .from(listings)
    .innerJoin(user, eq(user.id, listings.ownerId))
    .where(
      and(
        notBlockedWith(listings.ownerId, viewerId),
        ownerNotSuspended(user.status),
      ),
    );
  return rows.map((r) => r.id).sort();
}

/** Raw SQL with aliases: the needs-feed shape. */
async function rawFeedFor(viewerId: string) {
  const result = await db.execute<{ id: string }>(sql`
    SELECT l.id
    FROM listings l
    JOIN "user" u ON u.id = l.owner_id
    WHERE ${notBlockedWith(sql`l.owner_id`, viewerId)}
      AND ${ownerNotSuspended(sql`u.status`)}
  `);
  return result.rows.map((r) => r.id).sort();
}

const sorted = (...ids: string[]) => [...ids].sort();

async function setStatus(userId: string, status: "active" | "suspended") {
  await db.update(user).set({ status }).where(eq(user.id, userId));
}

describe("notBlockedWith (real DB)", () => {
  it("leaves every row alone with no block", async () => {
    const s = await scenarioWithListings();
    await s.setDirection("none");
    const all = sorted(s.vItem.id, s.oItem.id, s.xItem.id);

    expect(await feedFor(s.v.id)).toEqual(all);
    expect(await feedFor(s.o.id)).toEqual(all);
    expect(await feedFor(s.x.id)).toEqual(all);
  });

  describe.each(BLOCKED_DIRECTIONS)("when %s", (direction) => {
    it("hides each person's rows from the other, with a bound id and a column", async () => {
      const s = await scenarioWithListings();
      await s.setDirection(direction);

      expect(await feedFor(s.v.id)).toEqual(sorted(s.vItem.id, s.xItem.id));
      expect(await feedFor(s.o.id)).toEqual(sorted(s.oItem.id, s.xItem.id));
      // The control user sees everyone.
      expect(await feedFor(s.x.id)).toEqual(
        sorted(s.vItem.id, s.oItem.id, s.xItem.id),
      );
    });

    it("filters the same way in hand-written SQL", async () => {
      const s = await scenarioWithListings();
      await s.setDirection(direction);

      expect(await rawFeedFor(s.v.id)).toEqual(sorted(s.vItem.id, s.xItem.id));
      expect(await rawFeedFor(s.o.id)).toEqual(sorted(s.oItem.id, s.xItem.id));
      expect(await rawFeedFor(s.x.id)).toEqual(
        sorted(s.vItem.id, s.oItem.id, s.xItem.id),
      );
    });

    // The need fan-out shape: a set of recipients (a column) filtered
    // against the poster (a bound id).
    it("filters a recipient column against a poster", async () => {
      const s = await scenarioWithListings();
      await s.setDirection(direction);

      const recipientsOf = async (posterId: string) =>
        (
          await db
            .select({ userId: communityVisibility.userId })
            .from(communityVisibility)
            .where(
              and(
                eq(communityVisibility.communityId, s.community.id),
                notBlockedWith(communityVisibility.userId, posterId),
              ),
            )
        )
          .map((r) => r.userId)
          .sort();

      expect(await recipientsOf(s.o.id)).toEqual(sorted(s.o.id, s.x.id));
      expect(await recipientsOf(s.v.id)).toEqual(sorted(s.v.id, s.x.id));
      expect(await recipientsOf(s.x.id)).toEqual(
        sorted(s.v.id, s.o.id, s.x.id),
      );
    });

    // A column on the fixed side too: every (viewer, listing) pair.
    it("works with a column as the fixed user", async () => {
      const s = await scenarioWithListings();
      await s.setDirection(direction);
      const viewer = alias(user, "viewer");

      const pairs = await db
        .select({ viewerId: viewer.id, listingId: listings.id })
        .from(viewer)
        .innerJoin(listings, sql`true`)
        .where(
          and(
            inArray(viewer.id, [s.v.id, s.x.id]),
            notBlockedWith(listings.ownerId, viewer.id),
          ),
        );
      const seen = (viewerId: string) =>
        pairs
          .filter((p) => p.viewerId === viewerId)
          .map((p) => p.listingId)
          .sort();

      expect(seen(s.v.id)).toEqual(sorted(s.vItem.id, s.xItem.id));
      expect(seen(s.x.id)).toEqual(sorted(s.vItem.id, s.oItem.id, s.xItem.id));
    });
  });

  // Req 8.2: unblocking ends the effect at once, unless the other direction
  // still exists.
  it("restores rows after the block is lifted, but not while the reverse block remains", async () => {
    const s = await scenarioWithListings();
    await s.setDirection("both");
    await s.setDirection("o_blocks_v");

    expect(await feedFor(s.v.id)).toEqual(sorted(s.vItem.id, s.xItem.id));

    await s.setDirection("none");

    expect(await feedFor(s.v.id)).toEqual(
      sorted(s.vItem.id, s.oItem.id, s.xItem.id),
    );
  });

  // D-CS-2 / Req 7.10: Postgres evaluates the blocked set once and hashes it,
  // rather than probing per row. A correlated subquery could not be hashed.
  it("plans as a hashed subplan, evaluated once", async () => {
    const s = await scenarioWithListings();
    await s.setDirection("v_blocks_o");

    const plan = await db.execute<{ "QUERY PLAN": string }>(sql`
      EXPLAIN SELECT l.id FROM listings l
      WHERE ${notBlockedWith(sql`l.owner_id`, s.v.id)}
    `);
    const text = plan.rows.map((r) => r["QUERY PLAN"]).join("\n");

    expect(text).toMatch(/hashed SubPlan/i);
  });
});

describe("ownerNotSuspended (real DB)", () => {
  it("hides a suspended owner's rows from everyone, and lifting it restores them", async () => {
    const s = await scenarioWithListings();
    await setStatus(s.o.id, "suspended");

    expect(await feedFor(s.v.id)).toEqual(sorted(s.vItem.id, s.xItem.id));
    expect(await feedFor(s.x.id)).toEqual(sorted(s.vItem.id, s.xItem.id));
    expect(await rawFeedFor(s.x.id)).toEqual(sorted(s.vItem.id, s.xItem.id));

    // Req 5.5: no bookkeeping, the rows come straight back.
    await setStatus(s.o.id, "active");

    expect(await feedFor(s.x.id)).toEqual(
      sorted(s.vItem.id, s.oItem.id, s.xItem.id),
    );
  });

  it.each(["pending_verification", "incomplete_profile", "inactive"] as const)(
    "leaves a %s owner alone (only suspension hides content)",
    async (status) => {
      const s = await scenarioWithListings();
      await db.update(user).set({ status }).where(eq(user.id, s.o.id));

      expect(await feedFor(s.x.id)).toContain(s.oItem.id);
    },
  );

  // Test plan § 7: blocked and suspended at once; lifting either alone
  // doesn't reveal the rows to the blocked viewer.
  it("keeps rows hidden while either the block or the suspension remains", async () => {
    const s = await scenarioWithListings();
    await s.setDirection("v_blocks_o");
    await setStatus(s.o.id, "suspended");

    expect(await feedFor(s.v.id)).not.toContain(s.oItem.id);

    await setStatus(s.o.id, "active");
    expect(await feedFor(s.v.id)).not.toContain(s.oItem.id);
    expect(await feedFor(s.x.id)).toContain(s.oItem.id);

    await setStatus(s.o.id, "suspended");
    await s.setDirection("none");
    expect(await feedFor(s.v.id)).not.toContain(s.oItem.id);
  });
});
