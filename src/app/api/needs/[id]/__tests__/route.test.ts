import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { ForbiddenError, ValidationError } from "@/dal/errors";

// ── route-helpers mock ────────────────────────────────────────────────────────

const mockGetAuthenticatedUserResponse = vi.fn();
const mockRequireAdminResponse = vi.fn();
const mockHandleApiError = vi.fn((err: unknown) => {
  const e = err as { statusCode?: number; message?: string };
  return NextResponse.json(
    { error: e.message ?? "Internal error" },
    { status: e.statusCode ?? 500 },
  );
});

vi.mock("@/lib/api/route-helpers", () => ({
  getAuthenticatedUserResponse: (...a: unknown[]) =>
    mockGetAuthenticatedUserResponse(...a),
  requireAdminResponse: (...a: unknown[]) => mockRequireAdminResponse(...a),
  handleApiError: (err: unknown) => mockHandleApiError(err),
}));

vi.mock("@/lib/api/with-request-logging", () => ({
  withRequestLogging: (h: (...a: unknown[]) => unknown) => h,
}));

vi.mock("@/features/auth/utils/session", () => ({
  getCurrentUserId: vi.fn().mockResolvedValue("user-1"),
}));

// ── DAL mock ──────────────────────────────────────────────────────────────────

const mockGetNeedDetail = vi.fn();
const mockGetVisibleCommunityIds = vi.fn();
const mockIsVisibleInCommunity = vi.fn();
const mockAreMutuallyVisible = vi.fn();
const mockGetUserPrimaryLocation = vi.fn();
const mockGetPairState = vi.fn();

vi.mock("@/dal", () => ({
  userBlockDAL: {
    getPairState: (...a: unknown[]) => mockGetPairState(...a),
  },
  neighborhoodNeedsDAL: {
    getNeedDetail: (...a: unknown[]) => mockGetNeedDetail(...a),
    getUserPrimaryLocation: (...a: unknown[]) =>
      mockGetUserPrimaryLocation(...a),
  },
  communityDAL: {
    getVisibleCommunityIds: (...a: unknown[]) =>
      mockGetVisibleCommunityIds(...a),
    isVisibleInCommunity: (...a: unknown[]) => mockIsVisibleInCommunity(...a),
    areMutuallyVisible: (...a: unknown[]) => mockAreMutuallyVisible(...a),
  },
}));

// ── service mock ──────────────────────────────────────────────────────────────

const mockUpdateNeed = vi.fn();
const mockDeleteNeed = vi.fn();

vi.mock(
  "@/features/neighborhood-needs/services/neighborhood-needs-service",
  () => ({
    updateNeed: (...a: unknown[]) => mockUpdateNeed(...a),
    deleteNeed: (...a: unknown[]) => mockDeleteNeed(...a),
  }),
);

// ── fixtures ──────────────────────────────────────────────────────────────────

const AUTH_OWNER = { userId: "user-1", isAdmin: false, user: {} };
const AUTH_OTHER = { userId: "user-2", isAdmin: false, user: {} };
const AUTH_ADMIN = { userId: "admin-1", isAdmin: true, user: {} };

const OPEN_NEED_DETAIL = {
  id: "need-1",
  createdByUserId: "user-1",
  communityId: "comm-1",
  type: "rental",
  categoryId: "cat-1",
  title: "Need a drill",
  description: "Something powerful",
  status: "open",
  linkedListings: [],
};

const params = (id: string) => ({ params: Promise.resolve({ id }) });

/** `userBlockDAL.getPairState` for the creator: no block, not suspended. */
const REACHABLE = {
  otherStatus: "active",
  blockedByViewer: false,
  blockedByOther: false,
};

function getReq(id: string) {
  return new NextRequest(`http://localhost/api/needs/${id}`);
}
function patchReq(id: string, body: unknown) {
  return new NextRequest(`http://localhost/api/needs/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
function deleteReq(id: string) {
  return new NextRequest(`http://localhost/api/needs/${id}`, {
    method: "DELETE",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetAuthenticatedUserResponse.mockResolvedValue(AUTH_OWNER);
  mockRequireAdminResponse.mockResolvedValue(null);
  mockGetNeedDetail.mockResolvedValue(OPEN_NEED_DETAIL);
  mockGetVisibleCommunityIds.mockResolvedValue(["comm-1"]);
  mockIsVisibleInCommunity.mockResolvedValue(true);
  mockAreMutuallyVisible.mockResolvedValue(true);
  mockGetUserPrimaryLocation.mockResolvedValue(null);
  mockGetPairState.mockResolvedValue(REACHABLE);
  mockUpdateNeed.mockResolvedValue({ ...OPEN_NEED_DETAIL, title: "Updated" });
  mockDeleteNeed.mockResolvedValue(undefined);
});

// =============================================================================
// GET /api/needs/[id]
// =============================================================================

