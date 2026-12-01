import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Report target resolution (HOA-127 task 4.2). A report may only name
 * something the reporter can see (Req 1.7), through the same gates the detail
 * routes use; anything else is the same 404 as a missing target, so a report
 * can't be used to probe for content. Each resolver returns the owner and the
 * snapshot stored with the report (Req 1.5, 1.6).
 *
 * DALs are mocked; the gates (`canViewOwnerItem`, `SafetyService`) run for
 * real on top of them.
 */

const mockGetListingById = vi.fn();
const mockGetServiceListing = vi.fn();
const mockGetNeedById = vi.fn();
const mockFindReview = vi.fn();
const mockGetUserById = vi.fn();
const mockGetConversationDetails = vi.fn();
const mockIsVisibleInCommunity = vi.fn();
const mockAreMutuallyVisible = vi.fn();
const mockGetVisibleCommunityIds = vi.fn();
const mockGetPairState = vi.fn();
vi.mock("@/dal", () => ({
  listingDAL: { getListingById: (...a: unknown[]) => mockGetListingById(...a) },
  serviceListingDAL: {
    getById: (...a: unknown[]) => mockGetServiceListing(...a),
  },
  neighborhoodNeedsDAL: {
    getNeedById: (...a: unknown[]) => mockGetNeedById(...a),
  },
  blindReviewDAL: { findById: (...a: unknown[]) => mockFindReview(...a) },
  userDAL: { getUserById: (...a: unknown[]) => mockGetUserById(...a) },
  messagesDAL: {
    getConversationDetails: (...a: unknown[]) =>
      mockGetConversationDetails(...a),
  },
  communityDAL: {
    isVisibleInCommunity: (...a: unknown[]) => mockIsVisibleInCommunity(...a),
    areMutuallyVisible: (...a: unknown[]) => mockAreMutuallyVisible(...a),
    getVisibleCommunityIds: (...a: unknown[]) =>
      mockGetVisibleCommunityIds(...a),
  },
  userBlockDAL: { getPairState: (...a: unknown[]) => mockGetPairState(...a) },
}));

import { ForbiddenError, NotFoundError } from "@/dal/errors";
import type { ContentReportTargetType } from "@/dal/content-report.dal";
import { resolveReportTarget } from "../report-targets";

const REPORTER = "user-reporter";
const OWNER = "user-owner";
const ID = "11111111-1111-4111-8111-111111111111";

const REACHABLE = {
  otherStatus: "active",
  blockedByViewer: false,
  blockedByOther: false,
};
/** Each way the owner is unreachable for the reporter (Req 5.1, 7.2). */
const UNREACHABLE = [
  ["the reporter blocked the owner", { ...REACHABLE, blockedByViewer: true }],
  ["the owner blocked the reporter", { ...REACHABLE, blockedByOther: true }],
  ["the owner is suspended", { ...REACHABLE, otherStatus: "suspended" }],
] as const;

const ownerUser = {
  id: OWNER,
  name: "Olive Owner",
  firstName: "Olive",
  lastName: "Owner",
  bio: "I fix bikes.",
  profileImageUrl: "https://blob.example/olive.jpg",
  image: "https://lh3.googleusercontent.com/olive",
};

const listing = {
  id: ID,
  name: "Pressure Washer",
  description: "2000 PSI",
  status: "available",
  approvalStatus: "approved",
  communityId: "community-1",
  owner: { id: OWNER, firstName: "Olive", lastName: "Owner" },
  images: [
    { id: "img-1", imageUrl: "https://blob.example/1.jpg", orderIndex: 0 },
    { id: "img-2", imageUrl: "https://blob.example/2.jpg", orderIndex: 1 },
  ],
};

const serviceListing = {
  id: ID,
  title: "Lawn mowing",
  description: "Weekly mowing",
  status: "active",
  providerId: OWNER,
  communityId: "community-1",
  photos: ["https://blob.example/lawn.jpg"],
  provider: { id: OWNER, firstName: "Olive", lastName: "Owner" },
};

const need = {
  id: ID,
  title: "Need a ladder",
  description: "For gutters",
  createdByUserId: OWNER,
  communityId: "community-1",
};

