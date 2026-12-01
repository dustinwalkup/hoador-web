# Content Safety: Reporting and Blocking - Requirements Document

> **Status:** Approved 2026-11-30, including the four open questions below as written. Linear: HOA-127. Blocks HOA-110 (App Store submission) and HOA-111 (Google Play submission). Ships in the first production build (HOA-120).

## Introduction

People on Hoador post content other people see (listings, services, needs, reviews, profiles) and message each other one to one. Apple (App Review Guideline 1.2) and Google Play (User Generated Content policy) require apps like this to let users report objectionable content and abusive users, block users, and filter objectionable content, and require the developer to act on reports within 24 hours by removing the content and ejecting the user who posted it. Hoador has none of this today. Listings and services are approved before they go live, but there is no Report or Block action anywhere, and messages, needs, reviews and profiles have no moderation at all.

This spec adds:

- **Reporting** on listings, services, needs, reviews, profiles and conversations, with a reason and an optional note.
- **An admin reports queue** in the web admin, with Dismiss, Remove content and Suspend user actions, and an email to support for each new report.
- **Blocking**, enforced on the server in both directions, so it applies to the mobile app and the website alike.
- **A Blocked people list** in Settings, to undo a block.
- **A text filter** on the user content that goes live without approval (needs, review comments, profile bios).
- **Suspension that hides content.** Today a suspension signs the user out but leaves their listings, services and needs visible to everyone.

The work spans `hoador-web` (tables, API, enforcement, admin queue, email) and `hoador-mobile` (report sheet, block and unblock, Blocked people list). Web Report and Block buttons are deferred; server enforcement covers the website from day one.

### Facts this spec is built on (verified 2026-11-30)

- **Conversations are one per pair of people**, not per booking (`conversations_unique_user_pair`). Messages can carry an optional rental, listing or service link. Blocking messaging therefore blocks it for every transaction between the two people.
- **Feeds already share an owner-versus-viewer predicate** (`ownerVisibleToViewerHome` in `src/dal/visibility-sql.ts`), used by listings, services, needs, notifications and communities. Block filtering follows the same pattern.
- **Suspension** (`status = suspended`) revokes sessions, deactivates push, and makes the API return `ACCOUNT_SUSPENDED`. It does not hide the user's listings, services or needs: no feed filters on owner status.
- **Moderation states that exist:** listings `approval_status` (`pending_review`, `approved`, `rejected`); service listings `status` (`pending_approval`, `active`, `inactive`, `denied`); needs `deleted_at` and `close_reason`. Reviews and profiles have no moderation state.
- **There is no logged-out browsing** in the mobile app (Mobile Req 3.6.1), so every reporter and blocker is a signed-in user.
- **Legal documents are versioned.** A new Terms version is accepted at signup. Re-acceptance is only checked on the Google sign-in callback.

---

## Resolved Design Decisions

Agreed 2026-11-30 (the user accepted the proposed defaults).

1. **Spec location:** this folder. The mobile spec (`hoador-mobile/specs/mobile-app/1-requirements.md`) gets a short section pointing here, and the mobile work gets a task micro-plan in `hoador-mobile/specs/mobile-app/tasks/`.
2. **Block versus transactions:** a block never cancels or changes a rental, booking, payment, deposit, payout or dispute, and every lifecycle action keeps working. Messaging stops entirely in both directions. The block confirmation says when the two people share an active or pending transaction and points to support.
3. **The blocked person is not told.** The blocker's profile and posts disappear for them. Old links show "not available". The existing conversation stays readable with sending disabled.
4. **Reviews are not affected by blocks.** They stay writable for completed transactions and stay displayed. Abusive reviews are handled by reporting.
5. **Conversations are reported as a whole**, not message by message. The server stores a copy of the last 50 messages with the report, so admins see the evidence even if messages are later deleted. Admins therefore read private messages on report; the Privacy Policy must say so.
6. **Report reasons:** Spam or scam, Harassment or hate, Sexual or inappropriate, Dangerous or illegal, Fake or misleading, Something else. The note is optional except for Something else.
7. **After reporting:** a confirmation with a one-tap "Also block [name]". No automatic hiding at any report count. The reporter is not told the outcome in v1.
8. **Remove content** reuses existing moderation where it exists: a listing goes to `rejected` and a service to `denied`, each with the admin's reason, so the owner can edit and resubmit. A need is deleted. A review is hidden. A profile has its bio and photo cleared. The owner is told the reason every time.
9. **New-report alert:** an email to support@hoador.com. No Slack alert in v1.
10. **Filtering:** pre-approval of listings and services plus a blocked-terms check on needs, review comments and profile bios. Private messages are not filtered; reporting and blocking cover them.
11. **Terms:** new signups accept the new Terms version (existing behavior). Existing users get an email notice. No re-acceptance screen.
12. **Guidelines:** the zero-tolerance clause goes in the Terms of Service. The report sheet links to the Terms.
13. **Web:** server enforcement applies to the website from day one. Web Report and Block buttons come later.

