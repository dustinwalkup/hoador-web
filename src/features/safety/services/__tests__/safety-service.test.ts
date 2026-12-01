import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  CannotBlockSelfError,
  MessagingUnavailableError,
  NotFoundError,
} from "@/dal/errors";
import {
  SHARED_ACTIVE_BOOKING_STATUSES,
  SHARED_ACTIVE_RENTAL_STATUSES,
} from "@/dal/user-block.dal";
import {
  BLOCKING_BOOKING_STATUSES,
  BLOCKING_RENTAL_STATUSES,
} from "@/dal/account-deletion.dal";
import { SafetyService } from "../safety-service";

/**
 * `SafetyService` point checks and block actions with the DAL mocked (HOA-127
 * task 2.3). The SQL behind each DAL call is proven against real Postgres in
 * `user-block.integration.test.ts` and `safety-service.integration.test.ts`.
 *
 * Requirements: 6.3, 6.4, 6.5, 7.3
 */

const mockIsBlockedBetween = vi.fn();
const mockGetPairState = vi.fn();
const mockBlock = vi.fn();
const mockUnblock = vi.fn();
const mockHasShared = vi.fn();

vi.mock("@/dal", () => ({
  userBlockDAL: {
    isBlockedBetween: (...a: unknown[]) => mockIsBlockedBetween(...a),
    getPairState: (...a: unknown[]) => mockGetPairState(...a),
    block: (...a: unknown[]) => mockBlock(...a),
    unblock: (...a: unknown[]) => mockUnblock(...a),
    hasSharedActiveTransaction: (...a: unknown[]) => mockHasShared(...a),
  },
}));

const V = "user-v";
const O = "user-o";

const pair = (
  overrides: Partial<{
    otherStatus: string;
    blockedByViewer: boolean;
    blockedByOther: boolean;
  }> = {},
) => ({
  otherStatus: "active",
  blockedByViewer: false,
  blockedByOther: false,
  ...overrides,
});

/** The three block states, as `getPairState` reports them. */
const BLOCKED_STATES = [
  ["the viewer blocked the other", { blockedByViewer: true }],
  ["the other blocked the viewer", { blockedByOther: true }],
  ["both blocked each other", { blockedByViewer: true, blockedByOther: true }],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  mockGetPairState.mockResolvedValue(pair());
  mockHasShared.mockResolvedValue(false);
});

describe("SafetyService.isBlockedBetween", () => {
  it.each([true, false])("returns the DAL's answer (%s)", async (answer) => {
    mockIsBlockedBetween.mockResolvedValue(answer);

    await expect(SafetyService.isBlockedBetween(V, O)).resolves.toBe(answer);
    expect(mockIsBlockedBetween).toHaveBeenCalledWith(V, O);
  });
});

