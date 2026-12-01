import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  ForbiddenError,
  NotFoundError,
  ReportAlreadyResolvedError,
  ValidationError,
} from "@/dal/errors";

/**
 * `ContentReportService.resolve` with the data layer mocked (HOA-127 task
 * 5.5): which removal, suspension, audit row and owner notice each outcome
 * and target type produce, and the order (everything that writes inside the
 * one transaction, notices and blob cleanup after it). The SQL itself, the
 * rollback and the two-admin race are proven against a real database in
 * `content-report-resolve.integration.test.ts`.
 */

const TX = { marker: "the-resolve-transaction" };
const events: string[] = [];

const mockTransaction = vi.fn();
vi.mock("@/db/db", () => ({
  db: { transaction: (...a: unknown[]) => mockTransaction(...a) },
}));

const mockGetForAdmin = vi.fn();
const mockClaim = vi.fn();
const mockGetTargetState = vi.fn();
const mockRemoveListing = vi.fn();
const mockRemoveService = vi.fn();
const mockGetServiceById = vi.fn();
const mockRemoveNeed = vi.fn();
const mockHideReview = vi.fn();
const mockUpdateAggregate = vi.fn();
const mockClearProfile = vi.fn();
const mockGetUserById = vi.fn();
const mockAuditCreate = vi.fn();
vi.mock("@/dal", () => ({
  contentReportDAL: {
    getForAdmin: (...a: unknown[]) => mockGetForAdmin(...a),
    claimOpenForTarget: (...a: unknown[]) => mockClaim(...a),
    getTargetState: (...a: unknown[]) => mockGetTargetState(...a),
  },
  listingDAL: {
    adminRemoveListing: (...a: unknown[]) => mockRemoveListing(...a),
  },
  serviceListingDAL: {
    adminRemove: (...a: unknown[]) => mockRemoveService(...a),
    getById: (...a: unknown[]) => mockGetServiceById(...a),
  },
  neighborhoodNeedsDAL: {
    adminRemoveNeed: (...a: unknown[]) => mockRemoveNeed(...a),
  },
  blindReviewDAL: { hide: (...a: unknown[]) => mockHideReview(...a) },
  userDAL: {
    updateReviewAggregate: (...a: unknown[]) => mockUpdateAggregate(...a),
    adminClearProfile: (...a: unknown[]) => mockClearProfile(...a),
    getUserById: (...a: unknown[]) => mockGetUserById(...a),
  },
  auditLogDAL: { create: (...a: unknown[]) => mockAuditCreate(...a) },
  userBlockDAL: {},
}));

// Filing a report is another lane's code; resolving never touches it.
vi.mock("@/features/safety/lib/report-targets", () => ({
  resolveReportTarget: vi.fn(),
}));

const mockSetStatus = vi.fn();
vi.mock("@/features/admin/services/admin-user-service", () => ({
  AdminUserService: {
    setStatus: (...a: unknown[]) => mockSetStatus(...a),
  },
}));

const mockListingRejected = vi.fn();
vi.mock("@/features/listings/notifications/listing-rejected", () => ({
  sendListingRejectedNotification: (...a: unknown[]) =>
    mockListingRejected(...a),
}));
const mockServiceRejected = vi.fn();
vi.mock("@/features/services/notifications/service-notifications", () => ({
  sendListingRejectedNotification: (...a: unknown[]) =>
    mockServiceRejected(...a),
}));
const mockContentRemoved = vi.fn();
vi.mock("@/features/safety/notifications/content-removed", () => ({
  sendContentRemovedNotification: (...a: unknown[]) => mockContentRemoved(...a),
}));

const mockCapture = vi.fn();
vi.mock("@/lib/api/route-helpers", () => ({
  captureNonCriticalError: (...a: unknown[]) => mockCapture(...a),
}));

const mockDeleteFromBlob = vi.fn();
vi.mock("@/services/vercel-blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/vercel-blob")>()),
  deleteFromBlob: (...a: unknown[]) => mockDeleteFromBlob(...a),
}));

