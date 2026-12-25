# Connected tools in Codex

What the Codex Gmail and Google Drive apps offered on Dec 24, 2026, matched to
the [operations](operations.md). Tools change: check that a tool still does
exactly this. If one is missing, or its answer lacks what is needed here, that
capability is missing and the action stops.

Each app can have several accounts linked. A call works on one `link_id`. Pass
the chosen account's `link_id` on every call that takes one.

| Operation | Tool | Notes |
| --- | --- | --- |
| Read account metadata, Gmail | `gmail_get_profile` | One `link_id` per call. Call it once for each link |
| Read account metadata, Drive | Name not recorded | The address of each Drive link |
| Read file metadata | `google_drive_get_file_metadata` | Gives `shared` and `permissions`. Never gives trash status, `owners` or `ownedByMe`, even when asked |
| Search files by title | `google_drive_search` | Takes a Drive filter and a page token. Results have no owner or trash status, and a title search also returns unrelated titles |
| Create a Sheet | Name not recorded | One empty spreadsheet, private to the account |
| Add a tab, append rows, update cells | `google_drive_batch_update_spreadsheet` | Ordered Sheets requests: `addSheet`, `appendCells`, `updateCells` |
| Read a range of rows | `google_drive_get_spreadsheet_range` | An A1 range and a value rendering option |

Look a tool up when its name is not recorded. Never invent one.

## The file

Send a step's `file` as Drive gave it, and let the script decide:

```json
{
  "id": "…", "title": "…", "shared": false,
  "permissions": [{ "type": "user", "role": "owner", "emailAddress": "…" }],
  "searches": {
    "active": { "query": "name = '…' and trashed = false", "pages": [{ "pageToken": null, "files": [{ "id": "…", "title": "…" }], "nextPageToken": null }] },
    "trashed": { "query": "name = '…' and trashed = true", "pages": [{ "pageToken": null, "files": [], "nextPageToken": null }] }
  }
}
```

- **Owner and sharing** come from `permissions`. The owner is the one entry of
  type `user` with role `owner`. Every other entry is sharing: a person, a
  group, a domain, or `anyone` with the link. Copy the whole list and `shared`.
  A missing or partial list is unknown, and unknown is refused.
- **Trash status** needs both searches, made for this step. Use the exact title
  from the metadata, with a backslash before each `'` and `\`. The two filters
  differ only in `trashed`. Follow every page, copy each page's results and
  tokens, and write `null` when an answer has no next page. `false` needs the
  file's ID among the active files and not among the trashed ones. `true` needs
  the reverse. Anything else is unknown. Leave a failed search out, and never
  send your own conclusion as `trashed`.

Where metadata does report `owner`, `sharedWith` and `trashed`, those plain
values are enough.

## Cells

- Write text as `userEnteredValue.stringValue`, a checkbox as `boolValue`, a
  number as `numberValue` and a blank as an empty cell, with `fields` set to
  `userEnteredValue`. A `stringValue` is stored as written, so `interpretsInput`
  is `false`. It is `true` for a tool that enters text as if it were typed.
- Requests name a tab by its numeric ID, and count rows and columns from 0. A
  step's `row` counts from 1 and its `column` from 0.
- Keep the order given. Several operations may go in one call.
- Read with `UNFORMATTED_VALUE`. The other options can hide that a value was
  changed.
