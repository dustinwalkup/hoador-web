import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";

/**
 * Account deletion and the content-safety data, against a REAL Postgres
 * (HOA-127 task 3.8): anonymizing a user deletes every block they are part
 * of, on either side, and keeps every report filed by or against them,
 * still pointing at their (now anonymized) user row.
 *
 * Requirements: 10.1, 10.2
 */

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import { accountDeletionDAL, contentReportDAL } from "@/dal";
import { blockScenario, makeReport } from "@/test/integration/factories";

const { user, userBlocks, contentReports } = schema;

describe("anonymizeUser and content safety (real DB)", () => {
  // Req 10.1
  it("deletes every block the user is part of and leaves everyone else's", async () => {
    const s = await blockScenario();
    await s.setDirection("both");
    await db.insert(userBlocks).values([
      { blockerId: s.v.id, blockedId: s.x.id },
      { blockerId: s.x.id, blockedId: s.o.id },
    ]);

    await accountDeletionDAL.anonymizeUser(s.v.id);

    const rows = await db
      .select({
        blockerId: userBlocks.blockerId,
        blockedId: userBlocks.blockedId,
      })
      .from(userBlocks);
    expect(rows).toEqual([{ blockerId: s.x.id, blockedId: s.o.id }]);
  });

  // Req 10.2
  it("keeps reports by and against the user, pointing at the anonymized row", async () => {
    const s = await blockScenario();
    const byV = await makeReport({
      reporterId: s.v.id,
      reportedUserId: s.o.id,
      targetType: "profile",
      targetId: s.o.id,
    });
    const againstV = await makeReport({
      reporterId: s.x.id,
      reportedUserId: s.v.id,
      targetType: "profile",
      targetId: s.v.id,
    });

    await accountDeletionDAL.anonymizeUser(s.v.id);

    const reports = await db
      .select({
        id: contentReports.id,
        reporterId: contentReports.reporterId,
        reportedUserId: contentReports.reportedUserId,
        status: contentReports.status,
      })
      .from(contentReports);
    expect(reports).toHaveLength(2);
    expect(reports).toEqual(
      expect.arrayContaining([
        {
          id: byV.id,
          reporterId: s.v.id,
          reportedUserId: s.o.id,
          status: "open",
        },
        {
          id: againstV.id,
          reporterId: s.x.id,
          reportedUserId: s.v.id,
          status: "open",
        },
      ]),
    );

    const [vRow] = await db.select().from(user).where(eq(user.id, s.v.id));
    expect(vRow.name).toBe("Deleted User");
    expect(vRow.anonymizedAt).not.toBeNull();

    // The queue still resolves both to the anonymized user.
    expect(await contentReportDAL.getForAdmin(byV.id)).toMatchObject({
      reporter: { id: s.v.id, name: "Deleted User" },
    });
    expect(await contentReportDAL.getForAdmin(againstV.id)).toMatchObject({
      reportedUser: { id: s.v.id, name: "Deleted User" },
    });
    const queue = await contentReportDAL.listForAdmin({ status: "open" });
    expect(queue.items.map((item) => item.id)).toEqual(
      expect.arrayContaining([byV.id, againstV.id]),
    );
  });
});
