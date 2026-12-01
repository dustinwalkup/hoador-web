import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  userBlocks,
  contentReports,
  contentReportTargetEnum,
  contentReportReasonEnum,
  contentReportStatusEnum,
  contentReportOutcomeEnum,
} from "@/db/schemas/safety.schema";
import { blindReviews } from "@/db/schemas/blind-reviews.schema";
import { notificationTypeEnum } from "@/db/schemas/_enums";
import { schema } from "@/db/schemas";

/**
 * Content safety schema (HOA-127, tasks 1.1 and 1.2). Pins the data model in
 * specs/content-safety/2-design.md § Data Models and the 0078 migration SQL.
 */

function fkOnDelete(
  table: Parameters<typeof getTableConfig>[0],
  column: string,
) {
  const fk = getTableConfig(table).foreignKeys.find((f) =>
    f.reference().columns.some((c) => c.name === column),
  );
  return fk?.onDelete;
}

function indexByName(
  table: Parameters<typeof getTableConfig>[0],
  name: string,
) {
  return getTableConfig(table).indexes.find((i) => i.config.name === name);
}

describe("user_blocks", () => {
  const config = getTableConfig(userBlocks);

  it("has a composite primary key on (blocker_id, blocked_id)", () => {
    expect(config.primaryKeys).toHaveLength(1);
    expect(config.primaryKeys[0].columns.map((c) => c.name)).toEqual([
      "blocker_id",
      "blocked_id",
    ]);
  });

  it("has the reverse index for who-blocked-me lookups", () => {
    const idx = indexByName(userBlocks, "user_blocks_blocked_blocker_idx");
    expect(idx).toBeDefined();
    expect(idx!.config.columns.map((c) => "name" in c && c.name)).toEqual([
      "blocked_id",
      "blocker_id",
    ]);
  });

  it("refuses a self-block with a check constraint", () => {
    expect(config.checks.map((c) => c.name)).toContain("user_blocks_not_self");
  });

  it("cascades both user FKs so the admin hard delete still works", () => {
    expect(fkOnDelete(userBlocks, "blocker_id")).toBe("cascade");
    expect(fkOnDelete(userBlocks, "blocked_id")).toBe("cascade");
    expect(userBlocks.blockerId.notNull).toBe(true);
    expect(userBlocks.blockedId.notNull).toBe(true);
  });
});

describe("content_reports enums", () => {
  it("target types", () => {
    expect(contentReportTargetEnum.enumName).toBe("content_report_target");
    expect(contentReportTargetEnum.enumValues).toEqual([
      "listing",
      "service_listing",
      "need",
      "review",
      "profile",
      "conversation",
    ]);
  });

  it("reasons", () => {
    expect(contentReportReasonEnum.enumName).toBe("content_report_reason");
    expect(contentReportReasonEnum.enumValues).toEqual([
      "spam_scam",
      "harassment_hate",
      "sexual_inappropriate",
      "dangerous_illegal",
      "fake_misleading",
      "other",
    ]);
  });

  it("statuses", () => {
    expect(contentReportStatusEnum.enumName).toBe("content_report_status");
    expect(contentReportStatusEnum.enumValues).toEqual(["open", "resolved"]);
  });

  it("outcomes", () => {
    expect(contentReportOutcomeEnum.enumName).toBe("content_report_outcome");
    expect(contentReportOutcomeEnum.enumValues).toEqual([
      "dismissed",
      "content_removed",
      "user_suspended",
      "content_removed_and_user_suspended",
    ]);
  });
});

