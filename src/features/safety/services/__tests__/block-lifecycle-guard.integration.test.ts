import { describe, it, expect, vi, beforeEach } from "vitest";
import { eq } from "drizzle-orm";

/**
 * Regression guard for Req 7.6 (HOA-127 task 3.6), against a REAL Postgres.
 *
 * A block never changes a rental or booking the two people already share:
 * every lifecycle step keeps working in each block direction. Approve and
 * accept re-run `canViewOwnerItem` (F2), so a block check folded into it would
 * strand pending requests; this test is what catches that (D-CS-1). The same
 * steps also keep working when the OTHER party is suspended, as long as the
 * step is the active party's own (Req 5.3).
 *
 * Stripe and notifications are mocked; every database statement is real. The
 * calls are the ones each lifecycle route makes.
 *
 * Requirements: 5.3, 7.6; D-CS-1
 */

const mockChargeRentalPayment = vi.fn();
vi.mock("@/services/stripe/rental-payments", () => ({
  chargeRentalPayment: (...a: unknown[]) => mockChargeRentalPayment(...a),
  getPaymentErrorMessage: (e: unknown) => (e as Error)?.message,
  isRetryablePaymentError: () => false,
}));
const mockChargeServicePayment = vi.fn();
vi.mock("@/services/stripe/service-payments", () => ({
  chargeServicePayment: (...a: unknown[]) => mockChargeServicePayment(...a),
  createServiceTransfer: vi.fn(),
}));
vi.mock("@/services/stripe/payment-method", () => ({
  getStripeCustomerContext: vi.fn().mockResolvedValue({
    customerId: "cus_guard",
    paymentMethodId: "pm_guard",
  }),
}));
vi.mock("@/services/stripe/deposit-hold", () => ({
  placeDepositHold: vi.fn(),
  releaseDepositHold: vi.fn(),
}));
vi.mock("@/services/stripe/refund", () => ({ processRefund: vi.fn() }));
vi.mock("@/features/payments/lib/assert-connect-ready", () => ({
  assertConnectReady: vi.fn(),
}));
vi.mock("@/services/stripe/server", () => ({ PAYMENT_SERVER_INSTANCE: {} }));
vi.mock("@/features/activity/lib/track-activity", () => ({
  trackActivity: vi.fn(),
}));
vi.mock("@/features/notifications/utils/send-notification", () => ({
  sendNotification: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/features/services/notifications/service-notifications", () => ({
  sendNewBookingRequestNotification: vi.fn().mockResolvedValue(undefined),
  sendBookingAcceptedNotification: vi.fn().mockResolvedValue(undefined),
  sendBookingDeclinedNotification: vi.fn().mockResolvedValue(undefined),
  sendBookingCancelledNotification: vi.fn().mockResolvedValue(undefined),
  sendJobCompletedNotification: vi.fn().mockResolvedValue(undefined),
  sendServicePayoutNotification: vi.fn().mockResolvedValue(undefined),
}));
// Notifications, Meta CAPI and PDF generation run in `after()`.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn(),
}));

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import { rentalDAL, userDAL } from "@/dal";
import { RentalService } from "@/features/rentals/services/rental-service";
import { cancelRental } from "@/features/rentals/services/cancellation-service";
import { ServiceBookingService } from "@/features/services/services/service-booking-service";
import { BlindReviewService } from "@/features/reviews/services/blind-review-service";
import {
  BLOCKED_DIRECTIONS,
  blockScenario,
  createListing,
  createRentalRequest,
  createServiceBooking,
  createServiceListing,
  daysFromToday,
  suspend,
} from "@/test/integration/factories";

const { rentalRequests, rentals, serviceBookings } = schema;

const context = { ipAddress: null, userAgent: null };

const requestRow = async (id: string) =>
  (await db.select().from(rentalRequests).where(eq(rentalRequests.id, id)))[0];
