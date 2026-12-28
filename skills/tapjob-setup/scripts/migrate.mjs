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
  ALL_TAB_NAMES, APPLICATION_HISTORY_TAB, NEW_SCHEMA_VERSION, SCHEMA_VERSION, SCHEMA_VERSIONS,
  TAB_NAMES, tabsForVersion, TapjobError,
} from '../../shared/lib/schema.mjs';
import { parseSchemaVersion } from '../../shared/lib/profile.mjs';
import { loadStore, simulateStore } from '../../shared/lib/store.mjs';
import { assemblePages, encodeRecord, headerColumns, parseTable } from '../../shared/lib/table.mjs';
import { cellUpdates } from '../../shared/lib/writes.mjs';
import { employerReservation, holders, openHistory, priorAttempt } from '../../shared/lib/history.mjs';
import {
  createHistoryIndex, eventIdFor, formatHistoryRows, loadApplicationHistory, MAX_CELL_CHARS,
  NOT_KEPT, notWholeJobs, parseHistoryRows, postingMatchFor, rowToken,
} from '../../shared/lib/history-events.mjs';
import { readableTextsForStore } from '../../shared/lib/readable-status.mjs';
import { claudeSession, forClaude, takeRead } from '../../shared/lib/claude-reads.mjs';
import { giveBack, keepSave, retirePendingSave } from '../../shared/lib/claude-saves.mjs';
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

const NEW_JOB_COLUMNS = ['applicationStatus', 'employerHistory', 'historyRows'];
const ALLOWED_V1_ENTRY_KEYS = new Set(['source', 'date', 'outcome', 'confidence', 'was']);
const REQUIRED_V1_ENTRY_KEYS = ['source', 'date', 'outcome', 'confidence'];
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

class Stop extends Error {
  constructor(reason, fix = []) {
    super(reason);
    this.fix = fix;
  }
}

const AGAIN_MIGRATE = 'Say “update my Sheet” again';
const AGAIN_ROLLBACK = 'Say “take my Sheet back to version 1” again';
const stop = (reason, ...fix) => {
  throw new Stop(reason, fix.length ? fix : [`${AGAIN_MIGRATE} once that is fixed.`]);
};

// ---- Local files & project checks -------------------------------------------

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

const isAddress = (v) => typeof v === 'string' && /^[^\s@]+@[^\s@]+$/.test(v);
const isBinding = (b) => [b.profileId, b.deviceId].every(isUuid) && typeof b.sheetId === 'string' && b.sheetId !== ''
  && Number.isInteger(b.writerEpoch) && b.writerEpoch > 0
  && (b.mailbox === undefined || isAddress(b.mailbox))
  && (b.copy === undefined || typeof b.copy === 'boolean');

const isOwnership = (o) => typeof o.sheetId === 'string' && o.sheetId !== ''
  && Number.isInteger(o.tabId) && o.tabId >= 1
  && isObject(o.columns)
  && Number.isInteger(o.columns.startIndex) && o.columns.startIndex >= 1
  && o.columns.applicationStatus === o.columns.startIndex
  && o.columns.employerHistory === o.columns.startIndex + 1
  && o.columns.historyRows === o.columns.startIndex + 2
  && Array.isArray(o.jobsHeaderBefore)
  && isObject(o.rowDigests);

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

// ---- Locks (same rules as setup.mjs) ----------------------------------------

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

const hasOpenAttempt = (rows) => {
  const [header, ...list] = rows?.Applications ?? [];
  const at = header?.indexOf('state') ?? -1;
  return at >= 0 && list.some((row) => row[at] === 'submitting');
};

