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
attempts for one job are flagged, and nothing is applied until checked. Blockers are `question`,
`signIn`, `registration`, `captcha`, `terms`, `history`, `consent`,
`siteBlock`, `mailLimit` and `capability`; release a job only when all clear.

## Retries

Only a resolved negative attempt (`aborted`, `rejected`, `failed`) may be
followed. Recheck history, permissions and capacity, then add a new row with
`retryOf`. Keep the old rows and markers. Contrary evidence turns the old
attempt back to `uncertain`, and it counts again. A dispatched email counts
against that day even if it failed. Never retry on a timer.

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

A field's digest is the SHA-256 of its text exactly as the form shows it.
Submitting reads the form back and compares every field by name and text. For
email, the exact subject and the exact body are each a field.
