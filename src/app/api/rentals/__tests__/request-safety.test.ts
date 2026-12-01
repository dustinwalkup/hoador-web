import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * Content safety (HOA-127 task 3.6): a renter can't request or price a rental
 * from someone they have a block with, in either direction, or from a
 * suspended owner. Both routes answer exactly as for a missing listing, so the
 * block is not disclosed (Req 7.2, 7.5, 5.2).
 *
 * The check lives in `quoteRentalRequest`, which the preview and the create
 * path both call. Approve is not touched (D-CS-1); the real-Postgres guard in
 * `block-lifecycle-guard.integration.test.ts` covers that side.
 */

const RENTER = "renter-1";
const OWNER = "owner-1";
const LISTING_ID = "11111111-1111-4111-8111-111111111111";

// Per CLAUDE.md: mock the session module so the routes' real auth path runs.
const mockGetAuthenticatedUser = vi.fn();
vi.mock("@/features/auth/utils/session", () => ({
  getAuthenticatedUser: (...a: unknown[]) => mockGetAuthenticatedUser(...a),
  getCurrentUserId: vi.fn().mockResolvedValue("renter-1"),
  getCurrentUser: vi.fn(),
  getSession: vi.fn(),
  requireAuth: vi.fn(),
  requireVerifiedUser: vi.fn(),
  requireAuthenticatedUser: vi.fn(),
}));

const mockGetListingById = vi.fn();
const mockGetPairState = vi.fn();
const mockInsertRentalRequest = vi.fn();
vi.mock("@/dal", () => ({
  communityDAL: {
    isVisibleInCommunity: vi.fn().mockResolvedValue(true),
    areMutuallyVisible: vi.fn().mockResolvedValue(true),
  },
  listingDAL: { getListingById: (...a: unknown[]) => mockGetListingById(...a) },
  rentalDAL: {
    getBookedDatesForListing: vi.fn().mockResolvedValue([]),
    insertRentalRequest: (...a: unknown[]) => mockInsertRentalRequest(...a),
  },
  userBlockDAL: { getPairState: (...a: unknown[]) => mockGetPairState(...a) },
}));

vi.mock("@/services/stripe/server", () => ({ PAYMENT_SERVER_INSTANCE: {} }));
vi.mock("@/lib/api/with-request-logging", () => ({
  withRequestLogging: (h: (...a: unknown[]) => unknown) => h,
}));

import { POST as createRequest } from "../route";
import { POST as preview } from "../preview/route";

const daysFromToday = (offset: number) => {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + offset);
  return date.toISOString();
};

const listing = {
  id: LISTING_ID,
  name: "Pressure Washer",
  owner: { id: OWNER },
  dailyRate: 25,
  weeklyRate: null,
  monthlyRate: null,
  deliveryFee: 0,
  setupFee: 0,
  setupAvailable: false,
  deliveryMode: "pickup_only",
  securityDeposit: 0,
  minimumRentalPeriod: 1,
  maximumRentalPeriod: 30,
  status: "available",
  isActive: true,
  approvalStatus: "approved",
  communityId: "community-1",
};

const body = {
  listingId: LISTING_ID,
  startDate: daysFromToday(2),
  endDate: daysFromToday(4),
  deliveryRequested: false,
  setupRequested: false,
  paymentMethodId: "pm_test",
  agreedToTerms: true,
};

const post = (path: string) =>
  new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const callers = {
  "POST /api/rentals/preview": () => preview(post("/api/rentals/preview")),
  "POST /api/rentals": () => createRequest(post("/api/rentals")),
};

/** `getPairState` rows, as seen from the renter, for each unreachable owner. */
const UNREACHABLE = {
  "the renter blocked the owner": {
    otherStatus: "active",
    blockedByViewer: true,
    blockedByOther: false,
  },
  "the owner blocked the renter": {
    otherStatus: "active",
    blockedByViewer: false,
    blockedByOther: true,
  },
  "they blocked each other": {
    otherStatus: "active",
    blockedByViewer: true,
    blockedByOther: true,
  },
  "the owner is suspended": {
    otherStatus: "suspended",
    blockedByViewer: false,
    blockedByOther: false,
  },
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockGetAuthenticatedUser.mockResolvedValue({
    user: { id: RENTER, status: "active", emailVerified: true },
    userId: RENTER,
    isAdmin: false,
  });
  mockGetListingById.mockResolvedValue(listing);
  mockGetPairState.mockResolvedValue({
    otherStatus: "active",
    blockedByViewer: false,
    blockedByOther: false,
  });
});

/** The 404 a missing listing produces on the same route. */
async function missingListingResponse(call: () => Promise<Response>) {
  mockGetListingById.mockResolvedValueOnce(null);
  const res = await call();
  return { status: res.status, body: await res.json() };
}

describe.each(Object.entries(callers))("%s", (_name, call) => {
  describe.each(Object.entries(UNREACHABLE))("when %s", (_case, state) => {
    it("answers exactly as for a missing listing, and creates nothing", async () => {
      const missing = await missingListingResponse(call);
      mockGetPairState.mockResolvedValue(state);

      const res = await call();

      expect(missing.status).toBe(404);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(missing.body);
      expect(mockGetPairState).toHaveBeenCalledWith(RENTER, OWNER);
      expect(mockInsertRentalRequest).not.toHaveBeenCalled();
    });
  });
});

describe("POST /api/rentals/preview with no block", () => {
  it("prices the rental as usual", async () => {
    const res = await callers["POST /api/rentals/preview"]();

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ canBook: true, blockers: [] });
    expect(mockGetPairState).toHaveBeenCalledWith(RENTER, OWNER);
  });
});
