// Guided Sheet migration (schema version 1 -> 2) and the way back (2 -> 2-to-1 -> 1).
// Each invocation takes a fresh full read of the Sheet, verifies the writer, its epoch
// and both locks, and returns the next save, a question, a stop, or done.
// Works in Codex and in Claude Code through the same hook as every other step.
// Never touches any real Sheet by itself; runs only when the person asks for it.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_TAB_NAMES, APPLICATION_HISTORY_TAB, SCHEMA_VERSIONS, TAB_NAMES, tabsForVersion, TapjobError,
} from '../../shared/lib/schema.mjs';
import { parseSchemaVersion } from '../../shared/lib/profile.mjs';
import { loadStore, simulateStore } from '../../shared/lib/store.mjs';
import { assemblePages, encodeRecord, headerColumns, parseTable } from '../../shared/lib/table.mjs';
import { cellUpdates } from '../../shared/lib/writes.mjs';
import {
  employerReservation, hasOpenSiteWarning, holders, openExplicitWarnings, openHistory, priorAttempt, rulesOut, toldApplied,
} from '../../shared/lib/history.mjs';
import {
  createHistoryIndex, eventIdFor, formatHistoryRows, loadApplicationHistory, MAX_CELL_CHARS,
  NOT_KEPT, notWholeJobs, postingMatchFor,
} from '../../shared/lib/history-events.mjs';
import { barred, queue } from '../../shared/lib/job-state.mjs';
import { conflicts, unfinished } from '../../shared/lib/evidence.mjs';
import { readableTextsForStore } from '../../shared/lib/readable-status.mjs';
import { claudeSession, forClaude, takeRead } from '../../shared/lib/claude-reads.mjs';
import { giveBack, keepSave, stepBegins } from '../../shared/lib/claude-saves.mjs';
import { local } from '../../shared/lib/claude-files.mjs';
import { copyBindingFault } from '../../shared/lib/context.mjs';
import {
  acquireLocalLock, holdsLocalLock, isFullPath, isLockBlock, LockError, localLockState,
  lockErrorReason, releaseLocalLock, renewLocalLock, resolveLockRoot, standingLock, takeOverLocalLock,
} from '../../shared/lib/local-lock.mjs';
import { checkAccount, checkSheet, checkWriter, claimLock, describeLock, holdsLock, STALE_AFTER_MINUTES } from '../../shared/lib/writer.mjs';
import { digestOf, sha256 } from '../../shared/lib/digest.mjs';
import { isObject, isUuid } from '../../shared/lib/values.mjs';
import { external, renderScreen, savedZone, screenTime } from '../../shared/lib/render.mjs';

export const MIGRATE_CAPABILITIES = ['accountMetadata', 'fileMetadata', 'tabIds', 'addTab', 'setTabId', 'insertColumns', 'readRows', 'appendRows', 'updateCells'];
export const ROLLBACK_CAPABILITIES = ['accountMetadata', 'fileMetadata', 'tabIds', 'readRows', 'updateCells'];
export const MAX_MIGRATION_ROWS_PER_JOB = 500;
export const MIGRATE_BATCH_ROWS = 200;
export const MIGRATE_BATCH_BYTES = 150000;
export const ROLLBACK_WAIT_MINUTES = 15;
export const VERSION_WINDOW_MINUTES = 15;

const NEW_JOB_COLUMNS = ['applicationStatus', 'employerHistory', 'historyRows'];
const ALLOWED_V1_ENTRY_KEYS = new Set(['source', 'date', 'outcome', 'confidence', 'was']);
const REQUIRED_V1_ENTRY_KEYS = ['source', 'date', 'outcome', 'confidence'];
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isIsoTime = (v) => typeof v === 'string' && v.length >= 19 && Number.isFinite(Date.parse(v));

class Stop extends Error {
  constructor(reason, fix = []) {
    super(reason);
    this.fix = fix;
  }
}

const AGAIN_MIGRATE = 'Say “update my Sheet” again';
const AGAIN_ROLLBACK = 'Say “take my Sheet back to version 1” again';
const R4_START_OVER = 'While the Sheet is version 1, the history cell is still the record: rename the ApplicationHistory tab and the applicationStatus, employerHistory and historyRows headings in Jobs, wait 15 minutes after the last save, then say “update my Sheet” again.';
const stop = (reason, ...fix) => {
  throw new Stop(reason, fix.length ? fix : [`${AGAIN_MIGRATE} once that is fixed.`]);
};

// ---- Local files, issued run IDs & project checks ---------------------------

function inGit(folder) {
  return existsSync(join(folder, '.git')) || (dirname(folder) !== folder && inGit(dirname(folder)));
}

