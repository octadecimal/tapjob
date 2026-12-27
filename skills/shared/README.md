# Tapjob shared contracts

Every `tapjob-` skill follows these. Read the page for the work at hand.

| Page | Read it before |
| --- | --- |
| [Operations and data boundaries](operations.md) | Using Gmail, Drive, Sheets or any file |
| [Connected tools](connected-tools.md) | Calling a Gmail or Drive tool in Codex |
| [Connected tools in Claude Code](connected-tools-claude.md) | The same there |
| [Records](records.md) | Reading or writing the Sheet |
| [Writers, locks and recovery](writers.md) | Any write or external action |
| [Running a step](steps.md) | Running a script that acts or settles attempts |
| [Attempts](attempts.md) | Preparing, submitting or reconciling an application |
| [Output](output.md) | Showing anything to the person |

## Install requirement

Skills reach this folder at `../shared` beside their own folder, and the
scripts import `../../shared/lib`. Install `skills/shared` next to the
`tapjob-*` folders, by link or by versioned copy, and switch the set together.
It has no `SKILL.md`, so it is not a skill. The scripts need Node.js 24 and no
packages.

## Code entry points

Import from `lib/`. Loading and checks throw `TapjobError` with a `code`
(`HEADERS`, `DUPLICATE_ID`, `MALFORMED`, `INCOMPLETE_READ`, `CHANGED_READ`,
`SCHEMA_VERSION`, `REFERENCE`, `NOT_FOUND`). Decisions return `{ ok, reason }` or a described
result. Stop on either kind of refusal.

| Module | Entry points |
| --- | --- |
| `schema.mjs` | `TABS`, `TAB_NAMES`, `SCHEMA_VERSION`, `STATES`, `BLOCKERS`, `PERMISSION_KINDS`, `TapjobError` |
| `store.mjs` | `loadStore(snapshot, { tabs })`, `retryOf(row)` |
| `table.mjs` | `parseTable`, `assemblePages`, `headerColumns`, `encodeCell`, `encodeRecord` (new rows) |
| `writes.mjs` | `cellUpdates` (changes by ID), `reconcileAppend` |
| `profile.mjs` | `parseProfile`, `profileType(key)` |
| `answers.mjs` | `matchAnswer`, `usable`, `checkPermission`, `LEAVE_BLANK`, `DECLINE` |
| `demographics.mjs` | `resolveDemographic` (what one form field gets from the saved answers), `questionFor` (the question to ask when it gets none), `topicChoices`, `matchDemographic`, `TOPICS`, `declines` |
| `questions.mjs` | `judge` (what one parked job still waits for), `openQuestions`, `isOpen`, `needed` (use these wherever open questions are counted, listed or waited for), `withWaiting` and `earlier` (for preparing alone) |
| `states.mjs` | `checkTransition`, `currentAttempt`, `displayState`, `LABELS`, `BLOCKER_NAMES` and the state groups |
| `job-state.mjs` | `jobStates`, `barred`: where each job stands, what it needs and what to say next, for every screen |
| `history.mjs` | `samePosting`, `canonicalUrl`, `priorAttempt`, `employerReservation`, `standing`, `stopsRetry`, `settleHistory`, `mayStartAttempt` |
| `manifest.mjs` | `validateManifest(manifest, { store, now, fileDigests })`, `mayTakeResume`, `withoutResume` |
| `writer.mjs` | `checkWriter`, `claimLock`, `holdsLock`, `heartbeat`, `releaseLock`, `describeLock`, `planTransfer`, `planLostWriterRecovery`, `checkAccount`, `checkSheet` |
| `sheet-file.mjs` | `access`, `trashStatus`, `readSearches` (what Drive said about a file; `checkSheet` uses them) |
| `claude-reads.mjs` | `keepRead`, `fillRead` (the hook, run by `keep-read.mjs`), `takeRead`, `forClaude`, `claudeSession` (how rows reach the scripts in Claude Code) |
| `claude-saves.mjs` | `keepSave`, `fillWrite`, `lookFor` (how what a step wants saved reaches the Sheet there, and who waits for it), `keepFile`, `takeFile` (what Drive said of the file) |
| `claude-order.mjs`, `landed.mjs` | Whether a read came after every write, and whether its rows show a save |
| `claude-files.mjs` | The files they keep in `.tapjob/reads/` |
| `local-lock.mjs` | `localLockRoot`, `resolveLockRoot`, `acquireLocalLock`, `localLockHolder`, `localLockState`, `takeOverLocalLock`, `releaseLocalLock` |
| `digest.mjs` | `sha256`, `digestOf`, `questionId`, `uuidFrom` |
| `context.mjs` | `openSheet`, `openRun`, `readsFor` (whether a step needs Drive's own word), `beat`, `lastActivity`, `refuse`, `lacks` (what every step checks first) |
| `run.mjs` | `start`, `heartbeat`, `stop`, `stopped` |
| `proof.mjs` | `readProof`, `scanProof`, `contained`, `currentManifest` and the markers in `proof/` |
| `resume-upload.mjs` | `knownUploads`, `withReading`, `saveUploads`, `uploadSeen` (uploads any reading of a form showed) |
| `uploads.mjs` | `givenFiles`, `saveGiven` (files given to a form, once each), `lacksFate`, `fateOf` (what became of them) |
| `mail-search.mjs` | `mailSearches`, `ALERT_SEARCHES` (the only mail searches a skill may make) |
| `employers.mjs` | `employerKey`, `company` (a name without endings such as Inc.), `site`, `siteOfUrl`, `isSuffix` (which part of a host is one organization’s), `SHARED_MAIL` |
| `evidence.mjs` | `unfinished`, `conflicts`, `reopened`, `disputed`, `madeAt`, `answered` |
| `late-mail.mjs` | `mailFirst` (attempts to look for mail about before their job or employer goes on), `noteLook`, `confirmLook` |
| `cli.mjs` | `runCli(url, steps, decorate)` |
| `render.mjs` | `renderScreen`, `external` |

## Practice data

All of it is synthetic.

- `fixtures/records.mjs`: `records()`, `snapshot(change)`, `ids`,
  `applicationRecord`, `jobRecord`, `NOW`.
- `fixtures/manifest.valid.json` matches those records.
  `fixtures/manifest.invalid.json` lists changes to it, each with the error
  code it must produce. A `null` removes the key.
- `practice/services.mjs`: `createPracticeServices(records, options)` gives an
  in-memory Sheet and a mail stand-in that log every read, write and send;
  `readSnapshot(services, tabs)` reads them in pages.
- `practice/connector.mjs`: `createConnector({ gmail, drive })` answers in the
  shape of the real Codex tools, including what they leave out.

Practice services replace the connected apps in tests only. A practice run must
also prove the live apps are unavailable before it starts.
