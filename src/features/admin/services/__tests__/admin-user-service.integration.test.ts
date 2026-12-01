import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";

/**
 * `AdminUserService.setStatus` on a caller's transaction, against a REAL
 * Postgres (HOA-127 task 5.5). Report resolution suspends inside the same
 * transaction as its claim and removal, so every effect of a suspension (the
 * status, the revoked sessions, the deactivated push devices and the audit
 * row) must commit or roll back with it.
 */

import { db } from "@/db/db-e2e";
import { schema } from "@/db/schemas";
import { AdminUserService } from "../admin-user-service";
import { createUser } from "@/test/integration/factories";

const { user, session, pushSubscriptions, auditLogs } = schema;

class Rollback extends Error {}

async function suspendableUser() {
  const target = await createUser();
  await db.insert(session).values({
    id: `session-${target.id}`,
    token: `token-${target.id}`,
    userId: target.id,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  const token = `ExponentPushToken[${target.id}]`;
  await db
    .insert(pushSubscriptions)
    .values({ userId: target.id, endpoint: token, platform: "ios", token });
  const admin = await createUser({ userType: "admin" });
  return { target, actor: { id: admin.id, isSuperAdmin: false } };
}

async function stateOf(userId: string) {
  const [row] = await db
    .select({ status: user.status })
    .from(user)
    .where(eq(user.id, userId));
  const sessions = await db
    .select()
    .from(session)
    .where(eq(session.userId, userId));
  const activeDevices = await db
    .select()
    .from(pushSubscriptions)
    .where(
      and(
        eq(pushSubscriptions.userId, userId),
        eq(pushSubscriptions.isActive, true),
      ),
    );
  const audits = await db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.entityId, userId));
  return {
    status: row.status,
    sessions: sessions.length,
    activeDevices: activeDevices.length,
    audits: audits.length,
  };
}

describe("AdminUserService.setStatus on a transaction (real DB)", () => {
  it("applies the status, the revocations and the audit row when the transaction commits", async () => {
    const { target, actor } = await suspendableUser();

    const updated = await db.transaction((tx) =>
      AdminUserService.setStatus(actor, target.id, "suspended", { tx }),
    );

    expect(updated.status).toBe("suspended");
    expect(await stateOf(target.id)).toEqual({
      status: "suspended",
      sessions: 0,
      activeDevices: 0,
      audits: 1,
    });
  });

  it("leaves every effect undone when the transaction rolls back", async () => {
    const { target, actor } = await suspendableUser();

    await expect(
      db.transaction(async (tx) => {
        await AdminUserService.setStatus(actor, target.id, "suspended", {
          tx,
        });
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);

    expect(await stateOf(target.id)).toEqual({
      status: "active",
      sessions: 1,
      activeDevices: 1,
      audits: 0,
    });
  });
});
