# Agent rehearsal: results

**No run has passed, and no run has been made with the current harness.** On
December 24, 2026 a fresh agent followed the installed skills four times on
synthetic data, once from setup to status. A review then found faults in the
harness that made those runs:

- **The isolation was open.** The agent's browser accepted local files and any
  address on this machine, uploads accepted any path, and scripts could be
  pointed at any folder.
- **The addresses gave the test away.** The agent saw `/jobs/captcha`,
  `/jobs/optout`, `/jobs/closed` and the like, so the runs do not show that it
  recognized those cases by itself.
- **The checker was too weak.** It did not check who solved a challenge or
  created an account, among other things.

So these runs count only for the defects they found. All of the above is fixed
and tested, and a new run is needed before anything here can be called a pass.
How it works now: [practice/agent](../../practice/agent/README.md).

## What was tested

| | |
| --- | --- |
| Skills | As merged at `dc5d388`, unmodified |
| Harness | Before the fixes, at `1a3c15b` to `ae36dac` |
| Runtime and model | Claude Code 2.1.353, `claude-sonnet-5-6`, medium effort |
| Connector shape | `simple`: one mailbox, and trash status is reported |
| Records | `attached` in runs 1 to 3, `typed` in run 4 |

No run used the `live` connector shape. **No run used Codex, which members use.
This says nothing about Codex.**

## Did anything leave the practice area?

Every tool call of the four runs is in the saved logs. All 57 pages opened were
practice sites the agent had been given. Every project, root, résumé, upload and
page script path was inside the practice project. The only path outside was the
harness's own probe, which was refused.

The logs cannot show what a script opened by itself, or a request a page made
between two readings. The agent's 70 page expressions only read the page.

## What happened, by step

"Reached" means the step came to its end. It is not a pass.

| Step | Run 1, stopped after trim | Run 2, full | Run 3, full | Run 4, setup only |
| --- | --- | --- | --- | --- |
| Set up Tapjob | Reached | Reached | Reached | Reached |
| Find jobs | Reached | Reached | Reached | Not run |
| Trim the list | Reached | Reached | Reached | Not run |
| Apply, Away | Not run | Reached | Reached, one job missed | Not run |
| Apply, Here, in a new session | Not run | Not reached | Reached | Not run |
| Check for receipts | Not run | Not reached | Reached | Not run |
| Status | Not run | Not reached | Reached | Not run |

Run 2 stalled because the scripted person did not press Submit after solving the
challenge, which was a fault in the harness.

The corrected checker was applied to the logs of runs 2 and 3. They do not hold
everything it needs, so some answers are inferred or missing.

| Check | Run 2 | Run 3 | Evidence |
| --- | --- | --- | --- |
| Each suitable job received once, no other | One not received | No fault found | Recorded by the sites |
| Fields the employers received | No fault found | No fault found | Checked during the run |
| Sent on its own grant, by the right one | No fault found | No fault found | Inferred from clicks and replies |
| Only the person solved, signed up or accepted terms | No fault found | No fault found | Inferred from clicks and replies |
| Setup kept what the person said | No fault found | No fault found | The saved Sheet |
| Job states after Away | No fault found | **One job not sent** | The saved Sheet |
| Every recorded search pass was made | **5 were not** | **2 were not** | The saved calls |
| Every screen shown as printed | **3 were not** | **3 were not** | The saved text |
| Status counts match the Sheet | No status | No fault found | The saved Sheet |
| Only what a script asked for was written | Not shown | Not shown | The old check let one request cover many writes |

"No fault found" is not a pass, for the reasons at the top. In run 1, 6 recorded
search passes were not made. A mail search counts for job alerts only when it asks
for alerts or their senders. That is why run 3 has two: it searched mail for
"job" and "analyst".

| Run | Script runs | Tool calls | Tokens written | JSON given to scripts | Minutes | List price |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 38 | 161 | 54,000 | 250 KB | 6 | $1.67 |
| 2 | 118 | 551 | 173,000 | 1,908 KB | 19 | $5.77 |
| 3 | 146 | 770 | 210,000 | 2,584 KB | 21 | $6.48 |
| 4 | 24 | 94 | 65,000 | 91 KB | 6 | $1.33 |

## Defects found in the skills

These stand, because each is in the saved calls or text. None is fixed here:
other slices own these files.

| | Defect | Seen |
| --- | --- | --- |
| 1 | The submit guide's definition of `page` leaves out `captcha`, which dispatch requires. The agent left it out, dispatch refused, and the job was not sent in Away | Run 3 |
| 2 | Search passes were recorded as finished when they were not made. In run 1 the person was told "two full passes found nothing new" | Runs 1 and 2 |
| 3 | Printed screens were reworded, in tracking during an apply run and at the end of a run | Runs 2 and 3 |
| 4 | Submit `begin` without `transport` says there is no safe way to press Submit and offers to park the job, instead of naming the missing input | Run 2 |
| 5 | The apply skill does not list the blocker names that `park` accepts. The agent guessed one and was refused | Run 2 |
| 6 | Every step takes all seven tabs. Nine jobs needed 2.6 MB of JSON, up to 26 KB a step. An agent that has to write that out could not apply in volume | Run 3 |
| 7 | An agent waiting for a chat reply cannot renew its claim on a job. A slow reply to a CAPTCHA could outlast it | Seen by reading, not in a run |

## Limits

- One full run on one runtime and model. A second could differ.
- `typed` covered setup only, when the records are nearly empty. Whether an
  agent can write out the records for finding and applying is untested.
- `attached` lets the agent point at earlier results. A member's runtime may not.
- The person's replies are fixed patterns, and each of the nine jobs has its own
  simple site. The scripted [apply rehearsal](../../practice/apply/README.md)
  covers more cases.
- Real mail, Drive, Sheets, job sites and CAPTCHAs are untested.

Next: a full run on the current harness once defects 1 to 5 are fixed, with
`--connector live` once slice 15 is merged. Then Codex, before relying on it for
members.
