# Connected tools in Claude Code

What Claude's Google Drive, Google Sheets and Gmail connectors offered on Dec 25,
2026, matched to the [operations](operations.md). Where this page and another
differ, this one holds in Claude Code. It replaces the page for Codex: do not read
that one. A tool that is missing, or that answers differently, is a missing
capability: stop.

All three must be connected to the same Google account, and the tools never say
which. The person names it once, in setup. After that the Sheet's owner stands for
it, so never send `accounts`.

| Operation | Tool | Notes |
| --- | --- | --- |
| Read account metadata | None | Leave `accountMetadata` out of `capabilities`, and never look for the address yourself |
| Read file metadata | Drive `get_file_metadata` with `includeRichMetadata`, and `get_file_permissions` | FILE |
| Search files by title | Drive `search_files` | Its title field is `title`. Give each file's `id`, `title`, `owner` and `trashed` as answered. `{}` is an answer without files: write `"files": []` |
| Create a Sheet | Drive `create_file` | `title` and `contentMimeType` `application/vnd.google-apps.spreadsheet`, nothing else |
| Read every tab | Sheets `get_spreadsheet` | READ, [below](#one-message-for-each-turn) |
| Add a tab, insert columns, append rows, update cells | Sheets `update_spreadsheet` | SAVE. All of one call is saved, or nothing |
| Search and read mail | Gmail `search_threads`, `get_thread`, `get_message` | See [mail](#mail) |

Never use `update_values`, `append_values` or `get_values`.

## One message for each turn

Everything so far is sent again with every message, so make few messages with many
calls. Claude Code makes the calls of one message in the order you write them. The
scripts take what a hook of these skills kept, so these calls need nothing you must
see first:

| Name | Call |
| --- | --- |
| SAVE | `update_spreadsheet` with the `spreadsheetId` and `"requests": [{"updateCells": {"fields": "tapjob:save"}}]`. The hook puts there what the last script wants saved. SAVE AGAIN is the same with `tapjob:save:again`, only when a script asks for it |
| FILE | `get_file_metadata` with `includeRichMetadata` true, and `get_file_permissions`. Then the script takes `"file": "latest"` |
| READ | `get_spreadsheet` with the `spreadsheetId` alone: every tab, whole. Then the script takes `"read": "latest"` |

A step is SAVE where the last answer has `save`, FILE where the step asks for
`accounts` and `file`, READ, then the script, all in one message. Where you know what
the next step takes, go on in the same message:

| When | One message |
| --- | --- |
| A setup reply | FILE, READ, `setup.mjs`, SAVE, and the same once more with the same input and the `runId` |
| Updating a Sheet | FILE, READ, `migrate.mjs`, SAVE, and repeat with the same `runId` until `ask`, `done` or `blocked` |
| Find | FILE, READ, `lock` or `plan`, SAVE, FILE, READ, `verify` with `"writes": "latest"` |
| The end of a search | FILE, READ, `unlock`, SAVE, FILE, READ, `report` |
| Starting | FILE, READ, `start`, SAVE |
| The next job | The page, `inspect.js`, and `guard`, `lists` and `inspect`. Later rounds: all `actions`, then `inspect` |
| `prepared` | First your words to the person: each `report` line and a link to `reportFile`. Then SAVE, FILE, READ, `begin`, SAVE, READ, `record`, SAVE, then release and read the form |
| Before the action | READ, `dispatch`, and nothing after it. **Act only in the next message, once you saw it answer `act`** |
| After the action | READ, `finish`, SAVE, READ, `next` with `closes`, SAVE |
| `park` or `block` | READ, `park`, SAVE, READ, `next`, SAVE |
| Mail was searched | READ, `reconcile`, SAVE, READ, `reconciled` |
| Ending a run | READ, `stop`, SAVE, READ, `stopped` |
| The Sheet cannot be read, or a SAVE never arrives | `stopped` with `"unread": true`, or the `unlock` of a search, without `read` |

- Read the answers in order. After a refusal, or a SAVE that failed, the calls behind it
  change nothing: SAVE says that nothing was written, and the steps refuse too. Do what
  the **first** refusal says, and never act on a page then.
- No step of a run goes on until the Sheet shows its last SAVE. The refusal says what to
  do: SAVE AGAIN, wait, or run a step again. Do that, then FILE, READ and the step. After
  any refusal a step takes the file too. `status`, `check` and `report` always answer, and
  another session or run never sends that save.
- A `note` in an answer says what did not arrive, and what to do or to tell the person.
- After the conversation was compacted, go on as before: `"latest"` stands for the rows, the
  file and what was saved, and a step sent without its `runId` names that of this session.
  Never look for them, or for any other lost detail, in files of Claude Code such as its
  record of this session: ask [the script](steps.md#using-few-rounds) again.
- Everything else waits for the answer it needs. Never guess an ID or a form.
- Each SAVE, FILE and READ is used once, within ten minutes, by this session. SAVE AGAIN
  does not make a save younger. A write makes an earlier READ void. A step always takes a
  new one, also where a guide lets one reading serve twice.
- Send `root`, the full path of this data project, with every script. Setup and
  preparing call it `project`. Leave out `accounts`, `tabs`, `tabNames`, `sheetId` and
  `binding`.

## The file

Until setup has bound the Sheet, Drive's answers are shown too. Where setup asks for
`file` in `resend`, send `"latest"` again without new calls. No searches are needed:
`trashed` is plain, and a Sheet in the trash cannot be read ("Permission denied for
document"); then send `file`, and the script says it. If an answer of Drive is shown and
not kept, copy `id`, `title`, `owner`, `trashed`, `visibility` and the whole list of
`permissions` into `file` as answered.

## The rows

The rows never pass through you, neither read nor written. So you cannot compare a form
with the Answers tab. Use `sameAs` only for an answer whose `answerId` and words a
script or the person gave you in this conversation, and else leave it out: the script
then asks. Never read the tab another way for it, and never open `.tapjob/reads/`.

**If a read answers with tabs or rows and not with "Kept", the hook is not running.**
Use none of it. Tell the person to open a new Claude Code session in this project, and
stop. Never type rows or cells, in an input or a write.

`save` in an answer stands for `before`, `appends`, `updates`, `rows`, `update`, `writes` or
`ops` in the guides. If SAVE fails, or you cannot tell, READ and run the next step: it
looks for the save in the Sheet and says what to do. Setup's `createSheet` is the one
operation you make yourself. `interpretsInput` is `false`.

## Mail

- Every search a script gives names the person's address, in `deliveredto:` or, for
  mail they sent, in `from:`. Run it word for word, never without that part. For job
  alerts, take `alerts` from what `tapjob-find`'s `searches` returns for
  `{"root": "<full path of the data project folder>", "employers": [], "from": null}`.
- The connector never says whose mailbox it searches. When `searches` returns
  `mailbox`, or a step names it as missing, first make its first search with
  `THREAD_VIEW_IDS_ONLY` and a `pageSize` of 1, and the second only if that finds none.
  These two alone may be so wide. Never open or show what they find. Send
  with `tapjob-track`'s `reconcile`, `tapjob-find`'s `plan` or `tapjob-apply`'s `verify`
  `"mailbox": {"query": "<the last one made>", "found": true}`, `false` when neither
  found any, or `"failed": true` in place of `found`.
- Found: it is their mailbox, and for 15 minutes a search that finds nothing counts.
- Not found or failed: a search that finds nothing proves nothing. Say that nothing
  was found, never that nothing arrived, and ask the person. In `tapjob-track`, ask
  whether a confirmation came: their words go in `noConfirmation`, or as `noMail`
  beside the `statement` of a `notSubmitted`. In `tapjob-find`, ask whether they
  applied anywhere they have not told you about: their words go in `history.mail` as
  `noMail`, with every `plan` of this run. Alert mail then counts only if some was found.
- No message says whose account it is from: leave its `account` out. It counts as theirs
  once the mailbox was found to be.
- A search is complete only when `nextPageToken` was followed to the end. Use the
  smallest `view` that serves: `THREAD_VIEW_IDS_ONLY` to see whether there is any,
  `THREAD_VIEW_METADATA_ONLY` for senders and dates. Open only messages a guide lets you read.
- Email applications are off, since the sending account cannot be checked. Setup does not
  offer that permission here. One saved elsewhere stays saved and has no effect here.