const review = {
  id: ID,
  reviewerId: OWNER,
  revieweeId: "user-someone",
  rating: 2,
  comment: "Late and rude",
  releasedAt: new Date("2026-11-01T00:00:00Z"),
  hiddenAt: null,
};

const resolve = (type: ContentReportTargetType, id = ID, reporter = REPORTER) =>
  resolveReportTarget(reporter, type, id);

/** The error a missing target of `type` produces, to compare others against. */
async function missingError(type: ContentReportTargetType) {
  return resolve(type).catch((e: unknown) => e as Error);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetListingById.mockResolvedValue(listing);
  mockGetServiceListing.mockResolvedValue(serviceListing);
  mockGetNeedById.mockResolvedValue(need);
  mockFindReview.mockResolvedValue(review);
  mockGetUserById.mockResolvedValue(ownerUser);
  mockIsVisibleInCommunity.mockResolvedValue(true);
  mockAreMutuallyVisible.mockResolvedValue(true);
  mockGetVisibleCommunityIds.mockResolvedValue(["community-1"]);
  mockGetPairState.mockResolvedValue(REACHABLE);
});

describe("resolveReportTarget: listing", () => {
  it("returns the owner and a snapshot of title, description and image URLs", async () => {
    expect(await resolve("listing")).toEqual({
      ownerId: OWNER,
      ownerName: "Olive Owner",
      snapshot: {
        targetType: "listing",
        title: "Pressure Washer",
        description: "2000 PSI",
        imageUrls: ["https://blob.example/1.jpg", "https://blob.example/2.jpg"],
      },
    });
    // No viewer id: a report is not a view (`viewCount`).
    expect(mockGetListingById).toHaveBeenCalledWith(ID);
  });

  it("is not found when the listing is missing", async () => {
    mockGetListingById.mockRejectedValue(new NotFoundError("listing", ID));

    await expect(resolve("listing")).rejects.toThrow(NotFoundError);
  });

  it.each([
    ["not approved", { approvalStatus: "pending_review" }],
    ["rejected", { approvalStatus: "rejected" }],
    ["in maintenance", { status: "maintenance" }],
  ])(
    "is not found, exactly like a missing one, when %s",
    async (_case, over) => {
      mockGetListingById.mockRejectedValueOnce(
        new NotFoundError("listing", ID),
      );
      const missing = await missingError("listing");
      mockGetListingById.mockResolvedValue({ ...listing, ...over });

      await expect(resolve("listing")).rejects.toEqual(missing);
    },
  );

  it("is not found when the reporter can't see the listing's community", async () => {
    mockGetListingById.mockRejectedValueOnce(new NotFoundError("listing", ID));
    const missing = await missingError("listing");
    mockIsVisibleInCommunity.mockResolvedValue(false);

    await expect(resolve("listing")).rejects.toEqual(missing);
  });

  it.each(UNREACHABLE)("is not found when %s", async (_case, state) => {
    mockGetListingById.mockRejectedValueOnce(new NotFoundError("listing", ID));
    const missing = await missingError("listing");
    mockGetPairState.mockResolvedValue(state);

    await expect(resolve("listing")).rejects.toEqual(missing);
  });

  it("resolves the reporter's own listing in any state, so the caller can refuse it as their own", async () => {
    mockGetListingById.mockResolvedValue({
      ...listing,
      approvalStatus: "pending_review",
    });

    const target = await resolve("listing", ID, OWNER);

    expect(target.ownerId).toBe(OWNER);
    expect(mockGetPairState).not.toHaveBeenCalled();
  });
});

