import { sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { userBlocks } from "@/db/schemas/safety.schema";

/**
 * A user id (bound, never interpolated), a Drizzle column, or raw `sql` for a
 * hand-written query's alias. The same shapes `ownerVisibleToViewerHome`
 * (`visibility-sql.ts`) takes, so both predicates sit side by side in a feed.
 */
type UserRef = string | AnyPgColumn | SQL;

/**
 * Feed and fan-out filters for content safety (HOA-127). They are siblings of
 * `ownerVisibleToViewerHome`, added to the same `WHERE` clause, and are never
 * folded into it or into `canViewOwnerItem`: approve and accept re-run those
 * checks, and a block must not strand a pending request (D-CS-1, Req 7.6).
 *
 * Spec: specs/content-safety/2-design.md § 1 (`safety-sql.ts`)
 */

/**
 * True when `userCol` has no block with `fixedUserId`, in either direction.
 *
 * Uncorrelated when `fixedUserId` is a bound id: the subquery references
 * nothing from the outer query, so Postgres computes the fixed user's blocked
 * set once (two index lookups: the primary key, then the reverse index) and
 * hashes it, instead of probing per row (D-CS-2, Req 7.10).
 *
 * `NOT IN` is safe here: both `user_blocks` columns are `NOT NULL`, and every
 * owner column this is applied to is `NOT NULL` too.
 *
 * @param userCol - the column to filter (a feed's owner, a fan-out's recipient)
 * @param fixedUserId - the one user the rows are checked against (the viewer,
 *   or the poster in a fan-out)
 */
export function notBlockedWith(userCol: UserRef, fixedUserId: UserRef): SQL {
  return sql`${userCol} NOT IN (
    SELECT ${userBlocks.blockedId} FROM ${userBlocks}
    WHERE ${userBlocks.blockerId} = ${fixedUserId}
    UNION ALL
    SELECT ${userBlocks.blockerId} FROM ${userBlocks}
    WHERE ${userBlocks.blockedId} = ${fixedUserId}
  )`;
}

/**
 * True when the owner's account is not suspended (Req 5.1). Suspension hides
 * content through this predicate rather than by changing the content, so
 * lifting it restores everything with no bookkeeping (D-CS-3, Req 5.5).
 *
 * @param ownerStatusCol - the owner's `user.status` (the feeds already join
 *   `user`), or raw `sql` for a hand-written query's alias
 */
export function ownerNotSuspended(ownerStatusCol: AnyPgColumn | SQL): SQL {
  return sql`${ownerStatusCol} <> 'suspended'`;
}
