# Content Safety: Reporting and Blocking - Implementation Tasks

> **Status:** Approved 2026-11-30. Web sections 1-7 and mobile 8-11.3 code-complete. Committed: wave 1 (web `1bd11c1a`, mobile `2d6fe8b`), wave 2 (web `7cdf5f51`), wave 3 (web `fd3b1bf5`). 0078 and the web change on staging 2026-12-01. Mobile on staging by iOS OTA (`c7725f69`) and the device pass on iPhone passed 2026-12-01 (report a listing, admin removal, block from a chat incl. the shared-rental notice, Blocked people, unblock). 11.4 done 2026-12-01 (E2E-018 and SAFETY-001 to 019; launch minimum 157 to 171), uncommitted in hoador-mobile, with the Req 9.2 filter copy fix in web `src/dal/errors.ts` (uncommitted). On prod 2026-12-01 (web deploy and 0078, cutover M7). Left: the UAT run and the NFR 2 perf check. No Android device pass (user decision 2026-12-01).
> **Inputs:** `1-requirements.md` (approved 2026-11-30, amended at design approval), `2-design.md` (approved 2026-11-30), `4-test-plan.md` (draft; it names the test for every acceptance criterion).
> **Linear:** HOA-127. Blocks HOA-110 and HOA-111.

## Conventions

- **Sizes:** S, M or L. One session is about an S or an M. L tasks are already split into subtasks.
- **Repos:** sections 1 to 7 are in `hoador-web` (bun, `develop` branch, conventions in `CLAUDE.md`). Sections 8 to 11 are in `hoador-mobile` (feature branch off `main`, conventions in `AGENTS.md`). This file is the index for both. Mobile generates its micro-plan into `hoador-mobile/specs/mobile-app/tasks/content-safety.md` at kickoff, per that repo's just-in-time convention.
- **References:** `_Requirements: x.y_` points to `1-requirements.md`. `NFR n` points to its Non-Functional Requirements. `D-CS-n` points to a design decision.
- **Definition of done, every task:**
  - Tests are written first (`.ai/AI-tdd-methodology.md`), and the referenced acceptance criteria pass.
  - Web: `bun run type-check`, `bun run lint` and the touched tests pass.
  - Mobile: type-check, lint and the touched tests pass.
- **Mutation checks:** every SQL predicate and every point check in sections 2 and 3 is mutation-checked. Remove the predicate or check, confirm a test fails, then restore it. This is the same practice as Epics 2 and 14.
- **Real Postgres:** tests marked _(real PG)_ are `*.integration.test.ts` files, run with `docker compose up -d && bun run db:push:e2e && bun run test:integration` and by CI's `integration` job. These checks are SQL, so mocks would prove nothing. Block tests use the two-direction `blockScenario()` fixture (`4-test-plan.md` § 3).
- **Which test proves what:** `4-test-plan.md` § 6 maps every acceptance criterion to its test level. A task is done when its rows there are green.

## Build order and parallel work

```
1 ──► 2 ──┬──► 3 (3.1–3.8, any order) ──┐
          ├──► 4 ──► 5 ─────────────────┤
          ├──► 6                         ├──► web on staging ──► mobile integration pass
          └──► 7                         │
8 ──► 9 ──► 10 ──► 11  (against MSW, in parallel with 2–7)
```

- Section 1 unblocks everything on the web side. Section 2 unblocks 3, 4 and 6. Section 5 needs 4.
- Sections 3, 6 and 7 are independent of each other and can run in parallel sessions. Parallel sessions share the working tree and the local test database (see memory), so stay on different files.
- The mobile work (sections 8 to 11) builds against MSW handlers written from the design's API shapes, so it doesn't wait on the web work. It needs the web side on staging only for its final integration pass.

---

## Web (`hoador-web`)