function tryJson(file) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function readJson(file, what, valid) {
  if (!existsSync(file)) return null;
  const value = tryJson(file);
  return value && valid(value)
    ? value
    : stop(`${what} on this machine is damaged`, `Ask whoever set up Tapjob to look at ${external(file, 300)}.`);
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  for (let tries = 0; ; tries += 1) {
    try {
      renameSync(`${file}.tmp`, file);
      return;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || tries === 20) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

// Point 2 (A3, O3): Track run IDs issued by this command WITH their action ('migrate' | 'rollback')
// in the lock root (outside .tapjob/ so no project record is created before confirmation,
// foreign run IDs from other skills are never accepted, and cross-action run IDs are refused).
const runsFile = (lockRoot) => join(lockRoot, 'migrate-runs.json');
function issuedRunAction(lockRoot, sheetId, runId) {
  if (!lockRoot || !sheetId || !isUuid(runId)) return null;
  const data = tryJson(runsFile(lockRoot));
  const list = data?.[sheetId];
  if (!Array.isArray(list)) return null;
  const found = list.find((item) => isObject(item) && item.id === runId && ['migrate', 'rollback'].includes(item.action));
  return found ? found.action : null;
}
function recordIssuedRun(lockRoot, sheetId, runId, action) {
  if (!lockRoot || !sheetId || !isUuid(runId) || !['migrate', 'rollback'].includes(action)) return;
  const file = runsFile(lockRoot);
  const data = tryJson(file) ?? {};
  const list = Array.isArray(data[sheetId])
    ? data[sheetId].filter((item) => isObject(item) && isUuid(item.id) && ['migrate', 'rollback'].includes(item.action) && item.id !== runId)
    : [];
  list.push({ id: runId, action });
  writeJson(file, { ...data, [sheetId]: list.slice(-50) });
}

const isAddress = (v) => typeof v === 'string' && /^[^\s@]+@[^\s@]+$/.test(v);
const isBinding = (b) => [b.profileId, b.deviceId].every(isUuid) && typeof b.sheetId === 'string' && b.sheetId !== ''
  && Number.isInteger(b.writerEpoch) && b.writerEpoch > 0
  && (b.mailbox === undefined || isAddress(b.mailbox))
  && (b.copy === undefined || typeof b.copy === 'boolean');

// Point 3 (A4): Validate the ownership record as a whole for its state, including every nested field.
// Any missing, wrong-typed, or unreadable nested field means the record counts as lost/damaged.
function isRowDigests(d) {
  if (!isObject(d)) return false;
  for (const tab of TAB_NAMES) {
    const entry = d[tab];
    if (!isObject(entry)) return false;
    if (typeof entry.header !== 'string' || !entry.header) return false;
    if (!Number.isInteger(entry.count) || entry.count < 0) return false;
    if (!isObject(entry.rows)) return false;
    for (const v of Object.values(entry.rows)) {
      if (typeof v !== 'string' || !v) return false;
    }
  }
  return true;
}

function isPendingStop(p) {
  if (p === null || p === undefined) return true;
  return isObject(p)
    && isUuid(p.runId)
    && ['1', '2', '2-to-1'].includes(p.version)
    && typeof p.reason === 'string' && p.reason.length > 0
    && Array.isArray(p.actions) && p.actions.every((a) => typeof a === 'string');
}

const isOwnership = (o) => {
  if (!isObject(o)) return false;
  if (o.version !== 1) return false;
  if (typeof o.sheetId !== 'string' || !o.sheetId) return false;
  if (!Number.isInteger(o.tabId) || o.tabId < 1) return false;
  if (!isObject(o.columns)
    || !Number.isInteger(o.columns.startIndex) || o.columns.startIndex < 1
    || o.columns.applicationStatus !== o.columns.startIndex
    || o.columns.employerHistory !== o.columns.startIndex + 1
    || o.columns.historyRows !== o.columns.startIndex + 2) return false;
  if (!Array.isArray(o.jobsHeaderBefore) || !o.jobsHeaderBefore.every((h) => typeof h === 'string')) return false;
  if (!isRowDigests(o.rowDigests)) return false;
  if (!['migrating', 'done', 'rollingBack', 'rolledBack'].includes(o.state)) return false;
  if (!isIsoTime(o.lastSaveAt)) return false;
  if (!isPendingStop(o.pendingStop)) return false;
  if (o.mixedReadDigest !== null && o.mixedReadDigest !== undefined && typeof o.mixedReadDigest !== 'string') return false;
  if (o.confirmedMixedDigest !== null && o.confirmedMixedDigest !== undefined && typeof o.confirmedMixedDigest !== 'string') return false;
  if (o.migratedRowCount !== undefined && (!Number.isInteger(o.migratedRowCount) || o.migratedRowCount < 0)) return false;
  if (o.state === 'migrating') {
    if (typeof o.migrationConfirmed !== 'boolean' || typeof o.baselineLocked !== 'boolean') return false;
    if (o.baselineLocked && !isUuid(o.baselineRunId)) return false;
    if (o.rollback !== null && o.rollback !== undefined) return false;
  }
  if (o.state === 'done' || o.state === 'rolledBack') {
    if (o.rollback !== null && o.rollback !== undefined) return false;
    if (typeof o.migrationConfirmed !== 'boolean' || typeof o.baselineLocked !== 'boolean') return false;
  }
  if (o.state === 'rollingBack') {
    if (!isObject(o.rollback)) return false;
    if (typeof o.rollback.inProgress !== 'boolean') return false;
    if (typeof o.rollback.sendingOne !== 'boolean' || typeof o.rollback.restoringTwo !== 'boolean') return false;
    if (!isIsoTime(o.rollback.twoToOneSentAt)) return false;
    if (o.rollback.seenTwoToOneAt !== null && !isIsoTime(o.rollback.seenTwoToOneAt)) return false;
    if (o.rollback.abortReason !== undefined && typeof o.rollback.abortReason !== 'string') return false;
    if (o.rollback.runId !== undefined && !isUuid(o.rollback.runId)) return false;
  }
  return true;
};

function loadOwnership(file) {
  if (!existsSync(file)) return { ownership: null, damaged: false };
  const value = tryJson(file);
  if (!value || !isOwnership(value)) return { ownership: null, damaged: true };
  return { ownership: value, damaged: false };
}

// ---- Point 1 (A1, A2): "Nothing of ours is under way" in-flight save ledger ----
// Every outgoing save (structure, rows, lists, texts, version, lock) is noted in
// `.tapjob/migration-saves.json` BEFORE returning `step: 'do'`. The next fresh read
// settles any save whose every cell/row landed; any save not shown moves to `underWay`
// for 15 minutes from its `sentAt`, even if a later retry lands or another session runs.
function isSaveExpected(exp) {
  if (!isObject(exp)) return false;
  if (exp.type === 'structure') return Number.isInteger(exp.tabId) && exp.tabId >= 1;
  if (exp.type === 'rows') return Array.isArray(exp.eventIds) && exp.eventIds.every((id) => typeof id === 'string' && id.length > 0);
  if (exp.type === 'cells') {
    return Array.isArray(exp.cells) && exp.cells.every((cell) => isObject(cell)
      && typeof cell.tab === 'string' && cell.tab.length > 0
      && Number.isInteger(cell.row) && cell.row >= 1
      && Number.isInteger(cell.column) && cell.column >= 0
      && typeof cell.value === 'string');
  }
  return false;
}

function isSaveEntry(e) {
  return isObject(e)
    && typeof e.id === 'string' && e.id.length > 0
    && typeof e.kind === 'string' && e.kind.length > 0
    && isIsoTime(e.sentAt)
    && isSaveExpected(e.expected);
}

function isSavesState(s, sheetId) {
  return isObject(s)
    && s.version === 1
    && s.sheetId === sheetId
    && Array.isArray(s.pending) && s.pending.every(isSaveEntry)
    && Array.isArray(s.underWay) && s.underWay.every(isSaveEntry)
    && (s.unknownSince === null || s.unknownSince === undefined || isIsoTime(s.unknownSince));
}

function emptySavesState(sheetId) {
  return { version: 1, sheetId, pending: [], underWay: [], unknownSince: null };
}

function loadSaves(file, sheetId, { expectExists = false } = {}) {
  if (!existsSync(file)) {
    return expectExists ? { state: null, damaged: true } : { state: emptySavesState(sheetId), damaged: false };
  }
  const value = tryJson(file);
  if (!value || !isSavesState(value, sheetId)) return { state: null, damaged: true };
  return { state: value, damaged: false };
}

function didSaveLand(entry, rows, tabIds) {
  const { expected } = entry;
  if (expected.type === 'structure') {
    if (tabIds?.[APPLICATION_HISTORY_TAB] !== expected.tabId) return false;
    if (!hasAllThreeJobHeadersOnce(rows?.Jobs?.[0])) return false;
    const histRows = rows?.[APPLICATION_HISTORY_TAB];
    if (!Array.isArray(histRows) || histRows.every(blank)) return false;
    try {
      headerColumns(APPLICATION_HISTORY_TAB, histRows[0], { version: 2 });
      return true;
    } catch {
      return false;
    }
  }
  if (expected.type === 'rows') {
    const histRows = rows?.[APPLICATION_HISTORY_TAB];
    if (!Array.isArray(histRows) || histRows.length < 2) return false;
    const idCol = histRows[0].indexOf('eventId');
    if (idCol < 0) return false;
    const present = new Set();
    for (let i = 1; i < histRows.length; i += 1) {
      const v = histRows[i]?.[idCol];
      if (typeof v === 'string' && v) present.add(v);
    }
    return expected.eventIds.every((id) => present.has(id));
  }
  if (expected.type === 'cells') {
    for (const cell of expected.cells) {
      const actual = rows?.[cell.tab]?.[cell.row - 1]?.[cell.column];
      const normActual = actual === null || actual === undefined ? '' : String(actual);
      if (normActual !== cell.value) return false;
    }
    return true;
  }
  return false;
}

function reconcileSaves(file, sheetId, loaded, damaged, rows, tabIds, now) {
  if (damaged || !loaded) {
    const next = { version: 1, sheetId, pending: [], underWay: [], unknownSince: now };
    writeJson(file, next);
    return next;
  }
  let changed = false;
  const underWay = [];
  for (const e of loaded.underWay) {
    if (minutesSince(e.sentAt, now) < VERSION_WINDOW_MINUTES) underWay.push(e);
    else changed = true;
  }
  if (loaded.pending.length > 0) {
    changed = true;
    for (const e of loaded.pending) {
      if (!didSaveLand(e, rows, tabIds)) {
        if (minutesSince(e.sentAt, now) < VERSION_WINDOW_MINUTES) underWay.push(e);
      }
    }
  }
  let unknownSince = loaded.unknownSince ?? null;
  if (unknownSince && minutesSince(unknownSince, now) >= VERSION_WINDOW_MINUTES) {
    unknownSince = null;
    changed = true;
  }
  const next = { version: 1, sheetId, pending: [], underWay, unknownSince };
  if (changed) writeJson(file, next);
  return next;
}

function underWayWaitLeft(saves, now) {
  if (!saves) return null;
  let maxLeft = 0;
  let why = null;
  if (saves.unknownSince) {
    const elapsed = minutesSince(saves.unknownSince, now);
    if (elapsed < VERSION_WINDOW_MINUTES) {
      const left = Math.max(1, Math.ceil(VERSION_WINDOW_MINUTES - elapsed));
      maxLeft = left;
      why = { kind: 'unknown', elapsed: Math.max(0, Math.floor(elapsed)), left };
    }
  }
  for (const e of saves.underWay ?? []) {
    const elapsed = minutesSince(e.sentAt, now);
    if (elapsed < VERSION_WINDOW_MINUTES) {
      const left = Math.max(1, Math.ceil(VERSION_WINDOW_MINUTES - elapsed));
      if (left > maxLeft) {
        maxLeft = left;
        why = { kind: e.kind, elapsed: Math.max(0, Math.floor(elapsed)), left };
      }
    }
  }
  return why;
}

function hasUnderWayKind(saves, kind, now) {
  if (!saves) return false;
  if (saves.unknownSince && minutesSince(saves.unknownSince, now) < VERSION_WINDOW_MINUTES) return true;
  return (saves.underWay ?? []).some((e) => e.kind === kind && minutesSince(e.sentAt, now) < VERSION_WINDOW_MINUTES);
}

function buildExpectedFromOps(kind, ops) {
  if (kind === 'structure') {
    const addOp = ops.find((o) => o.op === 'addTab');
    return { type: 'structure', tabId: addOp.tabId };
  }
  if (kind === 'rows') {
    const appOp = ops.find((o) => o.op === 'appendRows');
    const idCol = appOp.header.indexOf('eventId');
    return { type: 'rows', eventIds: appOp.rows.map((r) => String(r[idCol] ?? '')) };
  }
  const cells = ops.flatMap((o) => (o.op === 'updateCells'
    ? o.cells.map((cell) => ({
      tab: cell.tab,
      row: cell.row,
      column: cell.column,
      value: cell.value === null || cell.value === undefined ? '' : String(cell.value),
    }))
    : []));
  return { type: 'cells', cells };
}

function emitSave(c, kind, ops) {
  if (c.saves && c.savesPath) {
    const entry = { id: randomUUID(), kind, sentAt: c.now, expected: buildExpectedFromOps(kind, ops) };
    c.saves = { ...c.saves, pending: [...c.saves.pending, entry] };
    writeJson(c.savesPath, c.saves);
  }
  return perform(ops);
}

function waitInFlight(c, action, wait) {
  // Keep BOTH locks (Sheet lock if held + local lock if held) while an earlier save is under way!
  c.keepLocks = true;
  if (c.binding && c.locks?.root) {
    const owner = { deviceId: c.binding.deviceId, runId: c.runId };
    const held = localLockState(c.binding.sheetId, c.locks)?.holder;
    if (held?.deviceId === owner.deviceId && held?.runId === owner.runId) {
      renewLocalLock(c.binding.sheetId, owner, c.locks);
    }
  }
  const again = action === 'rollback' ? AGAIN_ROLLBACK : AGAIN_MIGRATE;
  const label = wait.kind === 'unknown'
    ? 'The local save record was missing or damaged, so an earlier save may still be on its way'
    : 'An earlier save may still be on its way';
  return ask(c, 'waitInFlight', action === 'rollback' ? 'Way back' : 'Sheet update', [
    label,
    `Wait ${wait.left} more minute${wait.left === 1 ? '' : 's'} so no earlier save can still arrive, then check again`,
  ], [`Wait ${wait.left} more minute${wait.left === 1 ? '' : 's'}, then ${again.toLowerCase()}.`],
  undefined, undefined, { waitMinutes: wait.left });
}

function checkProject(input) {
  if (Number(process.versions.node.split('.')[0]) < 24) {
    stop('Tapjob needs Node.js 24 on this machine', 'Ask whoever set up Tapjob to install it.');
  }
  if (!isFullPath(input.project)) {
    stop('Sheet update needs the full path of the data project folder', 'Open your own Tapjob project folder and give its full path as `project`.');
  }
  const folder = resolve(input.project);
  if (!existsSync(folder) || inGit(folder) || inGit(realpathSync.native(folder))) {
    stop('This folder cannot hold personal records: it is missing or inside a Git repository', 'Open your own Tapjob project folder.');
  }
  const at = (name) => join(folder, '.tapjob', name);
  const install = tryJson(at('install.json'));
  if (!install || existsSync(at('switch.json')) || typeof install.revision !== 'string' || !install.revision
    || !['shared', 'tapjob-setup'].every((name) => install.entries?.[name])) {
    stop('The installed Tapjob skills could not be checked', 'Ask whoever set up Tapjob to run the installer on this machine.');
  }
  const binding = readJson(at('binding.json'), 'The binding', isBinding);
  if (!binding) stop('This machine is not set up with a bound Sheet', 'Run setup first.');
  const copyFault = copyBindingFault(binding, { allowCopy: true });
  if (copyFault) stop(copyFault.replace(/\.$/, ''), 'Ask whoever set up Tapjob to check binding.json.');
  return { at, folder, install, binding };
}

function checkTools(c, input, action) {
  const needed = action === 'rollback' ? ROLLBACK_CAPABILITIES : MIGRATE_CAPABILITIES;
  const missing = needed.filter((name) => !(Array.isArray(input.capabilities) && input.capabilities.includes(name))
    && !(c.session && name === 'accountMetadata'));
  if (missing.length) {
    stop(`The connected app lacks capabilities required to update the Sheet safely: ${missing.join(', ')}`,
      'Update or enable the Drive and Sheets app with tab ID and column support before trying again.');
  }
  if (typeof input.interpretsInput !== 'boolean') {
    stop('How the Sheet reads typed text is unknown, so nothing can be written safely', 'Check how the Drive app writes cells before trying again.');
  }
}

// ---- Screens, asks, needs ---------------------------------------------------

function screen(c, context, items, actions, tables = []) {
  const show = (more) => renderScreen({
    skill: 'Setup',
    context: [context],
    time: screenTime(c.now, c.timeZone),
    items: [...items, ...more],
    tables,
    actions,
  });
  c.showWith = show;
  return show([]);
}

const ask = (c, name, context, items, actions, tables, asks, more = {}) => ({
  step: 'ask',
  ask: name,
  ...more,
  asks: asks ?? [{
    question: [...items, ...(tables ?? []).flatMap(({ rows }) => rows.map((row) => row.join(' · '))), ...actions].join('\n'),
    choices: actions,
  }],
  screen: screen(c, context, items, actions, tables),
});

const need = (name, more = {}) => ({ step: 'need', need: name, ...more });
const perform = (ops) => ({ step: 'do', ops });

function needSheet(c, sheetId, read = 'metadata') {
  const rows = { sheetId, read: 'rows', tabs: ALL_TAB_NAMES, includeTabIds: true, includeColumnCounts: true };
  if (!c.session) return need('sheet', read === 'rows' ? rows : { sheetId, read });
  const resend = read === 'rows' ? ['file'] : [];
  return need('sheet', { ...rows, read: read === 'rows' ? 'rows' : 'both', resend });
}

// ---- Header-by-name helpers (R8) --------------------------------------------

const blank = (row) => !row || row.every((cell) => cell === '' || cell === null || cell === undefined);
const trimmedRow = (row = []) => {
  let end = row.length;
  while (end > 0 && (row[end - 1] === '' || row[end - 1] === null || row[end - 1] === undefined)) end -= 1;
  return row.slice(0, end).map((v) => (v === null || v === undefined ? '' : v));
};
const lastHeadedIndex = (headerRow = []) => {
  let last = -1;
  for (let i = 0; i < headerRow.length; i += 1) {
    if (headerRow[i] !== '' && headerRow[i] !== null && headerRow[i] !== undefined) last = i;
  }
  return last;
};

function profileCols(profileRows = []) {
  const header = Array.isArray(profileRows[0]) ? profileRows[0] : [];
  return { keyAt: header.indexOf('key'), valAt: header.indexOf('value') };
}

function profileHasLockRow(profileRows) {
  const { keyAt } = profileCols(profileRows);
  return keyAt >= 0 && (profileRows ?? []).slice(1).some((r) => r?.[keyAt] === 'lock');
}

function substituteProfileVersion(profileRows, targetVersion) {
  const { keyAt, valAt } = profileCols(profileRows);
  if (keyAt < 0 || valAt < 0) return profileRows.map((r) => [...r]);
  return profileRows.map((r, i) => {
    const copy = [...r];
    if (i > 0 && copy[keyAt] === 'schemaVersion') {
      while (copy.length <= valAt) copy.push('');
      copy[valAt] = String(targetVersion);
    }
    return copy;
  });
}

// ---- Start condition guards (R10): open attempts, search ledger, lock row ---

function checkOpenAttempts(c, rows) {
  let applications = [];
  try {
    applications = parseTable('Applications', rows.Applications).records;
  } catch {
    // Fallback by header name if Applications cannot be parsed yet.
    const hdr = rows?.Applications?.[0] ?? [];
    const stAt = hdr.indexOf('state');
    if (stAt >= 0 && (rows.Applications ?? []).slice(1).some((r) => r?.[stAt] === 'submitting')) {
      stop('An application attempt is still open, so nothing can be updated or cleared yet', 'Say “check my receipts” to settle that attempt first.');
    }
    return;
  }
  if (unfinished({ root: c.project.folder, store: { applications } }).length > 0 || conflicts(applications).length > 0) {
    stop('An application attempt is still open, so nothing can be updated or cleared yet', 'Say “check my receipts” to settle that attempt first.');
  }
}

// Point 4 (A5): A search ledger counts as open ONLY while its own run holds the Sheet or local lock.
function hasOpenSearchLedger(c, binding, profile) {
  const search = local(c.project.folder, 'search.json');
  if (!search?.ledger || !search.run) return false;
  const localHolder = localLockState(binding.sheetId, c.locks)?.holder?.runId;
  return profile?.lock?.run === search.run || localHolder === search.run;
}

function checkOpenSearchLedger(c, binding, profile) {
  if (hasOpenSearchLedger(c, binding, profile)) {
    stop('An earlier search step still has unfinished writes',
      'Finish or verify that search (`tapjob-find` `verify`) before updating the Sheet.');
  }
}

function checkLockRowPresent(rows, rawVer) {
  if (!profileHasLockRow(rows.Profile)) {
    const nextAction = rawVer === '2-to-1'
      ? 'Ask whoever set up Tapjob to check the Profile tab for supervised recovery.'
      : 'Run an ordinary step that writes the lock row (such as “find jobs” or “check my receipts”) once and let it finish, then try again.';
    stop('The Profile tab has no lock row yet, so the Sheet update command will not append one', nextAction);
  }
}

// ---- Locks & lock-releasing stops (R6, R10) ---------------------------------

function othersLock(c, key, deviceId) {
  const held = localLockState(key, c.locks);
  return held?.holder?.deviceId === deviceId && held.holder.runId === c.runId ? null : held;
}

function claimLocal(c, key, deviceId, held) {
  const owner = { deviceId, runId: c.runId };
  const got = held ? takeOverLocalLock(key, held.holder, owner, { ...c.locks, step: held.step }) : acquireLocalLock(key, owner, c.locks);
  if (!got.ok && (held || got.holder?.runId !== c.runId)) {
    stop('Another run has just taken the lock on this machine', 'Wait for that run to finish.');
  }
  return got.ok;
}

const unlockLocal = (c, key, deviceId) => releaseLocalLock(key, { deviceId, runId: c.runId }, c.locks);

function oldRun(c, { held, lock, rows }) {
  checkOpenAttempts(c, rows);
  if (!held && lock && !standingLock({ lock, writerEpoch: lock.epoch }, c.binding.sheetId, c.locks)) {
    return null;
  }
  if (held && !held.holder) {
    stop('A lock on this machine cannot be read', `Ask whoever set up Tapjob to delete ${external(held.dir, 300)} after checking nothing is running.`);
  }
  const minutes = Math.min(held?.minutes ?? Infinity, lock ? describeLock(lock, { now: c.now }).minutes : Infinity);
  if (!(minutes >= STALE_AFTER_MINUTES)) {
    stop(`Another run on this machine was active ${minutes} minutes ago and may still be going`,
      `Wait ${STALE_AFTER_MINUTES - minutes} minutes, and finish or close other Tapjob threads.`);
  }
  if (c.input.oldRunStopped === true) return null;
  return ask(c, 'oldRunStopped', 'Paused',
    [`An earlier run on this machine did not finish · last active ${minutes} minutes ago`, 'Nothing will be written until you say it has stopped'],
    ['Close the earlier thread, then say “the old run has stopped”.', 'Say “stop” to leave this for now.']);
}

function localLock(c, key, deviceId, { rows } = {}) {
  const held = othersLock(c, key, deviceId);
  if (held) {
    const paused = oldRun(c, { held, rows });
    if (paused) return paused;
  }
  claimLocal(c, key, deviceId, held);
  return null;
}

// Migration NEVER appends a Profile lock row (R10); it updates the existing one by header name.
function lockCellOp(c, binding, rows, value) {
  const profileTable = parseTable('Profile', rows.Profile);
  const options = { interpretsInput: c.input.interpretsInput };
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return { op: 'updateCells', sheetId: binding.sheetId, cells: cellUpdates('Profile', profileTable, 'lock', { value: text, source: 'setup', updatedAt: c.now }, options) };
}

function staleLock(c, binding, rows, profile) {
  const { lock } = profile;
  if (lock.device !== binding.deviceId || lock.epoch !== binding.writerEpoch) {
    stop(`The lock in the Sheet belongs to another machine or an earlier writer · last active ${describeLock(lock, { now: c.now }).minutes} minutes ago`,
      'Finish or stop the run on that machine.', 'If that machine is gone, ask whoever set up Tapjob to recover the writer.');
  }
  const held = othersLock(c, binding.sheetId, binding.deviceId);
  const counts = () => Boolean(standingLock({ lock, writerEpoch: lock.epoch }, binding.sheetId, c.locks));
  const counted = counts();
  const paused = oldRun(c, { held, lock, rows });
  if (paused) return paused;
  claimLocal(c, binding.sheetId, binding.deviceId, held);
  if (!counted && counts()) {
    unlockLocal(c, binding.sheetId, binding.deviceId);
    stop('Another run has just taken the lock on this machine', 'Wait for that run to finish.');
  }
  return emitSave(c, 'lock:release', [lockCellOp(c, binding, rows, '')]);
}

function heldStill(c, binding, rows, profile) {
  const owner = { deviceId: binding.deviceId, runId: c.runId };
  const quiet = describeLock(profile.lock, { now: c.now }).state !== 'active';
  const paused = localLock(c, binding.sheetId, binding.deviceId, { rows });
  if (paused || !quiet) return paused;
  if (!renewLocalLock(binding.sheetId, owner, c.locks).ok) {
    stop('Another run has just taken the lock on this machine', 'Wait for that run to finish.');
  }
  return emitSave(c, 'lock:heartbeat', [lockCellOp(c, binding, rows, { ...profile.lock, heartbeat: c.now })]);
}

// Ensures this run holds BOTH the local lock and the active Sheet lock.
function ensureBothLocks(c, binding, rows, profile) {
  const owner = { deviceId: binding.deviceId, runId: c.runId };
  if (profile.lock && !holdsLock(profile, owner)) return staleLock(c, binding, rows, profile);
  const paused = localLock(c, binding.sheetId, binding.deviceId, { rows });
  if (paused) return paused;
  if (!holdsLock(profile, owner)) {
    const claim = claimLock({ binding, profile, runId: c.runId, now: c.now });
    if (!claim.ok) stop(claim.reason.replace(/\.$/, ''), 'Wait for the other run to finish.');
    return emitSave(c, 'lock:claim', [lockCellOp(c, binding, rows, claim.value)]);
  }
  return heldStill(c, binding, rows, profile);
}

// R6 + Point 2 + Point 10: Every stop that a plain repeat in this run cannot solve releases BOTH locks first.
// Records the version the stop belongs to so a stale v1 pendingStop is never shown on v2.
function stopReleasing(c, binding, rows, profile, ownerPath, ownership, reason, actions) {
  const owner = { deviceId: binding.deviceId, runId: c.runId };
  const cleanReason = reason.replace(/\.$/, '');
  const fix = actions?.length ? actions : [`${AGAIN_MIGRATE} once that is fixed.`];
  if (holdsLock(profile, owner) && profileHasLockRow(rows.Profile)) {
    if (ownership) {
      const updated = {
        ...ownership,
        baselineLocked: false,
        pendingStop: { runId: c.runId, version: String(c.rawVer ?? ''), reason: cleanReason, actions: fix },
        lastSaveAt: c.now,
      };
      writeJson(ownerPath, updated);
      c.ownership = updated;
    }
    return emitSave(c, 'lock:release', [lockCellOp(c, binding, rows, '')]);
  }
  if (ownership?.baselineLocked) {
    const updated = { ...ownership, baselineLocked: false };
    writeJson(ownerPath, updated);
    c.ownership = updated;
  }
  unlockLocal(c, binding.sheetId, binding.deviceId);
  stop(cleanReason, ...fix);
}

// Point 2 (A3): Discard any pendingStop or rename-wait note recorded on another version than the one just read!
function clearWrongVersionNotes(c, ownerPath, ownership, rawVer) {
  const verStr = String(rawVer);
  const waitPath = c.project.at('migration-wait.json');
  const waitNote = tryJson(waitPath);
  if (waitNote && waitNote.version !== verStr) rmSync(waitPath, { force: true });
  if (ownership?.pendingStop && ownership.pendingStop.version !== verStr) {
    const cleaned = { ...ownership, pendingStop: null };
    writeJson(ownerPath, cleaned);
    c.ownership = cleaned;
    return cleaned;
  }
  return ownership;
}

function finishPendingStop(c, binding, profile, ownerPath, ownership, rawVer) {
  const owner = { deviceId: binding.deviceId, runId: c.runId };
  if (!ownership?.pendingStop || ownership.pendingStop.runId !== c.runId || holdsLock(profile, owner)) return;
  if (ownership.pendingStop.version !== String(rawVer)) {
    writeJson(ownerPath, { ...ownership, pendingStop: null, baselineLocked: false });
    return;
  }
  const { reason, actions } = ownership.pendingStop;
  writeJson(ownerPath, { ...ownership, pendingStop: null, baselineLocked: false });
  unlockLocal(c, binding.sheetId, binding.deviceId);
  stop(reason, ...(actions ?? []));
}

// Point 2 (A3): On version 1, only show rename text once the SAME stop has been seen
// >= 15 minutes ago on a fresh read that still says version 1 AND >= 15 minutes after any save of this command!
function stopWithRenameWait(c, binding, rows, profile, ownerPath, ownership, stopKey, reason) {
  const waitPath = c.project.at('migration-wait.json');
  const saved = tryJson(waitPath);
  const sameStop = saved && saved.version === '1' && saved.key === stopKey && isIsoTime(saved.firstSeenAt);
  if (!sameStop) {
    writeJson(waitPath, { version: '1', key: stopKey, firstSeenAt: c.now });
    return stopReleasing(c, binding, rows, profile, ownerPath, ownership, reason, [
      `Stop everything that uses the Sheet, wait ${VERSION_WINDOW_MINUTES} minutes, then ${AGAIN_MIGRATE.toLowerCase()}.`,
    ]);
  }
  const elapsedSeen = minutesSince(saved.firstSeenAt, c.now);
  const elapsedSave = ownership?.lastSaveAt ? minutesSince(ownership.lastSaveAt, c.now) : Infinity;
  const inFlight = underWayWaitLeft(c.saves, c.now);
  const minElapsed = Math.min(elapsedSeen, elapsedSave);
  const left = Math.max(minElapsed < VERSION_WINDOW_MINUTES ? Math.ceil(VERSION_WINDOW_MINUTES - minElapsed) : 0, inFlight?.left ?? 0);
  if (left > 0) {
    return stopReleasing(c, binding, rows, profile, ownerPath, ownership, reason, [
      `Stop everything that uses the Sheet, wait ${left} more minute${left === 1 ? '' : 's'}, then ${AGAIN_MIGRATE.toLowerCase()}.`,
    ]);
  }
  return stopReleasing(c, binding, rows, profile, ownerPath, ownership, reason, [R4_START_OVER]);
}

function sheetMayShowRun(input, runId) {
  if (Array.isArray(input?.tabNames) && !input.tabNames.includes('Profile')) return false;
  try {
    const values = assemblePages('Profile', input.tabs.Profile.pages);
    const { keyAt, valAt } = profileCols(values);
    if (keyAt < 0 || valAt < 0) return false;
    const lock = values.slice(1).find((r) => r?.[keyAt] === 'lock')?.[valAt];
    return Boolean(lock) && JSON.parse(lock).run === runId;
  } catch {
    return true;
  }
}

function letGo(c, result) {
  if (!c.locks.root) return result;
  try {
    if (!c.keepLocks && c.binding && !sheetMayShowRun(c.input, c.runId)) {
      const holder = localLockState(c.binding.sheetId, c.locks)?.holder;
      if (holder?.runId === c.runId) unlockLocal(c, c.binding.sheetId, holder.deviceId);
    }
    if (!holdsLocalLock(c.runId, c.locks)) return result;
  } catch {
    return result;
  }
  const held = `This run still holds its lock · go on in this thread, or in a new one after ${STALE_AFTER_MINUTES} minutes`;
  return result.screen ? { ...result, screen: c.showWith([held]) } : { ...result, reason: `${result.reason} ${held}.` };
}

// ---- Timing helper ----------------------------------------------------------

function minutesSince(iso, now) {
  if (typeof iso !== 'string' || !iso) return Infinity;
  const diff = (Date.parse(now) - Date.parse(iso)) / 60000;
  return Number.isFinite(diff) ? diff : Infinity;
}

// ---- Sheet reading, tab IDs, row digests & validation -----------------------

function accountsFromInput(input, expectedMailbox) {
  if (Array.isArray(input.accounts)) return input.accounts;
  if (isObject(input.accounts) && Array.isArray(input.accounts.drive)) {
    const { drive, gmail } = input.accounts;
    if (Array.isArray(gmail) && expectedMailbox && (!gmail.includes(expectedMailbox) || !drive.includes(expectedMailbox))) {
      return drive.length ? drive : gmail;
    }
    return drive;
  }
  return [];
}

function checkTabIdsAndColumns(input) {
  const { tabNames, allTabNames, tabIds, tabColumns, tabs } = input;
  const names = Array.isArray(allTabNames) ? allTabNames : tabNames;
  if (!Array.isArray(tabNames) || !Array.isArray(names) || !names.length) {
    stop('The list of tabs in the Sheet was not provided', 'Read the Sheet metadata and rows again.');
  }
  if (!isObject(tabIds)) {
    stop('The connected app did not provide numeric tab IDs, so the Sheet cannot be updated safely',
      'Use a Drive or Sheets tool that reports and sets numeric tab IDs.');
  }
  const seenIds = new Set();
  for (const name of names) {
    const id = tabIds[name];
    if (!Number.isInteger(id) || id < 0) {
      stop(`The connected app did not give a valid numeric tab ID for “${external(name, 80)}”`,
        'Use a Drive or Sheets tool that reports numeric tab IDs for every tab.');
    }
    if (seenIds.has(id)) {
      stop('Two tabs reported the same numeric tab ID', 'Read the Sheet metadata again.');
    }
    seenIds.add(id);
  }
  const colOf = (tab) => {
    if (isObject(tabColumns) && Number.isInteger(tabColumns[tab])) return tabColumns[tab];
    const lastPage = tabs?.[tab]?.pages?.at(-1);
    if (Number.isInteger(lastPage?.grid?.columns)) return lastPage.grid.columns;
    return undefined;
  };
  const jobsCols = colOf('Jobs');
  if (!Number.isInteger(jobsCols) || jobsCols < 1) {
    stop('The connected app did not report the grid column count of Jobs, so columns cannot be inserted safely',
      'Read the Sheet metadata with column counts and try again.');
  }
  const histCols = tabNames.includes(APPLICATION_HISTORY_TAB) ? colOf(APPLICATION_HISTORY_TAB) : undefined;
  return { allNames: names, jobsCols, histCols };
}

function readAllTabs(input) {
  const { tabNames, tabs } = input;
  if (!Array.isArray(tabNames) || !isObject(tabs)) return null;
  const rows = {};
  for (const tab of ALL_TAB_NAMES) {
    if (!tabNames.includes(tab)) continue;
    if (!tabs?.[tab]?.pages) return null;
    rows[tab] = assemblePages(tab, tabs[tab].pages);
  }
  return rows;
}

function makeSnapshot(rawTabs, tabList = Object.keys(rawTabs)) {
  return {
    tabs: Object.fromEntries(tabList.filter((t) => rawTabs[t]).map((tab) => {
      const vals = rawTabs[tab];
      const size = Math.max(1, vals.length);
      return [tab, { pages: [{ startRow: 1, count: size, values: vals, more: false, grid: { before: size, after: size } }] }];
    })),
  };
}

function pickUnusedTabId(sheetId, usedIds, salt = '') {
  const used = new Set(usedIds);
  const hashHex = sha256(`${sheetId}\u0000${APPLICATION_HISTORY_TAB}${salt}`).slice(0, 8);
  let id = (parseInt(hashHex, 16) % 1900000000) + 100000;
  while (used.has(id)) id += 1;
  return id;
}

function hasAllThreeJobHeadersOnce(headerRow) {
  if (!Array.isArray(headerRow)) return false;
  return NEW_JOB_COLUMNS.every((col) => {
    const idx = headerRow.indexOf(col);
    return idx >= 0 && idx === headerRow.lastIndexOf(col);
  });
}

// R8: Strip our three added columns by header name (never by saved index).
function normalizeJobsRowForDigest(row, headerRow) {
  if (!hasAllThreeJobHeadersOnce(headerRow)) return trimmedRow(row);
  const skip = new Set(NEW_JOB_COLUMNS.map((col) => headerRow.indexOf(col)));
  const out = [];
  for (let i = 0; i < row.length; i += 1) {
    if (!skip.has(i)) out.push(row[i]);
  }
  return trimmedRow(out);
}

// Digest every cell of every v1 tab, excluding only Profile.lock and the 3 inserted Jobs columns
// (found by header name). Update never writes to Applications or any other existing cell (Point 1).
function computeRowDigests(rawTabs) {
  const result = {};
  for (const tab of TAB_NAMES) {
    const vals = rawTabs[tab] ?? [];
    const header = vals[0] ?? [];
    const headerNorm = tab === 'Jobs' ? normalizeJobsRowForDigest(header, header) : trimmedRow(header);
    const idCol = header.indexOf(tabsForVersion(1)[tab].id);
    const rowsMap = {};
    let count = 0;
    for (let i = 1; i < vals.length; i += 1) {
      const row = vals[i];
      if (blank(row)) continue;
      const key = idCol >= 0 ? String(row[idCol] ?? '') : String(i);
      if (tab === 'Profile' && key === 'lock') continue;
      const norm = tab === 'Jobs' ? normalizeJobsRowForDigest(row, header) : trimmedRow(row);
      const id = Object.hasOwn(rowsMap, key) ? `${key}#${i}` : key;
      rowsMap[id] = digestOf(norm);
      count += 1;
    }
    result[tab] = { header: digestOf(headerNorm), count, rows: rowsMap };
  }
  return result;
}

function compareRowDigests(expected, actual) {
  for (const tab of TAB_NAMES) {
    const exp = expected[tab];
    const act = actual[tab];
    if (!exp || !act) return `The ${tab} tab is missing from the digest comparison.`;
    if (exp.header !== act.header) return `The ${tab} tab header row changed during migration.`;
    if (exp.count !== act.count) return `Rows were added to or removed from the ${tab} tab during migration.`;
    const expKeys = Object.keys(exp.rows).sort(cmpStr);
    const actKeys = Object.keys(act.rows).sort(cmpStr);
    if (expKeys.length !== actKeys.length || expKeys.some((k, i) => k !== actKeys[i])) {
      return `The ${tab} tab row IDs changed during migration.`;
    }
    for (const k of expKeys) {
      if (exp.rows[k] !== act.rows[k]) {
        return `A cell in the ${tab} tab changed during migration.`;
      }
    }
  }
  return null;
}

// Validate every entry of every job's v1 JSON history before changing anything.
function validateV1HistoryEntries(jobs) {
  for (const job of jobs) {
    for (const entry of job.history ?? []) {
      if (!isObject(entry)) {
        stop(`Job ${job.jobId} has a history entry that is not an object`, 'Ask whoever set up Tapjob to inspect that job’s history cell.');
      }
      for (const key of Object.keys(entry)) {
        if (!ALLOWED_V1_ENTRY_KEYS.has(key)) {
          stop(`Job ${job.jobId} has a history entry with a field that no ApplicationHistory column can hold`,
            'Ask whoever set up Tapjob to inspect that job’s history cell before updating.');
        }
      }
      for (const key of REQUIRED_V1_ENTRY_KEYS) {
        if (typeof entry[key] !== 'string' || entry[key].length > MAX_CELL_CHARS) {
          stop(`Job ${job.jobId} has a history entry with a value that no ApplicationHistory column can hold`,
            'Ask whoever set up Tapjob to inspect that job’s history cell before updating.');
        }
      }
      if (entry.confidence === NOT_KEPT) {
        stop(`Job ${job.jobId} has a history entry with the reserved confidence value`,
          'Ask whoever set up Tapjob to inspect that job’s history cell before updating.');
      }
      if (Object.hasOwn(entry, 'was') && (typeof entry.was !== 'string' || entry.was.length > MAX_CELL_CHARS)) {
        stop(`Job ${job.jobId} has a history entry with a value that no ApplicationHistory column can hold`,
          'Ask whoever set up Tapjob to inspect that job’s history cell before updating.');
      }
    }
  }
}

function buildMigrationRow(job, fields, now) {
  const base = {
    jobId: job.jobId,
    position: fields.position,
    date: fields.date,
    outcome: fields.outcome,
    confidence: fields.confidence,
    source: fields.source,
    postingMatch: postingMatchFor(job, { confidence: fields.confidence }),
    role: fields.role ?? '',
    recordedAt: now,
    replaces: [...new Set(fields.replaces ?? [])].sort(),
    answerTo: '',
  };
  return { ...base, eventId: eventIdFor(base) };
}

function rootOutcomeOf(row, byId) {
  const visited = new Set();
  const roots = [];
  const walk = (id) => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = byId.get(id);
    if (!node) return;
    const parents = node.replaces.filter((p) => byId.has(p));
    if (!parents.length) {
      roots.push(node);
      return;
    }
    for (const p of parents) walk(p);
  };
  for (const id of row.replaces) walk(id);
  roots.sort((a, b) => a.position - b.position || cmpStr(a.eventId, b.eventId));
  return roots[0]?.outcome;
}

// R9: Match existing rows to JSON entries by what they are (event ID and chain), not by index.
// Re-adds any deleted row anywhere in the sequence with a position preserving entry order;
// if existing rows cannot fit the JSON entries, returns `{ ok: false, reason }` so caller stops naming R4.
function planMigrationRowsForJob(job, existingRows, oldHistoryText, { now }) {
  const entries = job.history ?? [];
  const existingById = new Map();
  for (const r of existingRows) {
    if (r.eventId !== eventIdFor(r)) {
      return { ok: false, reason: `Job ${job.jobId} has an ApplicationHistory row whose ID does not match its contents` };
    }
    existingById.set(r.eventId, r);
  }

  // 1. Restore any missing `notKept` parent row referenced by an existing row's `replaces`.
  const restored = [];
  const allById = new Map(existingById);
  for (const r of existingRows) {
    for (const parentId of r.replaces) {
      if (allById.has(parentId)) continue;
      let found = null;
      for (const e of entries) {
        if (!Object.hasOwn(e, 'was')) continue;
        const cand = buildMigrationRow(job, {
          position: r.position, date: e.date, outcome: e.was, confidence: NOT_KEPT, source: e.source, role: '', replaces: [],
        }, now);
        if (cand.eventId === parentId) {
          found = cand;
          break;
        }
      }
      if (!found) {
        return { ok: false, reason: `Job ${job.jobId} has an ApplicationHistory row replacing a missing row that does not fit its history cell` };
      }
      restored.push(found);
      allById.set(found.eventId, found);
    }
  }

  const workingRows = [...existingRows, ...restored];
  const replacedIds = new Set(workingRows.flatMap((r) => r.replaces));
  const currentRows = workingRows
    .filter((r) => !replacedIds.has(r.eventId))
    .sort((a, b) => a.position - b.position || cmpStr(a.eventId, b.eventId));

  if (currentRows.length > entries.length) {
    return { ok: false, reason: `Job ${job.jobId} already has more current ApplicationHistory rows than entries in its history cell` };
  }

  const toAdd = [...restored];
  const addRow = (row) => {
    if (!allById.has(row.eventId)) {
      toAdd.push(row);
      allById.set(row.eventId, row);
    }
  };

  // 2. Match existing current rows to entries by content and chain (NOT by index),
  //    requiring that any unmatched entries between two matched rows actually fit
  //    into free integer positions strictly between those rows' positions!
  const usedPositions = new Set(workingRows.map((r) => r.position));
  const availBetween = (lo, hi) => {
    let count = 0;
    for (let p = lo + 1; p < hi; p += 1) if (!usedPositions.has(p)) count += 1;
    return count;
  };
  const matchKindOf = (cur, e) => {
    const curHasWas = cur.replaces.length > 0;
    const curWas = curHasWas ? rootOutcomeOf(cur, allById) : undefined;
    const entryHasWas = Object.hasOwn(e, 'was');
    if (cur.confidence !== NOT_KEPT
      && cur.source === e.source && cur.date === e.date
      && cur.outcome === e.outcome && cur.confidence === e.confidence
      && (curHasWas ? entryHasWas && curWas === e.was : !entryHasWas)) {
      return 'exact';
    }
    if (cur.confidence === NOT_KEPT && cur.replaces.length === 0
      && entryHasWas && cur.source === e.source && cur.date === e.date && cur.outcome === e.was) {
      return 'halfWas';
    }
    if (cur.confidence !== NOT_KEPT && entryHasWas
      && cur.source === e.source && cur.date === e.date
      && (curHasWas ? curWas === e.was : cur.outcome === e.was)) {
      return 'settled';
    }
    return null;
  };

  // DP over (rIdx, eIdx): find the highest-scoring feasible matching of all currentRows[0..m-1]
  // to strictly increasing indices in entries[0..n-1] such that every gap fits in free positions.
  const m = currentRows.length;
  const n = entries.length;
  const matchedEntryToRow = new Map();
  const matchKind = new Map();
  if (m > 0) {
    // Score favors: exact > halfWas > settled, and staying at cur.position - 1.
    const kindScore = { exact: 30, halfWas: 20, settled: 10 };
    const dp = Array.from({ length: m }, () => new Array(n).fill(-Infinity));
    const prev = Array.from({ length: m }, () => new Array(n).fill(-1));
    const kindAt = Array.from({ length: m }, () => new Array(n).fill(null));

    for (let rIdx = 0; rIdx < m; rIdx += 1) {
      const cur = currentRows[rIdx];
      const maxE = n - (m - rIdx);
      for (let eIdx = rIdx; eIdx <= maxE; eIdx += 1) {
        const k = matchKindOf(cur, entries[eIdx]);
        if (!k) continue;
        const bonus = kindScore[k] + (eIdx === cur.position - 1 ? 5 : 0);
        if (rIdx === 0) {
          if (availBetween(0, cur.position) >= eIdx) {
            dp[0][eIdx] = bonus;
            kindAt[0][eIdx] = k;
          }
        } else {
          const prevPos = currentRows[rIdx - 1].position;
          let best = -Infinity;
          let bestP = -1;
          for (let pe = rIdx - 1; pe < eIdx; pe += 1) {
            if (dp[rIdx - 1][pe] === -Infinity) continue;
            const gap = eIdx - pe - 1;
            if (gap > 0 && availBetween(prevPos, cur.position) < gap) continue;
            if (dp[rIdx - 1][pe] + bonus > best) {
              best = dp[rIdx - 1][pe] + bonus;
              bestP = pe;
            }
          }
          if (bestP >= 0) {
            dp[rIdx][eIdx] = best;
            prev[rIdx][eIdx] = bestP;
            kindAt[rIdx][eIdx] = k;
          }
        }
      }
    }

    let bestEnd = -1;
    let bestTotal = -Infinity;
    for (let eIdx = m - 1; eIdx < n; eIdx += 1) {
      if (dp[m - 1][eIdx] > bestTotal) {
        bestTotal = dp[m - 1][eIdx];
        bestEnd = eIdx;
      }
    }
    if (bestEnd < 0) {
      return { ok: false, reason: `Job ${job.jobId} has recorded ApplicationHistory rows that do not fit its current history cell` };
    }
    let eCursor = bestEnd;
    for (let rIdx = m - 1; rIdx >= 0; rIdx -= 1) {
      matchedEntryToRow.set(eCursor, currentRows[rIdx]);
      matchKind.set(eCursor, kindAt[rIdx][eCursor]);
      eCursor = prev[rIdx][eCursor];
    }
  }

  // Emit follow-up rows for half-copied `was` and v1-settled matched rows.
  for (const [eIdx, cur] of matchedEntryToRow.entries()) {
    const kind = matchKind.get(eIdx);
    const e = entries[eIdx];
    if (kind === 'halfWas') {
      addRow(buildMigrationRow(job, {
        position: cur.position, date: e.date, outcome: e.outcome, confidence: e.confidence,
        source: e.source, role: '', replaces: [cur.eventId],
      }, now));
    } else if (kind === 'settled') {
      addRow(buildMigrationRow(job, {
        position: cur.position, date: e.date, outcome: e.outcome, confidence: e.confidence,
        source: e.source, role: cur.role ?? '', replaces: [cur.eventId],
      }, now));
    }
  }

  // 3. Assign positions for unmatched entries (deleted earlier/middle rows OR new rows at end)
  //    strictly between their matched neighbors' positions so reconstructed order equals entries[].
  const assignedPos = new Map([...matchedEntryToRow.entries()].map(([idx, cur]) => [idx, cur.position]));

  let eIdx = 0;
  while (eIdx < entries.length) {
    if (assignedPos.has(eIdx)) {
      eIdx += 1;
      continue;
    }
    let runEnd = eIdx;
    while (runEnd < entries.length && !assignedPos.has(runEnd)) runEnd += 1;
    const prevPos = eIdx > 0 ? assignedPos.get(eIdx - 1) : 0;
    const nextPos = runEnd < entries.length ? assignedPos.get(runEnd) : Infinity;
    const count = runEnd - eIdx;

    if (Number.isFinite(nextPos)) {
      // Must fit `count` strictly increasing integers in (prevPos, nextPos) not in usedPositions.
      const avail = [];
      for (let p = prevPos + 1; p < nextPos; p += 1) {
        if (!usedPositions.has(p)) avail.push(p);
      }
      if (avail.length < count) {
        return { ok: false, reason: `Job ${job.jobId} cannot fit a missing ApplicationHistory row in its original order` };
      }
      // Prefer exact `k + 1` when available and strictly monotonic, else pack from `avail`.
      let cursor = 0;
      for (let k = eIdx; k < runEnd; k += 1) {
        const want = k + 1;
        const idxWant = avail.indexOf(want, cursor);
        if (idxWant >= 0 && avail.length - idxWant >= runEnd - k) {
          assignedPos.set(k, want);
          usedPositions.add(want);
          cursor = idxWant + 1;
        } else {
          const p = avail[cursor];
          assignedPos.set(k, p);
          usedPositions.add(p);
          cursor += 1;
        }
      }
    } else {
      let maxPos = Math.max(prevPos, ...workingRows.map((r) => r.position), 0);
      for (let k = eIdx; k < runEnd; k += 1) {
        maxPos += 1;
        assignedPos.set(k, maxPos);
        usedPositions.add(maxPos);
      }
    }
    eIdx = runEnd;
  }

  for (let i = 0; i < entries.length; i += 1) {
    if (matchedEntryToRow.has(i)) continue;
    const e = entries[i];
    const pos = assignedPos.get(i);
    if (Object.hasOwn(e, 'was')) {
      const row1 = buildMigrationRow(job, {
        position: pos, date: e.date, outcome: e.was, confidence: NOT_KEPT,
        source: e.source, role: '', replaces: [],
      }, now);
      const row2 = buildMigrationRow(job, {
        position: pos, date: e.date, outcome: e.outcome, confidence: e.confidence,
        source: e.source, role: '', replaces: [row1.eventId],
      }, now);
      addRow(row1);
      addRow(row2);
    } else {
      addRow(buildMigrationRow(job, {
        position: pos, date: e.date, outcome: e.outcome, confidence: e.confidence,
        source: e.source, role: '', replaces: [],
      }, now));
    }
  }

  const finalRows = [...existingRows, ...toAdd];
  if (finalRows.length > MAX_MIGRATION_ROWS_PER_JOB) {
    stop(`Job ${job.jobId} needs ${finalRows.length} ApplicationHistory rows, which exceeds the migration limit of ${MAX_MIGRATION_ROWS_PER_JOB}`,
      'Migration takes at most 500 rows per job.');
  }

  const targetHistoryRows = formatHistoryRows(oldHistoryText, finalRows);
  if (targetHistoryRows.length > MAX_CELL_CHARS) {
    stop(`Job ${job.jobId} exceeds the ${MAX_CELL_CHARS}-character historyRows cell limit`,
      'Ask whoever set up Tapjob to inspect that job’s history.');
  }
  for (const r of toAdd) {
    for (const val of Object.values(r)) {
      const s = Array.isArray(val) ? JSON.stringify(val) : String(val ?? '');
      if (s.length > MAX_CELL_CHARS) {
        stop(`Job ${job.jobId} exceeds the ${MAX_CELL_CHARS}-character cell limit`,
          'Ask whoever set up Tapjob to inspect that job’s history.');
      }
    }
  }

  return { ok: true, toAdd, finalRows, targetHistoryRows };
}

// ---- R5 + Point 1: Shared v1/v2 parity comparison (decisions + warnings + queue) ------

function sameHistoryEntries(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (!isObject(x) || !isObject(y)) return false;
    const xKeys = Object.keys(x).sort(cmpStr);
    const yKeys = Object.keys(y).sort(cmpStr);
    if (xKeys.length !== yKeys.length || xKeys.some((k, j) => k !== yKeys[j])) return false;
    for (const k of xKeys) if (x[k] !== y[k]) return false;
  }
  return true;
}

