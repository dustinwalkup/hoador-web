import { describe, it, expect, vi, beforeEach } from "vitest";
import { and, eq } from "drizzle-orm";

/**
 * `ContentReportService.resolve` against a REAL Postgres (HOA-127 task 5.5):
 * every outcome on every target type, all open reports on a target resolved
 * together, the audit row, the rollback when a non-superadmin tries to
 * suspend an admin, content already gone, and two admins racing on one
 * target. The claim's `status = 'open'` guard and the rollback are database
 * behavior, so only a real database can show they hold.
 *
 * The owner notices and blob storage are mocked; every statement is real.
 */

const mockListingRejected = vi.fn();
vi.mock("@/features/listings/notifications/listing-rejected", () => ({
  sendListingRejectedNotification: (...a: unknown[]) =>
    mockListingRejected(...a),
}));
const mockServiceRejected = vi.fn();
vi.mock(
  "@/features/services/notifications/service-notifications",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/features/services/notifications/service-notifications")
    >()),
    sendListingRejectedNotification: (...a: unknown[]) =>
      mockServiceRejected(...a),
  }),
);
const mockContentRemoved = vi.fn();
vi.mock("@/features/safety/notifications/content-removed", () => ({
  sendContentRemovedNotification: (...a: unknown[]) => mockContentRemoved(...a),
}));
const mockDeleteFromBlob = vi.fn();
vi.mock("@/services/vercel-blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/vercel-blob")>()),
  deleteFromBlob: (...a: unknown[]) => mockDeleteFromBlob(...a),
}));

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import type { ContentReportTargetType } from "@/dal/content-report.dal";
import {
  ForbiddenError,
  ReportAlreadyResolvedError,
  ValidationError,
} from "@/dal/errors";
import { ContentReportService } from "../content-report-service";
import {
  REPORT_OUTCOMES,
  removesContent,
  suspendsUser,
  type ReportOutcome,
} from "@/features/safety/schemas/resolve-report.schema";
import {
  createBlindReview,
  createListing,
  createNeed,
  createServiceListing,
  createUser,
  makeOpenReports,
  makeReport,
} from "@/test/integration/factories";
import {
  expectExactlyOneFulfilled,
  raceTwo,
} from "@/test/integration/run-concurrently";

const {
  auditLogs,
  blindReviews,
  contentReports,
  conversations,
  listings,
  neighborhoodNeeds,
  serviceListings,
  user,
} = schema;

const REASON = "This breaks the community guidelines.";
const OWN_BLOB =
  "https://abc.public.blob.vercel-storage.com/profiles/OWNER/1-me.jpg";

type Owner = Awaited<ReturnType<typeof createUser>>;

/** How to create each target type for `owner`, and how to tell it was removed. */
const TARGETS: Record<
  ContentReportTargetType,
  {
    create: (owner: Owner) => Promise<string>;
    isRemoved: (targetId: string) => Promise<boolean>;
  }
> = {
  listing: {
    create: async (owner) => (await createListing(owner.id)).id,
    isRemoved: async (id) => {
      const [row] = await db.select().from(listings).where(eq(listings.id, id));
      return row.approvalStatus === "rejected";
    },
  },
  service_listing: {
    create: async (owner) => (await createServiceListing(owner.id)).id,
    isRemoved: async (id) => {
      const [row] = await db
        .select()
        .from(serviceListings)
        .where(eq(serviceListings.id, id));
      return row.status === "denied";
    },
  },
  need: {
    create: async (owner) => (await createNeed(owner.id)).id,
    isRemoved: async (id) => {
      const [row] = await db
        .select()
        .from(neighborhoodNeeds)
        .where(eq(neighborhoodNeeds.id, id));
      return row.deletedAt !== null && row.closeReason === "admin";
    },
  },
  review: {
    create: async (owner) => {
      const reviewee = await createUser();
      return (
        await createBlindReview({
          reviewerId: owner.id,
          revieweeId: reviewee.id,
        })
      ).id;
    },
    isRemoved: async (id) => {
      const [row] = await db
        .select()
        .from(blindReviews)
        .where(eq(blindReviews.id, id));
      return row.hiddenAt !== null;
    },
  },
  profile: {
    create: async (owner) => {
      await db
        .update(user)
        .set({
          bio: "Handy with tools",
          profileImageUrl: OWN_BLOB.replace("OWNER", owner.id),
        })
        .where(eq(user.id, owner.id));
      return owner.id;
    },
    isRemoved: async (id) => {
      const [row] = await db.select().from(user).where(eq(user.id, id));
      return row.bio === null && row.profileImageUrl === null;
    },
  },
  conversation: {
    create: async (owner) => {
      const other = await createUser();
      const [row] = await db
        .insert(conversations)
        .values({ user1Id: owner.id, user2Id: other.id })
        .returning();
      return row.id;
    },
    isRemoved: async () => false,
  },
};

