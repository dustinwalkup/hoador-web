import { and, desc, asc, eq, inArray, or, sql } from "drizzle-orm";
import type { db } from "@/db/db";
import { userBlocks } from "@/db/schemas/safety.schema";
import { user } from "@/db/schemas/user.schema";
import { rentalRequests } from "@/db/schemas/rentals.schema";
import { serviceBookings } from "@/db/schemas/services.schema";
import { BaseDAL } from "./base";
import {
  BLOCKING_BOOKING_STATUSES,
  BLOCKING_RENTAL_STATUSES,
} from "./account-deletion.dal";

/** A transaction handle from `db.transaction`, for callers that own the tx. */
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type UserStatus = (typeof user.$inferSelect)["status"];

/** One person on the caller's Blocked people list (Req 8.1). */
export interface BlockedUserRow {
  user: {
    id: string;
    name: string;
    firstName: string | null;
    lastName: string | null;
    /** `profile_image_url`, then better-auth `image`, then null. */
    avatar: string | null;
  };
  blockedAt: Date;
}

/**
 * Everything a point check needs about one other person, read in one query:
 * their account status and each direction of block. `null` when no such user.
 */
export interface BlockPairState {
  otherStatus: UserStatus;
  /** The viewer created a block on the other person. */
  blockedByViewer: boolean;
  /** The other person created a block on the viewer. */
  blockedByOther: boolean;
}

/**
 * A block in either direction, or a suspended account, hides the other person
 * (Req 5, 7). The one definition, shared by `SafetyService`'s point checks and
 * the message send paths in `MessagesDAL`.
 */
export function isUnreachablePair(state: BlockPairState): boolean {
  return (
    state.blockedByViewer ||
    state.blockedByOther ||
    state.otherStatus === "suspended"
  );
}

/**
 * A rental or booking "pending, approved or active" for the block preflight
 * warning (Req 6.3). These are the account-deletion blocker sets (D-E2-8)
 * plus `pending`, which deletion counts separately: an unanswered request is
 * still a transaction the two people share.
 */
export const SHARED_ACTIVE_RENTAL_STATUSES = [
  "pending",
  ...BLOCKING_RENTAL_STATUSES,
] as const;
export const SHARED_ACTIVE_BOOKING_STATUSES = [
  "pending",
  ...BLOCKING_BOOKING_STATUSES,
] as const;

/**
 * User blocks (HOA-127). Auth-agnostic: who may block whom is decided in
 * `SafetyService`. Feeds don't call this; they use the `notBlockedWith`
 * predicate in `safety-sql.ts` so filtering happens in the feed's own query.
 *
 * Spec: specs/content-safety/2-design.md § 1
 */
export class UserBlockDAL extends BaseDAL {
  /** Idempotent (Req 6.4): a repeat block is a no-op with `created: false`. */
  async block(
    blockerId: string,
    blockedId: string,
  ): Promise<{ created: boolean }> {
    try {
      const rows = await this.db
        .insert(userBlocks)
        .values({ blockerId, blockedId })
        .onConflictDoNothing()
        .returning({ blockerId: userBlocks.blockerId });
      return { created: rows.length > 0 };
    } catch (error) {
      this.handleError(error, "block");
    }
  }

  /** Idempotent. Removes only the caller's own direction (Req 8.2). */
  async unblock(blockerId: string, blockedId: string): Promise<void> {
    try {
      await this.db
        .delete(userBlocks)
        .where(
          and(
            eq(userBlocks.blockerId, blockerId),
            eq(userBlocks.blockedId, blockedId),
          ),
        );
    } catch (error) {
      this.handleError(error, "unblock");
    }
  }

  /** True when a block exists in either direction. */
  async isBlockedBetween(a: string, b: string): Promise<boolean> {
    try {
      const rows = await this.db
        .select({ blockerId: userBlocks.blockerId })
        .from(userBlocks)
        .where(
          or(
            and(eq(userBlocks.blockerId, a), eq(userBlocks.blockedId, b)),
            and(eq(userBlocks.blockerId, b), eq(userBlocks.blockedId, a)),
          ),
        )
        .limit(1);
      return rows.length > 0;
    } catch (error) {
      this.handleError(error, "isBlockedBetween");
    }
  }

  /** True when `blockerId` blocked `blockedId`. One direction only. */
  async hasBlocked(blockerId: string, blockedId: string): Promise<boolean> {
    try {
      const rows = await this.db
        .select({ blockerId: userBlocks.blockerId })
        .from(userBlocks)
        .where(
          and(
            eq(userBlocks.blockerId, blockerId),
            eq(userBlocks.blockedId, blockedId),
          ),
        )
        .limit(1);
      return rows.length > 0;
    } catch (error) {
      this.handleError(error, "hasBlocked");
    }
  }

