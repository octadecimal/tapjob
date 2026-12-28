# Connected tools in Codex

In Claude Code, use [its own page](connected-tools-claude.md) instead.

What the Codex Gmail and Google Drive apps offered on Dec 24, 2026, matched to
the [operations](operations.md). Tools change: check that a tool still does
exactly this. If one is missing, or its answer lacks what is needed here, that
capability is missing and the action stops.

Each app can have several accounts linked. A call works on one `link_id`. Pass
the chosen account's `link_id` on every call that takes one. The Drive profile
takes none: it shows only the account Drive uses now.

| Operation | Tool | Notes |
| --- | --- | --- |
| Read account metadata, Gmail | `gmail_get_profile` | One `link_id` per call. Call it once for each link |
| Read account metadata, Drive | `google_drive_get_profile` | No arguments. Read the current Drive profile and check that its address equals the selected Gmail link's exactly. If not, stop: the person connects that account in the Drive app |
| Read file metadata | `google_drive_get_file_metadata` | Gives `shared` and `permissions`. Never gives trash status, `owners` or `ownedByMe`, even when asked |
| Search files by title | `google_drive_search` | Takes a Drive filter and a page token. Results have no owner or trash status, and a title search also returns unrelated titles |
| Create a Sheet | `google_drive_create_file` | One empty spreadsheet, private to the account. It starts with one blank tab |
| Add a tab, insert columns, append rows, update cells | `google_drive_batch_update_spreadsheet` | Ordered Sheets requests: `addSheet` (with explicit numeric `properties.sheetId` when asked), `insertDimension` / `appendDimension`, `appendCells`, `updateCells` |
| List tabs, read grid row and column counts | `google_drive_get_spreadsheet_metadata` | Each tab's title, numeric `sheetId` and `gridProperties` (`rowCount` and `columnCount`) |
| Read ranges of rows | `google_drive_get_spreadsheet_ranges` | Several ordered A1 ranges in one call, and a value rendering option. The tool states a cap of 500,000 cells |
| Read one range | `google_drive_get_spreadsheet_range` | One A1 range. Only for a single tab: one call per tab soon meets the rate limit |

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
  from the metadata, with a backslash before each `'` and `\`, and no other
  filter. The two differ only in `trashed`. Follow every page, copy each page's
  results and tokens, and write `null` when an answer has no next page. A token
  that comes back a second time is a failed search. `false` needs the
  file's ID among the active files and not among the trashed ones. `true` needs
  the reverse. Anything else is unknown. Leave a failed search out, and never
  send your own conclusion as `trashed`.

Where metadata does report `owner`, `sharedWith` and `trashed`, those plain
values are enough.

## Reading every tab

1. `google_drive_get_spreadsheet_metadata`, for each tab's grid row and column counts.
2. `google_drive_get_spreadsheet_ranges`, with one range per tab from row 1 to
   that last row, as wide as the tab's grid (`gridProperties.columnCount`, not a
   fixed column letter). Split the call if it would pass the cell cap.
3. `google_drive_get_spreadsheet_metadata` again.

[Pass both counts](records.md#reading) with the rows. Appending grows a grid only
to its last record, so a range past it fails with HTTP 400, "exceeds grid
limits". That is an error, never an empty range.

Google allows 120 Sheets reads a minute for each person. On HTTP 429,
[wait and read everything again](steps.md#when-a-read-fails).

These sizes worked in a test. They are not limits: 1,001 rows in one read, 250
rows (about 188 KB) in one append, nine requests in one batch.

## Cells

- Write text as `userEnteredValue.stringValue`, a checkbox as `boolValue`, a
  number as `numberValue` and a blank as an empty cell, with `fields` set to
  `userEnteredValue`. A `stringValue` is stored as written, so `interpretsInput`
  is `false`. It is `true` for a tool that enters text as if it were typed.
- Never send a request to see whether it works. With `fields` set and no value, it
  empties the cell.
- Requests name a tab by its numeric ID, and count rows and columns from 0. A
  step's `row` counts from 1 and its `column` from 0. When inserting columns at
  `index`, use `insertDimension` (`inheritFromBefore: false`) if
  `index < columnCount`, or `appendDimension` if `index >= columnCount`.
- Keep the order given (`before` cells, then new rows, then `updates`). Several
  operations may go in one call.
- Read with `UNFORMATTED_VALUE`. The other options can hide that a value was
  changed.