import { ContentReportService } from "../content-report-service";
import type { ContentReportTargetType } from "@/dal/content-report.dal";

const admin = { id: "admin-1", isSuperAdmin: false };
const REASON = "This listing breaks the community rules.";
const OWN_BLOB =
  "https://abc.public.blob.vercel-storage.com/profiles/owner-1/1-me.jpg";
const GOOGLE_PHOTO = "https://lh3.googleusercontent.com/a/photo";

function reportOn(targetType: ContentReportTargetType, overrides = {}) {
  return {
    id: "report-1",
    reporterId: "reporter-1",
    targetType,
    targetId: targetType === "profile" ? "owner-1" : `${targetType}-1`,
    reportedUserId: "owner-1",
    reason: "spam_scam",
    note: "secret reporter note",
    snapshot: { targetType, title: "secret snapshot text" },
    status: "open",
    ...overrides,
  };
}

function givenReport(targetType: ContentReportTargetType, overrides = {}) {
  const report = reportOn(targetType, overrides);
  mockGetForAdmin.mockResolvedValue({
    report,
    otherReports: [],
    reporter: null,
    reportedUser: null,
  });
  return report;
}

beforeEach(() => {
  vi.clearAllMocks();
  events.length = 0;
  mockTransaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => {
      events.push("transaction:start");
      const result = await fn(TX);
      events.push("transaction:commit");
      return result;
    },
  );
  mockClaim.mockImplementation(async () => {
    events.push("claim");
    return ["report-1", "report-2"];
  });
  mockRemoveListing.mockResolvedValue({ removed: true });
  mockRemoveService.mockResolvedValue({ removed: true });
  mockRemoveNeed.mockResolvedValue({ removed: true });
  mockHideReview.mockResolvedValue({ hidden: true, revieweeId: "reviewee-1" });
  mockClearProfile.mockResolvedValue({
    cleared: true,
    previousProfileImageUrl: OWN_BLOB,
    previousImage: GOOGLE_PHOTO,
  });
  mockSetStatus.mockImplementation(async () => {
    events.push("suspend");
  });
  mockAuditCreate.mockImplementation(async () => {
    events.push("audit");
  });
  mockGetTargetState.mockResolvedValue({
    exists: true,
    ownerId: "owner-1",
    title: "Pressure washer",
  });
  mockGetUserById.mockResolvedValue({
    id: "owner-1",
    email: "owner@example.test",
    firstName: "Olive",
  });
  mockGetServiceById.mockResolvedValue({
    id: "service_listing-1",
    providerId: "owner-1",
    title: "Lawn mowing",
  });
  const notified = async () => {
    events.push("notify");
  };
  mockListingRejected.mockImplementation(notified);
  mockServiceRejected.mockImplementation(notified);
  mockContentRemoved.mockImplementation(notified);
  mockDeleteFromBlob.mockResolvedValue(undefined);
});

