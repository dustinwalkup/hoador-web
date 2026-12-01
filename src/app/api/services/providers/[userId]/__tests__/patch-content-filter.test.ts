import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetUser = vi.fn();
vi.mock("@/features/auth/utils/session", () => ({
  getCurrentUser: () => mockGetUser(),
  getCurrentUserId: async () => (await mockGetUser())?.id ?? null,
  getAuthenticatedUser: async () => {
    const user = await mockGetUser();
    return user ? { user, userId: user.id, isAdmin: false } : null;
  },
}));

vi.mock("@/lib/api/with-request-logging", () => ({
  withRequestLogging: (h: (...a: any[]) => any) => h,
}));

const mockUpdateUser = vi.fn();
vi.mock("@/dal", () => ({
  userDAL: { updateUser: (...a: unknown[]) => mockUpdateUser(...a) },
  communityDAL: {},
  serviceListingDAL: {},
  blindReviewDAL: {},
}));

import { PATCH } from "../route";

const patch = (bio: string) =>
  PATCH(
    new NextRequest("http://localhost/api/services/providers/user-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bio }),
    }),
    { params: Promise.resolve({ userId: "user-1" }) },
  );

describe("PATCH /api/services/providers/[userId] text filter (Req 9)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUser.mockResolvedValue({ id: "user-1" });
    mockUpdateUser.mockResolvedValue(undefined);
  });

  it("rejects a blocked term in bio, names the field, and saves nothing", async () => {
    const res = await patch("I do hoadorblockedtermtest work");

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      code: "CONTENT_NOT_ALLOWED",
      details: { field: "bio" },
    });
    expect(mockUpdateUser).not.toHaveBeenCalled();
  });

  it("still saves a clean bio", async () => {
    const res = await patch("Licensed plumber");

    expect(res.status).toBe(200);
    expect(mockUpdateUser).toHaveBeenCalledWith("user-1", {
      bio: "Licensed plumber",
    });
  });
});
