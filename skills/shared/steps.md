# Running a step

A skill that acts or settles attempts works in steps. Each step is one run of
its script with Node.js 24. Pass one JSON object on standard input
([how](#passing-the-rows)):

```json
{
  "step": "heartbeat",
  "root": "absolute path of this data project",
  "runId": "the one start returned",
  "sheetId": "the ID you read the tabs from",
  "tabs": { "Profile": { "pages": [{ "startRow": 1, "count": 1000, "values": [], "more": false, "grid": { "before": 1000, "after": 1000 } }] } }
}
```

`start` takes no `runId`: it makes one and returns it. Never send an empty one or
make one up.

Every step reads the tabs Profile, Answers, Jobs, Applications and Replies (and
ApplicationHistory when present on a version 2 Sheet) again, whole and unchanged
([reading](records.md#reading)). `heartbeat` and `stopped` need only Profile.

`start` and `begin` also ask Drive in full: instead of `sheetId` they take `accounts`,
a list with the address of the link these operations use, and `file`,
[what Drive said](connected-tools.md#the-file), with both searches made for this step
([why](operations.md#before-use)). So does any step that names them in `missing`:
the scripts keep the time of the last full check and ask for one after 15 minutes and
after every refusal. Give both by yourself after an app failed, when you changed
the account or link, and when you no longer have this run's last steps before you.

Add
`"interpretsInput": true` if the Sheet app turns typed text into formulas or
dates.

A reading may serve the next step too, but only when the last answer had nothing to
save and, since the reading, you waited for nothing, asked nobody and used no
browser, mail or other app. `begin`, `record`, `dispatch` and `finish` always take
one of their own.

The answer is JSON. Save in this order, all in one call where the tool can: first
every entry of `before` when present (`row` counts from 1, `column` from 0), then
each `appends` entry's `values` as a new row of its `tab`, then every entry of
`updates`. After a lost or unclear save, never save the same answer again: read the Sheet again and repeat the step. Save at once. An
answer you could not save within ten minutes is out of date: leave it and repeat
the step.

If a step is refused and names something in `missing`, that is yours to
[add](#when-a-read-is-not-accepted), not the person's. After any other refusal, do
what its reason says. Do not work around it and do not
write to the Sheet by hand. Never delete or edit anything under `proof/` or
`.tapjob/`.

Write only cells that an answer returned, and pass them on
[by program](#passing-the-rows) or by reference. Never try a write out first, with
a blank or anything else: an empty or missing value empties the cell. If you are
unsure how the tool works, read its description.

If a heading in row 1 was emptied or changed, every step refuses, says how to put it
right and changes nothing. That repair is the person's: show the reason and stop.

## Using few rounds

Everything you have read or written is sent again with every call you make, so many
small calls cost far more than a few large ones.

- Make a step's reads in one go. Where you can run code, one program saves the last
  answer, reads, runs the step and gives back only what you need from it. Otherwise
  make all calls that do not wait for each other in one message.
- Never open a script to learn what it does. These guides say what it takes, and its
  answer says what is next or what is missing.
- Read a guide when you first need it, and again only when you no longer have it.
- Never print rows you only pass on.
- When you no longer have a detail, such as after the conversation was shortened, run the
  step that gave it again. Never look for it in the files of the app you run in, such as
  its record of this session: they are not part of the project.

## When a read is not accepted

Nothing is wrong with the Sheet, so do not tell the person yet.

- **The answer names `missing`:** you left that input out or did not read it whole,
  such as a search for the trash, a tab, its `grid` or the accounts. It comes
  without a `screen`. Correct your call, read all the step's inputs again and run
  the same step again.
- **`track.mjs` or `setup.mjs` refuses without a `screen`:** the step was called wrongly or too
  early. Do what the reason says.
- **A tab changed during the read:** read all the step's inputs again and repeat it.

A refusal that names neither, such as a shared Sheet, one in the trash or the wrong
account, is for the person: show it and stop. It comes first, also when something was
missing too.

After three in a row, say what could not be read, or show the `screen` if there is
one, and stop. End your run first: `stopped` with `"unread": true` and only `root` and
`runId`. It needs no read, and the next `start` can go on at once, here or in a new
thread, unless you had already run `stop`: then it waits 15 minutes. It refuses while an attempt of yours is open. Then both locks stay: go on in the
same thread with the same `runId` within 15 minutes. After that, stop it and start
another. A new thread has to [take over](#starting-and-ending-a-run) after 15 minutes.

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
the run is [over](#starting-and-ending-a-run).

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
- `heartbeat`: run and save it at least every ten minutes of waiting.
- `stop`, save, read again, then `stopped`, which also checks that the lock is gone.
- **Short stop:** if you cannot act until the person replies, `stop`, save, read
  again and `stopped` before you ask, with nothing else around it. Their reply
  starts a new run. The one exception is an application form
  already handed to them: that claim stays open (`tapjob-apply`).
- After 15 minutes without a heartbeat a run is over. While both locks are still
  its own it can `finish`, `abort` and `close` its own attempt and `stop`. The
  first of these answers `again: true`, which shows that the run is back: save its
  `updates`, read everything again and run the same step again with the same
  input. For anything else, stop the run and start another. Only another session
  needs a takeover. A step refused with `lost: true` saved nothing, because the
  run no longer holds a lock: save nothing more, and do what the reason says.

## Passing the rows

- Move rows between the connected app and the scripts by program, with a code or
  orchestration tool: what one call returns goes into the next. Never retype,
  shorten or summarize them.
- Never put them in a file, not even a temporary one.
- Read all the tabs [at one time](#when-a-read-fails), whatever their size. Only
  handing over what was read may go in chunks, joined again by program: a step
  takes every row in one input.
- Save in batches if you must, in the order given. The updates of one row `id` stay
  in one batch, with its `state` last.
- If you can do none of this, say so before you start on a long list.
