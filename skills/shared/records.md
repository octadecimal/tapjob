# Records

The Sheet is authoritative. These seven tabs are required, each with exactly
these headers. The types are in `lib/schema.mjs`. Two other tabs may remain,
empty: the one every new Sheet starts with, whose name depends on the language,
and `Setup check`. Tapjob does not use them after setup. Find a tab by name,
never by its position or the number of tabs.

| Tab | Columns |
| --- | --- |
| Profile | `key, value, scope, source, updatedAt` |
| Answers | `answerId, question, choices, scope, value, source, ownWording, answeredAt` |
| Jobs | `jobId, employer, employerKey, title, location, postingId, url, aliases, source, checkedAt, verification, payMin, payMax, currency, period, basis, fit, reason, history, listId, number, selected, dismissed` |
| Applications | `applicationId, jobId, batchId, runId, attemptId, channel, destination, state, blockers, answerIds, nextAction, referencesUsed, proofDevice, proofPath, letterPath, attemptedAt, mailDay, evidence, replyState, updatedAt` |
| Replies | `replyId, applicationId, messageId, kind, receivedAt, match, evidence` |
| Outreach | `outreachId, applicationId, contact, channel, state, occurredAt, evidence` |
| Certifications | `certificationId, jurisdiction, weekEnding, applicationIds, outreachIds, state, evidence` |

Outreach and Certifications stay empty for now. New Sheets start at schema
version 2, which adds an append-only `ApplicationHistory` tab (`eventId, jobId,
position, date, outcome, confidence, source, postingMatch, role, recordedAt,
replaces, answerTo`) and three `Jobs` columns (`applicationStatus,
employerHistory, historyRows`) without the old JSON `history` column. Migrated
Sheets keep the old `history` column frozen beside `ApplicationHistory`, which
is the authoritative record in version 2. Existing version 1 Sheets stay on
version 1 until the person explicitly asks to update them.

## Cells

- IDs are UUIDs. Times are UTC ISO 8601 ending in `Z`. Dates are `YYYY-MM-DD`.
- Checkboxes are booleans and are never left blank.
- Plural values and objects are JSON text. A blank list cell means an empty list.
- External text is written literally. If the app reads typed text as a formula,
  number or date, pass `interpretsInput: true` so it gets a leading apostrophe,
  then read the cell back. Never write a formula from outside text.
- `verification` is blank, `verified`, `unverified` or `closed`. `fit` is blank,
  `strong`, `fair` or `stretch`. `channel` is blank, `web` or `email`.
  `replyState` is blank, `received`, `rejected`, `withdrawn`, `closed` or
  `other`.
- `history` entries are `{source, date, outcome, confidence}`. Outcomes are
  `applied`, `rejected`, `withdrawn`, `closed`, `uncertain` and `notApplied`.
  Use confidence `ambiguous` to hold a match for the person. An unknown date is
  `""`.
- `evidence` entries are `{at, kind, detail}`. A retry adds
  `{kind: "retryOf", applicationId}`, at most one, never looping. Two attempts the
  person accepts each get `{at, kind: "acceptedTwice", detail, attempts}`, naming
  every attempt covered as `{applicationId, attemptId, contrary}`, with `contrary`
  the number of such entries it had. On version 2, each site history warning adds
  `{at, kind: "historyWarning", detail}` and a person's `notApplied` denial adds
  `{at, kind: "historyDenied", detail, mark, date, warnings}`.
- The first row of each job in a batch records what the person approved:
  `{at, kind: "approved", detail, title, url}`, the job's title and URL then.
- A job parked for a question or with demographic fields keeps what its form
  asked, until it is prepared: `{at, kind: "waiting", detail, jurisdiction, asks}`,
  at most one. Only preparing writes it. A reading that did not see the whole form
  keeps what it did not reach. `lib/questions.mjs` describes `asks`. No answer is copied there.

## Profile values

Keys are unique. A blank value means not set.

