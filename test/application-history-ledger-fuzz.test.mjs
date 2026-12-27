// Seeded random test over search runs on version 2 (both plain and Claude Code connectors).
// Exercises: plan (confirmed/ambiguous history, coverage, corrections), trim (several answers),
// heartbeat, lock, check, report, verify (this save, older save, heartbeat/lock writes, latest),
// unlock, stop and new session, cuts after any part, lost answers, late-arriving saves, and
// hand edits at every kind of cell.
// Prints the seed and move log on any failure.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { fillRead, keepRead, READ_FIELDS, SHEETS_READ } from '../skills/shared/lib/claude-reads.mjs';
import { endWrite, fillWrite, keepSave, SAVE_AGAIN_REQUEST, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { parseTable } from '../skills/shared/lib/table.mjs';
import { APPLICATION_HISTORY_TAB, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { ids, NOW, recordsV2, sheetValues } from '../skills/shared/fixtures/records.mjs';
import { formatHistoryRows } from '../skills/shared/lib/history-events.mjs';
import { independentCheckReadableTexts } from './helpers/independent-readable.mjs';

const ME = 'person@example.test';
const EMPTY_LIST = formatHistoryRows('', []);
const V2_TABS = ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies', APPLICATION_HISTORY_TAB];
const NONE = { languages: 'none', licences: 'none', degree: 'none', level: 'none', years: 'none', travel: 'none', staffing: 'none' };
const SEARCH_SETTING = {
  key: 'search',
  value: JSON.stringify({ titles: ['Support Engineer'], locations: ['Remote (US)'], payFloor: null, skipEmployers: [], skipKinds: [] }),
  scope: '',
  source: 'tapjob',
  updatedAt: NOW,
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function leadFor(employer, { postingId, url, title = 'Support Engineer', pass = 1, eligibility = [], checkedAt = NOW } = {}) {
  return {
    employer, title, location: 'Remote (US)', postingId, url,
    aliases: [], source: 'careers', sourceKind: 'careers', pass,
    destination: { trusted: true, open: true }, checkedAt,
    titleMatch: 'yes', locationMatch: 'yes', jurisdiction: 'US',
    eligibility, requirements: NONE, mustHaves: [],
    pay: { min: 120000, max: 150000, currency: 'USD', period: 'year', basis: 'base' },
    fit: 'strong', reason: 'Matches duties',
  };
}

function storedSearch(project) {
  const file = join(project, '.tapjob', 'search.json');
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

function collectLedgerEvents(ledger) {
  const out = [];
  if (!ledger) return out;
  for (const a of ledger.appends ?? []) {
    if (a.tab === APPLICATION_HISTORY_TAB) {
      for (const r of a.records ?? []) out.push(r.eventId);
    }
  }
  for (const ev of ledger.evidence ?? []) {
    for (const s of ev.stages ?? []) {
      for (const r of s.rows ?? []) out.push(r.eventId);
    }
  }
  return out;
}

function collectLedgerAppends(ledger) {
  const out = [];
  if (!ledger) return out;
  const tabs = tabsForVersion(2);
  for (const a of ledger.appends ?? []) {
    const idCol = tabs[a.tab].id;
    for (const r of a.records ?? []) out.push({ tab: a.tab, id: r[idCol] });
  }
  return out;
}

function assertSheetHealthy(tabsRaw, label, { checkReadable = true } = {}) {
  const tabs = tabsForVersion(2);
  for (const tabName of V2_TABS) {
    const rows = tabsRaw[tabName];
    const parsed = parseTable(tabName, rows, { version: 2 });
    const idCol = tabs[tabName].id;
    const seen = new Set();
    for (const rec of parsed.records) {
      const id = rec[idCol];
      assert.ok(!seen.has(id), `${label}: duplicate ${tabName}.${idCol} = ${id}`);
      seen.add(id);
    }
  }
  const wrapped = Object.fromEntries(V2_TABS.map((title) => [
    title,
    { pages: [{ startRow: 1, count: tabsRaw[title].length, values: tabsRaw[title], more: false, grid: { before: tabsRaw[title].length, after: tabsRaw[title].length } }] },
  ]));
  const store = loadStore({ tabs: wrapped }, { tabs: V2_TABS, versions: [1, 2] });
  if (checkReadable) independentCheckReadableTexts(store, label);
  return store;
}

function allCommittedLanded(store, committed) {
  const tabs = tabsForVersion(2);
  const byTab = {
    Profile: store.rawTables?.Profile ?? [],
    Answers: store.answers ?? [],
    Jobs: store.jobs ?? [],
    Applications: store.applications ?? [],
    Replies: store.replies ?? [],
    [APPLICATION_HISTORY_TAB]: store.applicationHistory ?? [],
  };
  for (const evId of committed.events) {
    if (!byTab[APPLICATION_HISTORY_TAB].some((r) => r.eventId === evId)) return false;
  }
  for (const { tab, id } of committed.appends) {
    if (tab === 'Profile') continue;
    const idCol = tabs[tab].id;
    if (!byTab[tab].some((r) => r[idCol] === id)) return false;
  }
  return true;
}

function countOwedInRaw(tabsRaw, ledger) {
  if (!ledger) return { missingEvents: [], missingAppends: [], pendingCells: [], hasOwed: false };
  const tabs = tabsForVersion(2);
  const parsed = Object.fromEntries(V2_TABS.map((t) => [t, parseTable(t, tabsRaw[t], { version: 2 }).records]));
  const missingEvents = [];
  for (const evId of collectLedgerEvents(ledger)) {
    if (!parsed[APPLICATION_HISTORY_TAB].some((r) => r.eventId === evId)) missingEvents.push(evId);
  }
  const missingAppends = [];
  for (const a of ledger.appends ?? []) {
    const idCol = tabs[a.tab].id;
    for (const r of a.records ?? []) {
      if (!parsed[a.tab].some((x) => x[idCol] === r[idCol])) missingAppends.push(`${a.tab}:${r[idCol]}`);
    }
  }
  const pendingCells = [];
  for (const c of ledger.cells ?? []) {
    const rec = parsed[c.tab].find((r) => r[tabs[c.tab].id] === c.id);
    if (!rec || JSON.stringify(rec[c.header]) !== JSON.stringify(c.want)) pendingCells.push(`${c.tab}:${c.id}:${c.header}`);
  }
  let covOwed = false;
  if (ledger.coverage?.kind === 'append') {
    covOwed = !parsed.Profile.some((r) => r.key === 'historyCoverage');
  } else if (ledger.coverage?.kind === 'update') {
    const row = parsed.Profile.find((r) => r.key === 'historyCoverage');
    covOwed = !row || (ledger.coverage.cells ?? []).some((c) => JSON.stringify(row[c.header]) !== JSON.stringify(c.want));
  }
  return {
    missingEvents,
    missingAppends,
    pendingCells,
    hasOwed: missingEvents.length > 0 || missingAppends.length > 0 || pendingCells.length > 0 || covOwed,
  };
}

function buildSteps(writes) {
  const out = [];
  for (const u of writes?.before ?? []) out.push({ kind: 'update', cell: u });
  for (const a of writes?.appends ?? []) {
    for (const rec of a.records ?? []) out.push({ kind: 'append', tab: a.tab, rec });
  }
  for (const u of writes?.updates ?? []) out.push({ kind: 'update', cell: u });
  return out;
}

// ---- Plain connector harness ----

function createPlainHarness(t, seed) {
  const base = mkdtempSync(join(tmpdir(), `tapjob-fuzz-plain-${seed}-`));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const lockRoot = join(base, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const resumeFile = join(project, 'resume.pdf');
  writeFileSync(resumeFile, 'synthetic resume');
  const binding = {
    bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device,
    writerEpoch: 1, active: true, mailbox: ME, resumeFile, installedRevision: 'practice',
  };
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify(binding));
  const all = recordsV2({ includeOldHistory: false });
  all.Profile = [
    ...all.Profile.filter((r) => !['search', 'historyCoverage'].includes(r.key)),
    { ...SEARCH_SETTING },
  ];
  all.Jobs = [
    {
      ...all.Jobs[0],
      jobId: ids.job.A, employer: 'SeedCleanCo', employerKey: 'seedcleanco', title: 'Support Engineer',
      postingId: 'SEED-CLEAN-1', url: 'https://jobs.seedclean.example/1', aliases: [],
      listId: null, number: null, selected: false, dismissed: false, verification: 'verified',
      history: [], historyRows: EMPTY_LIST,
      applicationStatus: 'No application recorded', employerHistory: 'None recorded under this employer name',
    },
  ];
  all.Applications = [];
  all.ApplicationHistory = [];
  all.Replies = [];
  all.Answers = [];
  const services = createPracticeServices(all, { version: 2 });
  let clock = Date.parse(NOW);
  let seq = 7000 + (seed % 1000) * 200;
  const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
  const tick = (ms = 1000) => new Date(clock += ms).toISOString();
  const opts = { project, lockRoot, newId, versions: [1, 2] };

  const rawTabs = async () => {
    const snap = await readSnapshot(services, V2_TABS);
    return Object.fromEntries(V2_TABS.map((tab) => [tab, snap.tabs[tab].pages[0].values]));
  };
  const readInput = async () => ({
    root: project, binding, accounts: await services.mail.accounts(), file: await services.sheet.fileMetadata(),
    tabs: (await readSnapshot(services, V2_TABS)).tabs, now: tick(),
  });
  const call = async (cmd, extra = {}) => find(cmd, { ...(await readInput()), ...extra }, opts);
  const applySteps = async (stepList) => {
    for (const s of stepList) {
      if (s.kind === 'append') await services.sheet.appendRecords(s.tab, [s.rec]);
      else await services.sheet.updateCells([s.cell]);
    }
  };
  const handEditCell = async (tab, id, header, value) => {
    const raw = await rawTabs();
    const rows = raw[tab];
    const hdr = rows[0];
    const idCol = tabsForVersion(2)[tab].id;
    const idIdx = hdr.indexOf(idCol);
    const colIdx = hdr.indexOf(header);
    const rowIdx = rows.findIndex((r, i) => i > 0 && r[idIdx] === id);
    if (rowIdx < 1 || colIdx < 0) return false;
    await services.sheet.updateCells([{ tab, row: rowIdx + 1, column: colIdx, header, id, value }]);
    return true;
  };
  return {
    connector: 'plain', project, lockRoot, binding, services, opts, tick, rawTabs, readInput, call, applySteps, handEditCell,
    advanceMs(ms) { clock += ms; },
  };
}

// ---- Claude Code connector harness ----

function createClaudeHarness(t, seed) {
  const base = mkdtempSync(join(tmpdir(), `tapjob-fuzz-claude-${seed}-`));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const lockRoot = join(base, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const resumeFile = join(project, 'resume.pdf');
  writeFileSync(resumeFile, 'synthetic resume');
  const all = recordsV2({ includeOldHistory: false });
  all.Profile = [
    ...all.Profile.filter((r) => !['search', 'historyCoverage'].includes(r.key)),
    { ...SEARCH_SETTING },
  ];
  all.Jobs = [
    {
      ...all.Jobs[0],
      jobId: ids.job.A, employer: 'SeedCleanCo', employerKey: 'seedcleanco', title: 'Support Engineer',
      postingId: 'SEED-CLEAN-1', url: 'https://jobs.seedclean.example/1', aliases: [],
      listId: null, number: null, selected: false, dismissed: false, verification: 'verified',
      history: [], historyRows: EMPTY_LIST,
      applicationStatus: 'No application recorded', employerHistory: 'None recorded under this employer name',
    },
  ];
  all.Applications = [];
  all.ApplicationHistory = [];
  all.Replies = [];
  all.Answers = [];
  const connector = createClaudeConnector({ address: ME });
  const v2Tabs = Object.keys(tabsForVersion(2));
  const tabs = v2Tabs.map((title, i) => ({ sheetId: i + 1, title, rowCount: 1000, rows: sheetValues(title, all[title] ?? [], { version: 2 }) }));
  const sheet = connector.add(ME, `Tapjob-Fuzz-${seed}`, { tabs });
  const binding = {
    bindingVersion: 1, profileId: ids.profile, sheetId: sheet.id, deviceId: ids.device,
    writerEpoch: 1, active: true, mailbox: ME, resumeFile, installedRevision: 'practice',
  };
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify(binding));
  let clock = Date.now() - 20_000;
  let callNum = 0;
  let seq = 8000 + (seed % 1000) * 200;
  let session = `fuzz-sess-${seed}-1`;
  let sessNum = 1;
  const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
  const tick = (ms = 50) => new Date(clock = Math.min(Date.now(), clock + ms)).toISOString();

  const rawTabs = async () => Object.fromEntries(V2_TABS.map((title) => [title, sheet.tabs.find((x) => x.title === title).rows]));

  const takeSnapshotForRead = () => {
    const id = `r-${callNum += 1}`;
    fillRead({ hook_event_name: 'PreToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id } }, { project, now: tick(500) });
    const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
    const raw = connector.call('get_spreadsheet', req);
    return { id, req, raw };
  };
  const finishSnapshotRead = ({ id, req, raw }) => {
    keepRead({ hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: req, tool_response: raw, transcript_path: join(base, 't.jsonl'), cwd: project }, { project, now: tick(500), lockRoot });
  };

  const call = async (cmd, extra = {}, { existingRead = null } = {}) => {
    if (!existingRead) {
      const snap = takeSnapshotForRead();
      finishSnapshotRead(snap);
    }
    let taken;
    const res = find(cmd, {
      root: project, read: 'latest',
      file: { id: sheet.id, owner: ME, sharedWith: [], trashed: false, visibility: 'PRIVATE' },
      accounts: [ME], now: tick(500), ...extra,
    }, { session, project, lockRoot, newId, versions: [1, 2], onRead: (r) => { taken = r; } });
    if (taken && res.writes) {
      const { writes, ...rest } = res;
      const kept = keepSave(rest, { ...writes, writes }, { session, project, taken, step: cmd, now: tick(500), lockRoot });
      return { ...kept, _rawWrites: writes };
    }
    return res;
  };

  // Mode: 'full' | 'cut' | 'lost503' | 'inFlight'
  const sendSave = ({ mode = 'full', cutAt = Infinity, saveReq = SAVE_REQUEST } = {}) => {
    const id = `w-${callNum += 1}`;
    const filled = fillWrite({
      hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session,
      tool_input: { spreadsheetId: sheet.id, requests: [saveReq] },
    }, { project, now: tick(500), lockRoot });
    if (filled?.hookSpecificOutput?.permissionDecision === 'deny') {
      return { denied: true, reason: filled.hookSpecificOutput.permissionDecisionReason };
    }
    const reqs = filled.hookSpecificOutput.updatedInput.requests;
    if (mode === 'inFlight') {
      // Leave write unended so caller can read before write ends, or deliver it late!
      return {
        denied: false, total: reqs.length, inFlight: true,
        deliver: ({ error503 = false, partialCount = reqs.length } = {}) => {
          const slice = reqs.slice(0, partialCount);
          const resp = slice.length ? connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: slice }) : JSON.stringify({ spreadsheetId: sheet.id, replies: [] });
          if (error503) {
            endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, error: '503 UNAVAILABLE' }, { project });
          } else {
            endWrite({ hook_event_name: 'PostToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, tool_response: resp }, { project });
          }
          return { delivered: slice.length };
        },
      };
    }
    if (mode === 'lost503') {
      // Definite lost answer: 503 leaves `.writing` without `.wrote` (may still arrive late!)
      endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, error: '503 UNAVAILABLE' }, { project });
      return {
        denied: false, total: reqs.length, lost503: true,
        arriveLate: (partialCount = reqs.length) => {
          const slice = reqs.slice(0, partialCount);
          if (slice.length) connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: slice });
          return slice.length;
        },
      };
    }
    if (mode === 'cut' && cutAt < reqs.length) {
      const slice = reqs.slice(0, cutAt);
      if (slice.length) connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: slice });
      endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, error: '400 INVALID_ARGUMENT' }, { project });
      return { denied: false, total: reqs.length, sent: slice.length };
    }
    const resp = connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: reqs });
    endWrite({ hook_event_name: 'PostToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, tool_response: resp }, { project });
    return { denied: false, total: reqs.length, sent: reqs.length };
  };

  const handEditCell = async (tab, id, header, value) => {
    const tObj = sheet.tabs.find((x) => x.title === tab);
    const hdr = tObj.rows[0];
    const idCol = tabsForVersion(2)[tab].id;
    const idIdx = hdr.indexOf(idCol);
    const colIdx = hdr.indexOf(header);
    const rowIdx = tObj.rows.findIndex((r, i) => i > 0 && r[idIdx] === id);
    if (rowIdx < 1 || colIdx < 0) return false;
    while (tObj.rows[rowIdx].length <= colIdx) tObj.rows[rowIdx].push('');
    tObj.rows[rowIdx][colIdx] = value;
    return true;
  };

  const nextSession = () => { session = `fuzz-sess-${seed}-${sessNum += 1}`; return session; };

  const advancePastWriteWait = (ms = 4 * 60_000) => {
    const readsDir = join(project, '.tapjob', 'reads');
    if (!existsSync(readsDir)) return;
    for (const f of readdirSync(readsDir)) {
      if (!f.endsWith('.writing')) continue;
      const p = join(readsDir, f);
      try {
        const obj = JSON.parse(readFileSync(p, 'utf8'));
        obj.at = new Date(Date.parse(obj.at) - ms).toISOString();
        writeFileSync(p, JSON.stringify(obj));
      } catch { /* ignore */ }
    }
  };

  return {
    connector: 'claude', project, lockRoot, binding, sheet, tick, rawTabs, call, sendSave, handEditCell,
    takeSnapshotForRead, finishSnapshotRead, nextSession,
    getSession: () => session,
    advanceMs: advancePastWriteWait,
  };
}

