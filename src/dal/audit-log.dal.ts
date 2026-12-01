import { and, eq, sql } from "drizzle-orm";
import { auditLogs } from "@/db/schemas/audit-logs.schema";
import type { AuditLogRow } from "@/db/schemas/audit-logs.schema";
import { BaseDAL } from "./base";
import type { DbTransaction } from "./transaction";

/**
 * Input for creating an audit log entry. All fields except entityType, entityId,
 * and action are optional (LOG-AUD-002, LOG-AUD-020).
 */
export interface CreateAuditLogInput {
  entityType: string;
  entityId: string;
  action: string;
  userId?: string | null;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/**
 * Append-only DAL for audit_logs. No update or delete methods (LOG-RET-003).
 * Reads are allowed; a row, once written, is a durable fact other code can
 * check for.
 */
export class AuditLogDAL extends BaseDAL {
  /**
   * Inserts one audit log row. Used by rental, payment, dispute, admin, and
   * webhook flows to record business-critical events.
   *
   * @param entry - entityType, entityId, action required; userId, metadata, ipAddress, userAgent optional
   * @param tx - write inside a caller's transaction, so the row commits (or
   *   rolls back) with the change it records (report resolution, HOA-127)
   * @returns The inserted row
   */
  async create(
    entry: CreateAuditLogInput,
    tx?: DbTransaction,
  ): Promise<AuditLogRow> {
    try {
      const [inserted] = await (tx ?? this.db)
        .insert(auditLogs)
        .values({
          entityType: entry.entityType,
          entityId: entry.entityId,
          action: entry.action,
          userId: entry.userId ?? null,
          metadata: entry.metadata ?? null,
          ipAddress: entry.ipAddress ?? null,
          userAgent: entry.userAgent ?? null,
        })
        .returning();

      if (!inserted) {
        throw new Error("Audit log insert returned no row");
      }

      return inserted;
    } catch (error) {
      this.handleError(error, "create audit log");
    }
  }

  /**
   * Whether a row exists for this entity and action whose metadata CONTAINS
   * `metadata` (jsonb `@>`: every given key with that value).
   *
   * Used as a once-only marker by jobs that must not repeat an effect, such
   * as the evidence-deadline reminder (P-E13-9), which records the deadline it
   * reminded about. Served by the `(entity_type, entity_id)` index.
   */
  async exists(filter: {
    entityType: string;
    entityId: string;
    action: string;
    metadata?: Record<string, unknown>;
  }): Promise<boolean> {
    try {
      const rows = await this.db
        .select({ id: auditLogs.id })
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.entityType, filter.entityType),
            eq(auditLogs.entityId, filter.entityId),
            eq(auditLogs.action, filter.action),
            filter.metadata
              ? sql`${auditLogs.metadata} @> ${JSON.stringify(filter.metadata)}::jsonb`
              : undefined,
          ),
        )
        .limit(1);
      return rows.length > 0;
    } catch (error) {
      this.handleError(error, "audit log exists");
    }
  }
}
