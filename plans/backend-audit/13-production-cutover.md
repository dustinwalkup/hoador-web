# Production cutover checklist

Everything the backend-audit fixes need done **by hand, outside the code**, when they first reach production: data cleanup before a migration, a migration that `drizzle-kit push` can't create, Stripe events to resend. Code review and CI can't catch any of these. The audit fixes are not in production yet (2026-09-24), so each step below records how it went on dev and staging, so prod can repeat it. Production itself is live (the web app, with a small number of real users and live Stripe), so prod steps run against real data.

**Executors: when your fix needs a manual step in any environment, add a row here in the same change,** as the roadmap's _Mobile client follow-ups_ table does for contract changes.

## Environments

| Env     | Neon host                                                                                                                            | How to target it                                                                                                                                |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| dev     | `ep-lucky-block`                                                                                                                     | uncomment its `DATABASE_URL` line in `.env.local`                                                                                               |
| staging | `ep-polished-tree`                                                                                                                   | uncomment its `DATABASE_URL` line in `.env.local`                                                                                               |
| prod    | `ep-orange-unit` (Neon project `hoador-pg`, branch `production`). Backup branch `backup-pre-cutover-2026-11-30` = `ep-raspy-glitter` | **Database Operations** workflow (`migrate`, `production`) dispatched from `develop`, or a one-off `DATABASE_URL=<prod url> bun run db:migrate` |

The prod Vercel project has two `DATABASE_URL` entries. The **Production** one is the live database. The **Preview, Development** one points at staging (`ep-polished-tree`), so don't copy prod's URL from that row. The GitHub `production` environment's `DATABASE_URL` secret (set 2026-06-11) hasn't been checked against `ep-orange-unit`. Confirm it before migrating through the workflow.

`.env.local` holds both lines and one is commented out. **Check which host is live before every step** (`grep ^DATABASE_URL .env.local`). On 2026-09-24 a cleanup meant for staging ran against dev and matched nothing.

## Step status

