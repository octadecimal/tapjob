# Application history tab

**Status:** active
**Follows:** [Tapjob skills](tapjob-skills.md)

Dec 26, 2026. The owner approved this redesign of the Sheet. Slices 1 to 3 are
authorized to be built with invented data, up to a pull request with passing checks.
Merging, updating an install and touching a real Sheet each need a separate yes.

[Planning index](../plans.md) · [Records today](../../skills/shared/records.md)

**Goal** A person can open their Sheet and read, for each job, whether they applied and
what is known of earlier applications at that employer. Every earlier application is a
row of its own, and Tapjob never writes over or removes one.

## Why

- Earlier applications sit as JSON in one `history` cell of the Jobs tab. A person
  cannot read, sort or check it.
- When the person settles an entry, `settleHistory` rewrites it. The first outcome stays
  in `was`. The first confidence and every step in between are lost.
- The word `ambiguous` covers three things: which posting it was, what happened, and
  whether the match is right. The Sheet does not say which.
- Nothing in Jobs says in plain words whether the person applied.

## Decisions

The owner confirmed these on Dec 26, 2026.

1. Replace the JSON `history` cell with an `ApplicationHistory` tab, one row per event.
   Give Jobs a plain application status and a separate note on earlier applications at
   that employer.
2. The work ends at a pull request with passing checks. Merging is a separate yes.
3. Build and test with invented data only.
4. Updating an install and changing a real Sheet are each a separate yes.
5. The rows are the record. They replace the JSON cell, and are not a copy made from it. The
   owner chose this knowing that it needs more safety checks and a supervised switch, and
   that the way back ends with the first new entry.

## Proposed contracts

Everything in this section is proposed. Merging this plan accepts it.

### The new tab

| Column | Holds |
| --- | --- |
| `eventId` | UUID of the row. `source` is not unique, so it cannot be the ID |
| `jobId` | A job in Jobs. An employer-only event has one too: the placeholder row that intake makes today |
| `position` | Where the entry stands in the job's history. Only for the order, so gaps do no harm |
| `date`, `outcome`, `confidence`, `source` | As given. Migration copies them exactly |
| `postingMatch` | `exact`, `employerOnly` or `unclear` |
| `role` | The title the source gave, or blank |
| `recordedAt` | When this row was written. For a migrated row, the time of the migration |
| `replaces` | A list of each `eventId` that this row takes the place of, mostly one or none |
| `answerTo` | For an answer of the person: the mark of what they were shown. Otherwise blank |

`confidence` stays, because the blocking rules read it. No rule reads `postingMatch`. It is
`employerOnly` when the job has no posting ID, URL or alias, also for a confirmed entry. Otherwise
it is `exact` for a confirmed entry and `unclear` for any other.

### How rows become history

- Rows are only added. Later evidence is a new row that `replaces` the earlier one, with
  the same `jobId` and `position`.
- The loader builds the same `job.history` as today from the rows that nothing replaces, in
  the order of `position`. A replaced entry has `was` with the first outcome of its chain.
  The rules in `history.mjs` and `job-state.mjs` do not change.
- An `eventId` is worked out from the job, the position, `answerTo`, `replaces` and what a rule
  reads in the row. So the same evidence or answer, saved again, has the same ID.
- `recordedAt` and `postingMatch` never make two rows different: not for the loader, the
  digest, or the check after a lost append. A row that landed twice counts once.
- The loader stops on one ID with different contents, an unknown job, a loop, and a row that
  replaces one of another job.
- An employer-only event is never linked to a posting. The format has no way to do it.

### The list of expected rows

Today a job and its history are one row. In version 2 they are several, and the rules see
nothing wrong when one is missing. So Jobs gets a third column, `historyRows`:

- first 12 characters: a digest of the text of the old `history` cell, empty if blank or gone
- then for each row this job should have, 24 characters: the first 12 of its `eventId` and 12 of
  a digest of its contents

