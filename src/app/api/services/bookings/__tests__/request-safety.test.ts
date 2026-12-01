import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * Content safety (HOA-127 task 3.6): a requester can't book or price a service
 * from someone they have a block with, in either direction, or from a
 * suspended provider. Both routes answer exactly as for a missing service
 * listing, so the block is not disclosed (Req 7.2, 7.5, 5.2).
 *
 * The check lives in `quoteServiceBooking`, which the preview and the create
 * path both call. Accept is not touched (D-CS-1); the real-Postgres guard in
 * `block-lifecycle-guard.integration.test.ts` covers that side.
 */

const REQUESTER = "requester-1";
const PROVIDER = "provider-1";
const LISTING_ID = "11111111-1111-4111-8111-111111111111";

// Per CLAUDE.md: mock the session module so the routes' real auth path runs.
const mockGetAuthenticatedUser = vi.fn();
vi.mock("@/features/auth/utils/session", () => ({
  getAuthenticatedUser: (...a: unknown[]) => mockGetAuthenticatedUser(...a),
  getCurrentUserId: vi.fn().mockResolvedValue("requester-1"),
  getCurrentUser: vi.fn(),
  getSession: vi.fn(),
  requireAuth: vi.fn(),
  requireVerifiedUser: vi.fn(),
  requireAuthenticatedUser: vi.fn(),
}));

const mockListingGetById = vi.fn();
const mockGetPairState = vi.fn();
const mockBookingCreate = vi.fn();
vi.mock("@/dal", () => ({
  communityDAL: {
    isVisibleInCommunity: vi.fn().mockResolvedValue(true),
    areMutuallyVisible: vi.fn().mockResolvedValue(true),
  },
  serviceListingDAL: { getById: (...a: unknown[]) => mockListingGetById(...a) },
  serviceBookingDAL: { create: (...a: unknown[]) => mockBookingCreate(...a) },
  userBlockDAL: { getPairState: (...a: unknown[]) => mockGetPairState(...a) },
}));

const mockGetStripeCustomerContext = vi.fn();
vi.mock("@/services/stripe/payment-method", () => ({
  getStripeCustomerContext: (...a: unknown[]) =>
    mockGetStripeCustomerContext(...a),
}));
vi.mock("@/services/stripe/server", () => ({ PAYMENT_SERVER_INSTANCE: {} }));
vi.mock("@/lib/api/with-request-logging", () => ({
  withRequestLogging: (h: (...a: unknown[]) => unknown) => h,
}));

import { POST as createBooking } from "../route";
import { POST as preview } from "../preview/route";

const LISTING = {
  id: LISTING_ID,
  title: "Lawn mowing",
  providerId: PROVIDER,
  communityId: "community-1",
  status: "active",
  pricingType: "fixed",
  price: "40.00",
};

const futureDay = (daysAhead = 30) =>
  new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

const body = {
  listingId: LISTING_ID,
  proposedDate: futureDay(),
  proposedTime: "10:00",
  serviceAgreementAccepted: true,
};

const post = (path: string) =>
  new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const callers = {
  "POST /api/services/bookings/preview": () =>
    preview(post("/api/services/bookings/preview")),
  "POST /api/services/bookings": () =>
    createBooking(post("/api/services/bookings")),
};

/** `getPairState` rows, as seen from the requester, for each unreachable provider. */
const UNREACHABLE = {
  "the requester blocked the provider": {
    otherStatus: "active",
    blockedByViewer: true,
    blockedByOther: false,
  },
  "the provider blocked the requester": {
    otherStatus: "active",
    blockedByViewer: false,
    blockedByOther: true,
  },
  "they blocked each other": {
    otherStatus: "active",
    blockedByViewer: true,
    blockedByOther: true,
  },
  "the provider is suspended": {
    otherStatus: "suspended",
    blockedByViewer: false,
    blockedByOther: false,
  },
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockGetAuthenticatedUser.mockResolvedValue({
    user: { id: REQUESTER, status: "active", emailVerified: true },
    userId: REQUESTER,
    isAdmin: false,
  });
  mockListingGetById.mockResolvedValue(LISTING);
  mockGetPairState.mockResolvedValue({
    otherStatus: "active",
    blockedByViewer: false,
    blockedByOther: false,
  });
});

/** The 404 a missing service listing produces on the same route. */
async function missingListingResponse(call: () => Promise<Response>) {
  mockListingGetById.mockResolvedValueOnce(null);
  const res = await call();
  return { status: res.status, body: await res.json() };
}

describe.each(Object.entries(callers))("%s", (_name, call) => {
  describe.each(Object.entries(UNREACHABLE))("when %s", (_case, state) => {
    it("answers exactly as for a missing service listing, and books nothing", async () => {
      const missing = await missingListingResponse(call);
      mockGetPairState.mockResolvedValue(state);

      const res = await call();

      expect(missing.status).toBe(404);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(missing.body);
      expect(mockGetPairState).toHaveBeenCalledWith(REQUESTER, PROVIDER);
      expect(mockGetStripeCustomerContext).not.toHaveBeenCalled();
      expect(mockBookingCreate).not.toHaveBeenCalled();
    });
  });
});

describe("POST /api/services/bookings/preview with no block", () => {
  it("prices the booking as usual", async () => {
    const res = await callers["POST /api/services/bookings/preview"]();

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ canBook: true, blockers: [] });
    expect(mockGetPairState).toHaveBeenCalledWith(REQUESTER, PROVIDER);
  });
});
