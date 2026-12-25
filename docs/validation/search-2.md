# Second read-only search trial: results

**The search now ends by itself and says why each job is not ready.** It took 22
minutes, listed 11 jobs, ticked 2 and reported `done` after three passes without a
new job. No answer from setup was asked again, and reading the 11 again found no
wrong one. The list is shorter than the first one: the width was stricter, and most
of what a web search found was closed.

It repeats the [first trial](search.md) after its ten faults were fixed in slice
19, with another person and another width.

## What was tested

| | First trial | This trial |
| --- | --- | --- |
| Skills | As merged at `55e2b4c` | The slice 19 branch at `5656a61` |
| Person | Invented: remote customer support, United States | Invented: data, product and BI analyst, London or remote in the UK, five years of experience, a pay floor |
| Width | `everything` | `mustHaves` |
| Sheet and mailbox | In memory, empty | The same |
| Web | Public pages only. No sign-in, alert, mail or application | The same |
| Followed by | The author of these skills | The same |

Both were on December 25, 2026.

The trial was stopped after its first 3 minutes 40 seconds for other work, and went
on 40 minutes later as a new run. Pages read before the stop were not read again.
The one source searched before it, the hiring thread, came back in `notCounted`
when its old pass was handed in, and was then read again.

## Numbers

| | First | This |
| --- | --- | --- |
| Time | 16 min 23 s | 21 min 50 s: 3 min 40 s and 18 min 10 s |
| Passes | 4 | 5 |
| How it ended | Never: `continue` | `done` |
| Leads handed to the script, each once | 83 | 53 |
| Closed when handed in | 47 | 9: most closed ones were not handed in, see below |
| Removed by title | 6 | 9 |
| Removed by location | 3 | 0 |
| Held back, not verified | 6, not named | 24, each named with what would finish it |
| **Listed** | **21** | **11** |
| Ticked, ready to approve | 16 | 2 |
| Waiting for an answer | 4 | 0 |
| Not ticked, with the reason | 1 | 9 |
| New jobs listed by pass | 13, 3, 3, 2 | 8, 3, 0, 0, 0 |
| Listed but wrong | 2 | 0 |

The nine not ticked: five ask for a senior level, one for experience in a field
the person did not claim, and three for a must-have that was not shown. Those are
the kinds of job that were ticked wrongly in the first trial. With the width
`everything`, six of them would have been questions and three would have been ticked.

Two ready jobs are too few for a batch of ten. For this person that needs the width
`everything`, or an answer about senior jobs.

### Sources

Every posting opened, handed in or not:

| Found through | Opened | Open | Closed | Not clear |
| --- | --- | --- | --- | --- |
| Web search | 95 | 7 | 84 (88%) | 4 |
| Employers' own lists, a university job site and boards | 33 | 33, by what they say | 0 | 0 |

- Of the 84 closed ones, 43 still answered like a normal page: they led to a
  general list, or said so only in a line of text.
- Listed jobs came from web search (6), from the current list of an employer the
  web search had named (3), and from a board followed to the employer (2).
- Of ten jobs on one board that said they were open, three were found at the
  employer. One was missing from the employer's own list.
- The hiring thread, read to its end, had nothing in the UK. Alert mail was left
  out, as setup had skipped it.
- Five sites keep readers out with their robots rules and two refused with an
  error. None was tried again.

### Held back

21 of the 24 were read only on a board, a university job site or an investor's page.
One needs its script, one is closed to readers, and for one the author had not
decided whether the title fits.
Finding the employer's own page for them is the most useful work left, and the
search ended without doing it: held jobs do not count as new.

## Faults found, and fixed in the same slice

1. **A job with the wrong title was held for checking.** Four of the 24 had a title
   that was not wanted, so nobody needed to verify them. They are removed now.
2. **"A must-have is not shown to be met" did not say which.** It is named now, also
   for a job that is left unticked for another reason.
3. **The table of held jobs stopped at ten without saying so.** It shows 25, and
   each long table says how many more there are.

## What this does not prove

- **A real mailbox or Sheet**, as in the first trial.
- **A fresh agent.** The author ran it.
- **The width `best`**, and the end by number or by time. Those have tests only.
- **That the ticked jobs accept an application.** No form was opened.
