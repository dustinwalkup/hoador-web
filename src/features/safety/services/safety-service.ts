import { userBlockDAL } from "@/dal";
import {
  CannotBlockSelfError,
  MessagingUnavailableError,
  NotFoundError,
} from "@/dal/errors";
import { isUnreachablePair as isUnreachable } from "@/dal/user-block.dal";

/** What the block confirmation sheet needs before blocking (Req 6.2, 6.3). */
export interface BlockPreflight {
  /** The viewer has already blocked the other person. Never the reverse. */
  blocked: boolean;
  /** They share a rental or booking that is pending, approved or active. */
  sharedActiveTransaction: boolean;
}

/**
 * Point checks and block actions for content safety (HOA-127). One indexed
 * lookup per check, for detail routes, message sends and request creation.
 * Feeds use the `safety-sql.ts` predicates instead.
 *
 * Nothing here is consulted by `canViewOwnerItem`, so approving, accepting and
 * every later step of an existing rental or booking ignore blocks (D-CS-1,
 * Req 7.6).
 *
 * Spec: specs/content-safety/2-design.md § 2
 */
export class SafetyService {
  /** True when a block exists between the two people, in either direction. */
  static isBlockedBetween(a: string, b: string): Promise<boolean> {
    return userBlockDAL.isBlockedBetween(a, b);
  }

  /**
   * Throws `NotFoundError` when the owner is blocked with the viewer (either
   * direction) or suspended, so the item looks exactly like a missing one
   * (Req 5.1, 7.2). Pass the label (and id) the caller's own missing-item path
   * uses, and the two 404 bodies are identical. Owners always reach their own
   * items.
   */
  static async assertOwnerReachable(
    viewerId: string,
    ownerId: string,
    notFoundLabel: string,
    notFoundId?: string,
  ): Promise<void> {
    if (!(await SafetyService.isOwnerReachable(viewerId, ownerId))) {
      throw new NotFoundError(notFoundLabel, notFoundId);
    }
  }

  /**
   * The same check as `assertOwnerReachable`, as a boolean, for callers whose
   * missing-item path is not a `NotFoundError`: web pages call `notFound()`,
   * and some routes return a literal 404 body. False for an unknown owner.
   */
  static async isOwnerReachable(
    viewerId: string,
    ownerId: string,
  ): Promise<boolean> {
    if (viewerId === ownerId) return true;

    const state = await userBlockDAL.getPairState(viewerId, ownerId);
    return state !== null && !isUnreachable(state);
  }

  /**
   * Throws `MessagingUnavailableError` (403, `MESSAGING_UNAVAILABLE`) when a
   * block exists either way or the recipient is suspended (Req 7.3, 5.2), and
   * `NotFoundError` when there is no such recipient.
   */
  static async assertCanMessage(
    senderId: string,
    recipientId: string,
  ): Promise<void> {
    const state = await userBlockDAL.getPairState(senderId, recipientId);
    if (!state) throw new NotFoundError("User", recipientId);
    if (isUnreachable(state)) throw new MessagingUnavailableError();
  }

  /**
   * Blocks `blockedId` (Req 6.4). Idempotent: `created` is false when the block
   * already existed. Refuses a self-block (Req 6.5) and an unknown user. The
   * blocked person is not notified (Req 6.6).
   */
  static async block(
    blockerId: string,
    blockedId: string,
  ): Promise<{ created: boolean }> {
    if (blockerId === blockedId) throw new CannotBlockSelfError();

    const state = await userBlockDAL.getPairState(blockerId, blockedId);
    if (!state) throw new NotFoundError("User", blockedId);

    return userBlockDAL.block(blockerId, blockedId);
  }

  /** Removes the caller's own block. Idempotent (Req 8.2). */
  static unblock(blockerId: string, blockedId: string): Promise<void> {
    return userBlockDAL.unblock(blockerId, blockedId);
  }

  /**
   * For the block confirmation sheet. `blocked` reports only the viewer's own
   * block, so a block on the viewer is never disclosed. `NotFoundError` for an
   * unknown user.
   */
  static async getBlockPreflight(
    viewerId: string,
    otherId: string,
  ): Promise<BlockPreflight> {
    const [state, sharedActiveTransaction] = await Promise.all([
      userBlockDAL.getPairState(viewerId, otherId),
      userBlockDAL.hasSharedActiveTransaction(viewerId, otherId),
    ]);
    if (!state) throw new NotFoundError("User", otherId);

    return { blocked: state.blockedByViewer, sharedActiveTransaction };
  }
}