describe("resolveReportTarget: service listing", () => {
  it("returns the provider and a snapshot of title, description and photos", async () => {
    expect(await resolve("service_listing")).toEqual({
      ownerId: OWNER,
      ownerName: "Olive Owner",
      snapshot: {
        targetType: "service_listing",
        title: "Lawn mowing",
        description: "Weekly mowing",
        imageUrls: ["https://blob.example/lawn.jpg"],
      },
    });
  });

  it("is not found when the service listing is missing", async () => {
    mockGetServiceListing.mockResolvedValue(null);

    await expect(resolve("service_listing")).rejects.toThrow(NotFoundError);
  });

  it.each(["pending_approval", "inactive", "denied"])(
    "is not found, exactly like a missing one, when %s",
    async (status) => {
      mockGetServiceListing.mockResolvedValueOnce(null);
      const missing = await missingError("service_listing");
      mockGetServiceListing.mockResolvedValue({ ...serviceListing, status });

      await expect(resolve("service_listing")).rejects.toEqual(missing);
    },
  );

  it("is not found when the reporter and provider have hidden each other", async () => {
    mockGetServiceListing.mockResolvedValueOnce(null);
    const missing = await missingError("service_listing");
    mockAreMutuallyVisible.mockResolvedValue(false);

    await expect(resolve("service_listing")).rejects.toEqual(missing);
  });

  it.each(UNREACHABLE)("is not found when %s", async (_case, state) => {
    mockGetServiceListing.mockResolvedValueOnce(null);
    const missing = await missingError("service_listing");
    mockGetPairState.mockResolvedValue(state);

    await expect(resolve("service_listing")).rejects.toEqual(missing);
  });
});

describe("resolveReportTarget: need", () => {
  it("returns the creator and a snapshot of title and description", async () => {
    expect(await resolve("need")).toEqual({
      ownerId: OWNER,
      ownerName: "Olive Owner",
      snapshot: {
        targetType: "need",
        title: "Need a ladder",
        description: "For gutters",
      },
    });
  });

  it("is not found when the need is missing or deleted", async () => {
    mockGetNeedById.mockResolvedValue(null);

    await expect(resolve("need")).rejects.toThrow(NotFoundError);
  });

  it("is not found when the reporter can't see the need's community", async () => {
    mockGetNeedById.mockResolvedValueOnce(null);
    const missing = await missingError("need");
    mockIsVisibleInCommunity.mockResolvedValue(false);

    await expect(resolve("need")).rejects.toEqual(missing);
  });

  it.each(UNREACHABLE)("is not found when %s", async (_case, state) => {
    mockGetNeedById.mockResolvedValueOnce(null);
    const missing = await missingError("need");
    mockGetPairState.mockResolvedValue(state);

    await expect(resolve("need")).rejects.toEqual(missing);
  });
});

describe("resolveReportTarget: review", () => {
  it("returns the reviewer and a snapshot of rating, comment and reviewee", async () => {
    expect(await resolve("review")).toEqual({
      ownerId: OWNER,
      ownerName: "Olive Owner",
      snapshot: {
        targetType: "review",
        rating: 2,
        comment: "Late and rude",
        revieweeId: "user-someone",
      },
    });
  });

  it("resolves a review written about the reporter (Req 1.13)", async () => {
    mockFindReview.mockResolvedValue({ ...review, revieweeId: REPORTER });

    const target = await resolve("review");

    expect(target.ownerId).toBe(OWNER);
    expect(target.snapshot).toMatchObject({ revieweeId: REPORTER });
  });

  // Reviews stay displayed across a block and a suspension (Req 7.8, 5.4),
  // so they stay reportable.
  it.each(UNREACHABLE)("still resolves when %s", async (_case, state) => {
    mockGetPairState.mockResolvedValue(state);

    expect((await resolve("review")).ownerId).toBe(OWNER);
  });

  it("is not found when the review is missing", async () => {
    mockFindReview.mockResolvedValue(null);

    await expect(resolve("review")).rejects.toThrow(NotFoundError);
  });

  it.each([
    ["not released yet", { releasedAt: null }],
    ["hidden by an admin", { hiddenAt: new Date() }],
  ])(
    "is not found, exactly like a missing one, when %s",
    async (_case, over) => {
      mockFindReview.mockResolvedValueOnce(null);
      const missing = await missingError("review");
      mockFindReview.mockResolvedValue({ ...review, ...over });

      await expect(resolve("review")).rejects.toEqual(missing);
    },
  );
});

