import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import { contentReportDAL as dal } from "@/dal";
import type { NewReportInput } from "@/dal/content-report.dal";
import {
  createUser,
  makeOpenReports,
  makeReport,
} from "@/test/integration/factories";
import { raceTwo } from "@/test/integration/run-concurrently";

/**
 * HOA-127 task 4.1 against a REAL Postgres. The duplicate guard is a partial
 * unique index that `ON CONFLICT` has to infer, and the claim is a conditional
 * UPDATE; a mocked `db` would pass whatever SQL we wrote.
 */

const { contentReports } = schema;

const HOUR = 60 * 60 * 1000;

function reportInput(overrides: Partial<NewReportInput> = {}): NewReportInput {
  return {
    reporterId: "set-by-test",
    targetType: "listing",
    targetId: randomUUID(),
    reportedUserId: null,
    reason: "spam_scam",
    note: null,
    snapshot: {
      targetType: "listing",
      title: "Pressure washer",
      description: "Barely used",
      imageUrls: ["https://example.test/a.jpg"],
    },
    ...overrides,
  };
}

async function rowsOnTarget(targetId: string) {
  return db
    .select()
    .from(contentReports)
    .where(eq(contentReports.targetId, targetId));
}

async function resolve(reportId: string) {
  await db
    .update(contentReports)
    .set({ status: "resolved", outcome: "dismissed", resolvedAt: new Date() })
    .where(eq(contentReports.id, reportId));
}

describe("ContentReportDAL.insertIfNoOpenDuplicate (real DB)", () => {
  it("records a new report with every field (Req 1.4)", async () => {
    const reporter = await createUser();
    const owner = await createUser();
    const input = reportInput({
      reporterId: reporter.id,
      reportedUserId: owner.id,
      reason: "other",
      note: "Looks like a scam",
    });

    const { report, created } = await dal.insertIfNoOpenDuplicate(input);

    expect(created).toBe(true);
    expect(report).toMatchObject({
      reporterId: reporter.id,
      targetType: "listing",
      targetId: input.targetId,
      reportedUserId: owner.id,
      reason: "other",
      note: "Looks like a scam",
      snapshot: input.snapshot,
      status: "open",
      outcome: null,
      resolvedAt: null,
    });
    expect(report.createdAt).toBeInstanceOf(Date);
  });

  it("returns the existing open report for a duplicate and inserts nothing (Req 1.8)", async () => {
    const reporter = await createUser();
    const input = reportInput({ reporterId: reporter.id });
    const first = await dal.insertIfNoOpenDuplicate(input);

    const second = await dal.insertIfNoOpenDuplicate({
      ...input,
      reason: "harassment_hate",
      note: "again",
    });

    expect(second.created).toBe(false);
    expect(second.report.id).toBe(first.report.id);
    expect(second.report.reason).toBe("spam_scam");
    expect(await rowsOnTarget(input.targetId)).toHaveLength(1);
  });

  it("returns the open report, not an earlier resolved one, for a duplicate", async () => {
    const reporter = await createUser();
    const input = reportInput({ reporterId: reporter.id });
    const resolved = await dal.insertIfNoOpenDuplicate(input);
    await resolve(resolved.report.id);
    const open = await dal.insertIfNoOpenDuplicate(input);

    const duplicate = await dal.insertIfNoOpenDuplicate(input);

    expect(duplicate).toMatchObject({
      created: false,
      report: { id: open.report.id, status: "open" },
    });
  });

  it("lets a different reporter report the same target", async () => {
    const [a, b] = [await createUser(), await createUser()];
    const input = reportInput({ reporterId: a.id });
    await dal.insertIfNoOpenDuplicate(input);

    const second = await dal.insertIfNoOpenDuplicate({
      ...input,
      reporterId: b.id,
    });

    expect(second.created).toBe(true);
    expect(await rowsOnTarget(input.targetId)).toHaveLength(2);
  });

  it("treats the same id under another target type as a different target", async () => {
    const reporter = await createUser();
    const input = reportInput({ reporterId: reporter.id });
    await dal.insertIfNoOpenDuplicate(input);

    const second = await dal.insertIfNoOpenDuplicate({
      ...input,
      targetType: "need",
      snapshot: { targetType: "need", title: "t", description: "d" },
    });

    expect(second.created).toBe(true);
  });

  it("allows a new report once the earlier one is resolved", async () => {
    const reporter = await createUser();
    const input = reportInput({ reporterId: reporter.id });
    const first = await dal.insertIfNoOpenDuplicate(input);
    await resolve(first.report.id);

    const second = await dal.insertIfNoOpenDuplicate(input);

    expect(second.created).toBe(true);
    expect(second.report.id).not.toBe(first.report.id);
    const rows = await rowsOnTarget(input.targetId);
    expect(rows.map((r) => r.status).sort()).toEqual(["open", "resolved"]);
  });

  it("creates exactly one row when the same report races itself", async () => {
    const reporter = await createUser();
    const input = reportInput({ reporterId: reporter.id });

    const { results } = await raceTwo(
      () => dal.insertIfNoOpenDuplicate(input),
      () => dal.insertIfNoOpenDuplicate(input),
    );

    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    const values = results.map(
      (r) =>
        (
          r as PromiseFulfilledResult<
            Awaited<ReturnType<typeof dal.insertIfNoOpenDuplicate>>
          >
        ).value,
    );
    expect(values.filter((v) => v.created)).toHaveLength(1);
    expect(new Set(values.map((v) => v.report.id)).size).toBe(1);
    expect(await rowsOnTarget(input.targetId)).toHaveLength(1);
  });

  it("is backed by the partial unique index itself, not only the DAL", async () => {
    const report = await makeReport();

    await expect(
      makeReport({
        reporterId: report.reporterId,
        targetType: report.targetType,
        targetId: report.targetId,
      }),
    ).rejects.toMatchObject({ cause: { code: "23505" } });
    // A resolved row on the same key is not covered by the index.
    await expect(
      makeReport({
        reporterId: report.reporterId,
        targetType: report.targetType,
        targetId: report.targetId,
        status: "resolved",
      }),
    ).resolves.toMatchObject({ status: "resolved" });
  });
});