function oldRun(c, { held, lock, rows }) {
  if (hasOpenAttempt(rows)) {
    stop('An application attempt is still open, so nothing can be updated or cleared yet', 'Say “check my receipts” to settle that attempt first.');
  }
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

function localLock(c, key, deviceId, { rows, reread = null } = {}) {
  const held = othersLock(c, key, deviceId);
  if (held) {
    const paused = oldRun(c, { held, rows });
    if (paused) return paused;
  }
  return claimLocal(c, key, deviceId, held) ? reread : null;
}

function lockCellOp(c, binding, rows, value) {
  const profileTable = parseTable('Profile', rows.Profile);
  const options = { interpretsInput: c.input.interpretsInput };
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const existing = profileTable.records.find((r) => r.key === 'lock');
  if (existing) {
    return { op: 'updateCells', sheetId: binding.sheetId, cells: cellUpdates('Profile', profileTable, 'lock', { value: text, source: 'setup', updatedAt: c.now }, options) };
  }
  const rec = { key: 'lock', value: text, scope: '', source: 'setup', updatedAt: c.now };
  return { op: 'appendRows', sheetId: binding.sheetId, tab: 'Profile', header: rows.Profile[0], records: [rec], rows: [encodeRecord('Profile', rec, rows.Profile[0], options)] };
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
  return perform([lockCellOp(c, binding, rows, '')]);
}

function heldStill(c, binding, rows, profile) {
  const owner = { deviceId: binding.deviceId, runId: c.runId };
  const quiet = describeLock(profile.lock, { now: c.now }).state !== 'active';
  const paused = localLock(c, binding.sheetId, binding.deviceId, { rows });
  if (paused || !quiet) return paused;
  if (!renewLocalLock(binding.sheetId, owner, c.locks).ok) {
    stop('Another run has just taken the lock on this machine', 'Wait for that run to finish.');
  }
  return perform([lockCellOp(c, binding, rows, { ...profile.lock, heartbeat: c.now })]);
}

// Ensures this run holds BOTH the local lock and the active Sheet lock.
// Returns an action (`step: 'do' | 'ask' | 'need'`) if locking/heartbeat is needed first, or null when ready.
function ensureBothLocks(c, binding, rows, profile) {
  const owner = { deviceId: binding.deviceId, runId: c.runId };
  if (profile.lock && !holdsLock(profile, owner)) return staleLock(c, binding, rows, profile);
  const first = !rows.Profile.some((row) => row[0] === 'lock');
  const paused = localLock(c, binding.sheetId, binding.deviceId, {
    rows,
    reread: first ? needSheet(c, binding.sheetId, 'rows') : null,
  });
  if (paused) return paused;
  if (!holdsLock(profile, owner)) {
    const claim = claimLock({ binding, profile, runId: c.runId, now: c.now });
    if (!claim.ok) stop(claim.reason.replace(/\.$/, ''), 'Wait for the other run to finish.');
    return perform([lockCellOp(c, binding, rows, claim.value)]);
  }
  return heldStill(c, binding, rows, profile);
}

function sheetMayShowRun(input, runId) {
  if (Array.isArray(input?.tabNames) && !input.tabNames.includes('Profile')) return false;
  try {
    const values = assemblePages('Profile', input.tabs.Profile.pages);
    const lock = values.slice(1).find((r) => r?.[0] === 'lock')?.[1];
    return Boolean(lock) && JSON.parse(lock).run === runId;
  } catch {
    return true;
  }
}

function letGo(c, result) {
  if (!c.locks.root) return result;
  try {
    if (c.binding && !sheetMayShowRun(c.input, c.runId)) {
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

// ---- Sheet reading, tab IDs, row digests & validation -----------------------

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
  if (tabNames.includes(APPLICATION_HISTORY_TAB) && (!Number.isInteger(histCols) || histCols < Object.keys(tabsForVersion(2).ApplicationHistory.columns).length)) {
    stop('The ApplicationHistory tab grid is too narrow to hold all 12 columns',
      'Ask whoever set up Tapjob to check the Sheet’s ApplicationHistory tab.');
  }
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

function pickUnusedTabId(sheetId, usedIds) {
  const used = new Set(usedIds);
  const hashHex = sha256(`${sheetId}\u0000${APPLICATION_HISTORY_TAB}`).slice(0, 8);
  let id = (parseInt(hashHex, 16) % 1900000000) + 100000;
  while (used.has(id)) id += 1;
  return id;
}

function hasOurThreeColumns(headerRow, cols) {
  if (!Array.isArray(headerRow) || !cols) return false;
  return headerRow[cols.applicationStatus] === 'applicationStatus'
    && headerRow[cols.employerHistory] === 'employerHistory'
    && headerRow[cols.historyRows] === 'historyRows';
}

function normalizeJobsRowForDigest(row, headerRow, cols, { columnsInserted = false } = {}) {
  const copy = [...row];
  if (cols && (columnsInserted || hasOurThreeColumns(headerRow, cols))) {
    copy.splice(cols.startIndex, 3);
  }
  return trimmedRow(copy);
}

// Digest every cell of every v1 tab, excluding Profile.lock and the 3 inserted Jobs columns.
function computeRowDigests(rawTabs, cols, { columnsInserted = false } = {}) {
  const result = {};
  for (const tab of TAB_NAMES) {
    const vals = rawTabs[tab] ?? [];
    const header = vals[0] ?? [];
    const headerNorm = tab === 'Jobs' ? normalizeJobsRowForDigest(header, header, cols, { columnsInserted }) : trimmedRow(header);
    const idCol = header.indexOf(tabsForVersion(1)[tab].id);
    const rowsMap = {};
    let count = 0;
    for (let i = 1; i < vals.length; i += 1) {
      const row = vals[i];
      if (blank(row)) continue;
      const key = idCol >= 0 ? String(row[idCol] ?? '') : String(i);
      if (tab === 'Profile' && key === 'lock') continue;
      const norm = tab === 'Jobs' ? normalizeJobsRowForDigest(row, header, cols, { columnsInserted }) : trimmedRow(row);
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

// Compute the exact rows to append and the target `historyRows` list for one job.
// Works for first migration, interrupted reruns, version 1 work between tries, and second migration after way-back.
function planMigrationRowsForJob(job, existingRows, oldHistoryText, existingHistoryRowsCell, { now }) {
  const entries = job.history ?? [];
  const existingById = new Map();
  for (const r of existingRows) {
    if (r.eventId !== eventIdFor(r)) {
      stop(`Job ${job.jobId} has an ApplicationHistory row whose ID does not match its contents`,
        'Ask whoever set up Tapjob to check the ApplicationHistory tab before updating.');
    }
    existingById.set(r.eventId, r);
  }

  // 1. Restore any missing `notKept` parent row referenced by an existing row's `replaces`.
  const restored = [];
  const allById = new Map(existingById);
  for (const r of existingRows) {
    for (const parentId of r.replaces) {
      if (allById.has(parentId)) continue;
      // Check whether the deterministic `notKept` row for one of this job's `was` entries reproduces `parentId`.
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
        stop(`Job ${job.jobId} has an ApplicationHistory row replacing a missing row that does not fit the job’s history`,
          'Ask whoever set up Tapjob to inspect the ApplicationHistory tab before updating.');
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
    stop(`Job ${job.jobId} already has more current ApplicationHistory rows than entries in its history cell`,
      'Ask whoever set up Tapjob to inspect that job before updating.');
  }

  const toAdd = [...restored];
  const addRow = (row) => {
    if (!allById.has(row.eventId)) {
      toAdd.push(row);
      allById.set(row.eventId, row);
    }
  };

  // 2. Match existing current rows 1-to-1 against entries[0 .. currentRows.length - 1].
  for (let i = 0; i < currentRows.length; i += 1) {
    const cur = currentRows[i];
    const e = entries[i];
    const curHasWas = cur.replaces.length > 0;
    const curWas = curHasWas ? rootOutcomeOf(cur, allById) : undefined;
    const entryHasWas = Object.hasOwn(e, 'was');

    if (cur.confidence === NOT_KEPT && !curHasWas) {
      // Half-copied `was` entry: row1 landed, row2 did not.
      if (!entryHasWas || cur.source !== e.source || cur.date !== e.date || cur.outcome !== e.was) {
        stop(`Job ${job.jobId} has an incomplete migrated row that does not fit its history cell`,
          'Ask whoever set up Tapjob to inspect that job before updating.');
      }
      addRow(buildMigrationRow(job, {
        position: cur.position, date: e.date, outcome: e.outcome, confidence: e.confidence,
        source: e.source, role: '', replaces: [cur.eventId],
      }, now));
      continue;
    }

    const exactMatch = cur.source === e.source
      && cur.date === e.date
      && cur.outcome === e.outcome
      && cur.confidence === e.confidence
      && (curHasWas ? entryHasWas && curWas === e.was : !entryHasWas);
    if (exactMatch) continue;

    // Version 1 settled this entry since the earlier run (including settling an already-replaced entry!).
    const settledFromCur = entryHasWas
      && cur.source === e.source
      && cur.date === e.date
      && (curHasWas ? curWas === e.was : cur.outcome === e.was);
    if (settledFromCur) {
      addRow(buildMigrationRow(job, {
        position: cur.position, date: e.date, outcome: e.outcome, confidence: e.confidence,
        source: e.source, role: cur.role ?? '', replaces: [cur.eventId],
      }, now));
      continue;
    }

    stop(`Job ${job.jobId} has recorded ApplicationHistory rows that do not fit its current history cell`,
      'Ask whoever set up Tapjob to inspect that job before updating.');
  }

  // 3. New entries at entries[currentRows.length .. entries.length - 1].
  let nextPos = workingRows.reduce((m, r) => (r.position > m ? r.position : m), 0) + 1;
  for (let i = currentRows.length; i < entries.length; i += 1) {
    const e = entries[i];
    const pos = nextPos;
    nextPos += 1;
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
      'Migration takes at most 500 rows per job. Nothing was changed.');
  }

  // If `historyRows` already had valid tokens (from an earlier run), verify no previously-listed row vanished.
  const parsedExistingList = parseHistoryRows(existingHistoryRowsCell);
  if (parsedExistingList.ok && parsedExistingList.tokens.length) {
    const finalTokens = new Map();
    for (const r of finalRows) {
      const tok = rowToken(r);
      finalTokens.set(tok, (finalTokens.get(tok) ?? 0) + 1);
    }
    const neededTokens = new Map();
    for (const tok of parsedExistingList.tokens) neededTokens.set(tok, (neededTokens.get(tok) ?? 0) + 1);
    for (const [tok, count] of neededTokens.entries()) {
      if ((finalTokens.get(tok) ?? 0) < count) {
        stop(`Job ${job.jobId} is missing a previously listed ApplicationHistory row that does not fit its history cell`,
          'Ask whoever set up Tapjob to inspect the ApplicationHistory tab before updating.');
      }
    }
  }

  const targetHistoryRows = formatHistoryRows(oldHistoryText, finalRows);
  if (targetHistoryRows.length > MAX_CELL_CHARS) {
    stop(`Job ${job.jobId} exceeds the ${MAX_CELL_CHARS}-character historyRows cell limit`, 'Nothing was changed.');
  }
  for (const r of toAdd) {
    for (const val of Object.values(r)) {
      const s = Array.isArray(val) ? JSON.stringify(val) : String(val ?? '');
      if (s.length > MAX_CELL_CHARS) stop(`Job ${job.jobId} exceeds the ${MAX_CELL_CHARS}-character cell limit`, 'Nothing was changed.');
    }
  }

  return { toAdd, finalRows, targetHistoryRows };
}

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

// Check that loading the Sheet as v1 and as v2 gives exact 1-to-1 history and identical decisions.
function verifyV1V2Parity(rawTabs, now) {
  let storeV1;
  let storeV2;
  try {
    const snapV1 = makeSnapshot(rawTabs, TAB_NAMES);
    const profV1 = snapV1.tabs.Profile.pages[0].values.map((r) => [...r]);
    const verRow1 = profV1.find((r, i) => i > 0 && r[0] === 'schemaVersion');
    if (verRow1) verRow1[1] = '1';
    snapV1.tabs.Profile.pages[0].values = profV1;
    storeV1 = loadStore(snapV1, { tabs: TAB_NAMES, versions: [1] });
  } catch (error) {
    return { ok: false, reason: `Version 1 read check failed: ${error.message}` };
  }

  try {
    const rawCopy = Object.fromEntries(ALL_TAB_NAMES.filter((t) => rawTabs[t]).map((t) => [t, rawTabs[t].map((r) => [...r])]));
    const verRow2 = rawCopy.Profile.find((r, i) => i > 0 && r[0] === 'schemaVersion');
    if (verRow2) verRow2[1] = '2';
    storeV2 = simulateStore(rawCopy, {}, { tabs: ALL_TAB_NAMES, versions: [2] });
  } catch (error) {
    return { ok: false, reason: `Version 2 read check failed: ${error.message}` };
  }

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
  }
  return { ok: true, storeV1, storeV2 };
}

function canRollBack(rawTabs, now) {
  const jobsHeader = rawTabs.Jobs?.[0] ?? [];
  if (!jobsHeader.includes('history')) {
    return { ok: false, reason: 'This Sheet was created at version 2 without the old history column and has no way back to version 1.' };
  }
  if (hasOpenAttempt(rawTabs)) {
    return { ok: false, reason: 'An application attempt is still open. Settle it before taking the Sheet back to version 1.' };
  }
  const parity = verifyV1V2Parity(rawTabs, now);
  if (!parity.ok) return parity;
  if (parity.storeV2.applicationHistory.some((r) => r.answerTo !== '')) {
    return { ok: false, reason: 'New version 2 answer history has been recorded, so the Sheet can no longer go back to version 1.' };
  }
  return parity;
}

// ---- Version cell update (ALWAYS written alone) -----------------------------

function versionCellOp(c, binding, rows, nextVersion) {
  const profileTable = parseTable('Profile', rows.Profile);
  const options = { interpretsInput: c.input.interpretsInput };
  return perform([{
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

// ---- Ownership verification helpers -----------------------------------------

function checkOwnershipAgainstSheet(c, binding, ownership, allNames, tabIds, rawTabs, { allowAbsent = false, jobsCols } = {}) {
  const jobsHeader = rawTabs.Jobs?.[0] ?? [];
  const hasHistTab = allNames.includes(APPLICATION_HISTORY_TAB);
  const presentNewCols = NEW_JOB_COLUMNS.filter((col) => jobsHeader.includes(col));

  if (!ownership) {
    if (hasHistTab || presentNewCols.length) {
      stop(
        `This Sheet already has ${hasHistTab ? `a tab named ${APPLICATION_HISTORY_TAB}` : `column ${presentNewCols.join(', ')} in Jobs`}, and this folder has no migration ownership record for this Sheet`,
        'While the Sheet is version 1, the history cell is still the record: rename the conflicting tab or columns and try again.',
      );
    }
    if (!allowAbsent) {
      stop('This folder has no migration ownership record for this Sheet', 'Stop for supervised recovery.');
    }
    return { hasHistTab: false, hasThreeCols: false, columnsInserted: false, missingJobHeaders: NEW_JOB_COLUMNS, histHeaderBlank: false };
  }

  if (ownership.sheetId !== binding.sheetId) {
    stop('The migration ownership record in this folder belongs to another Sheet',
      'Ask whoever set up Tapjob to check .tapjob/migration.json.');
  }

  if (hasHistTab) {
    if (tabIds[APPLICATION_HISTORY_TAB] !== ownership.tabId) {
      stop(`The ${APPLICATION_HISTORY_TAB} tab’s ID does not match this folder’s migration ownership record`,
        'Nothing was changed. Rename or move that tab if it is yours, or check the ownership record.');
    }
    if (!rawTabs[APPLICATION_HISTORY_TAB]) {
      stop(`The ${APPLICATION_HISTORY_TAB} tab is a chart or unreadable tab`, 'Nothing was changed.');
    }
  } else if (Object.values(tabIds).includes(ownership.tabId)) {
    stop('Another tab already uses the tab ID reserved in this folder’s migration ownership record',
      'Ask whoever set up Tapjob to check .tapjob/migration.json.');
  }

  let hasThreeCols = false;
  let columnsInserted = false;
  let missingJobHeaders = [...NEW_JOB_COLUMNS];
  const ourThreeAllBlankInData = () => (rawTabs.Jobs ?? []).slice(1).every((r) => [
    ownership.columns.applicationStatus, ownership.columns.employerHistory, ownership.columns.historyRows,
  ].every((idx) => (r?.[idx] ?? '') === ''));

  if (presentNewCols.length > 0) {
    const allAtExact = presentNewCols.every((col) => jobsHeader[ownership.columns[col]] === col
      && jobsHeader.indexOf(col) === jobsHeader.lastIndexOf(col));
    const missingCols = NEW_JOB_COLUMNS.filter((col) => !presentNewCols.includes(col));
    const missingBlankInHeader = missingCols.every((col) => (jobsHeader[ownership.columns[col]] ?? '') === '');
    if (!allAtExact || !missingBlankInHeader) {
      stop('The Jobs tab already has one or more version 2 column names in unexpected places',
        'Nothing was changed. Rename your columns or ask whoever set up Tapjob to check row 1 of Jobs.');
    }
    columnsInserted = true;
    missingJobHeaders = missingCols;
    hasThreeCols = missingCols.length === 0;
  } else if (Number.isInteger(ownership.jobsColsBefore) && Number.isInteger(jobsCols) && jobsCols === ownership.jobsColsBefore + 3) {
    // Cut right between `insertColumns` and writing the 3 headers: the 3 inserted slots are blank in row 1 and all data rows.
    const slotsBlankInHeader = NEW_JOB_COLUMNS.every((col) => (jobsHeader[ownership.columns[col]] ?? '') === '');
    if (slotsBlankInHeader && ourThreeAllBlankInData()) {
      columnsInserted = true;
      missingJobHeaders = [...NEW_JOB_COLUMNS];
    }
  }

  let histHeaderBlank = false;
  if (hasHistTab) {
    const histRows = rawTabs[APPLICATION_HISTORY_TAB];
    if (histRows.every(blank)) {
      histHeaderBlank = true;
    } else {
      // Must have exact valid ApplicationHistory headers.
      headerColumns(APPLICATION_HISTORY_TAB, histRows[0], { version: 2 });
    }
  }

  return { hasHistTab, hasThreeCols, columnsInserted, missingJobHeaders, histHeaderBlank };
}

// ---- Migration flow (v1 -> v2) ----------------------------------------------

function runMigrate(c, binding, rows, rawVer, profile, ownership, { allNames, tabIds, jobsCols }) {
  const ownerPath = c.project.at('migration.json');
  const owner = { deviceId: binding.deviceId, runId: c.runId };

  if (rawVer === '2-to-1') {
    stop('A way back to version 1 is in progress on this Sheet',
      `${AGAIN_ROLLBACK} to finish or recover it before updating the Sheet.`);
  }

  // ---- Version 2: Step 6 (fill readable columns, verify, release locks) or already done ----
  if (rawVer === 2) {
    const storeV2 = loadStore(makeSnapshot(rows, ALL_TAB_NAMES), { tabs: ALL_TAB_NAMES, versions: [2] });
    if (ownership) {
      checkOwnershipAgainstSheet(c, binding, ownership, allNames, tabIds, rows);
      if (ownership.state === 'migrating') {
        const expectedJobIds = Object.keys(ownership.rowDigests?.Jobs?.rows ?? {});
        const blankExisting = storeV2.jobs.find((j) => expectedJobIds.includes(j.jobId) && j.historyRows === '');
        if (blankExisting) {
          stop('The Sheet read mixed versions: Profile says version 2, while Jobs is missing historyRows',
            `${AGAIN_MIGRATE} after reading the whole Sheet fresh.`);
        }
        if (Number.isInteger(ownership.migratedRowCount) && storeV2.applicationHistory.length < ownership.migratedRowCount) {
          stop('The Sheet read mixed versions: Profile says version 2, while ApplicationHistory is missing migrated rows',
            `${AGAIN_MIGRATE} after reading the whole Sheet fresh.`);
        }
      }
    }

    const readableCells = readableColumnCells(c, rows, storeV2);
    const stillFinishing = Boolean(
      ownership?.state === 'migrating'
      || readableCells.length > 0
      || holdsLock(profile, owner)
      || (profile.lock && ownership?.state !== 'done'),
    );

    if (!stillFinishing) {
      return {
        step: 'done',
        alreadyVersion2: true,
        screen: screen(c, 'Sheet update', [
          'Your Sheet is already at schema version 2',
          'Nothing was changed',
        ], ['Say “what’s my status?” to view your records.']),
      };
    }

    // Need locks to write readable columns or clear a lock from an interrupted Step 6.
    if (readableCells.length > 0) {
      const locking = ensureBothLocks(c, binding, rows, profile);
      if (locking) return locking;
      return perform([{ op: 'updateCells', sheetId: binding.sheetId, cells: readableCells.slice(0, MIGRATE_BATCH_ROWS * 2) }]);
    }

    if (profile.lock) {
      if (!holdsLock(profile, owner)) return staleLock(c, binding, rows, profile);
      const back = heldStill(c, binding, rows, profile);
      if (back) return back;
      return perform([lockCellOp(c, binding, rows, '')]);
    }

    const paused = localLock(c, binding.sheetId, binding.deviceId, { rows });
    if (paused) return paused;
    if (ownership) {
      writeJson(ownerPath, {
        ...ownership,
        state: 'done',
        checkFailed: null,
        migratedRowCount: storeV2.applicationHistory.length,
      });
    }
    unlockLocal(c, binding.sheetId, binding.deviceId);
    const broken = notWholeJobs(storeV2);
    return {
      step: 'done',
      migrated: true,
      notWholeCount: broken.length,
      screen: screen(c, 'Sheet update', [
        'Your Sheet is now at schema version 2',
        `Jobs checked · ${storeV2.jobs.length}`,
        `ApplicationHistory rows · ${storeV2.applicationHistory.length}`,
        ...(broken.length ? [`! ${broken.length} job${broken.length === 1 ? '' : 's'} changed during the switch and ${broken.length === 1 ? 'is' : 'are'} held for review`] : ['Every job is whole and all readable columns are filled']),
      ], [
        ...(broken.length ? ['Say “find jobs” to review the held history entries.'] : []),
        'Say “what’s my status?” to check your records.',
      ]),
    };
  }

  if (rawVer !== 1) {
    throw new TapjobError('SCHEMA_VERSION', `The Sheet uses schema ${rawVer}; this install reads ${SCHEMA_VERSIONS.join(', ')}.`);
  }

  // ---- Version 1: finish pending Step-5 check failure after lock release ----
  if (ownership?.checkFailed?.runId === c.runId && !holdsLock(profile, owner)) {
    const reason = ownership.checkFailed.reason;
    writeJson(ownerPath, { ...ownership, checkFailed: null });
    unlockLocal(c, binding.sheetId, binding.deviceId);
    stop(reason, `${AGAIN_MIGRATE} to copy the change and check again.`);
  }

  // ---- Step 1: Read-only checks (change nothing!) ----
  if (hasOpenAttempt(rows)) {
    stop('An application attempt is still open, so the Sheet cannot be updated yet',
      'Say “check my receipts” to settle that attempt first, then say “update my Sheet”.');
  }

  const { hasHistTab, hasThreeCols, columnsInserted, missingJobHeaders, histHeaderBlank } = checkOwnershipAgainstSheet(c, binding, ownership, allNames, tabIds, rows, { allowAbsent: true, jobsCols });

  // Mixed-version guard: version 1 with non-blank v2 readable columns in our owned columns
  if (hasThreeCols && ownership) {
    const appCol = ownership.columns.applicationStatus;
    const empCol = ownership.columns.employerHistory;
    const hasReadableData = rows.Jobs.slice(1).some((r) => !blank(r) && ((r[appCol] ?? '') !== '' || (r[empCol] ?? '') !== ''));
    if (hasReadableData) {
      stop('The Sheet read mixed versions: Profile says version 1, while Jobs already holds filled version 2 status columns',
        `${AGAIN_MIGRATE} after reading the whole Sheet fresh.`);
    }
  }

  const storeV1 = loadStore(makeSnapshot(rows, TAB_NAMES), { tabs: TAB_NAMES, versions: [1] });
  validateV1HistoryEntries(storeV1.jobs);

  // Parse existing ApplicationHistory rows (if any) and plan every job's rows & historyRows.
  const existingHistRows = hasHistTab && !histHeaderBlank
    ? parseTable(APPLICATION_HISTORY_TAB, rows[APPLICATION_HISTORY_TAB], { version: 2 }).records
    : [];
  // Validate existing ApplicationHistory table integrity across jobs (no cycles, cross-job replaces, etc.)
  if (existingHistRows.length) {
    const simJobs = storeV1.jobs.map((j) => ({ ...j, history: [], historyRows: '', _oldHistory: '', _hasOldHistory: true }));
    loadApplicationHistory(simJobs, existingHistRows);
  }
  const existingByJob = new Map(storeV1.jobs.map((j) => [j.jobId, []]));
  for (const r of existingHistRows) {
    if (!existingByJob.has(r.jobId)) {
      stop('ApplicationHistory holds a row for a job that is not in Jobs', 'Ask whoever set up Tapjob to inspect the ApplicationHistory tab.');
    }
    existingByJob.get(r.jobId).push(r);
  }

  const jobsHeader = rows.Jobs[0];
  const oldHistCol = jobsHeader.indexOf('history');
  const histRowsCol = hasThreeCols ? ownership.columns.historyRows : -1;
  const rawJobRowById = new Map();
  const jobIdCol = jobsHeader.indexOf('jobId');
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
    const planned = planMigrationRowsForJob(job, existingByJob.get(job.jobId), oldText, curList, { now: c.now });
    allToAdd.push(...planned.toAdd);
    allFinalRows.push(...planned.finalRows);
    targetListByJob.set(job.jobId, { rowNum: rawJob.rowNum, curList, targetList: planned.targetHistoryRows });
  }

  // Self-verify planned rows with real full-Sheet loader before touching anything!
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
      stop(`Planned migration for job ${j.jobId} failed integrity verification`, 'Nothing was changed.');
    }
  }
  const sheetIdx = createHistoryIndex({ jobs: simJobs, applicationHistory: allFinalRows });
  if (!sheetIdx.valid) stop('Planned ApplicationHistory rows failed whole-Sheet verification', 'Nothing was changed.');

  // Confirmation gate before taking locks or writing ownership record on a fresh start.
  const needsConfirm = (!ownership || ownership.state === 'rolledBack') && !holdsLock(profile, owner) && c.input.confirmed !== true;
  if (needsConfirm) {
    return ask(c, 'confirmMigrate', 'Update Sheet', [
      'Ready to update your Sheet from schema version 1 to version 2',
      `Jobs to update · ${storeV1.jobs.length}`,
      `ApplicationHistory rows to add · ${allToAdd.length}`,
      'Will add the ApplicationHistory tab and insert applicationStatus, employerHistory and historyRows after the last headed column in Jobs',
      'Your existing history column will stay frozen as a record of before',
      'Before saying yes: stop every other machine and run that uses this Sheet, close their threads and wait 15 minutes',
    ], ['Say “yes, update my Sheet” to proceed.', 'Say “stop” to leave your Sheet at version 1.']);
  }

  // ---- Step 2: Take both locks and write/refresh ownership record ----
  const locking = ensureBothLocks(c, binding, rows, profile);
  if (locking) return locking;

  let own = ownership;
  if (!own) {
    const startIndex = lastHeadedIndex(jobsHeader) + 1;
    const columns = {
      startIndex,
      applicationStatus: startIndex,
      employerHistory: startIndex + 1,
      historyRows: startIndex + 2,
    };
    const tabId = pickUnusedTabId(binding.sheetId, Object.values(tabIds));
    own = {
      version: 1,
      sheetId: binding.sheetId,
      tabId,
      columns,
      jobsColsBefore: jobsCols,
      jobsHeaderBefore: trimmedRow(jobsHeader),
      rowDigests: computeRowDigests(rows, columns),
      baselineRunId: c.runId,
      state: 'migrating',
      checkFailed: null,
      rollback: null,
    };
    writeJson(ownerPath, own);
  } else if (own.baselineRunId !== c.runId || own.state !== 'migrating') {
    own = {
      ...own,
      rowDigests: computeRowDigests(rows, own.columns, { columnsInserted }),
      baselineRunId: c.runId,
      state: 'migrating',
      checkFailed: null,
      migratedRowCount: undefined,
      rollback: null,
    };
    writeJson(ownerPath, own);
  }

  // ---- Step 3: Add tab with recorded ID + headings, and insert the 3 columns in one save ----
  const histHeaders = Object.keys(tabsForVersion(2).ApplicationHistory.columns);
  const step3Ops = [];
  if (!hasHistTab) {
    step3Ops.push({ op: 'addTab', sheetId: binding.sheetId, tab: APPLICATION_HISTORY_TAB, tabId: own.tabId });
    step3Ops.push({ op: 'writeHeader', sheetId: binding.sheetId, tab: APPLICATION_HISTORY_TAB, header: histHeaders });
  } else if (histHeaderBlank) {
    step3Ops.push({ op: 'writeHeader', sheetId: binding.sheetId, tab: APPLICATION_HISTORY_TAB, header: histHeaders });
  }
  if (!hasThreeCols) {
    if (!columnsInserted) {
      if (digestOf(trimmedRow(jobsHeader)) !== digestOf(own.jobsHeaderBefore)) {
        stop('Row 1 of Jobs changed before the three columns were inserted', `${AGAIN_MIGRATE} to inspect the Sheet again.`);
      }
      if (own.columns.startIndex > jobsCols) {
        stop('The Jobs tab grid is narrower than its headings', 'Ask whoever set up Tapjob to check the Jobs tab.');
      }
      step3Ops.push({
        op: 'insertColumns',
        sheetId: binding.sheetId,
        tab: 'Jobs',
        index: own.columns.startIndex,
        count: 3,
        columnCount: jobsCols,
      });
    }
    const headerCells = (columnsInserted ? missingJobHeaders : NEW_JOB_COLUMNS).map((col) => ({
      tab: 'Jobs', row: 1, column: own.columns[col], value: col,
    }));
    if (headerCells.length) {
      step3Ops.push({ op: 'updateCells', sheetId: binding.sheetId, cells: headerCells });
    }
  }
  if (step3Ops.length) return perform(step3Ops);

  // Verify Jobs grid width can hold the 3 columns.
  if (jobsCols <= own.columns.historyRows) {
    stop('The Jobs tab grid is too narrow for the three new columns', 'Ask whoever set up Tapjob to check the Jobs tab.');
  }

  // ---- Step 4a: Add ApplicationHistory events in parts ----
  if (allToAdd.length > 0) {
    const batch = [];
    let bytes = 0;
    const options = { interpretsInput: c.input.interpretsInput, version: 2 };
    for (const r of allToAdd) {
      const encoded = encodeRecord(APPLICATION_HISTORY_TAB, r, histHeaders, options);
      const size = JSON.stringify(encoded).length;
      if (batch.length > 0 && (batch.length >= MIGRATE_BATCH_ROWS || bytes + size > MIGRATE_BATCH_BYTES)) break;
      batch.push(encoded);
      bytes += size;
    }
    return perform([{ op: 'appendRows', sheetId: binding.sheetId, tab: APPLICATION_HISTORY_TAB, header: histHeaders, rows: batch }]);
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
    return perform([{ op: 'updateCells', sheetId: binding.sheetId, cells: listUpdates.slice(0, MIGRATE_BATCH_ROWS) }]);
  }

  // ---- Step 5: Check fresh full read against digests & full v1/v2 parity, then set schemaVersion = 2 ALONE ----
  const digestFault = compareRowDigests(own.rowDigests, computeRowDigests(rows, own.columns));
  const parity = digestFault ? { ok: false, reason: digestFault } : verifyV1V2Parity(rows, c.now);
  if (!parity.ok) {
    // Release Sheet lock first so next read releases local lock and stops cleanly; version stays 1!
    writeJson(ownerPath, { ...own, checkFailed: { runId: c.runId, reason: parity.reason } });
    return perform([lockCellOp(c, binding, rows, '')]);
  }

  writeJson(ownerPath, { ...own, migratedRowCount: existingHistRows.length });
  return versionCellOp(c, binding, rows, NEW_SCHEMA_VERSION);
}

// ---- The way back (v2 -> 2-to-1 -> v1) --------------------------------------

function runRollback(c, binding, rows, rawVer, profile, ownership, { allNames, tabIds }) {
  const ownerPath = c.project.at('migration.json');
  const owner = { deviceId: binding.deviceId, runId: c.runId };

  // ---- Already at version 1: release locks and finish ----
  if (rawVer === 1) {
    if (profile.lock) {
      if (!holdsLock(profile, owner)) return staleLock(c, binding, rows, profile);
      const back = heldStill(c, binding, rows, profile);
      if (back) return back;
      return perform([lockCellOp(c, binding, rows, '')]);
    }
    const wasRollingBack = Boolean(ownership?.state === 'rollingBack' || ownership?.rollback?.inProgress);
    if (wasRollingBack) {
      const paused = localLock(c, binding.sheetId, binding.deviceId, { rows });
      if (paused) return paused;
      writeJson(ownerPath, {
        ...ownership,
        state: 'rolledBack',
        rollback: { ...(ownership.rollback ?? {}), inProgress: false, sendingOne: true, finishedAt: c.now },
      });
      unlockLocal(c, binding.sheetId, binding.deviceId);
    }
    return {
      step: 'done',
      ...(wasRollingBack ? { rolledBack: true } : { alreadyVersion1: true }),
      screen: screen(c, 'Way back', [
        wasRollingBack ? 'Your Sheet is back at schema version 1' : 'Your Sheet is already at schema version 1',
        wasRollingBack ? 'The ApplicationHistory tab, its rows and the lists were kept' : 'Nothing was changed',
      ], ['Say “what’s my status?” to check your records.']),
    };
  }

  // ---- Version 2-to-1: wait 15 minutes, recheck, set 1 (step 3) or 2 / stop (step 4) ----
  if (rawVer === '2-to-1') {
    if (!ownership || ownership.sheetId !== binding.sheetId || tabIds[APPLICATION_HISTORY_TAB] !== ownership.tabId) {
      stop('The Sheet is in schema 2-to-1 without a matching migration ownership record, so a save of version 1 may still be under way',
        'Stop for supervised recovery. Do not change schemaVersion by hand until all runs are checked.');
    }
    checkOwnershipAgainstSheet(c, binding, ownership, allNames, tabIds, rows);

    const check = canRollBack(rows, c.now);
    const sendingOne = ownership.rollback?.sendingOne === true;

    if (!check.ok) {
      if (sendingOne) {
        stop(`The way back cannot continue (${check.reason.replace(/\.$/, '')}) and version 1 was already being sent`,
          'Stop for supervised recovery. Do not switch back to version 2 until any in-flight save of 1 is ruled out.');
      }
      const locking = ensureBothLocks(c, binding, rows, profile);
      if (locking) return locking;
      writeJson(ownerPath, {
        ...ownership,
        state: 'rollingBack',
        rollback: {
          ...(ownership.rollback ?? {}),
          inProgress: true,
          sendingOne: false,
          restoringTwo: true,
          abortReason: check.reason,
        },
      });
      return versionCellOp(c, binding, rows, NEW_SCHEMA_VERSION);
    }

    // Check holds! Ensure locks, record seenTwoToOneAt, enforce 15-minute wait.
    const locking = ensureBothLocks(c, binding, rows, profile);
    if (locking) return locking;

    let rb = ownership.rollback ?? { inProgress: true, sendingOne: false, restoringTwo: false };
    if (!rb.seenTwoToOneAt) {
      rb = { ...rb, inProgress: true, seenTwoToOneAt: c.now, restoringTwo: false };
      writeJson(ownerPath, { ...ownership, state: 'rollingBack', rollback: rb });
    }

    const elapsedMs = Date.parse(c.now) - Date.parse(rb.seenTwoToOneAt);
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
      stop('This machine’s clock moved backwards during the 15-minute wait', 'Check this machine’s clock, then try again.');
    }
    if (!sendingOne && elapsedMs < ROLLBACK_WAIT_MINUTES * 60 * 1000) {
      const waitMinutes = Math.max(1, Math.ceil((ROLLBACK_WAIT_MINUTES * 60 * 1000 - elapsedMs) / 60000));
      return ask(c, 'waitRollback', 'Way back', [
        'Schema version is set to 2-to-1 and no ordinary work can run',
        `Wait ${waitMinutes} more minute${waitMinutes === 1 ? '' : 's'} so no earlier save is still to come`,
      ], [`Wait ${waitMinutes} minute${waitMinutes === 1 ? '' : 's'}, then ${AGAIN_ROLLBACK}.`], [], undefined, { waitMinutes });
    }

    // Ensure readable columns are blank before setting 1.
    const blankCells = readableColumnCells(c, rows, check.storeV2, { blankAll: true });
    if (blankCells.length > 0) {
      return perform([{ op: 'updateCells', sheetId: binding.sheetId, cells: blankCells.slice(0, MIGRATE_BATCH_ROWS * 2) }]);
    }

    // Step 3: note in the ownership record that 1 is being sent BEFORE returning the write.
    writeJson(ownerPath, {
      ...ownership,
      state: 'rollingBack',
      rollback: { ...rb, inProgress: true, sendingOne: true, sendingOneAt: c.now, restoringTwo: false },
    });
    return versionCellOp(c, binding, rows, SCHEMA_VERSION);
  }

  // ---- Version 2: either finishing Step 4 restore-to-2, or starting Step 1 ----
  if (rawVer === 2) {
    // Finish Step 4 (restoring readable columns and releasing locks after returning to version 2).
    if (ownership?.rollback?.restoringTwo === true) {
      const storeV2 = loadStore(makeSnapshot(rows, ALL_TAB_NAMES), { tabs: ALL_TAB_NAMES, versions: [2] });
      const restoreCells = readableColumnCells(c, rows, storeV2);
      if (restoreCells.length > 0) {
        const locking = ensureBothLocks(c, binding, rows, profile);
        if (locking) return locking;
        return perform([{ op: 'updateCells', sheetId: binding.sheetId, cells: restoreCells.slice(0, MIGRATE_BATCH_ROWS * 2) }]);
      }
      if (profile.lock) {
        if (!holdsLock(profile, owner)) return staleLock(c, binding, rows, profile);
        const back = heldStill(c, binding, rows, profile);
        if (back) return back;
        return perform([lockCellOp(c, binding, rows, '')]);
      }
      const abortReason = ownership.rollback.abortReason ?? 'History changed during the way back';
      writeJson(ownerPath, { ...ownership, state: 'done', rollback: null });
      unlockLocal(c, binding.sheetId, binding.deviceId);
      stop(`The way back stopped and the Sheet was returned safely to version 2: ${abortReason.replace(/\.$/, '')}`,
        'Your version 2 records are intact. Fix forward on version 2.');
    }

    if (ownership?.rollback?.sendingOne === true) {
      stop('An earlier way back already recorded that version 1 was being sent',
        'Stop for supervised recovery. Check whether a delayed save of version 1 may still arrive.');
    }

    // Pending refusal after lock release if check failed after taking lock.
    if (ownership?.checkFailed?.runId === c.runId && !holdsLock(profile, owner)) {
      const reason = ownership.checkFailed.reason;
      writeJson(ownerPath, { ...ownership, checkFailed: null });
      unlockLocal(c, binding.sheetId, binding.deviceId);
      stop(reason, 'Your Sheet stays at version 2. Fix forward on version 2.');
    }

    const check = canRollBack(rows, c.now);
    if (!check.ok) {
      if (holdsLock(profile, owner)) {
        writeJson(ownerPath, { ...ownership, checkFailed: { runId: c.runId, reason: check.reason } });
        return perform([lockCellOp(c, binding, rows, '')]);
      }
      stop(check.reason.replace(/\.$/, ''), 'The Sheet stays at version 2. Problems are fixed forward.');
    }
    checkOwnershipAgainstSheet(c, binding, ownership, allNames, tabIds, rows);

    if (!holdsLock(profile, owner) && c.input.confirmed !== true) {
      return ask(c, 'confirmRollback', 'Way back', [
        'Ready to take your Sheet back from version 2 to version 1',
        'Will blank applicationStatus and employerHistory, set schemaVersion to 2-to-1, wait 15 minutes, check again, then set schemaVersion to 1',
        'The ApplicationHistory tab, its rows and the lists will stay',
      ], ['Say “yes, take my Sheet back to version 1” to proceed.', 'Say “stop” to stay on version 2.']);
    }

    const locking = ensureBothLocks(c, binding, rows, profile);
    if (locking) return locking;

    // Step 1a: Blank the two readable columns first.
    const blankCells = readableColumnCells(c, rows, check.storeV2, { blankAll: true });
    if (blankCells.length > 0) {
      return perform([{ op: 'updateCells', sheetId: binding.sheetId, cells: blankCells.slice(0, MIGRATE_BATCH_ROWS * 2) }]);
    }

    // Step 1b: Set schemaVersion to '2-to-1' ALONE.
    writeJson(ownerPath, {
      ...ownership,
      state: 'rollingBack',
      rollback: { inProgress: true, seenTwoToOneAt: null, sendingOne: false, restoringTwo: false, runId: c.runId },
    });
    return versionCellOp(c, binding, rows, '2-to-1');
  }

  throw new TapjobError('SCHEMA_VERSION', `The Sheet uses schema ${rawVer}; this install reads ${SCHEMA_VERSIONS.join(', ')}.`);
}

// ---- Main entry point -------------------------------------------------------

export function planMigration(given, { lockRoot, session, now = new Date().toISOString(), onRead = () => {} } = {}) {
  const resolved = resolveLockRoot(given?.project, { explicit: lockRoot });
  retirePendingSave(resolved.project, session);
  const locksRoot = resolved.ok ? resolved.lockRoot : undefined;
  const hadRunId = isUuid(given?.runId);
  const c = {
    input: isObject(given) ? { ...given, tabs: undefined, tabNames: undefined } : {},
    session,
    now: now.replace(/\.\d+Z$/, 'Z'),
    runId: hadRunId ? given.runId : randomUUID(),
    hadRunId,
    locks: { root: locksRoot, now: now.replace(/\.\d+Z$/, 'Z') },
    timeZone: savedZone(given?.tabs) ?? given?.timeZone,
  };

  try {
    if (!isObject(given)) throw Object.assign(new Stop('Sheet update was given no readable input'), { misused: true });
    if (isLockBlock(resolved)) throw new LockError(resolved.code, resolved.reason);
    c.project = checkProject(given);
    c.binding = c.project.binding;
    if (!resolved.ok) throw new LockError(resolved.code, resolved.reason);

    const action = given.action === undefined ? 'migrate' : given.action;
    if (!['migrate', 'rollback'].includes(action)) {
      throw Object.assign(new Stop('Unknown Sheet update action; use "migrate" or "rollback"'), { misused: true });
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

    const ownership = readJson(c.project.at('migration.json'), 'The migration ownership record', isOwnership);

    if (!c.input.file) return { ...needSheet(c, binding.sheetId, 'metadata'), account: binding.mailbox, runId: c.runId };
    const earlySheet = checkSheet(binding, c.input.file, binding.mailbox);
    if (!earlySheet.ok && !earlySheet.missing) {
      stop(earlySheet.reason.replace(/\.$/, ''), 'Ask whoever set up Tapjob to check the Sheet’s owner, sharing and trash status in Drive.');
    }
    if (earlySheet.missing) throw new TapjobError('INCOMPLETE_READ', earlySheet.reason, { missing: earlySheet.missing });

    if (!c.input.tabs || !Array.isArray(c.input.tabNames)) {
      return { ...needSheet(c, binding.sheetId, 'rows'), account: binding.mailbox, runId: c.runId };
    }

    const meta = checkTabIdsAndColumns(c.input);
    const rows = readAllTabs(c.input);
    if (!rows || !TAB_NAMES.every((t) => rows[t])) {
      return { ...needSheet(c, binding.sheetId, 'rows'), account: binding.mailbox, runId: c.runId };
    }

    // Parse Profile allowing [1, 2, '2-to-1'] so migrate/rollback can inspect every valid version state.
    const profileTable = parseTable('Profile', rows.Profile);
    const profile = (() => {
      const parsed = {};
      for (const { key, value } of profileTable.records) parsed[key] = value;
      return parsed;
    })();
    const rawVer = parseSchemaVersion(profile.schemaVersion);
    if (![1, 2, '2-to-1'].includes(rawVer)) {
      throw new TapjobError('SCHEMA_VERSION', `The Sheet uses schema ${profile.schemaVersion}; this install reads ${SCHEMA_VERSIONS.join(', ')}.`);
    }

    // Full typed Profile check using real loadStore (substituting '1' when '2-to-1' so every other Profile field is checked).
    const profileCheckSnap = makeSnapshot(rows, ['Profile']);
    if (rawVer === '2-to-1') {
      profileCheckSnap.tabs.Profile.pages[0].values = rows.Profile.map((r, i) => (i > 0 && r[0] === 'schemaVersion' ? [r[0], '1', ...r.slice(2)] : [...r]));
    }
    const { profile: typedProfile } = loadStore(profileCheckSnap, { tabs: ['Profile'], versions: SCHEMA_VERSIONS });
    c.timeZone = typedProfile.timeZone ?? c.timeZone;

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

    const result = action === 'rollback'
      ? runRollback(c, binding, rows, rawVer, typedProfile, ownership, { ...meta, tabIds: c.input.tabIds })
      : runMigrate(c, binding, rows, rawVer, typedProfile, ownership, { ...meta, tabIds: c.input.tabIds });

    const goesOn = ['do', 'need'].includes(result.step);
    return goesOn ? { ...result, account: typedProfile.mailbox, runId: c.runId } : letGo(c, { ...result, runId: c.runId });
  } catch (error) {
    let reason;
    let actions;
    const unread = { CHANGED_READ: 'again', INCOMPLETE_READ: 'proof' }[error.code];
    const told = session && error.missing ? forClaude({ reason: error.message, missing: error.missing }, c.input).reason : error.message;
    if (unread) {
      return { ...need(unread, { reason: told }), account: c.binding?.mailbox, runId: c.runId };
    }
    if (error.misused) {
      return letGo(c, { step: 'blocked', runId: c.runId, reason: `${error.message}.` });
    }
    if (error instanceof Stop) {
      [reason, actions] = [error.message, error.fix];
    } else if (lockErrorReason(error)) {
      [reason, actions] = [lockErrorReason(error).replace(/\.$/, ''), ['Check the .tapjob and lock folders, then try again.']];
    } else if (error instanceof LockError) {
      [reason, actions] = [error.message.replace(/\.$/, ''), ['Open your own Tapjob project folder, then try again.']];
    } else if (error instanceof TapjobError) {
      reason = external(told.replace(/\.$/, ''));
      actions = ['Ask whoever set up Tapjob to look at the Sheet while nothing is running.', `${AGAIN_MIGRATE} once it is fixed.`];
    } else {
      throw error;
    }
    return letGo(c, { step: 'blocked', runId: c.runId, screen: screen(c, 'Stopped', ['! Sheet update stopped here', reason], actions) });
  }
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    input = null;
  }
  const session = claudeSession();
  const resolved = resolveLockRoot(input?.project);
  const lockRoot = resolved.ok ? resolved.lockRoot : undefined;
  const project = resolved.project ?? input?.project;
  let taken;
  let drive;
  const result = planMigration(input, { session, onRead: (...read) => { [taken, drive] = read; } });
  if (drive?.length && result.resend?.includes('file')) giveBack(project, drive, { lockRoot });
  const { ops, ...answer } = result;
  const shown = taken && ops ? keepSave(answer, { ops }, { session, project, taken, step: 'migrate', lockRoot }) : result;
  process.stdout.write(`${JSON.stringify(shown)}\n`);
  process.exitCode = result.step === 'blocked' ? 2 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