**One rule.** A job is whole when the old cell, the rows and the list fit exactly, and no two
current rows come from the same earlier row. In any other case, also with a blank list, the loader
adds one doubtful entry, in memory only. The existing rules then hold the posting and its
employer. That entry is never saved and never replaced.

**Size.** A cell holds 50,000 characters, so 1,999 rows with a space between them. A missing
row is overlooked only if another row of that job has the same 24 characters, and a changed one
by a chance of 1 in 280 trillion. A save that does not fit is refused as a whole and names the
job. The list stays, and a held job then stays held for good. This plan does not support more: it
takes hundreds of entries on one job and several full answers. Migration takes at most 500 rows
for a job. An answer adds one row at most for each current entry, and one more.

**Saving.** A save adds the IDs of its own rows to the list, and changes nothing else in it. The
list goes first, then the rows, then whatever relies on them, with `historyCoverage` last. A
new job brings its list in its own row.

- The list only ever names a set that was meant as a whole. So a job is whole before a save
  and after it, and at no point between, in any order of its parts.
- A gap stays a gap when new evidence comes in: the missing row is still named, and a blank cell
  stays blank. A save never changes the first 12 characters.
- If rows of a job were added between the reads of the two tabs, they do not fit and it is held.

**Repair.** The same run sends the missing part again. In a later session, evidence that is
found again fills the gap if it gives exactly the missing ID at an earlier position. Anything
else needs the person. Each step that asks about history first asks about every job that is not
whole, also when it is on no list, coverage is confirmed or another entry rules it out. The
question says what is missing, changed or competing, and shows the rest.

If the old cell changed, the step first copies each entry that has no row yet into a row, with
its source, date, outcome and confidence. The digest stays, so the job stays held. Then one answer
settles it. These rules are for repair only. Any other answer works as in version 1.

- It always gets a row of its own, with the date given or the day in the mark. The list becomes
  the rows that are there with it, and takes the digest of the old cell as it was shown.
- Competing rows are replaced by one row that names them all in `replaces`.
- “Still open” also replaces every ending not dated before its own row, so that row stays open.
- “Did not apply” leaves a certain application alone, also one from the old cell.

**Answers.** Each question carries a mark: a digest of the old cell, the rows, the list and the
open site warnings with their times, and also the day, the next position and whether the job was
whole. The answer hands it back.

- All of that is unchanged: the answer is saved. Without a date it gets the day in the mark, also
  when it is repeated the next day.
- The answer was saved in part or in full: its rows are known by `answerTo`, or the list already
  names them. The step works out the same rows and adds only what is missing.
- Anything else, also a new warning: the answer is refused, nothing is saved, and the person is
  asked about what is there now.

**Warnings from a site.** Each time a site or the person reports an earlier application, the step
adds an entry with the time to `evidence` in that Applications row, beside the `history` blocker.
A “did not apply” adds one too, with its mark, also when no history row changes. It lifts only
the warnings in its mark. A warning from before this has the row's `updatedAt` as its time.

All this is for version 2. Version 1 keeps today's behavior. A save of which nothing arrived
leaves no trace, as today. The step says that it is missing, and the run may not go on.

### Two readable columns in Jobs

Scripts write `applicationStatus` and `employerHistory`. No formulas, and no decision reads
them. They use the existing functions and look at every record of the same posting.

| `applicationStatus`, first that fits | When |
| --- | --- |
| May have applied, not confirmed | An attempt by Tapjob is `submitting` or `uncertain` |
| Applied | A certain application is still open when the doubtful entries are left out |
| May have applied, needs review | Something is open, but none of it is certain. Also when the job is not whole, or the site or the person said that they applied |
| Earlier application ended | Something is on record and all of it has ended |
| No application recorded | None of these. Never “Not applied” |

So an ended application beside a doubtful one says “needs review”. An uncertain entry that a
later closing ended says “ended”, although `priorAttempt` still blocks that posting.