describe("ContentReportDAL counts (real DB)", () => {
  it("countByReporterSince counts only this reporter's reports since the cutoff", async () => {
    const reporter = await createUser();
    const other = await createUser();
    const now = Date.now();
    await makeReport({ reporterId: reporter.id });
    await makeReport({
      reporterId: reporter.id,
      status: "resolved",
      createdAt: new Date(now - 2 * HOUR),
    });
    await makeReport({
      reporterId: reporter.id,
      createdAt: new Date(now - 25 * HOUR),
    });
    await makeReport({ reporterId: other.id });

    const count = await dal.countByReporterSince(
      reporter.id,
      new Date(now - 24 * HOUR),
    );

    expect(count).toBe(2);
  });

  it("countOpen returns the open count and the oldest open createdAt", async () => {
    const oldest = new Date(Date.now() - 30 * HOUR);
    await makeReport({ createdAt: new Date(Date.now() - 2 * HOUR) });
    await makeReport({ createdAt: oldest });
    await makeReport({
      status: "resolved",
      createdAt: new Date(Date.now() - 90 * HOUR),
    });

    const result = await dal.countOpen();

    expect(result.count).toBe(2);
    expect(result.oldestCreatedAt?.getTime()).toBe(oldest.getTime());
  });

  it("countOpen is zero with no oldest date when nothing is open", async () => {
    await makeReport({ status: "resolved" });

    await expect(dal.countOpen()).resolves.toEqual({
      count: 0,
      oldestCreatedAt: null,
    });
  });

  it("countAgainstUser and countByReporter count every report, any status", async () => {
    const reporter = await createUser();
    const owner = await createUser();
    await makeReport({ reporterId: reporter.id, reportedUserId: owner.id });
    await makeReport({
      reporterId: reporter.id,
      reportedUserId: owner.id,
      status: "resolved",
    });
    await makeReport({ reportedUserId: owner.id });
    await makeReport({ reporterId: reporter.id });
    await makeReport();

    expect(await dal.countAgainstUser(owner.id)).toBe(3);
    expect(await dal.countByReporter(reporter.id)).toBe(3);
  });
});