| #   | Step                                                                          | From          | dev                                   | staging                                      | prod                                                                |
| --- | ----------------------------------------------------------------------------- | ------------- | ------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------- |
| B0  | Confirm prod's migration state (ends at 0066)                                 | —             | n/a                                   | n/a                                          | DONE 2026-11-30: 68 rows, max = 0066's `when`                       |
| B1  | Snapshot the database (Neon branch) before migrating                          | —             | —                                     | —                                            | DONE 2026-11-30 (Neon branch of `production`)                       |
| B2  | Run and triage the roadmap's ops checks 1–10                                  | Phase 0       | moot                                  | moot                                         | DONE 2026-11-30: no action (see B2 note)                            |
| B3  | Resolve overlapping bookings (before 0072)                                    | R-CONC-01     | DONE 2026-09-24: 4 requests cancelled | DONE 2026-09-24: 4 requests cancelled        | DONE 2026-11-30: 0 rows                                             |
| B4  | Mobile build that handles the new error codes is live                         | R-SEC-01 etc. | n/a                                   | n/a                                          | N/A: no app build has ever used prod                                |
| B5  | Preview the Central-time deadline changes (HOA-124) on real requests          | UAT 10-24     | n/a                                   | n/a                                          | DONE 2026-11-30: 0 rows                                             |
| M1  | `bun run db:migrate` (prod: 0067–0077 in one batch)                           | all           | DONE 2026-09-24 (0069–0072)           | DONE 2026-09-24 (0072)                       | DONE 2026-11-30 (0067–0077, local `db:migrate` on `ep-orange-unit`) |
| M2  | `bun run db:migrate` for 0073 (RESTRICT money/legal FKs)                      | R-DB-01       | DONE 2026-09-24                       | DONE 2026-09-24                              | DONE 2026-11-30 (in M1's batch)                                     |
| M3  | `bun run db:migrate` for 0074 (`transfer_deposit` enum value)                 | R-BIZ-04      | DONE 2026-09-24                       | DONE 2026-09-24                              | DONE 2026-11-30 (in M1's batch)                                     |
| M4  | `bun run db:migrate` for 0075 (`rate_limit_buckets` table)                    | R-ARCH-07     | DONE 2026-09-24                       | DONE 2026-09-24                              | DONE 2026-11-30 (in M1's batch)                                     |
| M5  | `bun run db:migrate` for 0076 (per-user conversation delete)                  | R-BIZ-09      | DONE 2026-09-24                       | DONE 2026-09-24                              | DONE 2026-11-30 (in M1's batch)                                     |
| M6  | `bun run db:migrate` for 0077 (`deposit_hold_status` `placing`)               | R-PERF-05     | DONE 2026-09-24                       | DONE 2026-09-24                              | DONE 2026-11-30 (in M1's batch)                                     |
| M7  | `bun run db:migrate` for 0078 (content safety: blocks, reports)               | HOA-127       | DONE 2026-11-30                       | DONE 2026-12-01                              | DONE 2026-12-01 (with the web deploy)                               |
| A1  | Verify `rental_requests_no_overlap` exists                                    | R-CONC-01     | DONE                                  | DONE                                         | DONE 2026-11-30                                                     |
| A2  | Resend failed `charge.dispute.created` webhooks (within 30 days)              | R-BIZ-06      | n/a                                   | n/a                                          | N/A: no failed dispute webhooks, 0 chargebacks (2026-11-30)         |
| A3  | Pay owners deposits captured before R-BIZ-04 (backfill)                       | R-BIZ-04      | moot (no real captures)               | moot (no real captures)                      | N/A: no captured deposits (2026-11-30)                              |
| A4  | Scrub accounts deleted before R-PRIV-09 (optional)                            | R-PRIV-09     | TODO (optional)                       | TODO (optional)                              | N/A                                                                 |
| A5  | Confirm the cron moves: a clean deploy, then an hourly run that calls payouts | R-PERF-05     | n/a                                   | TODO                                         | TODO                                                                |
| A6  | Confirm Vercel's Git auto-deploy is off for `main`/`develop`                  | R-ARCH-06     | n/a                                   | TODO                                         | TODO                                                                |
| A7  | Confirm exactly one deploy per push, pinned to the pushed commit              | R-ARCH-06     | n/a                                   | TODO                                         | TODO                                                                |
| A8  | Backfill service refunds onto `payments` (fix 58972c46, 2026-10-26)           | UAT 10-26     | n/a                                   | TODO (preview 10 rows on 10-27)              | N/A: preview 0 / 0 (2026-11-30)                                     |
| A9  | Store-review demo community: `app-store-demo.seed.ts --review`                | HOA-114       | n/a                                   | DONE 2026-11-30 (dry run; full set restored) | DONE 2026-11-30 (5 users, 15 items, 7 services, 4 needs, 2 threads) |

## Before deploying

**Order: migrate prod first, then merge `develop` into `main`.** The code already on `main` keeps working against the new schema: the batch adds columns, tables, enum values and a constraint. The one exception is 0073, which makes deleting a user or listing that has payment history fail instead of cascading. That only affects an admin delete in the gap between migrating and deploying. The reverse breaks prod: the new code selects columns and tables that don't exist yet (`user.anonymized_at`, and `rate_limit_buckets`, which better-auth reads on every sign-in in production). The merge deploys on its own once CI and E2E pass on `main`, so finish M1 and A1 before merging.

**B0. Migration state.** `main` ends at `0066_neighborhood_needs_notification_enums` (journal `when` 1782504312272), so prod should too. drizzle applies every migration whose `when` is newer than the table's latest `created_at`. Check before migrating:

```sql
SELECT count(*), max(created_at) FROM drizzle.__drizzle_migrations;
```

`max` should be 1782504312272. If it's newer, prod has been migrated from another branch; stop and compare before running anything. Staging reads 79 rows / 1790304829606 (0077); the one row beyond the journal's 78 entries is harmless.

**B1. Snapshot.** Create a Neon branch of prod first, so a bad migration or cleanup can be undone.

**B2. Ops checks.** See _Ops checks to run now_ in [10-remediation-roadmap.md](10-remediation-roadmap.md). Each check finds bad state left by an old bug: charged but not rented, paid out after a refund, and so on. They only find anything if real payments ran on the old code, but prod is where that happens, so run all ten and triage every hit in Stripe.

**Prod B2 results (2026-11-30, read-only, on the B1 backup branch).** Checks 2, 3, 5, 6, 7, 9 and 10 found nothing, and 8 can't run before 0068. Check 1 (request `9eaa503d`) and check 4a (rental `4cdab757`) are the same $0.93 test rental from 2026-05-28. Its `payments` row is `refunded` in full, so nothing is owed. Only `rental_requests.payment_status` and the lifecycle's `payout_status` were never updated. Check 4b found 19 rentals with no lifecycle row. All of them predate the lifecycle table (its first row is 2026-04-12), so that's expected. Five of them are stale `approved`/`active` rentals between team accounts, from Oct 2025 to Feb 2026: `a0a4bd55`, `2b5818a1`, `fa44c8cc`, `f0a031da`, `d9f1447c`. Four have succeeded charges ($55.65–$124.07). Payouts, deposit holds and deposit-expiry all require a lifecycle row, so no cron acts on them. The reminder cron's only change is the Central day. Cleaning them up (complete or cancel through admin) is optional.

**B3. Overlapping bookings (R-CONC-01).** Migration 0072 adds an exclusion constraint, and it can't be created while two approved, active or overdue requests on one listing share a day. Find them:

```sql
SELECT a.id, a.status, a.start_date::date, a.end_date::date,
       b.id, b.status, b.start_date::date, b.end_date::date, a.listing_id
FROM rental_requests a JOIN rental_requests b
  ON a.listing_id = b.listing_id AND a.id < b.id
 AND a.status IN ('approved','active','overdue')
 AND b.status IN ('approved','active','overdue')
 AND a.start_date::date <= b.end_date::date
 AND a.end_date::date >= b.start_date::date
ORDER BY a.listing_id;
```

- On dev and staging these were seed data, so one side of each pair was set to `cancelled` with a bare `UPDATE`. **Don't do that in prod.** A prod row is a booking a renter paid for. Cancel it through the app's cancellation path, or refund it in Stripe and release any deposit hold before changing its status. Tell both parties.
- Cancel the fewest rows that clear every pair. One request that overlaps two others clears both pairs at once.
- Zero rows is the expected result if CONC-01 deploys before real traffic.

**B4. Mobile first.** Fixes that add a new error `code` need a shipped app that handles it. See the roadmap's _Mobile client follow-ups_ table. R-SEC-01's 403 codes must at least sign the user out cleanly. N/A for this cutover: no app build has ever pointed at prod, so the web client (deployed with the API) is the only one.

**B5. Central-time deadlines (HOA-124).** Rentals and bookings now use Central days for refund cutoffs, deposit holds and request expiry. Two effects on existing prod rows: rentals stored at 00:00 UTC get a ~5h longer full-refund window and their deposit hold ~5h later, and **pending requests whose start comes before their 72h expiry expire on the first hourly cron after deploy, with notifications to both parties**. Preview them, and tell the affected users if any are real:

```sql
SELECT id, start_date FROM rental_requests
WHERE status = 'approved' AND start_date > now() AND start_date::time = '00:00';

SELECT id, start_date, expires_at FROM rental_requests
WHERE status = 'pending'
  AND ((start_date::date + 1)::timestamp AT TIME ZONE 'America/Chicago') < (expires_at AT TIME ZONE 'UTC');

SELECT id, proposed_date, proposed_time, expires_at FROM service_bookings
WHERE status IN ('pending','payment_failed')
  AND ((proposed_date + proposed_time::time) AT TIME ZONE 'America/Chicago') < (expires_at AT TIME ZONE 'UTC');
```

## Deploying

**M1. Migrate.** `bun run db:migrate`, after checking the host. drizzle-kit runs **every pending migration in one transaction**, so one failure rolls back the whole batch, and the plain output hides the Postgres error. If it fails, rerun with `npx drizzle-kit migrate --verbose`. The migrations the audit fixes depend on:

| Migration                                | Fix                | Notes                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0067_shallow_owl`                       | mobile push (F37)  | **Changes data:** deactivates duplicate active push subscriptions (keeps the newest per device) so two unique indexes can build. That's what the DAL's self-healing does on the next subscribe anyway.                                                                                                                 |
| `0068_lazy_millenium_guard`              | account deletion   | Adds `user.anonymized_at`. Nothing to prepare.                                                                                                                                                                                                                                                                         |
| `0069_charming_mentor`                   | mobile P-E9-4      | Adds `service_bookings.accepted_at`/`declined_at` and backfills them from `updated_at` for bookings sitting in `accepted`/`declined`. Nothing to prepare.                                                                                                                                                              |
| `0070_seed_system_user`                  | R-BIZ-06           | Idempotent (`ON CONFLICT DO NOTHING`). Nothing to prepare.                                                                                                                                                                                                                                                             |
| `0071_apple_token_revocation`            | Sign in with Apple | Adds two nullable columns to `account`. Nothing to prepare.                                                                                                                                                                                                                                                            |
| `0072_rental_requests_no_overlap`        | R-CONC-01          | Needs B3 first. Installs `btree_gist`. Not in the Drizzle schema (see below).                                                                                                                                                                                                                                          |
| `0073_restrict_financial_record_fks`     | R-DB-01            | No data prep: it only changes FK delete actions and drops NOT NULL on `dispute_financial_operations.performed_by`. Postgres truncates one constraint name to 63 chars (`rental_agreement_documents_rental_request_id_rental_requests_id`) and prints a NOTICE when the migration refers to it; that is expected.       |
| `0074_add_transfer_deposit_financial_op` | R-BIZ-04           | No data prep. A single `ALTER TYPE ... ADD VALUE`.                                                                                                                                                                                                                                                                     |
| `0076_conversation_per_user_delete`      | R-BIZ-09           | No data prep: two nullable `ADD COLUMN`s on `conversations`. Existing rows read as `NULL`, meaning "not deleted" for either party.                                                                                                                                                                                     |
| `0077_deposit_hold_placing`              | R-PERF-05          | No data prep. A single `ALTER TYPE ... ADD VALUE`; no existing row uses it.                                                                                                                                                                                                                                            |
| `0078_content_safety`                    | HOA-127            | No data prep, additive only: four new enum types, `user_blocks` and `content_reports` (empty), three nullable `blind_reviews.hidden_*` columns, and `notification_type` gains `content_removed` (not used in the migration). Ship the web change with it; rolling back is a code revert and the empty tables can stay. |

## After deploying

**A1. Verify the constraint.**

```sql
SELECT conname FROM pg_constraint WHERE conname = 'rental_requests_no_overlap';
```

**A2. Resend chargebacks (R-BIZ-06).** Before the fix, every `charge.dispute.created` webhook failed on the missing `system` user. List `audit_logs` rows with `action = 'webhook.failed'` whose metadata `eventType` is `charge.dispute.created` (ops check 5), then resend those events from Stripe → Developers → Events. **Stripe keeps events for 30 days only**, so do this as soon as the fix is live.

**A3. Captured-deposit backfill (R-BIZ-04).** From deploy on, a deposit captured in a dispute is transferred to the owner automatically. Deposits captured **before** deploy never were. Find them. The `NOT EXISTS` checks for a _succeeded_ transfer, because a failed attempt leaves a `failed` row:

```sql
SELECT dfo.dispute_id, dfo.amount, dfo.stripe_payment_intent_id, d.rental_id
FROM dispute_financial_operations dfo
JOIN disputes d ON d.id = dfo.dispute_id
WHERE dfo.operation_type = 'capture_deposit'
  AND dfo.status = 'succeeded'
  -- A deposit RELEASE is also recorded as a succeeded capture_deposit; only a
  -- real capture sets stripe_operation_id, and only these outcomes capture.
  AND dfo.stripe_operation_id IS NOT NULL
  AND d.resolution_outcome IN ('favor_provider','partial_provider','partial_renter')
  AND NOT EXISTS (
    SELECT 1 FROM dispute_financial_operations t
    WHERE t.dispute_id = dfo.dispute_id
      AND t.operation_type = 'transfer_deposit'
      AND t.status = 'succeeded');
```

A full capture records no `amount`, so take the captured amount from the PaymentIntent in Stripe (`amount_received`). Transfer all of it to the owner's Connect account (there's no platform fee on deposits, decided 2026-09-24), with `source_transaction` set to the deposit's charge. Record a `transfer_deposit` row with the transfer id. Do it one row at a time, with sign-off; don't bulk-automate.

The same query also finds **live failures** after deploy: each `deposit_transfer_failed` ops alert leaves a `failed` row. A retry must use a new idempotency key (`deposit-transfer-{disputeId}-retry-{n}`, via `createDepositTransfer`'s `retryCount`), because Stripe replays a cached failure for a reused key. A `deposit_transfer_unrecorded` alert means the owner **was** paid and only the row is missing. Add the row and don't pay again.

**A4. Accounts deleted before R-PRIV-09 (dev/staging only).** Self-deletion now deletes the user's uploaded blobs and clears leftover PII: delivery details, messages and ad attribution on their rental requests, activity-log IPs, and push rows. Accounts deleted before the fix still have all of that. Prod has none (it launches with the fix), so this is N/A there. On dev/staging these are test accounts, so marking the step N/A is reasonable. Count them first (name the host: dev = `ep-lucky-block`, staging = `ep-polished-tree`):

```sql
SELECT count(*) FROM "user" WHERE anonymized_at IS NOT NULL;
```

If the leftovers matter, **don't just call `anonymizeUser` again**: nobody has checked that it's safe to re-run on an already-anonymized row, and the blob deletes live in the service, not the DAL. Write a one-off script that runs the PRIV-09 statements from `anonymizeUser` and the service's blob helpers for `WHERE anonymized_at IS NOT NULL`.

**A5. Cron cadence and budgets (R-PERF-05).** Two checks. (1) The deploy itself: the three Stripe-loop cron routes (`process-payouts`, `process-service-payouts`, `schedule-deposit-holds`) now export `maxDuration = 120`. Vercel only allows over 60s on Pro, or on Hobby with Fluid Compute on. If the staging deploy rejects the value, lower those three to 60 and their `--max-time` in `cron-jobs.yml` to 90. (2) The schedule: the next `hourly` run of **Cron Jobs** in GitHub Actions should show _Process payouts_, _Process service payouts_ and both stale-processing detectors, which used to run in `daily`. Every step now continues on error, and a final _Check job status_ step turns the job red if any of them failed.

**A6. Vercel Git integration (R-ARCH-06).** `vercel.json` now sets `git.deploymentEnabled` to `false` for `main` and `develop`, so only the gated workflows deploy those branches. The repo can't show whether the Vercel project's Git integration was ever connected. Open Vercel → Project → Settings → Git and confirm that automatic deploys for those branches are off, whether because the integration was never connected or because it honors the new setting. If the deploy errors on the `git` key, stop and check the dashboard.

**A7. One pinned deploy per push (R-ARCH-06).** `deploy.yml` and `deploy-staging.yml` now fire on both **CI/CD Pipeline** and **E2E Tests**, and deploy only when both passed on the same commit. **`workflow_run` workflows run from the default branch's copy**, so neither change takes effect until it's on `main`. After that, push to `develop` and then to `main`. Each push should produce two **Deploy** runs: the first (whichever upstream finishes first) logs "Not deploying on this trigger", and the second deploys. The Vercel deployment's `githubCommitSha` metadata must match the pushed commit. If `check-ci` fails on reading workflow runs, the `GITHUB_TOKEN` lacks `actions: read` under the org policy. Report that; don't widen the token.

**A8. Service refund backfill (UAT 2026-10-26).** Before 58972c46, cancelling a service booking saved the refund only on `service_bookings`, so `payments` stayed `succeeded` with a null `refund_amount` and payment history showed "Paid". Service dispute refunds recorded nothing on either table. The `charge.refunded` webhook would have filled the payment row, but on staging it never did, so check prod's webhook subscription too. Run [`a8-backfill-service-refunds.sql`](a8-backfill-service-refunds.sql): first its preview counts at the bottom, then the script, which is idempotent and touches only rows whose `refund_amount` is null. Staging preview on 2026-10-27: Part A 10 rows, Part B 0. If prod's preview is 0, mark prod N/A.

**A9. Store-review demo (HOA-114).** Apple and Google reviewers need a login inside a real community. `app-store-demo.seed.ts --review` builds "Maple Ridge" in its own network (`app-store-demo`), which Kansas City Metro members can't see: 5 users (`dustinwalkup+demo-*@gmail.com`, ids `demo-*`), 15 items, 7 services, 4 needs and 2 message threads. Review mode writes no rentals, bookings, payments or reviews, so the crons have nothing to act on and the admin revenue numbers stay real. The script refuses the full set on `ep-orange-unit`. The reviewer login is `dustinwalkup+demo-jordan@gmail.com`; its password is in Play Console → Sign in details. The avatars live in prod's Blob store under `app-store-demo/images/mock/users/`, because the website's image optimizer rejects `www.hoador.com` URLs (not in `remotePatterns`). To reset it, re-run with `--review` plus `DEMO_ASSET_ORIGIN=https://hvom5mpictiugrk9.public.blob.vercel-storage.com/app-store-demo` and the same `DEMO_VIEWER_PASSWORD`; `--clean` removes the rows but not the five avatar blobs. Anything a reviewer creates there (a listing awaiting approval, a pending request) shows up in the admin queues.

## Standing rules

- **Never run `drizzle-kit push` against staging or prod.** `rental_requests_no_overlap` exists only in migration 0072's SQL, not in the Drizzle schema. Push leaves an existing constraint alone (verified 2026-09-24) but never creates it. A database built with push (the local e2e DB, a fresh Neon branch) is missing it until you run the 0072 SQL by hand.
- **Never run the dev seeds against prod.** They were fixed to respect the constraint, but `rentals.seed.ts` only avoids clashes within its own batch, not with rows already in the database. The one exception is `app-store-demo.seed.ts --review` (A9).

## Known follow-ups (not blocking, but prod-relevant)

- ~~The admin delete doesn't guard the `system` user~~ — fixed in R-DB-01 (409). It still shows in the admin user list.
- **Behavior change to expect after R-PRIV-09:** a deleted account's push rows are gone, not `is_active = false`. Its listings are archived (`is_active = false`) with no images, and its closed-dispute evidence photos become the text `[Photo removed — account deleted]`. Watch for the ops alerts `account_deletion_blob_delete_failed` (a blob is still public; delete it by hand) and `account_deletion_open_dispute_evidence_retained` (should never fire; it means `getDeletionBlockers` let a user with an open dispute through).
- **Behavior change to expect after R-DB-01:** deleting a listing that ever had a rental request archives it (`is_active = false`), and it shows in the owner's Archived tab. Superadmin hard-delete of a user with payments or rental requests returns 409, so those accounts can only be suspended or deactivated.
