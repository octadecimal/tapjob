# Running a step

A skill that acts or settles attempts works in steps. Each step is one run of
its script with Node.js 24. Pass JSON on standard input only, never in a file:

```json
{
  "step": "start",
  "root": "absolute path of this data project",
  "runId": "from the start step",
  "accounts": ["address of the link these operations use"],
  "file": { "id": "…", "owner": "…", "sharedWith": [], "trashed": false },
  "tabs": { "Profile": { "pages": [] } }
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
- `heartbeat`: run and save it at least every ten minutes of waiting.
- `stop`, save, read again, then `stopped`.
