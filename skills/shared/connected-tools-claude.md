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
| Read file metadata | Drive `get_file_metadata` with `includeRichMetadata`, and `get_file_permissions` | See [the file](#the-file) |
| Search files by title | Drive `search_files` | Its title field is `title`. Give each file's `id`, `title`, `owner` and `trashed` as answered. `{}` is an answer without files: write `"files": []` |
| Create a Sheet | Drive `create_file` | `title` and `contentMimeType` `application/vnd.google-apps.spreadsheet`, nothing else |
| Read every tab | Sheets `get_spreadsheet` | Only as in [reading](#reading) |
| Add a tab, append rows, update cells | Sheets `update_spreadsheet` | Ordered requests: `addSheet`, `appendCells`, `updateCells`. All of one call is saved, or nothing |
| Search and read mail | Gmail `search_threads`, `get_thread`, `get_message` | See [mail](#mail) |

Never use `update_values` or `append_values`, which change what is typed, or
`get_values`, which cuts a range short without saying so.

## The file

```json
{
  "id": "…", "title": "…", "owner": "…", "trashed": false, "visibility": "PRIVATE",
  "permissions": [{ "type": "user", "role": "owner", "emailAddress": "…" }]
}
```

Copy each value as answered, and the whole list of permissions. Leave out what was
not answered. No searches are needed here: `trashed` is plain, and a Sheet in the
trash cannot be read ("Permission denied for document"); then send `file`, and the
script says it. Wherever a step asks for `accounts` and
`file`, send `file` alone.

## Reading

The rows never pass through you. A hook of these skills keeps the answer for the
script and shows you a name instead:

1. Call `get_spreadsheet` with exactly this and the `spreadsheetId`:

   ```json
   {
     "includeGridData": true,
     "fields": ["sheets.properties.sheetId", "sheets.properties.title", "sheets.properties.gridProperties.rowCount", "sheets.data.startRow", "sheets.data.startColumn", "sheets.data.rowMetadata.pixelSize", "sheets.data.rowData.values.effectiveValue"]
   }
   ```

   It is one read of every tab, so no other read or grid count is needed.
2. Send the name it answers with as `"read"`, in place of `tabs`, `tabNames`,
   `sheetId` and `binding`. It serves one step, of this session, for ten minutes. A
   step after it takes a new read, also where a guide lets one reading serve twice.
3. Send `root`, the full path of this data project, with every script. Setup and
   preparing call it `project`.

The answer also lists each tab with its numeric `sheetId`, for writing.

So you cannot compare a form with the Answers tab. Use `sameAs` only for an answer
whose `answerId` and words a script or the person gave you in this conversation, and
else leave it out: the script then asks. Never read the tab another way for it.

**If rows ever appear in the answer, the hook is not running.** Use none of them.
Tell the person to open a new Claude Code session in this project, and stop. Never
type rows into an input.

Make the calls of one step in one message: metadata, permissions and the read. For
setup's `read: "both"`, make all three and send `file` and `read` together. `resend`
names what you already sent of Drive: send it again unchanged, without reading it again.

Read only files of the project and its skills. What Claude Code keeps elsewhere, such as
its record of this session, is never a source: ask
[the script](steps.md#using-few-rounds) again.

## Writing

- Give text as `userEnteredValue.stringValue`, a checkbox as `boolValue`, a number as
  `numberValue` and a blank as an empty cell, with `fields` `userEnteredValue`. Text is
  stored as written, so `interpretsInput` is `false`.
- Requests name a tab by its numeric `sheetId` and count rows and columns from 0. A
  step's `row` counts from 1 and its `column` from 0.
- Give `addSheet` a `sheetId` of your own, a whole number no tab has, and later
  requests of the same call can use it.
- Put all operations of one answer in one call, in the order given. Never try one out.

## Mail

- Every search a script gives names the person's address, in `deliveredto:` or, for
  mail they sent, in `from:`. Run it word for word, never without that part. For job
  alerts, take `alerts` from what `tapjob-find`'s `searches` returns for
  `{"employers": [], "from": null}`.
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
