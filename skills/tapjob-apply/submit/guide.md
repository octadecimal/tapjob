# Submitting one prepared application

Use this for one application at a time, after it was prepared and its manifest
exists. It ends with one action on the employer's site or one email, or with
none. Never press Submit, press Enter in a form, make a final upload, hand over a
challenge that may submit, or press Send outside these steps.

## The rule

`dispatch` grants one action, once. After it answers `ok: true`, act once and
never again for this application, whatever the page does. A blank page, an error,
a redirect, a spinner, a closed posting or a lost connection is not a reason to
press again. It is an uncertain result.

If any step is refused or stops, do not act.

## Before the first application of a run

Start the run and settle earlier attempts with
[tapjob-track](../../tapjob-track/SKILL.md). Run it again at the end. While any
attempt is unfinished, `begin` refuses every application.

## Steps

Each step is one run of `scripts/submit.mjs`, with the same input, fresh reads
and saving rules as [tapjob-track](../../tapjob-track/SKILL.md#running-a-step).
Every step up to `dispatch` also takes:

- `manifest`, unchanged from preparation.
- `transport`: `{ "name", "singleAction": true, "automaticRetries": false }` for
  the tool that will act. State `singleAction` only when it can press exactly
  once and does not repeat on its own.
- For email, `posting`: `{ "url", "asksForEmail": true, "recipient" }`, read
  from the live posting now.

| Step | Add | Then |
| --- | --- | --- |
| `begin` | | Save. If refused with `parked`, save its `updates` and go to the next job |
| `record` | | Save |
| `dispatch` | `action`, and `page` or `message` | Act once, immediately |
| `finish` | `applicationId`, `outcome` | Save |
| `close` | `applicationId` | Go to the next job |

After a lost save, do not repeat `begin` or `record`. Read the Sheet again and
take the next step: it refuses when the save is missing.

If `record` or `dispatch` is refused, run `abort` with `applicationId` and the
`reason`, save, then `close`. When `abort` is refused, or `reconcile` is true,
settle the attempt with tapjob-track before any other job.

`action` is `submit`, `enter`, `upload` or `handoff` on a site and `send` for
email. Use `handoff` when finishing a CAPTCHA or another challenge may submit the
form: giving it to the person is the action. Then only watch. A challenge that
appears after Submit belongs to the same attempt: help the person finish it, and
do not press Submit again.

`page` is the form read back just before acting: `url`, `fields` as
`{ "name", "value" }` with the text shown, and `notShown`, the names of prepared
fields on earlier pages of the form.

`message` is the draft read back: `from`, `to`, `cc`, `bcc`, `subject`, `body`
and `attachments`, the prepared paths.

Refresh the lock with tapjob-track's `heartbeat` step at least every ten
minutes of waiting.

## What was observed

Give `finish` one `outcome`. When in doubt use `unknown`.

| `kind` | Only when | Also give |
| --- | --- | --- |
| `nativeSuccess` | The site says this application was received | `acknowledgement`, its words |
| `validationRejection` | The form stayed open and named fields to correct | `message`, `fields` |
| `sentMessage` | The message was found in Sent and read back | `messageId`, `from`, `to`, `cc`, `bcc`, `sentAt` |
| `unknown` | Anything else, including a redirect, a cleared form or a general error | `detail` |

Leave codes, links and personal details out of `detail`.

## Email

Application email is off until the separately approved mail check has passed for
this account, machine and mail tool. It is recorded in
`.tapjob/mail-check.json`. Never create or edit that file. Until then those jobs
are parked.

At most 25 application emails count per day in the person's time zone. The rest
are parked with the day they can go out. Prepare them again then.

## Trying again

`retry` with `applicationId` adds a linked row when the last attempt is known not
to have gone through: `aborted`, `rejected`, or `failed` after the person's own
finding. Append and save its answer. The new row then needs preparing and every
step above. Never use it because time passed or a receipt is missing.
