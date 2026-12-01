import { listingDAL, rentalDAL } from "@/dal";
import { canViewOwnerItem } from "@/features/community/utils/item-visibility";
import { SafetyService } from "@/features/safety/services/safety-service";
import { NotFoundError } from "@/dal/errors";
import {
  findConflict,
  isPastDay,
  toBookedRanges,
  type BookedRange,
} from "@/features/rentals/lib/availability";
import {
  calculateRentalPricing,
  type RentalPricing,
  type RentalPricingListingInput,
} from "@/features/rentals/lib/pricing";
import { differenceInDays } from "@/lib/utils/date.utils";
import { tryCatch } from "@walkup/walkup-utils";

/**
 * The single pre-flight for a rental request: **price it and say whether it can
 * be booked**, without creating anything.
 *
 * This is not a new calculation. It is the prelude that already lived inside
 * `RentalService.createRentalRequest` — fetch the listing, block own-listings,
 * derive `totalDays`, check the period bounds, call `calculateRentalPricing` —
 * lifted out so a *preview* and the *charge* run the same code rather than two
 * implementations that agree until they don't (mobile D-E8A-1, P-E8A-1).
 *
 * That mattered enough to be worth the extraction: the web checkout currently
 * does this arithmetic a second time in the browser
 * (`rent-listing-page-content.tsx`), and a mobile binary that cannot be
 * hot-fixed would have been a third. A quoted total that differs from the
 * charged total is the most damaging bug available in this flow.
 *
 * **Blockers are returned, not thrown.** A preview needs to render *why* a date
 * range is unbookable — Req 9.1.6 asks for own-listing to be an explanation
 * rather than a disabled button — so the caller decides whether a blocker is
 * fatal. `createRentalRequest` throws on the first one; the preview route ships
 * the list.
 */

export type QuoteBlockerCode =
  | "OWN_LISTING"
  | "END_BEFORE_START"
  | "START_IN_PAST"
  | "BELOW_MINIMUM_PERIOD"
  | "ABOVE_MAXIMUM_PERIOD"
  | "DATES_UNAVAILABLE"
  | "SETUP_NOT_OFFERED"
  | "DELIVERY_NOT_OFFERED"
  | "LISTING_NOT_BOOKABLE"
  | "LISTING_ARCHIVED"
  | "LISTING_NOT_APPROVED"
  | "COMMUNITY_NOT_VISIBLE";

export interface QuoteBlocker {
  /** Stable, for the client to branch on — never the message (mobile rule #8). */
  code: QuoteBlockerCode;
  /** Rendered verbatim. The web's existing copy, preserved to the character. */
  message: string;
  /** Set on DATES_UNAVAILABLE: the window that clashes. */
  conflict?: BookedRange;
}

export interface RentalQuoteInput {
  listingId: string;
  startDate: Date;
  endDate: Date;
  deliveryRequested?: boolean;
  setupRequested?: boolean;
  // No `setupFee`: every fee is priced from the listing, never the client (SEC-03).
}

export interface RentalQuote {
  listingId: string;
  listingName: string;
  ownerId: string;
  totalDays: number;
  pricing: RentalPricing;
  canBook: boolean;
  blockers: QuoteBlocker[];
  bookedRanges: BookedRange[];
  minimumRentalPeriod: number;
  maximumRentalPeriod: number;
  securityDepositIsHold: true;
}

/**
 * Price and validate a prospective rental.
 *
 * @throws NotFoundError when the listing does not exist, or its owner is
 *   blocked with the renter (either way) or suspended. Everything else the
 *   caller can act on comes back as a blocker.
 */
