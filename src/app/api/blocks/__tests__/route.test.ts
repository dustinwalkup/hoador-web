import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * `GET` and `POST /api/blocks` (HOA-127 task 2.4). The session module is
 * mocked (CLAUDE.md) and so is the DAL, so the real `SafetyService` rules run.
 *
 * Requirements: 6.4, 6.5, 6.6, 8.1, 8.4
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

const mockListBlockedBy = vi.fn();
const mockGetPairState = vi.fn();
const mockBlock = vi.fn();
vi.mock("@/dal", () => ({
  userBlockDAL: {
    listBlockedBy: (...a: unknown[]) => mockListBlockedBy(...a),
    getPairState: (...a: unknown[]) => mockGetPairState(...a),
    block: (...a: unknown[]) => mockBlock(...a),
  },
}));

// Req 6.6: the blocked person is never told. Every outbound channel is
// mocked so a test can prove none of them is reached.
const mockSendNotification = vi.fn();
vi.mock("@/features/notifications/utils/send-notification", () => ({
  sendNotification: (...a: unknown[]) => mockSendNotification(...a),
}));
const mockSendEmail = vi.fn();
vi.mock("@/features/notifications/utils/send-email", () => ({
  sendEmail: (...a: unknown[]) => mockSendEmail(...a),
}));
const mockBroadcastPush = vi.fn();
vi.mock("@/features/notifications/lib/push-service", () => ({
  broadcastPush: (...a: unknown[]) => mockBroadcastPush(...a),
}));

const ME = "user-me";
const OTHER = "user-other";

const getReq = () => new NextRequest("http://localhost/api/blocks");
const postReq = (body: unknown) =>
  new NextRequest("http://localhost/api/blocks", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const pairState = {
  otherStatus: "active",
  blockedByViewer: false,
  blockedByOther: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockGetCurrentUser.mockResolvedValue({
    id: ME,
    status: "active",
    emailVerified: true,
  });
  mockGetPairState.mockResolvedValue(pairState);
  mockBlock.mockResolvedValue({ created: true });
  mockListBlockedBy.mockResolvedValue([]);
});

describe("GET /api/blocks", () => {
  it("returns 401 when not signed in and reads nothing", async () => {
    mockGetCurrentUser.mockResolvedValue(null);

    const { GET } = await import("../route");
    const res = await GET(getReq());

    expect(res.status).toBe(401);
    expect(mockListBlockedBy).not.toHaveBeenCalled();
  });

  // Req 8.1, 8.4: the caller's own blocks, newest first, in the DAL's order.
  it("lists the caller's own blocks, newest first, with name, photo and date", async () => {
    mockListBlockedBy.mockResolvedValue([
      {
        user: {
          id: "user-newer",
          name: "Ben Newer",
          firstName: "Ben",
          lastName: "Newer",
          avatar: "https://example.test/ben.jpg",
        },
        blockedAt: new Date("2026-11-03T10:00:00Z"),
      },
      {
        user: {
          id: "user-older",
          name: "Ann Older",
          firstName: "Ann",
          lastName: null,
          avatar: null,
        },
        blockedAt: new Date("2026-11-01T10:00:00Z"),
      },
    ]);

    const { GET } = await import("../route");
    const res = await GET(getReq());

    expect(res.status).toBe(200);
    expect(mockListBlockedBy).toHaveBeenCalledWith(ME);
    await expect(res.json()).resolves.toEqual({
      blocks: [
        {
          user: {
            id: "user-newer",
            name: "Ben Newer",
            firstName: "Ben",
            lastName: "Newer",
            avatar: "https://example.test/ben.jpg",
          },
          blockedAt: "2026-11-03T10:00:00.000Z",
        },
        {
          user: {
            id: "user-older",
            name: "Ann Older",
            firstName: "Ann",
            lastName: null,
            avatar: null,
          },
          blockedAt: "2026-11-01T10:00:00.000Z",
        },
      ],
    });
  });

  it("returns an empty list when the caller blocked nobody", async () => {
    const { GET } = await import("../route");
    const res = await GET(getReq());

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ blocks: [] });
  });
});

describe("POST /api/blocks", () => {
  it("returns 401 when not signed in and records nothing", async () => {
    mockGetCurrentUser.mockResolvedValue(null);

    const { POST } = await import("../route");
    const res = await POST(postReq({ userId: OTHER }));

    expect(res.status).toBe(401);
    expect(mockBlock).not.toHaveBeenCalled();
  });

  // Req 6.4.
  it("returns 201 for a new block", async () => {
    const { POST } = await import("../route");
    const res = await POST(postReq({ userId: OTHER }));

    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toEqual({ blocked: true });
    expect(mockBlock).toHaveBeenCalledWith(ME, OTHER);
  });

  it("returns 200 with the same body when already blocked", async () => {
    mockBlock.mockResolvedValue({ created: false });

    const { POST } = await import("../route");
    const res = await POST(postReq({ userId: OTHER }));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ blocked: true });
  });

  // Req 6.5.
  it("returns 400 CANNOT_BLOCK_SELF for a self-block", async () => {
    const { POST } = await import("../route");
    const res = await POST(postReq({ userId: ME }));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      code: "CANNOT_BLOCK_SELF",
    });
    expect(mockBlock).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown user", async () => {
    mockGetPairState.mockResolvedValue(null);

    const { POST } = await import("../route");
    const res = await POST(postReq({ userId: "user-missing" }));

    expect(res.status).toBe(404);
    expect(mockBlock).not.toHaveBeenCalled();
  });

  it.each([{}, { userId: "" }, { userId: 42 }])(
    "returns 400 naming the field for a bad body (%j)",
    async (body) => {
      const { POST } = await import("../route");
      const res = await POST(postReq(body));

      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toMatchObject({
        details: { field: "userId" },
      });
      expect(mockBlock).not.toHaveBeenCalled();
    },
  );

  // Req 6.6.
  it("does not notify the blocked person by any channel", async () => {
    const { POST } = await import("../route");
    await POST(postReq({ userId: OTHER }));

    expect(mockSendNotification).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(mockBroadcastPush).not.toHaveBeenCalled();
  });
});
