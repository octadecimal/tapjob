# Iteration 1

**Status:** proposed

Proposed Dec 22, 2026 from the organizer's product decisions and synthetic
trials. This is planning only. No build, connected trial, merge or deployment
is authorized here.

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
13. Save ordinary answers for equivalent questions unless the person opts out. Let them review, edit and delete answers on the web. Exclude sensitive disclosures from the trial (Dec 22, 2026).
14. Use the ChatGPT browser, saved answers and the original PDF. Allow manual attachment and check the receiving form's fields and exact bytes independently (Dec 22, 2026).
15. The participant connects Gmail to ChatGPT alone. Track minimal structured updates via MCP and preserve the alert during a Tapjob outage (Dec 22, 2026).
16. Support on-demand and scheduled discovery in the wider product (Dec 22, 2026).
17. Future submission choices are manual submission, approval per form or explicit batch approval with exceptions. The default remains undecided (Dec 22, 2026).
18. Future employer email help levels are Track, Assist and Act (Dec 22, 2026).
19. Future ChatGPT and web push alerts are configurable and should avoid duplicates (Dec 22, 2026).
20. Reserve the ten follow-ups listed below for iteration 2 (Dec 22, 2026).
21. Use the approved [visual reference](../mockups/index.html) at `980a8abdba41041de3aa3f7e6259553a290f1a98` despite its draft labels. ChatGPT scenes and the setup code are illustrations (Dec 22, 2026).
22. Use pnpm, Vite, strict TypeScript, React, Tailwind, shadcn/ui, Radix and Hookstate (Dec 22, 2026).
23. Use NestJS on Node.js 24, SQLite via better-sqlite3, Google OAuth and remote MCP (Dec 22, 2026).
24. Use GitHub Actions. Eventual hosting runs natively on Linux with systemd and Caddy, without Docker. The host remains open (Dec 22, 2026).
25. Normal review starts with **all ready jobs** in a fixed snapshot. Exclude later finds and unresolved must-haves. “Not now” skips this batch. “Dismiss job” hides only that posting until restored. Both are reversible. A single-job request stays narrow (Dec 22, 2026).
26. Prove only the synthetic journey in the goal, with explicit simulated completion. Record interventions. No real application, employer contact, production use, live participant data, personal mailbox or new subscription (Dec 22, 2026).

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

Slice 1 owns the workspace, shared types, UI tokens and CI. After it lands,
Slices 2–5, 7 and 8 can start together with fictional records and a test
identity. Each feature owns its schema, services, UI and tests. Slice 6 binds
MCP grants to Slice 3's accounts. Slice 9 joins review, profile, answers and
form evidence. Slice 10 adds the receipt tool. Slice 11 checks the integrated
journey. Only a separately approved connected trial can establish the result.

For each change, start with a failing behavior check. Use unit tests for
rules, disposable SQLite for persistence and Playwright against the production
build at phone and desktop widths. Follow the [UI guide](../ui-style-guide.md).
Pair implementation and mockup screenshots at matching widths and states.
Explain differences, including simulation wording. Use only the identified
states in each offline copy. Omit unrelated features, promises and sample
results. Keep all connected services out of CI.

## Slices

### Slice 1: Runnable foundation

- **Status:** proposed

**Outcome** A clean checkout can run and test the client and API together
with a disposable database (Decisions 22–24).

Move the current npm 11 instructions, root scripts, lockfile policy and
Actions installation to pnpm together at scaffold time. Keep one full-SHA
Upshot pin in the root script and retain plan and PR checks. Start with
strict projects, shared identity and record types, style tokens, a migration
test and one same-origin health check. Add feature contracts with their first use.

**Verify** Commit the pnpm lockfile. Run a frozen install, type-aware lint,
type checks, unit tests, build, plan validation and a same-origin smoke test
locally and in Actions. Include the full browser suite in CI. Test fresh install,
upgrade and rollback of both schema and version on failure for every migration.

### Slice 2: Controlled posting and independent form

- **Status:** proposed
- **Depends on:** Slice 1

**Outcome** A test fixture can show what a browser actually delivered without
access to participant records (Decisions 12, 14, 26).

Use the typed test runner to serve a fictional posting and isolated mock form.
Provide open, closed and changed states. Accept only the trial's ordinary
fields and synthetic PDF. Bind a review receipt to a short-lived, single-use
attempt reference, received values and byte comparison against the original
fixture. Let Tapjob retrieve evidence directly from the designated receiver.
Separate review from simulated completion. Provide no outbound delivery path.

**Verify** A browser upload passes. Changed fields, missing files,
different bytes with the same filename, a closed opening and receipt reuse
on another attempt fail. Visiting review sends nothing.

### Slice 3: Invitation and returning sign-in

- **Status:** proposed
- **Depends on:** Slice 1

