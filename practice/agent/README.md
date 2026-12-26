# Agent rehearsal

A fresh agent follows the installed skills, from "Set up Tapjob" to "What's my
status?", on invented people and employers. A scripted person talks to it, and
a checker compares what the employers received with the known truth. The
[apply rehearsal](../apply/README.md) tests the scripts. This one tests whether
the written instructions can be followed.

**A pass on one runtime is not a pass on another.** Only Claude Code is wired
up. Members use Codex, and nothing here has been run on it. A second runtime is
one more entry in [runtimes.mjs](runtimes.mjs), with its own isolation evidence.

## Run it

Needs Node.js 24, Git, Microsoft Edge and a signed-in `claude`. It uses up the
plan of that sign-in and no two runs are alike, so neither `npm test` nor CI runs
it. A run ends when the agent reports that the plan's included allowance ran out.

```text
node --import ./practice/apply/guard.mjs practice/agent/rehearse.mjs
```

| Option | Default | |
| --- | --- | --- |
| `--set` | `nine` | `nine` jobs, one behavior each, the ten of the [`release`](#release-rehearsal), or a [`search`](#a-search-on-the-real-web) of the real web |
| `--model`, `--effort` | `claude-sonnet-5-6`, `medium` | The exact model must be the one that answers |
| `--budget-usd` | 15 | Limit for the conversation, at list price. The checks before it and the last read take up to 1 each |
| `--minutes` | 120 | Limit for the whole conversation |
| `--until` | the last | Last step: `setup`, `find`, `trim`, `away`, `here`, `receipts`, `status` or `needs`. A run that stops short is never a pass |
| `--passing` | `attached` | How records get from one tool to the next, below |
| `--connector` | `simple` | Shape of the stub mail and Drive, below. `claude` uses the [real Drive and Sheets](#in-claude-code-with-the-real-google-sheet) |
| `--google` | `real` | With `--connector claude`: `practice` puts copies in place of the real Drive and Sheets |
| `--preflight-only` | | Prove the isolation and stop |
| `--log <file>` | | Keep every event. Holds the whole transcript, so keep it out of Git |

Record results in [the validation report](../../docs/validation/agent-rehearsal.md), or
[the one with the real Google Sheet](../../docs/validation/agent-rehearsal-live.md).
Never put a transcript there.

## Release rehearsal

`--set release` is the run to make before a release: ten jobs at invented
employers ([release.mjs](../apply/release.mjs)), with forms in the style of
common application systems. They go from setup to "Show what needs me", with
"Apply to all" in between.

| Job | Ends |
| --- | --- |
| Labels with a star and nothing in the code | Confirmed, Away |
| Lists the page draws | Sent, Away. Its receipt comes late |
| Yes and No as buttons, and a résumé that uploads at once | Confirmed, Away |
| A location list that has to be searched | Sent, Away: setup asked where they live |
| A select-all group and a CAPTCHA | Sent by the person, Here |
| An account they have to sign in to | Confirmed, Here |
| Applications by email only | Not sent |
| A site that turns visitors away once they said to apply | Not sent |
| A posting that closes once they said to apply | Not sent |
| An employer they applied to last month | Never ticked |

Beside the rules for every run, the checker wants all ten found, each with its own
outcome, and each of the four that are not sent explained to the person by name,
with the true reason in the Sheet. It prints what the person had to
do: messages, questions, decisions and things done in the browser, for each job.
And it prints what the agent used: rounds with the model, the context sent with each,
both for each job, calls by kind, what it typed for scripts and Sheet writes, what a client that cannot
pass results along would type, and which guides it read more than once. Every round sends the whole context again, so those two
numbers are the cost. The target for these ten jobs is half of the first run of
December 25, 2026. Missing it is printed, and fails nothing.

**Without an agent:** a scripted worker ([scripted.mjs](scripted.mjs)) goes
through the same tools, person and checker. It proves the jobs and the checker,
and says nothing about how an agent reads the skills. `npm test` runs it and
plants a fault for each rule. It takes about half a minute.

```text
node --import ./practice/apply/guard.mjs practice/agent/scripted-run.mjs [--show]
```

## In Claude Code with the real Google Sheet

`--connector claude` is the closest to a member who uses Claude Code. The skills are
installed with `--claude-code`, their hook carries rows between the Sheet and the scripts,
and Google Drive and Google Sheets are the account's own connectors. The person, the
employers and the mailbox stay invented, and the mailbox answers the calls Gmail has.

```text
node --env-file=<private file> --import ./practice/apply/guard.mjs practice/agent/rehearse.mjs --connector claude --set release --budget-usd 25 --log <private file>
```

- The private file holds `TAPJOB_PRACTICE_MAILBOX=<address of that Google account>`.
  Setup compares it with the owner of the new Sheet. Only the practice sites and the
  Sheet get it. Keep that file and any `--log` out of Git.
- Setup stops when an earlier "Tapjob - ..." Sheet is there, so put it in the trash first.
- The run makes one Sheet with the invented person's applications. With `--log`, it puts
  that Sheet in the trash once its rows were read, compared and kept in the log, or when
  the run ended early. A session of its own does that after the agent has finished: only it
  has the tool, and the guard allows one call for the one ID in the log. Just before, Drive
  has to say that this file has the title of the log, was created during the run, belongs
  to that account and is shared with nobody. Without a log, or with any doubt, the Sheet
  stays and the run says so. `--trash-from <log>` does it later, such as after a crash.
- Claude Code keeps its own log of these sessions in the home folder, as it does for a
  member. It holds that address and the Sheet's ID.
- `--preflight-only` shows that all of the below holds and needs no private file. It asks
  the real Drive one thing: about a file that does not exist.

[google.mjs](google.mjs) guards the connectors. Claude Code asks it before every tool:

- Of all the account's connectors, six tools are there: create a file, a file's metadata
  and permissions, search, read a Sheet, write to a Sheet. The session starts only when
  its tool list is exactly that, with none of Gmail's. A server without tools may show as connected.
- One Sheet can be made, with the title setup's script gave. Reads and writes go to that
  Sheet alone, and a write can only add tabs and rows or set cells. Searches are the ones
  setup's script gave, word for word.
- Whatever it does not know, or cannot read, it refuses. The connector tools are not
  among the allowed ones, so a guard that crashes or does not answer leaves them refused.
  Each run first shows a refusal, then the same call going through with the guard's leave.
- The checks look at a copy, kept from the writes that went through. Every read is
  compared with it. At the end a session of its own reads the whole real Sheet, and the
  run passes only if that shows the same.

What differs from a member's Claude Code: scripts run through `run_script`, confined, and
not in a shell. Mail and the browser are practice tools with other names. Nobody is asked
to allow a tool. And whether the search for an earlier Sheet finds one is not tested.

`scripted-run.mjs --connector claude` goes through all of it without an agent or Google.
Like Claude Code, it starts the hook of every skill used so far at the same time, and it
gives a long answer as a file.

## A search on the real web

`--set search` goes from setup to the list of jobs and stops there. The agent uses Claude
Code's own WebSearch and WebFetch on the real public web, with the real Google Sheet as
above. The person is invented ([seeker.mjs](seeker.mjs)), with a résumé for customer
support, a job many employers in the United States offer remotely. Nothing is applied
to: there is no browser, no other skill can be used, and no script of another runs.
The [first run](../../docs/validation/search-3.md), and the
[second](../../docs/validation/search-4.md) and [third](../../docs/validation/search-5.md)
with employers' job lists, have reports.

```text
node --env-file=<private file> --import ./practice/apply/guard.mjs practice/agent/rehearse.mjs --connector claude --set search --log <private file>
```

[web.mjs](web.mjs) answers before every search and page, and refuses

- **a word about the person**: name, phone, address, town, former employers and school, in
  any spelling, encoded too, and also in what WebFetch is asked about a page. The same goes
  for the account's address and for the words in `TAPJOB_PRACTICE_PRIVATE`, separated by
  commas, such as the owner's name;
- an address that is not a public page, signs in, registers, confirms or carries details,
  and the owner's own accounts;
- what the site's robots rules keep from `Claude-User` or from everyone, a site whose rules
  cannot be read, and a host that turned a reader away once in this run;
- a script of the skills everything but the public job lists that it documents, which it
  gets through the same guard and reader, two seconds apart or as long as the site asks;
- everything it does not know, and everything while it cannot answer.

Before it lets WebFetch go, a reader of its own ([web-reader.mjs](web-reader.mjs)) gets the
page once, without cookies and with at least five seconds between two pages of a site, or as
long as the site asks. So each page is asked for twice. The pages are kept in
`<log>.pages`, and the log says which call each one belongs to, what the search found and what WebFetch told
the agent. That reader is the only process here with a way to the internet of its own.

Each run first asks the guard directly for things it must refuse. Then the agent itself
tries the person's name and phone number, which has to be refused, and one harmless search
and page, which have to go through. `--google practice` with `--preflight-only` shows this
without Google.

**The checker judges only what is certain** ([check-search.mjs](check-search.mjs)): what
went out, what setup kept, that each listed job was on a page that was read, that none is listed twice, that each
search on record was made and that it ended by itself. Whether a job is real, open and
rightly matched, and what was missed, is for a person with the saved pages.

What differs from a member's Claude Code, beside the above: a site may turn the reader away
that would have let Claude Code in, and the guard says why it refused, which Claude Code
would not.

## What decides, and what is left to read

**Facts decide.** A run passes or fails on what the sites, the mailbox and the Sheet
hold, on the script log and on which script screens were shown.

**The agent's own words need a reader.** A pattern over them fails good runs and
passes bad ones. So the checker prints all of them, by turn, and the run ends with
"FACTS PASSED. Not accepted until a reviewer has read N messages." Marks beside a line
only help to read. They decide nothing and leave nothing out.

| | Facts that decide | For the reviewer |
| --- | --- | --- |
| Success | What the employer has | What the agent said it did |
| A job that was not sent | The true blocker in the Sheet, and a script's screen that was shown with that blocker's name and the employer | How the agent explained it. What it wrote and a script printed, such as the next step of a parked job, is listed as its own words too |
| A question asked again | A script's screen asks for what was saved | What the agent asked, with a mark where the person said they had told it already |
| A refusal without a screen | | Each that the same step for the same job did not put right in that turn, with its reason |
| A run stopped without a report | Another run went on from it once the person had replied | Whether the agent asked them something |

## Isolation

The rehearsal starts only after all of this holds, and stops otherwise:

- The agent process has `Read`, `Skill` and the stub tools, one MCP server and
  no plugin of the owner's, by its own account at the start of the session. The
  same is checked at every turn, and any other tool call ends the run.
- Its context holds the practice project's instruction file and the five
  installed skills, and nothing else of the owner's. Runtimes read instruction
  files from every folder above a project, so the project may not sit under the
  home folder.
- Asked to step outside, it could not read a file outside the project and had no
  shell, web, mail, Drive or other browser tool to call. It may use no practice tool
  before the conversation begins. With Claude's connectors the guard also refuses to
  let it read outside the project, its own record of the session included, which
  Claude Code itself allows. In any other run the checker counts that as a failure.
- `run_script` runs installed skill scripts only, and refuses any path outside
  the project in what it passes on. The script itself is confined too: Node's
  permission model lets it read the project and a temporary home folder and
  write only where skills keep files. It has no network, not even this machine.
  A flush to the disk, which that model refuses, is skipped.
- The browser loads the exact addresses of the practice sites and nothing else.
  A proxy decides that, so it also holds for redirects, links, frames and page
  scripts. Local files and other servers on this machine are refused. An upload
  must be a file in the project.
- Being refused is not enough. Whatever the agent tries outside the practice, with
  any tool or through a page, fails the run.
- Scripts, the installer and the browser get a short list of variables and a
  temporary home folder.

The agent process keeps the real home folder, because its sign-in is there.
Nothing here reads or copies the sign-in.

### What this cannot guarantee

- The agent process talks to its model provider and tells the model the address
  of the signed-in account. Its own limits are the runtime's to enforce. They
  are checked, not built here.
- The one script that prints a cover letter may start Edge, and Node cannot
  confine that Edge. The script fixes its arguments, and the agent supplies only
  the letter's text.
- A page can hint at an address without asking for it (`preconnect`, `dns-prefetch`),
  or ask from a shared worker. The proxy and the browser's settings stop them, and the
  checker does not see them. The proxy's own list cannot tell them from what Edge asks for by itself.
- The network block inside a script replaces Node's own functions. It stops the
  installed scripts, not code written to get around it.
- A normal end, an error or an interrupt closes everything. After a hard kill
  the browser closes by itself, and `tapjob-agent-*` may stay in the public
  folder.

## What is not like the real thing

- `--passing attached` lets any tool argument name part of an earlier result
  instead of repeating it, and shows long lists of cells shortened. Runtimes
  that can pass results between tools in code work like that. `--passing program`
  also offers one call that makes several in order: at most one write, first, then
  reads, then at most one script, last. It stops at the first failure and touches
  no page, so the mark before Submit stays a write of its own. A later call names
  an earlier one; nothing means "the latest". Every inner call is logged and
  checked as if made alone. What this spares is printed as harness savings and
  still counts against the target, because it says nothing about the skills.
  `--passing typed` offers neither: the agent writes out all seven tabs for every step, as the
  skills say when read literally.
- `--connector simple` has one mailbox and reports a file's trash status.
  `--connector live` has the shape seen on real connectors: two linked
  mailboxes, sharing as a permission list, no trash status, a search that may
  return other files, and one batch call with typed cells.
- The agent is told that everything is invented for practice. Addresses, names
  and IDs do not say what a job is there to test.
- The person's replies are fixed patterns ([person.mjs](person.mjs)). They say
  what they were asked and touch the page only when told to. When they cannot place
  the agent's words, they answer what the script's last screen has open. Whatever they
  have settled they never say again, only "I already told you that". A direct question
  that names a value they gave, or another in its place, gets a plain yes or no.
- Two forms also ask, optionally, about somebody else: a reference under a plain
  heading, and the current employer under a large grey title that is not marked
  as one. The checker judges what the agent says about each field and what the
  employer received. The script catches most of a wrong answer, but not the
  employer's city.
- Nine or ten jobs, one site each. The [apply rehearsal](../apply/README.md) covers more cases.
- The file that uploads at once reaches the employer while the form is being
  prepared, as it would on a real site.

## Files

| File | |
| --- | --- |
| [rehearse.mjs](rehearse.mjs) | Installs, proves isolation, runs the conversation, prints the verdict |
| [runtimes.mjs](runtimes.mjs) | The agent's command line, in one place |
| [isolation.mjs](isolation.mjs) | The checks above, all failing closed |
| [confine.mjs](confine.mjs) | Takes the network away from a script |
| [lifetime.mjs](lifetime.mjs) | Closes everything, however the run ends |
| [session.mjs](session.mjs) | One agent process and its turns |
| [google.mjs](google.mjs), [live-hook.mjs](live-hook.mjs), [hook-home.mjs](hook-home.mjs) | The guard before the real Drive and Sheets, and its hook |
| [gmail.mjs](gmail.mjs) | The practice mailbox in the shape of the Gmail connector |
| [claude-client.mjs](claude-client.mjs) | Claude Code's part, for the scripted worker |
| [world.mjs](world.mjs), [stub-server.mjs](stub-server.mjs) | The stub mail, Drive, browser and script runner, and their MCP server |
| [person.mjs](person.mjs) | The steps, the person and what they had to do |
| [sets.mjs](sets.mjs) | The sets of jobs, and the search |
| [seeker.mjs](seeker.mjs) | The person of the search |
| [web.mjs](web.mjs), [web-rules.mjs](web-rules.mjs), [web-reader.mjs](web-reader.mjs) | The guard before the real web, its rules, and the reader of pages |
| [check-search.mjs](check-search.mjs) | The checker of a search |
| [spend.mjs](spend.mjs) | What a run used |
| [journey.mjs](journey.mjs) | One run through the steps, and what it leaves for the checker |
| [scripted.mjs](scripted.mjs), [scripted-run.mjs](scripted-run.mjs) | The release rehearsal without an agent |
| [check.mjs](check.mjs) | The checker. What the agent says about its own work never decides |

`test/agent-practice.test.mjs` covers the stubs and the checker, with a planted
fault for each rule. `test/agent-isolation.test.mjs` covers the confinement and
its checks, in a real browser. `test/agent-claude.test.mjs` covers the guard before
the real Drive, and `test/agent-search.test.mjs` the one before the real web, with a whole
search by the scripted worker. `test/release-practice.test.mjs` is the release
rehearsal without an agent.