// Count unique jobs whose explicit `historyWarning` in `evidence` has no standing `history`
// blocker on version 1, so version 2 will ask about it again once.
function reopenedWarningJobCount(storeV1) {
  const jobIds = new Set();
  for (const app of storeV1.applications) {
    if (app.state === 'failed') continue;
    if (app.blockers.includes('history')) continue;
    if (openExplicitWarnings(app).length > 0) jobIds.add(app.jobId);
  }
  return jobIds.size;
}

// Point 1:
// - `direction === 'rollback'`: strict equality between v1 and v2 (refuses if v1 would hold anything less).
// - `direction === 'forward'`: v2 may hold more than v1 ONLY because an explicit `historyWarning` in
//   `evidence` has no standing `history` blocker on v1 (evaluated via `storeV1` with `schemaVersion: 2`),
//   and for NO other reason, and NEVER less than raw v1!
function verifyV1V2Parity(rawTabs, now, { direction = 'forward' } = {}) {
  let storeV1;
  let storeV2;
  try {
    const snapV1 = makeSnapshot(rawTabs, TAB_NAMES);
    snapV1.tabs.Profile.pages[0].values = substituteProfileVersion(rawTabs.Profile, '1');
    storeV1 = loadStore(snapV1, { tabs: TAB_NAMES, versions: [1] });
  } catch (error) {
    return { ok: false, reason: `Version 1 read check failed: ${error.message}` };
  }

  try {
    const rawCopy = Object.fromEntries(ALL_TAB_NAMES.filter((t) => rawTabs[t]).map((t) => [t, rawTabs[t].map((r) => [...r])]));
    rawCopy.Profile = substituteProfileVersion(rawCopy.Profile, '2');
    storeV2 = simulateStore(rawCopy, {}, { tabs: ALL_TAB_NAMES, versions: [2] });
  } catch (error) {
    return { ok: false, reason: `Version 2 read check failed: ${error.message}` };
  }

  // Reference store for warning-sensitive checks: strict raw v1 for rollback;
  // for forward update, v1 evaluated with v2's explicit-evidence warning rule (exact and only allowed difference).
  const refStore = direction === 'forward'
    ? { ...storeV1, profile: { ...storeV1.profile, schemaVersion: 2 } }
    : storeV1;
  const refWarnVer = direction === 'forward' ? 2 : 1;

  if (storeV1.jobs.length !== storeV2.jobs.length) {
    return { ok: false, reason: 'Job counts differ between version 1 and version 2.' };
  }
  for (let i = 0; i < storeV1.jobs.length; i += 1) {
    const j1 = storeV1.jobs[i];
    const j2 = storeV2.jobs[i];
    if (j1.jobId !== j2.jobId) return { ok: false, reason: 'Job order differs between version 1 and version 2.' };
    if (storeV2.historyIntegrity?.get(j2.jobId)?.whole !== true) {
      return { ok: false, reason: `Job ${j2.jobId} is not whole in version 2.` };
    }
    if (!sameHistoryEntries(j2.history, j1.history)) {
      return { ok: false, reason: `Job ${j2.jobId} history from ApplicationHistory does not equal its JSON history cell.` };
    }
    if (digestOf(priorAttempt(storeV2, j2)) !== digestOf(priorAttempt(storeV1, j1))) {
      return { ok: false, reason: `Job ${j2.jobId} priorAttempt differs between version 1 and version 2.` };
    }
    if (openHistory(j2) !== openHistory(j1)) {
      return { ok: false, reason: `Job ${j2.jobId} openHistory differs between version 1 and version 2.` };
    }
    const h1 = holders(storeV1, storeV1.jobs, j1, now).map((j) => j.jobId);
    const h2 = holders(storeV2, storeV2.jobs, j2, now).map((j) => j.jobId);
    if (digestOf(h2) !== digestOf(h1)) {
      return { ok: false, reason: `Job ${j2.jobId} holders differ between version 1 and version 2.` };
    }
    if (digestOf(employerReservation(storeV2, j2, { now })) !== digestOf(employerReservation(storeV1, j1, { now }))) {
      return { ok: false, reason: `Job ${j2.jobId} employerReservation differs between version 1 and version 2.` };
    }
    const tRef = toldApplied(refStore, j1).map((j) => j.jobId);
    const t2 = toldApplied(storeV2, j2).map((j) => j.jobId);
    if (digestOf(t2) !== digestOf(tRef)) {
      return { ok: false, reason: `Job ${j2.jobId} open site warnings (toldApplied) differ between version 1 and version 2.` };
    }
    if (direction === 'forward') {
      const tRaw1 = toldApplied(storeV1, j1).map((j) => j.jobId);
      if (tRaw1.some((id) => !t2.includes(id))) {
        return { ok: false, reason: `Job ${j2.jobId} would hold fewer site warnings on version 2 than on version 1.` };
      }
    }
  }

  // R5: Compare every application's open site warnings, blockers, and rulesOut.
  if (storeV1.applications.length !== storeV2.applications.length) {
    return { ok: false, reason: 'Application counts differ between version 1 and version 2.' };
  }
  for (let i = 0; i < storeV1.applications.length; i += 1) {
    const a1 = storeV1.applications[i];
    const a2 = storeV2.applications[i];
    if (a1.applicationId !== a2.applicationId) {
      return { ok: false, reason: 'Application order differs between version 1 and version 2.' };
    }
    if (hasOpenSiteWarning(a2, { version: 2 }) !== hasOpenSiteWarning(a1, { version: refWarnVer })) {
      return { ok: false, reason: `Application ${a2.applicationId} site warning state differs between version 1 and version 2.` };
    }
    if (direction === 'forward' && hasOpenSiteWarning(a1, { version: 1 }) && !hasOpenSiteWarning(a2, { version: 2 })) {
      return { ok: false, reason: `Application ${a2.applicationId} would lose a version 1 site warning on version 2.` };
    }
    if (digestOf(a2.blockers) !== digestOf(a1.blockers)) {
      return { ok: false, reason: `Application ${a2.applicationId} blockers differ between version 1 and version 2.` };
    }
    if (rulesOut(storeV2, a2, now) !== rulesOut(refStore, a1, now)) {
      return { ok: false, reason: `Application ${a2.applicationId} history hold (rulesOut) differs between version 1 and version 2.` };
    }
    if (direction === 'forward' && rulesOut(storeV1, a1, now) && !rulesOut(storeV2, a2, now)) {
      return { ok: false, reason: `Application ${a2.applicationId} would be freed on version 2.` };
    }
  }

  // R5: Compare `barred(store, job, now)` across every job and `queue(store, listId, now)`
  // across every list in Jobs (uses shared approval/offer functions directly).
  const normBarred = (b) => (b ? {
    kind: b.kind,
    open: Boolean(b.open),
    askIds: (b.ask ?? []).map((a) => a.jobId).sort(),
  } : null);
  for (let i = 0; i < storeV1.jobs.length; i += 1) {
    const bRef = normBarred(barred(refStore, storeV1.jobs[i], now));
    const b2 = normBarred(barred(storeV2, storeV2.jobs[i], now));
    if (digestOf(b2) !== digestOf(bRef)) {
      return { ok: false, reason: `Job ${storeV2.jobs[i].jobId} approval decision (barred) differs between version 1 and version 2.` };
    }
    if (direction === 'forward' && barred(storeV1, storeV1.jobs[i], now) && !b2) {
      return { ok: false, reason: `Job ${storeV2.jobs[i].jobId} would be unbarred on version 2.` };
    }
  }
  const listIds = [...new Set(storeV1.jobs.map((j) => j.listId).filter(Boolean))];
  for (const listId of listIds) {
    const qRef = queue(refStore, listId, now);
    const q2 = queue(storeV2, listId, now);
    const normQ = (q) => ({
      chosen: q.chosen.map((j) => j.jobId),
      left: q.left.map((item) => item.jobId),
    });
    if (digestOf(normQ(q2)) !== digestOf(normQ(qRef))) {
      return { ok: false, reason: `Approval queue for list ${listId} differs between version 1 and version 2.` };
    }
    if (direction === 'forward') {
      const qRaw1Chosen = new Set(queue(storeV1, listId, now).chosen.map((j) => j.jobId));
      if (q2.chosen.some((j) => !qRaw1Chosen.has(j.jobId))) {
        return { ok: false, reason: `Approval queue for list ${listId} would choose a job on version 2 that version 1 held.` };
      }
    }
  }

  return { ok: true, storeV1, storeV2 };
}