// ---- Random search run driver ----

export async function runSeededSequence(t, connectorKind, seed, { moves = 28 } = {}) {
  const rng = mulberry32(seed);
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const h = connectorKind === 'plain' ? createPlainHarness(t, seed) : createClaudeHarness(t, seed);
  const log = [];
  const failCtx = () => `[connector=${connectorKind} seed=${seed}] trace:\n${log.map((l, i) => `  ${i}: ${l}`).join('\n')}`;

  let runId = null;
  let passNum = 0;
  let empSeq = 0;
  let lockWrites = null;
  let heartbeatWrites = null;
  let olderPlanWrites = null;
  let activeWrites = null;
  let activeLedger = null;
  let pendingLateDelivery = null; // { deliver / arriveLate, untilMs }
  let inFlightWaitActive = false;
  let handEditedSinceTapjob = false;

  // Committed state for the CURRENT active run (cleared only on explicit unlock/stop)
  let committed = {
    events: new Set(),
    appends: [], // { tab, id }
    cells: new Map(), // key -> { tab, id, header, want }
    confirmedEmployers: new Map(), // employerKey -> { employer, postingId, url }
    reportedChanged: new Set(),
    listId: null,
  };

  const resetRunTracking = () => {
    runId = null;
    passNum = 0;
    lockWrites = null;
    heartbeatWrites = null;
    olderPlanWrites = null;
    activeWrites = null;
    activeLedger = null;
    pendingLateDelivery = null;
    inFlightWaitActive = false;
    committed = {
      events: new Set(),
      appends: [],
      cells: new Map(),
      confirmedEmployers: new Map(),
      reportedChanged: new Set(),
      listId: null,
    };
  };

  const recordCommittedLedger = (ledger, { confirmed = [] } = {}) => {
    for (const evId of collectLedgerEvents(ledger)) committed.events.add(evId);
    for (const a of collectLedgerAppends(ledger)) {
      if (!committed.appends.some((x) => x.tab === a.tab && x.id === a.id)) committed.appends.push(a);
    }
    for (const c of ledger.cells ?? []) {
      committed.cells.set(`${c.tab}:${c.id}:${c.header}`, c);
    }
    for (const item of confirmed) committed.confirmedEmployers.set(item.postingId, item);
    activeLedger = ledger;
  };

  const checkInvariants = async (stepName) => {
    const raw = await h.rawTabs();
    const store = assertSheetHealthy(raw, `${stepName} ${failCtx()}`, { checkReadable: !handEditedSinceTapjob });
    const search = storedSearch(h.project);

    if (runId && activeLedger) {
      const owed = countOwedInRaw(raw, activeLedger);
      // Invariant 2: While anything in activeLedger is not landed (and not reported changed),
      // the stored ledger MUST still exist in search.json!
      if (owed.missingEvents.length > 0) {
        assert.ok(
          search?.ledger,
          `${stepName}: unlanded ApplicationHistory rows (${owed.missingEvents.join(', ')}) lost their stored ledger!\n${failCtx()}`,
        );
      }
      if (owed.missingAppends.length > 0) {
        assert.ok(
          search?.ledger,
          `${stepName}: unlanded appends (${owed.missingAppends.join(', ')}) lost their stored ledger!\n${failCtx()}`,
        );
      }
      if (owed.hasOwed && !owed.pendingCells.every((k) => committed.reportedChanged.has(k))) {
        assert.ok(
          search?.ledger,
          `${stepName}: owed writes (${JSON.stringify(owed)}) have no stored ledger!\n${failCtx()}`,
        );
      }
    }

    // Check every committed ApplicationHistory event is either in Sheet OR still in search.ledger!
    if (runId) {
      const ledgerEvents = new Set(collectLedgerEvents(search?.ledger));
      for (const evId of committed.events) {
        const inSheet = store.applicationHistory.some((r) => r.eventId === evId);
        const inLedger = ledgerEvents.has(evId);
        assert.ok(
          inSheet || inLedger,
          `${stepName}: committed ApplicationHistory event ${evId} disappeared (not in Sheet and not in search.ledger)!\n${failCtx()}`,
        );
      }
      // Every committed Answers append is either in Sheet OR still in search.ledger!
      const ledgerAnswerIds = new Set(
        (search?.ledger?.appends ?? []).filter((a) => a.tab === 'Answers').flatMap((a) => a.records.map((r) => r.answerId)),
      );
      for (const { tab, id } of committed.appends) {
        if (tab !== 'Answers') continue;
        const inSheet = store.answers.some((a) => a.answerId === id);
        const inLedger = ledgerAnswerIds.has(id);
        assert.ok(
          inSheet || inLedger,
          `${stepName}: committed Answer ${id} disappeared (not in Sheet and not in search.ledger)!\n${failCtx()}`,
        );
      }
    }
    return store;
  };

  const doLock = async () => {
    const r = await h.call('lock', {});
    log.push(`lock -> ok=${r.ok}${r.runId ? ` run=${r.runId.slice(-4)}` : ` reason=${r.reason}`}`);
    if (!r.ok) return false;
    runId = r.runId;
    lockWrites = h.connector === 'plain' ? r.writes : r._rawWrites;
    if (h.connector === 'plain') {
      await h.applySteps(buildSteps(r.writes));
    } else {
      h.sendSave({ mode: 'full' });
    }
    handEditedSinceTapjob = false;
    await checkInvariants('lock');
    return true;
  };

  const applyOrCut = async (res, label) => {
    if (h.connector === 'plain') {
      const steps = buildSteps(res.writes);
      const cutRoll = rng();
      if (steps.length > 1 && cutRoll < 0.7) {
        const k = Math.max(1, Math.floor(rng() * steps.length));
        await h.applySteps(steps.slice(0, k));
        // Occasionally save a late-arriving remainder to deliver after a later step!
        if (rng() < 0.3) {
          const rest = steps.slice(k);
          pendingLateDelivery = {
            kind: 'plain-late',
            deliver: async () => { await h.applySteps(rest); },
          };
          log.push(`${label}: cut ${k}/${steps.length} (remainder queued for late arrival)`);
        } else {
          log.push(`${label}: cut ${k}/${steps.length}`);
        }
      } else {
        await h.applySteps(steps);
        log.push(`${label}: full ${steps.length}/${steps.length}`);
      }
    } else {
      const roll = rng();
      if (roll < 0.28) {
        // Cut mid-write with definite 400 failure
        const sent = h.sendSave({ mode: 'cut', cutAt: 1 });
        log.push(`${label}: claude cut ${sent.sent}/${sent.total}`);
      } else if (roll < 0.56) {
        // Lost answer (503 UNAVAILABLE) -> may arrive late!
        const lost = h.sendSave({ mode: 'lost503' });
        inFlightWaitActive = true;
        pendingLateDelivery = {
          kind: 'claude-503',
          arriveLate: lost.arriveLate,
        };
        log.push(`${label}: claude 503 lost-answer (in-flight, total=${lost.total})`);
      } else if (roll < 0.72) {
        // Unfinished in-flight write (so next read begins before write is over!)
        const inf = h.sendSave({ mode: 'inFlight' });
        inFlightWaitActive = true;
        pendingLateDelivery = {
          kind: 'claude-inFlight',
          deliver: inf.deliver,
        };
        log.push(`${label}: claude in-flight write started (total=${inf.total})`);
      } else {
        const sent = h.sendSave({ mode: 'full' });
        log.push(`${label}: claude full ${sent.sent}/${sent.total}`);
      }
    }
    handEditedSinceTapjob = false;
  };

  // Start with lock
  assert.equal(await doLock(), true, `initial lock failed\n${failCtx()}`);

  for (let step = 0; step < moves; step += 1) {
    if (!runId) {
      await doLock();
      continue;
    }

    const raw = await h.rawTabs();
    const curSearch = storedSearch(h.project);
    const hasPending = Boolean(curSearch?.ledger && countOwedInRaw(raw, curSearch.ledger).hasOwed);
    const storeNow = assertSheetHealthy(raw, `pre-step-${step} ${failCtx()}`, { checkReadable: !handEditedSinceTapjob });

    // Choose move biased to thoroughly hit all interactions including Points 1, 2, 3, 5
    const r = rng();

    // Move A: Check Point 5 (in-flight write / read-before-write-over) in Claude mode!
    if (h.connector === 'claude' && inFlightWaitActive && pendingLateDelivery) {
      if (pendingLateDelivery.kind === 'claude-inFlight') {
        // Take a read BEFORE write ends, then end the write, then call verify(latest)!
        const earlySnap = h.takeSnapshotForRead();
        pendingLateDelivery.deliver({ partialCount: 1 });
        h.finishSnapshotRead(earlySnap);
        pendingLateDelivery = null;
        inFlightWaitActive = false;
        const vEarly = await h.call('verify', { writes: 'latest' }, { existingRead: true });
        log.push(`verify(latest) on read-before-write-over -> ok=${vEarly.ok} reason=${vEarly.reason}`);
        assert.equal(vEarly.ok, false, `Point 5: verify(latest) must refuse read that began before last write ended!\n${failCtx()}`);
        assert.equal(vEarly._rawWrites, undefined, `Point 5: verify(latest) must NOT hand out writes on read-before-write-over!\n${failCtx()}`);
        assert.match(vEarly.reason, /read began before the last write was over|still be on its way/i, `Point 5: expected wait/order reason, got: ${vEarly.reason}\n${failCtx()}`);
        await checkInvariants(`step-${step}-point5-before-write-over`);
        continue;
      }
      if (pendingLateDelivery.kind === 'claude-503') {
        const vWait = await h.call('verify', { writes: 'latest' });
        log.push(`verify(latest) while 503 write may still arrive -> ok=${vWait.ok} hasWrites=${Boolean(vWait._rawWrites)} reason=${vWait.reason}`);
        assert.equal(vWait.ok, false, `Point 5: verify(latest) must refuse while a 503 write may still be on its way!\n${failCtx()}`);
        assert.equal(vWait._rawWrites, undefined, `Point 5: verify(latest) must NOT hand out a save again while first may still arrive!\n${failCtx()}`);
        assert.match(vWait.reason, /still be on its way|Wait \d+ minute/i, `Point 5: expected in-flight wait message, got: ${vWait.reason}\n${failCtx()}`);
        // Either deliver late arrival OR advance past 3-minute window
        if (rng() < 0.6) {
          const n = pendingLateDelivery.arriveLate(1);
          log.push(`late-arrival delivered (${n} reqs) after refused verify`);
        } else {
          log.push(`503 never arrived; advancing 4 min past wait window`);
        }
        h.advanceMs(4 * 60_000);
        pendingLateDelivery = null;
        inFlightWaitActive = false;
        await checkInvariants(`step-${step}-point5-503`);
        continue;
      }
    }

    // Move B: Plain late arrival after another step
    if (h.connector === 'plain' && pendingLateDelivery && r < 0.35) {
      // Run a benign step first, then deliver the late write!
      await h.call('check', { runId });
      await pendingLateDelivery.deliver();
      log.push(`plain late-arrival delivered after check`);
      pendingLateDelivery = null;
      handEditedSinceTapjob = false;
      await checkInvariants(`step-${step}-plain-late`);
      continue;
    }

    const doHandEdit = async () => {
      const editKinds = [];
      const activeEvJobIds = new Set((curSearch?.ledger?.evidence ?? []).map((e) => e.jobId));
      const activeEvJobs = storeNow.jobs.filter((j) => activeEvJobIds.has(j.jobId) && storeNow.applicationHistory.some((e) => e.jobId === j.jobId));
      const jobsWithHist = activeEvJobs.length
        ? activeEvJobs
        : storeNow.jobs.filter((j) => storeNow.applicationHistory.some((e) => e.jobId === j.jobId));
      if (jobsWithHist.length) {
        editKinds.push('clearHistoryRows', 'editOldHistory', 'editFirstEventSource');
      }
      if (!activeEvJobs.length) {
        if (storeNow.jobs.length) editKinds.push('editJobReason');
        if (storeNow.answers.length) editKinds.push('editAnswerValue');
        if (storeNow.profile.historyCoverage) editKinds.push('editCoverageUpdatedAt');
      }
      if (!editKinds.length) return false;
      const kind = pick(editKinds);
      let did = false;
      if (kind === 'clearHistoryRows') {
        const j = pick(jobsWithHist);
        did = await h.handEditCell('Jobs', j.jobId, 'historyRows', '');
        log.push(`handEdit: Jobs(${j.jobId}).historyRows = ""`);
      } else if (kind === 'editOldHistory') {
        const j = pick(jobsWithHist);
        did = await h.handEditCell('Jobs', j.jobId, 'history', '[{"source":"hand","date":"2026-01-01","outcome":"applied","confidence":"confirmed"}]');
        log.push(`handEdit: Jobs(${j.jobId}).history (old cell)`);
      } else if (kind === 'editFirstEventSource') {
        const j = pick(jobsWithHist);
        const ev = storeNow.applicationHistory.find((e) => e.jobId === j.jobId);
        did = await h.handEditCell(APPLICATION_HISTORY_TAB, ev.eventId, 'source', 'hand-edited-source');
        log.push(`handEdit: ApplicationHistory(${ev.eventId}).source`);
      } else if (kind === 'editJobReason') {
        const j = pick(storeNow.jobs);
        did = await h.handEditCell('Jobs', j.jobId, 'reason', `Hand note ${step}`);
        log.push(`handEdit: Jobs(${j.jobId}).reason`);
      } else if (kind === 'editAnswerValue') {
        const a = pick(storeNow.answers);
        did = await h.handEditCell('Answers', a.answerId, 'value', a.value === 'yes' ? 'no' : 'yes');
        log.push(`handEdit: Answers(${a.answerId}).value`);
      } else if (kind === 'editCoverageUpdatedAt') {
        did = await h.handEditCell('Profile', 'historyCoverage', 'updatedAt', '2026-12-20T00:00:00.000Z');
        log.push(`handEdit: Profile(historyCoverage).updatedAt`);
      }
      if (did) {
        handEditedSinceTapjob = true;
        await checkInvariants(`step-${step}-handEdit-${kind}`);
      }
      return did;
    };

    const doBenign = async () => {
      const sub = pick(['heartbeat', 'check', 'report']);
      if (sub === 'heartbeat') {
        const hb = await h.call('heartbeat', { runId });
        log.push(`heartbeat -> ok=${hb.ok}`);
        if (hb.ok) {
          heartbeatWrites = h.connector === 'plain' ? hb.writes : hb._rawWrites;
          if (h.connector === 'plain') await h.applySteps(buildSteps(hb.writes));
          else h.sendSave({ mode: 'full' });
        }
      } else if (sub === 'check') {
        const chk = await h.call('check', { runId });
        log.push(`check -> ok=${chk.ok}`);
      } else {
        const rep = await h.call('report', { runId });
        log.push(`report -> ok=${rep.ok}`);
      }
      await checkInvariants(`step-${step}-${sub}`);
    };

    if (hasPending) {
      // Branch 1: Verify with an unrelated save (heartbeat / lock / older plan) -> Point 1!
      if (r < 0.22) {
        const candidates = [
          heartbeatWrites && ['heartbeat', heartbeatWrites],
          lockWrites && ['lock', lockWrites],
          olderPlanWrites && ['olderPlan', olderPlanWrites],
        ].filter(Boolean);
        if (candidates.length) {
          const [kind, otherWrites] = pick(candidates);
          const vOther = await h.call('verify', { writes: otherWrites });
          log.push(`verify(${kind}Writes) while ledger pending -> ok=${vOther.ok} reason=${vOther.reason ?? ''}`);
          await checkInvariants(`step-${step}-verify-other-${kind}`);
          continue;
        }
      }
      // Branch 2: Try plan while ledger is pending -> Invariant 3!
      if (r < 0.38) {
        empSeq += 1;
        const appliedItem = [...committed.confirmedEmployers.values()][0];
        const cand = appliedItem
          ? leadFor(appliedItem.employer, { postingId: appliedItem.postingId, url: appliedItem.url, pass: passNum + 1, checkedAt: h.tick() })
          : leadFor(`BlockedCo${empSeq}`, { postingId: `BLK-${empSeq}`, url: `https://jobs.blocked${empSeq}.example/1`, pass: passNum + 1, checkedAt: h.tick() });
        const blocked = await h.call('plan', {
          runId, width: 'everything', sources: ['careers'],
          candidates: [cand],
          passes: [{ source: 'careers', pass: passNum + 1, query: `blocked query ${empSeq}`, cursor: '', complete: true, gaps: [] }],
        });
        log.push(`plan while ledger pending -> ok=${blocked.ok} code=${blocked.code ?? ''} reason=${blocked.reason ?? ''}`);
        assert.equal(blocked.ok, false, `Invariant 3: plan must refuse while ledger owes writes!\n${failCtx()}`);
        assert.equal(blocked.code, 'LEDGER_PENDING', `Invariant 3: expected LEDGER_PENDING, got ${blocked.code} (${blocked.reason})\n${failCtx()}`);
        await checkInvariants(`step-${step}-plan-blocked`);
        continue;
      }
      // Branch 3: Hand edit while ledger is pending -> sets up Point 2!
      if (r < 0.58) {
        if (await doHandEdit()) continue;
      }
      // Branch 4: Verify active ledger -> advances recovery / checks Point 2 on closure!
      if (r < 0.86) {
        const vArg = h.connector === 'claude' ? { writes: 'latest' } : { writes: activeWrites };
        const v = await h.call('verify', vArg);
        log.push(`verify(active) -> ok=${v.ok} ledgerClosed=${Boolean(v.ledgerClosed)} changed=${JSON.stringify(v.changed ?? [])} reason=${v.reason ?? ''}`);
        if (v.ok) {
          olderPlanWrites = activeWrites;
          activeWrites = null;
          activeLedger = null;
          handEditedSinceTapjob = false;
        } else if (v.ledgerClosed) {
          for (const item of v.changed ?? []) committed.reportedChanged.add(item);
          const afterRaw = await h.rawTabs();
          const afterHist = parseTable(APPLICATION_HISTORY_TAB, afterRaw[APPLICATION_HISTORY_TAB], { version: 2 }).records;
          for (const evId of collectLedgerEvents(activeLedger)) {
            assert.ok(
              afterHist.some((x) => x.eventId === evId),
              `Point 2: ledger closed with conflict (${JSON.stringify(v.changed)}) BEFORE missing ApplicationHistory row ${evId} landed!\n${failCtx()}`,
            );
          }
          activeWrites = null;
          activeLedger = null;
        } else if (v.writes || v._rawWrites) {
          pendingLateDelivery = null;
          activeWrites = h.connector === 'plain' ? v.writes : v._rawWrites;
          await applyOrCut(v, `verify-emit-${step}`);
        }
        await checkInvariants(`step-${step}-verify-active`);
        continue;
      }
      // Branch 5: Benign step (heartbeat/check/report) while ledger is pending
      await doBenign();
      continue;
    }

    // ---- No pending ledger (!hasPending) ----

    // Move H: Trim with several eligibility answers (Point 3!)
    const waitingJobs = storeNow.jobs.filter((j) => j.listId && !j.dismissed && !j.selected && j.reason.startsWith('Waiting on eligibility'));
    if (waitingJobs.length >= 2 && r < 0.35) {
      const listId = waitingJobs[0].listId;
      const sameList = waitingJobs.filter((j) => j.listId === listId).slice(0, 2);
      if (sameList.length >= 2) {
        const elig = Object.fromEntries(sameList.map((j) => [String(j.number), 'yes']));
        const tr = await h.call('trim', { runId, listId, eligibility: elig });
        log.push(`trim(${Object.keys(elig).join(',')}) -> ok=${tr.ok} reason=${tr.reason ?? ''}`);
        if (tr.ok) {
          const w = h.connector === 'plain' ? tr.writes : tr._rawWrites;
          activeWrites = w;
          recordCommittedLedger(w.ledger);
          if (h.connector === 'plain') {
            const st = buildSteps(w);
            const k = Math.max(1, Math.min(st.length - 1, Math.floor(rng() * Math.max(1, st.length - 1)) + 1));
            await h.applySteps(st.slice(0, k));
            log.push(`trim: cut ${k}/${st.length}`);
          } else {
            const sent = h.sendSave({ mode: 'cut', cutAt: 1 });
            log.push(`trim: claude cut ${sent.sent}/${sent.total}`);
          }
          handEditedSinceTapjob = false;
        }
        await checkInvariants(`step-${step}-trim`);
        continue;
      }
    }

    // Move I: Plan (waitingPair, twoEvidenceOnExisting, confirmedAndCoverage, or correctionFirst)
    if (r < 0.76) {
      const flavor = pick(['waitingPair', 'twoEvidenceOnExisting', 'confirmedAndCoverage', 'correctionFirst']);
      if (flavor === 'correctionFirst') {
        const bad = await h.call('plan', {
          runId, width: 'everything', sources: ['careers'],
          candidates: [],
          passes: [{ source: 'careers', pass: passNum + 1, query: `bad-${step}`, cursor: '', complete: true, exhausted: 'web', gaps: [] }],
        });
        log.push(`plan(bad-correction) -> ok=${bad.ok}`);
        assert.equal(bad.ok, false, `bad plan should refuse\n${failCtx()}`);
        const fixed = await h.call('plan', {
          runId,
          passes: [{ source: 'careers', pass: passNum + 1, query: `fixed-q-${step}`, cursor: '', complete: true, gaps: [] }],
        });
        log.push(`plan(corrected) -> ok=${fixed.ok}`);
        if (fixed.ok) {
          passNum += 1;
          const w = h.connector === 'plain' ? fixed.writes : fixed._rawWrites;
          if (w?.ledger) {
            activeWrites = w;
            recordCommittedLedger(w.ledger);
            await applyOrCut(fixed, `plan-corrected-${step}`);
          }
        }
        await checkInvariants(`step-${step}-plan-corrected`);
        continue;
      }

      if (flavor === 'twoEvidenceOnExisting') {
        const existingClean = storeNow.jobs.find((j) => (storeNow.historyIntegrity?.get(j.jobId)?.whole !== false) && j.postingId && j.url && !storeNow.applicationHistory.some((e) => e.jobId === j.jobId));
        if (existingClean) {
          passNum += 1;
          const res = await h.call('plan', {
            runId, width: 'everything', sources: ['careers'],
            candidates: [],
            history: {
              entries: [
                { employer: existingClean.employer, postingId: existingClean.postingId, url: existingClean.url, role: existingClean.title, date: '2026-10-01', disposition: 'applied', evidence: `ambig-${step}`, confidence: 'ambiguous' },
                { employer: existingClean.employer, postingId: existingClean.postingId, url: existingClean.url, role: existingClean.title, date: '2026-10-05', disposition: 'applied', evidence: `conf-${step}`, confidence: 'confirmed' },
              ],
            },
            passes: [{ source: 'careers', pass: passNum, query: `ev-q-${step}`, cursor: '', complete: true, gaps: [] }],
          });
          log.push(`plan(twoEvidence on ${existingClean.jobId.slice(-4)}) -> ok=${res.ok} reason=${res.reason ?? ''}`);
          if (res.ok) {
            const w = h.connector === 'plain' ? res.writes : res._rawWrites;
            activeWrites = w;
            recordCommittedLedger(w.ledger, {
              confirmed: [{ employer: existingClean.employer, postingId: existingClean.postingId, url: existingClean.url }],
            });
            // Frequently cut right after the 1st ApplicationHistory row (leaving 2nd row unlanded!)
            if (h.connector === 'plain') {
              const st = buildSteps(w);
              const firstHistIdx = st.findIndex((s) => s.kind === 'append' && s.tab === APPLICATION_HISTORY_TAB);
              if (firstHistIdx >= 0 && rng() < 0.75) {
                await h.applySteps(st.slice(0, firstHistIdx + 1));
                log.push(`plan-twoEv-${step}: cut right after 1st ApplicationHistory row (${firstHistIdx + 1}/${st.length})`);
              } else {
                await applyOrCut(res, `plan-twoEv-${step}`);
              }
            } else {
              await applyOrCut(res, `plan-twoEv-${step}`);
            }
          }
          await checkInvariants(`step-${step}-plan-twoEv`);
          continue;
        }
      }

      if (flavor === 'waitingPair') {
        empSeq += 1;
        const e1 = `WaitAlpha${empSeq}`;
        const e2 = `WaitBeta${empSeq}`;
        passNum += 1;
        const res = await h.call('plan', {
          runId, width: 'everything', sources: ['careers'],
          candidates: [
            leadFor(e1, { postingId: `WA-${empSeq}`, url: `https://jobs.wa${empSeq}.example/1`, pass: passNum, eligibility: [{ question: `Hold licence ${empSeq}A?`, status: 'unknown' }], checkedAt: h.tick() }),
            leadFor(e2, { postingId: `WB-${empSeq}`, url: `https://jobs.wb${empSeq}.example/2`, pass: passNum, eligibility: [{ question: `Hold licence ${empSeq}B?`, status: 'unknown' }], checkedAt: h.tick() }),
          ],
          passes: [{ source: 'careers', pass: passNum, query: `wait-q-${empSeq}`, cursor: '', complete: true, gaps: [] }],
        });
        log.push(`plan(waitingPair ${e1},${e2}) -> ok=${res.ok} reason=${res.reason ?? ''}`);
        if (res.ok) {
          committed.listId = res.summary?.listId ?? committed.listId;
          const w = h.connector === 'plain' ? res.writes : res._rawWrites;
          activeWrites = w;
          recordCommittedLedger(w.ledger);
          await applyOrCut(res, `plan-waiting-${step}`);
        }
        await checkInvariants(`step-${step}-plan-waiting`);
        continue;
      }

      // Default: confirmed history + coverage + clean candidate
      empSeq += 1;
      const empG = `HistCo${empSeq}`;
      const empH = `AppliedCo${empSeq}`;
      passNum += 1;
      const res = await h.call('plan', {
        runId, width: 'everything', sources: ['careers'],
        candidates: [
          leadFor(empG, { postingId: `HG-${empSeq}`, url: `https://jobs.hg${empSeq}.example/1`, pass: passNum, checkedAt: h.tick() }),
        ],
        history: {
          answered: true,
          sources: [{ name: `log-${empSeq}`, read: true, from: '2025-01-01', to: '2026-12-01' }],
          mail: { checked: true, complete: true, noMail: 'No mailbox' },
          entries: [
            { employer: empH, postingId: `AP-${empSeq}`, url: `https://jobs.ap${empSeq}.example/1`, role: 'Support Engineer', date: '2026-11-01', disposition: 'applied', evidence: `mail-${empSeq}`, confidence: 'confirmed' },
          ],
        },
        passes: [{ source: 'careers', pass: passNum, query: `hist-q-${empSeq}`, cursor: '', complete: true, gaps: [] }],
      });
      log.push(`plan(confirmed+cov ${empG}/${empH}) -> ok=${res.ok} reason=${res.reason ?? ''}`);
      if (res.ok) {
        committed.listId = res.summary?.listId ?? committed.listId;
        const w = h.connector === 'plain' ? res.writes : res._rawWrites;
        activeWrites = w;
        recordCommittedLedger(w.ledger, {
          confirmed: [{ employer: empH, postingId: `AP-${empSeq}`, url: `https://jobs.ap${empSeq}.example/1` }],
        });
        await applyOrCut(res, `plan-hist-${step}`);
      }
      await checkInvariants(`step-${step}-plan-hist`);
      continue;
    }

    if (r < 0.84) {
      if (await doHandEdit()) continue;
    }
    if (r < 0.92) {
      await doBenign();
      continue;
    }

    // Move J: Unlock, stop, and new session
    const ul = await h.call('unlock', { runId, stop: 'fuzz pause' });
    log.push(`unlock -> ok=${ul.ok}`);
    if (ul.ok) {
      if (h.connector === 'plain') await h.applySteps(buildSteps(ul.writes));
      else h.sendSave({ mode: 'full' });
      if (h.connector === 'claude') h.nextSession();
      resetRunTracking();
      await checkInvariants(`step-${step}-unlock`);
    }
  }

  // ---- End-of-sequence Recovery Check (Invariant 4):
  // From EVERY state, a few steps must lead to an empty ledger and a `plan` that works!
  if (pendingLateDelivery) {
    if (h.connector === 'claude') h.advanceMs(4 * 60_000);
    pendingLateDelivery = null;
    inFlightWaitActive = false;
  }
  if (!runId) assert.equal(await doLock(), true, `recovery lock failed\n${failCtx()}`);

  let recovered = false;
  for (let tries = 0; tries < 8; tries += 1) {
    const raw = await h.rawTabs();
    const cur = storedSearch(h.project);
    if (!cur?.ledger) {
      recovered = true;
      break;
    }
    const vArg = h.connector === 'claude' ? { writes: 'latest' } : { writes: activeWrites ?? { runId, appends: [], updates: [], ledger: cur.ledger } };
    const v = await h.call('verify', vArg);
    log.push(`recover-verify-${tries} -> ok=${v.ok} ledgerClosed=${Boolean(v.ledgerClosed)} reason=${v.reason ?? ''}`);
    if (v.ok) {
      recovered = true;
      break;
    }
    if (v.ledgerClosed) {
      for (const item of v.changed ?? []) committed.reportedChanged.add(item);
      // Verify every ApplicationHistory row landed before closure (Point 2)!
      const afterRaw = await h.rawTabs();
      const afterHist = parseTable(APPLICATION_HISTORY_TAB, afterRaw[APPLICATION_HISTORY_TAB], { version: 2 }).records;
      for (const evId of collectLedgerEvents(cur.ledger)) {
        assert.ok(
          afterHist.some((x) => x.eventId === evId),
          `Recovery Point 2: ledger closed before ApplicationHistory row ${evId} landed!\n${failCtx()}`,
        );
      }
      recovered = true;
      break;
    }
    if (h.connector === 'plain') {
      assert.ok(v.writes, `Recovery stalled without writes: ${v.reason}\n${failCtx()}`);
      await h.applySteps(buildSteps(v.writes));
      activeWrites = v.writes;
    } else {
      const sent = h.sendSave({ mode: 'full' });
      assert.equal(sent.denied, false, `Recovery sendSave denied: ${sent.reason}\n${failCtx()}`);
    }
    handEditedSinceTapjob = false;
  }
  assert.equal(recovered, true, `Invariant 4: could not reach empty ledger within 8 verify steps!\n${failCtx()}`);
  assert.equal(storedSearch(h.project)?.ledger, undefined, `Invariant 4: search.ledger still present after recovery!\n${failCtx()}`);

  // Now a fresh `plan` MUST work!
  empSeq += 1;
  passNum += 1;
  const finalPlan = await h.call('plan', {
    runId, width: 'everything', sources: ['careers'],
    candidates: [
      leadFor(`FinalCo${empSeq}`, { postingId: `FIN-${empSeq}`, url: `https://jobs.fin${empSeq}.example/1`, pass: passNum, checkedAt: h.tick() }),
    ],
    passes: [{ source: 'careers', pass: passNum, query: `final-q-${empSeq}`, cursor: '', complete: true, gaps: [] }],
  });
  log.push(`final-plan -> ok=${finalPlan.ok} reason=${finalPlan.reason ?? ''}`);
  assert.equal(finalPlan.ok, true, `Invariant 4: final plan after recovery must succeed: ${finalPlan.reason}\n${failCtx()}`);
  if (h.connector === 'plain') await h.applySteps(buildSteps(finalPlan.writes));
  else h.sendSave({ mode: 'full' });
  handEditedSinceTapjob = false;

  // Final health + readable text check across the entire Sheet
  const finalRaw = await h.rawTabs();
  assertSheetHealthy(finalRaw, `final ${failCtx()}`, { checkReadable: true });

  // Clean unlock
  const endUl = await h.call('unlock', { runId, stop: 'done' });
  if (endUl.ok) {
    if (h.connector === 'plain') await h.applySteps(buildSteps(endUl.writes));
    else h.sendSave({ mode: 'full' });
  }
}

export const PLAIN_SEEDS = [101, 202, 303, 404, 505, 606, 707, 808, 909, 1010, 1111, 1212, 1313, 1414, 1515, 1616, 1717, 1818, 1919, 2020];
export const CLAUDE_SEEDS = [2101, 2202, 2303, 2404, 2505, 2606, 2707, 2808, 2909, 3010, 3111, 3212, 3313, 3414, 3515, 3616, 3717, 3818, 3919, 4020];

test('seeded random v2 search ledger fuzz: plain connector (20 seeds)', async (t) => {
  for (const seed of PLAIN_SEEDS) {
    await runSeededSequence(t, 'plain', seed, { moves: 30 });
  }
});

test('seeded random v2 search ledger fuzz: Claude Code connector (20 seeds)', async (t) => {
  for (const seed of CLAUDE_SEEDS) {
    await runSeededSequence(t, 'claude', seed, { moves: 30 });
  }
});
