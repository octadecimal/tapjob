# Read-only search trial: results

**The find skill found enough real jobs: 21 listed in 16 minutes, 16 of them
ready to approve.** It never reported that the search was finished, and an answer
the person had given at setup was asked again because the instructions do not
name the words the script expects.

This is the search part of slice 8. No Google account was used, so the
connected setup part of that slice is still open.

## What was tested

| | |
| --- | --- |
| Skills | As merged at `55e2b4c` |
| Date | December 25, 2026 |
| Person | Invented: remote customer support jobs in the United States, a pay floor, width `everything` |
| Sheet and mailbox | In memory. The mailbox was empty |
| Web | Public pages only. No sign-in, alert, mail or application |
| Followed by | The author of these skills, working through `tapjob-find` as an agent would |

Pages were read after each site's robots rules, and a site that refused was left.

## Numbers

| | |
| --- | --- |
| Time | 16 minutes 23 seconds, four passes |
| Leads handed to the script | 83 |
| Closed when opened | 47 (57%) |
| Open when opened | 36 |
| Removed by title | 6 |
| Removed by location | 3 |
| Held back, not verified | 6 |
| **Listed** | **21**, all at different employers but two |
| Ticked, ready to approve | 16 |
| Waiting for an answer | 4 |
| Left unticked, second job at one employer | 1 |
| New jobs listed by pass | 13, 3, 3, 2 |

A fresh ten-job sample is feasible. No filter was weakened to reach it.

### Sources

| Source | Handed in | Open | Notes |
| --- | --- | --- | --- |
| Web search over application systems | 67 | 20 | 70% were closed. A search engine keeps old postings for months |
| A support community's weekly job posts | 11 | 11 | The best source by far for this job |
| A remote job board | 5 | 5 | |
| Monthly hiring thread | 0 | | Read to its end. Nothing fitted |
| Alert mail | 0 | | Empty practice mailbox |
| Three other boards | 0 | | Two refused automated reading, one gave nothing readable |

Three application systems keep automated readers out with their robots rules, and
a fourth refused them. Their jobs were not opened.

### Duplicates

About six leads came from more than one source, and each was listed once. One
employer had the same job under three IDs, two of them closed. Another had one
job per shift: both were found, and the second was left unticked.

### Checked by hand

12 of the 16 ticked jobs were opened again within three hours, for the
[form trial](fill-only.md). All 12 were the right job, remote in the United
States, and still took applications.

Reading the saved pages of the listed jobs again found **two wrong ones of 21**:
both want fluent Spanish, which this person does not claim. The agent had not
passed that on as a requirement, so the script could not know. Four more are doubtful:

- one was posted in 2023 and has sales targets,
- one asks for a technical degree,
- one is a level III job,
- one wants health plan experience.

`fit` and `reason` can carry such doubts, but nothing makes the agent look for them.

Only one width was tried, so there are no counts for `mustHaves` and `best`.

## Restarting

A run that was quiet for 15 minutes had to be ended and started again. The list
and its answers were kept, and nothing was added twice. The same passes handed in
again under the new run gave a finished verdict, `partial`, at once (fault 4).

## Faults, most important first

None is fixed here, and `00776d3` does not change any of them.

1. **The words for `eligibility` are not given.** The script takes `met` and
   `unmet`. The instructions show only `unknown`, next to a `mustHaves` example
   that takes `yes`. With `yes` the script asked the person about something setup
   had already answered: four jobs waited. A `no` would not have removed a job.
   Refuse an unknown word instead of treating it as unknown.
2. **A later search does not clear it.** Handing in the same job again with `met`
   left it waiting.
3. **The search hardly ever reports an end.** Each broader pass found a few more,
   so four passes still said `continue`. A person would have been kept waiting.
   Say when enough is enough, such as a number of listed jobs.
4. **Old passes count under a new run.** Nothing had been searched again.
5. **`held` is only a number.** The six jobs held back are not named, so nobody
   can finish them or tell why.
6. **`plan` does not keep the run alive.** A search that works steadily for 15
   minutes still goes quiet unless the agent remembers `heartbeat`.
7. **A pass takes one `query`.** One honest pass over application systems needs
   several searches. They had to be joined into one line.
8. **Requirements are easy to miss.** Two jobs that need Spanish were listed. Ask
   for languages, licences and degrees by name.
9. **Nothing is said about real pages.** Each of these came up: a page that answers
   normally but says the job has expired, a page that is empty until its script
   runs, a posting date years ago, a staffing firm's copy of a job in many cities,
   robots rules, and how close a title must be.
10. **Times on the screens differ.** A refusal shows UTC, the rest local time.

## What this does not prove

- **A real mailbox or Sheet.** Neither alert mail nor earlier applications were
  looked for. The mail searches changed after this trial, in `00776d3`.
- **Another person or job.** Support jobs are many and often remote.
- **A fresh agent.** The author knew the skills. The
  [agent rehearsal](agent-rehearsal.md) covers one that does not.
- **The other widths.**
