# Search from employers' own job lists: results

**Better than the first run and cheaper, but short of the aim, and not a pass.** The aim was
at least 25 right jobs, none wrong, for no more tokens. A fresh agent listed 16
in 10 minutes. All 16 are real, open, and at the right employer and link. **13 of them are
different jobs that fit what the person asked for.** Two repeat one agency's text under
another city, and one pays less than the floor, which the list asks about. The agent
stopped after one round of searching and said so. The checker failed two things: the
agent read the client's own record of its session, outside the project, and the search
ended with "continue".

It repeats the [third trial](search-3.md) with the same invented person, after the skills
learned to read employers' public job lists.

## What was tested

| | This trial |
| --- | --- |
| Skills | `231f488`, on which the full test suite passed first: 1,060 of 1,060 |
| Agent | Claude Code, Sonnet 5.6, medium effort, with only the Tapjob skills |
| Person, width, mailbox and web | As in the third trial |
| Sheet | A real one, made by the run and moved to the trash afterwards. Drive confirmed it |
| Judged by | The author, from the pages saved during the run |

It ran on December 25, 2026. Two earlier starts that day stopped on faults and listed
nothing: one in the practice (a line break inside a page), one in setup (an
unclear second request). Both were fixed first. They cost about 2.00 and 0.45 dollars at list price.

## Numbers

| | Third trial | This trial |
| --- | --- | --- |
| Listed | 8 | **16** |
| **Right, each job once** | 7 | **13** |
| Under the pay floor | 1, not noticed by the script | 1, asked about and not ticked |
| Same text under another city | 0 | 2, not ticked |
| Ticked, ready to approve | 3 | 3 |
| Waiting for an answer | 5 | 9 |
| Time of the search | 21 min 16 s | **About 10 min** |
| Rounds with the model | 147: setup 61, search 86 | **106**: setup 59, search 47 |
| Context, million tokens | 11.6: setup 4.8, search 6.8 | **8.2**: setup 4.2, search 4.0 |
| Cost at list price, paid by the plan's included use | 5.73 dollars | **4.16 dollars** |
| Web searches, pages opened | 56, 91 | 6, 8 |
| Employers' lists asked for | 0 | 44: 40 read, 7 of them empty |
| Postings of search results that were closed | 41, each opened | About 21, none opened |
| How it ended | By itself: `partial` | By itself, after one round: `continue` |

### The sixteen, read again

Each was looked up in the saved list by its number, and its text compared with the row.

| Asked | Result |
| --- | --- |
| Real, on the employer's or agency's current list during the run | 16 of 16 |
| Employer, title, place and link as on the list | 16 of 16. One is marked remote but names one city; the list asks about it |
| Pay as posted | 16 of 16. One posts none, and the list says so |
| Pay not under the floor | 15 of 16. One pays 19 dollars an hour, about 39,500 a year. Four more start below the floor: one ends above it, and three rows of one agency name no upper end |
| Requirements and questions really in the posting | All. Four ask for years in a field the person has not worked in; the list asks about each |
| Doubles | By number none. Three rows are one agency text under three numbers |
| Invented facts | None |

The three ticked jobs are right to approve. One of them starts below the floor, and says so.

Three jobs were removed, all rightly: two take only people in western time zones, and one
does not hire in the person's state. One was held as not verified, rightly: the careers page
that the hiring thread names is gone.

## What was missed

- **Two remote first-level support jobs of one staffing agency.** The agent had them on
  its screen, did not open them and did not say so. No pay is posted.
- **A travel agency's roughly 150 near-identical postings and a gig site's postings at 15 to 22 dollars
  an hour.** Leaving them out may be right. The person was not told.
- **Two support engineer jobs in the hiring thread**, outside the exact titles. The agent
  excluded the word "engineer" without asking.
- **Everything a second round would have found.** Only five searches for jobs were made. That, not
  the lists, is why the aim was missed.

No site turned the reader away in this run.

## Why it stopped early

The agent's own words: saving each batch by typing every row is slow and uses much of the
budget. The record agrees:

1. The plan for 20 jobs was refused twice, for one wrong detail each. Each time the agent read the
   Sheet again and typed all 13,000 characters again.
2. After the rows were in the Sheet, the client shortened the conversation. The agent no longer had
   the `writes` that `verify` wants back whole. It sent the rows without their records and
   was refused.
3. **It then looked for them in the client's record of its own session**, with ten reads in
   about three minutes. It found no usable copy, ended the run, and told the person that the
   rows had not been checked cell by cell.

## Faults found

In the skills:

1. **`verify` and `report` depend on the agent's memory.** What `plan` returned is needed again
   whole, and a client may drop it in between. The script should keep it for the run.
2. **`plan` names one wrong detail at a time**, and wants everything again for each.
3. **A reason was lost on the screen.** The agent retyped `why` for `reason`, the script took it, and
   the table of removed jobs has an empty first column.
4. **A posting in several cities is printed once for each city.** One agency's 15 lines stood for
   three postings, and most of 50 lines of a larger list were such repeats.
5. **Leaving out a whole employer is not reported.**

In the practice:

1. **A read outside the project was possible.** The client lets the agent read its own
   records of the session. The check before each run tries only another place. The checker saw it, and it
   counts as a failure. What was read is the agent's own conversation and
   technical details of it. No password or key was in it.

## What was changed since

Each cause above has been put right and is covered by tests. The [next trial](search-5.md) shows
what came of it.

- A listed job is handed in by a short reference. Its facts come from what the script read,
  and cannot be typed.
- `plan` names everything that is wrong at once, keeps the rest and takes only the corrections.
- `report` needs nothing from the agent, and gives the reason for each removed job and
  what was left out.
- After each round the script asks for the next one. It ends the search early only with a reason that
  the person sees.
- One text for several cities is one job. A near title becomes a question.
- The practice refuses every read outside the project, the client's record included.

In Claude Code `verify` no longer wants the writes back: the script keeps them until the Sheet
shows them (#64).

## What this does not prove

- **A pass**, or the aim.
- **That a longer search reaches 25.** That is likely from what one round gave, but was not seen.
- **Recruitee.** The one list of it was empty. Its reading rests on the documentation.
- **What an ordinary user gets**, a real mailbox, other people and fields, or that a job
  accepts an application, as in the [third trial](search-3.md#what-this-does-not-prove).