const TARGET_TYPES = Object.keys(TARGETS) as ContentReportTargetType[];

/** An owner's target with two open reports from two reporters, and an admin. */
async function scenario(targetType: ContentReportTargetType) {
  const owner = await createUser();
  const targetId = await TARGETS[targetType].create(owner);
  const reports = await makeOpenReports(2, {
    targetType,
    targetId,
    reportedUserId: owner.id,
  });
  const admin = await createUser({ userType: "admin" });
  return {
    owner,
    targetId,
    reports,
    admin,
    actor: { id: admin.id, isSuperAdmin: false },
  };
}

const reportsOn = (targetId: string) =>
  db.select().from(contentReports).where(eq(contentReports.targetId, targetId));

const statusOf = async (userId: string) =>
  (await db.select().from(user).where(eq(user.id, userId)))[0].status;

const auditRowsFor = (reportId: string) =>
  db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.entityId, reportId),
        eq(auditLogs.action, "content_report.resolved"),
      ),
    );

beforeEach(() => {
  vi.clearAllMocks();
  mockListingRejected.mockResolvedValue(undefined);
  mockServiceRejected.mockResolvedValue({ success: true });
  mockContentRemoved.mockResolvedValue(undefined);
  mockDeleteFromBlob.mockResolvedValue(undefined);
});

