import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";

/**
 * `SafetyService` end to end against a REAL Postgres (HOA-127 task 2.3): the
 * block preflight with a pending, an approved, an active and a completed
 * transaction in each role (Req 6.3), and the point checks in every block
 * direction. The unit file covers the branches with the DAL mocked.
 *
 * Requirements: 6.3, 6.4, 6.5, 7.3
 */

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import {
  CannotBlockSelfError,
  MessagingUnavailableError,
  NotFoundError,
} from "@/dal/errors";
import { SafetyService } from "../safety-service";
import {
  BLOCKED_DIRECTIONS,
  blockScenario,
  createListing,
  createRentalRequest,
  createServiceBooking,
  createServiceListing,
} from "@/test/integration/factories";

const { user, userBlocks } = schema;

const suspend = (userId: string) =>
  db.update(user).set({ status: "suspended" }).where(eq(user.id, userId));

describe("SafetyService.getBlockPreflight (real DB)", () => {
  describe.each([
    ["the viewer rents from the other", "v", "o"],
    ["the other rents from the viewer", "o", "v"],
  ] as const)("rental: %s", (_label, renterKey, ownerKey) => {
    it.each([
      ["pending", true],
      ["approved", true],
      ["active", true],
      ["completed", false],
    ] as const)("%s → sharedActiveTransaction %s", async (status, shared) => {
      const s = await blockScenario();
      const listing = await createListing(s[ownerKey].id, {
        communityId: s.community.id,
      });
      await createRentalRequest(listing.id, s[renterKey].id, s[ownerKey].id, {
        status,
      });

      await expect(
        SafetyService.getBlockPreflight(s.v.id, s.o.id),
      ).resolves.toEqual({ blocked: false, sharedActiveTransaction: shared });
    });
  });

  describe.each([
    ["the viewer booked the other", "v", "o"],
    ["the other booked the viewer", "o", "v"],
  ] as const)("service booking: %s", (_label, requesterKey, providerKey) => {
    it.each([
      ["pending", true],
      ["accepted", true],
      ["completed", false],
    ] as const)("%s → sharedActiveTransaction %s", async (status, shared) => {
      const s = await blockScenario();
      const service = await createServiceListing(s[providerKey].id, {
        communityId: s.community.id,
      });
      await createServiceBooking(service, s[requesterKey].id, { status });

      await expect(
        SafetyService.getBlockPreflight(s.v.id, s.o.id),
      ).resolves.toEqual({ blocked: false, sharedActiveTransaction: shared });
    });
  });

  it.each([
    ["none", false],
    ["v_blocks_o", true],
    ["o_blocks_v", false],
    ["both", true],
  ] as const)(
    "reports only the viewer's own block (%s → blocked %s)",
    async (direction, blocked) => {
      const s = await blockScenario();
      await s.setDirection(direction);

      await expect(
        SafetyService.getBlockPreflight(s.v.id, s.o.id),
      ).resolves.toEqual({ blocked, sharedActiveTransaction: false });
    },
  );

  it("is NotFoundError for an unknown user", async () => {
    const s = await blockScenario();

    await expect(
      SafetyService.getBlockPreflight(s.v.id, "user-missing"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("SafetyService point checks (real DB)", () => {
  it("lets everyone through with no block", async () => {
    const s = await blockScenario();

    await expect(
      SafetyService.assertOwnerReachable(s.v.id, s.o.id, "Listing"),
    ).resolves.toBeUndefined();
    await expect(
      SafetyService.assertCanMessage(s.v.id, s.o.id),
    ).resolves.toBeUndefined();
  });

  describe.each(BLOCKED_DIRECTIONS)("when %s", (direction) => {
    it("hides each person from the other, and not from X", async () => {
      const s = await blockScenario();
      await s.setDirection(direction);

      await expect(
        SafetyService.assertOwnerReachable(s.v.id, s.o.id, "Listing"),
      ).rejects.toBeInstanceOf(NotFoundError);
      await expect(
        SafetyService.assertOwnerReachable(s.o.id, s.v.id, "Listing"),
      ).rejects.toBeInstanceOf(NotFoundError);
      await expect(
        SafetyService.assertOwnerReachable(s.x.id, s.o.id, "Listing"),
      ).resolves.toBeUndefined();
      expect(await SafetyService.isBlockedBetween(s.v.id, s.o.id)).toBe(true);
    });

    it("refuses messages both ways, and not to X", async () => {
      const s = await blockScenario();
      await s.setDirection(direction);

      await expect(
        SafetyService.assertCanMessage(s.v.id, s.o.id),
      ).rejects.toBeInstanceOf(MessagingUnavailableError);
      await expect(
        SafetyService.assertCanMessage(s.o.id, s.v.id),
      ).rejects.toBeInstanceOf(MessagingUnavailableError);
      await expect(
        SafetyService.assertCanMessage(s.x.id, s.o.id),
      ).resolves.toBeUndefined();
    });
  });

  it("hides a suspended owner and refuses messages to them", async () => {
    const s = await blockScenario();
    await suspend(s.o.id);

    await expect(
      SafetyService.assertOwnerReachable(s.x.id, s.o.id, "Listing"),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      SafetyService.assertCanMessage(s.x.id, s.o.id),
    ).rejects.toBeInstanceOf(MessagingUnavailableError);
  });
});

describe("SafetyService.block / unblock (real DB)", () => {
  it("blocks once, then reports the repeat, then unblocks idempotently", async () => {
    const s = await blockScenario();

    await expect(SafetyService.block(s.v.id, s.o.id)).resolves.toEqual({
      created: true,
    });
    await expect(SafetyService.block(s.v.id, s.o.id)).resolves.toEqual({
      created: false,
    });
    expect(await db.select().from(userBlocks)).toHaveLength(1);

    await SafetyService.unblock(s.v.id, s.o.id);
    await SafetyService.unblock(s.v.id, s.o.id);
    expect(await db.select().from(userBlocks)).toHaveLength(0);
  });

  it("refuses a self-block and an unknown user", async () => {
    const s = await blockScenario();

    await expect(SafetyService.block(s.v.id, s.v.id)).rejects.toBeInstanceOf(
      CannotBlockSelfError,
    );
    await expect(
      SafetyService.block(s.v.id, "user-missing"),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await db.select().from(userBlocks)).toHaveLength(0);
  });
});
