# Install, update and register a machine

The owner prepares each machine for themselves or someone they support. A
member gets their own Windows account, T3 Code project and sign-ins, and never
gets administrative credentials for the repository.

Commands are PowerShell. Replace names in `<angle brackets>`.

## Folders

| Folder | Holds |
| --- | --- |
| Code, such as `C:\Users\<account>\tapjob-code` | The read-only clone. Nothing personal. |
| Data, such as `C:\Users\<account>\Tapjob` | The member's T3 project. Private, never a Git repository. Place it under a parent folder the account can write to. |
| `<data>\.agents\skills\` | Links or copies of `skills\tapjob-*` and `skills\shared`. |
| `<data>\.claude\skills` | Only for Claude Code: one link to `.agents\skills`. |
| `<data>\.tapjob\install.json` | The installed revision, written by the installer. |
| `<data>\resume\` | Copies of attached or temporary résumés, written by setup. |
| `<parent of data>\.tapjob\` | Runtime locks (`locks\`) and setup's pending-Sheet record (`creating\`), written when skills run. For `C:\Users\<account>\Tapjob`, this is `C:\Users\<account>\.tapjob\`. |

The installer writes nothing else in the data folder and nothing in its parent.
Updating or rolling back code never changes personal records. Copies of a data
folder under different parent folders do not share the runtime lock, so keep one
data folder per person per machine and do not run a copy.

## Before the first machine

A deploy key can read the whole repository, including its history and the
owner skill's text. Check that nothing in either is unfit for that person to
read before registering their machine.

## Prepare the machine

1. Create the Windows account for one person.
2. Install T3 Code, Git and Node.js 24.
3. Have the person sign in to ChatGPT and enable the Gmail and Google Drive
   apps. They enter their own passwords. If an app has several accounts linked,
   setup asks which one to use. That one must be linked in Gmail and be the one
   Drive uses.

## Register the machine's key

On the target machine, in the account that will keep the clone:

```powershell
ssh-keygen -t ed25519 -f "$env:USERPROFILE\.ssh\tapjob_ed25519" -C "tapjob:<person>:<device>"
ssh-keygen -lf "$env:USERPROFILE\.ssh\tapjob_ed25519.pub"
```

Press Enter at both passphrase prompts so that updates can run unattended. If
a file by that name exists, stop and keep it. The key can only read one
repository and can be revoked. The private file never leaves this account: do
not send it, copy it or put it in a shared folder.

Read the fingerprint from that screen yourself. Take only the `.pub` file to
your own administrative session and ask the
[`tapjob-keys` skill](../owner/tapjob-keys/SKILL.md) to add it with the label
and that fingerprint. It registers the key without write access and reads it
back.

To use that skill, link or copy `owner\tapjob-keys` into
`.agents\skills\tapjob-keys` of a folder only you use. Never put it in a
member's project. It needs your own `gh auth login` as the repository owner.

## Clone

Check GitHub's host fingerprint against
[GitHub's published list](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints)
when SSH first asks. The `-c` setting stays in this clone only, so no SSH
configuration changes.

```powershell
git clone -c core.sshCommand="ssh -i C:/Users/<account>/.ssh/tapjob_ed25519 -o IdentitiesOnly=yes" git@github.com:octadecimal/tapjob.git C:\Users\<account>\tapjob-code
```

## Install the skills

```powershell
mkdir C:\Users\<account>\Tapjob
node C:\Users\<account>\tapjob-code\install\tapjob-install.mjs install --data C:\Users\<account>\Tapjob --origin git@github.com:octadecimal/tapjob.git --no-sheet
```

Use `--sheet-schema <n>` instead of `--no-sheet` when a Sheet already exists,
with the `schemaVersion` from its Profile tab (`1` or `2`). Brand-new Sheets
start at schema version `2`; existing version `1` Sheets stay at `1` until the
person explicitly asks to update them. The installer refuses `2-to-1` (a way
back in progress) and unknown versions. It links the folders
and falls back to copies if linking fails. `--copy` asks for copies. It never
replaces a skill it did not install.

Then open the data folder as a persistent project in T3 Code, start a new
thread and check that the `tapjob-` skills are offered and `tapjob-keys` is
not. Codex also reads skills from parent folders and `~\.agents\skills`, so
keep owner skills out of those in a member account.
[Codex skill discovery](https://learn.chatgpt.com/docs/build-skills) has the
details.

## Claude Code

Tapjob also runs in Claude Code. Add `--claude-code` to the `install` command. For a
project that already has Tapjob, stop its runs and install again:

```powershell
node C:\Users\<account>\tapjob-code\install\tapjob-install.mjs install --data C:\Users\<account>\Tapjob --origin git@github.com:octadecimal/tapjob.git --sheet-schema <n> --idle --claude-code
```

Updates and rollbacks keep it. `verify` says `"claudeCode": true` when the link is in
place. If the folder has its own `.claude\skills`, the installer stops: move it first.

1. Have the person sign in to Claude with a claude.ai account, and connect **Gmail**,
   **Google Drive** and **Google Sheets** in its settings, under Connectors. All
   three must use the same Google account. Claude shows no account to Tapjob, so setup asks for its
   address and checks it against the owner of the new Sheet.
2. Open the data folder itself in Claude Code, not a folder above or inside it, and trust it
   when asked. Without that, the hook below does not run.
3. Start a new session and check that the `tapjob-` skills are offered. Then say
   “set up Tapjob”.

**The hook.** While a Tapjob skill is in use, Claude Code runs
`skills\shared\keep-read.mjs` before and after each read or write of a Google Sheet,
and before and after Drive is asked about a file. For the Sheet of this project it saves what
was read in `.tapjob\reads\`, so the rows go straight to the Tapjob scripts and stay out
of the conversation and its log. What a script wants saved goes the same way back: the
script leaves it there, and the hook puts it into the write, once. A run goes on only once
the Sheet shows it. Such a file is deleted when it was used, and leftovers go within a
day. A short note of each call, without rows, stays there for a day. With several Tapjob
skills in use the hook runs once for each and still acts once. It opens no connection, allows nothing by itself, and leaves every
other tool and Sheet alone. Where Claude Code asks before a write, it shows what is
written. Where hooks are turned off, Tapjob stops and says so.

**Permissions.** Claude Code asks before it uses a tool. The person can allow the
tools in [this list](../skills/shared/connected-tools-claude.md) and `node` for this
project. Never allow the tools that share, copy, move or delete files, or that send,
draft, label or delete mail: Tapjob uses none of them there.

**Finding jobs.** One script, `tapjob-find\scripts\lists.mjs`, reads public lists of open
jobs from Greenhouse, Lever, Ashby, Workable and Recruitee, without a key or anything
about the person. Where the app keeps scripts off the web, the agent reads the same
addresses with its own page reader.

What differs from Codex: application emails are off, because Claude cannot show which
account would send them, and a mail search that finds nothing is never taken as proof.

## Shared computer

Keep the key and clone in the installing account. Never give the member either.
For a member in another Windows account, run the installer as the installing
account from an elevated PowerShell, pointed at the member's data folder, with
`--copy`:

```powershell
node C:\Users\<owner>\tapjob-code\install\tapjob-install.mjs install --data C:\Users\<member>\Tapjob --origin git@github.com:octadecimal/tapjob.git --no-sheet --copy
```

After the installing account updates or rolls back, refresh each other
project while it is idle. State that member's own schema, read from the
`schemaVersion` in their Sheet's Profile tab. Do not reuse `--no-sheet` from the
first install: it skips the compatibility check.

```powershell
node C:\Users\<owner>\tapjob-code\install\tapjob-install.mjs install --data C:\Users\<member>\Tapjob --origin git@github.com:octadecimal/tapjob.git --sheet-schema <n> --copy --idle
```

Use `--no-sheet` instead of `--sheet-schema <n>` only while that member has no
Sheet, or [setup is unfinished](#while-setup-is-unfinished). Once a project has
stated a schema, the installer refuses `--no-sheet` for it.

## Check

```powershell
node C:\Users\<account>\tapjob-code\install\tapjob-install.mjs verify --data C:\Users\<account>\Tapjob
```

It confirms the checkout is clean and the installed skills match the installed
revision.

## Update

Stop every Tapjob run first. `--idle` is your statement that you did; the
installer cannot see running threads.

```powershell
node C:\Users\<account>\tapjob-code\install\tapjob-install.mjs update --data C:\Users\<account>\Tapjob --sheet-schema <n> --idle
```

The update checks the origin, that the branch tracks it, and a clean checkout, refuses a revision that does
not support the Sheet's schema, fast-forwards and switches the skills as one
set. If a step fails after the checkout moved, it restores the previous commit
and skills and says so. Start a new thread afterward.

### While setup is unfinished

An interrupted setup may have made a Sheet whose Profile tab has no
`schemaVersion` yet. Look at the tab first. If it has none, stop setup and use
`--no-sheet --idle`. The unfinished setup in `.tapjob\setup.json` or
`.tapjob\binding.json` is kept, and a new thread continues it. As soon as Profile
has a `schemaVersion`, state that instead.

## Roll back

Choose an earlier commit or tag that you know worked. `update` reports the
`previous` revision.

```powershell
node C:\Users\<account>\tapjob-code\install\tapjob-install.mjs rollback --data C:\Users\<account>\Tapjob --to <commit-or-tag> --sheet-schema <n> --idle
```

The next `update` moves forward again. Rollback changes code only. It never
rolls back the Sheet or local proof. Once a Sheet is at schema version `2` and
has recorded new history, rollback works only to a revision that supports schema
version `2` (the first version-2-capable revision is the commit that opened
`install/schema-compat.json` to `[1, 2]`).

## Updating a Sheet (supervised window)

Existing version `1` Sheets keep working after an install update; nothing starts
or suggests a Sheet update on its own. When the person is ready to move a
version `1` Sheet to version `2` (or to take a migrated Sheet back to version
`1` before any new version `2` event), run it in a **supervised window**:

1. Settle any open application attempts (`check my receipts`).
2. Update or stop every machine that uses the Sheet, stop every Tapjob run,
   close every Tapjob thread, and wait **15 minutes** so no earlier save is
   still in flight.
3. On the writer machine, have the person say **“update my Sheet”**, read the
   summary screen, and confirm.
4. Once done, check **“what's my status?”**. When updating the install later,
   pass `--sheet-schema 2`.

### Testing on a private copy

To rehearse a Sheet update on a private copy without risking regular Tapjob
actions against it, put the copy in its own separate data folder and add
`"copy": true` to that folder's `.tapjob\binding.json`. In a copy-marked
folder, only the Sheet update / way-back command (`tapjob-setup`'s
`scripts\migrate.mjs`) runs; every other Tapjob skill refuses to read or write
there. Delete the copy and its folder when the rehearsal is done.

## If something stops

- **A switch was interrupted.** Run `install` again with `--idle`.
- **A folder was not installed by Tapjob or was edited.** Move it somewhere
  safe, then run `install` again.
- **The checkout is not clean.** Find out what changed before removing it.
  Member machines should never edit the code.

## Remove a machine

Ask `tapjob-keys` to revoke that device. It stops future updates and leaves the
installed copy and personal data where they are.