- [x] 1. Schema and migration
  - [x] 1.1 Add the new tables, enums and columns (M)
    - `src/db/schemas/safety.schema.ts`: `userBlocks` (composite primary key, reverse index, not-self check) and `contentReports` (four enums, `jsonb` snapshot, the indexes, and the partial unique index `content_reports_open_dedupe_idx`), exactly as in design § Data Models.
    - `blind-reviews.schema.ts`: `hiddenAt`, `hiddenBy`, `hiddenReason`.
    - `_enums.ts`: add `content_removed` to `notificationTypeEnum`. Add `content_removed: "bookings"` to `NOTIFICATION_TYPE_TO_CATEGORY` (`src/features/notifications/lib/notification-type-map.ts`). The existing type-map test covers the new value.
    - `ReportSnapshot` discriminated union in `src/features/safety/types.ts`.
    - Export the new schema from `src/db/schemas/index.ts`.
    - _Requirements: 1.4, 1.5, 1.8, 4.4, 6.4, 6.5; NFR 6_
  - [x] 1.2 Generate and apply migration `0078_content_safety` (S)
    - `bun run db:generate --name=content_safety`. Check the SQL: four `CREATE TYPE`, two `CREATE TABLE`, three `ADD COLUMN`, one `ADD VALUE`. Confirm the new enum value isn't used inside the migration.
    - Apply locally (`db:migrate`). Add a dev / staging / prod row for 0078 to `plans/backend-audit/13-production-cutover.md`.
    - _Requirements: NFR 6_

- [x] 2. Blocking core
  - [x] 2.1 `UserBlockDAL` (M) _(real PG)_
    - `src/dal/user-block.dal.ts` with every method in design § 1: `block` (insert, idempotent on conflict), `unblock` (idempotent), `isBlockedBetween`, `hasBlocked`, `listBlockedBy` (newest first, with name and photo), `getCounterpartyIds` (both directions), `deleteAllForUser(userId, tx)`. Register the singleton in `src/dal/index.ts`.
    - Tests: both directions; idempotency; the database refuses a self-block; `listBlockedBy` returns only blocks the user created.
    - _Requirements: 6.4, 6.5, 8.1, 8.2, 8.4, 10.1_
  - [x] 2.2 `safety-sql.ts` predicates (S) _(real PG)_
    - `notBlockedWith(userCol, fixedUserId)`: an uncorrelated `NOT IN (… UNION ALL …)`. `ownerNotSuspended(statusCol)`. Both take the same `UserRef` shapes as `ownerVisibleToViewerHome`.
    - Tests: a fixture query filters correctly in both directions and leaves unblocked rows alone. It works with a bound id, a Drizzle column and raw `sql`.
    - _Requirements: 5.1, 7.1, 7.10; D-CS-1, D-CS-2_
  - [x] 2.3 `SafetyService` and its errors (M)
    - `src/features/safety/services/safety-service.ts`: `isBlockedBetween`, `assertOwnerReachable` (`NotFoundError` when blocked or the owner is suspended), `assertCanMessage`, `block` (refuses self and unknown users), `unblock`, `getBlockPreflight`. `sharedActiveTransaction` reuses the rental and booking status sets the deletion blockers export (D-E2-8).
    - New errors in `src/dal/errors.ts`: `MessagingUnavailableError` (403, `MESSAGING_UNAVAILABLE`) and `CannotBlockSelfError` (400, `CANNOT_BLOCK_SELF`). Map both in `handleApiError` so the body carries `code`.
    - Unit tests per method, including the preflight with a pending, an approved, an active and a completed transaction in each role.
    - _Requirements: 6.3, 6.4, 6.5, 7.3_
  - [x] 2.4 Block API routes (M)
    - `GET` and `POST /api/blocks`; `GET` and `DELETE /api/blocks/[userId]`. Request and response shapes are in design § 3. Auth through `getAuthenticatedUserResponse`.
    - Route tests: 401; 201 on a new block and 200 on a repeat; 400 `CANNOT_BLOCK_SELF`; 404 for an unknown user; 204 on unblock, repeated or not; the list has newest first and only the caller's own blocks.
    - _Requirements: 6.4, 6.5, 6.6, 8.1, 8.2, 8.4_