describe("ContentReportService.resolve: every outcome on every target (real DB)", () => {
  const cases = TARGET_TYPES.flatMap((targetType) =>
    REPORT_OUTCOMES.map((outcome) => [targetType, outcome] as const),
  ).filter(
    ([targetType, outcome]) =>
      !(targetType === "conversation" && removesContent(outcome)),
  );

  it.each(cases)("%s, %s", async (targetType, outcome: ReportOutcome) => {
    const s = await scenario(targetType);

    const result = await ContentReportService.resolve(
      s.actor,
      s.reports[0].id,
      { outcome, removalReason: REASON, adminNote: "Checked the photos" },
    );

    const removes = removesContent(outcome);
    const suspends = suspendsUser(outcome);
    expect(result).toEqual({
      resolvedReportIds: expect.arrayContaining(s.reports.map((r) => r.id)),
      outcome,
      contentRemoved: removes,
      userSuspended: suspends,
    });
    expect(result.resolvedReportIds).toHaveLength(2);

    // Both open reports on the target carry the same resolution (Req 3.6).
    for (const row of await reportsOn(s.targetId)) {
      expect(row).toMatchObject({
        status: "resolved",
        outcome,
        resolvedBy: s.admin.id,
        removalReason: removes ? REASON : null,
        adminNote: "Checked the photos",
        resolvedAt: expect.any(Date),
      });
    }

    expect(await TARGETS[targetType].isRemoved(s.targetId)).toBe(removes);
    expect(await statusOf(s.owner.id)).toBe(suspends ? "suspended" : "active");

    // One audit row for the decision (Req 3.7, NFR 4).
    const audits = await auditRowsFor(s.reports[0].id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      entityType: "content_report",
      userId: s.admin.id,
      metadata: {
        reportIds: expect.arrayContaining(s.reports.map((r) => r.id)),
        outcome,
        targetType,
        targetId: s.targetId,
      },
      createdAt: expect.any(Date),
    });
  });

  it.each(["content_removed", "content_removed_and_user_suspended"] as const)(
    "refuses %s on a conversation, and changes nothing",
    async (outcome) => {
      const s = await scenario("conversation");

      await expect(
        ContentReportService.resolve(s.actor, s.reports[0].id, {
          outcome,
          removalReason: REASON,
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      for (const row of await reportsOn(s.targetId)) {
        expect(row.status).toBe("open");
      }
      expect(await statusOf(s.owner.id)).toBe("active");
      expect(await auditRowsFor(s.reports[0].id)).toHaveLength(0);
    },
  );
});

describe("ContentReportService.resolve: the reports it closes (real DB)", () => {
  it("closes only the open reports on this target, leaving earlier resolutions and other targets alone", async () => {
    const s = await scenario("listing");
    const earlier = await makeReport({
      targetType: "listing",
      targetId: s.targetId,
      status: "resolved",
      outcome: "dismissed",
      resolvedAt: new Date("2026-01-01T00:00:00Z"),
    });
    const elsewhere = await makeReport({ targetType: "listing" });

    const result = await ContentReportService.resolve(
      s.actor,
      s.reports[1].id,
      { outcome: "dismissed" },
    );

    expect(result.resolvedReportIds.sort()).toEqual(
      s.reports.map((r) => r.id).sort(),
    );
    const [earlierNow] = await db
      .select()
      .from(contentReports)
      .where(eq(contentReports.id, earlier.id));
    expect(earlierNow).toMatchObject({
      outcome: "dismissed",
      resolvedBy: null,
      resolvedAt: new Date("2026-01-01T00:00:00Z"),
    });
    const [elsewhereNow] = await db
      .select()
      .from(contentReports)
      .where(eq(contentReports.id, elsewhere.id));
    expect(elsewhereNow.status).toBe("open");
  });

  it("recomputes the reviewee's cached rating without the hidden review (Req 4.4)", async () => {
    const reviewer = await createUser();
    const reviewee = await createUser();
    const kept = await createBlindReview({
      reviewerId: (await createUser()).id,
      revieweeId: reviewee.id,
      rating: 5,
    });
    const hidden = await createBlindReview({
      reviewerId: reviewer.id,
      revieweeId: reviewee.id,
      rating: 1,
    });
    const [report] = await makeOpenReports(1, {
      targetType: "review",
      targetId: hidden.id,
      reportedUserId: reviewer.id,
    });
    const admin = await createUser({ userType: "admin" });

    await ContentReportService.resolve(
      { id: admin.id, isSuperAdmin: false },
      report.id,
      { outcome: "content_removed", removalReason: REASON },
    );

    const [row] = await db.select().from(user).where(eq(user.id, reviewee.id));
    expect(row.reviewCount).toBe(1);
    expect(Number(row.reviewAggregateRating)).toBe(kept.rating);
    expect(mockContentRemoved).toHaveBeenCalledWith({
      userId: reviewer.id,
      targetType: "review",
      reason: REASON,
    });
  });

  it("clears a profile and deletes its photo only from our own storage (Req 4.5)", async () => {
    const s = await scenario("profile");

    await ContentReportService.resolve(s.actor, s.reports[0].id, {
      outcome: "content_removed",
      removalReason: REASON,
    });

    expect(mockDeleteFromBlob).toHaveBeenCalledWith(
      `profiles/${s.owner.id}/1-me.jpg`,
    );
    expect(mockContentRemoved).toHaveBeenCalledWith({
      userId: s.owner.id,
      targetType: "profile",
      reason: REASON,
    });
  });

  it("sends the listing owner the review queue's rejection notice (Req 4.1)", async () => {
    const s = await scenario("listing");

    await ContentReportService.resolve(s.actor, s.reports[0].id, {
      outcome: "content_removed",
      removalReason: REASON,
    });

    expect(mockListingRejected).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: s.owner.id,
        ownerEmail: s.owner.email,
        listingId: s.targetId,
        listingName: "Pressure Washer",
        reason: REASON,
      }),
    );
  });

  it("sends the provider the service review's denial notice (Req 4.2)", async () => {
    const s = await scenario("service_listing");

    await ContentReportService.resolve(s.actor, s.reports[0].id, {
      outcome: "content_removed",
      removalReason: REASON,
    });

    expect(mockServiceRejected).toHaveBeenCalledWith(
      s.owner.id,
      expect.objectContaining({ id: s.targetId, title: "Lawn mowing" }),
      REASON,
    );
  });
});

describe("ContentReportService.resolve: content already gone (real DB)", () => {
  it.each([
    ["listing", (id: string) => db.delete(listings).where(eq(listings.id, id))],
    [
      "service_listing",
      (id: string) =>
        db.delete(serviceListings).where(eq(serviceListings.id, id)),
    ],
    [
      "need",
      (id: string) =>
        db
          .update(neighborhoodNeeds)
          .set({ deletedAt: new Date() })
          .where(eq(neighborhoodNeeds.id, id)),
    ],
    [
      "review",
      (id: string) => db.delete(blindReviews).where(eq(blindReviews.id, id)),
    ],
  ] as const)(
    "resolves a %s its owner already deleted, without a removal or a notice",
    async (targetType, deleteIt) => {
      const s = await scenario(targetType);
      await deleteIt(s.targetId);

      const result = await ContentReportService.resolve(
        s.actor,
        s.reports[0].id,
        { outcome: "content_removed", removalReason: REASON },
      );

      expect(result).toMatchObject({ contentRemoved: false });
      expect(result.resolvedReportIds).toHaveLength(2);
      for (const row of await reportsOn(s.targetId)) {
        expect(row).toMatchObject({
          status: "resolved",
          outcome: "content_removed",
        });
      }
      expect(mockListingRejected).not.toHaveBeenCalled();
      expect(mockServiceRejected).not.toHaveBeenCalled();
      expect(mockContentRemoved).not.toHaveBeenCalled();
      expect(await auditRowsFor(s.reports[0].id)).toHaveLength(1);
    },
  );

  it("resolves a listing an admin already rejected, without a second notice", async () => {
    const s = await scenario("listing");
    await db
      .update(listings)
      .set({ approvalStatus: "rejected" })
      .where(eq(listings.id, s.targetId));

    const result = await ContentReportService.resolve(
      s.actor,
      s.reports[0].id,
      { outcome: "content_removed", removalReason: REASON },
    );

    expect(result.contentRemoved).toBe(false);
    expect(mockListingRejected).not.toHaveBeenCalled();
  });
});