describe("GET /api/needs/[id]", () => {
  it("returns 401 when unauthenticated", async () => {
    mockGetAuthenticatedUserResponse.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );
    const { GET } = await import("../route");
    const res = await GET(getReq("need-1"), params("need-1"));
    expect(res.status).toBe(401);
  });

  it("returns 404 when need does not exist", async () => {
    mockGetNeedDetail.mockResolvedValue(null);
    const { GET } = await import("../route");
    const res = await GET(getReq("need-1"), params("need-1"));
    expect(res.status).toBe(404);
  });

  it("returns the need detail to the owner without visibility check", async () => {
    const { GET } = await import("../route");
    const res = await GET(getReq("need-1"), params("need-1"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.id).toBe("need-1");
    expect(mockIsVisibleInCommunity).not.toHaveBeenCalled();
  });

  it("returns 404 for a viewer outside the need's network", async () => {
    mockGetAuthenticatedUserResponse.mockResolvedValue(AUTH_OTHER);
    // viewer (user-2) is not visible in the need's community
    mockIsVisibleInCommunity.mockImplementation((uid: string) =>
      Promise.resolve(uid !== "user-2"),
    );
    const { GET } = await import("../route");
    const res = await GET(getReq("need-1"), params("need-1"));
    expect(res.status).toBe(404);
  });

  it("returns the need to a viewer inside the network (viewer + creator both visible)", async () => {
    mockGetAuthenticatedUserResponse.mockResolvedValue(AUTH_OTHER);
    mockIsVisibleInCommunity.mockResolvedValue(true);
    const { GET } = await import("../route");
    const res = await GET(getReq("need-1"), params("need-1"));
    expect(res.status).toBe(200);
  });

  // HOA-127 task 3.5: linked listings are filtered for this viewer's blocks.
  it("asks for the need's detail as seen by the viewer", async () => {
    mockGetAuthenticatedUserResponse.mockResolvedValue(AUTH_OTHER);
    const location = { latitude: 39.1, longitude: -94.6 };
    mockGetUserPrimaryLocation.mockResolvedValue(location);
    const { GET } = await import("../route");
    await GET(getReq("need-1"), params("need-1"));
    expect(mockGetNeedDetail).toHaveBeenCalledWith(
      "need-1",
      location,
      "user-2",
    );
  });

  it("returns 404 when the CREATOR is no longer visible even if the viewer is (symmetric leak guard)", async () => {
    mockGetAuthenticatedUserResponse.mockResolvedValue(AUTH_OTHER);
    // viewer (user-2) visible, but creator (user-1) is NOT visible → fail-closed
    mockIsVisibleInCommunity.mockImplementation((uid: string) =>
      Promise.resolve(uid === "user-2"),
    );
    const { GET } = await import("../route");
    const res = await GET(getReq("need-1"), params("need-1"));
    expect(res.status).toBe(404);
  });

  // SETTINGS-004: the creator hid the viewer's home community (or the viewer
  // hid the creator's). Both are visible in the need's own community, which
  // is the creator's unhideable home, so only the member check catches it.
  it("returns 404 when the creator and viewer have hidden each other's communities", async () => {
    mockGetAuthenticatedUserResponse.mockResolvedValue(AUTH_OTHER);
    mockIsVisibleInCommunity.mockResolvedValue(true);
    mockAreMutuallyVisible.mockResolvedValue(false);
    const { GET } = await import("../route");
    const res = await GET(getReq("need-1"), params("need-1"));
    expect(res.status).toBe(404);
    expect(mockAreMutuallyVisible).toHaveBeenCalledWith("user-2", "user-1");
  });

  it("allows admin to view any need without visibility check", async () => {
    mockGetAuthenticatedUserResponse.mockResolvedValue(AUTH_ADMIN);
    const { GET } = await import("../route");
    const res = await GET(getReq("need-1"), params("need-1"));
    expect(res.status).toBe(200);
    expect(mockGetVisibleCommunityIds).not.toHaveBeenCalled();
  });

  // HOA-127 Req 7.2 and 5.1: a block either way, or a suspended creator, gets
  // the body a missing need gets. Proven against real Postgres in
  // `detail-endpoints.integration.test.ts`.
  it.each([
    ["the viewer blocked the creator", { blockedByViewer: true }],
    ["the creator blocked the viewer", { blockedByOther: true }],
    [
      "both blocked each other",
      { blockedByViewer: true, blockedByOther: true },
    ],
    ["the creator is suspended", { otherStatus: "suspended" }],
  ])("returns 404 like a missing need when %s", async (_label, state) => {
    mockGetAuthenticatedUserResponse.mockResolvedValue(AUTH_OTHER);
    mockGetPairState.mockResolvedValue({ ...REACHABLE, ...state });
    const { GET } = await import("../route");
    const blocked = await GET(getReq("need-1"), params("need-1"));

    mockGetNeedDetail.mockResolvedValue(null);
    const missing = await GET(getReq("need-1"), params("need-1"));

    expect(blocked.status).toBe(404);
    expect(await blocked.json()).toEqual(await missing.json());
    expect(mockGetPairState).toHaveBeenCalledWith("user-2", "user-1");
  });

  it.each([
    ["the creator", AUTH_OWNER],
    ["an admin", AUTH_ADMIN],
  ])("lets %s through without a block lookup", async (_label, auth) => {
    mockGetAuthenticatedUserResponse.mockResolvedValue(auth);
    mockGetPairState.mockResolvedValue({ ...REACHABLE, blockedByOther: true });
    const { GET } = await import("../route");
    const res = await GET(getReq("need-1"), params("need-1"));
    expect(res.status).toBe(200);
    expect(mockGetPairState).not.toHaveBeenCalled();
  });
});