describe("ContentReportService.resolve: validation", () => {
  it("is a 404 for a report that doesn't exist, and opens no transaction", async () => {
    mockGetForAdmin.mockResolvedValue(null);

    await expect(
      ContentReportService.resolve(admin, "missing", { outcome: "dismissed" }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it.each(["content_removed", "content_removed_and_user_suspended"] as const)(
    "requires a removal reason for %s",
    async (outcome) => {
      givenReport("listing");

      const error = await ContentReportService.resolve(admin, "report-1", {
        outcome,
      }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({
        field: "removalReason",
        message: "A removal reason is required to remove content.",
      });
      expect(mockTransaction).not.toHaveBeenCalled();
    },
  );

  it("treats a blank removal reason as missing", async () => {
    givenReport("listing");

    await expect(
      ContentReportService.resolve(admin, "report-1", {
        outcome: "content_removed",
        removalReason: "     ",
      }),
    ).rejects.toMatchObject({
      field: "removalReason",
      message: "A removal reason is required to remove content.",
    });
  });

  it("refuses a removal reason shorter than the review queue's minimum", async () => {
    givenReport("need");

    await expect(
      ContentReportService.resolve(admin, "report-1", {
        outcome: "content_removed",
        removalReason: "too short",
      }),
    ).rejects.toMatchObject({ field: "removalReason" });
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it.each(["content_removed", "content_removed_and_user_suspended"] as const)(
    "refuses %s for a conversation (Req 3.5)",
    async (outcome) => {
      givenReport("conversation");

      const error = await ContentReportService.resolve(admin, "report-1", {
        outcome,
        removalReason: REASON,
      }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ValidationError);
      expect(error).toMatchObject({ field: "outcome" });
      expect(mockTransaction).not.toHaveBeenCalled();
    },
  );
});

describe("ContentReportService.resolve: the transaction", () => {
  it("claims every open report on the target with the resolution, on the transaction (Req 3.6)", async () => {
    givenReport("listing");

    const result = await ContentReportService.resolve(admin, "report-1", {
      outcome: "content_removed",
      removalReason: REASON,
      adminNote: "Second report this week",
    });

    expect(mockClaim).toHaveBeenCalledWith(
      "listing",
      "listing-1",
      {
        outcome: "content_removed",
        resolvedBy: "admin-1",
        removalReason: REASON,
        adminNote: "Second report this week",
      },
      TX,
    );
    expect(result).toEqual({
      resolvedReportIds: ["report-1", "report-2"],
      outcome: "content_removed",
      contentRemoved: true,
      userSuspended: false,
    });
  });

  it("records no removal reason for an outcome that removes nothing, and an empty note as none", async () => {
    givenReport("listing");

    await ContentReportService.resolve(admin, "report-1", {
      outcome: "dismissed",
      removalReason: REASON,
      adminNote: "",
    });

    expect(mockClaim).toHaveBeenCalledWith(
      "listing",
      "listing-1",
      expect.objectContaining({ removalReason: null, adminNote: null }),
      TX,
    );
  });

  it("is a 409 when nothing was left to claim", async () => {
    givenReport("listing");
    mockClaim.mockResolvedValue([]);

    await expect(
      ContentReportService.resolve(admin, "report-1", {
        outcome: "content_removed",
        removalReason: REASON,
      }),
    ).rejects.toBeInstanceOf(ReportAlreadyResolvedError);
    expect(mockRemoveListing).not.toHaveBeenCalled();
    expect(mockAuditCreate).not.toHaveBeenCalled();
    expect(mockListingRejected).not.toHaveBeenCalled();
  });

  it("is a 409 when this report was already resolved, even if a newer one on the target is open", async () => {
    givenReport("listing");
    mockClaim.mockResolvedValue(["report-filed-since"]);

    await expect(
      ContentReportService.resolve(admin, "report-1", { outcome: "dismissed" }),
    ).rejects.toBeInstanceOf(ReportAlreadyResolvedError);
    expect(mockAuditCreate).not.toHaveBeenCalled();
  });

  it("writes the audit row on the transaction, without the note, reason or snapshot (Req 3.7, NFR 3)", async () => {
    givenReport("need");

    await ContentReportService.resolve(admin, "report-1", {
      outcome: "content_removed",
      removalReason: REASON,
      adminNote: "internal note",
    });

    expect(mockAuditCreate).toHaveBeenCalledWith(
      {
        entityType: "content_report",
        entityId: "report-1",
        action: "content_report.resolved",
        userId: "admin-1",
        metadata: {
          reportIds: ["report-1", "report-2"],
          outcome: "content_removed",
          targetType: "need",
          targetId: "need-1",
        },
      },
      TX,
    );
    const written = JSON.stringify(mockAuditCreate.mock.calls[0][0]);
    expect(written).not.toContain("internal note");
    expect(written).not.toContain(REASON);
    expect(written).not.toContain("secret");
  });

  it("claims, removes, suspends and audits inside the transaction; notifies after it", async () => {
    givenReport("need");
    mockRemoveNeed.mockImplementation(async () => {
      events.push("remove");
      return { removed: true };
    });

    await ContentReportService.resolve(admin, "report-1", {
      outcome: "content_removed_and_user_suspended",
      removalReason: REASON,
    });

    expect(events).toEqual([
      "transaction:start",
      "claim",
      "remove",
      "suspend",
      "audit",
      "transaction:commit",
      "notify",
    ]);
  });
});

describe("ContentReportService.resolve: removal by target type (Req 4)", () => {
  const removeWith = (targetType: ContentReportTargetType) => {
    givenReport(targetType);
    return ContentReportService.resolve(admin, "report-1", {
      outcome: "content_removed",
      removalReason: REASON,
    });
  };

  it("rejects a listing (Req 4.1)", async () => {
    await removeWith("listing");
    expect(mockRemoveListing).toHaveBeenCalledWith(
      "listing-1",
      "admin-1",
      REASON,
      TX,
    );
  });

  it("denies a service listing (Req 4.2)", async () => {
    await removeWith("service_listing");
    expect(mockRemoveService).toHaveBeenCalledWith(
      "service_listing-1",
      "admin-1",
      REASON,
      TX,
    );
  });

  it("removes a need (Req 4.3)", async () => {
    await removeWith("need");
    expect(mockRemoveNeed).toHaveBeenCalledWith("need-1", TX);
  });

  it("hides a review and recomputes the reviewee's aggregate on the transaction (Req 4.4)", async () => {
    await removeWith("review");
    expect(mockHideReview).toHaveBeenCalledWith(
      "review-1",
      "admin-1",
      REASON,
      TX,
    );
    expect(mockUpdateAggregate).toHaveBeenCalledWith("reviewee-1", TX);
  });

  it("leaves the aggregate alone when the review was already hidden", async () => {
    mockHideReview.mockResolvedValue({ hidden: false, revieweeId: null });

    const result = await removeWith("review");

    expect(mockUpdateAggregate).not.toHaveBeenCalled();
    expect(result.contentRemoved).toBe(false);
  });

  it("clears a profile (Req 4.5)", async () => {
    await removeWith("profile");
    expect(mockClearProfile).toHaveBeenCalledWith("owner-1", TX);
  });

  it.each([
    ["listing", mockRemoveListing],
    ["service_listing", mockRemoveService],
    ["need", mockRemoveNeed],
  ] as const)(
    "resolves a %s that is already gone, removing and notifying nothing",
    async (targetType, remove) => {
      remove.mockResolvedValue({ removed: false });

      const result = await removeWith(targetType);

      expect(result).toMatchObject({
        resolvedReportIds: ["report-1", "report-2"],
        contentRemoved: false,
      });
      expect(mockAuditCreate).toHaveBeenCalled();
      expect(mockListingRejected).not.toHaveBeenCalled();
      expect(mockServiceRejected).not.toHaveBeenCalled();
      expect(mockContentRemoved).not.toHaveBeenCalled();
    },
  );

  it("removes nothing for a dismissal or a suspension alone", async () => {
    for (const outcome of ["dismissed", "user_suspended"] as const) {
      givenReport("listing");
      await ContentReportService.resolve(admin, "report-1", {
        outcome,
        removalReason: REASON,
      });
    }
    expect(mockRemoveListing).not.toHaveBeenCalled();
    expect(mockListingRejected).not.toHaveBeenCalled();
  });
});

describe("ContentReportService.resolve: suspension (Req 3.5)", () => {
  it.each(["user_suspended", "content_removed_and_user_suspended"] as const)(
    "suspends the reported user through AdminUserService on the transaction for %s",
    async (outcome) => {
      givenReport("listing");

      const result = await ContentReportService.resolve(admin, "report-1", {
        outcome,
        removalReason: REASON,
      });

      expect(mockSetStatus).toHaveBeenCalledWith(
        admin,
        "owner-1",
        "suspended",
        { tx: TX },
      );
      expect(result.userSuspended).toBe(true);
    },
  );

  it("suspends nobody for a dismissal or a removal alone", async () => {
    for (const outcome of ["dismissed", "content_removed"] as const) {
      givenReport("listing");
      await ContentReportService.resolve(admin, "report-1", {
        outcome,
        removalReason: REASON,
      });
    }
    expect(mockSetStatus).not.toHaveBeenCalled();
  });

  it("can suspend over a conversation", async () => {
    givenReport("conversation");

    await ContentReportService.resolve(admin, "report-1", {
      outcome: "user_suspended",
    });

    expect(mockSetStatus).toHaveBeenCalledWith(admin, "owner-1", "suspended", {
      tx: TX,
    });
  });

  it("records the outcome without a suspension when the reported user is gone", async () => {
    givenReport("listing", { reportedUserId: null });

    const result = await ContentReportService.resolve(admin, "report-1", {
      outcome: "user_suspended",
    });

    expect(mockSetStatus).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      outcome: "user_suspended",
      userSuspended: false,
    });
  });

  it("lets the superadmin rule's 403 through, with no audit row and no notice", async () => {
    givenReport("listing");
    mockSetStatus.mockRejectedValue(
      new ForbiddenError(
        "Only superadmin can modify an admin or superadmin account",
      ),
    );

    await expect(
      ContentReportService.resolve(admin, "report-1", {
        outcome: "content_removed_and_user_suspended",
        removalReason: REASON,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(mockAuditCreate).not.toHaveBeenCalled();
    expect(mockListingRejected).not.toHaveBeenCalled();
  });
});

describe("ContentReportService.resolve: after the commit", () => {
  const removeWith = (targetType: ContentReportTargetType) => {
    givenReport(targetType);
    return ContentReportService.resolve(admin, "report-1", {
      outcome: "content_removed",
      removalReason: REASON,
    });
  };

  it("sends the listing owner the listing review's rejection notice (Req 4.1)", async () => {
    await removeWith("listing");

    expect(mockGetTargetState).toHaveBeenCalledWith("listing", "listing-1");
    expect(mockListingRejected).toHaveBeenCalledWith({
      ownerId: "owner-1",
      ownerEmail: "owner@example.test",
      ownerFirstName: "Olive",
      listingId: "listing-1",
      listingName: "Pressure washer",
      reason: REASON,
    });
  });

  it("sends the provider the service review's denial notice (Req 4.2)", async () => {
    await removeWith("service_listing");

    expect(mockServiceRejected).toHaveBeenCalledWith(
      "owner-1",
      expect.objectContaining({ id: "service_listing-1" }),
      REASON,
    );
  });

  it.each(["need", "review", "profile"] as const)(
    "sends the %s's owner a content_removed notice with the reason (Req 4.3-4.5)",
    async (targetType) => {
      await removeWith(targetType);

      expect(mockContentRemoved).toHaveBeenCalledWith({
        userId: "owner-1",
        targetType,
        reason: REASON,
      });
    },
  );

  it("never notifies the reporter (Req 1.12)", async () => {
    await removeWith("need");

    for (const call of mockContentRemoved.mock.calls) {
      expect(call[0].userId).not.toBe("reporter-1");
    }
  });

  it("deletes the cleared profile photo only when it is our own blob", async () => {
    await removeWith("profile");

    expect(mockDeleteFromBlob).toHaveBeenCalledTimes(1);
    expect(mockDeleteFromBlob).toHaveBeenCalledWith(
      "profiles/owner-1/1-me.jpg",
    );
  });

  it("deletes nothing when the cleared photo was the sign-in provider's", async () => {
    mockClearProfile.mockResolvedValue({
      cleared: true,
      previousProfileImageUrl: null,
      previousImage: GOOGLE_PHOTO,
    });

    await removeWith("profile");

    expect(mockDeleteFromBlob).not.toHaveBeenCalled();
  });

  it("still resolves when the notice or the blob delete fails, and captures each failure", async () => {
    mockContentRemoved.mockRejectedValue(new Error("push down"));
    mockDeleteFromBlob.mockRejectedValue(new Error("blob down"));

    const result = await removeWith("profile");

    expect(result.resolvedReportIds).toEqual(["report-1", "report-2"]);
    expect(mockCapture).toHaveBeenCalledTimes(2);
    for (const [, context] of mockCapture.mock.calls) {
      expect(JSON.stringify(context)).not.toContain("secret");
      expect(JSON.stringify(context)).not.toContain(REASON);
    }
  });
});
