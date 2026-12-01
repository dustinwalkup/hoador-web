import { userDAL, auditLogDAL } from "@/dal";
import { ForbiddenError } from "@/dal/errors";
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
   */
  async setStatus(
    actor: AdminActor,
    targetId: string,
    status: UserStatus,
    options?: { existing?: { userType: string; status?: string } },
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

    const updated = await userDAL.adminUpdateUser(targetId, { status });

    if (existing.status !== undefined && existing.status !== status) {
      await auditLogDAL.create({
        entityType: "user",
        entityId: targetId,
        action: "admin.account_status_change",
        userId: actor.id,
        metadata: {
          targetUserId: targetId,
          previousStatus: existing.status,
          newStatus: status,
        },
      });
    }

    return updated;
  },
};
