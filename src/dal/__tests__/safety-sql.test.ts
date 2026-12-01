import { describe, it, expect } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { listings } from "@/db/schemas/listings.schema";
import { user } from "@/db/schemas/user.schema";
import { communityVisibility } from "@/db/schemas/communities.schema";
import { notBlockedWith, ownerNotSuspended } from "../safety-sql";

/**
 * The rendered SQL of the block and suspension predicates (HOA-127 task 2.2).
 * Whether they filter correctly is proven against real Postgres in
 * `safety-sql.integration.test.ts`; this file pins the shape: one
 * uncorrelated `NOT IN (… UNION ALL …)` with bound ids (D-CS-2, Req 7.10).
 */

const render = (chunk: SQL) => new PgDialect().sqlToQuery(chunk);
const squash = (text: string) => text.replace(/\s+/g, " ").trim();

describe("notBlockedWith", () => {
  it("is one NOT IN over both directions joined by UNION ALL", () => {
    const { sql: text } = render(notBlockedWith(listings.ownerId, "viewer-v"));

    expect(squash(text)).toBe(
      '"listings"."owner_id" NOT IN ( ' +
        'SELECT "user_blocks"."blocked_id" FROM "user_blocks" WHERE "user_blocks"."blocker_id" = $1 ' +
        "UNION ALL " +
        'SELECT "user_blocks"."blocker_id" FROM "user_blocks" WHERE "user_blocks"."blocked_id" = $2 )',
    );
  });

  // Uncorrelated: with a bound viewer id the subquery mentions nothing from
  // the outer query, so Postgres computes the blocked set once (D-CS-2).
  it("keeps the outer column out of the subquery", () => {
    const { sql: text } = render(notBlockedWith(listings.ownerId, "viewer-v"));
    const subquery = text.slice(text.indexOf("NOT IN"));

    expect(subquery).not.toContain('"listings"');
    expect(text.match(/NOT IN/g)).toHaveLength(1);
    expect(text.match(/UNION ALL/g)).toHaveLength(1);
  });

  it("binds the fixed user id rather than interpolating it", () => {
    const hostile = "x' OR '1'='1";
    const { sql: text, params } = render(
      notBlockedWith(listings.ownerId, hostile),
    );

    expect(params).toEqual([hostile, hostile]);
    expect(text).not.toContain(hostile);
  });

  // The needs feed is hand-written SQL with table aliases.
  it("accepts raw sql for the user column", () => {
    const { sql: text, params } = render(
      notBlockedWith(sql`n.created_by_user_id`, "viewer-v"),
    );

    expect(squash(text)).toMatch(/^n\.created_by_user_id NOT IN \( SELECT/);
    expect(params).toEqual(["viewer-v", "viewer-v"]);
  });

  // The need fan-out filters recipients (a column) against the poster.
  it("accepts a Drizzle column for the user and raw sql for the fixed side", () => {
    const { sql: text, params } = render(
      notBlockedWith(communityVisibility.userId, sql`cv_poster.user_id`),
    );

    expect(squash(text)).toContain(
      '"community_visibility"."user_id" NOT IN ( SELECT',
    );
    expect(squash(text)).toContain(
      '"user_blocks"."blocker_id" = cv_poster.user_id',
    );
    expect(squash(text)).toContain(
      '"user_blocks"."blocked_id" = cv_poster.user_id',
    );
    expect(params).toEqual([]);
  });
});

describe("ownerNotSuspended", () => {
  it("excludes only the suspended status", () => {
    const { sql: text, params } = render(ownerNotSuspended(user.status));

    expect(squash(text)).toBe(`"user"."status" <> 'suspended'`);
    expect(params).toEqual([]);
  });

  it("accepts raw sql for a hand-written query's alias", () => {
    const { sql: text } = render(ownerNotSuspended(sql`u.status`));

    expect(squash(text)).toBe(`u.status <> 'suspended'`);
  });
});
