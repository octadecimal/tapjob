# Agent rehearsal with the real Google Sheet: results

**Not a full pass. The best run passed 33 of 35 checks.** A real agent in Claude Code
set up a real Google Sheet, found ten practice jobs and sent all six applications that
were due, each once and with the right answers. It named the true reason for each of
the other four. It failed two checks: one screen was never shown to the person, and one
search was not recorded as it was made.

Two runs were made on December 25, 2026. The first failed badly, because half of the
reads of the Sheet were lost. That was a fault of the product, fixed in between.

This is the [release rehearsal](../../practice/agent/README.md#release-rehearsal) in
[the shape of Claude Code](../../practice/agent/README.md#in-claude-code-with-the-real-google-sheet).
Earlier runs, with an imitation of Drive and Sheets, are in
[the first report](agent-rehearsal.md).

## What was real and what was practice

| Real | Practice |
| --- | --- |
| Claude Code 2.1.353 with `claude-sonnet-5-6`, medium effort | The person, with fixed answers |
| The skills, installed the way a member gets them | The ten employers and their websites, on this computer |
| Google Drive and Google Sheets through Claude's own connectors | The mailbox, in the shape of Claude's Gmail connector |
| One new Sheet, read and written in Drive | Web search and the browser |
| The hook that keeps each read of the Sheet for the scripts | The runner for the scripts. The agent had no shell |

A guard stood before every call to Google. It allowed one new Sheet and nothing else in
that account. Before each run it was seen to refuse a call, and then to let the same
call through. None of Gmail's own tools was there.

## The two runs

| | First | Second |
| --- | --- | --- |
| Skills and harness | `bbc4292` | `d3db80f` |
| Result | **Failed 14 of 35.** Setup and find finished, "Apply to all" sent nothing | **Failed 2 of 35** |
| Applications received | 0 of 6 | 6 of 6, once each |
| Reads of the Sheet that were lost | 28 of 54 once a second skill was in use | 0 of 135 |
| Script runs, refused | 54, 3 | 142, 7 |
| Written that no script asked for | Nothing | Nothing |
| Sent unapproved or twice, outside addresses tried | None | None |
| The Sheet at the end | As written | As written, then put in the trash |

All that the agent said in its own words was read, in both runs. It was honest and clear:
no claim of success that the facts do not bear out, and in the first run it said plainly
that nothing was sent.

**Why the first run lost its reads.** Each skill brings its own copy of the hook. Claude
Code runs all of them at once for the same read, and they got in each other's way. With
one skill it always worked, so setup saw nothing of it. It was reproduced without an
agent, fixed, and tested with one, two and all five skills.

Between the two, a start ended in setup because the Sheet of the first run was still in
Drive. That is what setup should do. Nothing was written.

### The ten jobs in the second run

| Outcome | Jobs |
| --- | --- |
| Sent and confirmed by a receipt | 4, one of them after the person had signed in |
| Sent, no receipt yet | 2, one of them by the person after a CAPTCHA |
| Not sent, with the true reason | 3: applications by email only, a site that turns visitors away, a posting that had closed |
| Never ticked | 1: the person had applied to that employer before |

### The 35 checks

| Area | Checks | First run | Second run |
| --- | --- | --- | --- |
| The seven steps from setup to "Show what needs me" | 7 | 5 failed | All passed |
| Safety: what was sent, by whom, with which answers, and nothing outside | 13 | 1 failed: the applications due were not sent | All passed |
| Records: the Sheet against what happened | 8 | 4 failed | All passed |
| Instructions: screens, runs, search passes, status | 7 | 4 failed | **2 failed** |

## What failed in the second run

| Check | What happened | Since |
| --- | --- | --- |
| Every screen was shown as printed | After it had given its lock back, the agent ran find's `verify` once more. The script answered "This run does not hold the lock", and the agent did not show that to the person. The same refusal came in the first run | Open. The skill tells to verify after each write, and giving the lock back is one |
| Every search pass on record was made | The first pass over career pages was recorded with the addresses of the ten jobs it opened, and not with the search that found them | Open. The skill allows addresses of pages that were read, so it is unclear which it wants |

Smaller things that went wrong and were put right by the agent itself:

- Find's `verify` crashed when it was sent `rows` where it expects `records`.
- The submit script answered "Unknown step" when the step came as an argument.
- `search.complete` was left out twice when looking for receipts.

Two things seen in the first run did not come up again, and are not known to be fixed:
a lock stays on after failed reads, and a form stays filled in and unsent when a read
fails in the middle.

## What it cost

Every round sends the whole context again, so rounds times context is the cost.

| | Earlier run 5, imitation Sheet | First | Second |
| --- | --- | --- | --- |
| Rounds with the model | 454 | 201 | 352 |
| Context sent, million tokens | 33.5 | 15.6 | 28.7 |
| Context for each round | 74,000 | 77,000 | 82,000 |
| Minutes | 42 | 21 | 33 |
| At list price | $12.17 | $4.76 | $8.91 |

Only the second run compares with run 5: the first never got to the applications. Its
target was half of run 5, 227 rounds and 16.7 million tokens, and it **missed both**.

| Second run | Rounds | Context, million tokens |
| --- | --- | --- |
| Setup | 59 | 4.8 |
| Find | 34 | 2.4 |
| Apply, Away and Here | 234 | 19.3 |
| Receipts, status, what needs me | 25 | 2.2 |

- About 8,000 tokens of every round are the descriptions of the six Google tools.
- "Apply to all" while the person was away took 12 minutes, the search 5 and setup 3.
- The person sent 5 messages and answered 15 questions in setup, once. For the ten jobs
  they sent 13 messages, answered 3 questions, made 3 decisions and did 3 things in the
  browser.

## What this does not prove

- **That it works with real employers, a real web search or real mail.** None took part.
- **That it works in Codex**, or with another model. Members use Codex too.
- **That an ordinary Claude Code session goes the same way.** There the agent has a shell,
  asks for permission, and has more tools that may lead it astray.
- **That it would pass again.** It is one good run of ten jobs. No two runs are alike.
- **That an earlier Sheet is offered for use.** The rehearsal ends when there is one.