// =============================================================================
// PATCH /api/needs/[id]
// =============================================================================

describe("PATCH /api/needs/[id]", () => {
  it("returns 401 when unauthenticated", async () => {
    mockGetAuthenticatedUserResponse.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );
    const { PATCH } = await import("../route");
    const res = await PATCH(
      patchReq("need-1", { title: "New" }),
      params("need-1"),
    );
    expect(res.status).toBe(401);
  });

  it("returns 400 for validation failure (title too long)", async () => {
    const { PATCH } = await import("../route");
    const res = await PATCH(
      patchReq("need-1", { title: "x".repeat(121) }),
      params("need-1"),
    );
    expect(res.status).toBe(400);
  });

  it("returns 403 when service throws ForbiddenError (non-owner)", async () => {
    mockUpdateNeed.mockRejectedValue(new ForbiddenError("Forbidden"));
    const { PATCH } = await import("../route");
    const res = await PATCH(
      patchReq("need-1", { title: "X" }),
      params("need-1"),
    );
    expect(res.status).toBe(403);
  });

  it("returns 400 when service throws ValidationError (need closed)", async () => {
    mockUpdateNeed.mockRejectedValue(
      new ValidationError("Cannot edit a closed Need."),
    );
    const { PATCH } = await import("../route");
    const res = await PATCH(
      patchReq("need-1", { title: "X" }),
      params("need-1"),
    );
    expect(res.status).toBe(400);
  });

  it("returns 200 with updated need on success", async () => {
    const { PATCH } = await import("../route");
    const res = await PATCH(
      patchReq("need-1", { title: "Updated" }),
      params("need-1"),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.title).toBe("Updated");
    expect(mockUpdateNeed).toHaveBeenCalledWith(
      "need-1",
      expect.objectContaining({ title: "Updated" }),
      { userId: "user-1", isAdmin: false },
    );
  });

  it("allows admin to update any need", async () => {
    mockGetAuthenticatedUserResponse.mockResolvedValue(AUTH_ADMIN);
    const { PATCH } = await import("../route");
    const res = await PATCH(
      patchReq("need-1", { title: "Admin edit" }),
      params("need-1"),
    );
    expect(res.status).toBe(200);
    expect(mockUpdateNeed).toHaveBeenCalledWith("need-1", expect.any(Object), {
      userId: "admin-1",
      isAdmin: true,
    });
  });
});

// =============================================================================
// DELETE /api/needs/[id]
// =============================================================================

// P-E13-4: delete was gated on `requireAdminResponse()` and the service threw
// "Only admins may delete a Neighborhood Need." before it looked at ownership,
// while Req 20.1.3 gives the creator delete alongside edit and close. The route
// now authenticates and hands ownership to the service, which is where the
// other two already decided it.
describe("DELETE /api/needs/[id]", () => {
  it("returns 401 when unauthenticated", async () => {
    mockGetAuthenticatedUserResponse.mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );
    const { DELETE } = await import("../route");
    const res = await DELETE(deleteReq("need-1"), params("need-1"));
    expect(res.status).toBe(401);
    expect(mockDeleteNeed).not.toHaveBeenCalled();
  });

  it("no longer requires admin — a signed-in user reaches the service", async () => {
    const { DELETE } = await import("../route");
    const res = await DELETE(deleteReq("need-1"), params("need-1"));
    expect(res.status).toBe(200);
    expect(mockDeleteNeed).toHaveBeenCalledWith("need-1", {
      userId: "user-1",
      isAdmin: false,
    });
    expect(mockRequireAdminResponse).not.toHaveBeenCalled();
  });

  it("passes isAdmin through for an admin", async () => {
    mockGetAuthenticatedUserResponse.mockResolvedValue({
      userId: "admin-1",
      isAdmin: true,
    });
    const { DELETE } = await import("../route");
    await DELETE(deleteReq("need-1"), params("need-1"));
    expect(mockDeleteNeed).toHaveBeenCalledWith("need-1", {
      userId: "admin-1",
      isAdmin: true,
    });
  });

  it("returns 403 when the service refuses a non-owner", async () => {
    mockDeleteNeed.mockRejectedValue(
      new ForbiddenError("Only the owner or an admin may delete this Need."),
    );
    const { DELETE } = await import("../route");
    const res = await DELETE(deleteReq("need-1"), params("need-1"));
    expect(res.status).toBe(403);
  });

  it("returns 400 when need does not exist", async () => {
    mockDeleteNeed.mockRejectedValue(new ValidationError("Not found"));
    const { DELETE } = await import("../route");
    const res = await DELETE(deleteReq("need-1"), params("need-1"));
    expect(res.status).toBe(400);
  });
});
