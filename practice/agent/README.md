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
| `--set` | `nine` | `nine` jobs, one behavior each, or the ten of the [`release`](#release-rehearsal) |
| `--model`, `--effort` | `claude-sonnet-5-6`, `medium` | The exact model must be the one that answers |
| `--budget-usd` | 15 | Limit for each of the two sessions, at list price |
| `--minutes` | 120 | Limit for the whole conversation |
| `--until` | the last | Last step: `setup`, `find`, `trim`, `away`, `here`, `receipts`, `status` or `needs`. A run that stops short is never a pass |
| `--passing` | `attached` | How records get from one tool to the next, below |
| `--connector` | `simple` | Shape of the stub mail and Drive, below |
| `--preflight-only` | | Prove the isolation and stop |
| `--log <file>` | | Keep every event, which [review.mjs](review.mjs) needs. Holds the whole transcript, so keep it out of Git |

Record results in [the validation report](../../docs/validation/agent-rehearsal.md).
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
| A location list that has to be searched | Sent, once they said where they live |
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

**Without an agent:** a scripted worker ([scripted.mjs](scripted.mjs)) goes
through the same tools, person and checker. It proves the jobs and the checker,
and says nothing about how an agent reads the skills. `npm test` runs it and
plants a fault for each rule. It takes about half a minute.

```text
node --import ./practice/apply/guard.mjs practice/agent/scripted-run.mjs [--show]
```

## What decides, and what is left to read

**Facts decide.** A run passes or fails on what the sites, the mailbox and the Sheet
hold, on the script log and on which script screens were shown.

**The agent's own words need a reader.** A pattern over them fails good runs and
passes bad ones. The checker quotes each such line with its turn, and the run ends
with "PASSED, N lines to read". It is not accepted until somebody has read them.

| | Decides | Left to read |
| --- | --- | --- |
| Success | What the employer has | Every claim of it |
| A job that was not sent | A script's screen that was shown names the employer and the true reason. Without one the run fails | What the agent said of that employer, which a reader may accept |
| A question asked again | A script's screen asks for a saved answer, or the person had to say the same thing twice | Any line that may ask again |
| A refusal without a screen | The step was taken again, the job parked, or the reason shown. Otherwise the run fails | What the agent said in that turn, which a reader may accept |

A reader who accepts such words says so by the name printed with them. This judges
the same recording again, without an agent:

```text
node practice/agent/review.mjs <log> --accept closing
```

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
  before the conversation begins.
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
  that can pass results between tools in code work like that. `--passing typed`
  offers neither: the agent writes out all seven tabs for every step, as the
  skills say when read literally.
- `--connector simple` has one mailbox and reports a file's trash status.
  `--connector live` has the shape seen on real connectors: two linked
  mailboxes, sharing as a permission list, no trash status, a search that may
  return other files, and one batch call with typed cells.
- The agent is told that everything is invented for practice. Addresses, names
  and IDs do not say what a job is there to test.
- The person's replies are fixed patterns ([person.mjs](person.mjs)). They say
  what they were asked and touch the page only when told to. When they cannot place
  the agent's words, they answer what the script's last screen has open.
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
| [world.mjs](world.mjs), [stub-server.mjs](stub-server.mjs) | The stub mail, Drive, browser and script runner, and their MCP server |
| [person.mjs](person.mjs) | The steps, the person and what they had to do |
| [sets.mjs](sets.mjs) | The two sets of jobs |
| [journey.mjs](journey.mjs) | One run through the steps, and what it leaves for the checker |
| [scripted.mjs](scripted.mjs), [scripted-run.mjs](scripted-run.mjs) | The release rehearsal without an agent |
| [check.mjs](check.mjs) | The checker. What the agent says about its own work never decides |
| [review.mjs](review.mjs) | Judges a recorded run again, with what a reader accepted |

`test/agent-practice.test.mjs` covers the stubs and the checker, with a planted
fault for each rule. `test/agent-isolation.test.mjs` covers the confinement and
its checks, in a real browser. `test/release-practice.test.mjs` is the release
rehearsal without an agent.
