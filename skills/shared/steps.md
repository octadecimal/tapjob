# Running a step

A skill that acts or settles attempts works in steps. Each step is one run of
its script with Node.js 24. Pass one JSON object on standard input
([how](#passing-the-rows)):

```json
{
  "step": "start",
  "root": "absolute path of this data project",
  "runId": "from the start step",
  "accounts": ["address from account metadata"],
  "file": { "id": "…", "owner": "…", "sharedWith": [], "trashed": false },
  "tabs": { "Profile": { "pages": [] } }
}
```

`accounts`, `file` and all seven `tabs` are read again for every step, whole and
unchanged ([reading](records.md#reading), [operations](operations.md)). Add
`"interpretsInput": true` if the Sheet app turns typed text into formulas or
dates.

The answer is JSON. When it has `appends`, add each one's `values` as a new row
of its `tab`. Then save every entry of `updates`: `row` counts from 1, `column`
from 0. Save them in the order given. After a lost or unclear save, never save the
same answer again: read the Sheet again and repeat the step.

If a step is refused, do what its reason says. Do not work around it and do not
write to the Sheet by hand. Never delete or edit anything under `proof/` or
`.tapjob/`.

## Starting and ending a run

One run holds the locks from `start` to `stopped`. A skill called inside a run
uses that run.

- `start`: keep the `runId` it returns, and save. It refuses while another run
  holds the lock. For a `staleRun`, show the person when it was last active, as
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
