import {
  pgEnum,
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  primaryKey,
  index,
  uniqueIndex,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

import type { ReportSnapshot } from "@/features/safety/types";
import { user } from "./user.schema";

/**
 * Content safety (HOA-127): user blocks and content reports.
 * See specs/content-safety/2-design.md § Data Models.
 */

/**
 * One row per (blocker, blocked) pair. The primary key serves "who did I
 * block" and the first half of `notBlockedWith`; the reverse index serves
 * "who blocked me" and the second half. Both FKs cascade so the admin hard
 * delete (which relies on cascades) keeps working.
 */
export const userBlocks = pgTable(
  "user_blocks",
  {
    blockerId: text("blocker_id")
      .references(() => user.id, { onDelete: "cascade" })
      .notNull(),
    blockedId: text("blocked_id")
      .references(() => user.id, { onDelete: "cascade" })
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.blockerId, table.blockedId] }),
    index("user_blocks_blocked_blocker_idx").on(
      table.blockedId,
      table.blockerId,
    ),
    check(
      "user_blocks_not_self",
      sql`${table.blockerId} <> ${table.blockedId}`,
    ),
  ],
);

export const contentReportTargetEnum = pgEnum("content_report_target", [
  "listing",
  "service_listing",
  "need",
  "review",
  "profile",
  "conversation",
]);

export const contentReportReasonEnum = pgEnum("content_report_reason", [
  "spam_scam",
  "harassment_hate",
  "sexual_inappropriate",
  "dangerous_illegal",
  "fake_misleading",
  "other",
]);

export const contentReportStatusEnum = pgEnum("content_report_status", [
  "open",
  "resolved",
]);

export const contentReportOutcomeEnum = pgEnum("content_report_outcome", [
  "dismissed",
  "content_removed",
  "user_suspended",
  "content_removed_and_user_suspended",
]);

/**
 * User reports of objectionable content. User FKs use `set null` so the
 * admin hard delete never fails on report rows; normal account deletion
 * anonymizes the user row and keeps every link (Req 10.2).
 */
export const contentReports = pgTable(
  "content_reports",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    reporterId: text("reporter_id").references(() => user.id, {
      onDelete: "set null",
    }),
    targetType: contentReportTargetEnum("target_type").notNull(),
    // uuid for content, user id (text) for a profile
    targetId: text("target_id").notNull(),
    reportedUserId: text("reported_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    reason: contentReportReasonEnum("reason").notNull(),
    note: text("note"), // <= 1,000 characters, enforced in Zod
    snapshot: jsonb("snapshot").$type<ReportSnapshot>().notNull(),
    status: contentReportStatusEnum("status").default("open").notNull(),
    outcome: contentReportOutcomeEnum("outcome"),
    removalReason: text("removal_reason"), // shown to the owner
    adminNote: text("admin_note"), // internal
    resolvedBy: text("resolved_by").references(() => user.id, {
      onDelete: "set null",
    }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("content_reports_status_created_idx").on(
      table.status,
      table.createdAt,
    ),
    index("content_reports_target_idx").on(
      table.targetType,
      table.targetId,
      table.status,
    ),
    index("content_reports_reporter_created_idx").on(
      table.reporterId,
      table.createdAt,
    ),
    index("content_reports_reported_user_idx").on(table.reportedUserId),
    // Req 1.8: one open report per reporter and target, guaranteed by the DB.
    uniqueIndex("content_reports_open_dedupe_idx")
      .on(table.reporterId, table.targetType, table.targetId)
      .where(sql`${table.status} = 'open'`),
  ],
);

export type UserBlockRow = typeof userBlocks.$inferSelect;
export type ContentReportRow = typeof contentReports.$inferSelect;
export type NewContentReport = typeof contentReports.$inferInsert;