| Key | Value |
| --- | --- |
| `schemaVersion` | `1` or `2` (`2-to-1` only while a Sheet update way back is in progress; normal steps refuse `2-to-1`) |
| `profileId`, `writerDevice` | UUID |
| `mailbox`, `resumeName` | text |
| `resumeDigest` | SHA-256 of the résumé file, lower-case hex |
| `timeZone` | IANA name |
| `onePerEmployer`, `setupComplete` | `true` or `false` |
| `writerEpoch` | integer from 1 |
| `facts`, `links`, `alerts` | JSON object |
| `search` | JSON object, [search settings](#search-settings) |
| `permission/<kind>` | `{enabled, scope: {jurisdictions, recipients}, date, expiresAt?}`; each scope is `"any"` or a list |
| `lock` | `{device, run, epoch, start, heartbeat, ending?}`; `ending` is `true` for a run that came back after a quiet time only to end |
| `coverage/<runId>/<source>/<pass>`; source and pass use letters, digits, space, `.`, `_`, `-` | `{scope, query, date, at, cursor, yield, held?, ready, gaps, complete, exhausted?}`; `query` is text or a list, `yield` how many jobs the pass put on the list, `held` how many it found first and could not verify, `ready` how many it ticked, `at` the time it was recorded: the latest gives the resume point. `exhausted` is `alertMail`, `thread` or `list`: read to its end |
| `historyCoverage` | `{confirmed, confirmedNoPriorHistory, sources, from, to, first?, told?, gaps, undated}`; `undated` names the sources whose time range is not known, `first` is when they said they first applied anywhere, and `told` is the earliest date from settled resolutions |
| `offer/<listId>` | `{at, jobs: [[jobId, roleDigest]]}`: the queue last shown for "apply to all" |
| `batch/<batchId>` | `{listId, mode: "away"\|"here", approvedAt, scope: {jobs: [[jobId, roleDigest]]}, count, ready, cancelledAt?}` |
| `run/<runId>` | `{startedAt, blockedSites, blockedAt?, retried?, visited?, marks?, lastSite?, lastAt?, continues?}`; `continues` is the run before a short stop, `marks` how the questions of a job stood when it was handed out |

`count` is the number of approved jobs. Each has one initial Applications row
with that `batchId`; retries do not count. Set `ready` only after reading those
rows back. Never add jobs to an approved batch.

History is covered only when `confirmed` is true and `gaps` is an empty list.
Until then counts are provisional and nothing is submitted.

Permission kinds are `standardConsent`, `emailVerification`,
`emailApplication` and `coverLetter`. A missing, disabled, expired or
mismatched one denies the action.

`setupComplete` is written last. A finished setup has every key in the first
seven rows of the table.

## Search settings

Setup writes these and Find reads them. Find does not run without the first
four.

| Field | Value |
| --- | --- |
| `titles`, `locations` | non-empty lists of text; locations include remote and on-site limits |
| `payFloor` | `null`, or `{amount, currency, period, basis}` with period `year`, `month`, `week`, `day` or `hour` and basis `base`, `total` or `""` |
| `skipEmployers` | employer names, `[]` for none |
| `skipKinds` | kinds of work to skip by their main duties, `[]` or absent for none |
| `employerExceptions` | employerKeys allowed more than one role |

Find saves a job whose material eligibility is unknown as `unverified` and
unticked, with a `reason` starting `Waiting on eligibility`, so it cannot be
prepared or submitted until the person answers. In the same column, after ` · `,
`Not ticked: ` starts each reason a listed job is unticked, `Note: ` what is worth
knowing about it, `Answered yes: ` what the person answered for this job only, and
`Not verified: ` why a job is not on the list.

## Answers

An answer's `scope` is `{field, jurisdiction, recipient, reuse,
applicationId?}`: the meaning of the question, a country code or `"any"`,
`"any"` or a list of employerKeys, and `"reusable"` or `"application"`. A blank
`value` means waiting. Store an explicit choice to leave blank or decline as
`(leave blank)` or `(decline to answer)`. `matchAnswer` requires the same
meaning, choices, country, recipient and reuse. `demographics.<topic>` answers
are saved for `"any"` country and recipient, and `matchDemographic` also accepts
a fixed list of equivalent options. Whether one of these questions is open is
worked out for each parked job and never saved: ask `questions.mjs`, not
whether `value` is blank. `demographics.<topic>/asked` is a question asked
because saved answers disagree. One with `reuse` `application` was asked because
its form takes no blank.

`question.asked-<words>` is a question asked for these words and choices alone, for
every form that has both. A `country`, `state` or similar answer with `choices` that
lack some serves only a form with the same list: the person's own is one without
`choices`.

Find saves a yes or no to an eligibility question with `field`
`eligibility/<whole normalized question>` and `source` `person`. The scope is
`recipient` `[employerKey]`, with `jurisdiction` the posting's two-letter
country or `""` if unknown. Only a question the posting marks `general`, in a
known country, is saved with `recipient` `"any"`. A blank jurisdiction never
matches `matchAnswer`.

## Reading

Read every tab a step needs to its last grid row, in one go:

1. Read the grid row count of each tab.
2. Read row 1, the header, to that last row of every tab, in one call
   ([Codex tools](connected-tools.md#reading-every-tab)). Use unformatted values.
3. Read the grid row counts again.

Pass each tab as pages. Copy both counts as they were given, even when they
differ:

```json
{ "tabs": { "Jobs": { "pages": [
  { "startRow": 1, "count": 1001, "values": [], "more": false, "grid": { "before": 1001, "after": 1001 } }
] } } }
```

`count` is the number of rows requested, not returned: blank rows at the end of a
range are left out. A tab too large for one range takes several pages without a
gap, with `more: false` and `grid` on the last.

The script accepts a tab only when the pages reach exactly its last grid row and
both counts agree. An empty range proves nothing: records can follow blank rows.
If the counts differ, the tab changed. A read it refuses says what is missing
([a read that is not accepted](steps.md#when-a-read-is-not-accepted)).

A failed call, a rate limit or an answer cut short is never an empty page. Leave
it out and [read everything again](steps.md#when-a-read-fails).

Find columns by header name and records by ID. A row number only says where a
record was just seen. Stop on a missing or repeated header, a repeated ID, a
malformed value, unclear ownership or an incomplete read; `loadStore` checks
these.

## Writing

Write only owned cells, batching compatible ones in order (`before` cells ahead
of new rows, then `appends`, then `updates`), then re-read by ID. After a lost
or partial append, run `reconcileAppend` on a complete fresh read and add only
what is `missing`. Stop on `conflicting`.