function canRollBack(rawTabs, now) {
  const jobsHeader = rawTabs.Jobs?.[0] ?? [];
  if (!jobsHeader.includes('history')) {
    return { ok: false, reason: 'This Sheet was created at version 2 without the old history column and has no way back to version 1.' };
  }
  const parity = verifyV1V2Parity(rawTabs, now, { direction: 'rollback' });
  if (!parity.ok) {
    // Point 7 (O5): If ONLY reopened v1-cleared site warnings stand in the way of going back,
    // tell the person to answer them first ("did not apply" opens the way back again; any other answer closes it).
    const fwd = verifyV1V2Parity(rawTabs, now, { direction: 'forward' });
    if (fwd.ok && !fwd.storeV2.applicationHistory.some((r) => r.answerTo !== '')) {
      const reopened = reopenedWarningJobCount(fwd.storeV1);
      if (reopened > 0) {
        return {
          ok: false,
          onlyReopenedWarnings: true,
          reason: `${reopened} site warning${reopened === 1 ? '' : 's'} that reopened on version 2 ${reopened === 1 ? 'is' : 'are'} still unanswered`,
          actions: [
            'Answer those site warnings first: answering “did not apply” opens the way back to version 1 again; any other answer records new version 2 history and closes the way back.',
          ],
        };
      }
    }
    return parity;
  }
  if (parity.storeV2.applicationHistory.some((r) => r.answerTo !== '')) {
    return { ok: false, reason: 'New version 2 answer history has been recorded, so the Sheet can no longer go back to version 1.' };
  }
  return parity;
}

