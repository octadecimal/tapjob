# Iteration 1

**Status:** complete

All eleven slices merged. The [connected acceptance check](#connected-acceptance-check) was never run.
The retired web app is preserved on [snapshot/web-app-2026-12-23](https://github.com/octadecimal/tapjob/tree/snapshot/web-app-2026-12-23)
and tagged [`web-app-final`](https://github.com/octadecimal/tapjob/tree/web-app-final).

[Planning index](../plans.md)

**Goal** Follow one fictional participant on a phone from an invitation to
one controlled opening, one explicitly simulated application and one synthetic
Gmail receipt. A fresh ChatGPT chat and the web dashboard must independently
read back the same saved record. Report where the participant needed help.

## Why

Someone should be able to put down their phone and pick up their search later
without reconstructing a conversation. Several parts worked separately. None
of the trials established that the whole journey works.

| Observed with ChatGPT Pro | Limit and proposed response |
| --- | --- |
| OAuth trials covered fresh web chats, Android and dashboard readback, replay and a second identity. An expired grant did not refresh. | Test identity isolation and expiry separately. Stop for reconnection when necessary. |
| Web and Android followed revised synthetic instructions without a ZIP. Another context skipped verification. | Serve current guidance with the tools. Enforce prerequisites on the server. |
| Live search returned stale and uncertain leads. One ordinary answer was saved and reused on the web across differently worded questions. | Recheck the opening and test both equivalent and misleadingly similar questions. |
| URL-only PDF transfer succeeded 0 of 2 times. Direct chat attachments reached exact review 2 of 2 times with permissions and retries. Fetched and embedded content was readable. Browser outages interrupted testing. | Upload and reuse from storage remain uncertain. Compare actual bytes at the destination and measure manual attachment separately. |
| ChatGPT read two recipient-free synthetic Gmail drafts and accurately wrote manual and one-time scheduled updates to a constrained test endpoint. | No combined authenticated flow, incoming mail or notification delivery was proved. Check one synthetic update through the private connection. |

ChatGPT Plus remains untested. Phone setup, phone writes, phone browser
control, file transfer and access renewal all need direct evidence.

## Decisions

The organizer confirmed these directions. Decisions 16–20 describe the wider
product and do not expand the trial in Decision 26.

1. Design for someone with limited technical experience using a phone. Allow laptop help with setup (Dec 22, 2026).
2. Admit a new participant by one operator invitation used once. Returning users sign in with Google alone (Dec 22, 2026).
3. Google sign-in grants no Drive or mailbox access. Keep Drive disconnected (Dec 22, 2026).
4. Limit administration to accounts and invitations (Dec 22, 2026).
5. Tapjob durably owns each person's data across sessions and devices (Dec 22, 2026).
6. Home is the web dashboard, even when empty. Show Needs You, progress and recent activity (Dec 22, 2026).
7. Use ChatGPT as the primary channel for updates through a private, authenticated remote MCP connection (Dec 22, 2026).
8. Maintain guidance centrally at runtime. Support manual setup and a prompt the participant can copy (Dec 22, 2026).
9. Use an editable, one-step-at-a-time wizard. Explain how an optional résumé helps and accept experience without one (Dec 22, 2026).
10. Infer suitable roles from experience. Allow optional preferences, location, remote, hybrid and on-site work, relocation and free-text hard requirements (Dec 22, 2026).
11. Save suitable openings automatically. Saving grants no permission to apply (Dec 22, 2026).
12. Allow stale leads during discovery (Dec 22, 2026).
13. Save ordinary answers for equivalent questions unless the person opts out. Let them review, edit and delete answers on the web. Keep the trial to ordinary questions (Dec 22, 2026).
14. For the mock form, use the ChatGPT browser, saved answers and the original PDF. Allow manual attachment and check the receiving form's fields and exact bytes independently (Dec 22, 2026).
15. The participant connects Gmail to ChatGPT alone. Track minimal structured updates via MCP and preserve the alert during a Tapjob outage (Dec 22, 2026).
16. Support on-demand and scheduled discovery in the wider product (Dec 22, 2026).
17. Future submission choices are manual submission, approval per form or explicit batch approval with exceptions. The default remains undecided (Dec 22, 2026).
18. Future employer email help levels are Track, Assist and Act (Dec 22, 2026).
19. Future ChatGPT and web push alerts are configurable and should avoid duplicates (Dec 22, 2026).
20. Reserve the ten follow-ups listed below for iteration 2 (Dec 22, 2026).
21. Use the approved [visual reference](https://github.com/octadecimal/tapjob/blob/snapshot/web-app-2026-12-23/docs/mockups/index.html) at `980a8abdba41041de3aa3f7e6259553a290f1a98` despite its draft labels. ChatGPT scenes and the setup code are illustrations (Dec 22, 2026).
22. Use pnpm, Vite, strict TypeScript, React, Tailwind, shadcn/ui, Radix and Hookstate (Dec 22, 2026).
23. Use NestJS on Node.js 24, SQLite via better-sqlite3, Google OAuth and remote MCP (Dec 22, 2026).
24. Use GitHub Actions. Eventual hosting runs natively on Linux with systemd and Caddy, without Docker. The host remains open (Dec 22, 2026).
25. Normal review starts with **all ready jobs** in a fixed snapshot. Exclude later finds and unresolved must-haves. “Not now” skips this batch. “Dismiss job” hides only that posting until restored. Both are reversible. A single-job request stays narrow (Dec 22, 2026).
26. Prove only the synthetic journey in the goal, with explicit simulated completion. Record interventions. No real application, employer contact, production use, live participant data, personal mailbox or new subscription (Dec 22, 2026).
27. Use TanStack Router for web navigation (Dec 22, 2026).

## Proposed design

The design, slice boundaries, working labels and trial procedure below are
proposals. Use one NestJS service with feature modules. Web requests under
`/api` and authenticated MCP tools call the same services. Chat history alone cannot
support independent readback. Separate web and chat stores would require
reconciliation before either could give a trustworthy answer.

- Resolve the participant from a verified session or scoped grant. Check
  ownership on every access, even for operators. Validate both entry points.
  Treat posting, form and email text as data with no authority to issue commands.
- Keep one record per participant and posting. A saved lead is ready or
  needs checking. Review fixes the selection. An explicit request starts
  filling. Missing evidence pauses the attempt in Needs You. A matching form
  receipt moves it to review. Only the participant can mark it simulated.
  Append a matched mail receipt without changing simulation into a real
  submission. Derive dashboard counts, activity and chat responses from that
  record and its revision.
- Use transactions for state changes and their events. Replaying the same
  operation returns its original result without another event. Reject
  conflicting payloads, stale versions and invalid transitions. After an
  uncertain write, read back before offering a retry. Never retry silently.
- Keep originals private and isolate the simulated employer from Tapjob's
  database. The receiving form independently reports what arrived. A chat
  claim alone cannot advance completion. Keep private content, credentials
  and raw messages out of logs, shared evidence and Git.

Slice 1 owns shared storage and contracts. Slices 2–5, 7 and 8 can then
start together. Each owns its feature module and tests. Test identities and
stand-in clients exist only in tests. Slice 3 supplies web sessions. Slice 6
binds MCP grants to those accounts. Slices 9 and 10 register and test the
protected tools. Slice 11 rehearses the integrated journey. The checks in
each slice use local fixtures and require no external access. Only a
separately approved connected trial can establish the external result.

For each change, start with a failing behavior check. Use unit tests for
rules, disposable SQLite for persistence and Playwright against the production
build at phone and desktop widths. Follow the [UI guide](https://github.com/octadecimal/tapjob/blob/snapshot/web-app-2026-12-23/docs/ui-style-guide.md).
Pair implementation and mockup screenshots at matching widths and states.
Explain differences, including simulation wording. Use only the identified
states in each offline copy. Omit unrelated features, promises and sample
results. Keep all connected services out of CI.

## Slices

### Slice 1: Runnable foundation

- **Status:** merged in #4
- **Merge:** on green

Moved application packages, lockfile, contributor instructions, and GitHub Actions to pnpm 12 while keeping npm 11 for the pinned `npm run upshot -- plans check` workflow. Added strict TypeScript workspaces for `@tapjob/shared`, the NestJS API (`apps/api`) with same-origin `/api/health` and SQLite migrations/records, the React Vite + Tailwind + Radix + Hookstate + typed TanStack Router UI (`apps/web`) with foundational design tokens, and the Playwright production smoke suite (`e2e`).

Rules:

- Use pnpm 12 with a committed `pnpm-lock.yaml` for application packages and scripts while retaining npm 11 for `npm run upshot -- plans check` and its root full-SHA pin; run `pnpm build` before lint, typecheck, and test on a clean checkout.
- Only the `records` module (`apps/api/src/records`) writes `application_records`, `application_record_events`, and `application_record_idempotency`; Slices 4, 7, 9, and 10 must use `RecordsService` / `RecordsPublicInterface` for all owner-scoped reads and transactional transitions. Only `lead_verified` and `lead_rechecked` may update checked posting facts, `lead_restored` returns dismissed records to `check_first`, and ISO timestamps normalize to UTC milliseconds before hashing and storage.
- Every SQLite migration runs with its `schema_migrations` version insert inside one `BEGIN IMMEDIATE` transaction and is verified for fresh install, upgrade from the previous version, and rollback of both schema and version on failure. Set `TAPJOB_DB_PATH` explicitly outside automated tests so production boots never fall back silently to `:memory:`.
- Production builds serve the React SPA and `/api/*` from the NestJS server on the same origin; browser code calls relative `/api/*` paths.

### Slice 2: Controlled posting and independent form

- **Status:** merged in #6
- **Depends on:** Slice 1
- **Merge:** on green

Added the isolated `@tapjob/receiver` package (`apps/receiver`) serving a synthetic controlled posting (`northgate-receiving-clerk`) and independent mock form with `open`, `closed`, and `changed` states, monotonic internal `postingRevision` and non-reusable `postingVersion`, strict ordinary-field and synthetic PDF validation (up to exact 2 MiB limit) with retry draft retention, exact trimmed-string field and SHA-256 + byte-length PDF comparison, and unit, integration, and Playwright browser tests. Separated the public form listener from a loopback-only Bearer-authenticated `/channel/*` control and evidence listener (authenticating before JSON parsing), held received fields and uploads strictly in memory during review, zeroed and discarded parser and retained buffers on copy, error, completion, cancellation, supersession, expiry, or shutdown, and included zero outbound delivery paths.

Rules:

- Keep the controlled posting and independent mock form isolated in `@tapjob/receiver` (`apps/receiver`) with zero access to Tapjob's database and zero outbound delivery paths; Slices 7, 9, and 11 interact with it over HTTP (`/postings` and the authenticated `/channel/*` listener) or via its exported runtime (`startReceiverServers`).
- Never mount `/channel/*` control or evidence routes on the public form listener or expose the private channel port (`RECEIVER_CHANNEL_PORT`) over a Tailnet or public relay; bind the private channel to loopback only and authenticate with `Authorization: Bearer <token>` before JSON parsing (never query parameters).
- Enforce one posting-currency rule (`state === 'open'` and matching monotonic `postingRevision` + non-reusable `postingVersion`) across attempt issue, form availability, submit, evidence, verify, and completion; bind required `expectedFields` (compared via exact trimmed string equality across all 6 allowlisted ordinary fields) and expected PDF SHA-256 + byte length at attempt issue and reject overrides on `/verify`.
- Require `{ receiptId }` on `/complete` and revalidate posting currency, active attempt, bound receipt, exact ordinary fields, and exact PDF bytes immediately before marking simulated completion and discarding memory; `/cancel` and `/supersede` return truthful terminal states with same-state replay, and `supersedesAttemptRef` validates prior references while permitting genuine restarts after expiry or cancellation.

### Slice 3: Invitation and returning sign-in

- **Status:** merged in #7
- **Depends on:** Slice 1
- **Merge:** on green

Added the NestJS identity module (`apps/api/src/identity`), provider-partitioned SQLite migration `003_identity_accounts_invitations_sessions`, defensive migration version/name validation, shared identity contracts and post-normalization `sanitizeReturnTarget`, and composable React invitation, returning sign-in, and operator account/invitation screens (`apps/web/src/features/identity`). Google sign-in uses `openid-client` v6 requesting only `openid email profile` (accepting Google's `userinfo.email`/`userinfo.profile` callback aliases while rejecting all other scopes) over HTTPS with PKCE S256, `state`, `nonce`, `iss`/`aud`/`exp` and `email_verified` verification, retryable discovery, `HttpOnly; SameSite=Lax` sessions, synchronizer CSRF and same-origin checks, short-lived server-held invitation resume handles across refresh/cancel/retry, atomic `BEGIN IMMEDIATE` invitation redemption, authoritative single-operator bootstrap, and a loopback-only fake provider for tests and local synthetic previews.

Rules:

- Only `IdentityModule` (`apps/api/src/identity`) writes `accounts`, `invitations`, `web_sessions`, `oauth_transactions`, and `invite_resumes`. Private web routes must use `WebSessionGuard` and `@CurrentParticipant()` (plus `OperatorGuard` for operator-only administration) and never trust client-supplied participant IDs.
- Slice 6 must verify existing active accounts through `IdentityService.getActiveAccountByParticipantId` or an active `WebSessionGuard` session before issuing MCP grants; disabling an account or demoting an operator revokes active sessions and invalidates unredeemed invitations from that issuer immediately.
- Google OAuth must request only `openid email profile`, accept only Google's `userinfo.email`/`userinfo.profile` aliases on return, require an explicit trusted `TAPJOB_PUBLIC_ORIGIN` (HTTPS outside loopback) with non-contradictory `Secure` cookie config, and never trust arbitrary `Host` or proxy headers. `FakeGoogleIdentityProvider` requires explicit opt-in (`TAPJOB_AUTH_PROVIDER=fake` + `TAPJOB_ALLOW_FAKE_AUTH=true` or explicit test `providerMode: 'fake'`), refuses any real Google credential field, binds/accepts loopback only, partitions records by `auth_provider` (symmetrically failing closed before any writes if a database contains records from the other auth provider), and is never shared across Tailnet.
- Slice 4 composes identity screens and route pieces from `apps/web/src/features/identity` (`createIdentityRoutes`, `useAuthSession`, `RequireAuth`, `getSessionCsrfToken`) using the canonical `IDENTITY_ROUTE_PATHS` (`/signin`, `/invite`, `/admin`) and `sanitizeReturnTarget` from `@tapjob/shared`.
- The SQLite migration runner requires contiguous 1-based migration definitions and verifies persisted `schema_migrations` rows are an exact name-matched prefix before any writes so gaps or cross-slice version collisions fail closed instead of silently skipping; identity stays at version 3 and downstream slices renumber to higher versions as they integrate.

### Slice 4: Home, Needs You and application history

- **Status:** merged in #8
- **Depends on:** Slice 1
- **Merge:** on green

Added the typed TanStack Router shell, Home dashboard, Needs You resolution flow, Your Applications split list/detail timeline, and owner-scoped `/api/dashboard` endpoints backed by `RecordsService` and integrated with Slice 3's `WebSessionGuard`, CSRF protection, canonical `/signin`, and `RequireAuth`. Verified empty, populated, stale, load-error/retry, session expiry, CSRF rotation, filter normalization, deep-link/Back, redirect validation, secret stripping, and light/dark 320px/1280px UI fidelity with unit, SQLite/Supertest, and Playwright tests.

Rules:

- All web dashboard reads and Needs You transitions go through `RecordsService`, enforce Slice 3's `WebSessionGuard` (HttpOnly session cookie, same-origin + `X-Tapjob-CSRF` on mutations), and return `Cache-Control: no-store`. Private web routes wrap in `RequireAuth` and share the single canonical `/signin` route from `createIdentityRoutes`. Opt-in non-production synthetic fixture mode is restricted to disposable SQLite paths and never runs in production.
- Needs You resolution enforces step-matching at the service (replay-safe) and keeps paused questions open without discarding answers until Slice 8 binds `NEEDS_YOU_ANSWER_HANDLER`.
- Use `@tapjob/shared` navigation helpers (`sanitizeReturnPath`, `isSensitiveParamName`, `isInviteConsumptionPath`, `hasSensitiveFragment`, `sanitizeUrlForLogging`, and filter schemas) for all shareable URL filters, return paths, and history cleanup so external redirects, fragments, nested return links, and invitation/OAuth secrets never survive in history or logs (deferring invite-path clearing until Slice 3 calls `clearConsumedAuthSecrets`).
- Keep global element base styles inside `@layer base` in `apps/web/src/styles/tokens.css` so Tailwind v4 utility colors (`text-primary-foreground`, etc.) override default link colors, keep explicit simulation labels visible on simulated records and timelines, and keep record-level overdue check visibility even when other records are fresh.

### Slice 5: Editable profile and original PDF

- **Status:** merged in #5
- **Depends on:** Slice 1
- **Merge:** on green

Added shared profile contracts (`packages/shared/src/profile.ts`), canonical `/start` return-path sanitization (`packages/shared/src/navigation.ts`), SQLite migration `004_participant_profiles_and_resumes`, the `profile` NestJS module (`apps/api/src/profile`) protected by Slice 3's `WebSessionGuard`/CSRF with separate private PDF blob storage, pinned original PDF reads, and `no-store` caching, and `RequireAuth`-guarded TanStack Router profile screens (`apps/web/src/features/profile`) integrated inside Slice 4's authenticated `AppShell` on `/profile` (with account/operator/retry-sign-out controls) and focused wizard chrome on `/start/*`, with draft preservation, stale-retry/obsolete-skip invalidation, background CSRF token refresh without auto-writing, generation-guarded `401` cache clearing, and double-tap idempotency.

Rules:

- Only the `profile` module (`apps/api/src/profile`) writes `participant_profiles`, `participant_resume_metadata`, `participant_resume_blobs`, and `profile_operation_idempotency`; downstream slices (7 and 9) must use `ProfileService` (`readScopedProfile` and `readPinnedOriginalResumePdf`) rather than querying profile tables directly. `profile_operation_idempotency` retains metadata-only `ParticipantProfile` JSON responses for replay protection and must never store raw PDF bytes.
- Keep private original PDF bytes in `participant_resume_blobs` separate from ordinary profile reads (`GET /api/profile` and `readScopedProfile` return metadata only and never raw bytes); `readPinnedOriginalResumePdf` enforces strict participant ownership (denying operators and other participants) and requires pinned `expectedResumeId` and `expectedSha256` with integrity re-verification. Slice 5 does not store or validate form attempts; Slice 9 must verify a current, unexpired, owner-bound attempt matching `(participantId, expectedResumeId, expectedSha256)` before calling `readPinnedOriginalResumePdf` to release bytes.
- Profile routes require `WebSessionGuard` (verified HttpOnly session plus same-origin and `x-tapjob-csrf` verification on mutations) and emit `Cache-Control: no-store`; the client binds mutating requests to the identity store's active CSRF token, refreshes rotated CSRF tokens in the background without auto-writing or dropping drafts, invalidates stale sessions and clears cached profile data on `401` / sign-out / owner switch, and surfaces persistent `403` without retry.
- Setup completion requires `firstName`, `location`, `workplaceModes`, and `relocation` plus explicit answer/skip decisions for `resume`/`experience`, `roles`, and `musts`; `readScopedProfile` reports truthful `roleInferenceMode` across explicit roles, written experience, résumé-only, both, or insufficient context.
- Slice 4's `AppShell` hosts `/profile` (replacing the temporary placeholder while preserving operator/status links and inline retry sign-out), while `/start` and `/start/*` remain focused outside the tab bar under `RequireAuth` and canonical `/signin` `returnTo` sanitization.

### Slice 6: Private ChatGPT connection

- **Status:** merged in #11
- **Depends on:** Slice 3
- **Merge:** on green

Added Tapjob's private OAuth 2.1 and remote Streamable HTTP MCP connection (`apps/api/src/mcp`), contiguous SQLite migration `007_mcp_private_connection`, shared MCP contracts (`packages/shared/src/mcp.ts`) with `/connect` preserved in `ALLOWED_INTERNAL_PREFIXES`, transactional account-disable revocation (`IdentityService.registerAccountDisabledHook`), centrally maintained runtime guidance with monotonic code-revision upgrades, the authenticated `McpToolRegistry` contract seam for Slices 9 and 10, and composable phone-first Connect ChatGPT, Consent, and Setup Summary screens (`apps/web/src/features/connection`). Verified locally with unit, populated v6-to-v7 migration/rollback, `@modelcontextprotocol/sdk` OAuth/MCP client, and Playwright tests on loopback synthetic fixtures; external ChatGPT connector form fields, callback acceptance, and live token renewal remain unverified until the separately approved connected trial.

Rules:

- Only `McpModule` (`apps/api/src/mcp`) writes `mcp_oauth_clients`, `mcp_consent_requests`, `mcp_authorization_codes`, `mcp_grants`, `mcp_consumed_refresh_tokens`, `mcp_connection_preferences`, and `mcp_runtime_guidance` (migration `007_mcp_private_connection`); downstream slices (9 and 10) must register protected tools through `McpToolRegistry` with explicit required scopes, strict Zod input schemas passed directly to MCP SDK `registerTool` (advertising `additionalProperties: false` and rejecting unknown keys before invoking handlers), optional output schemas, fresh active-grant and active-account re-verification on every execution, and `participant.authSource === 'mcp_grant'`, and skipped client checks cannot bypass server rules.
- Register `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server`, `/oauth/*`, and `/mcp` outside `/api` and ahead of the SPA fallback; reject authenticated non-`POST` requests (`GET`, `DELETE`) on stateless `/mcp` with `405` and `Allow: POST`.
- Issue MCP grants only for existing active signed-in accounts via pre-registered no-secret public OAuth 2.1 clients (`PKCE S256`, exact `redirect_uri` validation before any OAuth error redirect, `resource` audience binding, single-use authorization codes and rotating refresh tokens with replay revocation, and opaque server-side consent resume handles); disabling an account must permanently revoke all active `mcp_grants` and consume unused `mcp_authorization_codes` and pending participant-bound `mcp_consent_requests` for that participant in the same SQLite transaction without reviving them on re-enable (unauthenticated consent requests without a bound participant are rejected by `WebSessionGuard` and active-account checks).
- Report `connected` only from the newest relevant grant's own authenticated MCP readback and usable access expiry (distinguishing `refresh_needed` from `connected` and requiring fresh readback on replacement grants), auto-upgrade `code_default` runtime guidance monotonically on existing databases without reinstall (never letting an older `codeRevision` overwrite newer persisted guidance), and compose `/connect`, `/connect/consent`, and `/connect/done` via `createConnectionRoutes` behind `RequireAuth` and `WebSessionGuard`/CSRF.

### Slice 7: Save openings and review the ready set

- **Status:** merged in #10
- **Depends on:** Slice 1
- **Merge:** on green

Added shared openings and ready-set snapshot contracts, SQLite migration `006_openings_and_ready_set_snapshots` (`opening_evaluations`, `opening_search_runs`, `ready_set_snapshots`, `ready_set_snapshot_items`, and `ready_set_snapshot_idempotency`), server-side controlled-catalog search and hard-rule evaluation wired to `ProfileService` and `WebSessionGuard` (`apps/api/src/openings`), and the authenticated Openings, Opening Detail, Dismissed, and Ready-Set Review UI inside `AppShell` (`apps/web/src/features/openings`). Verified with unit, SQLite/HTTP integration, Linux `320px` overflow checks, and phone/desktop Playwright journeys.

Rules:

- `/api/openings` sets `Cache-Control: no-store` via middleware and enforces Slice 3's `WebSessionGuard` (`@CurrentParticipant()`, `HttpOnly` session cookie, same-origin check, and `X-Tapjob-CSRF` on state-changing routes) with zero fixture identity bypass; `OpeningsModule` binds `OPENINGS_PROFILE_READER` to `ProfileServiceProfileReader` (`ProfileService.readScopedProfile` with `purpose: 'job_matching'` for the authenticated actor, aligned with all Profile field limits including 255-char filenames and 500-char role text while keeping unstructured prose out of exact role matching and preserving `roleInferenceMode`).
- Search and save exclusively from the controlled catalog; reject unknown postings and destinations, evaluate only whole-string simple anchored hard rules strictly from structured fixture facts (keeping compound, unrelated-dollar, annual-salary, and undetermined day-only rules in `check_first`), clamp display labels to 120 chars while preserving full 240-char rule text, validate before committing, stamp live verification time only when the default static catalog provider actually checks a trusted fixture (keeping saved reads and pinned stale fixtures stale), and require a fresh check of current fixture and latest profile before marking any job `ready`.
- Persist all opening record writes and transitions exclusively through `RecordsService` inside all-or-nothing owner-scoped `BEGIN IMMEDIATE` transactions (reusing `RecordsService`'s savepoint support); check idempotent replay before mutable state/time, restore only `dismissed` openings via `lead_restored` to `check_first`, keep dismissals across searches, and leave other postings from the same employer untouched.
- Create fixed, versioned ready-set snapshots transactionally from committed records after rechecking current fixtures and latest profile; harmless repeat searches neither add later discoveries nor invalidate unchanged selections, undo updates displayed facts consistently and excludes changed postings for fresh review, finalizing supersedes older reviewed snapshots, `getReviewedSnapshotForHandoff` revalidates against current owner profile/posting/record/evidence, empty selections are blocked, single-job scope stays narrow, and `authorizesCompletion: false` / `authorizesSimulation: false` is enforced in both contract and SQLite `CHECK (authorizes_completion = 0)`.
- Mount the Openings web screens inside `AppShell` behind `RequireAuth` via `createOpeningsRoutes` from `apps/web/src/features/openings`, reusing the shared `openingsFilterSchema` URL contract, same-origin CSRF client with session-generation invalidation (`401`) and background CSRF refresh (`403` without auto-retrying mutations), and zero horizontal overflow down to `320px`.

### Slice 8: Saved Answers

- **Status:** merged in #9
- **Depends on:** Slice 1
- **Merge:** on green

Added conservative whole-question ordinary-answer classification, transactional SQLite storage (`005_saved_answers`) with `secure_delete`, live-file WAL hygiene, tombstone `expectedRevision` enforcement, atomic persistent review invalidation through `RecordsService` savepoints and isolated post-commit in-memory listeners, fail-closed `no-store` `/api/answers` endpoints with operation status readback, Decision 13-scoped MCP and Slice 9 consumer contracts, the single verified Dashboard Needs You adapter (`DashboardAnswerAdapter`), and authenticated Saved Answers web screens inside `AppShell` plus the `AnswerPromptCard` seam.

Rules:

- Only the `answers` module (`apps/api/src/answers`) writes `saved_answers` and `saved_answer_idempotency` (migration `005_saved_answers`); Slice 9 accesses saved answers through `ScopedAnswersConsumer` / `Slice9AnswersConsumerContract` (`answers:read` and `answers:write`) and `AnswerMcpHandlers` (which omits web-only edit/delete per Decision 13), pins `{ meaningKey, revision }` on `review_ready`, verifies via `verifyAnswerSnapshot`, and registers in-memory buffer cleanup via `ANSWER_REVIEW_INVALIDATOR` / `AnswersService.registerInvalidationListener`.
- Answer mutations and persistent invalidation of affected `ready_for_review` records commit atomically in one shared SQLite `BEGIN IMMEDIATE` + `SAVEPOINT` transaction via `RecordsService` (`review_invalidated` -> `needs_you`) without touching `simulated` records or leaking values into event metadata; post-commit in-memory listeners run isolated after commit.
- Keep unsaved (`save: false`) opt-out values (including non-sensitive unmatched/changed one-off answers returned with `meaningKey: null`) and deleted values out of SQLite tables, idempotency rows, record events, and logs; editing or deleting scrubs prior idempotency hashes, increments monotonic revision, requires explicit `expectedRevision` on any existing active row or tombstone, enables `PRAGMA secure_delete = ON`, and runs best-effort post-commit `wal_checkpoint(TRUNCATE)` for live SQLite/WAL hygiene (distinct from OS/backup guarantees).
- Classify ordinary questions with a conservative whole-question allowlist for the five trial meanings (`saturday_availability`, `start_date`, `reliable_transportation`, `referral_source`, `lifting_50_lbs`), require the actual `question` on submit (with `meaningKey` as cross-check only), ask directly on qualifiers/negations/changed conditions/ambiguity/missing context, and reject sensitive questions and embedded sensitive values across all paths.
- `/api/answers` sets `Cache-Control: no-store` via middleware and enforces Slice 3's `WebSessionGuard` (`@CurrentParticipant()`, `HttpOnly` session cookie, same-origin check, and `X-Tapjob-CSRF` on state-changing routes); `/answers` and `/answers/$meaningKey` are mounted inside `AppShell` behind `RequireAuth` with `/answers` preserved in `sanitizeReturnPath`, use session-generation guarding (`invalidateStaleSession`) and background CSRF refresh (`refreshSessionInBackground`) without auto-retrying mutations, and clear/re-key cached answers across sign-out or account changes.
- `DashboardAnswerAdapter` wires Needs You inline answers into `DashboardModule` via one shared SQLite transaction (`commitPersistentAnswerWithRecordTransition`) with `operationKey` replay and `{ meaningKey, answerRevision }` metadata; one-off answers (`saveAnswer: false`) are refused on Dashboard until Slice 9's live in-memory attempt consumer exists so one-off values are never stored or silently dropped; omit the illustrated “Ask each time” switch until explicitly chosen.

### Slice 9: Fill and explicitly simulate one form

- **Status:** merged in #13
- **Depends on:** Slice 2, Slice 5, Slice 6, Slice 7, Slice 8
- **Merge:** on green

Added the controlled form-attempt lifecycle (`apps/api/src/forms`, SQLite migration v8, `packages/shared/src/forms.ts`), owner-scoped profile/openings/answer/form MCP tools on Slice 6's authenticated endpoint, and the signed-in web review and explicit simulation workflow (`/applications/$recordId/review`). Verified locally with migration, API/MCP SDK, controlled synthetic receiver, and phone/desktop Playwright tests; no external employer, ChatGPT, or live submission behavior is established.

Rules:

- SQLite migration v8 (`008_form_attempts`) owns `form_attempts` (with one active attempt per record via `idx_form_attempts_one_active_per_record`, mapped to `409 ACTIVE_ATTEMPT_EXISTS`, plus persisted `completion_intent_*` fields) and structural-metadata-only `form_attempt_idempotency`; neither raw one-off opt-out answers nor value-derived hashes or raw PDF bytes enter SQLite, replay rows, events, MCP outputs, or logs, pause messages are server-controlled, answer deletion scrubs idempotency rows with WAL hygiene, and volatile buffers proactively expire on TTL without requiring a subsequent read (including pre-receiver pauses).
- Form handoffs talk only to the configured loopback-authenticated controlled synthetic receiver (`@tapjob/receiver`, `redirect: 'error'`), re-checking the owned reviewed snapshot, winning version, job membership, live posting revision/destination, hard rules, active account, current guidance, and fresh scoped grant after every `await` and inside every write transaction so stale or superseded attempts can never mutate a newer attempt's record; cancellation validates revision and commits in SQLite before any receiver cancellation, restart requires a new reviewed snapshot when a posting changes, `OpeningsService.dismissOpening` stays synchronized with `form_attempts` and temporary-copy cleanup, and Needs You distinguishes records without form history from records with expired or finished latest form attempts (blocking fallback moves to `filling` and surfacing supported restart/return actions).
- Restricted PDF handoff rechecks active account, live posting currency, hard rules, and pinned profile/resume/answer revisions after receiver awaits, serves only the owner's pinned original PDF for the current unexpired attempt with RFC 5987 Unicode-safe `Content-Disposition` without transforming bytes, enforces the receiver's 2 MiB limit, and directs the participant to attach the original fixture in chat (or pauses) when unavailable or unverified.
- Explicit simulation completion (`POST /api/forms/attempts/:attemptId/complete-simulation`) is strictly web-session-only (`authSource === 'web_session'`, CSRF + same-origin), requires available matching live exact review evidence and intact local field verification (failing closed after server restart), binds to an opaque random review token (`contentHash`) and `expectedRecordRevision`, persists completion intent before calling the receiver, tracks in-flight completions so overlapping Inspect calls return pending without touching the receiver or clearing intent, protects durable intent regardless of status across expiry, background sweep, late verification, answer edits/deletes, cancel, restart, and dismiss, compares exact intent identity inside every transaction that consumes or clears it, preserves uncertainty on lost/5xx/malformed transport responses, reconciles durable intent on Inspect before expiry/snapshot checks via atomic receiver cancellation settlement (finalizing once on `ATTEMPT_COMPLETED`, resolving cleanly to `cancelled`/`invalidated`/`expired` without permanent lock when receiver confirms non-completion and blocks delayed completions, and failing closed to `unresolved_unknown_outcome` on `ATTEMPT_NOT_FOUND`), distinguishes pre-approval `unknown_outcome` pauses (rejected before receiver attempt issue; for issued pre-approval attempts with no durable intent, inspects verified receiver state for safe handoff/receipt recovery or confirmed terminal restart, safely ends/invalidates the old pre-approval attempt on `ATTEMPT_NOT_FOUND` after a receiver restart without claiming what happened to the browser submission so a fresh reviewed attempt is possible, and fails closed as `unresolved_unknown_outcome` without fabricating consent only if the receiver unexpectedly reports `ATTEMPT_COMPLETED`), excludes internal `unresolved_unknown_outcome` from caller/MCP pause inputs, and permits direct resume only for genuinely recoverable pauses while preserving transient answers until expiry; no MCP tool can supply consent or complete simulation.
- Slice 9 registers its MCP tools additively alongside Slice 10's receipt tools, keeps `MCP_DEFAULT_SCOPES` read-only, preserves pre-lookup outage guidance across receipt tools, and appends `tapjob:forms:prepare` to manual-setup `recommendedScopes`.

### Slice 10: Track a synthetic receipt

- **Status:** merged in #12
- **Depends on:** Slice 6
- **Merge:** on green

Added the NestJS `tracking` module (`apps/api/src/tracking`), which registers `tapjob_get_receipts` and `tapjob_record_receipt` on Slice 6's authenticated MCP endpoint, shared receipt contracts (`packages/shared/src/receipts.ts`), outage and read-back instructions in the tool descriptions and copyable connect prompt, and `tapjob:records:write` in the recommended manual-setup scopes. Recorded receipts appear in the existing application timeline. Verified locally with SDK-client, SQLite and Playwright tests on synthetic fixtures; no external ChatGPT or Gmail behavior is established.

Rules:

- The application reference is the stable `RecordsService` record ID, shown in application detail and account-state reads; it grants no access, and every lookup is owner-scoped with the same `NOT_FOUND` for a foreign or unknown reference.
- `tapjob_record_receipt` accepts only `applicationReference`, `receiptKind` (`application_received`, `confirmation_email`, `interview_invitation`) and `eventTime` (ISO with a time zone), requires `tapjob:records:write` and a current guidance read, re-checks the grant and account before writing, and appends `receipt_recorded` only to a `simulated` record.
- Keep one receipt per owner, record and kind: a repeat returns `already_tracked` with the original event and writes nothing. Read back with `tapjob_get_receipts` before retrying an uncertain write.

### Slice 11: Rehearse the complete journey

- **Status:** merged in #14
- **Depends on:** Slice 4, Slice 9, Slice 10
- **Merge:** on green

Added a browser journey (`e2e/rehearsal.spec.ts`) that runs the whole trial on one production build with simulated external clients, at 320px and 1280px, through restart, expiry, downtime and a second identity. A disposable loopback stack (`e2e/rehearsal/stack.ts`, `pnpm rehearsal up|status|stop-api|restart|down`) keeps Tapjob and the isolated receiver running between steps, and a test-only preload records authenticated MCP and web reads inside the server without changing the application. [Local rehearsal](https://github.com/octadecimal/tapjob/blob/snapshot/web-app-2026-12-23/docs/trial/rehearsal.md) lists the endpoints, test-only configuration, substitutions, expected evidence and limits. This shows harness behavior only; no ChatGPT, Gmail, Google sign-in or phone behavior is established.

Rules:

- The rehearsal stack uses the fake sign-in provider and binds loopback only; never expose it over a tailnet or the internet. The connected trial needs its own separately approved configuration with real sign-in and HTTPS.

## Connected acceptance check

After Slice 11 and separate approval for an isolated synthetic trial, record
which parts of Decision 26 worked externally and which remain unproved.
This check runs outside CI. A green rehearsal alone cannot satisfy the goal.

The trial operator uses Slice 11's local stack and rehearsed revision.
Obtain separate approval for temporary HTTPS access to the required sign-in,
web, MCP and mock form routes. Keep control routes private. Use isolated
test identities, temporary credentials kept outside Git and existing access
without additional charges. Remove temporary access, revoke test grants and
clear disposable data after the run, even on failure.

On the phone, the participant redeems the invitation, completes setup and
connects Tapjob and a synthetic-only Gmail account to ChatGPT. Find the
controlled opening, reuse an ordinary answer, check the receiving form
and explicitly simulate. The participant copies the displayed fictional
application reference into one recipient-free synthetic Gmail draft.
Have ChatGPT find that receipt and record it through authenticated MCP.
Keep grants and form references out of the draft.

**Verify** Check the independent receipt for exact fields and bytes before
simulated completion clears the review. Compare
record ID, revision, status and both events in a fresh chat and refreshed
dashboard. Correlate a new authenticated tool read after the fresh chat
request with a separate dashboard read in the server trace. Require both
to return the same owner, record and revision. A remembered answer alone
fails. Record device, tier, code revision, observed results, permission
prompts, manual attachment, laptop help, retries and any failed steps. Report
unassisted, assisted and harness evidence separately. A blocked step stays
unproved. A draft proves neither incoming delivery nor notification reliability.

## Considered and set aside

- Defer live and scheduled searches, real submission modes, richer email help and push
  delivery. One controlled journey tests continuity without employer contact.
- Reserve iteration 2 items A–J respectively for pause, employment and
  resumption (A), outside jobs (B), phone or text updates (C), employer
  accounts (D), résumé versioning (E), cover letters and tailoring (F),
  interview management (G), connection health and recovery UI (H), automated
  reconciliation of uncertain submissions (I), and export, deletion and
  retention policy (J).

## Risks and open choices

- Slice 6 must test expiry locally and allow explicit reconnection. The
  connected trial checks whether the private client can actually renew.
  Slice 9 must verify restricted file access and independent receipt checks
  locally before enabling transfer. These checks belong within the slices.
- Omit “Ask each time” unless chosen before Slice 8 ships. Decide sensitive
  answer handling and submission defaults before a later plan expands
  beyond this trial.
- Before the connected trial, confirm isolated endpoints, consent, safe test
  accounts, existing tier and phone capabilities. If any are unavailable,
  report that limit. Test alert visibility during a controlled outage before
  claiming the fallback works. Choose a production host only in later planning.
