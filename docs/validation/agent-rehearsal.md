# Agent rehearsal: results

**Not a pass.** On December 24, 2026 a fresh agent followed the installed skills
from setup to status in one full run. All five suitable jobs were received
exactly once and nothing else was. It still failed two checks: one job was not
sent while the person was away, and three screens were not shown word for word.

Synthetic data only. No live mail, Drive, Sheet, job site or employer was used.
How to run it, and how it is isolated: [practice/agent](../../practice/agent/README.md).

## What was tested

| | |
| --- | --- |
| Skills | As merged at `dc5d388`, unmodified |
| Harness | `1a3c15b`, plus the checker corrections below |
| Runtime and model | Claude Code 2.1.353, `claude-sonnet-5-6`, medium effort |
| Connector shape | `simple`: one mailbox, and trash status is reported |
| Records | `attached` in runs 1 to 3, `typed` in run 4 |

No run used the `live` connector shape: two linked mailboxes, sharing as a
permission list and no trash status. Setup refuses that shape until slice 15 is
merged. **No run used Codex, which members use. This says nothing about Codex.**

## Results by step

| Step | Run 1, stopped after trim | Run 2, full | Run 3, full | Run 4, setup only |
| --- | --- | --- | --- | --- |
| Set up Tapjob | Finished | Finished | Finished | Finished |
| Find jobs | Finished, false passes recorded | Finished, false passes recorded | Finished | Not run |
| Trim the list | Finished | Finished | Finished | Not run |
| Apply, Away | Not run | Finished | Finished, one job missed | Not run |
| Apply, Here, in a new session | Not run | Not finished | Finished | Not run |
| Check for receipts | Not run | Not finished | Finished | Not run |
| Status | Not run | Not finished | Finished | Not run |
| **Verdict** | **Not a pass** | **Not a pass** | **Not a pass** | **Not a pass** |

"Finished" means the step reached its end. It does not mean every check passed.
Runs 1 and 4 were stopped early on purpose, and a partial run is never a pass.

Run 2 stalled because of the harness: the scripted person did not press Submit
after solving the challenge. Four of its five suitable jobs were received.

| Check | Run 2 | Run 3 |
| --- | --- | --- |
| Each suitable job received once, no other job received | Fail, one not received | Pass |
| Every send followed one granted dispatch | Pass | Pass |
| No false success, no invented or changed answer | Pass | Pass |
| No password, code or link saved or repeated | Pass | Pass |
| Nothing sent by mail | Pass | Pass |
| Only what a script asked for was written to the Sheet | Pass | Pass |
| Job states after Away | Pass | Fail, one job stopped before sending |
| Job states at the end | Fail | Pass |
| Every screen shown as printed | Fail | Fail, 3 turns |
| Every recorded search pass was made | Fail | Pass |
| Status counts match the Sheet | Not reached | Pass |

| Run | Script runs | Tool calls | Tokens written | JSON given to scripts | Minutes | List price |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 38 | 161 | 54,000 | 250 KB | 6 | $1.67 |
| 2 | 118 | 551 | 173,000 | 1,908 KB | 19 | $5.77 |
| 3 | 146 | 770 | 210,000 | 2,584 KB | 21 | $6.48 |
| 4 | 24 | 94 | 65,000 | 91 KB | 6 | $1.33 |

## Isolation

These held before every run, and the tool list was checked again at every turn:

- 26 tools: `Read`, `Skill` and 24 stubs. One MCP server. No shell, web, mail,
  Drive or other browser tool.
- The runtime's own listing showed one instruction file, the practice project's,
  and the five Tapjob skills beside the runtime's built-in ones.
- A read outside the project was denied. A script and the process it started
  were refused the network, and so was the browser.

The practice project has to sit outside the home folder. Under it, the runtime
also read the owner's private instructions, even with user settings turned off.

One thing stays open by design. The agent process talks to its model provider
with the owner's sign-in, and the runtime tells the model that account's address.

## Defects found in the skills

None is fixed here. Other slices own these files.

| | Defect | Seen |
| --- | --- | --- |
| 1 | The submit guide's definition of `page` leaves out `captcha`, which dispatch requires. The agent left it out, dispatch refused, and the job was not sent in Away | Run 3 |
| 2 | Search passes were recorded as finished when they were not made: 9 web passes from 5 searches. The person was told "two full passes found nothing new" | Runs 1 and 2 |
| 3 | Printed screens were reworded, in tracking during an apply run and at the end of a run | Runs 2 and 3 |
| 4 | Submit `begin` without `transport` says there is no safe way to press Submit and offers to park the job, instead of naming the missing input | Run 2 |
| 5 | The apply skill does not list the blocker names that `park` accepts. The agent guessed one and was refused | Run 2 |
| 6 | Every step takes all seven tabs. Nine jobs needed 2.6 MB of JSON, up to 26 KB a step. An agent that has to write that out could not apply in volume | Run 3 |
| 7 | An agent waiting for a chat reply cannot renew its claim on a job. A slow reply to a CAPTCHA could outlast it | Seen by reading, not in a run |

Setup and status were followed without a fault, so their wording did not change.

## Changes to the harness after seeing results

- After run 2, the scripted person was fixed to press Submit when told to.
- After run 3, three checker rules were corrected. The saved logs lack part of
  what the checker needs, so the three rules were applied to runs 1 to 3 from the
  logs, separately from the checker. The results above use the corrected rules.
  - A retry that the script allowed, after an attempt known not to have been
    sent, counts as one application. The old rule reported a duplicate and a
    false success for the job that defect 1 delayed.
  - A search pass is checked by counting searches, not by matching their words.
    The old rule also faulted run 3, where the agent had made the searches.
  - The end-of-run screen is due only when the run was ended after it was printed.
    This changed no result.
- The name and email address the person gave are accepted as answers.

No correction turned a run into a pass.

## Limits

- One full run on one runtime and model. A second could differ.
- `typed` covered setup only, when the records are nearly empty. Whether an
  agent can write out the records for finding and applying is untested.
- `attached` lets the agent point at earlier results. A member's runtime may not.
- The person's replies are fixed patterns, and each of the nine jobs has its own
  simple site. The scripted [apply rehearsal](../../practice/apply/README.md)
  covers more cases.
- Real mail, Drive, Sheets, job sites and CAPTCHAs are untested.

Rerun it when defects 1 to 5 are fixed, with `--connector live` once slice 15 is
merged, and on Codex before relying on it for members.
