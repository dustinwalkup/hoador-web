import { describe, it, expect, vi, beforeEach } from "vitest";
import { ForbiddenError } from "@/dal/errors";

const mockGetUserById = vi.fn();
const mockAdminUpdateUser = vi.fn();
const mockAuditCreate = vi.fn();
vi.mock("@/dal", () => ({
  userDAL: {
    getUserById: (...a: unknown[]) => mockGetUserById(...a),
    adminUpdateUser: (...a: unknown[]) => mockAdminUpdateUser(...a),
  },
  auditLogDAL: { create: (...a: unknown[]) => mockAuditCreate(...a) },
}));

import { AdminUserService } from "../admin-user-service";

const admin = { id: "admin-1", isSuperAdmin: false };
const superAdmin = { id: "super-1", isSuperAdmin: true };

describe("AdminUserService.setStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUserById.mockResolvedValue({
      id: "t-1",
      userType: "standard",
      status: "active",
    });
    mockAdminUpdateUser.mockResolvedValue({ id: "t-1", status: "suspended" });
    mockAuditCreate.mockResolvedValue(undefined);
  });

  it("updates the status and writes the audit row", async () => {
    const out = await AdminUserService.setStatus(admin, "t-1", "suspended");

    expect(out).toEqual({ id: "t-1", status: "suspended" });
    expect(mockAdminUpdateUser).toHaveBeenCalledWith("t-1", {
      status: "suspended",
    });
    expect(mockAuditCreate).toHaveBeenCalledWith({
      entityType: "user",
      entityId: "t-1",
      action: "admin.account_status_change",
      userId: "admin-1",
      metadata: {
        targetUserId: "t-1",
        previousStatus: "active",
        newStatus: "suspended",
      },
    });
  });

  it("skips the audit row when the status does not change", async () => {
    await AdminUserService.setStatus(admin, "t-1", "active");

    expect(mockAdminUpdateUser).toHaveBeenCalled();
    expect(mockAuditCreate).not.toHaveBeenCalled();
  });

  it.each(["admin", "superadmin"])(
    "refuses a non-superadmin acting on a %s and writes nothing",
    async (role) => {
      mockGetUserById.mockResolvedValue({
        id: "t-1",
        userType: role,
        status: "active",
      });

      await expect(
        AdminUserService.setStatus(admin, "t-1", "suspended"),
      ).rejects.toThrow(ForbiddenError);
      expect(mockAdminUpdateUser).not.toHaveBeenCalled();
      expect(mockAuditCreate).not.toHaveBeenCalled();
    },
  );

  it("lets a superadmin act on an admin", async () => {
    mockGetUserById.mockResolvedValue({
      id: "t-1",
      userType: "admin",
      status: "active",
    });

    await AdminUserService.setStatus(superAdmin, "t-1", "suspended");

    expect(mockAdminUpdateUser).toHaveBeenCalledWith("t-1", {
      status: "suspended",
    });
  });

  it("uses a pre-fetched target instead of reading it again", async () => {
    await AdminUserService.setStatus(admin, "t-1", "suspended", {
      existing: { userType: "standard", status: "active" },
    });

    expect(mockGetUserById).not.toHaveBeenCalled();
    expect(mockAuditCreate).toHaveBeenCalled();
  });

  // HOA-127 task 5.5: report resolution suspends inside its own transaction,
  // so the claim, the removal and the suspension commit or roll back together.
  it("runs the update and the audit row on the caller's transaction", async () => {
    const tx = { marker: "tx" } as never;

    await AdminUserService.setStatus(admin, "t-1", "suspended", { tx });

    expect(mockAdminUpdateUser).toHaveBeenCalledWith(
      "t-1",
      { status: "suspended" },
      tx,
    );
    expect(mockAuditCreate).toHaveBeenCalledWith(
      expect.objectContaining({ action: "admin.account_status_change" }),
      tx,
    );
  });

  it("refuses a non-superadmin on a transaction too, before writing", async () => {
    mockGetUserById.mockResolvedValue({
      id: "t-1",
      userType: "admin",
      status: "active",
    });

    await expect(
      AdminUserService.setStatus(admin, "t-1", "suspended", {
        tx: {} as never,
      }),
    ).rejects.toThrow(ForbiddenError);
    expect(mockAdminUpdateUser).not.toHaveBeenCalled();
  });
});
