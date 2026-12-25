# Attempts

A restart never repeats an attempt silently.

## Acting once

1. Before anything that could be final, including a final upload, Enter or
   handing over a challenge that submits on completion, check the approved
   batch, the live row, site or recipient, account, résumé, answers, caps,
   prior attempts, the Sheet lock and local markers. Stop on doubt. Work one
   application tab at a time.
2. Create `proof/<applicationId>/claim/` exclusively. Check again for another
   attempt on the posting or employer. Write `pending-attempt.json` atomically
   with attempt ID, destination, channel and time. Save `submitting` with the
   same identity in Applications, reserving `mailDay` for email. Verify both.
   Any failed write or check forbids acting.
3. Check eligibility and ownership once more, then dispatch once. Only the
   worker presses Submit or Send, with automatic retries off. A handoff that
   may submit is the dispatch. A transport without a single-action path is a
   blocker. Save minimal proof and reconcile the Sheet before closing the
   claim. Never clear a pending attempt just to continue.
4. A crash, missing result, conflicting marker or unverified final write leaves
   the attempt uncertain. A claim abandoned before the pending records needs
   reconciliation too. A missing receipt, redirect, closed posting or
   navigating away never permits a repeat.

## States and evidence

`checkTransition` enforces this table. Every new evidence entry has a `kind`, a
time `at` and a `detail`. `queued` and `prepared` need every blocker cleared.
Only the run that claimed an attempt can abort it, so pass its `runId`.

| State | Shown as | Evidence needed |
| --- | --- | --- |
| `queued` | ○ Queued | Selected eligible job, no attempt underway |
| `prepared` | ◇ Prepared | Form or email ready, nothing final done |
| `parked` | ! Needs you | A next action or blockers |
| `skipped` | – Skipped | `skipReason` |
| `submitting` | ? Uncertain | The claim identity, saved before acting |
| `uncertain` | ? Uncertain | Interrupted or ambiguous outcome. `contrary` when a settled state is reopened |
| `emailed` | ✉ Emailed | `sentMessage`: a verified sent message |
| `delivered` | → Delivered | `delivery`: explicit delivery, not an application receipt |
| `submitted` | ✓ Submitted | `nativeSuccess`: the site acknowledges this submission |
| `confirmed` | ✓✓ Confirmed | `receipt` or `portalRecord` matching this application |
| `aborted` | Needs you, or Skipped if removed | `preDispatchAbort`: this run saw a check fail before dispatch or handoff |
| `rejected` | Needs you | `validationRejection`: tied to this attempt, ruling out acceptance. Not a generic error or an employer's no |
| `failed` | Needs you | `personNotSubmitted`: the person checked and says it did not go through |

A job counts once, under its latest valid attempt. Two sent or unresolved
attempts for one job are flagged, and nothing is applied until the person has
looked. When both did go out, their `sentTwice` finding adds `acceptedTwice` to
each attempt and ends only that flag: no state changes, nothing may be retried
and the employer stays reserved until both have ended. Another attempt or new
`contrary` evidence on either flags the job again. Blockers are `question`,
`signIn`, `registration`, `captcha`, `terms`, `history`, `consent`,
`siteBlock`, `mailLimit` and `capability`; release a job only when all clear.

## Retries

Only a resolved negative attempt (`aborted`, `rejected`, `failed`) may be
followed. Recheck history, permissions and capacity, then add a new row with
`retryOf`. Keep the old rows and markers. Contrary evidence turns the old
attempt back to `uncertain`, and it counts again. So does proof on this machine,
open or closed, that says something else than the row. The person is shown it
first, and nothing is applied until they settle it. A mail system's delivery
notice is not an employer's answer unless it is later than the bounce. A dispatched email counts
against that day even if it failed. Never retry on a timer.

A retry also needs the proof of the attempt it follows, on this machine. After
the writer moves, an attempt made on the old computer is refused with
`otherComputer: true`, and one whose record was lost here is refused too. Proof
is not copied to get around that. The person can apply by hand on the employer's
site and say so once it shows there: `tapjob-track` records it as `inPortal`,
which needs no local proof.

## History

Never apply twice to one posting (`priorAttempt`). By default one role per
employer is reserved while an application is selected, waiting, open or sent,
until a recorded rejection, withdrawal or closure (`employerReservation`). An
ended history entry releases only entries dated no later than it; an ambiguous
or unreadable one keeps the employer reserved. Removal or a cancelled batch
releases only what was never dispatched. Ask
once about undated history or open entries over 90 days old. Age never clears
uncertainty. An employer exception or `onePerEmployer: false` never overrides
the same posting or an unresolved attempt. A closed posting does not close an
application.

## Preparation manifest

Preparing hands submitting a `prepared` row and a manifest of IDs, account,
destination, channel, field and attachment digests, answers and permission
versions. See `fixtures/manifest.valid.json`. A permission `version` is what
`checkPermission` returns. `validateManifest` rejects missing fields, blockers,
uncovered history, an answer whose scope no longer applies, a title or URL that
differs from the approval, and other changed inputs; then prepare again. It does not check the writer or lock.

### Fields in the manifest

Each entry of `fields` has a `name` and the SHA-256 `digest` of its exact text.
Preparing writes them and submitting reads the form back and accepts exactly
these.

- The name is the control's label on one line, up to 300 characters, or its key
  when it has none. When a label repeats, the later ones get ` (2)`, ` (3)` and
  so on, in form order. A cover letter text box keeps its plain label.
- The text is the value shown. A choice gives its option label, a checkbox
  `true` or `false`, and an empty field the empty text. Every visible control is
  listed, also when empty.
- Left out: file uploads, which are in `attachments`, and passwords and other
  controls marked `secret`, which only the person fills.
- An email has exactly `Recipient`, `Subject` and `Body`.

`attachments` holds the résumé under the full path in the binding, and a
letter only as `proof/<applicationId>/letter.pdf`. The résumé is always listed.

`resumeUpload` is `false` only when preparing read the whole web form and found
no control that takes, or may take, the résumé (`mayTakeResume`). Submitting
then refuses if its own reading shows one. With `true`, or without the field,
the form must show the résumé as uploaded. An email always attaches it.