---

## Glossary

- **Target:** the thing being reported: a listing (item for rent), a service, a need, a review, a profile, or a conversation.
- **Owner of a target:** the user responsible for it: listing owner, service provider, need creator, review author, profile's user. For a conversation, the other participant.
- **Block between A and B:** a block record exists with A blocking B, or B blocking A. Every effect in Requirement 7 applies when either direction exists.
- **Blocker / blocked person:** the user who created the block record, and the user it names.
- **Open report:** a report no admin has resolved yet.

---

## Requirements

### Requirement 1: Report content and users

**User Story:** As a member, I want to report a listing, service, need, review, profile or conversation that breaks the rules, so that Hoador can review it and act.

#### Acceptance Criteria

1. The mobile app shall offer a Report action on: listing detail, service detail, need detail, each displayed review, another user's profile, and a conversation thread.
2. The app shall not offer Report on the user's own listing, service, need, review or profile. IF a client submits a report on the reporter's own content THEN the server SHALL reject it.
3. WHEN the user chooses Report THEN the app SHALL present the six reasons from Decision 6 and an optional note of up to 1,000 characters. IF the reason is Something else THEN the note SHALL be required.
4. WHEN a report is submitted THEN the server SHALL record the reporter, target type, target id, owner of the target, reason, note, status open, and time.
5. WHEN a report is submitted THEN the server SHALL store a copy of the target's reportable content as it was at that moment (listing or service title, description and image URLs; need title and description; review rating and comment; profile name, bio and photo URL; conversation messages per criterion 6), so the report stays reviewable after the content is edited or deleted.
6. WHEN a conversation is reported THEN the server SHALL store the most recent 50 messages (sender, content, time) and SHALL accept the report only from a participant in that conversation.
7. IF the target does not exist or is not visible to the reporter THEN the server SHALL reject the report as not found.
8. IF the reporter already has an open report on the same target THEN the server SHALL NOT create a second one and SHALL respond as a success.
9. IF a user submits more than 20 reports in 24 hours THEN the server SHALL reject further reports with a rate-limit error, and the app SHALL show "You've sent a lot of reports today. Please try again tomorrow."
10. WHEN the report succeeds THEN the app SHALL confirm "Thanks for letting us know. We'll review this within 24 hours." and, IF the owner of the target is not already blocked, offer "Also block [name]".
11. The report sheet shall link to the current Terms of Service.
12. The owner of a target shall not be told they were reported. The reporter shall not be told the outcome (v1).
13. Reporting shall work on any target the reporter can see, including a review written about the reporter.

### Requirement 2: Alert support to each new report

**User Story:** As Hoador support, I want an email for every new report, so that reports are acted on within 24 hours.

#### Acceptance Criteria

1. WHEN a report is created THEN the system SHALL email support@hoador.com with the target type, reason, report time and a link to the report in the admin queue.
2. The email shall not contain the reported content, the note or message text. Those stay behind admin sign-in.
3. IF the email fails to send THEN the report SHALL still be saved, and the failure SHALL be logged and sent to Sentry.
4. WHEN an existing open report on the same target receives an additional report from a different reporter THEN the system SHALL send an email for it as well.

### Requirement 3: Admin reports queue

**User Story:** As an admin, I want a queue of reports with the evidence and the actions in one place, so that I can resolve each one within 24 hours.

#### Acceptance Criteria

1. The web admin shall have a Reports page next to listing review, accessible only to admins and superadmins.
2. The queue shall list open reports first, oldest first, showing target type, reason, how long ago it was reported, and how many open reports exist on the same target. It shall filter by status (open, resolved) and target type.
3. WHILE a report has been open for more than 24 hours, the queue SHALL mark it overdue.
4. The report detail shall show: the stored copy from Requirement 1.5 and 1.6, the target's current state (whether it still exists, its moderation state and its current text), the reporter's note, the owner of the target (with prior report count and suspension status), and the reporter (with how many reports they have filed).
5. The admin shall be able to resolve a report as **Dismiss**, **Remove content**, **Suspend user**, or **Remove content and suspend user**, with an optional internal note. Remove content shall not be offered for a conversation.
6. WHEN an admin resolves a report THEN the system SHALL resolve every other open report on the same target with the same outcome, recording the admin, the time, the outcome and the note on each.
7. WHEN an admin resolves a report THEN the system SHALL write an audit log entry.
8. The admin dashboard shall show the number of open reports and the age of the oldest.

