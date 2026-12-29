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
looked. A finding on either is taken only when `reconciled` printed both as they
are now, so anything new, also in the same call, is shown first. When both did go out, their `sentTwice` finding adds `acceptedTwice` to
each attempt and ends only that flag: no state changes, nothing may be retried
and the employer stays reserved until both have ended. Another attempt or new
`contrary` evidence on either flags the job again. Blockers are `question`,
`signIn`, `registration`, `captcha`, `terms`, `history`, `consent`,
`siteBlock`, `mailLimit` and `capability`; release a job only when all clear.
Scripts add two more. `historyRule` is a stop by our own rule on history and other
roles, and `historyCoverage` one for history nobody confirmed. `next` and `history`
lift them once neither holds. `history` says that the employer's site or the
person said they applied. Rows from before this split have only that one. The
person lifts it by saying of that very job that they did not apply.

## Retries

Only a resolved negative attempt (`aborted`, `rejected`, `failed`) may be
followed. Recheck history, permissions and capacity, then add a new row with
`retryOf`. Keep the old rows and markers. Contrary evidence turns the old
attempt back to `uncertain`, and it counts again. So does proof on this machine,
open or closed, that says something else than the row. The person is shown it
first, and nothing is applied until they settle it. A mail system's delivery
notice is not an employer's answer unless it is later than the bounce. A dispatched email counts
against that day even if it failed. Never retry on a timer.

An attempt is repeated only on the computer that made it (`madeAt`): its row and
its own readable claim must both name this one. Otherwise `retry` is refused,
with `otherComputer: true` when either names another computer, whatever files are
here, and a retry already added is parked. Copying proof changes nothing. The
person can apply by hand on the employer's site and say so once it shows there:
`tapjob-track` records it on the attempt that was made as `inPortal`, which needs
no local proof.

## History

Never apply twice to one posting (`priorAttempt`). By default one role per
employer is reserved while an application is selected, waiting, open or sent,
until a recorded rejection, withdrawal or closure (`employerReservation`).
`standing` gives both, and what to ask first; finding, approving and reporting use
it. An ended history entry releases only entries dated no later than it; an ambiguous
or unreadable one keeps the employer reserved. Removal, a posting that closed or a
cancelled batch releases only what is known not to have been sent. A posting that
closed is recorded on its job alone (`verification`), and its application stays as it
was, so a posting found open again goes on from there. For undated history or
open entries over 90 days old, check the evidence first. Ask about a specific
job the person chose if it is still uncertain. Age never clears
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
- `about` says whom the field was read as about: `applicant`, `other` or
  `unclear`. A later reading that says something else is refused.
- Left out: file uploads, which are in `attachments`, and passwords and other
  controls marked `secret`, which only the person fills.
- An email has exactly `Recipient`, `Subject` and `Body`.

`attachments` holds the résumé under the full path in the binding, and a
letter only as `proof/<applicationId>/letter.pdf`. The résumé is always listed.

`resumeUpload` is `false` only when preparing read the whole web form, no
reading of it ever showed a control that takes, or may take, the résumé
(`mayTakeResume`), and neither the page nor the posting mentioned one. With
`true`, or without the field, the form must show the résumé as uploaded. An
email always attaches it.

Submitting does not take `false` on trust. It refuses when its own reading shows
such a control or mentions a résumé; when `resume-upload.json` of this
application or one it follows holds one that no later reading settled, cannot be
read or belongs to another application; and when the manifest of an earlier
attempt does not also say `false`. It takes only the manifest that is in
`proof/<applicationId>/` now: a new preparation that is not refused removes the last one first.
