# Content Safety: Reporting and Blocking - Test Plan

> **Status:** Draft for approval (2026-11-30).
> **Inputs:** `1-requirements.md` and `2-design.md` (approved 2026-11-30), `3-tasks.md` (draft).
> **Linear:** HOA-127. This feature gates App Store and Google Play submission, so its store-critical tests join the UAT launch minimum.

## 1. Approach

Three questions decide how each requirement is tested:

1. **Is it SQL?** Feed filters, the fan-out, the duplicate-report index and the removal paths are SQL, and a mocked database would pass whatever the predicate says. These run against **real Postgres** as `*.integration.test.ts` files.
2. **Is it a rule about who can do what?** Route tests cover it. They mock the session module (`@/features/auth/utils/session`), per `CLAUDE.md`, and run in the default suite.
3. **Is it something a person sees?** Component tests cover the screens (web admin and mobile). UAT on devices covers what only a device and two real accounts can show.

**Every block test runs in both directions.** Each one uses a shared scenario with a viewer V, an owner O and a control user X, under four states: no block, V blocked O, O blocked V, and both. The assertion is the same in every blocked state, and X always sees O's content. This catches the most likely bug, a predicate that checks only one direction.

**Tests are written first** (`.ai/AI-tdd-methodology.md`):

- Each task begins with a failing test for its acceptance criteria.
- For the enforcement tasks (3.x), the first failing test is the two-direction integration test.
- **Mutation checks** confirm the tests bite. After each predicate or point check is green, remove it, confirm a named test fails, and restore it. Record each check in the task's notes. This is the same practice as Epics 2 and 14.

## 2. Test levels and tooling

| Level                     | Tool and location                                                                                      | Runs                                                                                            | Covers                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Web unit                  | Vitest, mocked DB, `__tests__/` next to the code                                                       | `bun run test:run`; CI `ci` job                                                                 | Services, text filter, email builder, target resolvers, error mapping                                               |
| Web route                 | Vitest, session module mocked                                                                          | same                                                                                            | Every new route; every existing route this feature gates                                                            |
| Web integration           | Vitest, real Postgres, `src/**/*.integration.test.ts` (`vitest.integration.config.mjs`)                | `docker compose up -d && bun run db:push:e2e && bun run test:integration`; CI `integration` job | Feed and fan-out predicates, `UserBlockDAL`, `ContentReportDAL`, removal paths, account deletion, the Req 7.6 guard |
| Web component             | Vitest + happy-dom                                                                                     | `bun run test:run`                                                                              | Admin queue, detail and resolve dialog                                                                              |
| Web end-to-end            | Playwright, `e2e/content-safety/`                                                                      | `bun run test:e2e`; CI `e2e-tests` workflow                                                     | One flow from report to resolution (§ 8)                                                                            |
| Mobile unit and component | jest-expo, React Native Testing Library, MSW (`src/test/msw-server.ts`, `onUnhandledRequest: 'error'`) | `npm run test`                                                                                  | Sheets, entry points, banners, Settings, form errors, hooks                                                         |
| Mobile contract           | jest, `src/api/contract/__tests__/`                                                                    | same                                                                                            | New schemas and their permissive defaults                                                                           |
| UAT                       | Manual on devices plus the web admin; suite in `hoador-mobile/docs/uat`                                | Per `UAT_SOLO_PLAYBOOK.md`                                                                      | Cross-account behavior, notifications, emails, the App Review path (§ 9)                                            |

## 3. Environments and test data

**Local and CI**

- The Docker Postgres database from `docker compose up -d`, schema pushed with `bun run db:push:e2e`. `.env.test` supplies `DATABASE_URL`. Integration tests truncate the tables they touch.
- **Parallel sessions share this database** (see memory), so don't run integration suites from two sessions at once.

**New fixture builders** in `src/test/integration/`:

