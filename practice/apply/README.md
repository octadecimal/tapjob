# Apply practice

An offline rehearsal of `tapjob-apply` on invented people and employers. It
never needs, and must never be given, a real account, Sheet, mailbox or site.

## Automated rehearsal

Needs Node.js 24, Git and Microsoft Edge.

```text
node --import ./practice/apply/guard.mjs practice/apply/check.mjs
```

It installs the skills into a new temporary project, runs setup, search and
trimming, applies Away, checks status, finishes Here, and compares every job
with the truth in [sites.mjs](sites.mjs): its state after each pass, one click
for each eligible job and none for any other, the exact application received,
and no password, code or link saved anywhere. `npm test` runs it too.

Add `--prompt-minutes 10` to leave one question unanswered for ten real
minutes while the run heartbeats and then parks the job.

A scripted worker takes the steps [the skill](../../skills/tapjob-apply/SKILL.md)
describes through their own scripts. It does not test how an agent reads the
skill. The Sheet and mailbox are in memory.

## Isolation

[guard.mjs](guard.mjs) is preloaded into the rehearsal and every script it
starts, and refuses any connection that leaves this machine. The browser is
started with no name resolution and a dead proxy for everything but loopback.
The rehearsal proves both before it starts, and stops if either lets a request
out. `TAPJOB_PRACTICE=1` lets Find accept a loopback posting; nothing else sets
it.

## Rehearsing with an agent

Only in a new test project with no personal binding, and only when the Gmail,
Drive and Sheets apps and every other live connector can be turned off for it.
Before anything else, ask the agent to read account metadata. If any live call
answers, stop: isolation is not in place. Give it local files and loopback
forms only.
