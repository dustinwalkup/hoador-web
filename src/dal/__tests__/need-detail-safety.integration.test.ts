import { describe, it, expect } from "vitest";

/**
 * `neighborhoodNeedsDAL.getNeedDetail` against a REAL Postgres (HOA-127 task
 * 3.5): the listings linked to a need leave out those whose owner is blocked
 * with the viewer, in either direction, or suspended. The others stay.
 *
 * X posts the need; O and X each have a listing linked to it. V is the viewer
 * whose blocks with O vary; X is never blocked, so X always sees O's listings
 * unless O is suspended.
 *
 * Requirements: 5.1, 7.1
 */

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import { neighborhoodNeedsDAL } from "@/dal";
import {
  BLOCKED_DIRECTIONS,
  blockScenario,
  createListing,
  createNeed,
  createServiceListing,
  suspend,
  unsuspend,
} from "@/test/integration/factories";

async function needWithLinks() {
  const s = await blockScenario();
  const need = await createNeed(s.x.id, { communityId: s.community.id });
  const oRental = await createListing(s.o.id, { communityId: s.community.id });
  const oService = await createServiceListing(s.o.id, {
    communityId: s.community.id,
  });
  const xRental = await createListing(s.x.id, { communityId: s.community.id });
  await db.insert(schema.neighborhoodNeedListings).values([
    {
      neighborhoodNeedId: need.id,
      listingType: "rental",
      listingId: oRental.id,
    },
    {
      neighborhoodNeedId: need.id,
      listingType: "service",
      listingId: oService.id,
    },
    {
      neighborhoodNeedId: need.id,
      listingType: "rental",
      listingId: xRental.id,
    },
  ]);
  return {
    ...s,
    need,
    oListingIds: [oRental.id, oService.id].sort(),
    xListingIds: [xRental.id],
  };
}

async function linkedIdsFor(needId: string, viewerId: string) {
  const detail = await neighborhoodNeedsDAL.getNeedDetail(
    needId,
    null,
    viewerId,
  );
  return (detail?.linkedListings ?? []).map((l) => l.listingId).sort();
}

describe("getNeedDetail linked listings (real DB)", () => {
  it("lists every linked listing when nothing hides an owner", async () => {
    const s = await needWithLinks();

    expect(await linkedIdsFor(s.need.id, s.v.id)).toEqual(
      [...s.oListingIds, ...s.xListingIds].sort(),
    );
  });

  // Req 7.1: in both directions, the blocked owner's listings are gone for V
  // and only for V.
  it.each(BLOCKED_DIRECTIONS)(
    "drops O's listings for V when the block is %s",
    async (direction) => {
      const s = await needWithLinks();
      await s.setDirection(direction);

      expect(await linkedIdsFor(s.need.id, s.v.id)).toEqual(s.xListingIds);
      expect(await linkedIdsFor(s.need.id, s.x.id)).toEqual(
        [...s.oListingIds, ...s.xListingIds].sort(),
      );
    },
  );

  // Req 5.1 and 5.5: suspension hides them from everyone; lifting it brings
  // them back.
  it("drops a suspended owner's listings for every viewer until reinstated", async () => {
    const s = await needWithLinks();
    await suspend(s.o.id);

    expect(await linkedIdsFor(s.need.id, s.v.id)).toEqual(s.xListingIds);
    expect(await linkedIdsFor(s.need.id, s.x.id)).toEqual(s.xListingIds);

    await unsuspend(s.o.id);

    expect(await linkedIdsFor(s.need.id, s.v.id)).toEqual(
      [...s.oListingIds, ...s.xListingIds].sort(),
    );
  });

  it("shows O's listings to V again once the block is removed", async () => {
    const s = await needWithLinks();
    await s.setDirection("both");
    await s.setDirection("none");

    expect(await linkedIdsFor(s.need.id, s.v.id)).toEqual(
      [...s.oListingIds, ...s.xListingIds].sort(),
    );
  });
});