  /**
   * The people `blockerId` blocked, newest first. Only blocks the caller
   * created: who blocked them is never revealed (Req 8.4).
   */
  async listBlockedBy(blockerId: string): Promise<BlockedUserRow[]> {
    try {
      const rows = await this.db
        .select({
          id: user.id,
          name: user.name,
          firstName: user.firstName,
          lastName: user.lastName,
          profileImageUrl: user.profileImageUrl,
          image: user.image,
          blockedAt: userBlocks.createdAt,
        })
        .from(userBlocks)
        .innerJoin(user, eq(user.id, userBlocks.blockedId))
        .where(eq(userBlocks.blockerId, blockerId))
        .orderBy(desc(userBlocks.createdAt), asc(userBlocks.blockedId));

      return rows.map((row) => ({
        user: {
          id: row.id,
          name: row.name,
          firstName: row.firstName,
          lastName: row.lastName,
          avatar: row.profileImageUrl ?? row.image ?? null,
        },
        blockedAt: row.blockedAt,
      }));
    } catch (error) {
      this.handleError(error, "listBlockedBy");
    }
  }

  /**
   * Everyone with a block involving `userId`, in either direction, for
   * in-memory filters over a short list (need-linked listings). Feeds use
   * `notBlockedWith` instead.
   */
  async getCounterpartyIds(userId: string): Promise<Set<string>> {
    try {
      const rows = await this.db
        .select({
          blockerId: userBlocks.blockerId,
          blockedId: userBlocks.blockedId,
        })
        .from(userBlocks)
        .where(
          or(
            eq(userBlocks.blockerId, userId),
            eq(userBlocks.blockedId, userId),
          ),
        );
      return new Set(
        rows.map((row) =>
          row.blockerId === userId ? row.blockedId : row.blockerId,
        ),
      );
    } catch (error) {
      this.handleError(error, "getCounterpartyIds");
    }
  }

  /**
   * The other person's status and both block directions in one round trip,
   * for `SafetyService`'s point checks. `null` when `otherId` is no user.
   */
  async getPairState(
    viewerId: string,
    otherId: string,
  ): Promise<BlockPairState | null> {
    try {
      const [row] = await this.db
        .select({
          otherStatus: user.status,
          blockedByViewer: sql<boolean>`EXISTS (
            SELECT 1 FROM ${userBlocks}
            WHERE ${userBlocks.blockerId} = ${viewerId}
              AND ${userBlocks.blockedId} = ${otherId}
          )`,
          blockedByOther: sql<boolean>`EXISTS (
            SELECT 1 FROM ${userBlocks}
            WHERE ${userBlocks.blockerId} = ${otherId}
              AND ${userBlocks.blockedId} = ${viewerId}
          )`,
        })
        .from(user)
        .where(eq(user.id, otherId));
      return row ?? null;
    } catch (error) {
      this.handleError(error, "getPairState");
    }
  }

  /**
   * True when the two people share a rental or service booking that is
   * pending, approved or active, in either role (Req 6.3). The status sets
   * reuse the account-deletion blockers (D-E2-8).
   */
  async hasSharedActiveTransaction(a: string, b: string): Promise<boolean> {
    try {
      const [rental, booking] = await Promise.all([
        this.db
          .select({ id: rentalRequests.id })
          .from(rentalRequests)
          .where(
            and(
              or(
                and(
                  eq(rentalRequests.renterId, a),
                  eq(rentalRequests.ownerId, b),
                ),
                and(
                  eq(rentalRequests.renterId, b),
                  eq(rentalRequests.ownerId, a),
                ),
              ),
              inArray(rentalRequests.status, [
                ...SHARED_ACTIVE_RENTAL_STATUSES,
              ]),
            ),
          )
          .limit(1),
        this.db
          .select({ id: serviceBookings.id })
          .from(serviceBookings)
          .where(
            and(
              or(
                and(
                  eq(serviceBookings.requesterId, a),
                  eq(serviceBookings.providerId, b),
                ),
                and(
                  eq(serviceBookings.requesterId, b),
                  eq(serviceBookings.providerId, a),
                ),
              ),
              inArray(serviceBookings.status, [
                ...SHARED_ACTIVE_BOOKING_STATUSES,
              ]),
            ),
          )
          .limit(1),
      ]);
      return rental.length > 0 || booking.length > 0;
    } catch (error) {
      this.handleError(error, "hasSharedActiveTransaction");
    }
  }

  /**
   * Account deletion (Req 10.1): every block the user is part of, either
   * side, inside the anonymize transaction.
   */
  async deleteAllForUser(userId: string, tx: Tx): Promise<void> {
    try {
      await tx
        .delete(userBlocks)
        .where(
          or(
            eq(userBlocks.blockerId, userId),
            eq(userBlocks.blockedId, userId),
          ),
        );
    } catch (error) {
      this.handleError(error, "deleteAllForUser");
    }
  }
}
