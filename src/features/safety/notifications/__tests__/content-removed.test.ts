import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * HOA-127 task 5.4. The sender runs through the REAL `sendNotification`; only
 * its storage, preference and push edges are mocked, so these tests show the
 * in-app row is written whatever the owner's preferences say (Req 4.3-4.5).
 */

const mockCreate = vi.fn();
vi.mock("@/dal", () => ({
  notificationsDAL: { create: (...a: unknown[]) => mockCreate(...a) },
}));

const mockShouldSendPush = vi.fn();
const mockShouldSendEmail = vi.fn();
vi.mock("@/features/notifications/lib/preference-service", () => ({
  shouldSendPush: (...a: unknown[]) => mockShouldSendPush(...a),
  shouldSendEmail: (...a: unknown[]) => mockShouldSendEmail(...a),
}));

const mockSendPush = vi.fn();
vi.mock("@/features/notifications/lib/push-service", () => ({
  sendPush: (...a: unknown[]) => mockSendPush(...a),
}));

import { sendContentRemovedNotification } from "../content-removed";

const REASON = "Your bio included a phone number for off-platform deals.";

function createdRow() {
  expect(mockCreate).toHaveBeenCalledTimes(1);
  return mockCreate.mock.calls[0][0] as {
    userId: string;
    type: string;
    title: string;
    message: string;
    data: Record<string, unknown>;
  };
}

describe("sendContentRemovedNotification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCreate.mockResolvedValue({ id: "n-1" });
    mockShouldSendPush.mockResolvedValue(true);
    mockShouldSendEmail.mockResolvedValue(true);
    mockSendPush.mockResolvedValue(undefined);
  });

  it.each([
    {
      targetType: "need" as const,
      title: "Your need was removed",
      message: `We removed one of your needs. Reason: ${REASON}`,
    },
    {
      targetType: "review" as const,
      title: "Your review was removed",
      message: `We removed one of your reviews. Reason: ${REASON}`,
    },
    {
      targetType: "profile" as const,
      title: "Your profile was changed",
      message: `We removed your bio and profile photo. Reason: ${REASON}`,
    },
  ])(
    "writes a content_removed row for a $targetType with the reason",
    async ({ targetType, title, message }) => {
      await sendContentRemovedNotification({
        userId: "owner-1",
        targetType,
        reason: REASON,
      });

      expect(createdRow()).toEqual({
        userId: "owner-1",
        type: "content_removed",
        title,
        message,
        data: { targetType },
      });
    },
  );

  it.each(["need", "review", "profile"] as const)(
    "uses plain copy with no em dash for a %s",
    async (targetType) => {
      await sendContentRemovedNotification({
        userId: "owner-1",
        targetType,
        reason: "Spam.",
      });

      const { title, message } = createdRow();
      expect(`${title} ${message}`).not.toMatch(/[—–]/);
    },
  );

  it("always writes the in-app row, even with push and email turned off", async () => {
    mockShouldSendPush.mockResolvedValue(false);
    mockShouldSendEmail.mockResolvedValue(false);

    await sendContentRemovedNotification({
      userId: "owner-1",
      targetType: "review",
      reason: REASON,
    });

    expect(createdRow().type).toBe("content_removed");
    await vi.waitFor(() => expect(mockShouldSendPush).toHaveBeenCalled());
    expect(mockSendPush).not.toHaveBeenCalled();
  });

  it("pushes the same copy when the owner allows push", async () => {
    await sendContentRemovedNotification({
      userId: "owner-1",
      targetType: "need",
      reason: REASON,
    });

    await vi.waitFor(() => expect(mockSendPush).toHaveBeenCalledTimes(1));
    expect(mockShouldSendPush).toHaveBeenCalledWith("owner-1", "bookings");
    const [userId, payload] = mockSendPush.mock.calls[0];
    expect(userId).toBe("owner-1");
    expect(payload).toMatchObject({
      title: "Your need was removed",
      body: `We removed one of your needs. Reason: ${REASON}`,
      data: { type: "content_removed" },
    });
  });

  it("throws when the in-app row cannot be written, so the caller's catch sees it", async () => {
    mockCreate.mockRejectedValue(new Error("db down"));

    await expect(
      sendContentRemovedNotification({
        userId: "owner-1",
        targetType: "need",
        reason: REASON,
      }),
    ).rejects.toThrow();
  });
});