> **Amendment note (2026-11-30, design approval).** Criterion 4 originally asked for "a link to the current content if it still exists". The user-facing pages apply viewer gates (`canViewOwnerItem`) that can hide content from an admin, so a link could open a "not found" page for content that still exists. The detail now shows the target's current state inline. See `2-design.md` D-CS-13.

### Requirement 4: Remove reported content

**User Story:** As an admin, I want removing content to take it out of view and tell its owner why, so that the community stays safe and owners can correct honest mistakes.

#### Acceptance Criteria

1. WHEN an admin removes a listing THEN the system SHALL set it to `rejected` with the admin's reason, exactly as a listing review rejection does today (owner notified, can edit and resubmit).
2. WHEN an admin removes a service THEN the system SHALL set it to `denied` with the admin's reason, exactly as a service review denial does today.
3. WHEN an admin removes a need THEN the system SHALL soft-delete it with close reason admin and notify the creator with the reason.
4. WHEN an admin removes a review THEN the system SHALL hide it from every surface it appears on, recalculate the reviewee's rating aggregates without it, and notify the review's author with the reason. The review row shall be retained.
5. WHEN an admin removes a profile THEN the system SHALL clear the user's bio and profile photo and notify the user with the reason.
6. Removal shall take effect for all clients immediately on the next request; no client cache shall be relied on to hide removed content.

### Requirement 5: Suspension hides the user's content

**User Story:** As an admin, I want suspending a user to also take their posts out of view, so that suspension actually removes an abusive user from the community.

#### Acceptance Criteria

1. WHILE a user is suspended, the system SHALL exclude their listings, services and needs from every browse, search, favorites and need-linked listing list, and SHALL respond to direct requests for them, and for their profile, as not available.
2. WHILE a user is suspended, no other user SHALL be able to start a conversation, rental request or service booking request with them.
3. Suspension shall not change existing rentals, bookings, payments, deposits, payouts or disputes. Admins handle those case by case.
4. Reviews the suspended user wrote shall remain displayed unless removed individually under Requirement 4.4.
5. WHEN a suspension is lifted THEN the user's content SHALL become visible again without any action from them, in whatever moderation state it was in before.
6. These rules shall apply to every suspension, not only suspensions made from the reports queue.

### Requirement 6: Block a user

**User Story:** As a member, I want to block someone who is bothering me, so that we no longer see each other's posts and they can't message me.

#### Acceptance Criteria

1. The mobile app shall offer Block on another user's profile, in a conversation thread, and in the report confirmation (Requirement 1.10). It shall not be offered on the user's own profile.
2. WHEN the user chooses Block THEN the app SHALL confirm with a sheet explaining: "You won't see each other's listings, services or needs, and neither of you can send messages. They won't be told."
3. IF the two users share a rental or booking that is pending, approved or active THEN the confirmation SHALL add: "You still have a rental or booking together. It continues as normal. If you need help, contact support." with a link to support.
4. WHEN the block is confirmed THEN the server SHALL record the blocker, the blocked person and the time. Blocking someone already blocked SHALL succeed without creating a duplicate.
5. The server shall reject a user blocking themselves.
6. The blocked person shall not be notified.

### Requirement 7: What a block does (server-enforced, both directions)

**User Story:** As a member who blocked someone, I want the block to hold everywhere, on the app and the website, so that they can't reach me another way.

#### Acceptance Criteria

1. WHILE a block exists between A and B, every list of listings, services and needs returned to either of them (browse, search, favorites, need-linked listings, home dashboard feeds) SHALL exclude the other's items.
2. WHILE a block exists between A and B, a request by either for the other's listing, service, need or profile SHALL respond as not available, with the same response used for content that does not exist.
3. WHILE a block exists between A and B, the server SHALL reject a new message from either to the other, and SHALL reject starting a new conversation between them, with the error "You can't message this person."
4. WHILE a block exists between A and B, their existing conversation SHALL remain in both inboxes and remain readable. For the blocker the app SHALL show "You blocked [name]." with an Unblock action in place of the message input. For the blocked person the app SHALL show "You can't reply to this conversation." in place of the message input.
5. WHILE a block exists between A and B, the server SHALL reject a new rental request or service booking request from either to the other, with the same not-available response as criterion 2.
6. A block SHALL NOT change any existing rental, booking, payment, deposit, payout or dispute between A and B. Accept, decline, cancel, start, end, condition reports, reviews and disputes SHALL keep working, and their system notifications SHALL keep being sent.
7. WHILE a block exists between A and B, the system SHALL NOT send either of them notifications generated by the other's content (new need in the community, a listing created from their need).
8. Reviews SHALL NOT be affected by a block (Decision 4).
9. The rules shall be enforced in the server's data layer, so the website, the mobile app and any future client get them without client-side filtering.
10. Block checks shall not add a query per row; feeds shall filter in the same query that loads them.