describe("content_reports", () => {
  it("uses set null on every user FK so the admin hard delete never fails", () => {
    expect(fkOnDelete(contentReports, "reporter_id")).toBe("set null");
    expect(fkOnDelete(contentReports, "reported_user_id")).toBe("set null");
    expect(fkOnDelete(contentReports, "resolved_by")).toBe("set null");
    expect(contentReports.reporterId.notNull).toBe(false);
    expect(contentReports.reportedUserId.notNull).toBe(false);
  });

  it("requires the target, reason and snapshot; note and resolution are optional", () => {
    expect(contentReports.targetType.notNull).toBe(true);
    expect(contentReports.targetId.notNull).toBe(true);
    expect(contentReports.reason.notNull).toBe(true);
    expect(contentReports.snapshot.notNull).toBe(true);
    expect(contentReports.snapshot.getSQLType()).toBe("jsonb");
    expect(contentReports.note.notNull).toBe(false);
    expect(contentReports.outcome.notNull).toBe(false);
    expect(contentReports.removalReason.notNull).toBe(false);
    expect(contentReports.adminNote.notNull).toBe(false);
    expect(contentReports.resolvedAt.notNull).toBe(false);
  });

  it("stores the target id as text (uuid for content, user id for a profile)", () => {
    expect(contentReports.targetId.getSQLType()).toBe("text");
  });

  it("defaults status to open", () => {
    expect(contentReports.status.default).toBe("open");
    expect(contentReports.status.notNull).toBe(true);
  });

  it("has the queue, target, reporter and reported-user indexes", () => {
    const cols = (name: string) =>
      indexByName(contentReports, name)?.config.columns.map(
        (c) => "name" in c && c.name,
      );
    expect(cols("content_reports_status_created_idx")).toEqual([
      "status",
      "created_at",
    ]);
    expect(cols("content_reports_target_idx")).toEqual([
      "target_type",
      "target_id",
      "status",
    ]);
    expect(cols("content_reports_reporter_created_idx")).toEqual([
      "reporter_id",
      "created_at",
    ]);
    expect(cols("content_reports_reported_user_idx")).toEqual([
      "reported_user_id",
    ]);
  });

  it("dedupes open reports per reporter and target with a partial unique index (Req 1.8)", () => {
    const idx = indexByName(contentReports, "content_reports_open_dedupe_idx");
    expect(idx).toBeDefined();
    expect(idx!.config.unique).toBe(true);
    expect(idx!.config.columns.map((c) => "name" in c && c.name)).toEqual([
      "reporter_id",
      "target_type",
      "target_id",
    ]);
    expect(idx!.config.where).toBeDefined();
  });
});

describe("blind_reviews hide columns", () => {
  it("adds nullable hidden_at, hidden_by and hidden_reason", () => {
    expect(blindReviews.hiddenAt.name).toBe("hidden_at");
    expect(blindReviews.hiddenAt.notNull).toBe(false);
    expect(blindReviews.hiddenBy.name).toBe("hidden_by");
    expect(blindReviews.hiddenBy.notNull).toBe(false);
    expect(blindReviews.hiddenReason.name).toBe("hidden_reason");
    expect(blindReviews.hiddenReason.notNull).toBe(false);
  });

  it("sets hidden_by to null when the admin is hard-deleted", () => {
    expect(fkOnDelete(blindReviews, "hidden_by")).toBe("set null");
  });
});

describe("notification_type", () => {
  it("includes content_removed", () => {
    expect(notificationTypeEnum.enumValues).toContain("content_removed");
  });
});

describe("schema index", () => {
  it("exports the new tables and enums", () => {
    expect(schema.userBlocks).toBe(userBlocks);
    expect(schema.contentReports).toBe(contentReports);
    expect(schema.contentReportTargetEnum).toBe(contentReportTargetEnum);
  });
});

describe("0078_content_safety migration SQL", () => {
  const path = join(process.cwd(), "src/db/migrations/0078_content_safety.sql");
  const migrationSql = existsSync(path) ? readFileSync(path, "utf-8") : "";
  const count = (re: RegExp) => (migrationSql.match(re) ?? []).length;

  it("exists", () => {
    expect(existsSync(path)).toBe(true);
  });

  it("creates the four enum types", () => {
    expect(count(/CREATE TYPE/g)).toBe(4);
    for (const name of [
      "content_report_target",
      "content_report_reason",
      "content_report_status",
      "content_report_outcome",
    ]) {
      expect(migrationSql).toContain(`"public"."${name}"`);
    }
  });

  it("creates the two tables", () => {
    expect(count(/CREATE TABLE/g)).toBe(2);
    expect(migrationSql).toContain('CREATE TABLE "user_blocks"');
    expect(migrationSql).toContain('CREATE TABLE "content_reports"');
  });

  it("adds the three blind_reviews columns", () => {
    expect(count(/ALTER TABLE "blind_reviews" ADD COLUMN/g)).toBe(3);
  });

  it("adds content_removed to notification_type exactly once and never uses it", () => {
    expect(count(/ADD VALUE/g)).toBe(1);
    expect(migrationSql).toContain(
      `ALTER TYPE "public"."notification_type" ADD VALUE 'content_removed'`,
    );
    // A new enum value can't be used in the same transaction that adds it.
    // ('content_removed' also appears in content_report_outcome, a new type.)
    expect(migrationSql).not.toMatch(/INSERT INTO|DEFAULT 'content_removed'/);
  });

  it("builds the self-block check and the partial dedupe index", () => {
    expect(migrationSql).toContain('CONSTRAINT "user_blocks_not_self" CHECK');
    expect(migrationSql).toMatch(
      /CREATE UNIQUE INDEX "content_reports_open_dedupe_idx"[^;]*WHERE[^;]*'open'/,
    );
  });

  it("changes nothing destructive", () => {
    // Statement starts only: FK clauses legitimately say "ON UPDATE no action".
    expect(migrationSql).not.toMatch(
      /\bDROP\b|ALTER COLUMN|DELETE FROM|^UPDATE\b/m,
    );
  });
});
