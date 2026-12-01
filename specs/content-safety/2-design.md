# Content Safety: Reporting and Blocking - Design Document

> **Status:** Approved 2026-11-30. Both proposed requirement amendments are applied in `1-requirements.md`. Requirements: `1-requirements.md` (approved 2026-11-30). Linear: HOA-127.

## Overview

This design adds reporting, blocking, a reports queue, a text filter and suspension-hides-content to the shared backend in `hoador-web`, and the matching screens to `hoador-mobile`. Almost everything is enforced in the web data layer, so the website gets the blocking and suspension rules on day one without new web UI.

The design rests on six findings from the codebase. Each one changes how a requirement has to be built:

| #   | Finding                                                                                                                                                                                                                                                                                                                                  | Consequence for the design                                                                                                                                                                                                                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | Feeds already share one owner-versus-viewer SQL predicate, `ownerVisibleToViewerHome` (`src/dal/visibility-sql.ts:36-52`), applied at `listing.dal.ts:833`, `service-listing.dal.ts:304`, `neighborhood-needs.dal.ts:319` and `:740`, and in the need fan-out (`notifications.dal.ts:145`, `:949-952`).                                  | Block and suspension filters sit next to it, as sibling predicates in the same queries (Req 7.10).                                                                                                                                                 |
| F2  | `canViewOwnerItem` (`src/features/community/utils/item-visibility.ts:20-31`) gates item detail and request creation, **and is re-run when an owner approves a rental or accepts a booking** (`rental-service.ts:468-476`, `service-booking-service.ts:338-345`).                                                                         | Block checks must **not** go into `canViewOwnerItem` or `ownerVisibleToViewerHome`. Doing so would make pending requests between blocked people impossible to approve or accept, breaking Req 7.6. Blocks get their own predicate and point check. |
| F3  | The existing reject paths only accept content still awaiting review: `listingDAL.updateApprovalStatus` throws "Listing has already been reviewed" for an approved listing (`listing.dal.ts:2149-2151`), and `ServiceListingService.rejectListing` throws "Only pending listings can be rejected" (`service-listing-service.ts:529-534`). | "Remove content" needs new admin paths. They reuse the same storage, review history rows and owner notifications.                                                                                                                                  |
| F4  | `enforceRateLimit` is a no-op outside production (`src/lib/api/rate-limit.ts:21`).                                                                                                                                                                                                                                                       | The 20-reports-a-day limit (Req 1.9) uses a table count, like needs' `getPostingCounts` (`neighborhood-needs.dal.ts:686-705`), so it can be tested on staging.                                                                                     |
| F5  | The mobile header renders only a title (`hoador-mobile/src/app/(app)/_layout.tsx:61-65`). `AppHeader`'s `actions` prop replaces the Messages and Notifications icons.                                                                                                                                                                    | Mobile entry points live inside each screen, not in the header.                                                                                                                                                                                    |
| F6  | The mobile app already places a server field error under the matching field when the body is `{error, details: {field}}` (`hoador-mobile/src/ui/form/use-api-form.ts:22-44`), which is exactly what `ValidationError(message, field)` produces.                                                                                          | The text filter throws a `ValidationError` subclass and needs no new error shape. Only the review sheet needs a change (it can't take a server error today).                                                                                       |

### Research: what the stores require

- **Apple App Review Guideline 1.2** (https://developer.apple.com/app-store/review/guidelines/#user-generated-content): apps with user-generated content "must include: a method for filtering objectionable material from being posted to the app; a mechanism to report offensive content and timely responses to concerns; the ability to block abusive users from the service; published contact information so users can easily reach you." The guideline says "timely"; the 24-hour figure comes from Apple's 1.2 rejection notes, which the requirements adopt. Published contact information already exists: Settings > Contact support (`hoador-mobile/src/features/profile/components/contact-support.tsx`).
- **Google Play User Generated Content policy** (https://support.google.com/googleplay/android-developer/answer/9876937): apps must require users to accept terms before posting, **define** objectionable content and prohibit it in the terms, and provide "an in-app system for reporting and blocking objectionable UGC and users". 1:1 messaging specifically requires in-app blocking. Google sets no response time. **Consequence for Alex's Terms update:** the clause must define what counts as objectionable content, not only state zero tolerance.

---

## Architecture

### Where each rule is enforced

```mermaid
flowchart LR
  subgraph Clients
    M[Mobile app]
    W[Website]
  end
  subgraph Routes["API routes and server pages"]
    R1[POST /api/reports]
    R2[/api/blocks]
    R3[Feeds: listings search, services browse, needs feed]
    R4[Details: listing, service, need, profile, reviews by user]
    R5[Messages: start, send, details]
    R6[Requests: rental create, booking create, and previews]
    R7[Admin: /api/admin/reports]
  end
  subgraph Safety["New: safety layer"]
    S1[safety-sql.ts predicates]
    S2[SafetyService point checks]
    S3[ContentReportService]
    S4[blocked-terms filter]
  end
  subgraph Data
    T1[(user_blocks)]
    T2[(content_reports)]
    T3[(blind_reviews + hidden_*)]
  end
  M --> Routes
  W --> Routes
  R3 --> S1
  R4 --> S2
  R5 --> S2
  R6 --> S2
  R1 --> S3
  R7 --> S3
  S1 --> T1
  S2 --> T1
  S3 --> T2
  S3 --> T3
```

### Two kinds of check

1. **Set-based (feeds and fan-out).** SQL predicates added to the existing `WHERE` clause of each feed query, so filtering happens in the query that loads the page (Req 7.10).
2. **Point checks (one item, one counterparty).** `SafetyService.isBlockedBetween(a, b)` and `SafetyService.assertOwnerReachable(viewerId, ownerId)`: one indexed lookup per request, used by detail routes, message sends and request creation.

Neither check is added to `canViewOwnerItem` or `ownerVisibleToViewerHome` (F2). Lifecycle actions on existing rentals and bookings therefore never consult blocks (Req 7.6).

### Report and resolve flow

```mermaid
sequenceDiagram
  participant App as Mobile app
  participant API as POST /api/reports
  participant CRS as ContentReportService
  participant DB as Postgres
  participant Mail as Resend
  participant Admin as Web admin
  App->>API: {targetType, targetId, reason, note}
  API->>CRS: createReport(reporterId, input)
  CRS->>DB: resolve target (visibility-checked) and build snapshot
  CRS->>DB: count reporter's reports in 24h (limit 20)
  CRS->>DB: INSERT ... ON CONFLICT (open duplicate) DO NOTHING
  CRS-->>API: {reportId, reportedUser}
  API-->>App: 201 (or 200 on duplicate)
  CRS-)Mail: email support (after response, failure captured)
  Admin->>DB: GET /api/admin/reports (open, oldest first)
  Admin->>CRS: resolve(reportId, outcome, removalReason, adminNote)
  CRS->>DB: claim all open reports on the target, remove content, suspend
  CRS-)App: owner notified with the reason
```

---

## Components and Interfaces

### 1. Data layer (`hoador-web`)

#### `src/dal/safety-sql.ts` (new)

```ts
/** True when `userCol` has no block with `fixedUserId`, in either direction.
 *  Uncorrelated: the viewer's blocked set is computed once per query. */
export function notBlockedWith(userCol: UserRef, fixedUserId: UserRef): SQL;
// `${userCol} NOT IN (
//    SELECT blocked_id FROM user_blocks WHERE blocker_id = ${fixedUserId}
//    UNION ALL
//    SELECT blocker_id FROM user_blocks WHERE blocked_id = ${fixedUserId})`

/** True when the owner is not suspended. Feeds already join "user". */
export function ownerNotSuspended(ownerStatusCol: AnyPgColumn | SQL): SQL;
// `${ownerStatusCol} <> 'suspended'`
```

Both take the same `UserRef` shapes as `ownerVisibleToViewerHome` (bound id, Drizzle column or raw `sql`), so the needs feed's raw SQL can use them.

**Applied at** (all single-query sites from F1):

| Site                                                                                 | Block predicate                                         | Suspension predicate                                              |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------- | ----------------------------------------------------------------- |
| `listingDAL.searchListings` (`listing.dal.ts:833`, shared by count and page queries) | `notBlockedWith(listings.ownerId, userId)`              | `ownerNotSuspended(user.status)` (user already joined at 910/948) |
| `serviceListingDAL.findByCommunityForBrowse` (`service-listing.dal.ts:304`)          | `notBlockedWith(serviceListings.providerId, viewerId)`  | `ownerNotSuspended(user.status)` (joined at 330)                  |
| `neighborhoodNeedsDAL.listFeed` `baseWhere` (`neighborhood-needs.dal.ts:319`)        | `notBlockedWith(sql\`n.created_by_user_id\`, viewerId)` | `EXISTS` on creator status (the count query has no user join)     |
| `countOpenVisibleNeeds` (`:740`)                                                     | same                                                    | same                                                              |
| `NotificationDAL.bulkCreateForVisibleCommunity` (`notifications.dal.ts:145`)         | `notBlockedWith(sql\`cv.user_id\`, posterId)`           | n/a (a suspended user can't post)                                 |
| `PushSubscriptionDAL.getPushTargetsInCommunity` (`:949-952`)                         | `notBlockedWith(communityVisibility.userId, posterId)`  | n/a                                                               |

The admin listing view in `searchListings` (`isAdmin`) skips both predicates.

#### `src/dal/user-block.dal.ts` (new, `UserBlockDAL extends BaseDAL`)

```ts
block(blockerId: string, blockedId: string): Promise<{ created: boolean }>;      // INSERT ... ON CONFLICT DO NOTHING
unblock(blockerId: string, blockedId: string): Promise<void>;                    // idempotent
isBlockedBetween(a: string, b: string): Promise<boolean>;                        // either direction
hasBlocked(blockerId: string, blockedId: string): Promise<boolean>;              // one direction
listBlockedBy(blockerId: string): Promise<BlockedUserRow[]>;                     // newest first, joined to user for name/photo
getCounterpartyIds(userId: string): Promise<Set<string>>;                        // both directions, for in-memory filters
deleteAllForUser(userId: string, tx: Tx): Promise<void>;                         // account deletion (Req 10.1)
```

#### `src/dal/content-report.dal.ts` (new, `ContentReportDAL extends BaseDAL`)

```ts
insertIfNoOpenDuplicate(input: NewReport): Promise<{ report: Report; created: boolean }>;
countByReporterSince(reporterId: string, since: Date): Promise<number>;
listForAdmin(filter: { status; targetType?; cursor? }): Promise<AdminReportListItem[]>;
getForAdmin(reportId: string): Promise<AdminReportDetail | null>;
claimOpenForTarget(targetType, targetId, resolution, tx): Promise<string[]>;     // UPDATE ... WHERE status='open' RETURNING id
countOpen(): Promise<{ count: number; oldestCreatedAt: Date | null }>;
countAgainstUser(userId: string): Promise<number>;
countByReporter(userId: string): Promise<number>;
```

#### Changes to existing DAL methods

- **Admin removal paths (F3).**
  - `listingDAL.adminRemoveListing(id, adminId, reason, tx)`: from `approved` or `pending_review` to `rejected`. It appends the reason with the existing `appendReviewScalar` and writes a `review_events` row (`tool_listing`, `rejected`), exactly as the review queue does.
  - `serviceListingDAL.adminRemove(id, adminId, reason, tx)`: from `active`, `inactive` or `pending_approval` to `denied`, with the same reason append and review event.
  - `neighborhoodNeedsDAL.adminRemoveNeed(id, tx)`: sets `status=closed`, `close_reason=admin`, `closed_at` and `deleted_at` together. Today `softDeleteNeed` sets only `deleted_at`; this new method sets all four.
  - `blindReviewDAL.hide(id, adminId, reason, tx)`.
  - `userDAL.adminClearProfile(userId, tx)`: nulls `bio`, `profileImageUrl` and `image`.
- **Hidden reviews.** `findReleasedByReviewee`, `findReleasedByBooking`, `getAggregate` and `userDAL.updateReviewAggregate` add `hidden_at IS NULL` (Req 4.4).
- **Need detail.** `getNeedDetail(id, viewerLocation)` gains `viewerId`. It drops linked listings whose owner is blocked with the viewer or suspended, using one `getCounterpartyIds` call plus the owner status it already fetches. There are no per-row checks.
- **Account deletion.** `accountDeletionDAL.anonymizeUser` calls `userBlockDAL.deleteAllForUser` next to the existing hard deletes (`account-deletion.dal.ts:390-407`). Reports are untouched: the user row survives anonymization, so report foreign keys still resolve (Req 10.2).

### 2. Services (`hoador-web`)

#### `src/features/safety/services/safety-service.ts` (new)

```ts
isBlockedBetween(a, b): Promise<boolean>;
/** Throws NotFoundError when the owner is blocked with the viewer or suspended.
 *  Same error a missing item produces (Req 5.1, 7.2). */
assertOwnerReachable(viewerId, ownerId, notFoundLabel): Promise<void>;
/** Throws MessagingUnavailableError (403, MESSAGING_UNAVAILABLE). */
assertCanMessage(senderId, recipientId): Promise<void>;
block(blockerId, blockedId): Promise<{ created: boolean }>;  // rejects self (CANNOT_BLOCK_SELF), unknown user (404)
unblock(blockerId, blockedId): Promise<void>;
getBlockPreflight(viewerId, otherId): Promise<{ blocked: boolean; sharedActiveTransaction: boolean }>;
```

`sharedActiveTransaction` is true when the two users share a rental or booking that is pending, approved or active, in either role (Req 6.3). It reuses the status sets the deletion blockers already export (`account-deletion.dal.ts`, D-E2-8).

#### Where point checks are added

| Path                                                                                                                                                                        | Check                                                         | Response                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/listings/[listingId]` (after `canViewOwnerItem`, `route.ts:103-110`) and web `dashboard/listings/[id]/page.tsx`, `.../rent/page.tsx`                              | `assertOwnerReachable`                                        | 404, same as missing / `notFound()`                                                                                                         |
| `GET /api/services/listings/[id]` (`route.ts:54-70`) and web detail and book pages                                                                                          | `assertOwnerReachable`                                        | 404 / `notFound()`                                                                                                                          |
| `GET /api/needs/[id]` (`route.ts:45-59`) and web need page                                                                                                                  | `assertOwnerReachable` (admins bypass, as today)              | 404 / `notFound()`                                                                                                                          |
| `GET /api/services/providers/[userId]` (the mobile profile, `route.ts:78-83`) and web provider page                                                                         | `assertOwnerReachable` **before** the visibility check        | 404, so mobile shows "This profile is no longer available" rather than its 403 "You can't see this profile" (which would hint at the block) |
| `GET /api/reviews?revieweeId=` (`reviews/route.ts:58-74`)                                                                                                                   | `assertOwnerReachable`                                        | 404 (part of the profile surface)                                                                                                           |
| `rental-quote.ts` (after `COMMUNITY_NOT_VISIBLE`, `:146-156`); `service-booking-quote.ts` (after `:111-121`)                                                                | `assertOwnerReachable`                                        | `NotFoundError`, same as a missing listing (Req 5.2, 7.5). Covers create **and** preview. Approve and accept are untouched.                 |
| `messagesDAL.findOrCreateConversation` callers (`POST /api/messages/conversations`) and `sendMessageInConversation` (after `requireParticipant`, `messages.dal.ts:880-892`) | `assertCanMessage` (block either way, or recipient suspended) | 403 `MESSAGING_UNAVAILABLE`, "You can't message this person."                                                                               |
| `GET /api/messages/conversations/[id]` (`getConversationDetails`)                                                                                                           | computes reply state                                          | adds `canReply` and `blockedByViewer` (below)                                                                                               |
| `notifyRequesterListingLive` (`neighborhood-needs-service.ts:227-257`) and `linkListingToNeed` (`:190-221`)                                                                 | `isBlockedBetween`                                            | skip notification; skip link (Req 7.7)                                                                                                      |

**Conversation details** gain two fields:

```ts
canReply: boolean; // false if a block exists either way, or the other person is suspended
blockedByViewer: boolean; // true only if the viewer created a block on the other person
```

These two fields cover Req 7.4 without telling the blocked person who blocked whom. `blockedByViewer` only reveals the viewer's own action.

#### `src/features/safety/services/content-report-service.ts` (new)

```ts
createReport(reporterId, input): Promise<{ reportId; created; reportedUser: { id; name; isBlocked } }>;
resolve(adminId, adminRole, reportId, input: ResolveInput): Promise<ResolveResult>;
```

**`createReport` steps:**

1. Validate the input (Zod, below). For `other`, a note is required.
2. **Resolve the target through existing visibility gates**, so a report can only name something the reporter can see (Req 1.7). Each target uses an existing helper:

   | Target            | Visibility gate                                                              | Owner of the target | Snapshot fields                                   |
   | ----------------- | ---------------------------------------------------------------------------- | ------------------- | ------------------------------------------------- |
   | `listing`         | approved and available or rented, `canViewOwnerItem`, `assertOwnerReachable` | owner               | title, description, image URLs                    |
   | `service_listing` | active, `canViewOwnerItem`, `assertOwnerReachable`                           | provider            | title, description, image URLs                    |
   | `need`            | not deleted, need visibility gate, `assertOwnerReachable`                    | creator             | title, description                                |
   | `review`          | released and not hidden                                                      | reviewer            | rating, comment, reviewee id                      |
   | `profile`         | the provider-route visibility gate plus `assertOwnerReachable`               | the user            | name, bio, photo URL                              |
   | `conversation`    | reporter is a participant                                                    | other participant   | last 50 messages (sender id, content, created at) |

3. Reject reporting your own content (`CANNOT_REPORT_OWN_CONTENT`, 400).
4. **Rate limit (F4):** `countByReporterSince(reporterId, now - 24h) >= 20` throws `RateLimitedError` with code `REPORT_LIMIT_REACHED` (429).
5. `insertIfNoOpenDuplicate`. A duplicate returns the existing report with `created: false` (Req 1.8).
6. If created, email support in `after()` (Req 2).

**`resolve` steps** (`ResolveInput = { outcome, removalReason?, adminNote? }`):

1. Validate. `content_removed` and `content_removed_and_user_suspended` require `removalReason`, reusing the review queue's `rejectionReasonSchema` (10 to 1,000 characters, `src/features/admin/schemas/listing-review.schema.ts:4-8`). Conversations reject any removal outcome.
2. **Suspension authority:** if the reported user is an admin or superadmin, only a superadmin may suspend them. This is the same rule as `PATCH /api/admin/users/[userId]` (`route.ts:122-133`). That rule is extracted into `AdminUserService.setStatus(actor, targetId, status)`, which both paths call, so the session revocation, push deactivation and `admin.account_status_change` audit row stay identical.
3. **One transaction:**
   1. `claimOpenForTarget`: if no row is claimed, throw `ConflictError` (`REPORT_ALREADY_RESOLVED`, 409).
   2. Run the removal for the target type, if requested.
   3. Run the suspension, if requested.
   4. Write `audit_logs` (`entityType: "content_report"`, `action: "content_report.resolved"`, metadata `{reportIds, outcome, targetType, targetId}`).
4. **After commit, fire and forget** (`captureNonCriticalError`):
   - Notify the owner (below).
   - Delete the profile photo blob, only when it is our own blob (`isOwnBlobUrl`). A Google photo URL is just cleared.

**Owner notifications on removal (Req 4):**

| Target                | Notification                                                                                                                                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Listing               | existing `listing_rejected` type, sent through the same code the reject route uses. That code is extracted from `src/app/api/admin/listings/[listingId]/reject/route.ts:125-153` into `sendListingRejectedNotification`. |
| Service listing       | existing `sendListingRejectedNotification` (`service-notifications.ts:499-546`)                                                                                                                                          |
| Need, review, profile | new `content_removed` type, with the reason in the message and `data.targetType`                                                                                                                                         |

#### Support email

`src/features/safety/notifications/report-created-email.ts`:

- Recipient: `process.env.CONTENT_REPORT_NOTIFY_EMAIL ?? "support@hoador.com"`, following the `HOA_INQUIRY_NOTIFY_EMAIL` pattern (`src/app/api/hoa-inquiries/route.ts:14-15`).
- Sent with `sendEmail` (`src/features/notifications/utils/send-email.ts:16-57`).
- Subject: `New report: {target label} ({reason label})`.
- Body: target type, reason, report time, and a link to `${NEXT_PUBLIC_APP_URL}/admin/dashboard/reports/{id}`. **No content, note or message text** (Req 2.2). A unit test asserts that snapshot and note strings are absent from both the HTML and the text body.
- Failure: `captureNonCriticalError(..., { action: "send_report_email" })` (Req 2.3).

#### Text filter (Req 9)

`src/lib/moderation/blocked-terms.ts`:

```ts
export const BLOCKED_TERMS: readonly string[]; // curated, lowercase
export function findBlockedTerm(text: string): string | null; // whole-word, case-insensitive
export function assertAllowedText(
  fields: Record<string, string | null | undefined>,
): void;
// throws ContentNotAllowedError(field) for the first offending field
```

- **Matching:** the text is normalized (NFKC, lowercased). Each term is matched with Unicode-aware word boundaries `(?<![\p{L}\p{N}])term(?![\p{L}\p{N}])`, compiled once into a single regex. Whole-word matching avoids the "Scunthorpe" class of false positives, which matters in a tool marketplace ("stopcock", "drill bit").
- **List:** kept short and conservative: slurs and explicit sexual terms. It deliberately excludes mild profanity. The list is code-reviewed, and a test pins a set of everyday marketplace phrases that must pass.
- **Error:** `ContentNotAllowedError extends ValidationError`. The message is "Please reword this. It contains language that isn't allowed on Hoador." with the field name, plus `code: "CONTENT_NOT_ALLOWED"`. It maps to 400 `{error, code, details: {field}}`, which mobile `readFieldErrors` already places under the field (F6).
- **Call sites:**

  | Call site                                                 | Fields checked     |
  | --------------------------------------------------------- | ------------------ |
  | `NeighborhoodNeedsService.createNeed` and `updateNeed`    | title, description |
  | `BlindReviewService.submitReview`                         | comment            |
  | `PATCH /api/profile` (`route.ts:98`)                      | bio                |
  | `POST /api/onboarding` (`route.ts:46`)                    | bio                |
  | `PATCH /api/services/providers/[userId]` (`route.ts:185`) | bio                |

  These three bio routes write through `userDAL.updateUser` / `completeOnboarding` with no shared service, so the call is made in each route right after Zod parsing.

- **Not applied** to messages, listings or service listings (Req 9.4).

**Alternative considered:** the `obscenity` npm library (English dataset plus transformers for leetspeak). It is more robust to obfuscation, but it adds a dependency and matches beyond whole-word, which the approved Req 9.3 rules out. It is kept as an upgrade path if the short list proves too easy to evade.

### 3. API routes (`hoador-web`)

All user routes use `getAuthenticatedUserResponse()`, so suspended and inactive accounts get 403 as usual. All admin routes use `requireAdminResponse()`.

| Method and path                              | Body / query                                      | Success                                                                                       | Errors                                                                                                                                                     |
| -------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/reports`                          | `{targetType, targetId, reason, note?}`           | 201 `{reportId, reportedUser: {id, name, isBlocked}}`; 200 with the same shape on a duplicate | 400 validation (note required for `other`, note ≤ 1,000); 400 `CANNOT_REPORT_OWN_CONTENT`; 404 target not found or not visible; 429 `REPORT_LIMIT_REACHED` |
| `GET /api/blocks`                            | —                                                 | 200 `{blocks: [{user: {id, name, firstName, lastName, avatar}, blockedAt}]}`, newest first    | —                                                                                                                                                          |
| `GET /api/blocks/[userId]`                   | —                                                 | 200 `{blocked, sharedActiveTransaction}`                                                      | 404 unknown user                                                                                                                                           |
| `POST /api/blocks`                           | `{userId}`                                        | 201 `{blocked: true}`; 200 if already blocked                                                 | 400 `CANNOT_BLOCK_SELF`; 404 unknown user                                                                                                                  |
| `DELETE /api/blocks/[userId]`                | —                                                 | 204 (idempotent)                                                                              | —                                                                                                                                                          |
| `GET /api/admin/reports`                     | `status=open\|resolved`, `targetType?`, `cursor?` | 200 `{reports: [...], nextCursor, summary: {openCount, oldestOpenAt}}`                        | 403                                                                                                                                                        |
| `GET /api/admin/reports/[reportId]`          | —                                                 | 200 detail (below)                                                                            | 404                                                                                                                                                        |
| `POST /api/admin/reports/[reportId]/resolve` | `{outcome, removalReason?, adminNote?}`           | 200 `{resolvedReportIds, outcome}`                                                            | 400 validation; 403 (suspending an admin without superadmin); 409 `REPORT_ALREADY_RESOLVED`                                                                |
| `GET /api/admin/badges` (existing)           | —                                                 | adds `openReports`                                                                            | —                                                                                                                                                          |

**Admin report detail** returns:

- The report, plus every other report on the same target (open and resolved), with reasons and notes.
- The stored snapshot.
- The target's **current** state, read directly by id with no viewer filters: whether it still exists, its moderation state, and its current text. This is shown inline rather than as a link to the user-facing page, because those pages apply viewer gates (`canViewOwnerItem`) that can hide the content from an admin. See Requirements Amendment 1.
- The reported user: name, status, role, and count of reports against them.
- The reporter: name and count of reports filed.

### 4. Web admin UI (`hoador-web`)

Pages follow the disputes review pattern (`src/app/admin/dashboard/disputes/review/page.tsx`); access is guarded by the existing proxy, layout and `requireAdmin` layers.

- `src/app/admin/dashboard/reports/page.tsx`: Open / Resolved tabs.
- `src/app/admin/dashboard/reports/[reportId]/page.tsx`: the report detail.
- `src/features/admin/components/content-reports/`:
  - `reports-queue.tsx`: table with target type, reason, age, and the count of open reports on the target. An **Overdue** badge appears after 24 hours (Req 3.3). Filters by target type.
  - `report-detail.tsx`: snapshot, current state, reporter and reported user panels.
  - `resolve-report-dialog.tsx`: outcome radio, removal reason (shown for removal outcomes), internal note. Built on the shared decision-dialog pattern (`listing-review-decision-dialog.tsx`).
- Hooks: `useAdminReports`, `useAdminReport`, `useResolveReport` (invalidates `["admin","reports"]` and `["admin","badges"]`).
- **Sidebar:** a "Reports" item after Dispute Review with an `openReports` badge (`src/components/admin-sidebar.tsx:56-67`; `AdminBadges` in `src/app/api/admin/badges/route.ts:6-10`).
- **Dashboard (Req 3.8):** a `ReportsSummaryWidget` on `src/app/admin/dashboard/page.tsx` showing open count and oldest open age, highlighted when over 24 hours. It is a separate widget rather than a fourth metrics card, because `admin-metrics-cards.tsx` is positional and three columns wide.

### 5. Mobile (`hoador-mobile`)

New feature folder `src/features/safety/`:

| Piece                 | Purpose                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ReportSheet`         | `Sheet` with three states: reason (radio rows, the `SelectSheet` row pattern), note (`TextAreaField`, max 1,000, required for Something else), and done ("Thanks for letting us know. We'll review this within 24 hours." plus "Also block [name]" when `reportedUser.isBlocked` is false). Links to the Terms via `legalDocumentUrl('tos')` and `openDocument`.                  |
| `BlockConfirmSheet`   | Calls `GET /api/blocks/[userId]` on open. Shows the Req 6.2 copy, adds the Req 6.3 line and a Contact support link when `sharedActiveTransaction` is true. Destructive "Block" button and ghost "Cancel" (the existing confirm pattern, e.g. `need-owner-actions.tsx:95-139`).                                                                                                    |
| `SafetyActionsSheet`  | Action rows for the profile and conversation entry points: Report, then Block [name] or Unblock [name].                                                                                                                                                                                                                                                                           |
| `ReportLink`          | Small text button rendered at the end of a detail screen's content.                                                                                                                                                                                                                                                                                                               |
| `BlockedPeopleScreen` | Settings sub-screen, mirroring `LegalScreen` (loading, error with retry, empty state "You haven't blocked anyone.", rows with Unblock and a confirm sheet).                                                                                                                                                                                                                       |
| Hooks                 | `useCreateReport`, `useBlocks`, `useBlockPreflight`, `useBlockUser`, `useUnblockUser`, all through `useGuardedMutation`                                                                                                                                                                                                                                                           |
| Contract              | `src/api/contract/safety.contract.ts`, hand-copied with `// source:` comments per the contract README. The reason enum uses `tolerantEnum`. `conversationDetailsSchema` gains `canReply` and `blockedByViewer`, both defaulting to the permissive value (`true` / `false`) so a build talking to an older server still works. The notification type enum gains `content_removed`. |

**Entry points** (F5: in-screen, not in the header):

| Surface                                                                                  | Entry point                                                                                 | Shown when                                    |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Listing detail (`listing-detail-screen.tsx`)                                             | `ReportLink` "Report listing" at the end of the content                                     | `!data.isOwner`                               |
| Service detail (`service-detail-screen.tsx`)                                             | `ReportLink` "Report service listing"                                                       | `!isOwnListing`                               |
| Need detail (`need-detail-screen.tsx`)                                                   | `ReportLink` "Report need"                                                                  | `!mine`                                       |
| Reviews (`ReviewRow`, used on profile, service detail, booking review panel, My reviews) | new optional `onReport` prop; a "Report" text button in the row                             | `review.reviewer.id !== me.id`                |
| Public profile (`ProfileHeader` in `public-profile-screen.tsx`)                          | ellipsis button opening `SafetyActionsSheet` (Report profile, Block [name])                 | `!isSelf`                                     |
| Conversation (`conversation-screen.tsx:161-174` header row)                              | ellipsis button opening `SafetyActionsSheet` (Report conversation, Block or Unblock [name]) | always (the counterparty is never the viewer) |

**Conversation reply state.** It replaces the existing archived switch at `conversation-screen.tsx:230-252`, in this order:

1. `blockedByViewer`: "You blocked [name]." with an outline Unblock button.
2. `!canReply`: "You can't reply to this conversation."
3. `archived`: the existing notice.
4. Otherwise the composer.

A send that fails with `MESSAGING_UNAVAILABLE` restores the draft, refetches details and shows a toast. `message-composer-sheet.tsx` (starting a conversation from a listing) handles the same code with a toast.

**After blocking:**

- From a profile: `router.back()` and a toast "You blocked [name]." The profile would now return 404.
- From a conversation: stay on the screen; the refetch swaps in the banner.
- Invalidate `listings.searchAll()`, `services.browse()`, `needs.all()`, `conversations.all()`, the conversation detail, `reviews.all()` and the blocks list. Unblocking invalidates the same keys.

**Text filter errors.**

- The need form and profile edit and onboarding already place `details.field` (F6).
- `ReviewSheet` gains a `commentError?: string` prop. `BookingReviewPanel.onError` keeps the sheet open and passes the message when `code === 'CONTENT_NOT_ALLOWED'`; every other validation error keeps today's close-refetch-toast behavior (`booking-review-panel.tsx:87-92`).

**Settings.**

- Add a "Blocked people" row in the Account section, after "Which communities see you" (`settings-screen.tsx:128-142`).
- Add the route file `src/app/(app)/settings/blocked.tsx` and register its title in `_layout.tsx:89-94`.
- Update the pinned row list in `settings-screen.test.tsx:103-112`.

**Copy and terminology.** Labels follow `docs/design/TERMINOLOGY-GUIDELINES.md`: "listing", "service listing", "need" (never "request"), "profile", "neighbors", and "No longer available" for unavailable content. Report, Block, Blocked people and "conversation" are new user-facing terms, so they are added to that guide rather than coined silently (its own rule, `:21`). There are no em dashes in UI copy.

---

## Data Models

### `user_blocks`

```ts
export const userBlocks = pgTable(
  "user_blocks",
  {
    blockerId: text("blocker_id")
      .references(() => user.id, { onDelete: "cascade" })
      .notNull(),
    blockedId: text("blocked_id")
      .references(() => user.id, { onDelete: "cascade" })
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.blockerId, t.blockedId] }),
    index("user_blocks_blocked_blocker_idx").on(t.blockedId, t.blockerId),
    check("user_blocks_not_self", sql`${t.blockerId} <> ${t.blockedId}`),
  ],
);
```

The primary key serves "who did I block" and the first half of `notBlockedWith`; the reverse index serves "who blocked me" and the second half. Both cascade on the admin hard delete, which relies on cascades (`user.dal.ts:358-373`).

### `content_reports`

```ts
export const contentReportTargetEnum = pgEnum("content_report_target", [
  "listing",
  "service_listing",
  "need",
  "review",
  "profile",
  "conversation",
]);
export const contentReportReasonEnum = pgEnum("content_report_reason", [
  "spam_scam",
  "harassment_hate",
  "sexual_inappropriate",
  "dangerous_illegal",
  "fake_misleading",
  "other",
]);
export const contentReportStatusEnum = pgEnum("content_report_status", [
  "open",
  "resolved",
]);
export const contentReportOutcomeEnum = pgEnum("content_report_outcome", [
  "dismissed",
  "content_removed",
  "user_suspended",
  "content_removed_and_user_suspended",
]);

export const contentReports = pgTable(
  "content_reports",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    reporterId: text("reporter_id").references(() => user.id, {
      onDelete: "set null",
    }),
    targetType: contentReportTargetEnum("target_type").notNull(),
    targetId: text("target_id").notNull(), // uuid for content, user id (text) for profile
    reportedUserId: text("reported_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    reason: contentReportReasonEnum("reason").notNull(),
    note: text("note"), // <= 1,000, enforced in Zod
    snapshot: jsonb("snapshot").$type<ReportSnapshot>().notNull(),
    status: contentReportStatusEnum("status").default("open").notNull(),
    outcome: contentReportOutcomeEnum("outcome"),
    removalReason: text("removal_reason"), // shown to the owner
    adminNote: text("admin_note"), // internal
    resolvedBy: text("resolved_by").references(() => user.id, {
      onDelete: "set null",
    }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("content_reports_status_created_idx").on(t.status, t.createdAt),
    index("content_reports_target_idx").on(t.targetType, t.targetId, t.status),
    index("content_reports_reporter_created_idx").on(t.reporterId, t.createdAt),
    index("content_reports_reported_user_idx").on(t.reportedUserId),
    uniqueIndex("content_reports_open_dedupe_idx")
      .on(t.reporterId, t.targetType, t.targetId)
      .where(sql`${t.status} = 'open'`),
  ],
);
```

- **Foreign keys use `set null`** so the admin hard delete never fails on report rows. Anonymization keeps the user row, so normal account deletion keeps every link (Req 10.2).
- **The partial unique index** makes Req 1.8 a database guarantee. `insertIfNoOpenDuplicate` uses `ON CONFLICT DO NOTHING` and then selects the existing row.
- **`ReportSnapshot`** is a discriminated union on `targetType` holding the fields in the target table above. It is typed in `src/features/safety/types.ts`.

### `blind_reviews` (altered)

```ts
hiddenAt: timestamp("hidden_at", { withTimezone: true }),
hiddenBy: text("hidden_by").references(() => user.id, { onDelete: "set null" }),
hiddenReason: text("hidden_reason"),
```

### `notification_type` (altered)

Adds `content_removed`. `NOTIFICATION_TYPE_TO_CATEGORY` maps it to `bookings`, the same category as `listing_rejected` and `service_listing_rejected`, so moderation notices share one switch. The in-app row is always created.

### Migration

One migration, `0078_content_safety`, generated with `bun run db:generate`:

- four `CREATE TYPE` statements;
- two `CREATE TABLE` statements;
- `ALTER TABLE blind_reviews ADD COLUMN` ×3;
- `ALTER TYPE notification_type ADD VALUE 'content_removed'`.

The new enum value is not used inside the migration, so it is safe in drizzle-kit's single transaction. 0074 and 0077 did the same (`plans/backend-audit/13-production-cutover.md:100`). The production step is added to the cutover doc with dev, staging and prod status (NFR 6). The migration is additive, so rolling back is a code revert; the empty tables can stay.

---

## Error Handling

| Code                                       | HTTP | Raised by                                                          | Client behavior                                                                     |
| ------------------------------------------ | ---- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| (validation) `{details: {field: "note"}}`  | 400  | `POST /api/reports`                                                | Field error under the note                                                          |
| `CANNOT_REPORT_OWN_CONTENT`                | 400  | `createReport`                                                     | Should be unreachable (the entry point is hidden); toast                            |
| `REPORT_LIMIT_REACHED`                     | 429  | `createReport`                                                     | Sheet shows "You've sent a lot of reports today. Please try again tomorrow."        |
| `CANNOT_BLOCK_SELF`                        | 400  | `SafetyService.block`                                              | Unreachable from the UI; toast                                                      |
| `MESSAGING_UNAVAILABLE`                    | 403  | `assertCanMessage`                                                 | Restore the draft, refetch details (banner), toast "You can't message this person." |
| `CONTENT_NOT_ALLOWED` `{details: {field}}` | 400  | `assertAllowedText`                                                | Error under the field; the review sheet stays open                                  |
| `REPORT_ALREADY_RESOLVED`                  | 409  | `resolve`                                                          | Admin toast and refetch                                                             |
| Not found                                  | 404  | Detail, profile and request paths for a blocked or suspended owner | Existing "No longer available" states                                               |

- **Notifications and email never fail a request.** They run in `after()` or are chained with `.catch(captureNonCriticalError)`, per the repo convention.
- **Concurrent resolves.** `claimOpenForTarget` is a conditional `UPDATE ... WHERE status = 'open' RETURNING`. Two admins acting on the same target cannot both win; the loser gets 409.
- **Removal of content already gone.** If the target was deleted after the report, `resolve` still records the outcome and skips the removal step. Removal is idempotent for content already rejected, denied, deleted or hidden.
- **Mobile, older server.** The new contract fields default to permissive values, and a new error code the build doesn't know falls through to the generic error toast (`hoador-mobile/src/api/errors.ts`).

---

## Testing Strategy

Built test-first (`.ai/AI-tdd-methodology.md`), with mutation checks on the safety-critical predicates, as in earlier epics.

**Web, unit:**

- `blocked-terms`: matches, case folding, whole-word boundaries, Unicode normalization, and a pinned list of everyday marketplace phrases that must pass.
- `ContentReportService.createReport`: per target type (visibility gate, owner, snapshot shape); own content; duplicate; the 20-a-day limit; note required for `other`.
- `ContentReportService.resolve`: each outcome per target type, the superadmin rule, the conflict path, the audit row, and notifications after commit.
- Support email: the body contains the link and **does not** contain note, snapshot or message text.

**Web, against real Postgres** (the feed predicates are SQL, so mocks prove nothing):

- `notBlockedWith` and `ownerNotSuspended` at every site in the "Applied at" table, **in both block directions**, plus the unblocked control case.
- The need fan-out: in-app rows and push targets.
- The partial unique index and `insertIfNoOpenDuplicate`.
- `anonymizeUser` deletes blocks on both sides and keeps reports.
- The hidden-review aggregate recompute.

**Web, routes:**

- Each new route: auth, validation and error codes.
- Each gated existing route returns 404 for a blocked or suspended owner, in both directions: listing, service, need, profile, reviews by user, rental create and preview, booking create and preview.
- `MESSAGING_UNAVAILABLE` on start and on send.
- **Regression guard for Req 7.6:** a pending rental request and a pending booking between two people who then block each other can still be approved, accepted, declined and cancelled. Starting, ending and reviewing an active rental still work.

**Mobile:**

- Contract tests for `safety.contract.ts` and the conversation details additions.
- `ReportSheet`: reason → note → done, the note rule, the 429 copy, the "Also block" offer only when not blocked.
- `BlockConfirmSheet`: with and without a shared transaction.
- `BlockedPeopleScreen`: empty, list, unblock, error with retry.
- The conversation banner precedence (four cases) and `MESSAGING_UNAVAILABLE` handling.
- The review sheet keeping `CONTENT_NOT_ALLOWED` under the comment.
- The entry point is hidden on own content, per surface.
- The settings row list.

**UAT:** new cases in `hoador-mobile/docs/uat` covering each entry point, block effects across two accounts, unblock, the admin queue end to end (report on the phone, resolve on the web, owner notified), and the App Review path. They are added to the launch minimum, since this feature blocks submission.

---

## Security Considerations

- **Authorization.** Reports and blocks act only as the signed-in user. Admin routes use `requireAdminResponse`, and suspending an admin needs a superadmin.
- **No enumeration through reports.** A report on something the reporter can't see returns the same 404 as a missing item.
- **The block is not disclosed.** The blocked person gets the same 404 a missing item produces, and `canReply: false` with no reason. The block list returns only blocks the viewer created (Req 8.4).
- **Private content.** Snapshots and notes are readable only through admin routes and are never logged, emailed, sent to Sentry or put in push payloads. The push payload allowlist (`push-payload.ts:88-119`) already keeps text out of pushes. The Privacy Policy needs Alex's added sentence before launch.
- **Abuse of reporting.** The daily cap, the per-target dedupe, and the reporter's report count shown to admins together limit report-bombing.

## Performance Considerations

- `notBlockedWith` is uncorrelated: Postgres computes the viewer's blocked set once (two index lookups) and anti-joins it, rather than probing once per row.
- The suspension predicate reads a column the feeds already join. The needs count query adds one `EXISTS` on the user primary key.
- Point checks are one primary-key lookup each.
- Acceptance check (NFR 2): compare browse and needs feed timings on staging before and after.

---

## Design Decisions

| #       | Decision                                                                                                       | Rationale                                                                                                                                                                                                   |
| ------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-CS-1  | Blocks are separate predicates and checks, never folded into `canViewOwnerItem` or `ownerVisibleToViewerHome`. | Approve and accept re-run `canViewOwnerItem` (F2). Folding blocks in would strand pending requests and break Req 7.6.                                                                                       |
| D-CS-2  | Feeds use an uncorrelated `NOT IN` set for blocks.                                                             | One computation per query instead of a lookup per row (Req 7.10).                                                                                                                                           |
| D-CS-3  | Suspension hides content through query predicates, not by changing the content's state.                        | Lifting a suspension restores everything with no bookkeeping (Req 5.5), and it applies to every suspension, including those made from the user admin page (Req 5.6).                                        |
| D-CS-4  | New admin removal paths that reuse the review queue's storage, history rows and notifications.                 | The existing reject paths refuse live content (F3).                                                                                                                                                         |
| D-CS-5  | The report rate limit uses a table count.                                                                      | `enforceRateLimit` does nothing outside production (F4), which would make the limit untestable on staging.                                                                                                  |
| D-CS-6  | Duplicate reports are prevented by a partial unique index.                                                     | A database guarantee instead of a race-prone check.                                                                                                                                                         |
| D-CS-7  | Snapshots are stored as `jsonb` on the report.                                                                 | Each target type has different evidence, and the report must survive edits and deletion (Req 1.5).                                                                                                          |
| D-CS-8  | One new notification type, `content_removed`; listings and services reuse their existing rejection types.      | Owners get the same "Changes needed" experience they already know, and the enum grows by one.                                                                                                               |
| D-CS-9  | The text filter is an in-repo whole-word list and raises a `ValidationError` subclass.                         | Matches approved Req 9.3, adds no dependency, and mobile already places the error (F6).                                                                                                                     |
| D-CS-10 | Mobile entry points are in-screen.                                                                             | The header renders only a title, and its actions slot would remove the Messages and Notifications icons (F5).                                                                                               |
| D-CS-11 | A blocked or suspended profile returns 404, not the profile route's usual 403.                                 | Mobile maps 403 to "You can't see this profile", which would hint at the block.                                                                                                                             |
| D-CS-12 | Google sign-in copies the Google photo only for a **new** signup.                                              | `acceptLegalDocuments` re-copies `session.user.image` on every legal re-acceptance (`auth-service.ts:102-105`), which would restore a photo an admin removed. The new Terms version makes that path likely. |
| D-CS-13 | The admin detail shows the target's current state inline.                                                      | The user-facing pages apply viewer gates that can hide content from an admin. See Amendment 1.                                                                                                              |

---

## Requirements Amendments (applied 2026-11-30)

1. **Req 3.4** says the detail shows "a link to the current content if it still exists". Proposed wording: "the target's current state (whether it still exists, its moderation state and its current text), shown in the admin detail". This is the reason for D-CS-13.
2. **Req 7.1** lists favorites and home dashboard feeds. Neither currently returns another user's items: favorites is a placeholder with no API (`src/components/dashboard/favorites-client-component.tsx:37`), and the dashboard feeds return only the viewer's own items. The criterion stands for when they are built; no work is planned for them now.

## Pre-existing Issues Found (not fixed here)

Recorded so they aren't lost. None blocks this feature.

- `getListingById` increments `viewCount` before the visibility gates run (`listing.dal.ts:414-420`), so hidden and blocked viewers still count as views.
- `GET /api/reviews?revieweeId=` has no community visibility check (this design adds only the block and suspension check).
- `GET /api/services/listings/[id]` returns 404 for missing but 403 for not visible, so the two cases are distinguishable.
- Need fan-out does not filter suspended **recipients**, who still get in-app rows.
- `getRecentListingsNearUser` (`listing.dal.ts:2334-2445`) has no visibility filter at all. It has no callers today.

## Rollout

1. **Web first:** migration 0078 on dev, then staging, then prod through the cutover doc; web deployed to production **before** the app is submitted, because App Review uses the production backend.
2. **Mobile:** ships in the first production build (HOA-120). The contract defaults keep it working against a server without the new fields during staging testing.
3. **Outside engineering** (Requirements, "Outside Engineering"): the Terms update must **define** objectionable content (Google's policy), and the store forms are updated after the build ships.