// ---- Version cell update (ALWAYS written alone) -----------------------------

function versionCellOp(c, binding, rows, nextVersion) {
  const profileTable = parseTable('Profile', rows.Profile);
  const options = { interpretsInput: c.input.interpretsInput };
  return emitSave(c, `version:${nextVersion}`, [{
    op: 'updateCells',
    sheetId: binding.sheetId,
    cells: cellUpdates('Profile', profileTable, 'schemaVersion', { value: String(nextVersion) }, options),
  }]);
}

// ---- Readable columns helper (Step 6 & rollback blanking/restoring) ---------

function readableColumnCells(c, rawTabs, storeV2, { blankAll = false } = {}) {
  const jobsTable = parseTable('Jobs', rawTabs.Jobs, { version: 2 });
  const options = { interpretsInput: c.input.interpretsInput, version: 2 };
  const texts = blankAll ? null : readableTextsForStore(storeV2);
  const cells = [];
  for (const job of storeV2.jobs) {
    const wantStatus = blankAll ? '' : texts.get(job.jobId).applicationStatus;
    const wantEmp = blankAll ? '' : texts.get(job.jobId).employerHistory;
    const changes = {};
    if (job.applicationStatus !== wantStatus) changes.applicationStatus = wantStatus;
    if (job.employerHistory !== wantEmp) changes.employerHistory = wantEmp;
    if (Object.keys(changes).length) {
      cells.push(...cellUpdates('Jobs', jobsTable, job.jobId, changes, options));
    }
  }
  return cells;
}

// ---- Ownership & structural inspection (R3, R4, R13) ------------------------

// Returns:
// - `{ ok: true, hasOurStructure, voidedOldRecord }`
// - `{ ok: false, reason, actions }` (never suggests renaming on v2 or 2-to-1!)
function inspectOwnership(binding, ownership, allNames, tabIds, rawTabs, rawVer, now) {
  const jobsHeader = rawTabs.Jobs?.[0] ?? [];
  const hasHistTab = allNames.includes(APPLICATION_HISTORY_TAB);
  const presentNewCols = NEW_JOB_COLUMNS.filter((col) => jobsHeader.includes(col));

  // No ownership record in this folder
  if (!ownership) {
    if (rawVer === 2) {
      return {
        ok: false,
        missingOwnership: true,
        reason: 'This folder has no migration ownership record for this Sheet, so the way back to version 1 is not available from here',
        actions: ['Your Sheet stays at version 2. Run the way back from the folder that migrated it, or fix forward on version 2.'],
      };
    }
    if (rawVer === '2-to-1') {
      return {
        ok: false,
        missingOwnership: true,
        reason: 'This Sheet is at schema 2-to-1 and this folder has no migration ownership record for it',
        actions: ['Stop for supervised recovery. Leave the Sheet untouched and ask whoever set up Tapjob to inspect it.'],
      };
    }
    // rawVer === 1
    if (hasHistTab || presentNewCols.length) {
      return {
        ok: false,
        renameKey: 'lostRecord',
        reason: `This Sheet already has ${hasHistTab ? `a tab named ${APPLICATION_HISTORY_TAB}` : `column ${presentNewCols.join(', ')} in Jobs`}, and this folder has no migration ownership record for this Sheet`,
        actions: [R4_START_OVER],
      };
    }
    return { ok: true, hasOurStructure: false, voidedOldRecord: false };
  }

  if (ownership.sheetId !== binding.sheetId) {
    return {
      ok: false,
      reason: 'The migration ownership record in this folder belongs to another Sheet',
      actions: ['Ask whoever set up Tapjob to check .tapjob/migration.json.'],
    };
  }

  // R3: Tab with our ID is NOT present under the name ApplicationHistory
  if (!hasHistTab) {
    if (presentNewCols.length > 0) {
      if (rawVer === 1) {
        return {
          ok: false,
          renameKey: 'colsWithoutTab',
          reason: `The Jobs tab already has ${presentNewCols.join(', ')} while no ${APPLICATION_HISTORY_TAB} tab with our ID exists`,
          actions: [R4_START_OVER],
        };
      }
      return {
        ok: false,
        reason: `The ${APPLICATION_HISTORY_TAB} tab is missing from this Sheet`,
        actions: ['Restore the ApplicationHistory tab from the Sheet’s version history.'],
      };
    }

    // Neither ApplicationHistory nor any of the 3 Jobs headings exists!
    if (rawVer !== 1) {
      return {
        ok: false,
        reason: `The ${APPLICATION_HISTORY_TAB} tab is missing from this Sheet`,
        actions: ['Restore the ApplicationHistory tab from the Sheet’s version history.'],
      };
    }

    // R4: If another tab holds our old tabId (person renamed ApplicationHistory and the 3 columns to start over),
    // or the previous attempt finished/rolled back and the person renamed everything to start over:
    const renamedOurTab = Object.values(tabIds).includes(ownership.tabId);
    if (renamedOurTab || ownership.state !== 'migrating') {
      const waitSave = ownership.lastSaveAt ? minutesSince(ownership.lastSaveAt, now) : Infinity;
      if (waitSave < VERSION_WINDOW_MINUTES) {
        const left = Math.max(1, Math.ceil(VERSION_WINDOW_MINUTES - waitSave));
        return {
          ok: false,
          reason: `The previous migration record was cleared after renaming, and its last save was ${Math.max(0, Math.floor(waitSave))} minutes ago`,
          actions: [`Wait ${left} more minute${left === 1 ? '' : 's'}, then ${AGAIN_MIGRATE.toLowerCase()}.`],
        };
      }
      return { ok: true, hasOurStructure: false, voidedOldRecord: true };
    }
    return { ok: true, hasOurStructure: false, voidedOldRecord: false };
  }

  // `ApplicationHistory` tab exists: verify its ID matches our ownership record!
  if (tabIds[APPLICATION_HISTORY_TAB] !== ownership.tabId) {
    if (rawVer === 1) {
      return {
        ok: false,
        renameKey: 'foreignTabId',
        reason: `The ${APPLICATION_HISTORY_TAB} tab’s ID does not match this folder’s migration ownership record`,
        actions: [R4_START_OVER],
      };
    }
    return {
      ok: false,
      reason: `The ${APPLICATION_HISTORY_TAB} tab’s ID does not match this folder’s migration ownership record`,
      actions: ['Your Sheet stays as it is. Ask whoever set up Tapjob to inspect .tapjob/migration.json.'],
    };
  }
  if (!rawTabs[APPLICATION_HISTORY_TAB]) {
    return {
      ok: false,
      ...(rawVer === 1 && { renameKey: 'chartTab' }),
      reason: `The ${APPLICATION_HISTORY_TAB} tab is a chart or unreadable tab`,
      actions: rawVer === 1 ? [R4_START_OVER] : ['Ask whoever set up Tapjob to inspect the Sheet.'],
    };
  }

  // R3: Proof that the columns are ours = tab with our ID is there AND all 3 headings exist in Jobs EXACTLY ONCE,
  // AND ApplicationHistory has valid v2 headers.
  if (!hasAllThreeJobHeadersOnce(jobsHeader)) {
    return {
      ok: false,
      ...(rawVer === 1 && { renameKey: 'damagedHeaders' }),
      reason: 'The ApplicationHistory tab exists, but Jobs does not have all three version 2 headings exactly once',
      actions: rawVer === 1
        ? [R4_START_OVER]
        : ['Ask whoever set up Tapjob to restore the missing Jobs headings from the Sheet’s version history.'],
    };
  }

  const histRows = rawTabs[APPLICATION_HISTORY_TAB];
  let histHeadersValid = false;
  try {
    if (!histRows.every(blank)) {
      headerColumns(APPLICATION_HISTORY_TAB, histRows[0], { version: 2 });
      histHeadersValid = true;
    }
  } catch {
    histHeadersValid = false;
  }
  if (!histHeadersValid) {
    return {
      ok: false,
      ...(rawVer === 1 && { renameKey: 'badHistHeaders' }),
      reason: `Row 1 of ${APPLICATION_HISTORY_TAB} does not have valid version 2 headings`,
      actions: rawVer === 1
        ? [R4_START_OVER]
        : ['Restore row 1 of ApplicationHistory from the Sheet’s version history.'],
    };
  }

  return { ok: true, hasOurStructure: true, voidedOldRecord: false };
}

// Point 3 (A4): Digests for confirming a suspect mixed read on version 2.
// `full` covers EVERY cell of Jobs, Applications, ApplicationHistory, and Profile (excluding lock).
// `nonReadable` omits only applicationStatus and employerHistory so Step 6's own text fills do not
// invalidate a confirmed real state while any change to Jobs.history or other cells still restarts the check.
function mixedReadDigests(rows) {
  const { keyAt } = profileCols(rows.Profile ?? []);
  const profileNoLock = (rows.Profile ?? []).filter((r, i) => i === 0 || (keyAt >= 0 ? r?.[keyAt] !== 'lock' : true));
  const full = digestOf({
    profile: profileNoLock,
    jobs: rows.Jobs,
    applications: rows.Applications,
    applicationHistory: rows[APPLICATION_HISTORY_TAB],
  });
  const jobsHeader = rows.Jobs?.[0] ?? [];
  const skip = new Set(['applicationStatus', 'employerHistory'].map((h) => jobsHeader.indexOf(h)).filter((idx) => idx >= 0));
  const jobsNonReadable = (rows.Jobs ?? []).map((r) => r.filter((_, idx) => !skip.has(idx)));
  const nonReadable = digestOf({
    profile: profileNoLock,
    jobs: jobsNonReadable,
    applications: rows.Applications,
    applicationHistory: rows[APPLICATION_HISTORY_TAB],
  });
  return { full, nonReadable };
}

// ---- Migration flow (v1 -> v2) ----------------------------------------------