> **Amendment note (2026-11-30, design approval).** Criterion 1 names favorites and home dashboard feeds. Neither returns another user's items today: favorites is a placeholder with no API, and the dashboard feeds return only the viewer's own items. The criterion stands for when they are built. No work is planned for them in this feature.

### Requirement 8: Blocked people list and unblock

**User Story:** As a member, I want to see who I've blocked and undo a block, so that I stay in control.

#### Acceptance Criteria

1. The mobile app shall have a Blocked people screen in Settings listing each person the user blocked (name, photo, date blocked), newest first, with an empty state "You haven't blocked anyone."
2. WHEN the user taps Unblock and confirms THEN the server SHALL delete the block and every effect in Requirement 7 SHALL end immediately, except where a block in the other direction still exists.
3. The Unblock action in a conversation (Requirement 7.4) shall behave the same as unblocking from the list.
4. The list shall show only blocks the user created, never who has blocked them.

### Requirement 9: Filter objectionable text that skips approval

**User Story:** As a member, I want obviously offensive text kept out of needs, reviews and profiles, so that content that isn't pre-approved still meets a minimum bar.

#### Acceptance Criteria

1. WHEN a user creates or edits a need title or description, a review comment, or a profile bio containing a blocked term THEN the server SHALL reject the submission without saving it, identifying the field.
2. The app shall show the rejection on the field: "Please reword this. It contains language that isn't allowed on Hoador."
3. Matching shall be case-insensitive and whole-word, against a server-maintained list of terms.
4. The filter shall not apply to private messages, or to listing and service text (which are approved before going live).
5. The filter shall apply to every client, because it runs on the server.

### Requirement 10: Account deletion and the new data

**User Story:** As a member deleting my account, I want my blocks removed, and as Hoador, we want report history kept, so that deletion is complete and moderation history survives.

#### Acceptance Criteria

1. WHEN an account is deleted (anonymized) THEN every block where the user is either party SHALL be deleted.
2. WHEN an account is deleted THEN reports filed by or against the user SHALL be retained, pointing to the anonymized user, and open reports against them SHALL remain in the queue.

---

## Non-Functional Requirements

1. **Server authority.** Every rule in Requirements 5 and 7 is enforced on the server. The mobile app may hide controls for clarity but never relies on itself to hide content.
2. **Performance.** Block lookups are indexed in both directions. Feed queries filter blocks in the same query. Browse and needs feed response times do not measurably regress on staging data.
3. **Privacy.** Report content copies, notes and message copies are visible only to admins. They never appear in emails, logs, Sentry events or push payloads.
4. **Audit.** Every admin resolution writes an audit log entry (actor, report, outcome, time).
5. **Contracts.** Every new endpoint has a shared contract schema used by the web route and the mobile client, per Mobile Req 2.6.
6. **Migrations.** The new tables and columns ship as one migration. Its production step is logged in `plans/backend-audit/13-production-cutover.md` with dev, staging and prod status.
7. **Testing.** Built test-first per `.ai/AI-tdd-methodology.md`. Block enforcement is tested per surface in both directions, against real Postgres for the feed queries.
8. **Accessibility.** The report sheet, block confirmation and Blocked people screen meet Mobile Req 23.4.

---

## Out of Scope (v1)

- Report and Block buttons on the website (server enforcement still applies).
- Reporting a single message.
- Automatic hiding after a number of reports.
- Telling the reporter the outcome.
- Filtering private messages, or AI-based moderation of any text.
- A screen that makes existing users accept the new Terms.
- Admin tools in the mobile app.
- Appeals of a removal or suspension, beyond contacting support.
- Slack alerts for new reports.

---

## Outside Engineering (required to close the store gap)

These are not code, but the store requirement is not met until they are done.

1. **Alex:** add the zero-tolerance clause (objectionable content and abusive users) to the Terms of Service and publish it as a new version. Add a sentence to the Privacy Policy that Hoador reviews reported content, including reported messages.
2. **Founders:** decide who works the reports queue and commit to acting within 24 hours, weekends included.
3. **Email existing users** about the updated Terms (Decision 11).
4. **Store forms, after the build ships:** change Google Play's content rating answers for blocking and reporting to Yes, and answer Apple's age rating questions the same way.
5. **App Review notes:** tell reviewers where Report and Block are (profile and conversation menus, detail screen menus, Settings > Blocked people).

---

## Questions Resolved at Approval

These went past the agreed defaults or set new numbers. All four were approved as written on 2026-11-30.

1. **Requirement 5 (suspension hides content)** is new. It came from finding that suspension today leaves a suspended user's posts visible. Apple's rule is to remove the content and eject the user.
2. **Numbers:** 50 stored messages per conversation report, 20 reports per user per day, 1,000-character note.
3. **Requirement 2.2:** the support email carries a link only, never the reported content.
4. **Requirement 7.7:** blocks also suppress need notifications between the two people.