Mockup: [Invitation and sign-in](mockups/iteration-1/3.html#invite)

**Outcome** The identity module supplies a verified participant to the shared
service contract (Decisions 2–5).

Provide operator-only account and invitation controls. Bind redemption to
successful identity-only Google sign-in and consume it atomically. Identify
returning users by stable Google identity. Protect the session and callback
against cross-site requests and invalidate the session on sign-out.

**Verify** Use a fake provider to test cancellation, forged callbacks, racing
redemptions, reuse, uninvited access and return without an invite. A second
identity and an operator cannot read another participant's search data.

### Slice 4: Home, Needs You and application history

- **Status:** proposed
- **Depends on:** Slice 1

Mockup: [Dashboard, Needs You and Your Applications](mockups/iteration-1/4.html#home)

**Outcome** The web shell opens on Home and reads participant-scoped progress,
recent activity and outstanding actions (Decisions 1, 5, 6).

Own navigation, dashboard reads, the Needs You list, Your Applications and
its detail timeline. Start from the shared identity and synthetic activity
fixtures. Show an actionable empty state, last check and where to continue
a paused step. Keep simulation visible.

**Verify** Check empty and populated states, stale data, load failure and
retry. Verify focus, touch targets, contrast, both themes and 320px fit.
Resolving an action clears it without erasing history. Application details
and dashboard counts agree, including after a receipt arrives.

### Slice 5: Editable profile and original PDF

- **Status:** proposed
- **Depends on:** Slice 1

Mockup: [Setup and Profile](mockups/iteration-1/5.html#start/name)

**Outcome** Participants can resume setup and edit each saved step from
Profile (Decisions 9, 10, 14).

Own the profile service, wizard and private PDF storage. Cover name, résumé
benefits, skipped upload, work history, optional roles, workplace choices,
relocation and must-haves in the participant's words. Preserve the exact PDF.
Expose only the owner's relevant context for matching and authorized form use.

**Verify** Complete both paths, refresh mid-setup, edit and reopen. Reject
invalid or oversized files and cross-user access. A failed save retains the
draft and permits explicit retry. Double taps cause one change.

### Slice 6: Private ChatGPT connection

- **Status:** proposed
- **Depends on:** Slice 3

Mockup: [Connect ChatGPT and setup summary](mockups/iteration-1/6.html#start/connect)

**Outcome** A private MCP client can authenticate and read current guidance
and account-scoped state (Decisions 7, 8).

Own the remote MCP endpoint, grant lifecycle, tool registration and connection
step. Issue grants only for existing signed-in accounts. Require consent,
validate client redirects, audience, expiry and scopes, and bind each grant
to its account. Offer manual instructions, a copyable prompt without secrets,
skip and laptop fallback. Show success only after authenticated readback.

**Verify** Exercise consent denial, code replay, wrong account, insufficient
scope, expiry and revocation. A fresh client sees a guidance change without
an installation. Missing guidance or skipped checks cannot bypass server rules.

### Slice 7: Save openings and review the ready set

- **Status:** proposed
- **Depends on:** Slice 1

Mockup: [Openings, details, dismissal and review](mockups/iteration-1/7.html#openings)

**Outcome** A participant can see why an opening was saved and exactly
which jobs a request covers (Decisions 10–12, 25).

Own the posting record, on-demand search tools, readiness, dismissal and
review. Use profile and source fixtures until integration. Read the latest
profile before each search. Ask ChatGPT to infer roles when preferences are
blank. Save suitable finds automatically, including reasons for the fit.
Keep source, check time and evidence for each hard rule.
Reject mismatches and flag unknowns as Check first. Show stale or unverified
information honestly. Keep dismissal across searches until restored.

Snapshot the ready set from committed records. Show an included count and
list exclusions. Bind the handoff to the reviewed selection and version.
Block empty selections. A selection never authorizes completion.

**Verify** With several fixtures, include every ready job by default. Check
duplicates, stale finds, later discoveries, changed preferences, undo, the next
batch and single-job scope. Dismissing one posting leaves another from the
same employer alone. Missing evidence and embedded instructions grant no access.

### Slice 8: Saved Answers

- **Status:** proposed
- **Depends on:** Slice 1

Mockup: [Saved Answers and editing](mockups/iteration-1/8.html#answers)

**Outcome** An ordinary answer given in chat can be reused and managed on
the web (Decision 13).

Own answer tools and web controls. Map the trial's equivalent questions to
one meaning. Ask on ambiguity or missing context. Explain automatic saving
and honor “Don't save” before persistence. Keep unsaved values out of durable
history. Confirm deletion and prevent stale reads from restoring old values.

**Verify** A paraphrase reuses the answer. A changed condition asks again.
Test opt-out, edit, deletion, failed saves, isolation and refusal of sensitive
fields. Leave the illustrated “Ask each time” switch as an optional proposal.

### Slice 9: Fill and explicitly simulate one form

- **Status:** proposed
- **Depends on:** Slice 2, Slice 5, Slice 7, Slice 8

Mockup: [Paused form and ChatGPT handoff](mockups/iteration-1/9.html#attention)

**Outcome** One reviewed opening can reach a verified simulated completion
using the participant's current information (Decisions 12–14, 25, 26).

**Changes for members** Review can continue in ChatGPT. A blocked step
shows what is missing. Completion is explicitly labeled as a simulation.

Own the form attempt and handoff. Require the saved review, profile, answers
and independent receiver. Recheck the controlled posting and hard rules before
releasing data. Limit the attempt to that fixture. Stop on an unexpected
destination, question, stale input or unavailable browser. Offer a copyable
prompt. If no PDF is saved or the browser cannot reuse it, ask the participant
to attach the original fixture directly in chat. Pause if it is unavailable.

Check the receiver's fields and byte result directly against expected inputs.
Show the exact review in the signed-in web session. Require a separate
“Complete simulation” action there bound to the attempt and content.
Invalidate approval on change. No MCP tool can supply consent.

**Verify** Exercise refusal, mismatch, changed posting, unavailable upload,
forged receipt, double action, stale review and lost response. An uncertain
outcome stays paused for inspection. No action contacts an employer.

### Slice 10: Track a synthetic receipt

- **Status:** proposed
- **Depends on:** Slice 6

**Outcome** One structured update through MCP appears once in the correct
application history (Decisions 5, 15, 26).

**Changes for members** A tracked receipt appears in the existing timeline.

Register the tracking tool on the authenticated endpoint against a synthetic
completed record. Accept only an application reference, receipt kind, event
time and deduplication reference. Require a unique owner-scoped match. Never
ingest message bodies, credentials or Gmail tokens. Include outage instructions
in the prompt before lookup so ChatGPT can still show the alert and flag it
as unsaved. Preserve the source for explicit retry after recovery.

**Verify** Test duplicates, delay, wrong owner, ambiguous match, out-of-order
events and instructions in email. A mail update cannot create a completion.
Simulate downtime and a lost acknowledgement. Read back before retrying.

### Slice 11: Rehearse the complete journey

- **Status:** proposed
- **Depends on:** Slice 4, Slice 9, Slice 10

**Outcome** A repeatable CI journey exercises every service and screen in
one production build with simulated external clients (Decision 26).

Join sign-in, Home, protected tool registration, form flow and tracking.
Use disposable state, a second isolated identity and a fresh tool session.
Run the browser against the controlled form. Record the expected evidence
for each step and identify every substitution.

**Verify** Restart the server. Compare record ID, revision, status and events
in the new session and Home. Check the saved posting, exact review, single
simulated completion and single receipt.
Check the second identity sees none of them. Repeat with expiry and downtime.
This establishes harness behavior only.

## Connected acceptance check

After Slice 11 and separate approval for an isolated synthetic trial, record
which parts of Decision 26 worked externally and which remain unproved.
This check runs outside CI. A green rehearsal alone cannot satisfy the goal.

Use the rehearsed revision, isolated test identity and existing access
without additional charges. The participant connects a synthetic-only
Gmail account to ChatGPT. Start on the phone,
redeem the invitation, set up, connect and find the controlled opening.
Reuse an ordinary answer, check the receiving form, explicitly simulate,
then use ChatGPT to find one recipient-free synthetic receipt draft bearing
the fictional application reference and record the update through authenticated
MCP. Never put an access grant or receipt retrieval secret in the draft.

**Verify** Check the independent receipt for exact fields and bytes. Compare
record ID, revision, status and both events in a fresh chat and refreshed
dashboard. Record device, tier, code revision, observed results, permission
prompts, manual attachment, laptop help, retries and any failed steps. Report
unassisted, assisted and harness evidence separately. A blocked step stays
unproved. A draft proves neither incoming delivery nor notification reliability.

## Considered and set aside

- Defer scheduled searches, real submission modes, richer email help and push
  delivery. One controlled journey tests continuity without employer contact.
- Reserve iteration 2 items A–J respectively for pause, employment and
  resumption (A), outside jobs (B), phone or text updates (C), employer
  accounts (D), résumé versioning (E), cover letters and tailoring (F),
  interview management (G), connection health and recovery UI (H), automated
  reconciliation of uncertain submissions (I), and export, deletion and
  retention policy (J).

## Risks and open choices

- Before Slice 6 selects an OAuth implementation, confirm the available
  private client setup and renewal behavior. Plan for explicit reconnection.
  Before Slice 8 ships, decide whether to include “Ask each time”. The
  proposal omits it. Decide sensitive-answer handling and submission defaults
  before any later plan expands beyond this trial.
- Before Slice 9 enables a file path, confirm how to restrict access to
  the selected original and verify the independent receipt. Prefer an
  authenticated transfer if supported. Keep manual attachment available.
- Before the connected trial, confirm isolated endpoints, consent, safe test
  accounts, existing tier and phone capabilities. If any are unavailable,
  report that limit. Test alert visibility during a controlled outage before
  claiming the fallback works. Choose a production host only in later planning.
