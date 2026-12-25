# Running a step

A skill that acts or settles attempts works in steps. Each step is one run of
its script with Node.js 24. Pass one JSON object on standard input
([how](#passing-the-rows)):

```json
{
  "step": "start",
  "root": "absolute path of this data project",
  "runId": "from the start step",
  "accounts": ["address of the link these operations use"],
  "file": { "id": "…", "owner": "…", "sharedWith": [], "trashed": false },
  "tabs": { "Profile": { "pages": [{ "startRow": 1, "count": 1000, "values": [], "more": false, "grid": { "before": 1000, "after": 1000 } }] } }
}
```

`accounts`, `file` and all seven `tabs` are read again for every step, whole and
unchanged ([reading](records.md#reading), [operations](operations.md#before-use)).
When Drive does not report `owner`, `sharedWith` or `trashed`, send
[what it gave](connected-tools.md#the-file) instead. Add
`"interpretsInput": true` if the Sheet app turns typed text into formulas or
dates.

The answer is JSON. When it has `appends`, add each one's `values` as a new row
of its `tab`. Then save every entry of `updates`: `row` counts from 1, `column`
from 0. Save them in the order given. After a lost or unclear save, never save the
same answer again: read the Sheet again and repeat the step.

If a step is refused, do what its reason says. Do not work around it and do not
write to the Sheet by hand. Never delete or edit anything under `proof/` or
`.tapjob/`.

## When a read is not accepted

Nothing is wrong with the Sheet, so do not tell the person yet.

- **A tab changed during the read:** read all the step's inputs again and repeat it.
- **A tab was not read to the end:** the reason says what is missing. Correct that
  part of the call, then read all the inputs again.

After three in a row, show what the step says and stop. Both locks stay. Go on
later in the same thread with the same `runId`. A new thread has to
[take over](#starting-and-ending-a-run) after 15 minutes.

## When a read fails

Google allows 120 Sheets reads a minute for each person. Read all the tabs in one
call, never one tab at a time. When a call fails or is limited (HTTP 429):

1. Wait a minute. Wait longer after each further failure, up to five minutes.
2. Read everything for that step again: account, file, grid counts and every
   tab. Never mix pages from before and after the wait, and never send what is
   missing as empty or partial.

Inside a run, make [`heartbeat`](#starting-and-ending-a-run) the first step after
a wait, and save it within ten minutes of the last one. It needs a full read too.
If none succeeds in time, act no further: after 15 minutes without a heartbeat
the run is stale and a person has to check it.

## Starting and ending a run

One run holds the locks from `start` to `stopped`. A skill called inside a run
uses that run.

- `start`: keep the `runId` it returns, and save. It refuses while another run
  holds a lock, and says when that run was last active. For a `staleRun`, show the person when it was last active, as
  the reason says, and ask them to make sure it has really stopped. Only after
  they confirm, start again with
  `"takeover": { "runId": "<staleRun>", "personConfirmedStopped": true }`. If
  the save was lost, read the Sheet again. When `lock` does not show this run,
  run `stopped`, then start again.
- `heartbeat`: run and save it at least every ten minutes of waiting. If you
  cannot act until the person replies, `stop` and `stopped` before you ask.
- `stop`, save, read again, then `stopped`.

## Passing the rows

- Move rows between the connected app and the scripts by program, with a code or
  orchestration tool: what one call returns goes into the next. Never retype,
  shorten or summarize them.
- Keep them out of files. If the script's input can only come from one, use a
  private temporary file outside the project and delete it at once, also after a
  failure.
- If a call or message has a size limit, read and write in chunks and join them
  by program. A step still takes every row in one input.
- If you can do none of this, say so before you start on a long list.