- [x] 3. Block and suspension enforcement
  - [x] 3.1 Listing search and service browse (M) _(real PG)_
    - Add `notBlockedWith` and `ownerNotSuspended` to `listingDAL.searchListings` (`listing.dal.ts:833`; the count query and the page query share `whereConditions`) and to `serviceListingDAL.findByCommunityForBrowse` (`service-listing.dal.ts:304`). Skip both in the admin path.
    - Tests: blocker side, blocked side and an unblocked control; the count matches the page; a suspended owner is hidden; lifting the suspension restores visibility (Req 5.5); suspending through `PATCH /api/admin/users/[userId]` hides content too (Req 5.6).
    - _Requirements: 5.1, 5.5, 5.6, 7.1, 7.9, 7.10_
  - [x] 3.2 Needs feed and open-needs count (S) _(real PG)_
    - Add the two predicates to `listFeed`'s `baseWhere` (`neighborhood-needs.dal.ts:319`, raw SQL) and to `countOpenVisibleNeeds` (`:740`). The count query has no user join, so suspension uses an `EXISTS`.
    - Tests: the same matrix as 3.1, for the feed and the dashboard pulse count.
    - _Requirements: 5.1, 7.1, 7.10_
  - [x] 3.3 Need notifications (S) _(real PG for the fan-out)_
    - Add `notBlockedWith` to `bulkCreateForVisibleCommunity` (`notifications.dal.ts:145`) and `getPushTargetsInCommunity` (`:949-952`).
    - `linkListingToNeed` (`neighborhood-needs-service.ts:190-221`): skip the link when the two people have a block.
    - `notifyRequesterListingLive` (`:227-257`): skip the notification when the two people have a block.
    - Tests: a blocked neighbor gets neither an in-app row nor a push for a new need; an unblocked neighbor gets both.
    - _Requirements: 7.7_
  - [x] 3.4 Detail endpoints and pages (M)
    - Call `assertOwnerReachable` for non-owners in `GET /api/listings/[listingId]` (after `canViewOwnerItem`), `GET /api/services/listings/[id]`, `GET /api/needs/[id]` (admins still bypass), `GET /api/services/providers/[userId]` (**before** its visibility check, so it returns 404 and not 403, D-CS-11) and `GET /api/reviews?revieweeId=`.
    - Web pages call `notFound()`: `dashboard/listings/[id]`, `.../rent`, `dashboard/services/listings/[id]`, `.../book`, `dashboard/needs/[id]`, `dashboard/services/providers/[userId]`.
    - Route tests for each endpoint: 404 in both block directions; 404 for a suspended owner; the owner still sees their own items; a review the suspended user wrote still appears on someone else's profile (Req 5.4); reviews on a blocked pair's booking detail are unaffected (Req 7.8).
    - _Requirements: 5.1, 5.4, 7.2, 7.8_
  - [x] 3.5 Linked listings on need detail (S)
    - `getNeedDetail` gains `viewerId`. It drops linked listings whose owner is blocked with the viewer (one `getCounterpartyIds` call) or suspended. Update both callers (the API route and the web page).
    - Tests: a blocked owner's or suspended owner's linked listing is absent; the others remain.
    - _Requirements: 5.1, 7.1_
  - [x] 3.6 New rental requests and bookings, plus the Req 7.6 guard (M) _(real PG for the guard, Stripe mocked)_
    - `rental-quote.ts` (after the `COMMUNITY_NOT_VISIBLE` check, `:146-156`) and `service-booking-quote.ts` (after `:111-121`): call `assertOwnerReachable`. This covers create and preview. Approve and accept are **not** touched (D-CS-1).
    - Route tests: create and preview return 404 in both block directions and for a suspended owner.
    - **Regression guard (Req 7.6):** create a pending rental request and a pending booking, then block in each direction. Approve, accept, decline and cancel still succeed. On an active rental, start, end and the condition report still succeed. On a completed one, review still succeeds. Mutation check: adding the block check to `canViewOwnerItem` must make this test fail.
    - _Requirements: 5.2, 5.3, 7.5, 7.6_
  - [x] 3.7 Messaging (M)
    - Call `assertCanMessage` in the start-conversation path (`POST /api/messages/conversations`, before `findOrCreateConversation`) and in `sendMessageInConversation` (after `requireParticipant`, `messages.dal.ts:880-892`). It fails for a block in either direction and for a suspended recipient.
    - `getConversationDetails` returns `canReply` and `blockedByViewer` (design § 2).
    - Route tests: `MESSAGING_UNAVAILABLE` on start and on send, in both directions; the thread still loads and lists its messages; each field's value for blocker, blocked person, both-way block and suspended counterparty; unblocking restores sending.
    - _Requirements: 5.2, 7.3, 7.4, 8.2_
  - [x] 3.8 Account deletion removes blocks (S) _(real PG)_
    - In `accountDeletionDAL.anonymizeUser`, call `userBlockDAL.deleteAllForUser(userId, tx)` next to the existing hard deletes (`account-deletion.dal.ts:390-407`).
    - Tests: blocks on both sides are gone after deletion; reports by and against the user remain and still resolve to the anonymized user row.
    - _Requirements: 10.1, 10.2_