- `blockScenario()`: V, O and X in one community, with every one able to see the others, plus a `setDirection('none' | 'v_blocks_o' | 'o_blocks_v' | 'both')` helper.
- `makeReport({targetType, …})` and `makeOpenReports(n, target)`.
- `suspend(userId)` and `unsuspend(userId)`, which go through `AdminUserService.setStatus` so the side effects are real.
- Seeded content for O: one approved listing, one active service listing, one open need, one released review, and a profile with bio and photo.

**Text filter test term.** Add a harmless sentinel, `hoadorblockedtermtest`, to `BLOCKED_TERMS`. Automated tests and UAT type it instead of a real slur. It is meaningless in normal text, so it can't cause a false positive in production. (This adds one bullet to task 6.1.)

**Staging (UAT)**

- Personas from `hoador-mobile/docs/uat/UAT_TEST_PLAN.md`: **A** (New Renter) and **B** (Established Owner) in the same community, each with a password login so two devices can be signed in at once. **Admin** on the web admin.
- **Support email:** report emails go to support@hoador.com on every environment, staging included (decided 2026-12-01). `CONTENT_REPORT_NOTIFY_EMAIL` can override it later. The tester needs access to that inbox.
- **Shared rental:** a pending request, an approved rental and an active rental between A and B, for SAFETY-009. The lifecycle fixture seed already creates these; see `staging-uat-accounts` in memory.

## 4. Mocks and stubs

| Dependency           | Strategy                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Session              | Route tests mock `@/features/auth/utils/session` (repo convention), never `route-helpers`                         |
| Postgres             | Mocked in unit and route tests; **real** in integration tests. Never mock it to test a predicate.                 |
| Resend (`sendEmail`) | Mocked; tests capture subject, HTML and text and inspect them                                                     |
| Push, Expo push      | Mocked (`expo-server-sdk`, `web-push`), as in the existing notification tests                                     |
| Vercel Blob          | Mocked; tests assert `deleteFromBlob` is called only for the user's own blob URL                                  |
| Stripe               | Mocked in the Req 7.6 guard (approve and accept touch Stripe; the guard is about the block check, not the charge) |
| `after()`            | Run inline in tests, so emails and notifications are observable                                                   |
| Mobile API           | MSW handlers per endpoint, built from the design's shapes, plus fixtures in `src/test/fixtures/safety.ts`         |

## 5. Coverage goals

- **Every acceptance criterion** in `1-requirements.md` has at least one automated test, except the ones the matrix (§ 6) marks **UAT only**. Those need a device, an inbox or two people.
- **New modules** (`src/features/safety/**`, `src/dal/user-block.dal.ts`, `src/dal/content-report.dal.ts`, `src/dal/safety-sql.ts`, `src/lib/moderation/**`, `hoador-mobile/src/features/safety/**`) target **≥ 90% of lines and branches** in the default suites. Integration tests prove the SQL but aren't counted, because the coverage run doesn't include them.
- **Each enforcement site** in design § 1 and § 2 has a two-direction test and a recorded mutation check. This target counts sites, not lines.

## 6. Requirements → tests

Levels: **U** unit, **R** route, **I** integration (real PG), **C** component, **E** Playwright, **M** mobile component, **K** mobile contract, **UAT** manual.

### Requirement 1: Report content and users

