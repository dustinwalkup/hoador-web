import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * `GET` (block preflight) and `DELETE` (unblock) `/api/blocks/[userId]`
 * (HOA-127 task 2.4). The session module is mocked (CLAUDE.md) and so is the
 * DAL, so the real `SafetyService` rules run.
 *
 * Requirements: 6.3, 8.2, 8.4
 * Spec: specs/content-safety/2-design.md § 3
 */

const mockGetCurrentUser = vi.fn();
vi.mock("@/features/auth/utils/session", () => ({
  getCurrentUser: () => mockGetCurrentUser(),
  getCurrentUserId: async () => (await mockGetCurrentUser())?.id ?? null,
  getAuthenticatedUser: async () => {
    const user = await mockGetCurrentUser();
    return user ? { user, userId: user.id, isAdmin: false } : null;
  },
}));

vi.mock("@/lib/api/with-request-logging", () => ({
  withRequestLogging: (h: (...a: unknown[]) => unknown) => h,
}));

const mockGetPairState = vi.fn();
const mockHasShared = vi.fn();
const mockUnblock = vi.fn();
vi.mock("@/dal", () => ({
  userBlockDAL: {
    getPairState: (...a: unknown[]) => mockGetPairState(...a),
    hasSharedActiveTransaction: (...a: unknown[]) => mockHasShared(...a),
    unblock: (...a: unknown[]) => mockUnblock(...a),
  },
}));

const ME = "user-me";
const OTHER = "user-other";

const req = (method = "GET") =>
  new NextRequest(`http://localhost/api/blocks/${OTHER}`, { method });
const params = (userId = OTHER) => ({ params: Promise.resolve({ userId }) });

const pairState = (
  overrides: Partial<{
    blockedByViewer: boolean;
    blockedByOther: boolean;
  }> = {},
) => ({
  otherStatus: "active",
  blockedByViewer: false,
  blockedByOther: false,
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockGetCurrentUser.mockResolvedValue({
    id: ME,
    status: "active",
    emailVerified: true,
  });
  mockGetPairState.mockResolvedValue(pairState());
  mockHasShared.mockResolvedValue(false);
  mockUnblock.mockResolvedValue(undefined);
});

describe("GET /api/blocks/[userId]", () => {
  it("returns 401 when not signed in and reads nothing", async () => {
    mockGetCurrentUser.mockResolvedValue(null);

    const { GET } = await import("../route");
    const res = await GET(req(), params());

    expect(res.status).toBe(401);
    expect(mockGetPairState).not.toHaveBeenCalled();
  });

  it("returns the preflight for the caller and the other person", async () => {
    mockHasShared.mockResolvedValue(true);

    const { GET } = await import("../route");
    const res = await GET(req(), params());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      blocked: false,
      sharedActiveTransaction: true,
    });
    expect(mockGetPairState).toHaveBeenCalledWith(ME, OTHER);
    expect(mockHasShared).toHaveBeenCalledWith(ME, OTHER);
  });

  it("reports the caller's own block", async () => {
    mockGetPairState.mockResolvedValue(pairState({ blockedByViewer: true }));

    const { GET } = await import("../route");
    const res = await GET(req(), params());

    await expect(res.json()).resolves.toEqual({
      blocked: true,
      sharedActiveTransaction: false,
    });
  });

  // Req 8.4: never reveal that the other person blocked the caller.
  it("does not reveal a block on the caller", async () => {
    mockGetPairState.mockResolvedValue(pairState({ blockedByOther: true }));

    const { GET } = await import("../route");
    const res = await GET(req(), params());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      blocked: false,
      sharedActiveTransaction: false,
    });
  });

  it("returns 404 for an unknown user", async () => {
    mockGetPairState.mockResolvedValue(null);

    const { GET } = await import("../route");
    const res = await GET(req(), params("user-missing"));

    expect(res.status).toBe(404);
  });
});

describe("DELETE /api/blocks/[userId]", () => {
  it("returns 401 when not signed in and removes nothing", async () => {
    mockGetCurrentUser.mockResolvedValue(null);

    const { DELETE } = await import("../route");
    const res = await DELETE(req("DELETE"), params());

    expect(res.status).toBe(401);
    expect(mockUnblock).not.toHaveBeenCalled();
  });

  // Req 8.2: unblocking removes the caller's own block, and only that.
  it("returns 204 with no body and removes the caller's block", async () => {
    const { DELETE } = await import("../route");
    const res = await DELETE(req("DELETE"), params());

    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(mockUnblock).toHaveBeenCalledWith(ME, OTHER);
  });

  it("returns 204 again on a repeat (idempotent)", async () => {
    const { DELETE } = await import("../route");
    const first = await DELETE(req("DELETE"), params());
    const second = await DELETE(req("DELETE"), params());

    expect(first.status).toBe(204);
    expect(second.status).toBe(204);
    expect(mockUnblock).toHaveBeenCalledTimes(2);
  });

  // Unblocking someone you never blocked, or who doesn't exist, is still a
  // no-op 204: it reveals nothing about the other person.
  it("returns 204 for a user the caller never blocked", async () => {
    mockGetPairState.mockResolvedValue(null);

    const { DELETE } = await import("../route");
    const res = await DELETE(req("DELETE"), params("user-missing"));

    expect(res.status).toBe(204);
  });
});