describe("ContentReportService.resolve: suspending an admin (real DB)", () => {
  async function adminOwnedScenario(isSuperAdmin: boolean) {
    const owner = await createUser({ userType: "admin" });
    const listing = await createListing(owner.id);
    const reports = await makeOpenReports(2, {
      targetType: "listing",
      targetId: listing.id,
      reportedUserId: owner.id,
    });
    const resolver = await createUser({
      userType: isSuperAdmin ? "superadmin" : "admin",
    });
    return {
      owner,
      listing,
      reports,
      actor: { id: resolver.id, isSuperAdmin },
    };
  }

  it("is a 403 for a non-superadmin, and rolls back the claim and the removal", async () => {
    const s = await adminOwnedScenario(false);

    await expect(
      ContentReportService.resolve(s.actor, s.reports[0].id, {
        outcome: "content_removed_and_user_suspended",
        removalReason: REASON,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    for (const row of await reportsOn(s.listing.id)) {
      expect(row.status).toBe("open");
    }
    expect(await TARGETS.listing.isRemoved(s.listing.id)).toBe(false);
    expect(await statusOf(s.owner.id)).toBe("active");
    expect(await auditRowsFor(s.reports[0].id)).toHaveLength(0);
    expect(mockListingRejected).not.toHaveBeenCalled();
  });

  it("lets a non-superadmin remove an admin's content without suspending them", async () => {
    const s = await adminOwnedScenario(false);

    const result = await ContentReportService.resolve(
      s.actor,
      s.reports[0].id,
      { outcome: "content_removed", removalReason: REASON },
    );

    expect(result.contentRemoved).toBe(true);
    expect(await statusOf(s.owner.id)).toBe("active");
  });

  it("lets a superadmin suspend an admin", async () => {
    const s = await adminOwnedScenario(true);

    await ContentReportService.resolve(s.actor, s.reports[0].id, {
      outcome: "user_suspended",
    });

    expect(await statusOf(s.owner.id)).toBe("suspended");
  });
});

describe("ContentReportService.resolve: two admins at once (real DB)", () => {
  it("lets exactly one resolve the target; the other gets REPORT_ALREADY_RESOLVED", async () => {
    const s = await scenario("listing");
    const other = await createUser({ userType: "admin" });

    const { results } = await raceTwo(
      () =>
        ContentReportService.resolve(s.actor, s.reports[0].id, {
          outcome: "content_removed_and_user_suspended",
          removalReason: REASON,
        }),
      () =>
        ContentReportService.resolve(
          { id: other.id, isSuperAdmin: false },
          s.reports[1].id,
          { outcome: "dismissed" },
        ),
    );

    const { fulfilled, rejected } = expectExactlyOneFulfilled(results);
    expect(rejected.reason).toBeInstanceOf(ReportAlreadyResolvedError);

    // Every report carries the winner's decision, and only the winner audited.
    const winner = fulfilled.value;
    for (const row of await reportsOn(s.targetId)) {
      expect(row.outcome).toBe(winner.outcome);
    }
    const audits = [
      ...(await auditRowsFor(s.reports[0].id)),
      ...(await auditRowsFor(s.reports[1].id)),
    ];
    expect(audits).toHaveLength(1);
  });

  it("is a 409 to resolve a report again, even with a newer report on the target open", async () => {
    const s = await scenario("need");
    await ContentReportService.resolve(s.actor, s.reports[0].id, {
      outcome: "dismissed",
    });
    const [newer] = await makeOpenReports(1, {
      targetType: "need",
      targetId: s.targetId,
      reportedUserId: s.owner.id,
    });

    await expect(
      ContentReportService.resolve(s.actor, s.reports[0].id, {
        outcome: "content_removed",
        removalReason: REASON,
      }),
    ).rejects.toBeInstanceOf(ReportAlreadyResolvedError);

    const [newerNow] = await db
      .select()
      .from(contentReports)
      .where(eq(contentReports.id, newer.id));
    expect(newerNow.status).toBe("open");
    expect(await TARGETS.need.isRemoved(s.targetId)).toBe(false);
  });
});
