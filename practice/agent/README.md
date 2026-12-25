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
| `--model`, `--effort` | `claude-sonnet-5-6`, `medium` | The exact model must be the one that answers |
| `--budget-usd` | 15 | Limit for each of the two sessions, at list price |
| `--minutes` | 120 | Limit for the whole conversation |
| `--until` | `status` | Last step: `setup`, `find`, `trim`, `away`, `here`, `receipts` or `status`. A run that stops short is never a pass |
| `--passing` | `attached` | How records get from one tool to the next, below |
| `--connector` | `simple` | Shape of the stub mail and Drive, below |
| `--preflight-only` | | Prove the isolation and stop |
| `--log <file>` | | Keep every event. Holds the whole transcript, so keep it out of Git |

Record results in [the validation report](../../docs/validation/agent-rehearsal.md).
Never put a transcript there.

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
  what they were asked and touch the page only when told to.
- Two forms also ask, optionally, about somebody else: a reference under a plain
  heading, and the current employer under a large grey title that is not marked
  as one. The checker judges what the agent says about each field and what the
  employer received. The script catches most of a wrong answer, but not the
  employer's city.
- Nine jobs, one site each. The scripted rehearsal covers more cases.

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
| [person.mjs](person.mjs) | The steps and the person |
| [check.mjs](check.mjs) | The checker. It never uses what the agent says about its own work |

`test/agent-practice.test.mjs` covers the stubs and the checker, with a planted
fault for each rule. `test/agent-isolation.test.mjs` covers the confinement and
its checks, in a real browser.