- [x] 4. Reporting
  - [x] 4.1 `ContentReportDAL` (M) _(real PG)_
    - `src/dal/content-report.dal.ts`: `insertIfNoOpenDuplicate` (`ON CONFLICT DO NOTHING` on the partial index, then select the existing row), `countByReporterSince`, `listForAdmin` (open first, oldest first, cursor, filter by target type, per-target open counts), `getForAdmin`, `claimOpenForTarget(…, tx)`, `countOpen` (count and oldest), `countAgainstUser`, `countByReporter`.
    - Tests: a duplicate open report returns the existing row; a new report is allowed once the old one is resolved; ordering and filters; the claim updates only open rows.
    - _Requirements: 1.4, 1.8, 3.2, 3.6, 3.8_
  - [x] 4.2 Target resolution and snapshots (M)
    - `src/features/safety/lib/report-targets.ts`: one resolver per target type using the gates in design § 2 (listing, service listing, need, review, profile, conversation). Each returns `{ownerId, ownerName, snapshot}` or throws `NotFoundError`. A conversation stores its last 50 messages.
    - Unit tests per type: visible, not visible, missing, a blocked or suspended owner, a hidden or unreleased review, a non-participant on a conversation; the snapshot shape matches `ReportSnapshot`; a review about the reporter is reportable (Req 1.13).
    - _Requirements: 1.5, 1.6, 1.7, 1.13_
  - [x] 4.3 `createReport` and `POST /api/reports` (M)
    - Zod: `targetType`, `targetId`, `reason`, `note` (≤ 1,000, required when the reason is `other`, reported as `details.field = "note"`).
    - Service: reject own content (`CANNOT_REPORT_OWN_CONTENT`); limit 20 reports in 24 hours by table count (`RateLimitedError` with `REPORT_LIMIT_REACHED`, D-CS-5); insert or return the duplicate. The response includes `reportedUser: {id, name, isBlocked}`.
    - Route tests: 201 and 200; each error code; the 21st report in 24 hours gets 429; the owner of the target is not notified (Req 1.12).
    - _Requirements: 1.2, 1.3, 1.4, 1.8, 1.9, 1.10, 1.12_
  - [x] 4.4 Support email for each new report (S)
    - `src/features/safety/notifications/report-created-email.ts`: recipient `CONTENT_REPORT_NOTIFY_EMAIL`, falling back to `support@hoador.com` (add it to `.env.example`). Subject and link to `/admin/dashboard/reports/{id}` as in design § 2. Send through `sendEmail` in `after()`. On failure, `captureNonCriticalError`.
    - Tests: the email goes out for a new report but not for a duplicate from the same reporter; a second reporter on the same target triggers another email (Req 2.4); **the HTML and text contain neither the note nor any snapshot text**; an email failure still returns 201.
    - _Requirements: 2.1, 2.2, 2.3, 2.4; NFR 3_