describe("ContentReportDAL.listForAdmin (real DB)", () => {
  /** Four reports with distinct ages: two open, two resolved, two types. */
  async function seed() {
    const t = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR);
    const openNew = await makeReport({ createdAt: t(1) });
    const openOld = await makeReport({ targetType: "need", createdAt: t(5) });
    const resolvedNew = await makeReport({
      status: "resolved",
      createdAt: t(2),
    });
    const resolvedOld = await makeReport({
      targetType: "need",
      status: "resolved",
      createdAt: t(9),
    });
    return { openNew, openOld, resolvedNew, resolvedOld };
  }

  it("lists open reports first, each group oldest first", async () => {
    const s = await seed();

    const { items, nextCursor } = await dal.listForAdmin({});

    expect(items.map((i) => i.id)).toEqual([
      s.openOld.id,
      s.openNew.id,
      s.resolvedOld.id,
      s.resolvedNew.id,
    ]);
    expect(nextCursor).toBeNull();
  });

  it("filters by status", async () => {
    const s = await seed();

    const open = await dal.listForAdmin({ status: "open" });
    const resolved = await dal.listForAdmin({ status: "resolved" });

    expect(open.items.map((i) => i.id)).toEqual([s.openOld.id, s.openNew.id]);
    expect(resolved.items.map((i) => i.id)).toEqual([
      s.resolvedOld.id,
      s.resolvedNew.id,
    ]);
  });

  it("filters by target type", async () => {
    const s = await seed();

    const { items } = await dal.listForAdmin({ targetType: "need" });

    expect(items.map((i) => i.id)).toEqual([s.openOld.id, s.resolvedOld.id]);
  });

  it("returns the list fields and the open-report count on each target", async () => {
    const owner = await createUser();
    const targetId = randomUUID();
    const [first] = await makeOpenReports(3, {
      targetType: "listing",
      targetId,
      reportedUserId: owner.id,
    });
    const resolvedOnSame = await makeReport({
      targetId,
      status: "resolved",
      outcome: "dismissed",
    });
    const elsewhere = await makeReport();

    const { items } = await dal.listForAdmin({});
    const byId = new Map(items.map((i) => [i.id, i]));

    expect(byId.get(first.id)).toEqual({
      id: first.id,
      targetType: "listing",
      targetId,
      reason: "spam_scam",
      status: "open",
      outcome: null,
      reporterId: first.reporterId,
      reportedUserId: owner.id,
      createdAt: first.createdAt,
      resolvedAt: null,
      openReportsOnTarget: 3,
    });
    expect(byId.get(resolvedOnSame.id)?.openReportsOnTarget).toBe(3);
    expect(byId.get(elsewhere.id)?.openReportsOnTarget).toBe(1);
  });

  it("pages with a cursor without gaps or repeats", async () => {
    const s = await seed();
    const extra = await makeReport({
      status: "resolved",
      createdAt: new Date(Date.now() - 0.5 * HOUR),
    });

    const p1 = await dal.listForAdmin({ limit: 2 });
    const p2 = await dal.listForAdmin({ limit: 2, cursor: p1.nextCursor! });
    const p3 = await dal.listForAdmin({ limit: 2, cursor: p2.nextCursor! });

    expect(p1.items.map((i) => i.id)).toEqual([s.openOld.id, s.openNew.id]);
    expect(p2.items.map((i) => i.id)).toEqual([
      s.resolvedOld.id,
      s.resolvedNew.id,
    ]);
    expect(p3.items.map((i) => i.id)).toEqual([extra.id]);
    expect(p3.nextCursor).toBeNull();
  });

  it("orders reports created in the same instant by id, so paging is stable", async () => {
    const at = new Date(Date.now() - HOUR);
    const rows = await Promise.all(
      Array.from({ length: 3 }, () => makeReport({ createdAt: at })),
    );
    const expected = rows.map((r) => r.id).sort();

    const p1 = await dal.listForAdmin({ limit: 2 });
    const p2 = await dal.listForAdmin({ limit: 2, cursor: p1.nextCursor! });

    expect([...p1.items, ...p2.items].map((i) => i.id)).toEqual(expected);
  });
});

describe("ContentReportDAL.getForAdmin (real DB)", () => {
  it("returns null for an unknown report", async () => {
    await expect(dal.getForAdmin(randomUUID())).resolves.toBeNull();
  });

  it("returns the report, the other reports on the target, and both users with counts", async () => {
    const reporter = await createUser({ name: "Rita Reporter" });
    const owner = await createUser({
      name: "Oscar Owner",
      status: "suspended",
      userType: "admin",
    });
    const targetId = randomUUID();
    const earlier = await makeReport({
      targetId,
      reportedUserId: owner.id,
      status: "resolved",
      outcome: "dismissed",
      note: "first",
      createdAt: new Date(Date.now() - 5 * HOUR),
    });
    const report = await makeReport({
      targetId,
      reporterId: reporter.id,
      reportedUserId: owner.id,
      reason: "other",
      note: "this one",
    });
    const later = await makeReport({
      targetId,
      reportedUserId: owner.id,
      note: "another",
    });
    await makeReport({ reporterId: reporter.id }); // a second report filed
    await makeReport({ targetType: "need", targetId }); // same id, other type

    const detail = await dal.getForAdmin(report.id);

    expect(detail?.report).toEqual(report);
    expect(detail?.otherReports.map((r) => r.id)).toEqual([
      earlier.id,
      later.id,
    ]);
    expect(detail?.otherReports[0]).toMatchObject({
      note: "first",
      reason: "spam_scam",
      status: "resolved",
      outcome: "dismissed",
    });
    expect(detail?.otherReports[0]).not.toHaveProperty("snapshot");
    expect(detail?.reporter).toEqual({
      id: reporter.id,
      name: "Rita Reporter",
      reportsFiled: 2,
    });
    expect(detail?.reportedUser).toEqual({
      id: owner.id,
      name: "Oscar Owner",
      status: "suspended",
      userType: "admin",
      reportsAgainst: 3,
    });
  });

  it("returns null users when the reporter or reported user is gone", async () => {
    const report = await makeReport({ reporterId: null });

    const detail = await dal.getForAdmin(report.id);

    expect(detail?.reporter).toBeNull();
    expect(detail?.reportedUser).toBeNull();
  });
});