| Criterion                                 | Tests                                                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1.1 Report on all six surfaces            | M: listing, service, need detail (`ReportLink`); `ReviewRow` on four screens; profile and conversation menus. UAT: SAFETY-001, -002, -003, E2E-017                             |
| 1.2 Not on own content                    | M: each surface hides the entry point for the owner. R: `CANNOT_REPORT_OWN_CONTENT`. UAT: SAFETY-004                                                                           |
| 1.3 Reasons and note rule                 | M: six reasons; note required for Something else; 1,000-character limit. R: note 1,000 accepted, 1,001 rejected with `details.field = "note"`; `other` without a note rejected |
| 1.4 Report recorded                       | R + I: row fields after `POST /api/reports`                                                                                                                                    |
| 1.5 Snapshot                              | U: one resolver test per target type, checking the snapshot shape. I: the snapshot survives the owner editing and then deleting the listing                                    |
| 1.6 Conversation evidence                 | U: last 50 messages, in order; 51 messages store only the newest 50; a non-participant gets 404                                                                                |
| 1.7 Not found or not visible              | U + R: missing, invisible community, unapproved listing, unreleased review, hidden review, blocked or suspended owner all give 404 with the same body as a missing item        |
| 1.8 Duplicate                             | I: the partial unique index; a second open report returns the first; after resolution a new report is allowed. R: 200 with the same shape                                      |
| 1.9 Daily limit                           | R: 20 succeed, the 21st gets 429 `REPORT_LIMIT_REACHED`; reports older than 24 hours don't count. M: the 429 copy                                                              |
| 1.10 Confirmation and Also block          | M: done copy; the offer is shown when `isBlocked` is false and hidden when true. UAT: SAFETY-001                                                                               |
| 1.11 Terms link                           | M: the link opens `legalDocumentUrl('tos')`                                                                                                                                    |
| 1.12 No notification to owner or reporter | R: no `sendNotification` call to the owner or the reporter on create, or to the reporter on resolve                                                                            |
| 1.13 Review about me                      | U + M: a review whose reviewee is the reporter is reportable, including from My reviews                                                                                        |

### Requirement 2: Support email

| Criterion                           | Tests                                                                                                             |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 2.1 Email per report                | U: recipient (env var and its fallback), subject, link. UAT: SAFETY-001 (the email arrives)                       |
| 2.2 No content in email             | U: the HTML and text bodies contain none of the note, snapshot strings or message text (asserted per target type) |
| 2.3 Failure doesn't fail the report | R: `sendEmail` fails → still 201, `captureNonCriticalError` called                                                |
| 2.4 Email per additional reporter   | R: a second reporter on the same target → second email; the same reporter again → no email                        |

### Requirement 3: Admin reports queue

| Criterion                                  | Tests                                                                                                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.1 Admin-only page                        | R: non-admin → 403 on every admin route. E: a non-admin redirected away from `/admin/dashboard/reports`                                                                                     |
| 3.2 Ordering, columns, filters             | I: `listForAdmin` ordering and filters. C: columns and filter control                                                                                                                       |
| 3.3 Overdue after 24 hours                 | C: the badge at 23 h 59 m and at 24 h 1 m (fixed clock)                                                                                                                                     |
| 3.4 Detail contents                        | R: other reports on the target, snapshot, current state (still exists, moderation state, text), reported-user and reporter counts. C: panels render; a gone target shows "No longer exists" |
| 3.5 Outcomes                               | U: each outcome; no removal outcomes for a conversation; removal reason required. C: dialog options per target type                                                                         |
| 3.6 Resolve all open reports on the target | I: three open reports on one target resolved together, each stamped with admin, time, outcome and note                                                                                      |
| 3.7 Audit entry                            | U + I: an `audit_logs` row with `content_report.resolved` and the metadata                                                                                                                  |
| 3.8 Dashboard count and oldest age         | R: badges `openReports`; summary in the list response. C: widget, highlighted over 24 hours                                                                                                 |

### Requirement 4: Remove reported content