describe("SafetyService.assertOwnerReachable", () => {
  it("passes for an active owner with no block", async () => {
    await expect(
      SafetyService.assertOwnerReachable(V, O, "Listing"),
    ).resolves.toBeUndefined();
    expect(mockGetPairState).toHaveBeenCalledWith(V, O);
  });

  // Req 7.2: blocked content looks exactly like missing content.
  it.each(BLOCKED_STATES)("throws NotFoundError when %s", async (_l, state) => {
    mockGetPairState.mockResolvedValue(pair(state));

    await expect(
      SafetyService.assertOwnerReachable(V, O, "Listing"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  // Req 5.1: a suspended owner's content is hidden the same way.
  it("throws NotFoundError when the owner is suspended", async () => {
    mockGetPairState.mockResolvedValue(pair({ otherStatus: "suspended" }));

    await expect(
      SafetyService.assertOwnerReachable(V, O, "Listing"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("throws NotFoundError when the owner doesn't exist", async () => {
    mockGetPairState.mockResolvedValue(null);

    await expect(
      SafetyService.assertOwnerReachable(V, O, "Listing"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  // The caller passes the label (and id) its own missing-item path uses, so
  // the two 404 bodies are identical.
  it("builds the same error a missing item produces", async () => {
    mockGetPairState.mockResolvedValue(pair({ blockedByOther: true }));

    const withId = await SafetyService.assertOwnerReachable(
      V,
      O,
      "listing",
      "listing-1",
    ).catch((e: unknown) => e);
    const withoutId = await SafetyService.assertOwnerReachable(
      V,
      O,
      "Listing",
    ).catch((e: unknown) => e);

    expect(withId).toEqual(new NotFoundError("listing", "listing-1"));
    expect((withId as Error).message).toBe(
      new NotFoundError("listing", "listing-1").message,
    );
    expect((withoutId as Error).message).toBe("Listing not found");
  });

  it.each(["inactive", "incomplete_profile"])(
    "does not hide a %s owner (only suspension hides content)",
    async (status) => {
      mockGetPairState.mockResolvedValue(pair({ otherStatus: status }));

      await expect(
        SafetyService.assertOwnerReachable(V, O, "Listing"),
      ).resolves.toBeUndefined();
    },
  );

  it("always lets owners reach their own items, without a lookup", async () => {
    await expect(
      SafetyService.assertOwnerReachable(O, O, "Listing"),
    ).resolves.toBeUndefined();
    expect(mockGetPairState).not.toHaveBeenCalled();
  });
});

// The boolean twin of `assertOwnerReachable`, for callers whose missing-item
// path isn't a `NotFoundError`: web pages (`notFound()`) and routes with a
// literal 404 body (HOA-127 task 3.4).
describe("SafetyService.isOwnerReachable", () => {
  it("is true for an active owner with no block", async () => {
    await expect(SafetyService.isOwnerReachable(V, O)).resolves.toBe(true);
    expect(mockGetPairState).toHaveBeenCalledWith(V, O);
  });

  it.each(BLOCKED_STATES)("is false when %s", async (_l, state) => {
    mockGetPairState.mockResolvedValue(pair(state));

    await expect(SafetyService.isOwnerReachable(V, O)).resolves.toBe(false);
  });

  it("is false when the owner is suspended", async () => {
    mockGetPairState.mockResolvedValue(pair({ otherStatus: "suspended" }));

    await expect(SafetyService.isOwnerReachable(V, O)).resolves.toBe(false);
  });

  it("is false when the owner doesn't exist", async () => {
    mockGetPairState.mockResolvedValue(null);

    await expect(SafetyService.isOwnerReachable(V, O)).resolves.toBe(false);
  });

  it("is true for the owner themselves, without a lookup", async () => {
    await expect(SafetyService.isOwnerReachable(O, O)).resolves.toBe(true);
    expect(mockGetPairState).not.toHaveBeenCalled();
  });
});

describe("SafetyService.assertCanMessage", () => {
  it("passes for an active recipient with no block", async () => {
    await expect(SafetyService.assertCanMessage(V, O)).resolves.toBeUndefined();
    expect(mockGetPairState).toHaveBeenCalledWith(V, O);
  });

  // Req 7.3, both directions.
  it.each(BLOCKED_STATES)(
    "throws MessagingUnavailableError when %s",
    async (_l, state) => {
      mockGetPairState.mockResolvedValue(pair(state));

      const error = await SafetyService.assertCanMessage(V, O).catch(
        (e: unknown) => e,
      );

      expect(error).toBeInstanceOf(MessagingUnavailableError);
      expect(error).toMatchObject({
        code: "MESSAGING_UNAVAILABLE",
        statusCode: 403,
        message: "You can't message this person.",
      });
    },
  );

  it("throws MessagingUnavailableError when the recipient is suspended", async () => {
    mockGetPairState.mockResolvedValue(pair({ otherStatus: "suspended" }));

    await expect(SafetyService.assertCanMessage(V, O)).rejects.toBeInstanceOf(
      MessagingUnavailableError,
    );
  });

  it("throws NotFoundError for an unknown recipient", async () => {
    mockGetPairState.mockResolvedValue(null);

    await expect(SafetyService.assertCanMessage(V, O)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("SafetyService.block", () => {
  // Req 6.5.
  it("refuses a self-block without touching the database", async () => {
    const error = await SafetyService.block(V, V).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(CannotBlockSelfError);
    expect(error).toMatchObject({ code: "CANNOT_BLOCK_SELF", statusCode: 400 });
    expect(mockGetPairState).not.toHaveBeenCalled();
    expect(mockBlock).not.toHaveBeenCalled();
  });

  it("refuses an unknown user with NotFoundError and records nothing", async () => {
    mockGetPairState.mockResolvedValue(null);

    await expect(SafetyService.block(V, "nobody")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(mockGetPairState).toHaveBeenCalledWith(V, "nobody");
    expect(mockBlock).not.toHaveBeenCalled();
  });

  // Req 6.4: the DAL reports whether this call created the block.
  it.each([true, false])(
    "records the block and passes on created=%s",
    async (created) => {
      mockBlock.mockResolvedValue({ created });

      await expect(SafetyService.block(V, O)).resolves.toEqual({ created });
      expect(mockBlock).toHaveBeenCalledWith(V, O);
    },
  );

  it("can block someone who already blocked the viewer, or is suspended", async () => {
    mockBlock.mockResolvedValue({ created: true });
    mockGetPairState.mockResolvedValue(
      pair({ blockedByOther: true, otherStatus: "suspended" }),
    );

    await expect(SafetyService.block(V, O)).resolves.toEqual({
      created: true,
    });
  });
});

describe("SafetyService.unblock", () => {
  it("removes the caller's own block", async () => {
    mockUnblock.mockResolvedValue(undefined);

    await expect(SafetyService.unblock(V, O)).resolves.toBeUndefined();
    expect(mockUnblock).toHaveBeenCalledWith(V, O);
  });
});

describe("SafetyService.getBlockPreflight", () => {
  it("throws NotFoundError for an unknown user", async () => {
    mockGetPairState.mockResolvedValue(null);

    await expect(
      SafetyService.getBlockPreflight(V, "nobody"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("reports no block and no shared transaction", async () => {
    await expect(SafetyService.getBlockPreflight(V, O)).resolves.toEqual({
      blocked: false,
      sharedActiveTransaction: false,
    });
    expect(mockHasShared).toHaveBeenCalledWith(V, O);
  });

  it("reports the viewer's own block", async () => {
    mockGetPairState.mockResolvedValue(pair({ blockedByViewer: true }));

    await expect(SafetyService.getBlockPreflight(V, O)).resolves.toEqual({
      blocked: true,
      sharedActiveTransaction: false,
    });
  });

  // The block is not disclosed: the preflight never reveals the other
  // person's block on the viewer.
  it("does not reveal that the other person blocked the viewer", async () => {
    mockGetPairState.mockResolvedValue(pair({ blockedByOther: true }));

    await expect(SafetyService.getBlockPreflight(V, O)).resolves.toEqual({
      blocked: false,
      sharedActiveTransaction: false,
    });
  });

  // Req 6.3.
  it("reports a shared pending, approved or active transaction", async () => {
    mockHasShared.mockResolvedValue(true);

    await expect(SafetyService.getBlockPreflight(V, O)).resolves.toEqual({
      blocked: false,
      sharedActiveTransaction: true,
    });
  });
});

// D-E2-8: the preflight's "pending, approved or active" reuses the account
// deletion blocker sets rather than redefining them.
describe("shared-transaction status sets", () => {
  it("are the deletion blocker sets plus pending", () => {
    expect([...SHARED_ACTIVE_RENTAL_STATUSES].sort()).toEqual(
      ["pending", ...BLOCKING_RENTAL_STATUSES].sort(),
    );
    expect([...SHARED_ACTIVE_BOOKING_STATUSES].sort()).toEqual(
      ["pending", ...BLOCKING_BOOKING_STATUSES].sort(),
    );
  });

  it("leave out finished transactions", () => {
    for (const done of ["completed", "cancelled", "denied"]) {
      expect(SHARED_ACTIVE_RENTAL_STATUSES).not.toContain(done);
    }
    for (const done of ["completed", "cancelled", "declined"]) {
      expect(SHARED_ACTIVE_BOOKING_STATUSES).not.toContain(done);
    }
  });
});
