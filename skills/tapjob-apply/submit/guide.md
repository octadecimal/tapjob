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

Start the run with `scripts/submit.mjs`
([starting and ending a run](../../shared/steps.md#starting-and-ending-a-run)),
then, if `start` lists attempts under `unfinished` or `mailFirst`, settle them with
the `tapjob-track` skill inside it. Receipts are looked for at the end. `begin` refuses every application while any attempt is unfinished,
or while one job has two attempts that may both have gone out and the person has
not accepted them.

## Steps

Each step is one run of `scripts/submit.mjs`, with the input, fresh reads and
saving rules in [running a step](../../shared/steps.md). Every step up to `dispatch` also takes:

- `applicationId`. The step reads the manifest that
  [preparation](../prepare/prepare.md) left in `proof/<applicationId>/` by itself.
- `transport`: `{ "name", "singleAction": true, "automaticRetries": false }` for
  the tool that will act. State `singleAction` only when it can press exactly
  once and does not repeat on its own.
- For email, `posting`: `{ "url", "asksForEmail": true, "recipient" }`, read
  from the live posting now.

| Step | Add | Then |
| --- | --- | --- |
| `begin` | `applicationId`, `transport`, `accounts` and `file` [in full](../../shared/steps.md#running-a-step); for email `posting` | Save. If refused with `parked`, save its answer and go to the next job |
| `record` | `applicationId`, `transport`; for email `posting` | Save |
| `dispatch` | `applicationId`, `transport`, `action`, and `page`; for email `posting` and `message` | Act once, immediately |
| `finish` | `applicationId`, `outcome` | Save. With `late: true`, `close`, then `stop` this run and start another |
| `close` | `applicationId` | Only after `abort`, `late: true` or before a stop. Otherwise [`next`](../SKILL.md#each-job) closes it |

A step that lacks an input names it in `missing` and saves nothing in the Sheet: add
it and run that step again, and do not tell
[the person](../../shared/steps.md#when-a-read-is-not-accepted). Nothing is aborted
for that. When only part of what Drive or the tabs say is missing, `finish` and
`abort` have already kept what was seen or decided on this machine. Repeat them with
the same `outcome` or `reason`: the first one stays.
A step that answers `again: true` is run
[once more](../../shared/steps.md#starting-and-ending-a-run) after its save. If
`finish` answers `lost: true`, nothing was saved: tell the person what you saw, so
that `tapjob-track` can settle it in the run that goes on.

After a lost save, do not repeat `begin` or `record`. Read the Sheet again and
take the next step: it refuses when the save is missing.

If `record` or `dispatch` is refused for anything else, run `abort` with `applicationId` and the
`reason`, save, then `close`. When `abort` is refused, or `reconcile` is true,
settle the attempt with `tapjob-track` before any other job.

`action` is `submit`, `enter`, `upload` or `handoff` on a site and `send` for
email. Use `handoff` when finishing a CAPTCHA or another challenge may submit the
form: giving it to the person is the action. Name the visible control, tab and
one remaining action before the handoff. Then only watch. While `page`
shows `captcha` (a visible or unrecognized challenge; an invisible or badge one
reads `false`), `handoff` is the only action granted: nobody solves it before
`dispatch`, and the person presses Submit once if solving did not send. A
challenge that
appears after Submit belongs to the same attempt: help the person finish it, and
do not press Submit again. The claim stays open until they reply or the page shows the
result ([waiting](../SKILL.md#waiting-for-the-person)).

`page` is a new reading of the form, made just before acting in
[the way preparation reads it](../prepare/prepare.md#read-the-form): `url` and
everything else from `inspect.js`, `captcha` included, joined over the sections, and
`allSectionsChecked: true` only when every section was read again. Anything in
`unreadable` refuses the form. Give each field the same `meaning` and `secret` marks as
before, and say `about`, `upload` for each file and `shown` for a list with `near`, from
what the page shows now. When `dispatch` names `page.fields` in `missing`, look at what its
reason asks, say it in a new reading and run `dispatch` again. A
field that is not about whom it was refuses the form: `abort`, then [try again](#trying-again) and prepare
the new row. Read every section, then return to the one with Submit. It must match
the manifest:

- The address has the approved scheme, site, path and query. Only `utm_` tags
  and a plain `#` anchor may differ.
- Every field has [the prepared name and text](../../shared/attempts.md#fields-in-the-manifest).
- The files on the form are exactly the prepared ones, by digest or, once the site took
  them, by `upload`. A form that does not show the résumé as uploaded is refused. The
  person can finish that one by hand. Look for the filename or a new upload
  acknowledgement beside the control or on the page. If the upload is still
  unverified, describe what the person should check or attach themselves. Use the
  manual workflow for that job. An unclaimed row stays parked with `capability`.
  When an action may already have been granted, record the result with `finish`
  and track that original attempt. A later receipt can confirm it in place.
- A form prepared without a résumé upload (`resumeUpload: false`) still has none,
  and no earlier reading of it, or of an earlier attempt's form, showed one. The
  reading shows the complete form and no mention of a résumé. If that changed,
  `abort`, then [try again](#trying-again) and prepare the new row.

`message` is the draft read back: `from`, `to`, `cc`, `bcc`, `subject`, `body`
and `attachments`, the paths in `proof/<applicationId>/email.json`.

Only the résumé file named in the binding and this application's own
`letter.pdf` can be attached.

## What was observed

Give `finish` one `outcome`, with all it needs. When in doubt use `unknown`. The
first one saved stays.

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
finding. It refuses when other evidence says the attempt may have gone through,
when a permission it used is off, or when no more email can go out that day.
Append and save its answer. The new row then needs preparing and every
step above. Never use it because time passed or a receipt is missing.

- Refused with `mailFirst`: run `tapjob-track` once inside this run, then try again.
  With `askAbout`, ask the person about that mail instead, as `tapjob-track` says.
- Refused with `otherComputer: true`, or because its record is missing or cannot be
  trusted: it is never repeated here. Never copy or recreate `proof/`. Tell the
  person they can apply by hand on the employer's site. Once they see it there,
  record it with `tapjob-track` as `inPortal`. Do the same when `begin` parks a
  retry for this reason, with the `applicationId` of the attempt it follows.
