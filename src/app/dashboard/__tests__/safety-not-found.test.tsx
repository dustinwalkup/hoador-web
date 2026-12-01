import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The website's detail pages hide a blocked or suspended owner's items the way
 * they hide a missing one: `notFound()` (HOA-127 task 3.4, Req 5.1, 7.2, 7.9).
 * The point check itself (`SafetyService.isOwnerReachable`) is tested in
 * `safety-service.test.ts` and against real Postgres through the API routes;
 * this file pins that every page asks it, about the right person, and stops.
 */

const NOT_FOUND = "NEXT_NOT_FOUND";
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error(NOT_FOUND);
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));

const VIEWER = "viewer-1";
const OWNER = "owner-1";
let currentUserId = VIEWER;

vi.mock("@/features/auth/utils/session", () => ({
  getCurrentUser: async () => ({ id: currentUserId }),
  getCurrentUserId: async () => currentUserId,
  getAuthenticatedUser: async () => ({
    user: { id: currentUserId },
    userId: currentUserId,
    isAdmin: false,
  }),
}));

const mockIsOwnerReachable = vi.fn();
vi.mock("@/features/safety/services/safety-service", () => ({
  SafetyService: {
    isOwnerReachable: (...a: unknown[]) => mockIsOwnerReachable(...a),
  },
}));

vi.mock("@/features/community/utils/item-visibility", () => ({
  canViewOwnerItem: async () => true,
}));

const listing = {
  id: "listing-1",
  name: "Pressure washer",
  status: "available",
  approvalStatus: "approved",
  communityId: "comm-1",
  owner: { id: OWNER },
};
const serviceListing = {
  id: "service-1",
  title: "Lawn mowing",
  description: "Weekly",
  status: "active",
  providerId: OWNER,
  communityId: "comm-1",
  price: "50.00",
  pricingType: "fixed",
  photos: [],
  serviceNotes: null,
  category: { name: "Lawn" },
  provider: { firstName: "Pat", lastName: "Owner", profileImageUrl: null },
};
const need = {
  id: "need-1",
  createdByUserId: OWNER,
  communityId: "comm-1",
  deletedAt: null,
  linkedListings: [],
};

const mockGetNeedDetail = vi.fn();
vi.mock("@/dal", () => ({
  listingDAL: { getListingById: async () => listing },
  rentalDAL: { getBookedDatesForListing: async () => [] },
  legalDocumentDAL: {
    getAllCurrentVersions: async () => ({}),
    getCurrentVersion: async () => null,
  },
  serviceListingDAL: {
    getById: async () => serviceListing,
    findByProvider: async () => [],
  },
  blindReviewDAL: {
    getAggregate: async () => ({ averageRating: 0, totalReviews: 0 }),
  },
  neighborhoodNeedsDAL: {
    getUserPrimaryLocation: async () => null,
    getNeedDetail: (...a: unknown[]) => mockGetNeedDetail(...a),
  },
  communityDAL: {
    getVisibleCommunityIds: async () => ["comm-1"],
    areMutuallyVisible: async () => true,
  },
  userDAL: {
    getUserById: async () => ({
      id: OWNER,
      firstName: "Pat",
      lastName: "Owner",
      profileImageUrl: null,
      createdAt: new Date("2024-01-01"),
      bio: null,
    }),
  },
}));

vi.mock("@/services/stripe/payment-method", () => ({
  getStripeCustomerContext: async () => null,
  listStripeCardPaymentMethodsForUser: async () => [{ id: "pm_1" }],
}));

// The pages' client components are irrelevant here.
vi.mock("@/features/listings/components/listing-detail-view", () => ({
  ListingDetailView: () => null,
}));
vi.mock("@/components/analytics/track-view-content", () => ({
  TrackViewContent: () => null,
}));
vi.mock(
  "@/features/rentals/components/rent-flow/rent-listing-page-content",
  () => ({ RentListingPageContent: () => null }),
);
vi.mock("@/features/services/components/service-booking-flow", () => ({
  ServiceBookingFlow: () => null,
}));
vi.mock("@/features/services/components/service-provider-bio-form", () => ({
  ServiceProviderBioForm: () => null,
}));
vi.mock("@/features/neighborhood-needs/components/need-detail", () => ({
  NeedDetail: () => null,
}));

type Page = (props: { params: Promise<never> }) => Promise<unknown>;

const PAGES: [string, () => Promise<{ default: Page }>, object][] = [
  [
    "dashboard/listings/[id]",
    () => import("../listings/[id]/page"),
    { id: listing.id },
  ],
  [
    "dashboard/listings/[id]/rent",
    () => import("../listings/[id]/rent/page"),
    { id: listing.id },
  ],
  [
    "dashboard/services/listings/[id]",
    () => import("../services/listings/[id]/page"),
    { id: serviceListing.id },
  ],
  [
    "dashboard/services/listings/[id]/book",
    () => import("../services/listings/[id]/book/page"),
    { id: serviceListing.id },
  ],
  ["dashboard/needs/[id]", () => import("../needs/[id]/page"), { id: need.id }],
  [
    "dashboard/services/providers/[userId]",
    () => import("../services/providers/[userId]/page"),
    { userId: OWNER },
  ],
];

async function render(load: () => Promise<{ default: Page }>, params: object) {
  const { default: page } = await load();
  return page({ params: Promise.resolve(params) as Promise<never> });
}

beforeEach(() => {
  vi.clearAllMocks();
  currentUserId = VIEWER;
  mockIsOwnerReachable.mockResolvedValue(true);
  mockGetNeedDetail.mockResolvedValue(need);
});

// HOA-127 task 3.5: linked listings are filtered for this viewer's blocks.
it("dashboard/needs/[id] asks for the need's detail as seen by the viewer", async () => {
  await render(() => import("../needs/[id]/page"), { id: need.id });
  expect(mockGetNeedDetail).toHaveBeenCalledWith(need.id, null, VIEWER);
});

describe.each(PAGES)("%s", (_name, load, params) => {
  it("renders for a viewer who can reach the owner", async () => {
    await expect(render(load, params)).resolves.toBeDefined();
    expect(mockIsOwnerReachable).toHaveBeenCalledWith(VIEWER, OWNER);
  });

  it("calls notFound() when the owner is blocked either way or suspended", async () => {
    mockIsOwnerReachable.mockResolvedValue(false);

    await expect(render(load, params)).rejects.toThrow(NOT_FOUND);
    expect(mockIsOwnerReachable).toHaveBeenCalledWith(VIEWER, OWNER);
  });
});

// The rent and book pages already turn the owner away from their own item.
describe.each(PAGES.filter(([name]) => !/\/(rent|book)$/.test(name)))(
  "%s, viewed by its owner",
  (_name, load, params) => {
    it("renders without asking about blocks", async () => {
      currentUserId = OWNER;
      mockIsOwnerReachable.mockResolvedValue(false);

      await expect(render(load, params)).resolves.toBeDefined();
      expect(mockIsOwnerReachable).not.toHaveBeenCalled();
    });
  },
);
