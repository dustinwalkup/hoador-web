import type { db } from "@/db/db";

/**
 * The handle `db.transaction(async (tx) => …)` passes to its callback.
 *
 * A DAL method that must run inside a caller's transaction (content-safety
 * removal and report claims, HOA-127) takes one of these as its last argument
 * and issues every statement on it rather than on `this.db`, so the caller's
 * commit or rollback covers it. Derived from `db` itself, so it accepts the
 * transaction of whichever driver is active (Neon in the app, node-postgres
 * under `E2E_TEST=1`).
 */
export type DbTransaction = Parameters<
  Parameters<(typeof db)["transaction"]>[0]
>[0];
