import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSendNotification = vi.fn();
vi.mock("@/features/notifications/utils/send-notification", () => ({
  sendNotification: (...a: unknown[]) => mockSendNotification(...a),
}));

import { sendListingRejectedNotification } from "../listing-rejected";

describe("sendListingRejectedNotification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSendNotification.mockResolvedValue(undefined);
  });

  const args = {
    ownerId: "owner-1",
    ownerEmail: "owner@example.com",
    ownerFirstName: "Olive",
    listingId: "l-1",
    listingName: "Pressure washer",
    reason: "Photos are too dark",
  };

  it("sends an in-app plus email notification carrying the reason", async () => {
    await sendListingRejectedNotification(args);

    expect(mockSendNotification).toHaveBeenCalledTimes(1);
    const call = mockSendNotification.mock.calls[0][0];
    expect(call).toMatchObject({
      userId: "owner-1",
      type: "listing_rejected",
      title: "Listing Needs Changes",
      data: {
        listingId: "l-1",
        listingName: "Pressure washer",
        rejectionReason: "Photos are too dark",
      },
      email: {
        to: "owner@example.com",
        subject: 'Your listing "Pressure washer" needs changes',
      },
    });
    expect(call.message).toContain("Pressure washer");
    expect(call.linkUrl).toMatch(/\/dashboard\/listings\/rentals$/);
    expect(call.email.html).toContain("Photos are too dark");
    expect(call.email.text).toContain("Photos are too dark");
  });

  it("greets with 'there' when the owner has no first name", async () => {
    await sendListingRejectedNotification({ ...args, ownerFirstName: null });

    const call = mockSendNotification.mock.calls[0][0];
    expect(call.email.text).toContain("there");
  });
});
