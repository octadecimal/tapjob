// Guided Sheet migration (schema version 1 -> 2) and the way back (2 -> 2-to-1 -> 1).
// Each invocation takes a fresh full read of the Sheet, verifies the writer, its epoch
// and both locks, and returns the next save, a question, a stop, or done.
// Works in Codex and in Claude Code through the same hook as every other step.
// Never touches any real Sheet by itself; runs only when the person asks for it.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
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
const V1_SETTLED_MARK_PREFIX = 'v1-settled:';
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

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

// Track run IDs issued by this command in the lock root (outside .tapjob/ so no
// project record is created before confirmation, and foreign run IDs from other
// skills such as find/apply are never accepted).
const runsFile = (lockRoot) => join(lockRoot, 'migrate-runs.json');
function isIssuedRun(lockRoot, sheetId, runId) {
  if (!lockRoot || !sheetId || !isUuid(runId)) return false;
  const data = tryJson(runsFile(lockRoot));
  return Array.isArray(data?.[sheetId]) && data[sheetId].includes(runId);
}
function recordIssuedRun(lockRoot, sheetId, runId) {
  if (!lockRoot || !sheetId || !isUuid(runId)) return;
  const file = runsFile(lockRoot);
  const data = tryJson(file) ?? {};
  const list = Array.isArray(data[sheetId]) ? data[sheetId].filter((id) => id !== runId) : [];
  list.push(runId);
  writeJson(file, { ...data, [sheetId]: list.slice(-50) });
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

function checkOpenSearchLedger(c, binding, profile) {
  const search = local(c.project.folder, 'search.json');
  if (!search?.ledger || !search.run) return;
  const localHolder = localLockState(binding.sheetId, c.locks)?.holder?.runId;
  if (profile?.lock?.run === search.run || localHolder === search.run || c.runId === search.run) {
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
function ensureBothLocks(c, binding, rows, profile) {
  const owner = { deviceId: binding.deviceId, runId: c.runId };
  if (profile.lock && !holdsLock(profile, owner)) return staleLock(c, binding, rows, profile);
  const paused = localLock(c, binding.sheetId, binding.deviceId, { rows });
  if (paused) return paused;
  if (!holdsLock(profile, owner)) {
    const claim = claimLock({ binding, profile, runId: c.runId, now: c.now });
    if (!claim.ok) stop(claim.reason.replace(/\.$/, ''), 'Wait for the other run to finish.');
    return perform([lockCellOp(c, binding, rows, claim.value)]);
  }
  return heldStill(c, binding, rows, profile);
}

// R6: Every stop that a plain repeat in this run cannot solve releases BOTH locks first.
function stopReleasing(c, binding, rows, profile, ownerPath, ownership, reason, actions) {
  const owner = { deviceId: binding.deviceId, runId: c.runId };
  const cleanReason = reason.replace(/\.$/, '');
  const fix = actions?.length ? actions : [`${AGAIN_MIGRATE} once that is fixed.`];
  if (holdsLock(profile, owner) && profileHasLockRow(rows.Profile)) {
    if (ownership) {
      writeJson(ownerPath, {
        ...ownership,
        baselineLocked: false,
        pendingStop: { runId: c.runId, reason: cleanReason, actions: fix },
        lastSaveAt: c.now,
      });
    }
    return perform([lockCellOp(c, binding, rows, '')]);
  }
  if (ownership?.baselineLocked) {
    writeJson(ownerPath, { ...ownership, baselineLocked: false });
  }
  unlockLocal(c, binding.sheetId, binding.deviceId);
  stop(cleanReason, ...fix);
}

function finishPendingStop(c, binding, profile, ownerPath, ownership) {
  const owner = { deviceId: binding.deviceId, runId: c.runId };
  if (!ownership?.pendingStop || ownership.pendingStop.runId !== c.runId || holdsLock(profile, owner)) return;
  const { reason, actions } = ownership.pendingStop;
  writeJson(ownerPath, { ...ownership, pendingStop: null, baselineLocked: false });
  unlockLocal(c, binding.sheetId, binding.deviceId);
  stop(reason, ...(actions ?? []));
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

// ---- Version timing helpers (R2) --------------------------------------------

function minutesSince(iso, now) {
  if (typeof iso !== 'string' || !iso) return Infinity;
  const diff = (Date.parse(now) - Date.parse(iso)) / 60000;
  return Number.isFinite(diff) ? diff : Infinity;
}

function versionWaitLeft(ownership, versions, now) {
  let maxLeft = 0;
  let why = null;
  for (const v of versions) {
    const at = ownership?.versionSends?.[String(v)];
    if (!at) continue;
    const elapsed = minutesSince(at, now);
    if (elapsed < VERSION_WINDOW_MINUTES) {
      const left = Math.max(1, Math.ceil(VERSION_WINDOW_MINUTES - elapsed));
      if (left > maxLeft) {
        maxLeft = left;
        why = { version: String(v), elapsed: Math.max(0, Math.floor(elapsed)), left };
      }
    }
  }
  return why;
}

function noteVersionSend(ownerPath, ownership, nextVersion, now, extra = {}) {
  const updated = {
    ...ownership,
    ...extra,
    lastSaveAt: now,
    versionSends: { ...(ownership.versionSends ?? {}), [String(nextVersion)]: now },
  };
  writeJson(ownerPath, updated);
  return updated;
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

// R5 + R8: Strip migration's own Step-4 v1-settled denial entries from Applications.evidence
// before digesting so Step 4's warning settlement is allowed while any other edit still fails.
function normalizeApplicationsRowForDigest(row, headerRow) {
  const copy = [...row];
  const evAt = headerRow.indexOf('evidence');
  if (evAt >= 0 && typeof copy[evAt] === 'string' && copy[evAt].trim()) {
    try {
      const parsed = JSON.parse(copy[evAt]);
      if (Array.isArray(parsed)) {
        const filtered = parsed.filter((e) => !(isObject(e) && e.kind === 'historyDenied' && typeof e.mark === 'string' && e.mark.startsWith(V1_SETTLED_MARK_PREFIX)));
        copy[evAt] = JSON.stringify(filtered);
      }
    } catch { /* leave malformed cell verbatim so digest catches it */ }
  }
  return trimmedRow(copy);
}

// Digest every cell of every v1 tab, excluding Profile.lock, the 3 inserted Jobs columns
// (found by header name), and migration's own Step-4 v1-settled warning denials.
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
      const norm = tab === 'Jobs'
        ? normalizeJobsRowForDigest(row, header)
        : tab === 'Applications'
          ? normalizeApplicationsRowForDigest(row, header)
          : trimmedRow(row);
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
      'Migration takes at most 500 rows per job. Nothing was changed.');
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

  return { ok: true, toAdd, finalRows, targetHistoryRows };
}

// ---- R5: Shared v1/v2 parity comparison (decisions + warnings + queue) ------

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

// Plan Step-4 evidence updates for explicit `historyWarning` entries that were
// settled on version 1 (i.e. their `history` blocker was removed on v1).
function planV1SettledWarningDenials(rows, storeV1, c) {
  const appsTable = parseTable('Applications', rows.Applications);
  const options = { interpretsInput: c.input.interpretsInput };
  const cells = [];
  for (const app of storeV1.applications) {
    if (app.state === 'failed') continue;
    if (app.blockers.includes('history')) continue;
    const openW = openExplicitWarnings(app);
    if (!openW.length) continue;
    const warningTimes = openW.map((w) => w.at);
    const denial = {
      at: c.now,
      kind: 'historyDenied',
      detail: 'Settled on version 1 before Sheet update',
      mark: `${V1_SETTLED_MARK_PREFIX}${digestOf(warningTimes).slice(0, 12)}`,
      date: c.now.slice(0, 10),
      warnings: warningTimes,
    };
    const nextEvidence = [...app.evidence, denial];
    if (JSON.stringify(nextEvidence).length > MAX_CELL_CHARS) {
      stop(`Application ${app.applicationId} evidence exceeds the ${MAX_CELL_CHARS}-character cell limit`, 'Nothing was changed.');
    }
    cells.push(...cellUpdates('Applications', appsTable, app.applicationId, { evidence: nextEvidence }, options));
  }
  return cells;
}

function verifyV1V2Parity(rawTabs, now) {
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
    const t1 = toldApplied(storeV1, j1).map((j) => j.jobId);
    const t2 = toldApplied(storeV2, j2).map((j) => j.jobId);
    if (digestOf(t2) !== digestOf(t1)) {
      return { ok: false, reason: `Job ${j2.jobId} open site warnings (toldApplied) differ between version 1 and version 2.` };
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
    if (hasOpenSiteWarning(a2, { version: 2 }) !== hasOpenSiteWarning(a1, { version: 1 })) {
      return { ok: false, reason: `Application ${a2.applicationId} site warning state differs between version 1 and version 2.` };
    }
    if (digestOf(a2.blockers) !== digestOf(a1.blockers)) {
      return { ok: false, reason: `Application ${a2.applicationId} blockers differ between version 1 and version 2.` };
    }
    if (rulesOut(storeV2, a2, now) !== rulesOut(storeV1, a1, now)) {
      return { ok: false, reason: `Application ${a2.applicationId} history hold (rulesOut) differs between version 1 and version 2.` };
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
    const b1 = normBarred(barred(storeV1, storeV1.jobs[i], now));
    const b2 = normBarred(barred(storeV2, storeV2.jobs[i], now));
    if (digestOf(b2) !== digestOf(b1)) {
      return { ok: false, reason: `Job ${storeV2.jobs[i].jobId} approval decision (barred) differs between version 1 and version 2.` };
    }
  }
  const listIds = [...new Set(storeV1.jobs.map((j) => j.listId).filter(Boolean))];
  for (const listId of listIds) {
    const q1 = queue(storeV1, listId, now);
    const q2 = queue(storeV2, listId, now);
    const normQ = (q) => ({
      chosen: q.chosen.map((j) => j.jobId),
      left: q.left.map((item) => item.jobId),
    });
    if (digestOf(normQ(q2)) !== digestOf(normQ(q1))) {
      return { ok: false, reason: `Approval queue for list ${listId} differs between version 1 and version 2.` };
    }
  }

  return { ok: true, storeV1, storeV2 };
}

function canRollBack(rawTabs, now) {
  const jobsHeader = rawTabs.Jobs?.[0] ?? [];
  if (!jobsHeader.includes('history')) {
    return { ok: false, reason: 'This Sheet was created at version 2 without the old history column and has no way back to version 1.' };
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
      const waitOne = ownership.versionSends?.['1'] ? minutesSince(ownership.versionSends['1'], now) : Infinity;
      const minElapsed = Math.min(waitSave, waitOne);
      if (minElapsed < VERSION_WINDOW_MINUTES) {
        const left = Math.max(1, Math.ceil(VERSION_WINDOW_MINUTES - minElapsed));
        return {
          ok: false,
          reason: `The previous migration record was cleared after renaming, and its last save was ${Math.max(0, Math.floor(minElapsed))} minutes ago`,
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
      reason: `The ${APPLICATION_HISTORY_TAB} tab is a chart or unreadable tab`,
      actions: rawVer === 1 ? [R4_START_OVER] : ['Ask whoever set up Tapjob to inspect the Sheet.'],
    };
  }

  // R3: Proof that the columns are ours = tab with our ID is there AND all 3 headings exist in Jobs EXACTLY ONCE,
  // AND ApplicationHistory has valid v2 headers.
  if (!hasAllThreeJobHeadersOnce(jobsHeader)) {
    return {
      ok: false,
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
      reason: `Row 1 of ${APPLICATION_HISTORY_TAB} does not have valid version 2 headings`,
      actions: rawVer === 1
        ? [R4_START_OVER]
        : ['Restore row 1 of ApplicationHistory from the Sheet’s version history.'],
    };
  }

  return { ok: true, hasOurStructure: true, voidedOldRecord: false };
}

// ---- Migration flow (v1 -> v2) ----------------------------------------------

function runMigrate(c, binding, rows, rawVer, profile, ownership, { allNames, tabIds, jobsCols, histCols }) {
  const ownerPath = c.project.at('migration.json');
  const owner = { deviceId: binding.deviceId, runId: c.runId };

  finishPendingStop(c, binding, profile, ownerPath, ownership);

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
      // R7: Suspect mixed read on v2 (first read refuses "read afresh"; second separate read with same contents finishes!).
      if (ownership.state === 'migrating') {
        const expectedJobIds = Object.keys(ownership.rowDigests?.Jobs?.rows ?? {});
        const blankExisting = storeV2.jobs.find((j) => expectedJobIds.includes(j.jobId) && j.historyRows === '');
        const missingMigratedRows = Number.isInteger(ownership.migratedRowCount) && storeV2.applicationHistory.length < ownership.migratedRowCount;
        if (blankExisting || missingMigratedRows) {
          const suspectDigest = digestOf({
            historyRows: storeV2.jobs.map((j) => [j.jobId, j.historyRows]),
            hist: rows[APPLICATION_HISTORY_TAB],
          });
          if (ownership.confirmedMixedDigest !== suspectDigest) {
            if (ownership.mixedReadDigest !== suspectDigest) {
              const updatedOwn = { ...ownership, mixedReadDigest: suspectDigest, confirmedMixedDigest: null };
              writeJson(ownerPath, updatedOwn);
              const detail = blankExisting
                ? 'The Sheet read looked like mixed versions: Profile says version 2 while Jobs is missing historyRows'
                : 'The Sheet read looked like mixed versions: Profile says version 2 while ApplicationHistory has fewer rows than migrated';
              return stopReleasing(c, binding, rows, profile, ownerPath, updatedOwn, detail, [
                `Read the Sheet afresh and ${AGAIN_MIGRATE.toLowerCase()}.`,
              ]);
            }
            // Second separate read showed the exact same contents: confirm this as the real state
            // and keep confirmedMixedDigest across Step 6's remaining lock/readable/release turns.
            ownership = { ...ownership, mixedReadDigest: null, confirmedMixedDigest: suspectDigest };
            writeJson(ownerPath, ownership);
          }
        } else if (ownership.mixedReadDigest || ownership.confirmedMixedDigest) {
          ownership = { ...ownership, mixedReadDigest: null, confirmedMixedDigest: null };
          writeJson(ownerPath, ownership);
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

    checkLockRowPresent(rows, rawVer);
    if (readableCells.length > 0) {
      const locking = ensureBothLocks(c, binding, rows, profile);
      if (locking) return locking;
      if (ownership) writeJson(ownerPath, { ...ownership, lastSaveAt: c.now });
      return perform([{ op: 'updateCells', sheetId: binding.sheetId, cells: readableCells.slice(0, MIGRATE_BATCH_ROWS * 2) }]);
    }

    if (profile.lock) {
      if (!holdsLock(profile, owner)) return staleLock(c, binding, rows, profile);
      const back = heldStill(c, binding, rows, profile);
      if (back) return back;
      if (ownership) writeJson(ownerPath, { ...ownership, baselineLocked: false, lastSaveAt: c.now });
      return perform([lockCellOp(c, binding, rows, '')]);
    }

    const paused = localLock(c, binding.sheetId, binding.deviceId, { rows });
    if (paused) return paused;
    if (ownership) {
      writeJson(ownerPath, {
        ...ownership,
        state: 'done',
        migrationConfirmed: false,
        baselineLocked: false,
        pendingStop: null,
        mixedReadDigest: null,
        confirmedMixedDigest: null,
        migratedRowCount: storeV2.applicationHistory.length,
      });
    }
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

  // ---- Version 1: R2 version-window guard BEFORE changing anything ----
  const recentOne = versionWaitLeft(ownership, ['1'], c.now);
  if (recentOne) {
    return stopReleasing(
      c, binding, rows, profile, ownerPath, ownership,
      `A save of version 1 was sent ${recentOne.elapsed} minutes ago and may still arrive`,
      [`Wait ${recentOne.left} more minute${recentOne.left === 1 ? '' : 's'}, then ${AGAIN_MIGRATE.toLowerCase()}.`],
    );
  }

  // ---- Step 1: Read-only start conditions & checks (change nothing!) ----
  checkLockRowPresent(rows, rawVer);
  checkOpenAttempts(c, rows);
  checkOpenSearchLedger(c, binding, profile);

  const ownCheck = inspectOwnership(binding, ownership, allNames, tabIds, rows, 1, c.now);
  if (!ownCheck.ok) {
    return stopReleasing(c, binding, rows, profile, ownerPath, ownership, ownCheck.reason, ownCheck.actions);
  }
  const { hasOurStructure, voidedOldRecord } = ownCheck;
  if (hasOurStructure && (!Number.isInteger(histCols) || histCols < Object.keys(tabsForVersion(2).ApplicationHistory.columns).length)) {
    return stopReleasing(c, binding, rows, profile, ownerPath, ownership,
      'The ApplicationHistory tab grid is too narrow to hold all 12 columns', [R4_START_OVER]);
  }
  const activeOwnership = voidedOldRecord ? null : ownership;
  const carriedVersionSends = ownership?.versionSends ? { ...ownership.versionSends } : {};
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
      return stopReleasing(c, binding, rows, profile, ownerPath, activeOwnership,
        `ApplicationHistory rows are not valid: ${error.message}`, [R4_START_OVER]);
    }
  }
  const existingByJob = new Map(storeV1.jobs.map((j) => [j.jobId, []]));
  for (const r of existingHistRows) {
    if (!existingByJob.has(r.jobId)) {
      return stopReleasing(c, binding, rows, profile, ownerPath, activeOwnership,
        'ApplicationHistory holds a row for a job that is not in Jobs', [R4_START_OVER]);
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
      return stopReleasing(c, binding, rows, profile, ownerPath, activeOwnership, planned.reason, [R4_START_OVER]);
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
        return stopReleasing(c, binding, rows, profile, ownerPath, activeOwnership,
          `Planned migration for job ${j.jobId} failed integrity verification`, [R4_START_OVER]);
      }
    }
    const sheetIdx = createHistoryIndex({ jobs: simJobs, applicationHistory: allFinalRows });
    if (!sheetIdx.valid) {
      return stopReleasing(c, binding, rows, profile, ownerPath, activeOwnership,
        'Planned ApplicationHistory rows failed whole-Sheet verification', [R4_START_OVER]);
    }
  }

  // R2: A new migration ALWAYS asks for confirmation, whatever state the record is in.
  // Only a migration that was confirmed (`migrationConfirmed: true`) and is still going on (`state === 'migrating'`) continues without asking!
  const continuingConfirmed = Boolean(activeOwnership && activeOwnership.state === 'migrating' && activeOwnership.migrationConfirmed === true);
  if (!continuingConfirmed && c.input.confirmed !== true) {
    // If the Sheet shows v1 after an interrupted rollback, mark rollback finished cleanly if we hold no lock.
    if (ownership && ownership.state === 'rollingBack' && !holdsLock(profile, owner)) {
      writeJson(ownerPath, { ...ownership, state: 'rolledBack', rollback: null, migrationConfirmed: false, baselineLocked: false });
    }
    return ask(c, 'confirmMigrate', 'Update Sheet', [
      'Ready to update your Sheet from schema version 1 to version 2',
      `Jobs to update · ${storeV1.jobs.length}`,
      `ApplicationHistory rows to add · ${allToAdd.length}`,
      'Will add the ApplicationHistory tab and insert applicationStatus, employerHistory and historyRows after the last headed column in Jobs',
      'Your existing history column will stay frozen as a record of before',
      'Before saying yes: stop every other machine and run that uses this Sheet, close their threads and wait 15 minutes',
    ], ['Say “yes, update my Sheet” to proceed.', 'Say “stop” to leave your Sheet at version 1.']);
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
      lastSaveAt: c.now,
      versionSends: carriedVersionSends,
      rollback: null,
    };
    writeJson(ownerPath, own);
  } else if (!own.baselineLocked || own.baselineRunId !== c.runId || own.state !== 'migrating' || !own.migrationConfirmed) {
    own = {
      ...own,
      // R3 + O7: Before structure is inserted, always refresh places afresh from current headings!
      ...(!hasOurStructure && { columns: freshColumns, jobsHeaderBefore: trimmedRow(jobsHeader) }),
      rowDigests: computeRowDigests(rows),
      baselineRunId: c.runId,
      baselineLocked: true,
      migrationConfirmed: true,
      state: 'migrating',
      pendingStop: null,
      mixedReadDigest: null,
      migratedRowCount: undefined,
      rollback: null,
    };
    writeJson(ownerPath, own);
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
    const histHeaders = Object.keys(tabsForVersion(2).ApplicationHistory.columns);
    return perform([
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
    writeJson(ownerPath, { ...own, lastSaveAt: c.now });
    return perform([{ op: 'appendRows', sheetId: binding.sheetId, tab: APPLICATION_HISTORY_TAB, header: actualHistHeader, rows: batch }]);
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
    writeJson(ownerPath, { ...own, lastSaveAt: c.now });
    return perform([{ op: 'updateCells', sheetId: binding.sheetId, cells: listUpdates.slice(0, MIGRATE_BATCH_ROWS) }]);
  }

  // ---- Step 4c (R5): Settle any explicit `historyWarning` whose `history` blocker was already cleared on v1 ----
  const settledWarningCells = planV1SettledWarningDenials(rows, storeV1, c);
  if (settledWarningCells.length > 0) {
    writeJson(ownerPath, { ...own, lastSaveAt: c.now });
    return perform([{ op: 'updateCells', sheetId: binding.sheetId, cells: settledWarningCells.slice(0, MIGRATE_BATCH_ROWS) }]);
  }

  // ---- Step 5: Check fresh full read against digests & full v1/v2 parity, then set schemaVersion = '2' ALONE ----
  const digestFault = compareRowDigests(own.rowDigests, computeRowDigests(rows));
  if (digestFault) {
    return stopReleasing(c, binding, rows, profile, ownerPath, own,
      `The Sheet changed during migration: ${digestFault}`,
      [`${AGAIN_MIGRATE} to copy the change and check again.`]);
  }
  const parity = verifyV1V2Parity(rows, c.now);
  if (!parity.ok) {
    return stopReleasing(c, binding, rows, profile, ownerPath, own,
      `Pre-switch check failed: ${parity.reason}`,
      [R4_START_OVER]);
  }

  // R2: Record try of '2' in ownership record BEFORE returning the version cell save!
  noteVersionSend(ownerPath, own, '2', c.now, {
    migratedRowCount: parity.storeV2.applicationHistory.length,
    mixedReadDigest: null,
  });
  return versionCellOp(c, binding, rows, '2');
}

// ---- Way back flow (v2 -> 2-to-1 -> v1) -------------------------------------

function runRollback(c, binding, rows, rawVer, profile, ownership, { allNames, tabIds }) {
  const ownerPath = c.project.at('migration.json');
  const owner = { deviceId: binding.deviceId, runId: c.runId };

  finishPendingStop(c, binding, profile, ownerPath, ownership);

  // Already back at version 1 (finish releasing locks if interrupted right after '1' landed)
  if (rawVer === 1) {
    if (ownership?.state === 'rollingBack' && profile.lock) {
      checkLockRowPresent(rows, rawVer);
      if (!holdsLock(profile, owner)) return staleLock(c, binding, rows, profile);
      const back = heldStill(c, binding, rows, profile);
      if (back) return back;
      writeJson(ownerPath, { ...ownership, baselineLocked: false, lastSaveAt: c.now });
      return perform([lockCellOp(c, binding, rows, '')]);
    }
    if (ownership?.state === 'rollingBack') {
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
    return {
      step: 'done',
      alreadyVersion1: true,
      screen: screen(c, 'Way back', [
        'Your Sheet is already at schema version 1',
        'Nothing was changed',
      ], ['Say “what’s my status?” to view your records.']),
    };
  }

  // ---- Currently at '2-to-1': wait 15 min, recheck on fresh read, then set '1' or restore '2' ----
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
      return ask(c, 'waitRollback', 'Way back', [
        'Schema version is now 2-to-1',
        `Wait ${ROLLBACK_WAIT_MINUTES} minutes so no earlier save is still on its way, then check again`,
      ], [`Wait ${ROLLBACK_WAIT_MINUTES} minutes, then ${AGAIN_ROLLBACK.toLowerCase()}.`], undefined, undefined, { waitMinutes: ROLLBACK_WAIT_MINUTES });
    }

    // R2: Wait >= 15 min since `seenTwoToOneAt` AND >= 15 min since any try of `2` or `2-to-1`!
    const elapsedSeen = minutesSince(rb.seenTwoToOneAt, c.now);
    const leftSeen = elapsedSeen < ROLLBACK_WAIT_MINUTES ? Math.max(1, Math.ceil(ROLLBACK_WAIT_MINUTES - elapsedSeen)) : 0;
    const otherSend = versionWaitLeft(ownership, ['2', '2-to-1'], c.now);
    const remaining = Math.max(leftSeen, otherSend?.left ?? 0);
    if (remaining > 0) {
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
      // R2: With a try of `1` already noted (`sendingOne`), a save of `1` may still arrive -> stop for supervised recovery!
      if (rb.sendingOne === true) {
        return stopReleasing(c, binding, rows, profile, ownerPath, ownership,
          `The way back failed after version 1 was already being sent: ${check.reason}`,
          ['Stop for supervised recovery. Do not switch to version 2 until you verify no delayed save of version 1 can still arrive.']);
      }
      // Safe to restore '2' alone, provided no try of '1' is < 15 min old!
      const recentOne = versionWaitLeft(ownership, ['1'], c.now);
      if (recentOne) {
        return stopReleasing(c, binding, rows, profile, ownerPath, ownership,
          `Cannot restore version 2 yet because a save of version 1 was sent ${recentOne.elapsed} minutes ago`,
          [`Wait ${recentOne.left} more minute${recentOne.left === 1 ? '' : 's'}, then ${AGAIN_ROLLBACK.toLowerCase()}.`]);
      }
      noteVersionSend(ownerPath, ownership, '2', c.now, {
        rollback: { ...rb, restoringTwo: true, abortReason: check.reason },
      });
      return versionCellOp(c, binding, rows, '2');
    }

    // Check holds after wait: note in ownership record that '1' is being sent, THEN set version to '1' ALONE!
    noteVersionSend(ownerPath, ownership, '1', c.now, {
      rollback: { ...rb, sendingOne: true },
    });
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
        return perform([{ op: 'updateCells', sheetId: binding.sheetId, cells: restoreCells.slice(0, MIGRATE_BATCH_ROWS * 2) }]);
      }
      if (profile.lock) {
        if (!holdsLock(profile, owner)) return staleLock(c, binding, rows, profile);
        const back = heldStill(c, binding, rows, profile);
        if (back) return back;
        writeJson(ownerPath, { ...ownership, baselineLocked: false, lastSaveAt: c.now });
        return perform([lockCellOp(c, binding, rows, '')]);
      }
      const abortReason = ownership.rollback.abortReason ?? 'History changed during the way back';
      writeJson(ownerPath, { ...ownership, state: 'done', baselineLocked: false, rollback: null });
      unlockLocal(c, binding.sheetId, binding.deviceId);
      stop(`The way back stopped and the Sheet was returned safely to version 2: ${abortReason.replace(/\.$/, '')}`,
        'Your version 2 records are intact. Fix forward on version 2.');
    }

    // R2: Never write '2-to-1' while a try of '1' is < 15 min old!
    const recentOne = versionWaitLeft(ownership, ['1'], c.now);
    if (recentOne) {
      return stopReleasing(c, binding, rows, profile, ownerPath, ownership,
        `A save of version 1 was sent ${recentOne.elapsed} minutes ago and may still arrive`,
        [`Wait ${recentOne.left} more minute${recentOne.left === 1 ? '' : 's'}, then ${AGAIN_ROLLBACK.toLowerCase()}.`]);
    }

    const check = canRollBack(rows, c.now);
    if (!check.ok) {
      return stopReleasing(c, binding, rows, profile, ownerPath, ownership,
        check.reason, ['The Sheet stays at version 2. Problems are fixed forward.']);
    }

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
      writeJson(ownerPath, { ...ownership, lastSaveAt: c.now });
      return perform([{ op: 'updateCells', sheetId: binding.sheetId, cells: blankCells.slice(0, MIGRATE_BATCH_ROWS * 2) }]);
    }

    // Step 1b (R2): Record try of '2-to-1' BEFORE returning the version cell save ALONE!
    noteVersionSend(ownerPath, ownership, '2-to-1', c.now, {
      state: 'rollingBack',
      migrationConfirmed: false,
      rollback: { inProgress: true, seenTwoToOneAt: null, sendingOne: false, restoringTwo: false, runId: c.runId },
    });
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

    // R10: Reject any supplied runId that was not handed out by this command!
    if (given.runId !== undefined && given.runId !== null && given.runId !== '') {
      if (!hadRunId || !isIssuedRun(locksRoot, c.binding.sheetId, given.runId)) {
        stop('That run ID was not issued by the Sheet update command',
          `Start a fresh run without \`runId\` and ${action === 'rollback' ? AGAIN_ROLLBACK.toLowerCase() : AGAIN_MIGRATE.toLowerCase()}.`);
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

    const ownership = readJson(c.project.at('migration.json'), 'The migration ownership record', isOwnership);

    if (!c.input.file) {
      recordIssuedRun(locksRoot, binding.sheetId, c.runId);
      return { ...needSheet(c, binding.sheetId, 'metadata'), account: binding.mailbox, runId: c.runId };
    }
    const earlySheet = checkSheet(binding, c.input.file, binding.mailbox);
    if (!earlySheet.ok && !earlySheet.missing) {
      stop(earlySheet.reason.replace(/\.$/, ''), 'Ask whoever set up Tapjob to check the Sheet’s owner, sharing and trash status in Drive.');
    }
    if (earlySheet.missing) throw new TapjobError('INCOMPLETE_READ', earlySheet.reason, { missing: earlySheet.missing });

    if (!c.input.tabs || !Array.isArray(c.input.tabNames)) {
      recordIssuedRun(locksRoot, binding.sheetId, c.runId);
      return { ...needSheet(c, binding.sheetId, 'rows'), account: binding.mailbox, runId: c.runId };
    }

    const meta = checkTabIdsAndColumns(c.input);
    const rows = readAllTabs(c.input);
    if (!rows || !TAB_NAMES.every((t) => rows[t])) {
      recordIssuedRun(locksRoot, binding.sheetId, c.runId);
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

    if (['do', 'need', 'ask'].includes(result.step)) {
      recordIssuedRun(locksRoot, binding.sheetId, c.runId);
    }
    const goesOn = ['do', 'need'].includes(result.step);
    return goesOn ? { ...result, account: typedProfile.mailbox, runId: c.runId } : letGo(c, { ...result, runId: c.runId });
  } catch (error) {
    let reason;
    let actions;
    const unread = { CHANGED_READ: 'again', INCOMPLETE_READ: 'proof' }[error.code];
    const told = session && error.missing ? forClaude({ reason: error.message, missing: error.missing }, c.input).reason : error.message;
    if (unread) {
      if (locksRoot && c.binding?.sheetId) recordIssuedRun(locksRoot, c.binding.sheetId, c.runId);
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
    } else {
      throw error;
    }
    if (locksRoot && c.binding?.sheetId) recordIssuedRun(locksRoot, c.binding.sheetId, c.runId);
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
      reason: lockErrorReason(error) ?? `Sheet update stopped (${error.code ?? error.name}), and nothing was changed. Check the input and try again.`,
    };
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.step === 'blocked' ? 2 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