export async function quoteRentalRequest(
  input: RentalQuoteInput,
  userId: string,
  options: { now?: Date } = {},
): Promise<RentalQuote> {
  // No viewer id: `getListingById` increments `viewCount` when given one, and a
  // price check is not a view. `createRentalRequest` reads it the same way.
  const listing = await listingDAL.getListingById(input.listingId);
  if (!listing) throw new NotFoundError("Listing", input.listingId);

  const deliveryRequested = input.deliveryRequested ?? false;
  const setupRequested = input.setupRequested ?? false;
  const totalDays = differenceInDays(input.endDate, input.startDate) + 1;

  // A failed availability read still returns a price, but the dates cannot be
  // booked until availability is known (the blocker below).
  const { data: blocked } = await tryCatch(
    (async () => rentalDAL.getBookedDatesForListing(input.listingId))(),
  );
  const bookedRanges = toBookedRanges(blocked ?? []);

  const blockers: QuoteBlocker[] = [];

  // Req 9.1.6. Message preserved verbatim from `createRentalRequest`.
  if (listing.owner.id === userId) {
    blockers.push({
      code: "OWN_LISTING",
      message: "Cannot rent your own listing",
    });
  }

  // BIZ-08: the listing itself must be bookable, and both parties visible in
  // its community — the same symmetric rule the detail route and search apply.
  // `createRentalRequest` and `approveRentalRequest` enforce these as 409s.
  if (listing.status !== "available" && listing.status !== "rented") {
    blockers.push({
      code: "LISTING_NOT_BOOKABLE",
      message: "This listing isn't available to rent right now.",
    });
  }
  if (!listing.isActive) {
    blockers.push({
      code: "LISTING_ARCHIVED",
      message: "This listing has been removed by its owner.",
    });
  }
  if (listing.approvalStatus !== "approved") {
    blockers.push({
      code: "LISTING_NOT_APPROVED",
      message: "This listing hasn't been approved yet.",
    });
  }
  // ...and neither may have hidden the other's home community (SETTINGS-004).
  const visible = await canViewOwnerItem(
    userId,
    listing.owner.id,
    listing.communityId,
  );
  if (!visible) {
    blockers.push({
      code: "COMMUNITY_NOT_VISIBLE",
      message: "This listing isn't visible to you right now.",
    });
  }
  // Content safety (HOA-127): no new request to someone the renter has a
  // block with, either way, or to a suspended owner. Thrown, not a blocker:
  // the listing must look exactly like a missing one, so the block is not
  // disclosed (Req 5.2, 7.2, 7.5). Here and not in `canViewOwnerItem`, which
  // approve re-runs: a block must not strand a pending request (D-CS-1).
  await SafetyService.assertOwnerReachable(
    userId,
    listing.owner.id,
    "Listing",
    input.listingId,
  );

  if (totalDays < 1) {
    blockers.push({
      code: "END_BEFORE_START",
      message: "End date must be on or after start date",
    });
  }

  if (isPastDay(input.startDate, options.now)) {
    blockers.push({
      code: "START_IN_PAST",
      message: "Start date cannot be in the past",
    });
  }

  if (totalDays >= 1 && totalDays < listing.minimumRentalPeriod) {
    blockers.push({
      code: "BELOW_MINIMUM_PERIOD",
      message: `Minimum rental period is ${listing.minimumRentalPeriod} day(s)`,
    });
  }
  if (totalDays > listing.maximumRentalPeriod) {
    blockers.push({
      code: "ABOVE_MAXIMUM_PERIOD",
      message: `Maximum rental period is ${listing.maximumRentalPeriod} days`,
    });
  }

  // Fail closed: `createRentalRequest` runs this same quote, so an unreadable
  // availability must block rather than read as "no clash" (CONC-01).
  const conflict = blocked
    ? findConflict(blocked, input.startDate, input.endDate)
    : null;
  if (!blocked) {
    blockers.push({
      code: "DATES_UNAVAILABLE",
      message:
        "We couldn't verify availability for these dates — please try again.",
    });
  } else if (conflict) {
    blockers.push({
      code: "DATES_UNAVAILABLE",
      message: conflict.reason
        ? `Those dates are unavailable (${conflict.reason})`
        : "Those dates are no longer available",
      conflict,
    });
  }

  // The listing's fee only applies to a service the listing offers. Without
  // these, a client could request setup or delivery the owner never agreed to
  // provide, at whatever fee happens to sit on the listing row (SEC-03).
  if (setupRequested && !listing.setupAvailable) {
    blockers.push({
      code: "SETUP_NOT_OFFERED",
      message: "This listing does not offer setup service",
    });
  }
  if (deliveryRequested && listing.deliveryMode === "pickup_only") {
    blockers.push({
      code: "DELIVERY_NOT_OFFERED",
      message: "This listing does not offer delivery",
    });
  }

  const pricingListing: RentalPricingListingInput = {
    dailyRate: String(listing.dailyRate),
    weeklyRate: listing.weeklyRate != null ? String(listing.weeklyRate) : null,
    monthlyRate:
      listing.monthlyRate != null ? String(listing.monthlyRate) : null,
    deliveryFee: String(listing.deliveryFee),
    setupFee: String(listing.setupFee),
    securityDeposit: String(listing.securityDeposit),
  };

  const pricing = calculateRentalPricing({
    listing: pricingListing,
    // A nonsensical range still returns a shape rather than throwing, so the
    // client can render blockers beside a zeroed summary instead of an error page.
    totalDays: Math.max(totalDays, 0),
    deliveryRequested,
    setupRequested,
  });

  return {
    listingId: listing.id,
    listingName: listing.name,
    ownerId: listing.owner.id,
    totalDays,
    pricing,
    canBook: blockers.length === 0,
    blockers,
    bookedRanges,
    minimumRentalPeriod: listing.minimumRentalPeriod,
    maximumRentalPeriod: listing.maximumRentalPeriod,
    // The deposit is an authorization that is released, never money taken
    // (mobile rule #4, Req 14.1). Stated in the payload so no client has to
    // remember it.
    securityDepositIsHold: true,
  };
}