`employerHistory` counts the other postings at the same `employerKey`, each once, in the
first group that fits: not confirmed, needs review, open, ended. Example: “Open: 1. Ended:
2.” With none it says “None recorded under this employer name”.

**Order.** This holds for attempts and for events, and for every job at that employer. A status
moves up this table before the record is saved, and down only after it. A summary is saved
before, unless one of its first three counts falls. So a save that stops can leave a warning
too many, never a false “No application recorded”. Before Submit, `submitting` stays last.
Every saving step puts right a text that differs from the records. A wrong or edited text
blocks nothing.

### Versions

- The version alone says which record counts: the JSON in version 1, the rows in version 2. In
  version 1 all code ignores the added tab and columns. Version 2 without them is refused.
- An earlier install and its installer refuse 2, and `2-to-1`, which stands during the way back.
- From slice 3 on, the code opens both versions. Until then it refuses version 2 outside
  tests, and the [compatibility file](../../install/schema-compat.json) says `[1]`.
- A Sheet that is created new starts at version 2 from slice 3 on. It has no `history`
  column and no way back.
- On a migrated Sheet the old column stays, frozen. A later change removes it and version 1.

**Version 1 stays fully supported for now.** Other people can then update their install first
and their Sheet when they choose, and the main branch works after every slice. The cost: tab
definitions, reading, saving, setup, the hook, the compatibility check and the tests know both.
Dropping only its history writers would need a new refusal in every other step.

### Migration

`tapjob-setup` gets one command that updates the Sheet.

