import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockDeleteListing = vi.fn();
const mockGetById = vi.fn();
const mockIsVisibleInCommunity = vi.fn();
const mockAreMutuallyVisible = vi.fn();
const mockGetPairState = vi.fn();

vi.mock("@/dal", () => ({
  userBlockDAL: {
    getPairState: (...args: unknown[]) => mockGetPairState(...args),
  },
  communityDAL: {
    isVisibleInCommunity: (...args: unknown[]) =>
      mockIsVisibleInCommunity(...args),
    areMutuallyVisible: (...args: unknown[]) => mockAreMutuallyVisible(...args),
  },
  serviceListingDAL: {
    getById: (...args: unknown[]) => mockGetById(...args),
  },
}));

vi.mock("@/features/services/services/service-listing-service", () => ({
  ServiceListingService: {
    deleteListing: (...args: unknown[]) => mockDeleteListing(...args),
  },
}));

vi.mock("@/lib/api/with-request-logging", () => ({
  withRequestLogging: (handler: unknown) => handler,
}));

vi.mock("@walkup/walkup-utils", () => ({
  tryCatch: async <T>(promise: Promise<T>) => {
    try {
      const data = await promise;
      return { data, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },
}));

vi.mock("@/lib/api/route-helpers", () => ({
  // Like the real one for a `DALError`: its status, its message.
  handleApiError: (err: unknown) => {
    const msg = err instanceof Error ? err.message : "Internal error";
    const status = (err as { statusCode?: number })?.statusCode ?? 500;
    return new Response(JSON.stringify({ error: msg }), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  },
  requireAuthResponse: vi.fn(),
  getCurrentUserId: vi.fn(),
  getClientIP: vi.fn().mockReturnValue("127.0.0.1"),
  getUserAgent: vi.fn().mockReturnValue("vitest"),
  parseFormData: vi.fn(),
}));

import { DELETE, GET } from "../route";

const reqFor = (id = "list-1") =>
  new NextRequest(`http://localhost:3000/api/services/listings/${id}`);
const paramsFor = (id = "list-1") => ({ params: Promise.resolve({ id }) });

/** `userBlockDAL.getPairState` for the provider: no block, not suspended. */
const REACHABLE = {
  otherStatus: "active",
  blockedByViewer: false,
  blockedByOther: false,
};

beforeEach(() => {
  mockGetPairState.mockResolvedValue(REACHABLE);
});

describe("GET /api/services/listings/[id]", () => {
  // Shaped like the DAL's `getById` row: the listing columns plus the joined
  // category and provider.
  const activeListing = {
    id: "list-1",
    providerId: "provider-1",
    communityId: "comm-1",
    status: "active" as const,
    adminNote: null as string | null,
    rejectionReason: null as string | null,
    category: { id: "cat-1", name: "Lawn care", description: null },
    provider: {
      id: "provider-1",
      firstName: "Pat",
      lastName: "Provider",
      profileImageUrl: null,
    },
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const { requireAuthResponse, getCurrentUserId } =
      await import("@/lib/api/route-helpers");
    vi.mocked(requireAuthResponse).mockResolvedValue(null);
    vi.mocked(getCurrentUserId).mockResolvedValue("viewer-1");
    mockGetById.mockResolvedValue(activeListing);
    mockIsVisibleInCommunity.mockResolvedValue(true);
    mockAreMutuallyVisible.mockResolvedValue(true);
  });

  it("returns 401 when requireAuthResponse blocks", async () => {
    const { requireAuthResponse } = await import("@/lib/api/route-helpers");
    vi.mocked(requireAuthResponse).mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );

    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(401);
    expect(mockGetById).not.toHaveBeenCalled();
  });

  it("returns 404 when the listing does not exist", async () => {
    mockGetById.mockResolvedValue(null);

    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(404);
  });

  it("returns the listing to the provider regardless of community visibility or status", async () => {
    const { getCurrentUserId } = await import("@/lib/api/route-helpers");
    vi.mocked(getCurrentUserId).mockResolvedValue("provider-1");
    mockGetById.mockResolvedValue({ ...activeListing, status: "inactive" });

    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ id: "list-1" });
    expect(mockIsVisibleInCommunity).not.toHaveBeenCalled();
  });

  it("returns the listing to a non-provider when active and both are visible in its community", async () => {
    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ id: "list-1" });
    expect(mockIsVisibleInCommunity).toHaveBeenCalledWith("viewer-1", "comm-1");
    expect(mockIsVisibleInCommunity).toHaveBeenCalledWith(
      "provider-1",
      "comm-1",
    );
  });

  it("tells the provider it is theirs (P-E9-7)", async () => {
    // Computed for the visibility check since this route was written, and
    // simply never returned. The booking CTA can now explain itself before
    // someone walks into a flow the preview will refuse — the `isOwner`
    // precedent from P-E6-1, and the same reasoning as `viewerRole`.
    const { getCurrentUserId } = await import("@/lib/api/route-helpers");
    vi.mocked(getCurrentUserId).mockResolvedValue("provider-1");

    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(200);
    expect((await res.json()).isProvider).toBe(true);
  });

  it("tells a prospective client it is not theirs", async () => {
    const res = await GET(reqFor(), paramsFor());

    expect((await res.json()).isProvider).toBe(false);
  });

  it("returns 403 to a non-provider when the listing is not active", async () => {
    mockGetById.mockResolvedValue({ ...activeListing, status: "paused" });

    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(403);
    expect(mockIsVisibleInCommunity).not.toHaveBeenCalled();
  });

  it("returns 403 to a non-provider when the viewer is not visible in the listing's community", async () => {
    mockIsVisibleInCommunity.mockImplementation(
      async (userId: string) => userId === "provider-1",
    );

    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(403);
  });

  it("returns 403 to a non-provider when the provider is not visible in the listing's community", async () => {
    mockIsVisibleInCommunity.mockImplementation(
      async (userId: string) => userId === "viewer-1",
    );

    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(403);
  });

  // SETTINGS-004: both are visible in the listing's community (the
  // provider's unhideable home), but one has hidden the other's home.
  it("returns 403 to a non-provider when they and the provider have hidden each other's communities", async () => {
    mockAreMutuallyVisible.mockResolvedValue(false);

    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(403);
    expect(mockAreMutuallyVisible).toHaveBeenCalledWith(
      "viewer-1",
      "provider-1",
    );
  });

  // HOA-127 Req 7.2 and 5.1: a block either way, or a suspended provider,
  // gets the body a missing listing gets. Proven against real Postgres in
  // `detail-endpoints.integration.test.ts`.
  it.each([
    ["the viewer blocked the provider", { blockedByViewer: true }],
    ["the provider blocked the viewer", { blockedByOther: true }],
    [
      "both blocked each other",
      { blockedByViewer: true, blockedByOther: true },
    ],
    ["the provider is suspended", { otherStatus: "suspended" }],
  ])("404s like a missing listing when %s", async (_label, state) => {
    mockGetPairState.mockResolvedValue({ ...REACHABLE, ...state });
    const blocked = await GET(reqFor(), paramsFor());

    mockGetById.mockResolvedValue(null);
    const missing = await GET(reqFor(), paramsFor());

    expect(blocked.status).toBe(404);
    expect(await blocked.json()).toEqual(await missing.json());
    expect(mockGetPairState).toHaveBeenCalledWith("viewer-1", "provider-1");
  });

  it("lets the provider see their own listing without a block lookup", async () => {
    const { getCurrentUserId } = await import("@/lib/api/route-helpers");
    vi.mocked(getCurrentUserId).mockResolvedValue("provider-1");
    mockGetPairState.mockResolvedValue({ ...REACHABLE, blockedByOther: true });

    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(200);
    expect(mockGetPairState).not.toHaveBeenCalled();
  });
});