- [x] 5. Admin resolution and the reports queue
  - [x] 5.1 Extract shared admin helpers (S)
    - Move the owner notification out of `src/app/api/admin/listings/[listingId]/reject/route.ts:125-153` into `sendListingRejectedNotification` (in `src/features/listings/notifications/`). The route calls it; its existing tests still pass unchanged.
    - Extract `AdminUserService.setStatus(actor, targetId, status)` from `PATCH /api/admin/users/[userId]` (the superadmin rule at `route.ts:122-146`, `adminUpdateUser`, the `admin.account_status_change` audit row). The PATCH route and the bulk-actions route both call it; their existing tests still pass.
    - _Requirements: 3.5, 4.1; D-CS-4_
  - [x] 5.2 Remove listings and service listings (M) _(real PG)_
    - `listingDAL.adminRemoveListing(id, adminId, reason, tx)`: `approved` or `pending_review` → `rejected`; append the reason with `appendReviewScalar`; write a `review_events` row (`tool_listing`, `rejected`).
    - `serviceListingDAL.adminRemove(id, adminId, reason, tx)`: `active`, `inactive` or `pending_approval` → `denied`; append the reason; write a review event.
    - Tests: a live listing and a live service are removed (the exact case today's reject path refuses, F3); already-removed content is left alone; an owner edit afterwards resubmits it for review as today.
    - _Requirements: 4.1, 4.2, 4.6_
  - [x] 5.3 Remove needs, hide reviews, clear profiles (M) _(real PG)_
    - `neighborhoodNeedsDAL.adminRemoveNeed(id, tx)` sets `closed`, `close_reason=admin`, `closed_at` and `deleted_at` together.
    - `blindReviewDAL.hide(id, adminId, reason, tx)`. Add `hidden_at IS NULL` to `findReleasedByReviewee`, `findReleasedByBooking`, `getAggregate` and `userDAL.updateReviewAggregate`.
    - `userDAL.adminClearProfile(userId, tx)` nulls `bio`, `profileImageUrl` and `image`.
    - Tests: a removed need is absent from feed and detail; a hidden review is absent from profile, booking detail and both aggregate paths, and the cached aggregate is recomputed; a cleared profile has no bio or photo.
    - _Requirements: 4.3, 4.4, 4.5, 4.6_
  - [x] 5.4 `content_removed` notifications (S)
    - `sendContentRemovedNotification({userId, targetType, reason})` for needs, reviews and profiles, through `sendNotification` with type `content_removed`. The message carries the reason.
    - Tests: copy per target type; the in-app row is always created.
    - _Requirements: 4.3, 4.4, 4.5_
  - [x] 5.5 `ContentReportService.resolve` (M)
    - Validation: a removal reason (`rejectionReasonSchema`) is required for removal outcomes; conversations refuse removal outcomes.
    - One transaction: claim (`REPORT_ALREADY_RESOLVED` when nothing is claimed), remove by target type, suspend through `AdminUserService.setStatus`, write `audit_logs` (`content_report.resolved`).
    - After commit: the owner notification (5.1 or 5.4 helper), and a profile-photo blob delete only when `isOwnBlobUrl`.
    - Tests: every outcome × target type; all open reports on the target are resolved together; a non-superadmin suspending an admin gets 403; concurrent resolves produce one winner and one 409; content that is already gone is resolved without error; the audit row's contents.
    - _Requirements: 3.5, 3.6, 3.7, 4.1–4.6, 5.1_
  - [x] 5.6 Admin report API routes (M)
    - `GET /api/admin/reports`, `GET /api/admin/reports/[reportId]` (the current-state reader uses no viewer filters, D-CS-13), `POST /api/admin/reports/[reportId]/resolve`. Add `openReports` to `GET /api/admin/badges`.
    - Route tests: a non-admin gets 403; list ordering, filters and the summary; detail includes the other reports on the target, the snapshot, the current state, and the counts for the reporter and the reported user; resolve error codes.
    - _Requirements: 3.1, 3.2, 3.4, 3.5, 3.8; NFR 3_
  - [x] 5.7 Reports queue page, sidebar and dashboard widget (M)
    - `src/app/admin/dashboard/reports/page.tsx` (Open and Resolved tabs) and `src/features/admin/components/content-reports/reports-queue.tsx` (target, reason, age, open count on the target, an Overdue badge after 24 hours, a filter by target type).
    - A "Reports" sidebar item with the `openReports` badge (`admin-sidebar.tsx`). `ReportsSummaryWidget` on `src/app/admin/dashboard/page.tsx`, highlighted when the oldest open report is over 24 hours.
    - Hooks `useAdminReports`. Component tests for the overdue badge, the tabs and the empty state.
    - _Requirements: 3.1, 3.2, 3.3, 3.8_
  - [x] 5.8 Report detail page and resolve dialog (M)
    - `src/app/admin/dashboard/reports/[reportId]/page.tsx`, `report-detail.tsx` (the snapshot, the current state, the reporter and reported-user panels, the other reports), and `resolve-report-dialog.tsx` (outcome radio, removal reason shown only for removal outcomes, internal note), modeled on `listing-review-decision-dialog.tsx`.
    - Hooks `useAdminReport` and `useResolveReport` (invalidating `["admin","reports"]` and `["admin","badges"]`). Component tests: no removal options for a conversation; the removal reason is required; a 409 refetches; a note containing markup shows as text.
    - _Requirements: 3.4, 3.5, 3.6_
  - [x] 5.9 Playwright flow from report to resolution (S)
    - `e2e/content-safety/reports.spec.ts`, using the existing `e2e/` helpers and the e2e-only seed routes. The steps are in `4-test-plan.md` § 8: report through the API, resolve in the admin UI, the owner sees the reason, and a blocked viewer gets not-found on the **website's** listing page.
    - Add any seed route it needs under `src/app/api/test/*`, keeping the existing `E2E_TEST` guard.
    - _Requirements: 3.1, 3.5, 4.1, 7.9_

- [x] 6. Text filter
  - [x] 6.1 `blocked-terms` module and `ContentNotAllowedError` (S)
    - `src/lib/moderation/blocked-terms.ts`: `BLOCKED_TERMS` (short, conservative: slurs and explicit sexual terms, plus the harmless test sentinel `hoadorblockedtermtest` that automated tests and UAT type instead of a real slur), `findBlockedTerm` (NFKC normalization, lowercase, Unicode word boundaries, one compiled regex), `assertAllowedText(fields)`.
    - `ContentNotAllowedError extends ValidationError` carries the field and `code: "CONTENT_NOT_ALLOWED"`. `handleApiError` returns `{error, code, details: {field}}`.
    - Tests: matches, case folding, punctuation boundaries, and a pinned list of everyday marketplace phrases that must pass ("stopcock", "drill bit", "nailed it", and others).
    - _Requirements: 9.1, 9.3; D-CS-9_
  - [x] 6.2 Apply the filter on every write path (S)
    - `NeighborhoodNeedsService.createNeed` and `updateNeed` (title, description); `BlindReviewService.submitReview` (comment); `PATCH /api/profile`, `POST /api/onboarding` and `PATCH /api/services/providers/[userId]` (bio, each right after its Zod parse).
    - Route tests: each path rejects a blocked term with the field named, and saves nothing; messages, listings and service listings are not filtered.
    - _Requirements: 9.1, 9.2, 9.4, 9.5_

- [x] 7. Keep removed profile photos removed
  - [x] 7.1 Copy the Google photo only on a new signup (S)
    - `AuthService.acceptLegalDocuments` (`auth-service.ts:102-105`) and `signup/google/callback/page.tsx:71-72`: call `updateUserProfilePhoto` only when the user is a new signup.
    - Tests: a new Google signup gets the photo; an existing user re-accepting legal documents keeps their current photo, or the empty one an admin cleared.
    - _Requirements: 4.5; D-CS-12_

---

## Mobile (`hoador-mobile`)

- [x] 8. API layer
  - [x] 8.1 Contracts, error codes and query keys (M)
    - `src/api/contract/safety.contract.ts`: report create (request and response), block list, block preflight, block create. Copy them by hand, with `// source:` comments. The reason enum uses `tolerantEnum`. Copy `REPORT_NOTE_MAX = 1000` with its source.
    - `conversations.contract.ts`: add `canReply` (default `true`) and `blockedByViewer` (default `false`) so a build still works against an older server.
    - The notification contract gains `content_removed`, which reads as "Hoador updates" in the feed.
    - `src/api/errors.ts` gains the known codes `MESSAGING_UNAVAILABLE`, `REPORT_LIMIT_REACHED`, `CONTENT_NOT_ALLOWED`, `CANNOT_REPORT_OWN_CONTENT` and `CANNOT_BLOCK_SELF`. `query-keys.ts` gains `blocks.list()` and `blocks.preflight(userId)`.
    - Contract tests for every new schema, including the defaults when the conversation fields are missing.
    - _Requirements: NFR 5_
  - [x] 8.2 Safety hooks and MSW fixtures (S)
    - `useCreateReport`, `useBlocks`, `useBlockPreflight`, `useBlockUser` and `useUnblockUser`, all through `useGuardedMutation`. Blocking and unblocking invalidate `listings.searchAll()`, `services.browse()`, `needs.all()`, `conversations.all()`, the conversation detail, `reviews.all()` and `blocks.list()`.
    - MSW fixtures for each endpoint in `src/test/fixtures/`.
    - Hook tests for the invalidation set.
    - _Requirements: 6.4, 8.2_

- [x] 9. Report and block sheets
  - [x] 9.1 `ReportSheet` (M)
    - States: reason (six radio rows), note (`TextAreaField`, max 1,000, required for Something else), and done ("Thanks for letting us know. We'll review this within 24 hours."). The done state offers "Also block [name]" only when `reportedUser.isBlocked` is false. A Terms of Service link uses `legalDocumentUrl('tos')` and `openDocument`. A 429 shows "You've sent a lot of reports today. Please try again tomorrow."
    - Accessible labels on every control (Mobile Req 23.4).
    - Tests: each state; the note rule; the 429 copy; the Also block offer is shown or hidden; a server field error lands under the note.
    - _Requirements: 1.3, 1.9, 1.10, 1.11; NFR 8_
  - [x] 9.2 `BlockConfirmSheet` and `SafetyActionsSheet` (M)
    - `BlockConfirmSheet` loads the preflight on open. It shows the Req 6.2 copy, plus the Req 6.3 line and a Contact support link (reusing `contact-support.tsx`) when `sharedActiveTransaction` is true. It has a destructive Block button and a ghost Cancel button.
    - `SafetyActionsSheet` has the rows Report and either Block [name] or Unblock [name].
    - Tests: with and without a shared transaction; Block calls the mutation and closes; Unblock asks for confirmation first.
    - _Requirements: 6.1, 6.2, 6.3, 6.6, 8.2; NFR 8_

- [x] 10. Entry points
  - [x] 10.1 Report on listing, service and need detail (S)
    - `ReportLink` at the end of the content on `listing-detail-screen.tsx` ("Report listing", when `!data.isOwner`), `service-detail-screen.tsx` ("Report service listing", when `!isOwnListing`) and `need-detail-screen.tsx` ("Report need", when `!mine`).
    - Tests per screen: shown to others, hidden from the owner, opens `ReportSheet` with the right target.
    - _Requirements: 1.1, 1.2_
  - [x] 10.2 Report on reviews (S)
    - `ReviewRow` gains an optional `onReport` and shows a "Report" text button when `review.reviewer.id !== me.id`. Wire it on the public profile, the service detail `ReviewsSection`, `BookingReviewPanel` and `MyReviewsScreen` (reviews about the viewer are reportable, Req 1.13).
    - Tests: hidden on the viewer's own review; present on others'; present on My reviews.
    - _Requirements: 1.1, 1.2, 1.13_
  - [x] 10.3 Report and Block on profiles and conversations (M)
    - Public profile: an ellipsis button in `ProfileHeader` (not on your own profile) opens `SafetyActionsSheet` (Report profile, Block [name]). After blocking: `router.back()` and a toast "You blocked [name]."
    - Conversation: an ellipsis button in the in-screen header row (`conversation-screen.tsx:161-174`) opens `SafetyActionsSheet` (Report conversation, Block or Unblock [name]). After blocking, the screen stays put and the refetch swaps in the banner (11.1).
    - Add Report, Block, Blocked people and "conversation" to `docs/design/TERMINOLOGY-GUIDELINES.md` (its no-silent-coinage rule). No em dashes in UI copy.
    - Tests: shown and hidden on self; the after-block behavior on each surface.
    - _Requirements: 1.1, 1.2, 6.1_

- [x] 11. Conversation, Settings and forms
  - [x] 11.1 Conversation reply state (S)
    - Replace the archived switch at `conversation-screen.tsx:230-252` with the four-step order: `blockedByViewer` → "You blocked [name]." plus an Unblock button; `!canReply` → "You can't reply to this conversation."; `archived` → the existing notice; otherwise the composer.
    - On send, `MESSAGING_UNAVAILABLE` restores the draft, refetches details and shows the toast "You can't message this person." `message-composer-sheet.tsx` handles the same code with the toast.
    - Tests: the four states; Unblock from the banner; the send failure path.
    - _Requirements: 7.3, 7.4, 8.3_
  - [x] 11.2 Blocked people screen (M)
    - The route `src/app/(app)/settings/blocked.tsx` and its title in `_layout.tsx`. `BlockedPeopleScreen` is modeled on `LegalScreen`: loading, error with retry, empty state "You haven't blocked anyone.", rows (name, photo, date blocked) with Unblock and a confirm sheet.
    - A "Blocked people" row in Settings → Account after "Which communities see you". Update the pinned row list in `settings-screen.test.tsx`.
    - Tests: empty, a list, unblock removes the row, error with retry.
    - _Requirements: 8.1, 8.2, 8.4; NFR 8_
  - [x] 11.3 Text filter errors on forms (S)
    - `ReviewSheet` gains `commentError?: string`. `BookingReviewPanel.onError` keeps the sheet open and passes the message when the code is `CONTENT_NOT_ALLOWED`. Every other validation error keeps today's behavior.
    - Tests: the review sheet shows the error under the comment; the need form, profile edit and onboarding each place a `CONTENT_NOT_ALLOWED` error under the named field (they use `placeFieldErrors` already, so these are test-only unless one fails).
    - _Requirements: 9.2_
  - [x] 11.4 UAT cases for the SAFETY category (M)
    - `docs/uat/tools/uat-sync.mjs`: add the `SAFETY` prefix (milestone "10 · Security & privacy"), and add `SAFETY` to `LAUNCH_TIER2_CATEGORIES` so its P1 tests join the launch minimum.
    - Write E2E-017 and SAFETY-001 to SAFETY-019 in `UAT_TEST_CASES.md`, per `4-test-plan.md` § 9, in the suite's existing format. Write them after 8 to 11.3, so the steps match the real screens. Take IDs from `uat-sync.mjs next-id`.
    - `uat-sync.mjs validate` passes. Regenerate the run sheet (keeping results) and the Linear CSV. `uat-sync.mjs launch` lists the new launch-minimum tests.
    - _Requirements: all, at the user level; NFR 8_

---

## Requirement coverage

| Requirement                           | Tasks                         |
| ------------------------------------- | ----------------------------- |
| 1. Report content and users           | 4.2, 4.3, 8.1, 9.1, 10.1–10.3 |
| 2. Support email                      | 4.4                           |
| 3. Admin reports queue                | 4.1, 5.1, 5.5–5.9             |
| 4. Remove content                     | 5.1–5.5, 7.1                  |
| 5. Suspension hides content           | 3.1, 3.2, 3.4–3.7, 5.5        |
| 6. Block a user                       | 2.1, 2.3, 2.4, 9.2, 10.3      |
| 7. What a block does                  | 2.2, 3.1–3.7, 5.9, 11.1       |
| 8. Blocked people and unblock         | 2.1, 2.4, 9.2, 11.1, 11.2     |
| 9. Text filter                        | 6.1, 6.2, 11.3                |
| 10. Account deletion                  | 3.8                           |
| NFR 1 server authority, NFR 7 testing | every web task                |
| NFR 3 privacy                         | 4.4, 5.6                      |
| NFR 4 audit                           | 5.1, 5.5                      |
| NFR 5 contracts                       | 8.1                           |
| NFR 6 migration                       | 1.1, 1.2                      |
| NFR 8 accessibility                   | 9.1, 9.2, 11.2, 11.4          |

## Not in this list

These aren't coding tasks under the EARS method, but HOA-127 isn't done without them.

- **Deployment:** 0078 on dev, then staging, then prod, recorded in the cutover doc. Web to production **before** the app is submitted (App Review uses the production backend). Then a mobile integration pass against staging.
- **Performance check (NFR 2):** the staging `EXPLAIN` and timing comparison in `4-test-plan.md` § 10.
- **Running UAT:** writing the cases is task 11.4. Running them on iPhone and Android, plus the regression re-runs in `4-test-plan.md` § 9, is the release gate in its § 13.
- **Outside engineering** (`1-requirements.md`): Alex's Terms clause, which must **define** objectionable content (Google's policy), and the Privacy Policy sentence; who works the queue within 24 hours; the email to existing users; the Play content rating and Apple age rating answers; the App Review notes.
- **Linear:** update HOA-127's checklist when work starts.
- **Follow-up found in 7.1 (not blocking):** better-auth's `accountLinking.updateUserInfoOnLink` copies the Google photo into `user.image` the first time a Google account is linked to an existing account. A user whose photo an admin removed could get it back by linking Google for the first time. Closing it needs a better-auth `user.update` hook that skips `image` for a cleared profile.
