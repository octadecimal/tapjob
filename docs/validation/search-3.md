# Search by a fresh agent on the real web: results

**A useful list, but not a pass.** A fresh agent set up a real Google Sheet, searched
the real web for 21 minutes, ended by itself and said it was partial. It listed 8
jobs and ticked 3. All 8 are real, open, at the right employer and link, with nothing
doubled or invented. **One of them is wrong**: it pays less than the person's floor,
which the script did not see, though the agent said so. The checker passed 18 of 19
checks, so the run counts as failed.

It is the first search here by an agent that did not write the skills. The
[first](search.md) and [second](search-2.md) trials were run by their author.

## What was tested

| | This trial |
| --- | --- |
| Skills | `065116a`: `master` with the find fixes of pull request 63, at `13a7437` |
| Agent | Claude Code, Sonnet 5.6, medium effort, with only the Tapjob skills |
| Person | Invented: customer or technical support specialist, remote in the United States, about four years of experience, an associate degree, English only, a floor of 45,000 dollars a year |
| Width | `everything`, the default |
| Sheet | A real one, made by the run and moved to the trash by it afterwards |
| Mailbox | A practice one. Gmail was hidden and refused |
| Web | Claude Code's own search and page reader, behind the guard in [the practice](../../practice/agent/README.md). No browser, sign-in, form or application |
| Judged by | The author, from the pages saved during the run |

It ran on December 25, 2026.

## Numbers

| | |
| --- | --- |
| Time | 27 min in all, of which the search 21 min 16 s |
| Passes | 5 |
| How it ended | By itself: `partial` |
| Leads handed to the script, each once | 11 |
| Closed postings opened, none of them handed in | 41 |
| Held back, not verified | 3 |
| **Listed** | **8** |
| Ticked, ready to approve | 3 |
| Waiting for an answer | 5 |
| New jobs listed by pass | 5, 1, 2, 0, 0 |
| **Listed but wrong** | **1**: under the pay floor |
| Rounds with the model | 147: setup 61, search 86 |
| Context | 11.6 million tokens, 79,000 a round, compacted 4 times |
| Cost at list price | 5.73 dollars. Paid by the plan's included use |

### The eight, read again

| Asked | Result |
| --- | --- |
| Real, and at the employer's own page | 8 of 8 |
| Open: a form or an apply button, or on the current list | 8 of 8 |
| Title and place as asked | 8 of 8 |
| Pay as posted | 8 of 8: four with a yearly range, one by the hour, three not posted and said so |
| Pay not under the floor | 7 of 8. One pays 19 dollars an hour, about 39,500 a year. One more starts below the floor and ends above it, and is right to keep |
| Requirements read correctly | 8 of 8. Two bachelor's degrees that are a wish, or "or equivalent", were kept, rightly |
| Questions that the posting really asks | All 7, about weekends, on call, evenings, a start date and a non-compete |
| Doubles, or facts not on the page | None |

The three ticked jobs are all right to approve.

### Sources

52 postings were opened, handed in or not:

| | Postings |
| --- | --- |
| Closed | 41 (79%). About 30 of them still answered like a normal page and led to a general list |
| Open at the employer | 9: the eight, and one that asks six years or more, rightly left out |
| Open by what a board says | 2: one held, one that asks for experience the person lacks, rightly left out |

- There were 56 web searches, and 91 pages read on 23 sites.
- Four of the eight came straight from a web search. Two were on the current list of an
  employer whose other posting was closed. Two came from a board and a weekly
  round-up, each followed to the employer.
- The hiring thread, read to its end, had one possible job. It was held: the careers page it
  names is gone.

**Sites that kept the reader out:**

| Site | Why | Lost |
| --- | --- | --- |
| A hiring system used by many small companies | Its robots file could not be read, so the guard refused | Seven employers' lists. Two jobs from a round-up on it were not tried |
| Another hiring system | The same | One posting |
| A third | "Asks whether a person is there". The guard may be wrong: see below | One posting |
| A fourth | Answered 403 | One employer's list |
| A large remote-work board | Refused Claude Code's page reader with 403, though not the practice's own | Its whole list |

None was tried again.

## What was missed

- **Two jobs on a board it did read.** They are open to the United States, a few days old
  and pay above the floor, with the titles "Product Support Representative" and
  "Customer Support Representative". The agent had asked the page only for the
  person's exact titles.
- **One with the exact title on the board that refused it.** The agent said that this board
  was not read.
- **Five leads with a fitting title on the unreadable hiring system were not named to the
  person.** The agent had them in its notes, some with pay above the floor. It handed in
  one of the six, and named two others from the round-ups below the table.
- Three or four more postings in the search results were never opened. Whether they
  are open is not known; most such results are closed.

Whether the missed jobs are open at the employer was not checked.

## Faults found

In the skills:

1. **Pay by the hour is never compared with a floor by the year.** The script compares only the
   same period, so a job under the floor was listed. The agent caught it in its own words.
2. **A plan was refused and the person did not see it.** The agent corrected the call and went on.
   This is the failed check. The skill asks both to correct a pass and to show a
   refusal, so it should say which.
3. **A source read to its end is shown as "not finished".** The thread was finished in pass 2.
   Later passes named it as "not searched again", and the report then listed it
   under what is left, with the reason "read to its end in pass 2".
4. **"Not on the employer's own list" was said without having seen the list.** For one held job, two
   guessed addresses answered 404. Holding it was right; the reason was not.
5. **Leads on a site that keeps readers out get lost** when they are not handed in, as above.
   "Open it yourself" is of use for each of them.

In the practice, none of which changed the result enough for another run:

1. The guard may take an empty page that loads its text by script, and mentions a
   CAPTCHA, for one that asks whether a person is there. It then closes the site.
2. The guard's reader and Claude Code's reader are two. One site let the first in and refused
   the second, and each page is asked for twice.
3. The printed list hides a long word in an address as if it were a file ID.

## What this does not prove

- **A pass.** One check failed, and one listed job is wrong.
- **What an ordinary user gets.** The guard keeps robots rules that Claude Code may not ask about in
  the same way, so some closed sites might have been open.
- **Alert mail**, which was not among the sources, and a real mailbox.
- **Other people, places and fields.** This is one run in a field with many open jobs.
- **A second search** on the same Sheet, and the end by number or by time.
- **That the ticked jobs accept an application.** No form was opened.
