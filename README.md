# Tapjob

Tapjob is a set of skills for an AI agent. The agent finds open jobs, applies to
many of them in one go and keeps track of what happened. You talk to it in plain
words, in Codex (in T3 Code) or in Claude Code. There is no separate app or
website.

Everything Tapjob records goes in a private Google Sheet in your own Google
account.

## What it does

| You say | Tapjob |
| --- | --- |
| “set up Tapjob” | Creates your private Sheet, reads your résumé and saves the answers that application forms ask for. |
| “find jobs” | Searches public job pages and your job alert emails, checks that each job is still open on the employer's own page, and shows you a numbered list. |
| “remove 4, 9” | Takes jobs off the list. You decide what stays. |
| “apply to all” | Fills and submits an application for every ticked job on the list, one after another. |
| “finish the rest” | Asks you the questions it could not answer, then walks you through the sites that need you. |
| “check my receipts” | Looks in your mail for confirmations of the applications it sent. |
| “what's my status?” | Shows where every application stands. Changes nothing. |

## How it works

1. **Set up once.** You answer eleven questions and confirm what Tapjob may do
   for you.
2. **Find and trim.** Tapjob collects a wide list. You remove what you do not
   want.
3. **Apply.** You say “apply to all” and choose **Away** or **Here**. Tapjob
   works through the list. It sets aside every job that needs you: a question it
   has no answer for, a sign-in, a new account or a CAPTCHA.
4. **Finish and check.** You answer each open question once, handle the sites
   that need you, and Tapjob looks for receipts.

Five skills do this work: `tapjob-setup`, `tapjob-find`, `tapjob-apply`,
`tapjob-track` and `tapjob-status`. They live in [skills/](skills/).

## Know this first

- **“Apply to all” submits every ticked job without asking about each one.**
  Trim the list before you approve it.
- **Some sites receive your details while a form is being filled**, before
  anything is submitted.
- **Real submissions are not proven yet.** Complete submissions have been tested
  on practice sites only. On real employer sites Tapjob has filled forms without
  sending them. A real résumé upload and a real submission are still to be shown.

So start with two or three jobs. The
[user guide](docs/user-guide.md#start-with-two-or-three-jobs) says how.

## Start

1. Whoever looks after Tapjob for you installs it on your computer. See
   [installation](docs/installation.md).
2. Open your Tapjob folder in T3 Code or Claude Code and start a new thread.
3. Say “set up Tapjob”.
4. Read the [user guide](docs/user-guide.md).

## Documentation

| Page | For |
| --- | --- |
| [User guide](docs/user-guide.md) | Everyone who uses Tapjob: what to say, what to expect and what stays private. |
| [Troubleshooting](docs/troubleshooting.md) | What to do when something stops. |
| [Installation](docs/installation.md) | Whoever installs, updates or removes Tapjob on a machine. |
| [Design record](docs/tapjob-design.md) | The decisions behind Tapjob. |
| [Planning index](docs/plans.md) | Plans, trials and their results. |
| [Contributor instructions](AGENTS.md) | Anyone changing this repository. |

## The earlier web app

The earlier web app is preserved on [snapshot/web-app-2026-12-23](https://github.com/octadecimal/tapjob/tree/snapshot/web-app-2026-12-23).
The server still runs that snapshot. Deployments from `master` have ended.
The snapshot branch also contains the server setup files.
