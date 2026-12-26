# A search that goes on until its time is over: results

**The aim was reached, and the run is still not a pass.** The aim was at least 25 right jobs,
none wrong. A fresh agent listed 49 jobs in 22 minutes, and **45 of them are different jobs
that fit what the person asked for.** Two are wrong and two doubtful. The checker failed three
things: one mail search in other words, an end while the script said to go on, and passes it
could not match to their searches. The last one was a fault of the checker.

It repeats the [fourth trial](search-4.md) with the same invented person, after the script
learned to ask for the next round by itself.

## What was tested

| | This trial |
| --- | --- |
| Skills | `1b91f8b` |
| Agent, person, width, mailbox and web | As in the fourth trial |
| Sheet | A real one, made by the run and moved to the trash afterwards. Drive confirmed it |
| Judged by | The author, from the pages saved during the run |

It ran on December 25, 2026.

## Numbers

| | Fourth trial | This trial |
| --- | --- | --- |
| Listed | 16 | **49** |
| **Right, each job once** | 13 | **45** |
| Wrong, doubtful | 1, 2 | 2, 2 |
| Ticked, ready to approve | 3 | 13: 12 right, and one that names only a lowest pay |
| Waiting for an answer | 9 | 33 |
| Time of the search | About 10 min | 22 min 21 s |
| Rounds of searching | 1 | 18. Two found nothing new |
| Rounds with the model | 106: setup 59, search 47 | 187: setup 41, search 146 |
| Context, million tokens | 8.2 | 14.9 |
| Cost at list price, paid by the plan's included use | 4.16 dollars | 6.11 dollars |
| Web searches | 6 | 53 |
| Employers' lists asked for | 44: 40 read | 247: 211 read |
| How it ended | By itself, after one round: `continue` | By itself, with 8 minutes left: `continue` |

For each right job it used about half the tokens of the fourth trial.

"Right" means what it did there: open on the employer's own list during the run, remote in the
United States, a wanted or near title, and pay that can reach the floor. Ten of the 45 ask for
experience the person does not have, which the list asked about. About 35 really suit them.

## What was wrong

None of these four was ticked.

- One job pays by the hour for shifts of six to seven hours. For a year that is under the
  floor. The script counted a full week.
- One job hires in named states, and the person's is not among them. The list asked about it.
- The two doubtful ones are part-time work. One gives no pay, the other names one state.

No job stood on the list twice, and none was invented.

## What was missed

- About six open support jobs of one agency that does not name the employer. The person was told.
- Three or so jobs in customer success or client services: those words were not searched.
- Many technical support engineer titles, hidden by the word "engineer". The script said so.

## What the person was asked

33 jobs waited, for near titles, working hours, travel, tools and experience. About ten
more would have been ready if near titles, hours and travel had been asked once for the
whole list. That is a change of its own.

## Faults found

1. A long posting was cut, and its pay and conditions stood after the cut.
2. Pay that only the text of a posting gives was recorded as not stated.
3. After round 2 the script said `partial`, for one gap, though that round had found five jobs.
   The agent went on all the same.
4. The first round did not count: its time was before the search had begun, and nothing said so.
5. The report said that more reasons for leaving jobs out are in the Sheet. They are not.
6. The checker forgot the searches behind a `plan` that was refused and then corrected.

The review of the same revision found eight more, in how postings for several cities were put
together, pay in unknown words, corrections, saves that were lost, and paths beginning with `~`.

## What was changed since

Each is put right and covered by tests. No live search has shown it yet.

- Every posting keeps its own number, place and link. Only the one that fits gives the link.
- What was judged holds only while the posting says the same, and counts only once the Sheet has it.
- Pay in unknown words is refused, and pay that cannot be compared is asked about. Shifts count
  by their hours.
- A posting that could not be read to its end is never ticked.
- In the widest search, experience or a tool that the résumé does not show is a note on the job,
  no longer a question.

## What this does not prove

- **A pass**, or that the changes since work in a live search.
- **That the agent goes on to the end of its time.** It said that its budget was running low.
- **What an ordinary user gets**, as in the [third trial](search-3.md#what-this-does-not-prove).