describe("ContentReportDAL.claimOpenForTarget (real DB)", () => {
  async function setup() {
    const admin = await createUser({ userType: "admin" });
    const targetId = randomUUID();
    const open = await makeOpenReports(2, { targetType: "review", targetId });
    const alreadyResolved = await makeReport({
      targetType: "review",
      targetId,
      status: "resolved",
      outcome: "dismissed",
      adminNote: "earlier decision",
    });
    const otherTarget = await makeReport({ targetType: "review" });
    const sameIdOtherType = await makeReport({ targetType: "need", targetId });
    return {
      admin,
      targetId,
      open,
      alreadyResolved,
      otherTarget,
      sameIdOtherType,
    };
  }

  const byId = async (id: string) =>
    (
      await db.select().from(contentReports).where(eq(contentReports.id, id))
    )[0];

  it("resolves every open report on the target and nothing else (Req 3.6)", async () => {
    const s = await setup();

    const claimed = await db.transaction((tx) =>
      dal.claimOpenForTarget(
        "review",
        s.targetId,
        {
          outcome: "content_removed",
          resolvedBy: s.admin.id,
          removalReason: "Breaks the review rules",
          adminNote: "internal",
        },
        tx,
      ),
    );

    expect(claimed.sort()).toEqual(s.open.map((r) => r.id).sort());
    for (const r of s.open) {
      expect(await byId(r.id)).toMatchObject({
        status: "resolved",
        outcome: "content_removed",
        removalReason: "Breaks the review rules",
        adminNote: "internal",
        resolvedBy: s.admin.id,
        resolvedAt: expect.any(Date),
      });
    }
    expect(await byId(s.alreadyResolved.id)).toEqual(s.alreadyResolved);
    expect(await byId(s.otherTarget.id)).toEqual(s.otherTarget);
    expect(await byId(s.sameIdOtherType.id)).toEqual(s.sameIdOtherType);
  });

  it("claims nothing the second time", async () => {
    const s = await setup();
    const resolution = {
      outcome: "dismissed" as const,
      resolvedBy: s.admin.id,
    };
    await db.transaction((tx) =>
      dal.claimOpenForTarget("review", s.targetId, resolution, tx),
    );

    const again = await db.transaction((tx) =>
      dal.claimOpenForTarget("review", s.targetId, resolution, tx),
    );

    expect(again).toEqual([]);
  });

  it("is undone when the caller's transaction rolls back", async () => {
    const s = await setup();

    await expect(
      db.transaction(async (tx) => {
        await dal.claimOpenForTarget(
          "review",
          s.targetId,
          { outcome: "dismissed", resolvedBy: s.admin.id },
          tx,
        );
        throw new Error("later step failed");
      }),
    ).rejects.toThrow("later step failed");

    const stillOpen = await db
      .select()
      .from(contentReports)
      .where(
        and(
          eq(contentReports.targetId, s.targetId),
          eq(contentReports.status, "open"),
        ),
      );
    expect(stillOpen).toHaveLength(3); // the two reviews + the need
  });

  it("gives one winner when two admins resolve the same target at once", async () => {
    const s = await setup();
    const claim = () =>
      db.transaction((tx) =>
        dal.claimOpenForTarget(
          "review",
          s.targetId,
          { outcome: "dismissed", resolvedBy: s.admin.id },
          tx,
        ),
      );

    const { results } = await raceTwo(claim, claim);

    const claimedCounts = results.map((r) =>
      r.status === "fulfilled" ? r.value.length : -1,
    );
    expect(claimedCounts.sort()).toEqual([0, 2]);
  });
});