/**
 * PRIV-03: any community member could harvest every provider's email by
 * fetching each listing detail, and read the moderation notes on it.
 */
describe("GET /api/services/listings/[id] — provider email and moderation notes (PRIV-03)", () => {
  // As the DAL row looked before PRIV-03, and as it would look again if a
  // contact field were added back to the join: the route must not pass it on.
  const moderatedListing = {
    id: "list-1",
    providerId: "provider-1",
    communityId: "comm-1",
    status: "active" as const,
    title: "Lawn mowing",
    adminNote: "Flagged: provider asked for off-platform payment",
    rejectionReason: "Photos did not match the service",
    category: { id: "cat-1", name: "Lawn care", description: null },
    provider: {
      id: "provider-1",
      firstName: "Pat",
      lastName: "Provider",
      profileImageUrl: null,
      email: "pat@example.com",
    },
  };

  const asViewer = async (userId: string) => {
    const { getCurrentUserId } = await import("@/lib/api/route-helpers");
    vi.mocked(getCurrentUserId).mockResolvedValue(userId);
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const { requireAuthResponse } = await import("@/lib/api/route-helpers");
    vi.mocked(requireAuthResponse).mockResolvedValue(null);
    mockGetById.mockResolvedValue(moderatedListing);
    mockIsVisibleInCommunity.mockResolvedValue(true);
    mockAreMutuallyVisible.mockResolvedValue(true);
  });

  it("gives a non-provider no email and no moderation notes", async () => {
    await asViewer("viewer-1");

    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("email");
    expect(text).not.toContain("@");
    const body = JSON.parse(text);
    expect(body).not.toHaveProperty("adminNote");
    expect(body).not.toHaveProperty("rejectionReason");
    expect(body.provider).toEqual({
      id: "provider-1",
      firstName: "Pat",
      lastName: "Provider",
      profileImageUrl: null,
    });
    expect(body.title).toBe("Lawn mowing");
  });

  it("keeps rejectionReason for the provider's own denied listing", async () => {
    await asViewer("provider-1");
    mockGetById.mockResolvedValue({ ...moderatedListing, status: "denied" });

    const res = await GET(reqFor(), paramsFor());

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rejectionReason).toBe("Photos did not match the service");
    expect(body.provider).not.toHaveProperty("email");
  });
});

describe("DELETE /api/services/listings/[id]", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { requireAuthResponse, getCurrentUserId } =
      await import("@/lib/api/route-helpers");
    vi.mocked(requireAuthResponse).mockResolvedValue(null);
    vi.mocked(getCurrentUserId).mockResolvedValue("provider-1");
  });

  it("returns 401 when requireAuthResponse blocks", async () => {
    const { requireAuthResponse } = await import("@/lib/api/route-helpers");
    vi.mocked(requireAuthResponse).mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );

    const res = await DELETE(reqFor(), paramsFor());

    expect(res.status).toBe(401);
    expect(mockDeleteListing).not.toHaveBeenCalled();
  });

  it("returns 200 and success true when deletion succeeds", async () => {
    mockDeleteListing.mockResolvedValue(undefined);

    const res = await DELETE(reqFor(), paramsFor());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ success: true });
    expect(mockDeleteListing).toHaveBeenCalledWith(
      "list-1",
      "provider-1",
      expect.objectContaining({
        ipAddress: "127.0.0.1",
        userAgent: "vitest",
      }),
    );
  });

  it("returns error response when service throws", async () => {
    mockDeleteListing.mockRejectedValue(new Error("has bookings"));

    const res = await DELETE(reqFor(), paramsFor());

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toEqual({ error: "has bookings" });
  });
});
