import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";

/**
 * `UserBlockDAL` against a REAL Postgres (HOA-127 task 2.1). The block rules
 * are SQL: the composite primary key, the not-self check and the two-way
 * lookups. A mocked `db` would pass whatever the query says.
 *
 * Requirements: 6.4, 6.5, 8.1, 8.2, 8.4, 10.1
 * Spec: specs/content-safety/2-design.md § 1 (`user-block.dal.ts`)
 */

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import { userBlockDAL } from "@/dal";
import {
  BLOCKED_DIRECTIONS,
  blockScenario,
  createListing,
  createRentalRequest,
  createServiceBooking,
  createServiceListing,
  createUser,
} from "@/test/integration/factories";

const { userBlocks } = schema;

async function blockRows() {
  return db
    .select({
      blockerId: userBlocks.blockerId,
      blockedId: userBlocks.blockedId,
    })
    .from(userBlocks);
}

describe("UserBlockDAL (real DB)", () => {
  describe("block", () => {
    it("records the blocker, the blocked person and the time", async () => {
      const { v, o } = await blockScenario();
      const before = Date.now();

      const result = await userBlockDAL.block(v.id, o.id);

      expect(result).toEqual({ created: true });
      const [row] = await db
        .select()
        .from(userBlocks)
        .where(eq(userBlocks.blockerId, v.id));
      expect(row.blockedId).toBe(o.id);
      expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(before - 5_000);
    });

    // Req 6.4: blocking someone already blocked succeeds without a duplicate.
    it("is idempotent: a repeat makes no second row and reports created=false", async () => {
      const { v, o } = await blockScenario();

      await userBlockDAL.block(v.id, o.id);
      const repeat = await userBlockDAL.block(v.id, o.id);

      expect(repeat).toEqual({ created: false });
      expect(await blockRows()).toHaveLength(1);
    });

    it("keeps the two directions as separate rows", async () => {
      const { v, o } = await blockScenario();

      await userBlockDAL.block(v.id, o.id);
      const reverse = await userBlockDAL.block(o.id, v.id);

      expect(reverse).toEqual({ created: true });
      expect(await blockRows()).toEqual(
        expect.arrayContaining([
          { blockerId: v.id, blockedId: o.id },
          { blockerId: o.id, blockedId: v.id },
        ]),
      );
    });

    // Req 6.5: the database itself refuses a self-block, whatever the caller.
    it("is refused by the database for a self-block", async () => {
      const { v } = await blockScenario();

      await expect(
        db.insert(userBlocks).values({ blockerId: v.id, blockedId: v.id }),
      ).rejects.toThrow();
      await expect(userBlockDAL.block(v.id, v.id)).rejects.toThrow();
      expect(await blockRows()).toHaveLength(0);
    });
  });

  describe("unblock", () => {
    it("removes the block", async () => {
      const { v, o, setDirection } = await blockScenario();
      await setDirection("v_blocks_o");

      await userBlockDAL.unblock(v.id, o.id);

      expect(await blockRows()).toHaveLength(0);
    });

    it("is idempotent", async () => {
      const { v, o } = await blockScenario();

      await expect(userBlockDAL.unblock(v.id, o.id)).resolves.toBeUndefined();
      await expect(userBlockDAL.unblock(v.id, o.id)).resolves.toBeUndefined();
    });

    // Req 8.2 edge: with blocks both ways, removing one leaves the other.
    it("removes only the caller's own direction", async () => {
      const { v, o, setDirection } = await blockScenario();
      await setDirection("both");

      await userBlockDAL.unblock(v.id, o.id);

      expect(await blockRows()).toEqual([{ blockerId: o.id, blockedId: v.id }]);
      expect(await userBlockDAL.isBlockedBetween(v.id, o.id)).toBe(true);
    });
  });

  describe("isBlockedBetween", () => {
    it("is false with no block", async () => {
      const { v, o, setDirection } = await blockScenario();
      await setDirection("none");

      expect(await userBlockDAL.isBlockedBetween(v.id, o.id)).toBe(false);
      expect(await userBlockDAL.isBlockedBetween(o.id, v.id)).toBe(false);
    });

    it.each(BLOCKED_DIRECTIONS)(
      "is true in both argument orders when %s",
      async (direction) => {
        const { v, o, x, setDirection } = await blockScenario();
        await setDirection(direction);

        expect(await userBlockDAL.isBlockedBetween(v.id, o.id)).toBe(true);
        expect(await userBlockDAL.isBlockedBetween(o.id, v.id)).toBe(true);
        // The control user is never caught up in someone else's block.
        expect(await userBlockDAL.isBlockedBetween(x.id, o.id)).toBe(false);
        expect(await userBlockDAL.isBlockedBetween(x.id, v.id)).toBe(false);
      },
    );
  });

  describe("hasBlocked", () => {
    it.each([
      ["none", false, false],
      ["v_blocks_o", true, false],
      ["o_blocks_v", false, true],
      ["both", true, true],
    ] as const)(
      "reads one direction only (%s)",
      async (direction, vBlockedO, oBlockedV) => {
        const { v, o, setDirection } = await blockScenario();
        await setDirection(direction);

        expect(await userBlockDAL.hasBlocked(v.id, o.id)).toBe(vBlockedO);
        expect(await userBlockDAL.hasBlocked(o.id, v.id)).toBe(oBlockedV);
      },
    );
  });

  describe("listBlockedBy", () => {
    it("lists the people the user blocked, newest first, with name and photo", async () => {
      const { v } = await blockScenario();
      const older = await createUser({
        name: "Ann Older",
        firstName: "Ann",
        lastName: "Older",
        profileImageUrl: "https://example.test/ann.jpg",
        image: "https://example.test/ann-google.jpg",
      });
      const newer = await createUser({
        name: "Ben Newer",
        firstName: "Ben",
        lastName: "Newer",
        profileImageUrl: null,
        image: "https://example.test/ben-google.jpg",
      });
      const noPhoto = await createUser({ name: "Cal Middle" });
      await db.insert(userBlocks).values([
        {
          blockerId: v.id,
          blockedId: older.id,
          createdAt: new Date("2026-11-01T10:00:00Z"),
        },
        {
          blockerId: v.id,
          blockedId: newer.id,
          createdAt: new Date("2026-11-03T10:00:00Z"),
        },
        {
          blockerId: v.id,
          blockedId: noPhoto.id,
          createdAt: new Date("2026-11-02T10:00:00Z"),
        },
      ]);

      const list = await userBlockDAL.listBlockedBy(v.id);

      expect(list.map((r) => r.user.id)).toEqual([
        newer.id,
        noPhoto.id,
        older.id,
      ]);
      expect(list[0]).toEqual({
        user: {
          id: newer.id,
          name: "Ben Newer",
          firstName: "Ben",
          lastName: "Newer",
          avatar: "https://example.test/ben-google.jpg",
        },
        blockedAt: new Date("2026-11-03T10:00:00Z"),
      });
      // `profile_image_url` wins over the OAuth `image`, as everywhere else.
      expect(list[2].user.avatar).toBe("https://example.test/ann.jpg");
      expect(list[1].user.avatar).toBeNull();
    });

    // Req 8.4: never reveal who has blocked you.
    it("returns only blocks the user created", async () => {
      const { v, o, x, setDirection } = await blockScenario();
      await setDirection("o_blocks_v");
      await db.insert(userBlocks).values({ blockerId: x.id, blockedId: v.id });

      expect(await userBlockDAL.listBlockedBy(v.id)).toEqual([]);
      expect(
        (await userBlockDAL.listBlockedBy(o.id)).map((r) => r.user.id),
      ).toEqual([v.id]);
    });
  });

  describe("getCounterpartyIds", () => {
    it("collects both directions and nobody else", async () => {
      const { v, o, x } = await blockScenario();
      const blockedByV = await createUser();
      const blockedV = await createUser();
      await db.insert(userBlocks).values([
        { blockerId: v.id, blockedId: blockedByV.id },
        { blockerId: blockedV.id, blockedId: v.id },
        // Unrelated to V: must not leak into V's set.
        { blockerId: o.id, blockedId: x.id },
      ]);

      const ids = await userBlockDAL.getCounterpartyIds(v.id);

      expect(ids).toBeInstanceOf(Set);
      expect([...ids].sort()).toEqual([blockedByV.id, blockedV.id].sort());
    });

    it("is empty with no blocks", async () => {
      const { v } = await blockScenario();

      expect((await userBlockDAL.getCounterpartyIds(v.id)).size).toBe(0);
    });
  });

  // Req 10.1: account deletion removes every block the user is part of.
  describe("deleteAllForUser", () => {
    it("deletes the user's blocks on both sides inside the caller's transaction", async () => {
      const { v, o, x, setDirection } = await blockScenario();
      await setDirection("both");
      await db.insert(userBlocks).values([
        { blockerId: x.id, blockedId: v.id },
        // The other person's other blocks stay.
        { blockerId: o.id, blockedId: x.id },
      ]);

      await db.transaction(async (tx) => {
        await userBlockDAL.deleteAllForUser(v.id, tx);
      });

      expect(await blockRows()).toEqual([{ blockerId: o.id, blockedId: x.id }]);
    });

    it("rolls back with the caller's transaction", async () => {
      const { v, o, setDirection } = await blockScenario();
      await setDirection("v_blocks_o");

      await expect(
        db.transaction(async (tx) => {
          await userBlockDAL.deleteAllForUser(v.id, tx);
          throw new Error("abort");
        }),
      ).rejects.toThrow("abort");

      expect(await blockRows()).toEqual([{ blockerId: v.id, blockedId: o.id }]);
    });
  });

  // One round trip for the point checks in SafetyService: the other person's
  // status plus each direction of block.
  describe("getPairState", () => {
    it.each([
      ["none", false, false],
      ["v_blocks_o", true, false],
      ["o_blocks_v", false, true],
      ["both", true, true],
    ] as const)(
      "reports each direction separately (%s)",
      async (direction, blockedByViewer, blockedByOther) => {
        const { v, o, setDirection } = await blockScenario();
        await setDirection(direction);

        expect(await userBlockDAL.getPairState(v.id, o.id)).toEqual({
          otherStatus: "active",
          blockedByViewer,
          blockedByOther,
        });
      },
    );

    it("reports the other person's status", async () => {
      const { v, o } = await blockScenario();
      await db
        .update(schema.user)
        .set({ status: "suspended" })
        .where(eq(schema.user.id, o.id));

      expect(await userBlockDAL.getPairState(v.id, o.id)).toEqual({
        otherStatus: "suspended",
        blockedByViewer: false,
        blockedByOther: false,
      });
    });

    it("is null for an unknown user", async () => {
      const { v } = await blockScenario();

      expect(
        await userBlockDAL.getPairState(v.id, "user-does-not-exist"),
      ).toBeNull();
    });
  });

  // Req 6.3: the block preflight warns about a rental or booking that is
  // pending, approved or active, in either role.
  describe("hasSharedActiveTransaction", () => {
    const sharedRentalStatuses = [
      ["pending", true],
      ["approved", true],
      ["active", true],
      ["overdue", true],
      ["completed", false],
      ["cancelled", false],
      ["denied", false],
    ] as const;

    describe.each([
      ["V renting from O", "v", "o"],
      ["O renting from V", "o", "v"],
    ] as const)("rental, %s", (_label, renterKey, ownerKey) => {
      it.each(sharedRentalStatuses)(
        "status %s → %s",
        async (status, expected) => {
          const s = await blockScenario();
          const renter = s[renterKey];
          const owner = s[ownerKey];
          const listing = await createListing(owner.id, {
            communityId: s.community.id,
          });
          await createRentalRequest(listing.id, renter.id, owner.id, {
            status,
          });

          expect(
            await userBlockDAL.hasSharedActiveTransaction(s.v.id, s.o.id),
          ).toBe(expected);
          expect(
            await userBlockDAL.hasSharedActiveTransaction(s.o.id, s.v.id),
          ).toBe(expected);
        },
      );
    });

    const sharedBookingStatuses = [
      ["pending", true],
      ["accepted", true],
      ["payment_failed", true],
      ["completed", false],
      ["declined", false],
      ["cancelled", false],
    ] as const;

    describe.each([
      ["V booking O", "v", "o"],
      ["O booking V", "o", "v"],
    ] as const)("service booking, %s", (_label, requesterKey, providerKey) => {
      it.each(sharedBookingStatuses)(
        "status %s → %s",
        async (status, expected) => {
          const s = await blockScenario();
          const requester = s[requesterKey];
          const provider = s[providerKey];
          const service = await createServiceListing(provider.id, {
            communityId: s.community.id,
          });
          await createServiceBooking(service, requester.id, { status });

          expect(
            await userBlockDAL.hasSharedActiveTransaction(s.v.id, s.o.id),
          ).toBe(expected);
          expect(
            await userBlockDAL.hasSharedActiveTransaction(s.o.id, s.v.id),
          ).toBe(expected);
        },
      );
    });

    it("ignores transactions with a third person", async () => {
      const { v, o, x, community } = await blockScenario();
      const listing = await createListing(o.id, { communityId: community.id });
      await createRentalRequest(listing.id, x.id, o.id, { status: "active" });
      const service = await createServiceListing(v.id, {
        communityId: community.id,
      });
      await createServiceBooking(service, x.id, { status: "accepted" });

      expect(await userBlockDAL.hasSharedActiveTransaction(v.id, o.id)).toBe(
        false,
      );
      // Sanity: the control rows exist and would count for their own pair.
      expect(await userBlockDAL.hasSharedActiveTransaction(x.id, o.id)).toBe(
        true,
      );
      expect(await userBlockDAL.hasSharedActiveTransaction(x.id, v.id)).toBe(
        true,
      );
    });
  });
});
