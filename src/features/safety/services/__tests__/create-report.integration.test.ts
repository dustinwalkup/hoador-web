import { describe, it, expect, vi, beforeEach } from "vitest";
import { eq } from "drizzle-orm";

/**
 * `ContentReportService.createReport` against a REAL Postgres (HOA-127 task
 * 4.3): the row it records, the snapshot outliving the content, the open
 * duplicate, the daily cap counted from the table, and the conversation
 * evidence window. The route's contract is in the route tests; the gates in
 * `report-targets.test.ts`.
 *
 * Requirements: 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.13
 */

// Support is emailed after the response; the email has its own tests.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn(),
}));

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import { NotFoundError, ReportLimitReachedError } from "@/dal/errors";
import { ContentReportService } from "../content-report-service";
import {
  blockScenario,
  createBlindReview,
  createListing,
  makeReport,
  suspend,
} from "@/test/integration/factories";

const { contentReports, listings, listingImages, conversations, messages } =
  schema;

const HOUR = 60 * 60 * 1000;

async function reportRows() {
  return db.select().from(contentReports);
}

/** V reports O's approved listing, which has two photos. */
async function listingScenario() {
  const s = await blockScenario();
  const listing = await createListing(s.o.id, {
    communityId: s.community.id,
    name: "Pressure Washer",
    description: "2000 PSI",
  });
  await db.insert(listingImages).values([
    {
      listingId: listing.id,
      imageUrl: "https://blob.example/1.jpg",
      blobPathname: "1.jpg",
      orderIndex: 0,
    },
    {
      listingId: listing.id,
      imageUrl: "https://blob.example/2.jpg",
      blobPathname: "2.jpg",
      orderIndex: 1,
    },
  ]);
  const report = (reporterId = s.v.id, over: Record<string, unknown> = {}) =>
    ContentReportService.createReport(reporterId, {
      targetType: "listing",
      targetId: listing.id,
      reason: "spam_scam",
      note: "Asks for payment off-app",
      ...over,
    });
  return { ...s, listing, report };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createReport (real DB)", () => {
  it("records the reporter, target, owner, reason, note, open status and time (Req 1.4)", async () => {
    const s = await listingScenario();
    const before = Date.now();

    const result = await s.report();

    expect(result).toEqual({
      reportId: expect.any(String),
      created: true,
      reportedUser: { id: s.o.id, name: "Owner User", isBlocked: false },
    });
    const [row] = await reportRows();
    expect(row).toMatchObject({
      id: result.reportId,
      reporterId: s.v.id,
      targetType: "listing",
      targetId: s.listing.id,
      reportedUserId: s.o.id,
      reason: "spam_scam",
      note: "Asks for payment off-app",
      status: "open",
      outcome: null,
    });
    expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it("keeps the snapshot after the owner edits and then deletes the listing (Req 1.5)", async () => {
    const s = await listingScenario();
    await s.report();

    await db
      .update(listings)
      .set({ name: "Something else", description: "Edited" })
      .where(eq(listings.id, s.listing.id));
    await db.delete(listings).where(eq(listings.id, s.listing.id));

    const [row] = await reportRows();
    expect(row.snapshot).toEqual({
      targetType: "listing",
      title: "Pressure Washer",
      description: "2000 PSI",
      imageUrls: ["https://blob.example/1.jpg", "https://blob.example/2.jpg"],
    });
  });

  it("returns the open report instead of a second one, and allows a new one once it is resolved (Req 1.8)", async () => {
    const s = await listingScenario();
    const first = await s.report();

    const again = await s.report(s.v.id, { reason: "fake_misleading" });

    expect(again).toMatchObject({ reportId: first.reportId, created: false });
    expect(await reportRows()).toHaveLength(1);

    await db
      .update(contentReports)
      .set({ status: "resolved", outcome: "dismissed" })
      .where(eq(contentReports.id, first.reportId));
    const later = await s.report();

    expect(later.created).toBe(true);
    expect(later.reportId).not.toBe(first.reportId);
  });

  // A conversation stays reportable across a block (the thread stays
  // readable, Req 7.4), so `isBlocked` can be true. It reports only the
  // reporter's own block, never one the other way.
  it.each([
    ["v_blocks_o", true],
    ["both", true],
    ["o_blocks_v", false],
  ] as const)(
    "with %s, says isBlocked %s for the reporter's conversation",
    async (direction, isBlocked) => {
      const s = await blockScenario();
      const [conversation] = await db
        .insert(conversations)
        .values({ user1Id: s.v.id, user2Id: s.o.id })
        .returning();
      await s.setDirection(direction);

      const result = await ContentReportService.createReport(s.v.id, {
        targetType: "conversation",
        targetId: conversation.id,
        reason: "harassment_hate",
      });

      expect(result.reportedUser).toEqual({
        id: s.o.id,
        name: "Owner User",
        isBlocked,
      });
    },
  );

  it.each(["v_blocks_o", "o_blocks_v"] as const)(
    "is not found for a listing when %s, and records nothing (Req 1.7)",
    async (direction) => {
      const s = await listingScenario();
      await s.setDirection(direction);

      await expect(s.report()).rejects.toThrow(NotFoundError);
      expect(await reportRows()).toEqual([]);
    },
  );

  it("is not found for a listing whose owner is suspended (Req 5.1)", async () => {
    const s = await listingScenario();
    await suspend(s.o.id);

    await expect(s.report()).rejects.toThrow(NotFoundError);
    expect(await reportRows()).toEqual([]);
  });

  describe("the daily cap (Req 1.9)", () => {
    it("refuses the 21st report in 24 hours and records nothing", async () => {
      const s = await listingScenario();
      for (let i = 0; i < 20; i++) {
        await makeReport({ reporterId: s.v.id });
      }

      await expect(s.report()).rejects.toThrow(ReportLimitReachedError);
      expect(await reportRows()).toHaveLength(20);
    });

    it("doesn't count reports older than 24 hours", async () => {
      const s = await listingScenario();
      for (let i = 0; i < 19; i++) {
        await makeReport({ reporterId: s.v.id });
      }
      await makeReport({
        reporterId: s.v.id,
        createdAt: new Date(Date.now() - 25 * HOUR),
      });

      const result = await s.report();

      expect(result.created).toBe(true);
    });
  });

  it("stores the newest 50 messages of a conversation, oldest first (Req 1.6)", async () => {
    const s = await blockScenario();
    const [conversation] = await db
      .insert(conversations)
      .values({ user1Id: s.v.id, user2Id: s.o.id })
      .returning();
    const start = Date.now() - 2 * HOUR;
    await db.insert(messages).values(
      Array.from({ length: 51 }, (_, i) => ({
        conversationId: conversation.id,
        senderId: i % 2 === 0 ? s.o.id : s.v.id,
        content: `message ${i}`,
        createdAt: new Date(start + i * 60_000),
      })),
    );

    const result = await ContentReportService.createReport(s.v.id, {
      targetType: "conversation",
      targetId: conversation.id,
      reason: "harassment_hate",
    });

    expect(result.reportedUser.id).toBe(s.o.id);
    const [row] = await reportRows();
    const stored = row.snapshot as {
      messages: { senderId: string; content: string; createdAt: string }[];
    };
    expect(stored.messages).toHaveLength(50);
    expect(stored.messages[0]).toEqual({
      senderId: s.v.id,
      content: "message 1",
      createdAt: new Date(start + 60_000).toISOString(),
    });
    expect(stored.messages[49]).toMatchObject({
      senderId: s.o.id,
      content: "message 50",
    });
  });

  it("is not found for someone outside the conversation (Req 1.6)", async () => {
    const s = await blockScenario();
    const [conversation] = await db
      .insert(conversations)
      .values({ user1Id: s.v.id, user2Id: s.o.id })
      .returning();

    await expect(
      ContentReportService.createReport(s.x.id, {
        targetType: "conversation",
        targetId: conversation.id,
        reason: "harassment_hate",
      }),
    ).rejects.toThrow(NotFoundError);
  });

  it("accepts a report on a released review about the reporter, against its author (Req 1.13)", async () => {
    const s = await blockScenario();
    const review = await createBlindReview({
      reviewerId: s.o.id,
      revieweeId: s.v.id,
      rating: 1,
      comment: "Terrible",
    });

    const result = await ContentReportService.createReport(s.v.id, {
      targetType: "review",
      targetId: review.id,
      reason: "harassment_hate",
    });

    expect(result.reportedUser.id).toBe(s.o.id);
    const [row] = await reportRows();
    expect(row.snapshot).toEqual({
      targetType: "review",
      rating: 1,
      comment: "Terrible",
      revieweeId: s.v.id,
    });
  });

  it("is not found for a review that is not released yet", async () => {
    const s = await blockScenario();
    const review = await createBlindReview({
      reviewerId: s.o.id,
      revieweeId: s.v.id,
      releasedAt: null,
    });

    await expect(
      ContentReportService.createReport(s.v.id, {
        targetType: "review",
        targetId: review.id,
        reason: "harassment_hate",
      }),
    ).rejects.toThrow(NotFoundError);
  });

  it("records a profile report with the profile's name, bio and photo", async () => {
    const s = await blockScenario();
    await db
      .update(schema.user)
      .set({
        bio: "Hello there",
        profileImageUrl: "https://blob.example/o.jpg",
      })
      .where(eq(schema.user.id, s.o.id));

    await ContentReportService.createReport(s.v.id, {
      targetType: "profile",
      targetId: s.o.id,
      reason: "fake_misleading",
    });

    const [row] = await reportRows();
    expect(row).toMatchObject({ targetId: s.o.id, reportedUserId: s.o.id });
    expect(row.snapshot).toEqual({
      targetType: "profile",
      name: "Owner User",
      bio: "Hello there",
      photoUrl: "https://blob.example/o.jpg",
    });
  });
});