describe("resolveReportTarget: profile", () => {
  it("returns the user and a snapshot of name, bio and photo", async () => {
    expect(await resolve("profile", OWNER)).toEqual({
      ownerId: OWNER,
      ownerName: "Olive Owner",
      snapshot: {
        targetType: "profile",
        name: "Olive Owner",
        bio: "I fix bikes.",
        photoUrl: "https://blob.example/olive.jpg",
      },
    });
  });

  it("falls back to the sign-in photo when there is no uploaded one", async () => {
    mockGetUserById.mockResolvedValue({ ...ownerUser, profileImageUrl: null });

    const { snapshot } = await resolve("profile", OWNER);

    expect(snapshot).toMatchObject({
      photoUrl: "https://lh3.googleusercontent.com/olive",
    });
  });

  it("is not found when there is no such user", async () => {
    mockGetUserById.mockRejectedValue(new NotFoundError("User", OWNER));

    await expect(resolve("profile", OWNER)).rejects.toThrow(NotFoundError);
  });

  it.each([
    [
      "they share no visible community",
      () => mockGetVisibleCommunityIds.mockResolvedValueOnce(["community-2"]),
    ],
    [
      "they have hidden each other",
      () => mockAreMutuallyVisible.mockResolvedValue(false),
    ],
  ])("is not found, never forbidden, when %s", async (_case, arrange) => {
    mockGetUserById.mockRejectedValueOnce(new NotFoundError("User", OWNER));
    const missing = await resolve("profile", OWNER).catch((e: unknown) => e);
    arrange();

    await expect(resolve("profile", OWNER)).rejects.toEqual(missing);
  });

  it.each(UNREACHABLE)("is not found when %s", async (_case, state) => {
    mockGetUserById.mockRejectedValueOnce(new NotFoundError("User", OWNER));
    const missing = await resolve("profile", OWNER).catch((e: unknown) => e);
    mockGetPairState.mockResolvedValue(state);

    await expect(resolve("profile", OWNER)).rejects.toEqual(missing);
  });
});

describe("resolveReportTarget: conversation", () => {
  const details = {
    id: ID,
    otherUser: { id: OWNER, name: "Olive Owner" },
    messages: [
      {
        id: "m1",
        content: "Hello",
        time: new Date("2026-11-01T10:00:00Z"),
        sender: "me",
      },
      {
        id: "m2",
        content: "Go away",
        time: new Date("2026-11-01T10:05:00Z"),
        sender: "them",
      },
    ],
  };

  it("returns the other participant and the most recent 50 messages, oldest first", async () => {
    mockGetConversationDetails.mockResolvedValue(details);

    expect(await resolve("conversation")).toEqual({
      ownerId: OWNER,
      ownerName: "Olive Owner",
      snapshot: {
        targetType: "conversation",
        messages: [
          {
            senderId: REPORTER,
            content: "Hello",
            createdAt: "2026-11-01T10:00:00.000Z",
          },
          {
            senderId: OWNER,
            content: "Go away",
            createdAt: "2026-11-01T10:05:00.000Z",
          },
        ],
      },
    });
    expect(mockGetConversationDetails).toHaveBeenCalledWith(ID, REPORTER, {
      limit: 50,
    });
  });

  it("is not found, not forbidden, for someone outside the conversation (Req 1.6)", async () => {
    mockGetConversationDetails.mockRejectedValueOnce(
      new NotFoundError("Conversation", ID),
    );
    const missing = await missingError("conversation");
    mockGetConversationDetails.mockRejectedValue(
      new ForbiddenError("You are not a participant in this conversation"),
    );

    await expect(resolve("conversation")).rejects.toEqual(missing);
  });
});

describe("resolveReportTarget: ids", () => {
  it.each([
    "listing",
    "service_listing",
    "need",
    "review",
    "conversation",
  ] as const)(
    "treats a malformed %s id as not found, without a query",
    async (type) => {
      await expect(resolve(type, "not-a-uuid")).rejects.toThrow(NotFoundError);

      expect(mockGetListingById).not.toHaveBeenCalled();
      expect(mockGetServiceListing).not.toHaveBeenCalled();
      expect(mockGetNeedById).not.toHaveBeenCalled();
      expect(mockFindReview).not.toHaveBeenCalled();
      expect(mockGetConversationDetails).not.toHaveBeenCalled();
    },
  );
});
