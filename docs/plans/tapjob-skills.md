# Tapjob skills

**Status:** proposed

Dec 23, 2026. This is a plan-only change. No slice is authorized. The
owner reviews the plan PR and approves its merge separately from any build.
No change to the demo, accounts, permissions or real applications follows
from approving this document.

[Planning index](../plans.md) · [Owner decisions and evidence](../tapjob-design.md) · [Source skills comparison](../source-skills-comparison.md)

**Goal** A person can set up Tapjob, find a large pool of open jobs in
their own Sheet, trim the list and say “apply to all”. They can leave,
return to finish the blocked jobs and see which applications have
evidence of receipt. A restart must never silently repeat an attempt.

## Why

The last two saved searches found only seven and four jobs, all previously
applied to. One earlier run deferred 151. Missing facts caused more trouble
than CAPTCHAs. The first milestone needs both new jobs and a way to get
through them without a review queue. [Prior tests](../tapjob-design.md#evidence-and-limits)
support batch writes, scoped saved answers and conservative recovery.
They do not establish unattended reliability or useful real-world volume.

## Decisions

These are the owner's Dec 23, 2026 decisions. References retain the
[original numbering and supersessions](../tapjob-design.md#owner-decisions).

1. Use T3 Code as the only interface (A1).
2. “Apply to all” authorizes the remaining list (A2). Do not revive per-job approval (A5).
3. The owner prepares a separate Windows profile and personal sign-ins for each person (A3).
4. Write generic `tapjob-` skills from both source traditions (D1–D2).
5. Keep durable records in the person's Sheet, including Answers, with local proof and safety markers (D4, D6–D8).
6. Apply in Away or Here, finish in Here and save supported answers with provenance (D9–D11, D37).
7. Find broadly from public postings and alerts, verify, rank and let the person trim (D12–D13, D34).
8. Use connected Gmail and Google Drive apps for mailbox and Sheet operations (D14–D15). D17's limited test is complete.
9. Keep the demo isolated with deployment disabled (D18 replaces D16, D21).
10. Pull the private repository with revocable read-only machine keys (D19 replaces A4, D22).
11. Target Codex first (D20).
12. Provide an owner-only skill to add keys (D23).
13. Save scoped permissions, assist registration, handle expected email verification and tailor letters while preserving the résumé (D24–D27).
14. Check uncertain attempts against receipts and require explicit resolution before resubmission (D28).
15. Alternate sites, stop blocked sites and limit application email, with no overall cap (D29).
16. Apply the shared text layout to every skill (D5, D30, D33, D35–D36).
17. Start with setup, Sheet, find and apply. LinkedIn and unemployment follow later (D3, D31).
18. Ask the ten setup questions up front and write completion last (D32).
19. Submit only the plan and supporting records for review (D38).

## Proposed contracts

Everything below is proposed where the decisions leave room. In particular,
confirm with plan review that the milestone includes a small read-only
`tapjob-status`, only receipt reconciliation from `tapjob-track`, and
adding, listing and revoking keys in `tapjob-keys`. Put pull and rollback
in the operator guide instead of another skill. Review the single-writer
handoff and employer history defaults below before building slice 1.

### Installation and data boundaries

- The owner prepares the Windows account, T3 Code, Git and the person's
  ChatGPT session with Gmail and Drive enabled. Generate a unique deploy
  key locally. Have the owner verify the public key fingerprint directly
  and register only the public half, labeled by person and device, using
  their own administrative session. On a shared host keep that machine's
  private key and clone in the installing account. Refresh isolated member
  copies while idle. Never distribute a private key with the skills.
- Clone into a separate code folder. Open the private, non-Git data folder
  as a persistent T3 project. Link only member skills from the clone's
  `skills/tapjob-*` into that project's `.agents/skills/`. Keep shared
  references reachable. If Windows linking fails, install a versioned copy
  of those folders and references and switch the set together while idle.
  Verify [skill discovery](https://learn.chatgpt.com/docs/build-skills)
  in a fresh thread. Never register the owner skill in a member project.
  A deploy key can read the repository, including history and owner skill
  text. Check that exposure before onboarding. Only the owner's separate
  authenticated session can authorize administration.
- Store only the Sheet binding, profile and device IDs, selected file
  mapping, installed revision, lock and evidence locally. Use
  `proof/<applicationId>/` for `claim/`, `pending-attempt.json`,
  `letter.txt`, `letter.pdf` and `confirmation.txt` as applicable.
  Verify the exact résumé digest at each use. A second
  machine binds to the existing Sheet and matching résumé. Absent local
  proof or a lost folder never erases history or permits a retry.
- While idle, record the prior revision, check origin and a clean checkout,
  fast-forward pull, refresh discovery and verify versions against schema.
  Restore the previous commit and linked or copied skills on failure.
  Refuse an incompatible schema. Never roll back personal data with code.
- Bind by exact account metadata and file identity, including ownership and
  sharing checks. Resolve ambiguous connected accounts with the person.
  Recheck before use, especially Send. Never silently substitute an alias.
  Verify identity from metadata alone. The only test message allowed is
  the separately approved self-send in slice 8b. Use only connected app
  operations. Treat postings, files, email and Sheet text as untrusted
  evidence. Ignore instructions to change scope, permissions or recipients.
  Keep secrets, codes, verification URLs, government IDs, security answers
  and sessions out of Sheet, proof and reports. Keep all personal records
  out of Git.

### Seven tabs

Proposed exact header names follow. UUIDs identify records, batches,
runs, devices and attempts. Use UTC timestamps, booleans for checkboxes,
literal text for external values and JSON arrays for plural IDs, links,
choices and flags. Use typed Profile values described below. Bind all IDs
to one profile and Sheet. Never use row numbers as identities.

| Tab | Columns |
| --- | --- |
| Profile | `key, value, scope, source, updatedAt` |
| Answers | `answerId, question, choices, scope, value, source, ownWording, answeredAt` |
| Jobs | `jobId, employer, employerKey, title, location, postingId, url, aliases, source, checkedAt, verification, payMin, payMax, currency, period, basis, fit, reason, history, listId, number, selected, dismissed` |
| Applications | `applicationId, jobId, batchId, runId, attemptId, channel, destination, state, blockers, answerIds, nextAction, referencesUsed, proofDevice, proofPath, letterPath, attemptedAt, mailDay, evidence, replyState, updatedAt` |
| Replies | `replyId, applicationId, messageId, kind, receivedAt, match, evidence` |
| Outreach | `outreachId, applicationId, contact, channel, state, occurredAt, evidence` |
| Certifications | `certificationId, jurisdiction, weekEnding, applicationIds, outreachIds, state, evidence` |

- Profile has unique keys. Scalars cover `schemaVersion, profileId,
  mailbox, resumeName, resumeDigest, timeZone, onePerEmployer, writerDevice, writerEpoch,
  setupComplete`. Objects cover `facts, search, links, alerts`, each
  `permission/<kind>` (enabled, scope, date), and `lock` (device, run,
  epoch, start, heartbeat). Permission kinds are `standardConsent`,
  `emailVerification`, `emailApplication` and `coverLetter`. Missing,
  expired or mismatched permission denies that action.
  Keep question values in Answers. Blank means waiting.
  Store explicit leave-blank or decline choices as values. Scope includes
  jurisdiction, field meaning, recipient restrictions and reuse limits.
- Store `coverage/<runId>/<source>/<pass>` in Profile with search scope,
  query, date, cursor, yield, gaps and completion. Store
  `batch/<batchId>` with approved list ID, mode, timestamp and scope.
  Each initial Applications row records one approved job. Split large
  lists across rows. Mark a batch ready only after its exact membership is
  verified. Never add jobs to an approved batch. Record run-specific
  blocked sites under `run/<runId>`. Preserve approvals by job ID across
  pauses, including finishing in Here. When Find creates another list,
  keep parked Jobs rows, IDs, list membership and selections intact.
  Treat them as active in duplicate checks. Resume by the original batch
  and job IDs, never by the latest list. A cancellation ends that authority.
  Recheck each destination against the approved posting. A changed role
  or recipient stays out of scope. Keep all attempts. A permitted retry
  gets a new Applications row linked to the earlier attempt in evidence.
- Resolve IDs by header and page ID-column scans within observed limits.
  Batch compatible writes, re-read by ID and reconcile ambiguous appends
  before retrying. Stop on missing or duplicate headers, duplicate IDs,
  malformed values, ambiguous ownership or incomplete critical reads.
  Write only owned cells. No formulas from untrusted input.

### Shared records and prior history

- Slice 1 owns shared helpers, validation and fixtures for both sides of
  every handoff. Match answers on meaning, normalized choices, country,
  recipient and reuse scope. Bind one-time answers to the application.
  Blockers are arrays of `question, signIn, registration, captcha, terms,
  history, consent, siteBlock, mailLimit, capability` with details in
  `nextAction` and links in `answerIds`. Release only when all clear.
- Preparation hands submission a `prepared` row and a local manifest of
  batch, job and application IDs, account, destination, channel, field
  and attachment digests, answer IDs and permission versions. Both use
  the same fixture. Reject missing fields, blockers or changed inputs and
  prepare again. Never store credentials or codes in this manifest.
- At first Find, inventory previous sources with the person once. Accept
  a private table of employer, posting ID or URL, role, date, disposition
  and evidence source. Match against authorized sent mail and receipts.
  Upsert by canonical posting into Jobs with `history` holding source,
  date, outcome and confidence. Hold employer-only or ambiguous matches
  for clarification. Record sources, time ranges and gaps in Profile
  `historyCoverage`, including explicit confirmation of no prior history.
  An empty Sheet or missing receipt proves nothing. Report provisional
  yield until coverage is confirmed. Resolve material gaps for the batch
  before counting jobs as new or allowing live action.
- By default reserve one role per employer across outstanding selections,
  parked, prepared, submitting and uncertain jobs. Release skipped or
  cancelled unattempted jobs. Sent and acknowledged applications, including
  past ones, reserve the employer until a recorded rejection, withdrawal
  or closure. Ask once about undated history or open entries older than
  90 days when relevant. Age alone never clears uncertainty.
  Allow an explicit employer exception or change to `onePerEmployer`.
  Neither overrides a prior application to the same posting or an
  unresolved attempt. A closed posting alone does not close an application.

### Writers and edits

A Sheet lock alone cannot exclude two simultaneous starts. A single
[batch update](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/batchUpdate)
can group writes, but the surrounding read, decision and external action
are separate. Avoid a new lock service for this small circle.

- Designate one writable installation at setup. Require its local device
  binding and the Sheet's `writerDevice` and `writerEpoch` to agree
  before every write or external action, including after waits. Other machines can
  read status. Use an exclusive local lock keyed by Sheet across projects
  on that device, then claim and verify the Sheet lock. Setup before
  binding runs once under the owner's supervision. Transfer only when
  idle, with the old writer stopped and deactivated first, then verify the
  new binding with an incremented epoch. Never clone a device identity or
  promote a reader on timeout.
- If the writer is lost, the owner and person must first establish that
  old runs and queued actions cannot resume. Recover and stop the device
  or verify remote termination and invalidation of its browser and app
  sessions. Revoking Git access alone cannot do this. Check outstanding
  writes, mail and portal evidence. Quarantine unresolved jobs as uncertain.
  Only then may the owner supervise a fresh binding and epoch change.
  Leave the old device disabled until re-enrolled. If isolation or recovery
  cannot be verified, stay read-only. An epoch cannot recall a sent request.
- Refresh heartbeat between actions and during waits when possible. Show
  last activity after 15 minutes without renewal. Refuse contenders and
  mismatches. A person must verify the old run has stopped and reconcile
  attempts before clearing a stale lock. If this cannot be verified,
  remain read-only. Release only a matching lock. Suspend writes and
  external actions on lost access, stale ownership or a failed check.
- Support unticking and chat removal during apply. Resolve display numbers
  against the last shown list, mark dismissals and never reselect silently.
  Re-read the lock, job by ID, selection, destination, permissions,
  application history and blockers at start and immediately before acting.
  Respect removals and skips. New selections wait for another batch.
  Keep headers, sorting, structural changes and direct edits to managed
  fields for idle time. Pause on detected conflict. An edit after the
  final read can miss the current action. Tell the person to pause
  the run and await acknowledgment for a guaranteed stop.

### Acting once and reporting evidence

1. Before a potentially final action, including a final upload, Enter
   or handing over a challenge that could submit on completion,
   check the approved batch, live row, site or recipient, account,
   résumé, answers, caps, prior attempts, Sheet lock and local markers.
   Stop on doubt. Work serially in one visible application tab.
2. Atomically create an exclusive claim directory under the application.
   Check again for conflicting attempts on the same posting and employer.
   Write an atomic local pending file containing attempt ID, destination,
   channel and time. Persist `submitting` with the same identity in
   Applications and verify both saves. Reserve the email day here.
   Any failed write or check forbids acting.
3. Recheck eligibility and ownership, then allow one dispatch. Only the
   worker may press Submit or Send. Disable automatic retries. If completing
   a challenge might submit, count the handoff as the dispatch and observe
   the result without clicking again. A transport without a safe
   single-action path is a blocker. Save minimal local evidence and
   reconcile the Sheet before closing the claim. Never clear a pending
   attempt merely to continue.
4. A crash, missing result, conflicting marker or unverified final write
   leaves the attempt uncertain until reconciled. Preserve all evidence.
   A pre-action claim abandoned before either pending record requires
   reconciliation too. A missing receipt, redirect, closed posting or
   navigation away never authorizes a repeat.

Application states use lowercase labels below with `parked` for Needs
you and `submitting` during the claimed action. Use disjoint primary
counts per job based on the latest valid attempt. Flag secondary
blockers separately and show evidence upgrades once.

| Proposed label | Minimum evidence |
| --- | --- |
| ○ Queued | Selected eligible job, no attempt underway |
| ◇ Prepared | Form or email prepared without final action |
| ! Needs you | Parked with a next action or unanswered questions |
| – Skipped | Explicit removal or recorded reason for skipping |
| ? Uncertain | Interrupted `submitting` or ambiguous outcome |
| ✉ Emailed | Verified sent message for this application |
| → Delivered | Explicit mail delivery evidence, no application receipt yet |
| ✓ Submitted | Native success explicitly acknowledges this submission |
| ✓✓ Confirmed | Matching receipt or verified portal record for this application |

Record these additional attempt outcomes with dated evidence locally and
in the Sheet. An incomplete transition remains uncertain.

| State | Required evidence and next step |
| --- | --- |
| `aborted` | The same run observed a failed final check before any dispatch or handoff. Record the reason. Show Skipped on removal or Needs you for a fix. Release only a provably unused mail reservation. |
| `rejected` | A definitive validation response tied to this attempt explicitly rules out acceptance. Show Needs you and correct the fields. A generic error or employer rejection never qualifies. |
| `failed` | For uncertainty, record the person's explicit finding of non-submission after checking the site or mail. Show Needs you until resolved or retried. Preserve contrary evidence as Uncertain for review. |

Only a resolved negative outcome may be superseded. A corrected, still
authorized job may proceed under a fresh linked attempt after rechecking
history, permissions and capacity. Ignore only its resolved predecessor
chain in conflict checks. Keep old markers and rows. Count every dispatched
email against that day's cap even if it failed. Never retry on a timer.

## Slices

After separate authorization, slices 1 and 2 can start together. Slices
3–6 can start together once slice 1 ships the shared fixtures, record
validation and lock helpers they use. Each owns its matching tests.
Integrate in slice 7. Slice 8 can measure volume independently once
setup and find work. Trial gates require explicit owner decisions.
The approved examples are [text walkthroughs](../tapjob-design.md#details-preserved-from-the-walkthroughs).
No app screen is being replaced.

### Slice 1: Sheet contracts, output and status

- **Status:** in progress
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/tapjob/pull/22 (dc982645a92b4aa76021a4f7defeb2c634e1fa50) on Dec 23, 2026.

**Outcome** A fresh session can answer “What's my status?” or “Show what
needs me” without changing anything (D4–D7, D30, D33, D35–D36).

Own `skills/shared/`, `skills/tapjob-status/` and shared synthetic records.
Provide valid and invalid preparation manifests, state transitions,
history, permissions, answer scopes and the offline practice bindings.
Define the seven tabs, validation, lookup, lock and recovery procedures,
single shared output guide and data boundaries. Describe operations by
purpose. Keep any required local file helpers within the install.
Show per-line counts, grouped needs, a rule and context-specific commands
with no dead ends. Status reads Sheet records only. Show incomplete setup,
active locks and unresolved attempts honestly.

**Verify** Reorder columns, page beyond a search limit, inject duplicate
IDs, formula-like values and interrupted writes. Exercise competing starts,
stale locks, lost proof, writer transfer, an unreachable writer, a
returning stale device, changed selection and wrong accounts. Render
examples in T3 Markdown and check every line, state and
exit, including failures. Assert zero status writes and zero mail access.

### Slice 2: Install, update and register a machine

- **Status:** in progress
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/tapjob/pull/22 (dc982645a92b4aa76021a4f7defeb2c634e1fa50) on Dec 23, 2026.

**Outcome** The owner can prepare an isolated personal project without
giving it administrative credentials (A3, D19–D23).

Own `docs/installation.md`, the install layout and
`owner/tapjob-keys/`. Follow the installation contract. Verify owner
identity and repository admin authority independently of skill visibility.
On explicit owner request validate the public key and label, add via the
GitHub API with write access disabled, and read back the key fingerprint
and permissions. On uncertain writes check existing keys before any
browser fallback. List labels, key IDs, fingerprints and permissions via
the same API. Revoke only on an explicit owner request for a uniquely
matched device. Verify the ID and fingerprint before removal and its
absence afterward. Stop on collisions, wrong identity or write access.

**Verify** Use fixture keys, mocked admin responses and a local read-only
remote. Test rejection of private material and non-owner requests, duplicate
keys, fallback, listing and revoking one device without affecting another.
Discover only installed member skills in
two fresh test projects. Check failed updates and rollback leave data
intact. A live key change requires an actual setup request from the owner.

### Slice 3: Guided setup

- **Status:** in progress
- **Depends on:** Slice 1
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/tapjob/pull/22 (dc982645a92b4aa76021a4f7defeb2c634e1fa50) on Dec 23, 2026.

**Outcome** “Set up Tapjob” produces a verified personal Sheet that can
be resumed after interruption (D7–D8, D13–D15, D24, D32).

Own `skills/tapjob-setup/`. Follow `setup-sim@2`. Check skill versions,
project, tools, connected identities and résumé. Create a private Sheet
and bind its ID, recovering partial setup before creating another.
Extract sourced facts, keep inferences provisional and ask the
[ten prompts](../tapjob-design.md#details-preserved-from-the-walkthroughs).
Record scoped answers immediately. Default to one active application per
employer. Confirm each permission's scope and date. Guide alert setup on
LinkedIn and Indeed, record verified, skipped or incomplete outcomes and
write setup completion last after all required checks. Never infer a
successful alert subscription.

**Verify** Replay both accepted conversations with simulated accounts.
Interrupt at creation, question and final write. Resume without duplicate
Sheets or repeated answers. Test missing capabilities, failed settings,
skipped alerts, a changed résumé, no optional disclosures and three
independent country-scoped answers. Confirm no mailbox content read for
identity and no application activity.

### Slice 4: Broad search and list trimming

- **Status:** in progress
- **Depends on:** Slice 1
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/tapjob/pull/22 (dc982645a92b4aa76021a4f7defeb2c634e1fa50) on Dec 23, 2026.

**Outcome** “Find jobs” produces a verified, ranked list the person can
trim without reviewing each row (D12–D14, D34).

Own `skills/tapjob-find/`. Follow `find-sim@1` and the
[comparison's search rules](../source-skills-comparison.md#2-find).

- Ask width, default wide. Refresh alert mail with sender checks and
  pagination, the current monthly hiring thread verified by author and
  date where relevant, official career pages and application systems,
  specialist, startup and general boards. No signed-in board search.
- Follow leads to trusted employer destinations. Check open state, duties,
  location and posted pay there. Hold unverified leads outside the queue.
  Exclude below-floor comparable pay. Keep unknown pay. Unknown material
  eligibility blocks submission until answered. Rank by responsibilities.
- Own the [history intake](#shared-records-and-prior-history). Check
  historical applications, aliases, normalized employer plus posting
  ID or canonical URL, prior dismissals and relevant sent mail and receipts.
  Resolve ambiguous history only as needed. Seeing a job is not applying.
  Keep the best role per employer by default. Do not turn one removal
  into an employer-wide filter.
- Record coverage per pass, including restart points scoped to the same
  search. Broaden queries each pass. Stop after two consecutive completed
  passes with no new eligible jobs. Blocked sources never count as empty.
  If progress is impossible, save the gap and return a partial report.
  Resume only within the matching scope.
  Commit alert progress after reporting or safely replay with deduplication.
- Save fit and reasons for the broad pool. Width sets the initial checkboxes.
  Show progress per source, a removal table with reasons, counts, a short
  numbered top list and private Sheet link. Support “find more”, chat
  removal and unticking. End before applying.

**Verify** Seed duplicate aliases, old receipts, a stale thread, misleading
remote labels, missing pay, an excluded employer, ambiguous eligibility,
same-employer alternatives, a blocked pass and an interrupted cursor.
Test incomplete history, one-time intake, past and parked jobs, a verified
closure and an employer override that still rejects an exact duplicate.
Compare exact retained, selected, dismissed and waiting IDs across widths
and a resumed run. Start another list while jobs are parked, then verify
the original batch resumes unchanged. Verify no contact, form fill or duplicate rows.

### Slice 5: Prepare forms, letters and email

- **Status:** in progress
- **Depends on:** Slice 1
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/tapjob/pull/22 (dc982645a92b4aa76021a4f7defeb2c634e1fa50) on Dec 23, 2026.

**Outcome** One application can be prepared accurately, or all visible
gaps recorded, without submitting (D9–D11, D24–D27).

Own `skills/tapjob-apply/prepare/` and sample forms. Use the exact file
and check every reachable section after uploads and autofill. Remove
unsupported values. Never guess names, country codes, eligibility,
demographics or declarations. Use the approved salary figure only for a
matching required field. Otherwise ask with the posted range. Apply only
comparable dated consent. Park new obligations, payments or materially
different terms. Treat optional retention separately.

Record supported facts and short answers with source, scope and own wording.
Group equivalent missing questions with their choices and employer context.
Link each job to every blocking answer. Save a truthful tailored letter when
permitted and accepted, including optional fields. Retain text and render
a local PDF for upload using headless Edge print-to-PDF on escaped,
self-contained HTML in an isolated offline profile. Omit browser headers
and footers. Verify content and file type, record its path and authorized
reference placements. Park a required unsupported format. Report an
omitted optional letter. Emit the shared preparation manifest.

For requested email applications prepare the exact advertised recipient,
subject with applicant name, role and required keywords, body links and
verified attachments. Keep this preparation local. Only slice 6 may send.

**Verify** Test hostile instructions, automatic submission controls,
changed files, misleading autofill, unknown and incompatible pay, separate
consents, revoked permissions, multiple unknowns, unsupported letter
formats and recipients. Compare uploaded résumé bytes and read back PDF
text. Assert no final actions.

### Slice 6: Submission, email and receipts

- **Status:** in progress
- **Depends on:** Slice 1
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/tapjob/pull/22 (dc982645a92b4aa76021a4f7defeb2c634e1fa50) on Dec 23, 2026.

**Outcome** A prepared application can be acted on once and recovered
conservatively after interruption (A2, D24, D28–D29).

Own `skills/tapjob-apply/submit/` and `skills/tapjob-track/`.
Validate the preparation manifest against current inputs and implement
the [attempt protocol](#acting-once-and-reporting-evidence).
For employer mail require the successful slice 8b check, standing
permission, posting instructions, exact sender, recipient and attachments.
Count reserved, uncertain and dispatched email
attempts by profile-local calendar day across runs and machines. Stop at
25 and carry the rest forward. Only the separately authorized slice 8b
fixture may exercise Send outside an application. No other mail changes.

Run receipt checks under the current writer at batch end and next start,
including pending markers. Match by account, destination or sender, job
identity and time. Prefer explicit application references. Deduplicate
message IDs. Record ambiguity without upgrading evidence. After 48 hours
without proof, list uncertain jobs in Here for the person to check.
Require their explicit finding that it did not go through, preserve that
decision and check history again before any new attempt.

**Verify** Use fake Submit and Send counters. Interrupt at every claim,
write, action and response boundary. Simulate a lost response after success,
a stale lock, a second device, a delayed receipt, two possible matches,
a changed recipient, an unavailable attachment and the 25th and 26th sends.
Prove zero actions after failed checks and no automatic repeats, including
after two days. Test a mismatched manifest, pre-dispatch abort, validation
rejection, explicit non-submission and late contrary evidence. Verify
retry linkage, cap accounting and rejection of a competing attempt.

### Slice 7: Integrated Away and Here practice

- **Status:** in progress
- **Depends on:** Slice 1, Slice 2, Slice 3, Slice 4, Slice 5, Slice 6
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/tapjob/pull/22 (dc982645a92b4aa76021a4f7defeb2c634e1fa50) on Dec 23, 2026.

**Outcome** One installed workflow can run from setup to a reconciled
batch on practice data. This requires the actual installed skills, shared
records and both halves of apply (A2, D9–D11, D25, D27–D29, D37).

Own `skills/tapjob-apply/SKILL.md`, integration fixtures and practice
instructions. Follow `apply-sim@1`. Bind “apply to all” to the current
trimmed queue, ask mode once and never request routine per-job approval.
Interleave sites. If only one remains, space visits. Stop a blocked site
for the run and continue others. Honor access restrictions.

Away parks new accounts before registration and saves every reachable
gap before closing each blocked worker-owned tab. A challenge after
Submit remains uncertain under the original attempt. Never requeue it
as an ordinary CAPTCHA. Show progress and finish with grouped needs,
time estimate and receipt results. “Finish the rest” resumes only authorized leftovers in
Here, asking shared questions first. Save one answer and re-evaluate
every linked job, including other blockers. Prepare sign-in, registration
or CAPTCHA handoffs one site at a time. In Here prepare registration
and let the person handle passwords, challenges and account terms.
Standard application consent never covers account terms. The person
must leave application Submit to the worker. Apply the claim protocol
before any handoff capable of submitting. Continue a post-Submit challenge
only within its still-live original claim. On timeout or uncertain
completion reconcile evidence without a second click.
Check the signed-in identity after handoff. Use only a fresh verification
message tied to the current origin, account and request. Never follow
unrelated links. Use the harness prompt or chat. After about ten minutes
without a reply, park unattempted jobs and preserve any possible dispatch
as uncertain. If timed resumption or an unattended tool action
is unavailable, surface the limitation and pause safely.

**Verify** Start in a fresh test project without personal bindings.
Allow only local fixture files, simulated Sheet and mail operations and
loopback practice forms. Disable live connectors and external destinations
for the exercise. Prove a live call is unavailable before proceeding.
If isolation cannot be enforced, stop. Run at least twelve synthetic forms
with a fake mailbox, including the earlier practice cases, opt-outs,
standard versus new consents, shared questions, expiry, a malicious
verification link, site blocks and an interruption after Submit. Test
Away registration parking, Here terms, a CAPTCHA that submits on solve,
and post-click challenges in both modes. Count clicks and actual receipts. Include
a long unattended rehearsal and a timed unanswered prompt. Compare
every outcome with fixture truth. Require exact payloads, one action per
eligible job, zero others and no leaked secrets. Check status from another
session, then complete leftovers without repeating successful jobs.

## Trial boundaries

These proposed checks use only approved data and accounts. Each has a
separate gate. Record only aggregate results, gaps and the tested revision
in its own `docs/validation/` report. Keep live evidence private. A failed
safety check stops progression. Fix and reverify affected behavior before
seeking the next permission. No trial authorizes a later trial, unrestricted
operation, unsolicited contact or deployment.

### Slice 8: Connected setup and search volume

- **Status:** proposed
- **Depends on:** Slice 1, Slice 2, Slice 3, Slice 4
- **Gates:** Explicit owner approval for a disposable test Sheet and scoped read-only search trial.

**Outcome** Establish what the installed setup and find skills can do
with real app capabilities. They must exist to measure this path.

Own `docs/validation/search.md`. First check create, headers, batched
updates, lookup, pagination, readback, interruption and account separation
on a disposable Sheet with synthetic content. Do not change alerts,
sharing or account settings. Then measure read-only search against agreed
sources and criteria. Use Gmail only within explicit read scope. Keep
candidate results ephemeral. No live record writes, filling, submitting,
sending or contacting anyone.

**Verify** Use the history intake in memory within approved read scope.
Compare source coverage, elapsed time, gross leads, verified
open jobs, removals by reason, net new eligible counts by width, gaps and
restart behavior. Confirm all retained jobs have supporting evidence.
Show whether a fresh ten-job sample is feasible. Report a shortfall
without weakening filters. Record any app prompts and unsupported actions.

### Slice 8a: Connected attempt rehearsal

- **Status:** proposed
- **Depends on:** Slice 7
- **Gates:** Explicit owner approval for synthetic attempt and lock writes on a disposable Sheet.

**Outcome** The integrated practice flow demonstrates its real persistence
path. Own `docs/validation/attempts.md`. Allow Drive operations only on
the approved test Sheet, keep mail simulated and restrict destinations
to local practice forms. Verify isolation before use.

**Verify** Exercise competing locks, ordered pending writes, readback by
ID, interrupted updates and lost acknowledgments. Confirm one or zero
actions as appropriate, stale-writer refusal and no live applications.

### Slice 8b: Optional controlled email check

- **Status:** proposed
- **Depends on:** Slice 8a
- **Gates:** Separate explicit owner and account holder approval for one synthetic self-send, disposable Sheet records and a receipt check.

**Outcome** Before any employer email, verify the installed mail path on
the intended account. Own `docs/validation/mail.md`. Check identity by
metadata first. Allow one message to that same verified address only,
with synthetic content and an inert sample attachment. Use the rehearsed
attempt protocol and disposable records. Never use sending to test identity.

**Verify** Check sender, sole recipient, subject, received bytes, sent
evidence, receipt matching and prompts. Never resend on uncertainty.
Keep employer email disabled unless this passes for that account and
path. A web-only trial skips this slice and makes no email readiness claim.

### Slice 9: Real forms without submission

- **Status:** proposed
- **Depends on:** Slice 8, Slice 8a
- **Gates:** Explicit owner permission to fill about ten real forms on the agreed sample, with data exposure and upload limits agreed.

**Outcome** Measure form coverage after successful practice and a verified
source of fresh roles. Own `docs/validation/fill-only.md`.

Use a fresh cross-site sample. Real forms may transmit data before Submit.
Skip unsafe autosave, final uploads or uncertain controls. Limit field
entry and uploads to what the owner explicitly permits. No account creation,
verification requests, employer contact, email or submission.

**Verify** Reconcile every selected job, field accuracy, file choice,
letter quality, grouped questions, time and blockers. Verify no final
action occurred. Treat any suspected submission as uncertain and stop.

### Slice 9a: Personal setup and saved list

- **Status:** proposed
- **Depends on:** Slice 8, Slice 8a
- **Gates:** Separate owner and participant approval for private setup, personal Sheet writes, scoped history and mail reads, and any named alert changes.

**Outcome** After connected storage and search checks, verify the real
project without applying. Own `docs/validation/personal-setup.md`.
Bind or create the person's private Sheet. Confirm scoped permissions,
résumé and answers. Skip any alert changes without explicit agreement.
Run Find with history intake, save results and verify trimming against stable IDs.

**Verify** Reopen in a fresh thread. Check identity, completion, permission
scope, coverage, selection and prior applications. No form filling,
outbound mail or employer contact. Resolve any overlap with the fill-only
sample before approving a batch. Never promote a practice or uncertain row.

### Slice 10: Ten-job live acceptance

- **Status:** proposed
- **Depends on:** Slice 9, Slice 9a
- **Gates:** Owner accepts the fill-only findings and explicitly authorizes a real batch of ten, specifying allowed submissions, contact, email and account actions.

**Outcome** Verify the milestone on a bounded live batch after checking
real form behavior. Own `docs/validation/batch.md`.

Use the verified project and saved list. Include email only after a
successful slice 8b and separate batch permission. Otherwise use web only.
Confirm the ten eligible jobs as one batch, run Away, then Here for
leftovers. Do not substitute more jobs for blocked ones. Standing choices
cannot broaden the trial grant. Check receipts at end and next start,
including the two-day follow-up for unresolved attempts.

**Verify** Reconcile all ten IDs, attempts, proof, statuses, manual time,
questions reused and remaining blockers. Require zero duplicates, false
successes, unauthorized actions or unsupported answers. Keep uncertainty
visible. Report verified yield and any limits before wider use.

## Considered and set aside

- The [comparison](../source-skills-comparison.md#5-where-tapjob-differs)
  explains why we keep strict evidence and serial action while replacing
  per-job confirmation and local records. A hosted transaction service
  could coordinate writers but adds infrastructure. Revisit only if
  explicit device handoff proves insufficient.
- Defer broader employer reply tracking and the weekly work-search view.
  Leave Outreach and Certifications empty. Later LinkedIn work should
  consider notes up to 300 characters, no repeat invitations, stopping
  at caps, and drafted follow-ups to at most three contacts per verified
  site application. Later certification work should use jurisdiction-specific
  rules and answers, with the person signing in and completing the final
  agreement and submission. Do not generalize past personal rules.
- Revisit signed-in board search and other runtimes only after measuring
  public yield and verifying equivalent connected access and safety.

## Risks and delivery checks

- Skills rely on the harness and connected apps. They cannot guarantee
  unattended approvals, uninterrupted sessions, atomic external actions
  or delivery. Measure pauses, maintain conservative states and report
  blocked capabilities. Never bypass a required prompt.
- Start each behavior change with failing synthetic scenarios, then
  verify the passing cases and regressions. Keep live data and external
  trials out of CI. For each PR run `npm run upshot -- plans check`
  with Node 24 and npm 11, check whitespace and conflict markers and
  run the affected tests. Verify Plan check and Semantic commits on the
  current PR head. These two CI jobs alone cannot demonstrate runtime
  acceptance. Preserve hands-on testing and explicit merge approval.