**Who starts it.** The person whose Sheet it is, on the writer machine, by saying “update
my Sheet”. The agent shows what will change and waits for a clear yes. No other step starts
it. The first real one also needs [slice 5](#slice-5-one-real-sheet).

**How it runs.** The same command is repeated. Each time it takes a fresh full read, checks
the writer, its epoch and both locks, and returns the next save or says that it is done. It
works in Codex, and in Claude Code through the same hook as every other step.

1. Look, and change nothing. Refuse while an attempt is open, when an entry has a field or
   value that no column can hold, when a job needs more than 500 rows, or when a tab or a column
   already has one of the new names.
2. Take both locks. Write an ownership record in `.tapjob/`: this Sheet's ID, an ID for the new
   tab that is not in use, the places of the three columns, and a digest of each row.
3. In one save, add the tab with that ID and its headings, and insert the three columns after
   the last one with a heading. Inserted columns are new, so they cannot hold anything.
4. Add the events in parts, then the list of every job.
5. Read everything again and check it. Then set `schemaVersion` to 2, alone.
6. Fill the two readable columns, read everything again and release the locks.

**When it stops halfway.** Up to the switch the Sheet is version 1 and works as before. After it,
only the texts can be missing, and any saving step puts them right. Every read in version 2
compares each old cell with the digest in the list:

| A version 1 save changes the JSON | What happens |
| --- | --- |
| Before the check in step 5 | The check fails. The rerun copies the change |
| Between the check and the switch, or any time after | That job is not whole. It is held and the person is asked, whichever session goes on |
| It adds a new job after the check | Its list is blank, so it is held |

**Whose tab it is.** Only the ownership record says so, never a heading. A rerun goes on
when the record is for this Sheet and the tab has the noted ID. With no record it stops.
While the version is 1 the JSON is the record, so the person can then rename the tab and the
columns and start again. The command never clears a row.

**What is copied.** Each entry becomes one current row. An entry with `was` becomes two, the
first with the old outcome. Its old confidence was not kept, so that row says `notKept`.
Only migration writes this word. If the row that replaces it is lost, the job is not whole, and
the old row counts as doubtful until the person has answered. All other confidence values, also
blank and unexpected ones, are copied and count as they do today. `role` stays blank.

**Repeats before the switch.** A rerun first adds a row that is missing, then rows for new
entries, and a replacing row for one that version 1 settled since. If that does not fit, it stops.

**What is checked before the switch.**

- Every job's history from the rows equals the JSON, entry by entry and in order, including
  `was`. So each source, date, outcome and confidence matches one to one.
- `priorAttempt`, `openHistory`, `holders` and the employer reservation give the same for every job.
- Every other cell is unchanged. All is read from the Sheet, never taken from the hook's word.

### What the connected tools cannot promise

**A late save.** A save that was already sent can arrive late. The Sheet has no “only if
unchanged”, and a lock cannot recall it. A late change to history is noticed, as above. A late
change to another cell can still overwrite a newer one, as today. In the way back, a save later
than its wait could be hidden. So both run in a supervised window: update or stop every machine
that uses the Sheet, stop every run, close its thread and wait 15 minutes before step 1. A step's
answer may be saved for ten.

**An old read.** A saving step already refuses a read that does not show its own run's lock.
So it is never older than the run, and an attempt also waits for its own last save to show. If a
tool still gave old Jobs and old history with a new Profile, both versions would miss the latest
entries. Version 2 notices an old read of one tab only when rows were added in between.

### The way back

The person can take a migrated Sheet back to version 1 while every job is whole and its rows
still give exactly its JSON. The tab, its rows and the lists stay. The command takes both locks:

1. Check that. Blank the two readable columns, set `schemaVersion` to `2-to-1` and read it back.
2. Wait 15 minutes, so that no earlier save is still to come. Check again on a fresh read.
3. If it holds, note in the ownership record that 1 is being sent. Then set the version to 1.
4. If it fails and that note is not there, set the version to 2. With the note, or with no record,
   a save of 1 may still be under way: stop for supervised recovery.

While `2-to-1` stands, no install does ordinary work, and any session can only go on with these
steps. So a late save of `2-to-1` stops work and never hides history.

In version 1 both the new and the earlier install work. A second migration keeps every recorded
row and adds the state that version 1 shows then. Steps in between are lost, as in version 1
today: “uncertain”, “applied”, “closed” leaves the first and the last.

Once new history is recorded, the command refuses, and problems are fixed forward. Rolling the
install back then works only to a revision that knows version 2. The guide names the first one.

## Slices

Slice 1 comes first, then 2, then 3. Version 1 works as today after each of them, so the main
branch can be installed at any point. Slices 4 and 5 hold no code.

All five can harm a person's records, so all wait for the owner's approval to merge
(Decision 2). The checks on GitHub do not run the tests. For every code slice, run `npm test`
in full with Node 24 on Windows and put the result in the pull request.

### Slice 1: Read events, and tests that can fail

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Gates:** The change that moves the local lock beside the data folder is merged. It edits the search, setup and status scripts, the shared context and many tests.
- **Risk:** data, shared protocol
- **Touches:** `skills/shared/**`, `practice/**`, `test/**`

The build coordinator checks that merge, then removes the gate in a reviewed pull request.

**Outcome** The shared code reads a version 2 Sheet into the same history as version 1, and
the test stand-ins can show a save or a read going wrong (Decisions 1, 3 and 5).

The slice covers:

- Tabs and headers by version, for every shared reader. The missing-tab refusal in
  `claude-reads.mjs` too: nobody may be told to restore a tab that version 1 never had.
- The loader, the list rule and `postingMatch`.
- The shared function that turns evidence, an answer or an old cell into rows or a cell.
- Both stand-ins. They keep to the asked width and the real grid size, report the real
  column count, and can cut between calls or lose an answer. One Claude Code call stays all
  or nothing.
- Invented fixtures for both versions.

**Verify** Load the same invented history from JSON and from rows, and compare it deeply with
every decision. Cover each `postingMatch` value, chains of three, same-day
application and ending, sorted rows, blank and unexpected confidence, and each fault that
stops the loader. For invented saves of evidence and answers, try every subset of the parts, and
after each one a deleted row, a changed row, a repeat, a late older save and a second answer to
the same question. The job is held unless its rows are exactly the set before or after. A repeat
ends in the set that was meant, also when only the list was saved and `recordedAt` differs. One
answer repairs every job within the size limit, and “still open” then never frees the employer:
include an application of Dec 1, an ending of Dec 2 and that answer on Dec 3. At the limit, the
next save is refused and the hold stays. Cover a blank old cell, a Sheet without that column, a
new job in version 2, `replaces` in another order, and one row landing twice with two times.
Plant a missing event, a wrong value and a range that is too narrow, and show that a test fails
for each. The tests for version 1 pass unchanged, except where a stand-in was too lenient.

### Slice 2: Write events and the readable columns

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 1
- **Risk:** data, shared protocol
- **Touches:** `skills/**`, `practice/**`, `test/**`

It needs the loader and the shared function to start.

**Outcome** Every skill works on version 2 in tests, with the same decisions as on version 1
(Decisions 1, 3 and 5). No real Sheet is version 2 yet.

The slice covers:

- The history writers, the lists, repeats, and the question for a job that is not whole.
- Cells that are saved before new rows, in a step's answer and the guides. Today new rows always
  go first. The Claude Code hook already sends setup's operations ahead of them.
- Site warnings and denials in `evidence`, and in the mark.
- Both texts, worked out in one shared place for every saving step.
- The tab lists of the search, the status, preparing and the rehearsals. The agent
  rehearsal's check reads the JSON cell itself today.
- The guides. The example range `Jobs!A1:W1001` is now too narrow: read as wide as the grid.

**Verify** Run the search, batch, attempt and tracking scenarios on both versions and compare
the decisions. Then cut each kind of save after every part:

- a new job with two events, and new evidence on an existing job, with coverage confirmed before
- an ending that replaces several rows, and a complete save whose answer was lost
- new evidence, and the person's answer, on a job that already misses a row
- one of two rows lost while the replacement of the other lands

No job or employer becomes free, and no text says less than the records. A new session gets it
settled through the person's answer, also for an employer-only job on no list and a job with a
confirmed ending. Repeat an answer that was saved in full, saved in part, and given without a
date the day before. Give an old answer after new evidence: it is refused. Give the same answer
to a new question: it is saved. Do both for a site that warns twice, through each writer of
warnings and with an older warning. Read the status in the middle of each save, and on both sides
of `submitting`. Cover mixed attempts and the same posting listed twice. Run the offline rehearsal.

### Slice 3: Update a Sheet

- **Status:** authorized on Dec 26, 2026
- **Merge:** after testing
- **Depends on:** Slice 1, Slice 2
- **Risk:** migration, data, concurrency
- **Touches:** `skills/tapjob-setup/**`, `skills/shared/**`, `install/**`, `practice/**`, `test/**`, `docs/installation.md`, `docs/user-guide.md`, `docs/troubleshooting.md`

It needs slice 2 because a migrated Sheet must work at once.

**Outcome** An invented Sheet moves to version 2, and new setups start there (Decisions 1,
3 and 5).

**Changes for members** New Sheets have an ApplicationHistory tab and readable columns in
Jobs. An existing Sheet works as before until the person says “update my Sheet”.

The slice covers:

- The [migration](#migration), the [way back](#the-way-back) and their screens.
- Setup. It must not add the empty tab to a version 1 Sheet and call it done. A setup that
  stopped before its version was written may hold old headers, so it writes the new ones
  while no record exists. Binding a second machine accepts both versions.
- The tab's ID in a read from either app. A tool that cannot give or set it makes the command
  refuse before any change.
- Version 2 in the compatibility file, and the supervised window in the guide.
- A mark for a folder that is bound to a copy. Every other step refuses to work there.

**Verify** With invented data and both stand-ins:

- Stop after every save, then finish with a rerun. Repeat with lost answers, and with
  version 1 work between two tries.
- Stop at every step and let another session take over, with a late version 1 change before it,
  between the last check and the switch, and after. No job is freed. A late application is
  copied with its source and date, and “did not apply” leaves it.
- Give it a read that mixes both versions with the same grid size, a changed writer or epoch, a
  job with more than 500 rows, and a lost replacement of a `notKept` row.
- Give it a tab or column of the person's with a new name, also an empty tab with our exact
  headings, one from another Sheet, and a lost ownership record. Add a narrow grid, an open
  attempt and an unfinished setup. Nothing of the person's changes.
- Compare the whole tab row by row through a migration, a way back, version 1 work that settles an
  already replaced entry, and a second migration. No row or site warning is lost.
- Stop the way back at each step, delay either version save, and let another session take over and
  record history where it can. No history is hidden. After one new event the way back refuses.
- Code from before this plan works on the half-copied Sheet. It and its installer refuse 2 and `2-to-1`.

### Slice 4: Rehearse by hand

- **Status:** proposed
- **Merge:** after testing
- **Depends on:** Slice 3
- **Gates:** The owner separately approves a throwaway Sheet with invented data, and then separately a private copy of a real Sheet.
- **Risk:** migration, data

**Outcome** An agent can follow the guide in Codex and in Claude Code, and the migration
passes on a private copy (Decision 4). The real Sheet is untouched.

1. **Invented data.** Write down first what must be seen after each step. In a fresh session,
   say “update my Sheet”, stop once in the middle and finish in a new session. Then run
   status, settle one doubtful application and try the way back, which must refuse. Do this once
   in Codex and once in Claude Code. Somebody compares the Sheet with the list. The agent
   rehearsal is wired up for Claude Code only, so it is no evidence for Codex.
2. **A private copy.** The person makes it, shares it with nobody and gives it a name that does
   not start as a Tapjob Sheet's does. It gets its own marked folder. Take the baseline fresh
   and keep counts, findings and links in private notes. Migrate, repeat, take it back and
   migrate again. The person says whether the tab and the columns read well. Then delete the
   copy and its folder.

**Verify** Every written expectation is met and all migration checks pass. The repository gets
only the revision and whether it passed.

### Slice 5: One real Sheet

- **Status:** proposed
- **Merge:** after testing
- **Depends on:** Slice 4
- **Gates:** The owner separately approves updating the install, and then separately approves changing this Sheet.
- **Risk:** migration, data, concurrency

**Outcome** The real Sheet is version 2, with the same decisions as before (Decision 4).

1. Settle open attempts. Start the [supervised window](#what-the-connected-tools-cannot-promise).
2. Update the install on every machine that reads the Sheet, and check that status works.
3. Take a fresh baseline into private notes, and name a version in Google's version history.
4. The person says “update my Sheet”, sees what will change and agrees.
5. Run the command once more, run status and compare it with the baseline. The window ends here.

If something is wrong, use the way back before any new event is recorded. Do not restore from
Google's version history afterwards: that would drop what was recorded since.

**Verify** All migration checks pass, the second run changes nothing, and status shows the
same counts as before.

## Considered and set aside

- **Keeping the JSON as the record, with the tab as a copy made from it.** Simpler and easier
  to undo. The owner chose the rows as the record (Decision 5).
- **Going back to version 1 by itself when a check fails.** Another session may have recorded
  history since.
- **A mark for “in progress” during the migration.** A late save can still land after the last
  check that lifts it. The digest of the old cell has no such moment.
- **A full way back that rewrites the JSON.** It loses the steps between the first and the last
  outcome, and needs a second migration to be tested as hard as the first.

## Risks

- A late save or an old read. See
  [what the tools cannot promise](#what-the-connected-tools-cannot-promise).
- A deleted or edited row holds that employer until the person answers.