| Criterion                        | Tests                                                                                                                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4.1 Listing → rejected           | I: an **approved** listing becomes `rejected` with the reason and a `review_events` row (today's reject path refuses this, F3). R: `listing_rejected` notification. UAT: SAFETY-013       |
| 4.2 Service → denied             | I: an **active** service becomes `denied` with the reason and a review event. R: `service_listing_rejected` notification                                                                  |
| 4.3 Need → deleted, admin reason | I: `closed`, `close_reason=admin`, `closed_at`, `deleted_at` all set; gone from feed and detail. U: `content_removed` notification                                                        |
| 4.4 Review hidden                | I: gone from profile list, booking detail, `getAggregate` and the cached aggregate (recomputed); the row is kept. U: reviewer notified                                                    |
| 4.5 Profile cleared              | I: `bio`, `profileImageUrl` and `image` are null. U: own blob deleted, a Google URL not deleted; user notified. U (task 7.1): re-accepting legal documents doesn't restore a Google photo |
| 4.6 Immediate effect             | I: the next feed or detail read reflects the removal with no cache in between. M: removal surfaces as the existing "No longer available" state                                            |

### Requirement 5: Suspension hides content

| Criterion                           | Tests                                                                                                                                                                              |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5.1 Hidden everywhere               | I: listing search, service browse, needs feed and count, need-linked listings exclude a suspended owner. R: listing, service, need, profile and reviews-by-user details return 404 |
| 5.2 No new contact                  | R: start conversation, rental create and preview, booking create and preview all fail against a suspended owner                                                                    |
| 5.3 Existing transactions unchanged | I: the Req 7.6 guard, repeated with suspension in place of a block where the action is the non-suspended party's                                                                   |
| 5.4 Their reviews stay              | R: a review written by a suspended user still appears on its reviewee's profile                                                                                                    |
| 5.5 Unsuspend restores              | I: suspend, then unsuspend; everything is visible again with its earlier moderation state                                                                                          |
| 5.6 Every suspension                | I: suspending through `PATCH /api/admin/users/[userId]` and through bulk actions hides content the same way. UAT: SAFETY-015                                                       |

### Requirement 6: Block a user

| Criterion                      | Tests                                                                                                                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6.1 Entry points               | M: profile and conversation menus; hidden on your own profile; the report confirmation offers Block                                                                   |
| 6.2 Confirmation copy          | M: exact copy, no em dashes                                                                                                                                           |
| 6.3 Shared transaction warning | U: preflight true for pending, approved and active in either role, false for completed and cancelled. M: the extra line and the Contact support link. UAT: SAFETY-009 |
| 6.4 Recorded, idempotent       | I: `block` twice → one row. R: 201 then 200                                                                                                                           |
| 6.5 No self-block              | R: `CANNOT_BLOCK_SELF`. I: the database check constraint                                                                                                              |
| 6.6 Not notified               | R: blocking sends no notification, email or push                                                                                                                      |

### Requirement 7: What a block does

Every row runs the two-direction scenario (§ 1).

| Criterion                          | Tests                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7.1 Feeds                          | I: listing search (page **and** count), service browse, needs feed and count, need-linked listings. Admin listing search is unaffected. UAT: SAFETY-007                                                                                                                                                                                                                                               |
| 7.2 Details look missing           | R: listing, service, need, profile and reviews-by-user return 404 **with a body identical to a missing item's**. Profile returns 404, not 403 (D-CS-11)                                                                                                                                                                                                                                               |
| 7.3 No messages                    | R: start and send fail with `MESSAGING_UNAVAILABLE`. M: toast plus banner refetch. UAT: SAFETY-008                                                                                                                                                                                                                                                                                                    |
| 7.4 Thread stays, reply state      | R: `canReply` and `blockedByViewer` for blocker, blocked person, both ways and suspended counterparty. M: the four-state banner order. UAT: SAFETY-008                                                                                                                                                                                                                                                |
| 7.5 No new requests or bookings    | R: create and preview fail both ways. UAT: SAFETY-011                                                                                                                                                                                                                                                                                                                                                 |
| 7.6 Existing transactions continue | **I (the guard):** after a block in each direction, a pending request can be approved, declined and cancelled; a pending booking can be accepted, declined and cancelled; an active rental can be started and ended, with condition reports; a completed one can be reviewed and disputed. **Mutation check:** putting the block check inside `canViewOwnerItem` must fail this test. UAT: SAFETY-009 |
| 7.7 No need notifications          | I: no in-app row and no push target across a block; an unblocked neighbor gets both. U: `notifyRequesterListingLive` and `linkListingToNeed` skip                                                                                                                                                                                                                                                     |
| 7.8 Reviews unaffected             | R: a blocked pair can still submit reviews for a completed booking; reviews still show on third parties' views and on booking detail                                                                                                                                                                                                                                                                  |
| 7.9 Every client                   | E: the Playwright flow checks the **website's** listing page returns not-found for a blocked viewer (§ 8)                                                                                                                                                                                                                                                                                             |
| 7.10 Same query                    | I: `notBlockedWith` renders as a single uncorrelated subquery (asserted on the generated SQL). Performance check in § 10                                                                                                                                                                                                                                                                              |

### Requirement 8: Blocked people and unblock

| Criterion                     | Tests                                                                                                                                                |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8.1 The list                  | R: newest first, with name, photo and date. M: list, empty state, error with retry                                                                   |
| 8.2 Unblock ends effects      | I: after unblocking, the effects in 7.1 to 7.5 are gone. **Edge:** with blocks both ways, removing one leaves every effect in place. UAT: SAFETY-010 |
| 8.3 Unblock from conversation | M: the banner's Unblock calls the same mutation and the composer returns                                                                             |
| 8.4 Only blocks you created   | R + I: V's list never includes people who blocked V                                                                                                  |

### Requirement 9: Text filter

| Criterion                        | Tests                                                                                                                                                                                                                             |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 9.1 Rejected without saving      | R: need create and edit, review submit, `PATCH /api/profile`, `POST /api/onboarding`, `PATCH /api/services/providers/[userId]`, each with the sentinel term. Nothing is written (DAL write not called)                            |
| 9.2 Shown on the field           | R: body is `{error, code: "CONTENT_NOT_ALLOWED", details: {field}}`. M: need form, profile edit, onboarding and the review sheet show it under the field. UAT: SAFETY-016                                                         |
| 9.3 Whole word, case-insensitive | U: matches in any case and next to punctuation; **no match** inside a longer word; the pinned list of everyday phrases passes ("stopcock", "drill bit", "nailed it", "hose bib", "screw gun"); Unicode look-alikes are normalized |
| 9.4 Not on messages or listings  | R: a message, a listing and a service listing containing the sentinel term are accepted                                                                                                                                           |
| 9.5 Every client                 | Covered by 9.1 (server-side)                                                                                                                                                                                                      |

### Requirement 10: Account deletion

| Criterion           | Tests                                                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 10.1 Blocks deleted | I: after `anonymizeUser`, no `user_blocks` row has the user on either side; the other person's other blocks remain. UAT: SAFETY-018 |
| 10.2 Reports kept   | I: reports by and against the user remain, still point to the anonymized row, and open ones still appear in the queue               |

### Non-functional requirements

| NFR                | Tests                                                                                                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Server authority | Covered by the R and I rows above; mobile tests use MSW 404s and errors, never client-side filtering                                                                                         |
| 2 Performance      | § 10                                                                                                                                                                                         |
| 3 Privacy          | U: email bodies (2.2). R: snapshots and notes only on admin routes; a 404 body never echoes the block. U: no snapshot or note in `console`/logger calls or `captureNonCriticalError` context |
| 4 Audit            | 3.7                                                                                                                                                                                          |
| 5 Contracts        | K: each schema; the conversation fields' defaults when absent; `tolerantEnum` maps an unknown reason to `unknown`                                                                            |
| 6 Migration        | Task 1.2's SQL review; `bun run test:integration` runs against the pushed schema                                                                                                             |
| 7 Testing          | This plan                                                                                                                                                                                    |
| 8 Accessibility    | M: every control in the sheets and the Blocked people screen has an accessible label and role. UAT: SAFETY-019 (VoiceOver and TalkBack)                                                      |

## 7. Edge cases and errors worth naming

Each one is already in the matrix; they're listed so none is lost in implementation.

- **Blocks both ways**, then one person unblocks: every effect stays (8.2).
- **Blocked and suspended at once:** still 404, and lifting either alone doesn't reveal content.
- **The target disappears before resolution:** `resolve` records the outcome and skips removal (design § Error Handling).
- **Two admins resolve the same target at once:** one 200 and one 409 (I, with two connections, as the existing race tests do).
- **A non-superadmin suspends an admin:** 403. A superadmin can.
- **An anonymized (deleted) reporter or reported user:** the queue still renders them as the anonymized name.
- **A report on a listing whose owner later blocks the reporter:** the report stays valid and resolvable.
- **Boundaries:** note 1,000/1,001 characters; reports 20/21; overdue 24 hours ± 1 minute; conversation evidence 50/51 messages.
- **An older app build against the new server:** `canReply` and `blockedByViewer` are ignored, and a send returns `MESSAGING_UNAVAILABLE`, which reaches the generic error toast. Covered by the contract defaults (K) plus an MSW test with the fields absent.
- **A newer app build against an older server:** the fields are absent, so they default to permissive values (K).

## 8. Web end-to-end (Playwright)

One spec, `e2e/content-safety/reports.spec.ts`, using the existing `e2e/` helpers and the e2e-only `src/app/api/test/*` seed routes:

1. Seed V and O in one community, with an approved listing owned by O, and an admin.
2. As V, `POST /api/reports` on the listing (request context; the website has no report button in v1).
3. As admin, open `/admin/dashboard/reports`, see the report with its age, open it, choose **Remove content**, enter a reason and confirm.
4. As O, the listing shows as needing changes, with the reason.
5. As V, `POST /api/blocks` on O, then open O's listing page on the **website**: it shows not-found (Req 7.9).

This needs task **5.9** (added to `3-tasks.md`).

## 9. UAT

A new category, **SAFETY**, is added to `hoador-mobile/docs/uat/UAT_TEST_CASES.md` under milestone "10 · Security & privacy". `tools/uat-sync.mjs` gains the prefix, and **SAFETY joins `LAUNCH_TIER2_CATEGORIES`**, so its P1 tests count toward the launch minimum, as the AUTH, RENT, PAY, SVCBOOK and SEC P1s do. That is task **11.4** (added to `3-tasks.md`). The cases are written after the screens exist, so their steps match the real UI. IDs come from `uat-sync.mjs next-id`. The planned set:

| ID         | Test                                                                                                                                                       | Priority | Users     | Launch minimum      |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------- | ------------------- |
| E2E-017    | App Review path: on one device, find Report on every surface, report, block, find the Blocked people list, unblock, open the Terms and Contact support     | P0       | 1 + admin | Yes, both platforms |
| SAFETY-001 | Report a listing: reason, note, confirmation, Also block offered; support email arrives; report in the admin queue                                         | P0       | 2 + admin | Yes                 |
| SAFETY-002 | Report a service listing, a need and a review (including one about you)                                                                                    | P1       | 2 + admin | Yes                 |
| SAFETY-003 | Report a profile and a conversation; the admin sees the conversation's messages                                                                            | P1       | 2 + admin | Yes                 |
| SAFETY-004 | No Report or Block on your own content or profile                                                                                                          | P1       | 1         | Yes                 |
| SAFETY-005 | Something else needs a note; the note stops at 1,000 characters                                                                                            | P2       | 1         | No                  |
| SAFETY-006 | Reporting the same thing twice makes one report and one email                                                                                              | P2       | 1 + admin | No                  |
| SAFETY-007 | Block from a profile: each person's listings, services and needs disappear for the other; old links show "No longer available"                             | P0       | 2         | Yes                 |
| SAFETY-008 | Block from a conversation: blocker sees "You blocked [name]." with Unblock; the other sees "You can't reply to this conversation."; sending fails for both | P0       | 2         | Yes                 |
| SAFETY-009 | Block with a shared active rental: the warning shows; the rental still starts and ends; a pending request can still be accepted                            | P0       | 2         | Yes                 |
| SAFETY-010 | Blocked people list and unblock: everything comes back                                                                                                     | P0       | 2         | Yes                 |
| SAFETY-011 | A blocked person can't request a rental or book a service from an old link                                                                                 | P1       | 2         | Yes                 |
| SAFETY-012 | No new-need notification across a block                                                                                                                    | P2       | 2         | No                  |
| SAFETY-013 | Admin removes a reported listing: the owner sees Changes needed with the reason, edits, and it goes back for approval                                      | P0       | 2 + admin | Yes                 |
| SAFETY-014 | Admin removes a need, a review and a profile: each disappears and the owner is told why                                                                    | P1       | 2 + admin | Yes                 |
| SAFETY-015 | Admin suspends a reported user: they're signed out and their content disappears; unsuspending restores it                                                  | P0       | 2 + admin | Yes                 |
| SAFETY-016 | The text filter stops the test term in a need, a review and a bio, with the message under the field                                                        | P1       | 1         | Yes                 |
| SAFETY-017 | The 21st report in a day shows the daily-limit message                                                                                                     | P3       | 1         | No                  |
| SAFETY-018 | Deleting your account removes your blocks                                                                                                                  | P2       | 2         | No                  |
| SAFETY-019 | VoiceOver and TalkBack can operate the report sheet, the block sheet and the Blocked people screen                                                         | P2       | 1         | No                  |

**Regression re-runs:** this feature changes code under existing flows, so also re-run the existing P0 tests in **MSG** (send, start from a listing), **RENT** and **SVCBOOK** (request, approve, accept), **NEED** (feed, detail, linked listings), **REVIEW** (submit, display), **PROFILE** (edit, public profile), **SETTINGS** (the deletion flow) and **SEC-008** (invisible listings). Most are already in the launch minimum.

## 10. Performance check (NFR 2)

On staging, with a viewer who has 0 blocks and then 25:

- `EXPLAIN (ANALYZE, BUFFERS)` for `searchListings` and `listFeed`, before and after the change. The plan must show the block subquery evaluated once (a hashed subplan), with no sequential scan on `user_blocks`.
- The timings of the browse and needs feed endpoints, 20 runs each.
- **Pass:** median time within 10% of before, or under 20 ms added. Record the numbers in `5-implementation-notes.md`.

## 11. Security testing

- **Authorization:** every admin route refuses non-admins; reports, blocks and the block list act only as the caller (R).
- **No disclosure:** a blocked person's 404 is byte-identical to a missing item's (R). `canReply: false` never comes with a reason (R). The block list never shows who blocked you (R + I).
- **No enumeration:** reporting something you can't see returns 404 (R).
- **Private content stays private:** the email check (U); no snapshot or note in logs, Sentry context or push payloads (U); the existing push-payload allowlist is unchanged (U).
- **Abuse:** the daily cap and the dedupe (R + I).
- **Input:** a report note containing markup is stored and shown as text in the admin UI (C), as SEC-009 checks for the app.

## 12. CI

- The default suite and the integration job already run on every push (`.github/workflows/ci.yml`). The new `*.integration.test.ts` files are picked up by the existing glob, so CI needs no change.
- The Playwright spec runs in the existing `e2e-tests` workflow.
- Mobile tests run in the mobile repo's CI.

## 13. Exit criteria

HOA-127 is ready for submission when:

1. Every automated test in this plan is green in CI, in both repos.
2. Every mutation check in § 1 is recorded in its task.
3. The SAFETY launch-minimum tests and E2E-017 pass on **iPhone and Android** against staging, and the regression re-runs in § 9 pass.
4. The § 10 performance numbers are recorded and within the limit.
5. Migration 0078 is applied on prod and the web change is deployed **before** the app is submitted, and SAFETY-001, -007 and -013 are spot-checked on production with internal accounts.
6. The "Outside Engineering" items in `1-requirements.md` are done, including the Terms update that defines objectionable content.