const rentalRow = async (requestId: string) =>
  (await db.select().from(rentals).where(eq(rentals.requestId, requestId)))[0];
const bookingRow = async (id: string) =>
  (
    await db.select().from(serviceBookings).where(eq(serviceBookings.id, id))
  )[0];

/**
 * V rents from and books O. Everything lives in the shared community, made
 * while the two could still see each other; the block or suspension comes
 * after.
 */
async function scenario() {
  const s = await blockScenario();
  const communityId = s.community.id;
  const listing = await createListing(s.o.id, { communityId });
  const service = await createServiceListing(s.o.id, { communityId });

  /** A pending request starting today, so it can be approved and started. */
  const pendingRequest = () =>
    createRentalRequest(listing.id, s.v.id, s.o.id, {
      startDate: daysFromToday(0),
      endDate: daysFromToday(1),
      totalDays: 2,
      paymentMethodId: "pm_guard",
    });
  const pendingBooking = () => createServiceBooking(service, s.v.id);

  return { ...s, listing, service, pendingRequest, pendingBooking };
}

/** Approve, start (pickup condition), end (return condition), then review. */
async function runRentalLifecycle(
  s: Awaited<ReturnType<typeof scenario>>,
  requestId: string,
) {
  const approved = await RentalService.approveRentalRequest(
    requestId,
    s.o.id,
    {},
    context,
  );
  expect(approved).toMatchObject({ success: true });
  expect((await requestRow(requestId)).status).toBe("approved");

  await rentalDAL.startRental(requestId, s.o.id, {
    conditionAtPickup: "Clean, full tank",
  });
  expect((await requestRow(requestId)).status).toBe("active");

  await rentalDAL.endRental(requestId, s.o.id, {
    conditionAtReturn: "Returned clean",
  });
  expect((await requestRow(requestId)).status).toBe("completed");
  expect(await rentalRow(requestId)).toMatchObject({
    conditionAtPickup: "Clean, full tank",
    conditionAtReturn: "Returned clean",
  });

  const review = await BlindReviewService.submitReview({
    userId: s.v.id,
    rentalId: requestId,
    rating: 5,
    comment: "Smooth rental",
  });
  expect(review.reviewId).toEqual(expect.any(String));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(userDAL, "getOrCreateStripeCustomerId").mockResolvedValue(
    "cus_guard",
  );
  mockChargeRentalPayment.mockImplementation(async () => ({
    id: `pi_${Math.random().toString(36).slice(2)}`,
    status: "succeeded",
    latest_charge: "ch_guard",
  }));
  mockChargeServicePayment.mockImplementation(async () => ({
    paymentIntent: {
      id: `pi_${Math.random().toString(36).slice(2)}`,
      status: "succeeded",
    },
    chargeId: "ch_guard",
  }));
});

