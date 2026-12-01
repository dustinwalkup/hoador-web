import { userDAL, auditLogDAL } from "@/dal";
import { ForbiddenError } from "@/dal/errors";
import type { DbTransaction } from "@/dal/transaction";
import type { UserStatus, UserType } from "@/dal/types";

const PRIVILEGED_USER_TYPES: readonly UserType[] = ["admin", "superadmin"];

export interface AdminActor {
  id: string;
  isSuperAdmin: boolean;
}

/**
 * Admin account operations shared by the user PATCH route, bulk actions and
 * report resolution.
 */
export const AdminUserService = {
  /**
   * Change an account's status. Only a superadmin may touch an admin or
   * superadmin account (SEC-06). Session revocation and push deactivation for
   * suspended/inactive accounts happen inside `userDAL.adminUpdateUser`.
   * Writes an `admin.account_status_change` audit row when the status changes.
   *
   * `options.existing` lets a caller that already read the target avoid a
   * second read.
   *
   * `options.tx` runs every write (the status, the revocations and the audit
   * row) inside the caller's transaction, so report resolution commits or
   * rolls back the suspension together with its claim and removal (HOA-127).
   * The superadmin rule is checked before anything is written.
   */
  async setStatus(
    actor: AdminActor,
    targetId: string,
    status: UserStatus,
    options?: {
      existing?: { userType: string; status?: string };
      tx?: DbTransaction;
    },
  ) {
    const existing = options?.existing ?? (await userDAL.getUserById(targetId));

    if (
      !actor.isSuperAdmin &&
      PRIVILEGED_USER_TYPES.includes(existing.userType as UserType)
    ) {
      throw new ForbiddenError(
        "Only superadmin can modify an admin or superadmin account",
      );
    }

    // `tx` is passed only when there is one, so the calls without a
    // transaction keep the exact shape the user routes have always made.
    const tx = options?.tx;
    const updated = tx
      ? await userDAL.adminUpdateUser(targetId, { status }, tx)
      : await userDAL.adminUpdateUser(targetId, { status });

    if (existing.status !== undefined && existing.status !== status) {
      const entry = {
        entityType: "user",
        entityId: targetId,
        action: "admin.account_status_change",
        userId: actor.id,
        metadata: {
          targetUserId: targetId,
          previousStatus: existing.status,
          newStatus: status,
        },
      };
      await (tx ? auditLogDAL.create(entry, tx) : auditLogDAL.create(entry));
    }

    return updated;
  },
};