function runMigrate(c, binding, rows, rawVer, profile, ownership, { allNames, tabIds, jobsCols, histCols }) {
  const ownerPath = c.project.at('migration.json');
  const owner = { deviceId: binding.deviceId, runId: c.runId };

  ownership = clearWrongVersionNotes(c, ownerPath, ownership, rawVer);
  finishPendingStop(c, binding, profile, ownerPath, ownership, rawVer);

  if (rawVer === '2-to-1') {
    stop('A way back to version 1 is in progress on this Sheet',
      `${AGAIN_ROLLBACK} to finish or recover it.`);
  }

  // ---- Version 2: Step 6 (fill readable columns, verify, release locks) or already done ----
  if (rawVer === 2) {
    const storeV2 = loadStore(makeSnapshot(rows, ALL_TAB_NAMES), { tabs: ALL_TAB_NAMES, versions: [2] });
    if (ownership) {
      const ownCheck = inspectOwnership(binding, ownership, allNames, tabIds, rows, 2, c.now);
      if (!ownCheck.ok) {
        return stopReleasing(c, binding, rows, profile, ownerPath, ownership, ownCheck.reason, ownCheck.actions);
      }
      // R7 + Point 3: Suspect mixed read on v2 (first read refuses "read afresh"; second consecutive read
      // matching EVERY cell of Jobs, Applications, ApplicationHistory, and Profile without lock finishes!).
      if (ownership.state === 'migrating') {
        const expectedJobIds = Object.keys(ownership.rowDigests?.Jobs?.rows ?? {});
        const blankExisting = storeV2.jobs.find((j) => expectedJobIds.includes(j.jobId) && j.historyRows === '');
        const missingMigratedRows = Number.isInteger(ownership.migratedRowCount) && storeV2.applicationHistory.length < ownership.migratedRowCount;
        if (blankExisting || missingMigratedRows) {
          const { full, nonReadable } = mixedReadDigests(rows);
          if (ownership.confirmedMixedDigest !== nonReadable) {
            if (ownership.mixedReadDigest !== full) {
              const updatedOwn = { ...ownership, mixedReadDigest: full, confirmedMixedDigest: null };
              writeJson(ownerPath, updatedOwn);
              c.ownership = updatedOwn;
              const detail = blankExisting
                ? 'The Sheet read looked like mixed versions: Profile says version 2 while Jobs is missing historyRows'
                : 'The Sheet read looked like mixed versions: Profile says version 2 while ApplicationHistory has fewer rows than migrated';
              return stopReleasing(c, binding, rows, profile, ownerPath, updatedOwn, detail, [
                `Read the Sheet afresh and ${AGAIN_MIGRATE.toLowerCase()}.`,
              ]);
            }
            // Second separate read showed the exact same contents across all tabs: confirm real state!
            ownership = { ...ownership, mixedReadDigest: null, confirmedMixedDigest: nonReadable };
            writeJson(ownerPath, ownership);
            c.ownership = ownership;
          }
        } else if (ownership.mixedReadDigest || ownership.confirmedMixedDigest) {
          ownership = { ...ownership, mixedReadDigest: null, confirmedMixedDigest: null };
          writeJson(ownerPath, ownership);
          c.ownership = ownership;
        }
      }
    }

    const readableCells = readableColumnCells(c, rows, storeV2);
    const stillFinishing = Boolean(
      ownership?.state === 'migrating'
      || holdsLock(profile, owner)
      || (profile.lock && ownership?.state !== 'done'),
    );

    // Point 7 (A7): Start conditions hold on version 2 too — refuse BEFORE taking any lock or writing anything!
    const appRows = rows.Applications ? parseTable('Applications', rows.Applications).records : [];
    const hasOpenAttempt = unfinished({ root: c.project.folder, store: { applications: appRows } }).length > 0
      || conflicts(appRows).length > 0;
    const hasOpenSearch = hasOpenSearchLedger(c, binding, profile);
    if (hasOpenAttempt || hasOpenSearch) {
      if (readableCells.length > 0) {
        const why = hasOpenAttempt
          ? 'Your Sheet is already at schema version 2, and an application attempt is still open, so no lock was taken'
          : 'Your Sheet is already at schema version 2, and a job search save is still open, so no lock was taken';
        stop(why, 'The next ordinary step will fill the missing readable columns once that finishes.');
      }
      if (hasOpenAttempt) {
        stop('An application attempt is still open, so the Sheet update command will not take a lock or write',
          'Say “check my receipts” to settle the open attempt first.');
      }
      stop('A job search save is still open on this machine, so the Sheet update command will not take a lock or write',
        'Finish or verify that search (`tapjob-find` `verify`) first.');
    }

    if (!stillFinishing) {
      const inFlight = underWayWaitLeft(c.saves, c.now);
      if (inFlight) return waitInFlight(c, 'migrate', inFlight);
      return {
        step: 'done',
        alreadyVersion2: true,
        screen: screen(c, 'Sheet update', [
          'Your Sheet is already at schema version 2',
          ...(readableCells.length > 0
            ? ['The next ordinary step will fill the missing readable columns']
            : []),
          'Nothing was changed',
        ], ['Say “what’s my status?” to view your records.']),
      };
    }

    checkLockRowPresent(rows, rawVer);
    if (readableCells.length > 0) {
      const locking = ensureBothLocks(c, binding, rows, profile);
      if (locking) return locking;
      if (ownership) {
        ownership = { ...ownership, lastSaveAt: c.now };
        writeJson(ownerPath, ownership);
        c.ownership = ownership;
      }
      return emitSave(c, 'texts', [{ op: 'updateCells', sheetId: binding.sheetId, cells: readableCells.slice(0, MIGRATE_BATCH_ROWS * 2) }]);
    }

    // Point 1 (A2): While ANY save (e.g. a repeated Step 6 text save or lock release) is still under way,
    // do NOT release locks and do NOT say done!
    const inFlightBeforeRelease = underWayWaitLeft(c.saves, c.now);
    if (inFlightBeforeRelease) {
      return waitInFlight(c, 'migrate', inFlightBeforeRelease);
    }

    if (profile.lock) {
      if (!holdsLock(profile, owner)) return staleLock(c, binding, rows, profile);
      const back = heldStill(c, binding, rows, profile);
      if (back) return back;
      if (ownership) {
        ownership = { ...ownership, baselineLocked: false, lastSaveAt: c.now };
        writeJson(ownerPath, ownership);
        c.ownership = ownership;
      }
      return emitSave(c, 'lock:release', [lockCellOp(c, binding, rows, '')]);
    }

    const paused = localLock(c, binding.sheetId, binding.deviceId, { rows });
    if (paused) return paused;
    if (ownership) {
      ownership = {
        ...ownership,
        state: 'done',
        migrationConfirmed: false,
        baselineLocked: false,
        pendingStop: null,
        mixedReadDigest: null,
        confirmedMixedDigest: null,
        migratedRowCount: storeV2.applicationHistory.length,
      };
      writeJson(ownerPath, ownership);
      c.ownership = ownership;
    }
    rmSync(c.project.at('migration-wait.json'), { force: true });
    unlockLocal(c, binding.sheetId, binding.deviceId);
    const broken = notWholeJobs(storeV2);
    const heldNames = broken.slice(0, 5).map((j) => `${j.employer} (${j.title})`);
    return {
      step: 'done',
      migrated: true,
      notWholeCount: broken.length,
      heldJobIds: broken.map((j) => j.jobId),
      screen: screen(c, 'Sheet update', [
        'Your Sheet is now at schema version 2',
        `Jobs checked · ${storeV2.jobs.length}`,
        `ApplicationHistory rows · ${storeV2.applicationHistory.length}`,
        ...(broken.length
          ? [
            `! ${broken.length} job${broken.length === 1 ? '' : 's'} held for review · ${heldNames.join(', ')}${broken.length > 5 ? ` and ${broken.length - 5} more` : ''}`,
          ]
          : ['Every job is whole and all readable columns are filled']),
      ], [
        ...(broken.length ? ['Say “find jobs” or “finish the rest” to answer and settle the held jobs.'] : []),
        'Say “what’s my status?” to check your records.',
      ]),
    };
  }

  if (rawVer !== 1) {
    throw new TapjobError('SCHEMA_VERSION', `The Sheet uses schema ${rawVer}; this install reads ${SCHEMA_VERSIONS.join(', ')}.`);
  }

  // ---- Step 1: Read-only start conditions & checks (change nothing!) ----
  checkLockRowPresent(rows, rawVer);
  checkOpenAttempts(c, rows);
  checkOpenSearchLedger(c, binding, profile);

  const ownCheck = inspectOwnership(binding, ownership, allNames, tabIds, rows, 1, c.now);
  if (!ownCheck.ok) {
    if (ownCheck.renameKey) {
      return stopWithRenameWait(c, binding, rows, profile, ownerPath, ownership, ownCheck.renameKey, ownCheck.reason);
    }
    return stopReleasing(c, binding, rows, profile, ownerPath, ownership, ownCheck.reason, ownCheck.actions);
  }
  // Point 6 / Point 1: If migration.json existed on disk and was damaged (even without leftover tab/cols),
  // treat it as lost and require a 15-minute quiet window before starting a new migration!
  if (c.damagedOwnership) {
    const waitPath = c.project.at('migration-wait.json');
    const saved = tryJson(waitPath);
    const sameWait = saved && saved.version === '1' && saved.key === 'damagedOwnership' && isIsoTime(saved.firstSeenAt);
    if (!sameWait) {
      writeJson(waitPath, { version: '1', key: 'damagedOwnership', firstSeenAt: c.now });
      return stopReleasing(c, binding, rows, profile, ownerPath, null,
        'The migration ownership record on this machine is damaged or incomplete, so it counts as lost',
        [`Stop everything that uses the Sheet, wait ${VERSION_WINDOW_MINUTES} minutes, then ${AGAIN_MIGRATE.toLowerCase()}.`]);
    }
    const elapsed = minutesSince(saved.firstSeenAt, c.now);
    if (elapsed < VERSION_WINDOW_MINUTES) {
      const left = Math.max(1, Math.ceil(VERSION_WINDOW_MINUTES - elapsed));
      return stopReleasing(c, binding, rows, profile, ownerPath, null,
        'The migration ownership record on this machine is damaged or incomplete, so it counts as lost',
        [`Stop everything that uses the Sheet, wait ${left} more minute${left === 1 ? '' : 's'}, then ${AGAIN_MIGRATE.toLowerCase()}.`]);
    }
    rmSync(ownerPath, { force: true });
    rmSync(waitPath, { force: true });
  }
  const { hasOurStructure, voidedOldRecord } = ownCheck;
  if (hasOurStructure && (!Number.isInteger(histCols) || histCols < Object.keys(tabsForVersion(2).ApplicationHistory.columns).length)) {
    return stopWithRenameWait(c, binding, rows, profile, ownerPath, ownership, 'narrowHistGrid',
      'The ApplicationHistory tab grid is too narrow to hold all 12 columns');
  }
  const activeOwnership = voidedOldRecord ? null : ownership;
  // Point 1: Do not start a new migration or start over while anything is still under way!
  if (voidedOldRecord || !activeOwnership || activeOwnership.state !== 'migrating') {
    const inFlightStart = underWayWaitLeft(c.saves, c.now);
    if (inFlightStart) return waitInFlight(c, 'migrate', inFlightStart);
  }
  const excludedTabIds = [...Object.values(tabIds), ...(ownership?.tabId ? [ownership.tabId] : [])];

  const storeV1 = loadStore(makeSnapshot(rows, TAB_NAMES), { tabs: TAB_NAMES, versions: [1] });
  validateV1HistoryEntries(storeV1.jobs);

  const existingHistRows = hasOurStructure
    ? parseTable(APPLICATION_HISTORY_TAB, rows[APPLICATION_HISTORY_TAB], { version: 2 }).records
    : [];
  if (existingHistRows.length) {
    const simJobs = storeV1.jobs.map((j) => ({ ...j, history: [], historyRows: '', _oldHistory: '', _hasOldHistory: true }));
    try {
      loadApplicationHistory(simJobs, existingHistRows);
    } catch (error) {
      return stopWithRenameWait(c, binding, rows, profile, ownerPath, activeOwnership, 'invalidHistRows',
        `ApplicationHistory rows are not valid: ${error.message}`);
    }
  }
  const existingByJob = new Map(storeV1.jobs.map((j) => [j.jobId, []]));
  for (const r of existingHistRows) {
    if (!existingByJob.has(r.jobId)) {
      return stopWithRenameWait(c, binding, rows, profile, ownerPath, activeOwnership, 'unknownHistJob',
        'ApplicationHistory holds a row for a job that is not in Jobs');
    }
    existingByJob.get(r.jobId).push(r);
  }

  // R8: Find all Jobs columns by header name, never by saved place.
  const jobsHeader = rows.Jobs[0];
  const oldHistCol = jobsHeader.indexOf('history');
  const histRowsCol = hasOurStructure ? jobsHeader.indexOf('historyRows') : -1;
  const jobIdCol = jobsHeader.indexOf('jobId');
  const rawJobRowById = new Map();
  for (let i = 1; i < rows.Jobs.length; i += 1) {
    const r = rows.Jobs[i];
    if (!blank(r)) rawJobRowById.set(r[jobIdCol], { rowNum: i + 1, cells: r });
  }

  const allToAdd = [];
  const targetListByJob = new Map();
  const allFinalRows = [];
  for (const job of storeV1.jobs) {
    const rawJob = rawJobRowById.get(job.jobId);
    const oldText = rawJob ? String(rawJob.cells[oldHistCol] ?? '') : '';
    const curList = histRowsCol >= 0 && rawJob ? String(rawJob.cells[histRowsCol] ?? '') : '';
    const planned = planMigrationRowsForJob(job, existingByJob.get(job.jobId), oldText, { now: c.now });
    if (!planned.ok) {
      return stopWithRenameWait(c, binding, rows, profile, ownerPath, activeOwnership, 'rowsDontFit', planned.reason);
    }
    allToAdd.push(...planned.toAdd);
    allFinalRows.push(...planned.finalRows);
    targetListByJob.set(job.jobId, { rowNum: rawJob.rowNum, curList, targetList: planned.targetHistoryRows });
  }

  // Self-verify planned rows with real full-Sheet loader before making any structural/row/list writes!
  // (When nothing remains to write, Step 5 `verifyV1V2Parity` performs the full authoritative fresh-read check.)
  const needsWritesBeforeSwitch = !hasOurStructure
    || allToAdd.length > 0
    || storeV1.jobs.some((j) => targetListByJob.get(j.jobId).curList !== targetListByJob.get(j.jobId).targetList);
  if (needsWritesBeforeSwitch) {
    const simJobs = storeV1.jobs.map((j) => ({
      ...j,
      history: [],
      historyRows: targetListByJob.get(j.jobId).targetList,
      _oldHistory: String(rawJobRowById.get(j.jobId)?.cells[oldHistCol] ?? ''),
      _hasOldHistory: true,
    }));
    const simLoaded = loadApplicationHistory(simJobs, allFinalRows);
    for (const j of simJobs) {
      if (simLoaded.integrity.get(j.jobId)?.whole !== true) {
        return stopWithRenameWait(c, binding, rows, profile, ownerPath, activeOwnership, 'simIntegrity',
          `Planned migration for job ${j.jobId} failed integrity verification`);
      }
    }
    const sheetIdx = createHistoryIndex({ jobs: simJobs, applicationHistory: allFinalRows });
    if (!sheetIdx.valid) {
      return stopWithRenameWait(c, binding, rows, profile, ownerPath, activeOwnership, 'simIndex',
        'Planned ApplicationHistory rows failed whole-Sheet verification');
    }
  }

  // R2: A new migration ALWAYS asks for confirmation, whatever state the record is in.
  // Only a migration that was confirmed (`migrationConfirmed: true`) and is still going on (`state === 'migrating'`) continues without asking!
  const continuingConfirmed = Boolean(activeOwnership && activeOwnership.state === 'migrating' && activeOwnership.migrationConfirmed === true);
  if (!continuingConfirmed && c.input.confirmed !== true) {
    if (ownership && ownership.state === 'rollingBack' && !holdsLock(profile, owner)) {
      writeJson(ownerPath, { ...ownership, state: 'rolledBack', rollback: null, migrationConfirmed: false, baselineLocked: false });
    }
    const reopenedWarningJobs = reopenedWarningJobCount(storeV1);
    return ask(c, 'confirmMigrate', 'Update Sheet', [
      'Ready to update your Sheet from schema version 1 to version 2',
      `Jobs to update · ${storeV1.jobs.length}`,
      `ApplicationHistory rows to add · ${allToAdd.length}`,
      ...(reopenedWarningJobs > 0
        ? [`Site warnings that will be asked about again · ${reopenedWarningJobs} job${reopenedWarningJobs === 1 ? '' : 's'}`]
        : []),
      'Will add the ApplicationHistory tab and insert applicationStatus, employerHistory and historyRows after the last headed column in Jobs',
      'Your existing history column will stay frozen as a record of before',
      'Before saying yes: stop every other machine and run that uses this Sheet, close their threads and wait 15 minutes',
    ], ['Say “yes, update my Sheet” to proceed.', 'Say “stop” to leave your Sheet at version 1.'], undefined, undefined, { reopenedWarningJobs });
  }

  // ---- Step 2: Take both locks, then write/refresh ownership & baseline (R6) ----
  const wasHoldingSheetLock = holdsLock(profile, owner);
  if (!wasHoldingSheetLock && activeOwnership?.baselineLocked) {
    writeJson(ownerPath, { ...activeOwnership, baselineLocked: false });
  }
  const locking = ensureBothLocks(c, binding, rows, profile);
  if (locking) return locking;

  let own = activeOwnership;
  const freshStartIndex = lastHeadedIndex(jobsHeader) + 1;
  const freshColumns = {
    startIndex: freshStartIndex,
    applicationStatus: freshStartIndex,
    employerHistory: freshStartIndex + 1,
    historyRows: freshStartIndex + 2,
  };
  if (!own) {
    const tabId = pickUnusedTabId(binding.sheetId, excludedTabIds, voidedOldRecord ? `\u0000${c.now}` : '');
    own = {
      version: 1,
      sheetId: binding.sheetId,
      tabId,
      columns: freshColumns,
      jobsHeaderBefore: trimmedRow(jobsHeader),
      rowDigests: computeRowDigests(rows),
      baselineRunId: c.runId,
      baselineLocked: true,
      migrationConfirmed: true,
      state: 'migrating',
      pendingStop: null,
      mixedReadDigest: null,
      confirmedMixedDigest: null,
      lastSaveAt: c.now,
      rollback: null,
    };
    writeJson(ownerPath, own);
    c.ownership = own;
  } else if (!own.baselineLocked || own.baselineRunId !== c.runId || own.state !== 'migrating' || !own.migrationConfirmed) {
    own = {
      ...own,
      ...(!hasOurStructure && { columns: freshColumns, jobsHeaderBefore: trimmedRow(jobsHeader) }),
      rowDigests: computeRowDigests(rows),
      baselineRunId: c.runId,
      baselineLocked: true,
      migrationConfirmed: true,
      state: 'migrating',
      pendingStop: null,
      mixedReadDigest: null,
      confirmedMixedDigest: null,
      migratedRowCount: undefined,
      rollback: null,
    };
    writeJson(ownerPath, own);
    c.ownership = own;
  }

  // ---- Step 3 (R3): ONE atomic call starting with `addTab` + `writeHeader` + `insertColumns` + 3 `Jobs` headers ----
  if (!hasOurStructure) {
    const startIndex = lastHeadedIndex(jobsHeader) + 1;
    if (startIndex > jobsCols) {
      return stopReleasing(c, binding, rows, profile, ownerPath, own,
        'The Jobs tab grid is narrower than its headings', ['Ask whoever set up Tapjob to check the Jobs tab.']);
    }
    const cols = { startIndex, applicationStatus: startIndex, employerHistory: startIndex + 1, historyRows: startIndex + 2 };
    own = { ...own, columns: cols, jobsHeaderBefore: trimmedRow(jobsHeader), lastSaveAt: c.now };
    writeJson(ownerPath, own);
    c.ownership = own;
    const histHeaders = Object.keys(tabsForVersion(2).ApplicationHistory.columns);
    rmSync(c.project.at('migration-wait.json'), { force: true });
    return emitSave(c, 'structure', [
      { op: 'addTab', sheetId: binding.sheetId, tab: APPLICATION_HISTORY_TAB, tabId: own.tabId },
      { op: 'writeHeader', sheetId: binding.sheetId, tab: APPLICATION_HISTORY_TAB, header: histHeaders },
      { op: 'insertColumns', sheetId: binding.sheetId, tab: 'Jobs', index: startIndex, count: 3, columnCount: jobsCols },
      {
        op: 'updateCells',
        sheetId: binding.sheetId,
        cells: [
          { tab: 'Jobs', row: 1, column: cols.applicationStatus, value: 'applicationStatus' },
          { tab: 'Jobs', row: 1, column: cols.employerHistory, value: 'employerHistory' },
          { tab: 'Jobs', row: 1, column: cols.historyRows, value: 'historyRows' },
        ],
      },
    ]);
  }

  // ---- Step 4a (R8): Append ApplicationHistory events using ACTUAL current header row ----
  if (allToAdd.length > 0) {
    const actualHistHeader = rows[APPLICATION_HISTORY_TAB][0];
    const batch = [];
    let bytes = 0;
    const options = { interpretsInput: c.input.interpretsInput, version: 2 };
    for (const r of allToAdd) {
      const encoded = encodeRecord(APPLICATION_HISTORY_TAB, r, actualHistHeader, options);
      const size = JSON.stringify(encoded).length;
      if (batch.length > 0 && (batch.length >= MIGRATE_BATCH_ROWS || bytes + size > MIGRATE_BATCH_BYTES)) break;
      batch.push(encoded);
      bytes += size;
    }
    own = { ...own, lastSaveAt: c.now };
    writeJson(ownerPath, own);
    c.ownership = own;
    rmSync(c.project.at('migration-wait.json'), { force: true });
    return emitSave(c, 'rows', [{ op: 'appendRows', sheetId: binding.sheetId, tab: APPLICATION_HISTORY_TAB, header: actualHistHeader, rows: batch }]);
  }

  // ---- Step 4b: Write `historyRows` for every job ----
  const listUpdates = [];
  const jobsTableV2 = parseTable('Jobs', rows.Jobs, { version: 2 });
  const v2Opts = { interpretsInput: c.input.interpretsInput, version: 2 };
  for (const job of storeV1.jobs) {
    const { curList, targetList } = targetListByJob.get(job.jobId);
    if (curList !== targetList) {
      listUpdates.push(...cellUpdates('Jobs', jobsTableV2, job.jobId, { historyRows: targetList }, v2Opts));
    }
  }
  if (listUpdates.length > 0) {
    own = { ...own, lastSaveAt: c.now };
    writeJson(ownerPath, own);
    c.ownership = own;
    rmSync(c.project.at('migration-wait.json'), { force: true });
    return emitSave(c, 'lists', [{ op: 'updateCells', sheetId: binding.sheetId, cells: listUpdates.slice(0, MIGRATE_BATCH_ROWS) }]);
  }

  // ---- Step 5 (Point 1): Nothing of ours may be under way before checking fresh read & switching to '2'! ----
  const inFlightBeforeTwo = underWayWaitLeft(c.saves, c.now);
  if (inFlightBeforeTwo) {
    return waitInFlight(c, 'migrate', inFlightBeforeTwo);
  }

  // Check fresh full read against digests & full v1/v2 parity, then set schemaVersion = '2' ALONE.
  const digestFault = compareRowDigests(own.rowDigests, computeRowDigests(rows));
  if (digestFault) {
    return stopReleasing(c, binding, rows, profile, ownerPath, own,
      `The Sheet changed during migration: ${digestFault}`,
      [`${AGAIN_MIGRATE} to copy the change and check again.`]);
  }
  const parity = verifyV1V2Parity(rows, c.now, { direction: 'forward' });
  if (!parity.ok) {
    return stopWithRenameWait(c, binding, rows, profile, ownerPath, own, 'preSwitchParity',
      `Pre-switch check failed: ${parity.reason}`);
  }

  rmSync(c.project.at('migration-wait.json'), { force: true });
  own = {
    ...own,
    lastSaveAt: c.now,
    migratedRowCount: parity.storeV2.applicationHistory.length,
    mixedReadDigest: null,
    confirmedMixedDigest: null,
  };
  writeJson(ownerPath, own);
  c.ownership = own;
  return versionCellOp(c, binding, rows, '2');
}