describe.each(BLOCKED_DIRECTIONS)(
  "existing transactions after a block (%s, real DB)",
  (direction) => {
    it("a pending rental request can still be approved, started and ended with condition reports, and reviewed", async () => {
      const s = await scenario();
      const request = await s.pendingRequest();
      await s.setDirection(direction);

      await runRentalLifecycle(s, request.id);
    });

    it("a pending rental request can still be declined by the owner", async () => {
      const s = await scenario();
      const request = await s.pendingRequest();
      await s.setDirection(direction);

      await rentalDAL.declineRentalRequest(request.id, "Not free", s.o.id);

      expect((await requestRow(request.id)).status).toBe("denied");
    });

    it("a pending rental request can still be cancelled by the renter", async () => {
      const s = await scenario();
      const request = await s.pendingRequest();
      await s.setDirection(direction);

      const result = await cancelRental(request.id, s.v.id, {});

      expect(result).toMatchObject({ success: true });
      expect((await requestRow(request.id)).status).toBe("cancelled");
    });

    it("a pending booking can still be accepted, and a completed one reviewed", async () => {
      const s = await scenario();
      const booking = await s.pendingBooking();
      await s.setDirection(direction);

      await ServiceBookingService.acceptBooking(booking.id, s.o.id, context);
      expect((await bookingRow(booking.id)).status).toBe("accepted");

      // Completion waits for the job's day, so it is set here; the review is
      // the step under test.
      await db
        .update(serviceBookings)
        .set({ status: "completed", completedAt: new Date() })
        .where(eq(serviceBookings.id, booking.id));
      const review = await BlindReviewService.submitReview({
        userId: s.o.id,
        serviceBookingId: booking.id,
        rating: 4,
        comment: "Easy to work with",
      });
      expect(review.reviewId).toEqual(expect.any(String));
    });

    it("a pending booking can still be declined by the provider", async () => {
      const s = await scenario();
      const booking = await s.pendingBooking();
      await s.setDirection(direction);

      await ServiceBookingService.declineBooking(
        booking.id,
        s.o.id,
        "Fully booked",
        context,
      );

      expect((await bookingRow(booking.id)).status).toBe("declined");
    });

    it("a pending booking can still be cancelled by the requester", async () => {
      const s = await scenario();
      const booking = await s.pendingBooking();
      await s.setDirection(direction);

      await ServiceBookingService.cancelBooking(
        booking.id,
        s.v.id,
        "Plans changed",
        context,
      );

      expect((await bookingRow(booking.id)).status).toBe("cancelled");
    });
  },
);

// Req 5.3: the active party's own steps still work while the other is
// suspended. (A suspended account can't sign in, so its own steps don't
// arise. Approving or accepting a suspended renter's request is refused
// before any charge by BIZ-07, which predates this feature.)
describe("existing transactions while the other party is suspended (real DB)", () => {
  it("the renter can still cancel a pending request and review a completed rental with a suspended owner", async () => {
    const s = await scenario();
    const pending = await s.pendingRequest();
    const done = await s.pendingRequest();
    await RentalService.approveRentalRequest(done.id, s.o.id, {}, context);
    await rentalDAL.startRental(done.id, s.o.id);
    await rentalDAL.endRental(done.id, s.o.id);
    await suspend(s.o.id);

    expect(await cancelRental(pending.id, s.v.id, {})).toMatchObject({
      success: true,
    });
    const review = await BlindReviewService.submitReview({
      userId: s.v.id,
      rentalId: done.id,
      rating: 3,
    });
    expect(review.reviewId).toEqual(expect.any(String));
  });

  it("the owner can still decline a request, and start and end a rental, with a suspended renter", async () => {
    const s = await scenario();
    const pending = await s.pendingRequest();
    const approved = await s.pendingRequest();
    await RentalService.approveRentalRequest(approved.id, s.o.id, {}, context);
    await suspend(s.v.id);

    await rentalDAL.declineRentalRequest(pending.id, "Not free", s.o.id);
    await rentalDAL.startRental(approved.id, s.o.id, {
      conditionAtPickup: "Fine",
    });
    await rentalDAL.endRental(approved.id, s.o.id, {
      conditionAtReturn: "Fine",
    });

    expect((await requestRow(pending.id)).status).toBe("denied");
    expect((await requestRow(approved.id)).status).toBe("completed");
  });

  it("the requester can still cancel a pending booking with a suspended provider", async () => {
    const s = await scenario();
    const booking = await s.pendingBooking();
    await suspend(s.o.id);

    await ServiceBookingService.cancelBooking(
      booking.id,
      s.v.id,
      "Plans changed",
      context,
    );

    expect((await bookingRow(booking.id)).status).toBe("cancelled");
  });

  it("the provider can still decline a booking with a suspended requester", async () => {
    const s = await scenario();
    const booking = await s.pendingBooking();
    await suspend(s.v.id);

    await ServiceBookingService.declineBooking(
      booking.id,
      s.o.id,
      "Fully booked",
      context,
    );

    expect((await bookingRow(booking.id)).status).toBe("declined");
  });
});