// ---- Way back flow (v2 -> 2-to-1 -> v1) -------------------------------------

function runRollback(c, binding, rows, rawVer, profile, ownership, { allNames, tabIds }) {
  const ownerPath = c.project.at('migration.json');
  const owner = { deviceId: binding.deviceId, runId: c.runId };

  ownership = clearWrongVersionNotes(c, ownerPath, ownership, rawVer);
  finishPendingStop(c, binding, profile, ownerPath, ownership, rawVer);

  // Already back at version 1
  if (rawVer === 1) {
    if (ownership?.state === 'rollingBack') {
      // Point 1: Do not release locks or say done while any repeated '1' or lock save is still under way!
      const inFlightDoneRb = underWayWaitLeft(c.saves, c.now);
      if (inFlightDoneRb) return waitInFlight(c, 'rollback', inFlightDoneRb);
      if (profile.lock) {
        checkLockRowPresent(rows, rawVer);
        if (!holdsLock(profile, owner)) return staleLock(c, binding, rows, profile);
        const back = heldStill(c, binding, rows, profile);
        if (back) return back;
        writeJson(ownerPath, { ...ownership, baselineLocked: false, lastSaveAt: c.now });
        return emitSave(c, 'lock:release', [lockCellOp(c, binding, rows, '')]);
      }
      const paused = localLock(c, binding.sheetId, binding.deviceId, { rows });
      if (paused) return paused;
      writeJson(ownerPath, {
        ...ownership,
        state: 'rolledBack',
        migrationConfirmed: false,
        baselineLocked: false,
        rollback: null,
      });
      unlockLocal(c, binding.sheetId, binding.deviceId);
      return {
        step: 'done',
        rolledBack: true,
        screen: screen(c, 'Way back', [
          'Your Sheet is back at schema version 1',
          'The ApplicationHistory tab, its rows and the lists were kept',
        ], ['Say “what’s my status?” to check your records.']),
      };
    }

    // Point 2 (O2): "Take my Sheet back" while an update is unfinished on version 1:
    // Never say "Nothing was changed"; explain clearly and name any held lock!
    const unfinishedMig = ownership?.state === 'migrating'
      || Boolean(profile.lock)
      || (allNames.includes(APPLICATION_HISTORY_TAB) && !ownership);
    if (unfinishedMig) {
      return {
        step: 'done',
        alreadyVersion1: true,
        unfinishedMigration: true,
        screen: screen(c, 'Way back', [
          'Your Sheet is still at schema version 1 and works as before',
          'An update to version 2 is unfinished; what was added so far is ignored on version 1',
          ...(profile.lock ? ['The unfinished update still holds a lock on this Sheet'] : []),
        ], [`${AGAIN_MIGRATE} to continue the update.`]),
      };
    }

    return {
      step: 'done',
      alreadyVersion1: true,
      screen: screen(c, 'Way back', [
        'Your Sheet is already at schema version 1',
        'Nothing was changed',
      ], ['Say “what’s my status?” to view your records.']),
    };
  }

  // ---- Currently at '2-to-1': wait 15 min & nothing under way, recheck on fresh read, then set '1' or restore '2' ----
  if (rawVer === '2-to-1') {
    const ownCheck = inspectOwnership(binding, ownership, allNames, tabIds, rows, '2-to-1', c.now);
    if (!ownCheck.ok) {
      return stopReleasing(c, binding, rows, profile, ownerPath, ownership, ownCheck.reason, ownCheck.actions);
    }
    if (!ownership.rollback) {
      return stopReleasing(c, binding, rows, profile, ownerPath, ownership,
        'The Sheet is at schema 2-to-1 with no active way-back record on this machine',
        ['Stop for supervised recovery. Leave the Sheet untouched and ask whoever set up Tapjob to inspect it.']);
    }

    checkLockRowPresent(rows, rawVer);
    checkOpenAttempts(c, rows);
    checkOpenSearchLedger(c, binding, profile);

    const rb = ownership.rollback;

    // R2: If '1' was already being sent (`sendingOne: true`) and the check already fails,
    // stop immediately for supervised recovery without touching the Sheet or taking a lock!
    if (rb.sendingOne === true) {
      const earlyCheck = canRollBack(rows, c.now);
      if (!earlyCheck.ok) {
        return stopReleasing(c, binding, rows, profile, ownerPath, ownership,
          `The way back failed after version 1 was already being sent: ${earlyCheck.reason}`,
          ['Stop for supervised recovery. Do not switch to version 2 until you verify no delayed save of version 1 can still arrive.']);
      }
    }

    // Record when '2-to-1' was first read back in a fresh read.
    if (!rb.seenTwoToOneAt) {
      const updated = { ...ownership, rollback: { ...rb, seenTwoToOneAt: c.now } };
      writeJson(ownerPath, updated);
      c.ownership = updated;
      return ask(c, 'waitRollback', 'Way back', [
        'Schema version is now 2-to-1',
        `Wait ${ROLLBACK_WAIT_MINUTES} minutes so no earlier save is still on its way, then check again`,
      ], [`Wait ${ROLLBACK_WAIT_MINUTES} minutes, then ${AGAIN_ROLLBACK.toLowerCase()}.`], undefined, undefined, { waitMinutes: ROLLBACK_WAIT_MINUTES });
    }

    // Plan's 15-min wait since `seenTwoToOneAt` AND Point 1 (nothing of ours under way)!
    const elapsedSeen = minutesSince(rb.seenTwoToOneAt, c.now);
    const leftSeen = elapsedSeen < ROLLBACK_WAIT_MINUTES ? Math.max(1, Math.ceil(ROLLBACK_WAIT_MINUTES - elapsedSeen)) : 0;
    const inFlight = underWayWaitLeft(c.saves, c.now);
    const remaining = Math.max(leftSeen, inFlight?.left ?? 0);
    if (remaining > 0) {
      c.keepLocks = true;
      return ask(c, 'waitRollback', 'Way back', [
        'Schema version is 2-to-1',
        `Wait ${remaining} more minute${remaining === 1 ? '' : 's'} before checking again so no earlier save can still arrive`,
      ], [`Wait ${remaining} more minute${remaining === 1 ? '' : 's'}, then ${AGAIN_ROLLBACK.toLowerCase()}.`], undefined, undefined, { waitMinutes: remaining });
    }

    // Re-check on this fresh read AFTER the wait!
    const locking = ensureBothLocks(c, binding, rows, profile);
    if (locking) return locking;
    const check = canRollBack(rows, c.now);
    if (!check.ok) {
      // With a try of `1` already noted (`sendingOne` or in-flight `version:1`), stop for supervised recovery!
      if (rb.sendingOne === true || hasUnderWayKind(c.saves, 'version:1', c.now)) {
        return stopReleasing(c, binding, rows, profile, ownerPath, ownership,
          `The way back failed after version 1 was already being sent: ${check.reason}`,
          ['Stop for supervised recovery. Do not switch to version 2 until you verify no delayed save of version 1 can still arrive.']);
      }
      const updated = {
        ...ownership,
        lastSaveAt: c.now,
        rollback: { ...rb, restoringTwo: true, abortReason: check.reason },
      };
      writeJson(ownerPath, updated);
      c.ownership = updated;
      return versionCellOp(c, binding, rows, '2');
    }

    // Verify both readable columns are blank on this fresh read AFTER the wait;
    // if a late text landed on `2-to-1`, blank it and read back before ever sending '1'!
    const leftoverTexts = readableColumnCells(c, rows, check.storeV2, { blankAll: true });
    if (leftoverTexts.length > 0) {
      writeJson(ownerPath, { ...ownership, lastSaveAt: c.now });
      return emitSave(c, 'texts', [{ op: 'updateCells', sheetId: binding.sheetId, cells: leftoverTexts.slice(0, MIGRATE_BATCH_ROWS * 2) }]);
    }

    // Check holds, nothing is under way, and both readable columns are blank: send '1' ALONE!
    const updated = {
      ...ownership,
      lastSaveAt: c.now,
      rollback: { ...rb, sendingOne: true },
    };
    writeJson(ownerPath, updated);
    c.ownership = updated;
    return versionCellOp(c, binding, rows, '1');
  }

  // ---- Currently at version 2 ----
  if (rawVer === 2) {
    const jobsHeader = rows.Jobs?.[0] ?? [];
    if (!jobsHeader.includes('history')) {
      return stopReleasing(c, binding, rows, profile, ownerPath, ownership,
        'This Sheet was created at version 2 without the old history column and has no way back to version 1',
        ['The Sheet stays at version 2. Problems are fixed forward.']);
    }

    const ownCheck = inspectOwnership(binding, ownership, allNames, tabIds, rows, 2, c.now);
    if (!ownCheck.ok) {
      return stopReleasing(c, binding, rows, profile, ownerPath, ownership, ownCheck.reason, ownCheck.actions);
    }

    checkLockRowPresent(rows, rawVer);
    checkOpenAttempts(c, rows);
    checkOpenSearchLedger(c, binding, profile);

    // Restoring readable columns after a 2-to-1 check failed and version 2 was restored cleanly.
    if (ownership.rollback?.restoringTwo === true) {
      const storeV2 = loadStore(makeSnapshot(rows, ALL_TAB_NAMES), { tabs: ALL_TAB_NAMES, versions: [2] });
      const restoreCells = readableColumnCells(c, rows, storeV2);
      if (restoreCells.length > 0) {
        const locking = ensureBothLocks(c, binding, rows, profile);
        if (locking) return locking;
        writeJson(ownerPath, { ...ownership, lastSaveAt: c.now });
        return emitSave(c, 'texts', [{ op: 'updateCells', sheetId: binding.sheetId, cells: restoreCells.slice(0, MIGRATE_BATCH_ROWS * 2) }]);
      }
      const inFlightRestore = underWayWaitLeft(c.saves, c.now);
      if (inFlightRestore) return waitInFlight(c, 'rollback', inFlightRestore);
      if (profile.lock) {
        if (!holdsLock(profile, owner)) return staleLock(c, binding, rows, profile);
        const back = heldStill(c, binding, rows, profile);
        if (back) return back;
        writeJson(ownerPath, { ...ownership, baselineLocked: false, lastSaveAt: c.now });
        return emitSave(c, 'lock:release', [lockCellOp(c, binding, rows, '')]);
      }
      const abortReason = ownership.rollback.abortReason ?? 'History changed during the way back';
      const broken = notWholeJobs(storeV2);
      writeJson(ownerPath, { ...ownership, state: 'done', migrationConfirmed: false, baselineLocked: false, rollback: null });
      unlockLocal(c, binding.sheetId, binding.deviceId);
      const statusLine = broken.length === 0
        ? 'Your version 2 records are intact. Fix forward on version 2.'
        : `Some version 2 records need review (${broken.length} job${broken.length === 1 ? '' : 's'} held). Fix forward on version 2.`;
      stop(`The way back stopped and the Sheet was returned safely to version 2: ${abortReason.replace(/\.$/, '')}`,
        statusLine);
    }

    // Point 1: Do not begin a way back (or write '2-to-1') while anything of ours is under way!
    const inFlightRb = underWayWaitLeft(c.saves, c.now);
    if (inFlightRb) return waitInFlight(c, 'rollback', inFlightRb);

    const check = canRollBack(rows, c.now);
    if (!check.ok) {
      return stopReleasing(c, binding, rows, profile, ownerPath, ownership,
        check.reason,
        check.actions ?? ['The Sheet stays at version 2. Problems are fixed forward.']);
    }

    // Point 2 (A3): Way back ALWAYS asks for its own confirmation before starting, whoever holds the lock!
    const continuingRb = Boolean(ownership.state === 'rollingBack' && ownership.rollback?.inProgress === true);
    if (!continuingRb && c.input.confirmed !== true) {
      return ask(c, 'confirmRollback', 'Way back', [
        'Ready to take your Sheet back from version 2 to version 1',
        'Will blank applicationStatus and employerHistory, set schemaVersion to 2-to-1, wait 15 minutes, check again, then set schemaVersion to 1',
        'The ApplicationHistory tab, its rows and the lists will stay',
        'Before saying yes: stop every other machine and run that uses this Sheet, close their threads and wait 15 minutes',
      ], ['Say “yes, take my Sheet back to version 1” to proceed.', 'Say “stop” to stay on version 2.']);
    }

    const locking = ensureBothLocks(c, binding, rows, profile);
    if (locking) return locking;

    // Step 1a: Blank the two readable columns first.
    const blankCells = readableColumnCells(c, rows, check.storeV2, { blankAll: true });
    if (blankCells.length > 0) {
      writeJson(ownerPath, { ...ownership, lastSaveAt: c.now });
      return emitSave(c, 'texts', [{ op: 'updateCells', sheetId: binding.sheetId, cells: blankCells.slice(0, MIGRATE_BATCH_ROWS * 2) }]);
    }

    // Step 1b: Record rollback state (including twoToOneSentAt for A4) BEFORE returning '2-to-1' ALONE!
    const updated = {
      ...ownership,
      state: 'rollingBack',
      migrationConfirmed: false,
      lastSaveAt: c.now,
      rollback: { inProgress: true, twoToOneSentAt: c.now, seenTwoToOneAt: null, sendingOne: false, restoringTwo: false, runId: c.runId },
    };
    writeJson(ownerPath, updated);
    c.ownership = updated;
    return versionCellOp(c, binding, rows, '2-to-1');
  }

  throw new TapjobError('SCHEMA_VERSION', `The Sheet uses schema ${rawVer}; this install reads ${SCHEMA_VERSIONS.join(', ')}.`);
}

// ---- Main entry point -------------------------------------------------------

export function planMigration(given, { lockRoot, session, now = new Date().toISOString(), onRead = () => {} } = {}) {
  const resolved = resolveLockRoot(given?.project, { explicit: lockRoot });
  // Only retire pending saves in the verified target project (never process.cwd()).
  if (resolved.project && session) stepBegins(resolved.project, session);
  const locksRoot = resolved.ok ? resolved.lockRoot : undefined;
  const hadRunId = isUuid(given?.runId);
  const c = {
    input: isObject(given) ? { ...given, tabs: undefined, tabNames: undefined } : {},
    session,
    now: now.replace(/\.\d+Z$/, 'Z'),
    runId: hadRunId ? given.runId : randomUUID(),
    hadRunId,
    action: given?.action === undefined ? 'migrate' : given.action,
    checksPassed: false,
    keepLocks: false,
    locks: { root: locksRoot, now: now.replace(/\.\d+Z$/, 'Z') },
    timeZone: savedZone(given?.tabs) ?? given?.timeZone,
  };

  try {
    if (!isObject(given)) throw Object.assign(new Stop('Sheet update was given no readable input'), { misused: true });
    if (isLockBlock(resolved)) throw new LockError(resolved.code, resolved.reason);
    c.project = checkProject(given);
    c.binding = c.project.binding;
    if (!resolved.ok) throw new LockError(resolved.code, resolved.reason);

    const action = c.action;
    if (!['migrate', 'rollback'].includes(action)) {
      throw Object.assign(new Stop('Unknown Sheet update action; use "migrate" or "rollback"'), { misused: true });
    }

    // Point 2 (A3, O3) & R10: Reject any supplied runId not issued by this command for THIS action!
    if (given.runId !== undefined && given.runId !== null && given.runId !== '') {
      const recordedAction = hadRunId ? issuedRunAction(locksRoot, c.binding.sheetId, given.runId) : null;
      if (!recordedAction) {
        stop('That run ID was not issued by the Sheet update command',
          `Leave out \`runId\` and ${action === 'rollback' ? AGAIN_ROLLBACK.toLowerCase() : AGAIN_MIGRATE.toLowerCase()}.`);
      }
      if (recordedAction !== action) {
        const ownerAction = recordedAction === 'rollback' ? 'a way back' : 'a Sheet update';
        const wantedAction = action === 'rollback' ? 'a way back' : 'a Sheet update';
        stop(`That run ID belongs to ${ownerAction}, not to ${wantedAction}`,
          `Leave out \`runId\` and ${action === 'rollback' ? AGAIN_ROLLBACK.toLowerCase() : AGAIN_MIGRATE.toLowerCase()}.`);
      }
    }

    const { input, refusal, taken, drive } = takeRead(
      given,
      { session, now: c.now, lockRoot: locksRoot },
      { project: resolved.project ?? given.project, partial: true, includeApplicationHistory: true },
    );
    onRead(taken, drive);
    c.input = input ?? c.input;
    c.timeZone = savedZone(c.input?.tabs) ?? given?.timeZone;
    if (refusal && !refusal.missing) stop(refusal.reason.replace(/\.$/, ''));
    if (refusal) throw new TapjobError('INCOMPLETE_READ', refusal.reason, { missing: refusal.missing });

    checkTools(c, c.input, action);

    const { binding } = c;
    if (binding.active !== true) {
      stop('This machine has been turned off as a writer', 'Continue on the machine that is set up as the writer.');
    }

    const { ownership, damaged } = loadOwnership(c.project.at('migration.json'));
    c.damagedOwnership = damaged;
    c.ownerPath = c.project.at('migration.json');
    c.ownership = ownership;
    c.savesPath = c.project.at('migration-saves.json');

    if (!c.input.file) {
      if (!hadRunId) recordIssuedRun(locksRoot, binding.sheetId, c.runId, action);
      return { ...needSheet(c, binding.sheetId, 'metadata'), account: binding.mailbox, runId: c.runId };
    }
    const earlySheet = checkSheet(binding, c.input.file, binding.mailbox);
    if (!earlySheet.ok && !earlySheet.missing) {
      stop(earlySheet.reason.replace(/\.$/, ''), 'Ask whoever set up Tapjob to check the Sheet’s owner, sharing and trash status in Drive.');
    }
    if (earlySheet.missing) throw new TapjobError('INCOMPLETE_READ', earlySheet.reason, { missing: earlySheet.missing });

    if (!c.input.tabs || !Array.isArray(c.input.tabNames)) {
      if (!hadRunId) recordIssuedRun(locksRoot, binding.sheetId, c.runId, action);
      return { ...needSheet(c, binding.sheetId, 'rows'), account: binding.mailbox, runId: c.runId };
    }

    const meta = checkTabIdsAndColumns(c.input);
    const rows = readAllTabs(c.input);
    if (!rows || !TAB_NAMES.every((t) => rows[t])) {
      if (!hadRunId) recordIssuedRun(locksRoot, binding.sheetId, c.runId, action);
      return { ...needSheet(c, binding.sheetId, 'rows'), account: binding.mailbox, runId: c.runId };
    }

    // Parse Profile allowing [1, 2, '2-to-1'] so migrate/rollback can inspect every valid version state.
    const profileTable = parseTable('Profile', rows.Profile);
    const profile = {};
    for (const { key, value } of profileTable.records) profile[key] = value;
    const rawVer = parseSchemaVersion(profile.schemaVersion);
    if (![1, 2, '2-to-1'].includes(rawVer)) {
      throw new TapjobError('SCHEMA_VERSION', `The Sheet uses schema ${profile.schemaVersion}; this install reads ${SCHEMA_VERSIONS.join(', ')}.`);
    }

    // R8: Full typed Profile check using real loadStore (substituting '1' by header name when '2-to-1').
    const profileCheckSnap = makeSnapshot(rows, ['Profile']);
    if (rawVer === '2-to-1') {
      profileCheckSnap.tabs.Profile.pages[0].values = substituteProfileVersion(rows.Profile, '1');
    }
    const { profile: typedProfile } = loadStore(profileCheckSnap, { tabs: ['Profile'], versions: SCHEMA_VERSIONS });
    c.timeZone = typedProfile.timeZone ?? c.timeZone;
    c.rows = rows;
    c.rawVer = rawVer;
    c.profile = typedProfile;

    if (!typedProfile.setupComplete) {
      stop('Setup is not finished on this Sheet', 'Finish setup before updating the Sheet.');
    }
    const account = checkAccount(typedProfile.mailbox, accountsFromInput(c.input, typedProfile.mailbox));
    if (!account.ok) stop(account.reason.replace(/\.$/, ''), 'Connect only the account used for setup.');
    const sheetCheck = checkSheet(binding, c.input.file, typedProfile.mailbox);
    if (!sheetCheck.ok) stop(sheetCheck.reason.replace(/\.$/, ''), 'Check the Sheet’s owner, sharing and trash status in Drive.');
    const writer = checkWriter(binding, typedProfile);
    if (!writer.ok) {
      stop(writer.reason.replace(/\.$/, ''), 'Continue on the machine that is set up as the writer.');
    }

    // Point 5 (A6): Only once account, Sheet, and writer checks ALL pass may any write (including lock release) occur!
    c.checksPassed = true;

    // Point 1: Reconcile in-flight saves on this fresh verified full read!
    const jobsHeader = rows.Jobs?.[0] ?? [];
    const hasMigratedEvidence = Boolean(
      ownership
      || c.damagedOwnership
      || (rawVer === 1 && (meta.allNames.includes(APPLICATION_HISTORY_TAB) || NEW_JOB_COLUMNS.some((col) => jobsHeader.includes(col)))),
    );
    const loadedSaves = loadSaves(c.savesPath, binding.sheetId, { expectExists: hasMigratedEvidence && existsSync(c.ownerPath) });
    c.saves = reconcileSaves(c.savesPath, binding.sheetId, loadedSaves.state, loadedSaves.damaged, rows, c.input.tabIds, c.now);

    const result = action === 'rollback'
      ? runRollback(c, binding, rows, rawVer, typedProfile, ownership, { ...meta, tabIds: c.input.tabIds })
      : runMigrate(c, binding, rows, rawVer, typedProfile, ownership, { ...meta, tabIds: c.input.tabIds });

    // Point 2 (O3): Record every run ID created by this command WITH its action, including `done`!
    if (!hadRunId) {
      recordIssuedRun(locksRoot, binding.sheetId, c.runId, action);
    }
    const goesOn = ['do', 'need'].includes(result.step);
    return goesOn ? { ...result, account: typedProfile.mailbox, runId: c.runId } : letGo(c, { ...result, runId: c.runId });
  } catch (error) {
    let reason;
    let actions;
    const unread = { CHANGED_READ: 'again', INCOMPLETE_READ: 'proof' }[error.code];
    const told = session && error.missing ? forClaude({ reason: error.message, missing: error.missing }, c.input).reason : error.message;
    const act = ['migrate', 'rollback'].includes(c.action) ? c.action : 'migrate';
    if (unread) {
      if (!hadRunId && locksRoot && c.binding?.sheetId) recordIssuedRun(locksRoot, c.binding.sheetId, c.runId, act);
      return { ...need(unread, { reason: told }), account: c.binding?.mailbox, runId: c.runId };
    }
    if (error.misused) {
      return letGo(c, { step: 'blocked', runId: c.runId, reason: `${error.message}.`, actions: [`${AGAIN_MIGRATE} with valid input.`] });
    }
    if (error instanceof Stop) [reason, actions] = [error.message, error.fix];
    else if (lockErrorReason(error)) {
      [reason, actions] = [lockErrorReason(error).replace(/\.$/, ''), ['Check that this account can write to the lock folder, then try again.']];
    } else if (error instanceof LockError) {
      [reason, actions] = [error.message.replace(/\.$/, ''), ['Open your own Tapjob project folder, then try again.']];
    } else if (error instanceof TapjobError) {
      reason = external(told.replace(/\.$/, ''));
      actions = ['Ask whoever set up Tapjob to look at the Sheet while nothing is running.', `${AGAIN_MIGRATE} once it is fixed.`];
    } else if (c.checksPassed && c.ownership) {
      // Point 3 (A4): Unexpected error while using the ownership record -> treat as damaged record, never crash with lock held!
      if (c.savesPath && c.binding?.sheetId) {
        c.saves = { version: 1, sheetId: c.binding.sheetId, pending: [], underWay: [], unknownSince: c.now };
        writeJson(c.savesPath, c.saves);
      }
      reason = 'The migration ownership record on this machine is damaged or unreadable';
      actions = [`Stop everything that uses the Sheet, wait ${VERSION_WINDOW_MINUTES} minutes, then ${AGAIN_MIGRATE.toLowerCase()}.`];
    } else {
      throw error;
    }
    // Point 5 (A6) + Point 10 (O4): Release Sheet lock ONLY when account, Sheet, and writer checks PASSED!
    const owner = c.binding ? { deviceId: c.binding.deviceId, runId: c.runId } : null;
    const holdingSheetLock = Boolean(owner && c.rows && c.profile && holdsLock(c.profile, owner));
    if (c.checksPassed && holdingSheetLock && profileHasLockRow(c.rows.Profile)) {
      if (c.ownership && c.ownerPath) {
        writeJson(c.ownerPath, {
          ...c.ownership,
          baselineLocked: false,
          pendingStop: { runId: c.runId, version: String(c.rawVer ?? ''), reason, actions },
          lastSaveAt: c.now,
        });
      }
      if (!hadRunId && locksRoot && c.binding?.sheetId) recordIssuedRun(locksRoot, c.binding.sheetId, c.runId, act);
      return {
        ...emitSave(c, 'lock:release', [lockCellOp(c, c.binding, c.rows, '')]),
        account: c.profile.mailbox,
        runId: c.runId,
      };
    }
    // When account/Sheet/writer check failed while this run still holds the lock, write NOTHING and explain clearly!
    if (!c.checksPassed && holdingSheetLock) {
      c.keepLocks = true;
      actions = [
        ...actions,
        `Your lock is still held on this Sheet · once fixed, ${act === 'rollback' ? AGAIN_ROLLBACK.toLowerCase() : AGAIN_MIGRATE.toLowerCase()} in this thread, or in a new one after ${STALE_AFTER_MINUTES} minutes.`,
      ];
    }
    if (!hadRunId && locksRoot && c.binding?.sheetId) recordIssuedRun(locksRoot, c.binding.sheetId, c.runId, act);
    return letGo(c, { step: 'blocked', runId: c.runId, screen: screen(c, 'Stopped', ['! Sheet update stopped here', reason], actions) });
  }
}

function main() {
  const session = claudeSession();
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    input = null;
  }
  const project = typeof input?.project === 'string' ? input.project : undefined;
  const resolved = resolveLockRoot(project);
  const lockRoot = resolved.ok ? resolved.lockRoot : undefined;
  let taken;
  let drive;
  let result;
  try {
    result = planMigration(input, { session, onRead: (read, files) => { taken = read; drive = files; } });
    if (session && result.step === 'need' && result.resend?.includes('file') && drive?.length) giveBack(resolved.project ?? project, drive, { lockRoot });
    if (taken && result.ops) {
      const { ops, ...answer } = result;
      result = keepSave(answer, { ops }, { session, project: resolved.project ?? project, taken, step: input?.action === 'rollback' ? 'rollback' : 'migrate', lockRoot, noRepeat: true });
    }
  } catch (error) {
    result = {
      step: 'blocked',
      reason: lockErrorReason(error) ?? `Sheet update stopped (${error.code ?? error.name}). Check the input and try again.`,
    };
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.step === 'blocked' ? 2 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
