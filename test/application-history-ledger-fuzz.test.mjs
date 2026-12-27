// Seeded random test over search runs on version 2 (both plain and Claude Code connectors).
// Derives EVERY expected row and cell strictly from move INPUTS (never from `writes.ledger`).
// Exercises: plan (confirmed/ambiguous history, coverage, corrections, history.resolutions answers),
// trim (several answers, remove, keep), batch.offer & batch.next (must hand out nothing while
// anything is owed), heartbeat, lock, check, report, verify (active, older, lock/heartbeat, latest),
// unlock + new session (keeping all promises across unlock), single-row cuts including INSIDE one
// appendCells request, lost answers, late-arriving saves (every late save delivered), hand edits
// at every kind of cell (checking changed cells are named and coverage is not confirmed after rescue),
// and mid-sequence as well as end-of-sequence recovery.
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
import { endWrite, fillWrite, keepSave, lastSave, SAVE_AGAIN_REQUEST, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { parseTable } from '../skills/shared/lib/table.mjs';
import { APPLICATION_HISTORY_TAB, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { ids, NOW, recordsV2, sheetValues } from '../skills/shared/fixtures/records.mjs';
import { buildHistoryMark, formatHistoryRows } from '../skills/shared/lib/history-events.mjs';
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

function buildSteps(writes) {
  const out = [];
  for (const u of writes?.before ?? []) out.push({ kind: 'update', cell: u });
  for (const a of writes?.appends ?? []) {
    for (const rec of a.records ?? []) out.push({ kind: 'append', tab: a.tab, rec });
  }
  for (const u of writes?.updates ?? []) out.push({ kind: 'update', cell: u });
  return out;
}

// Count atomic single-row / single-cell units in a Claude Sheets batchUpdate request list.
function countRequestAtoms(reqs) {
  let total = 0;
  for (const req of reqs) {
    if (req.appendCells?.rows?.length) total += req.appendCells.rows.length;
    else total += 1;
  }
  return total;
}

// Slice a Claude Sheets batchUpdate request list to the first `atomCount` single-row / single-cell units,
// cutting INSIDE `appendCells.rows` when the cut falls mid-append!
function sliceRequestsByAtoms(reqs, atomCount) {
  let remaining = atomCount;
  const head = [];
  const tail = [];
  for (const req of reqs) {
    if (req.appendCells?.rows?.length) {
      const n = req.appendCells.rows.length;
      if (remaining >= n) {
        head.push(req);
        remaining -= n;
      } else if (remaining > 0) {
        head.push({ appendCells: { ...req.appendCells, rows: req.appendCells.rows.slice(0, remaining) } });
        tail.push({ appendCells: { ...req.appendCells, rows: req.appendCells.rows.slice(remaining) } });
        remaining = 0;
      } else {
        tail.push(req);
      }
    } else if (remaining > 0) {
      head.push(req);
      remaining -= 1;
    } else {
      tail.push(req);
    }
  }
  return { head, tail };
}

// Extract waiting question text(s) from a job's `Waiting on eligibility (...): Q1; Q2 · ...` reason.
function waitingQuestionsOf(reason) {
  const m = /^Waiting on eligibility \([^)]+\): (.*?)(?: · .*)?$/s.exec(reason ?? '');
  if (!m) return [];
  return m[1].split('; ').map((q) => q.replace(/ \[(?:general|this job only)\]$/g, '').trim()).filter(Boolean);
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
    ...all.Profile.filter((r) => !['search', 'historyCoverage'].includes(r.key) && !r.key.startsWith('batch/')),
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
  let seq = 7000 + (seed % 1000) * 300;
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
  const callBatch = async (fn, extra = {}) => {
    const snap = await readInput();
    return fn({ ...snap, ...extra }, { now: snap.now, lockRoot, versions: [1, 2] });
  };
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
    connector: 'plain', project, lockRoot, binding, tick, rawTabs, call, callBatch, applySteps, handEditCell,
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
    ...all.Profile.filter((r) => !['search', 'historyCoverage'].includes(r.key) && !r.key.startsWith('batch/')),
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
  let seq = 8000 + (seed % 1000) * 300;
  let session = `fuzz-sess-${seed}-1`;
  let sessNum = 1;
  const newId = () => `00000000-0000-4000-8000-${String(seq += 1).padStart(12, '0')}`;
  const tick = (ms = 50) => new Date(clock = Math.min(Date.now(), clock + ms)).toISOString();

  const rawTabs = async () => Object.fromEntries(V2_TABS.map((title) => [title, sheet.tabs.find((x) => x.title === title).rows]));

  const takeSnapshotForRead = () => {
    const id = `r-${callNum += 1}`;
    fillRead({ hook_event_name: 'PreToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id } }, { project, now: tick(200) });
    const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
    const raw = connector.call('get_spreadsheet', req);
    return { id, req, raw };
  };
  const finishSnapshotRead = ({ id, req, raw }) => {
    keepRead({ hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_use_id: id, session_id: session, tool_input: req, tool_response: raw, transcript_path: join(base, 't.jsonl'), cwd: project }, { project, now: tick(200), lockRoot });
  };

  const call = async (cmd, extra = {}, { existingRead = null } = {}) => {
    if (!existingRead) finishSnapshotRead(takeSnapshotForRead());
    let taken;
    const res = find(cmd, {
      root: project, read: 'latest',
      file: { id: sheet.id, owner: ME, sharedWith: [], trashed: false, visibility: 'PRIVATE' },
      accounts: [ME], now: tick(200), ...extra,
    }, { session, project, lockRoot, newId, versions: [1, 2], onRead: (r) => { taken = r; } });
    if (taken && res.writes) {
      const { writes, ...rest } = res;
      const kept = keepSave(rest, { ...writes, writes }, { session, project, taken, step: cmd, now: tick(200), lockRoot });
      return { ...kept, _rawWrites: writes };
    }
    return res;
  };

  const callBatch = async (fn, extra = {}) => {
    const raw = await rawTabs();
    const wrappedTabs = Object.fromEntries(V2_TABS.map((title) => [
      title,
      { pages: [{ startRow: 1, count: raw[title].length, values: raw[title], more: false, grid: { before: raw[title].length, after: raw[title].length } }] },
    ]));
    const now = tick(200);
    return fn({
      root: project, binding, accounts: [ME],
      file: { id: sheet.id, owner: ME, sharedWith: [], trashed: false, visibility: 'PRIVATE' },
      tabs: wrappedTabs, now, ...extra,
    }, { now, lockRoot, session, versions: [1, 2] });
  };

  // Mode: 'full' | 'cutAtom' | 'lost503' | 'inFlight'
  const sendSave = ({ mode = 'full', cutAtom = 1, saveReq = SAVE_REQUEST } = {}) => {
    const id = `w-${callNum += 1}`;
    const filled = fillWrite({
      hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session,
      tool_input: { spreadsheetId: sheet.id, requests: [saveReq] },
    }, { project, now: tick(200), lockRoot });
    if (filled?.hookSpecificOutput?.permissionDecision === 'deny') {
      return { denied: true, reason: filled.hookSpecificOutput.permissionDecisionReason };
    }
    const reqs = filled.hookSpecificOutput.updatedInput.requests;
    const totalAtoms = countRequestAtoms(reqs);
    if (mode === 'inFlight') {
      return {
        denied: false, totalAtoms, inFlight: true,
        deliver: ({ atoms = Math.max(1, Math.min(totalAtoms, cutAtom)) } = {}) => {
          const { head } = sliceRequestsByAtoms(reqs, atoms);
          const resp = head.length ? connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: head }) : JSON.stringify({ spreadsheetId: sheet.id, replies: [] });
          endWrite({ hook_event_name: 'PostToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, tool_response: resp }, { project });
          return { deliveredAtoms: atoms };
        },
      };
    }
    if (mode === 'lost503') {
      endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, error: '503 UNAVAILABLE' }, { project });
      return {
        denied: false, totalAtoms, lost503: true,
        arriveLate: (atoms = Math.max(1, Math.min(totalAtoms, cutAtom))) => {
          const { head } = sliceRequestsByAtoms(reqs, atoms);
          if (head.length) connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: head });
          return atoms;
        },
      };
    }
    if (mode === 'cutAtom' && cutAtom < totalAtoms) {
      const { head } = sliceRequestsByAtoms(reqs, cutAtom);
      if (head.length) connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: head });
      endWrite({ hook_event_name: 'PostToolUseFailure', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, error: '400 INVALID_ARGUMENT' }, { project });
      return { denied: false, totalAtoms, sentAtoms: cutAtom };
    }
    const resp = connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: reqs });
    endWrite({ hook_event_name: 'PostToolUse', tool_name: SHEETS_WRITE, tool_use_id: id, session_id: session, tool_input: { spreadsheetId: sheet.id, requests: reqs }, tool_response: resp }, { project });
    return { denied: false, totalAtoms, sentAtoms: totalAtoms };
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
    connector: 'claude', project, lockRoot, binding, tick, rawTabs, call, callBatch, sendSave, handEditCell,
    takeSnapshotForRead, finishSnapshotRead, nextSession, getSession: () => session,
    advanceMs: advancePastWriteWait,
  };
}

// ---- Random search run driver (input-derived oracle) ----

export async function runSeededSequence(t, connectorKind, seed, { moves = 26 } = {}) {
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
  let activeListId = null;
  let pendingLateDelivery = null;
  let inFlightWaitActive = false;
  let handEditedSinceTapjob = false;

  // ---- Input-derived promises (NEVER populated from writes.ledger, NEVER reset on unlock!) ----
  const promises = {
    jobs: new Map(), // postingId -> { employer, postingId, url }
    history: [], // { postingId, outcome, date, source, confidence }
    answers: new Map(), // question -> { question, value }
    cells: new Map(), // `${tab}:${id}:${header}` -> { tab, id, header, want }
    passes: new Map(), // `coverage/${runId}/${source}/${pass}` -> { complete, query }
    confirmedPostings: new Map(), // postingId -> { employer, postingId, url }
    coverageEverConfirmed: false,
  };

  // Per-active-step tracking (derived from inputs & our own hand-edit moves, NOT from ledger!)
  let stepState = {
    open: false,
    expectedHistoryJobIds: new Set(),
    askedCoverageConfirm: false,
    confirmedBeforeStep: false,
    lateSaveDelivered: false,
    handEdits: [], // { tab, id, header, isHistoryRescue, mustBeNamed }
  };

  const resetStepState = () => {
    stepState = {
      open: false,
      expectedHistoryJobIds: new Set(),
      askedCoverageConfirm: false,
      confirmedBeforeStep: false,
      lateSaveDelivered: false,
      handEdits: [],
    };
  };

  // Check whether ANY promised item from inputs is not yet standing in the Sheet.
  const inspectPromisesInSheet = (raw, store) => {
    const tabs = tabsForVersion(2);
    const parsed = Object.fromEntries(V2_TABS.map((tb) => [tb, parseTable(tb, raw[tb], { version: 2 }).records]));
    const missingJobs = [];
    for (const [postingId, spec] of promises.jobs) {
      const j = store.jobs.find((x) => x.postingId === postingId);
      if (!j || j.employer !== spec.employer || j.url !== spec.url || j.title !== (spec.title ?? 'Support Engineer')) {
        missingJobs.push(`${spec.employer} (${postingId})`);
      }
    }
    const missingHistory = [];
    for (const req of promises.history) {
      const job = store.jobs.find((j) => j.postingId === req.postingId);
      const found = job && store.applicationHistory.some((r) => (
        r.jobId === job.jobId
        && r.outcome === req.outcome
        && (req.date === null || r.date === req.date)
        && (req.source === null || r.source === req.source)
        && (req.confidence === null || r.confidence === req.confidence)
      ));
      if (!found) missingHistory.push(`${req.postingId}:${req.outcome}:${req.source ?? '*'}`);
    }
    const missingAnswers = [];
    for (const [question, spec] of promises.answers) {
      const row = store.answers.find((a) => a.question === question);
      if (!row || row.value !== spec.value) missingAnswers.push(`${question}=${spec.value}`);
    }
    const missingCells = [];
    for (const [key, spec] of promises.cells) {
      const rec = parsed[spec.tab].find((r) => r[tabs[spec.tab].id] === spec.id);
      if (!rec || JSON.stringify(rec[spec.header]) !== JSON.stringify(spec.want)) {
        missingCells.push(`${key} (want=${JSON.stringify(spec.want)} got=${JSON.stringify(rec?.[spec.header])})`);
      }
    }
    const missingPasses = [];
    for (const [key, spec] of promises.passes) {
      const row = parsed.Profile.find((r) => r.key === key);
      if (!row) {
        missingPasses.push(key);
      } else {
        const val = JSON.parse(row.value);
        if (val.complete !== spec.complete) missingPasses.push(`${key}.complete`);
        if (JSON.stringify(val.query) !== JSON.stringify(spec.query)) missingPasses.push(`${key}.query (want=${JSON.stringify(spec.query)} got=${JSON.stringify(val.query)})`);
        if ((val.cursor ?? '') !== (spec.cursor ?? '')) missingPasses.push(`${key}.cursor`);
        if (JSON.stringify(val.gaps ?? []) !== JSON.stringify(spec.gaps ?? [])) missingPasses.push(`${key}.gaps`);
      }
    }
    const hasOwed = missingJobs.length > 0 || missingHistory.length > 0 || missingAnswers.length > 0 || missingCells.length > 0 || missingPasses.length > 0;
    return { missingJobs, missingHistory, missingAnswers, missingCells, missingPasses, hasOwed };
  };

  const checkInvariants = async (stepName) => {
    const raw = await h.rawTabs();
    const store = assertSheetHealthy(raw, `${stepName} ${failCtx()}`, { checkReadable: !handEditedSinceTapjob });
    const search = storedSearch(h.project);
    const owed = inspectPromisesInSheet(raw, store);

    if (runId && stepState.open && owed.hasOwed) {
      assert.ok(
        search?.ledger,
        `${stepName}: input-promised items still owed (${JSON.stringify(owed)}) but search.ledger is missing!\n${failCtx()}`,
      );
    }
    return { raw, store, owed };
  };

  // Deliver ANY pending late save (we NEVER silently discard a late save!).
  const flushLateDelivery = async (label) => {
    if (!pendingLateDelivery) return;
    if (pendingLateDelivery.kind === 'plain-late') {
      await pendingLateDelivery.deliver();
      log.push(`${label}: delivered plain late remainder`);
      stepState.lateSaveDelivered = true;
      pendingLateDelivery = null;
      if (!stepState.handEdits.length) handEditedSinceTapjob = false;
    } else if (pendingLateDelivery.kind === 'claude-503') {
      const n = pendingLateDelivery.arriveLate();
      log.push(`${label}: delivered claude 503 late arrival (${n} atoms)`);
      stepState.lateSaveDelivered = true;
      h.advanceMs(4 * 60_000);
      pendingLateDelivery = null;
      inFlightWaitActive = false;
    } else if (pendingLateDelivery.kind === 'claude-inFlight') {
      const { deliveredAtoms } = pendingLateDelivery.deliver();
      log.push(`${label}: delivered claude in-flight write (${deliveredAtoms} atoms)`);
      stepState.lateSaveDelivered = true;
      pendingLateDelivery = null;
      inFlightWaitActive = false;
    }
  };

  // Verify the currently open step until the ledger is empty, asserting every input promise,
  // every changed-cell naming requirement, and the no-coverage-after-rescue invariant!
  const recoverActiveStep = async (label) => {
    await flushLateDelivery(label);
    if (!runId) return;
    let lastClosedResult = null;
    for (let tries = 0; tries < 10; tries += 1) {
      const cur = storedSearch(h.project);
      if (!cur?.ledger) break;
      const vArg = h.connector === 'claude' ? { writes: 'latest' } : { writes: activeWrites };
      const v = await h.call('verify', vArg);
      log.push(`${label}-verify-${tries} -> ok=${v.ok} ledgerClosed=${Boolean(v.ledgerClosed)} changed=${JSON.stringify(v.changed ?? [])} reason=${v.reason ?? ''}`);
      if (v.ok) {
        olderPlanWrites = activeWrites;
        activeWrites = null;
        handEditedSinceTapjob = false;
        break;
      }
      if (v.ledgerClosed) {
        lastClosedResult = v;
        activeWrites = null;
        break;
      }
      if (h.connector === 'plain') {
        assert.ok(v.writes, `${label}: recovery stalled without writes: ${v.reason}\n${failCtx()}`);
        await h.applySteps(buildSteps(v.writes));
        activeWrites = v.writes;
      } else {
        const sent = h.sendSave({ mode: 'full' });
        assert.equal(sent.denied, false, `${label}: recovery sendSave denied: ${sent.reason}\n${failCtx()}`);
      }
      handEditedSinceTapjob = false;
    }
    assert.equal(storedSearch(h.project)?.ledger, undefined, `${label}: ledger must be empty after recovery\n${failCtx()}`);

    const raw = await h.rawTabs();
    const store = assertSheetHealthy(raw, `${label}-post-recover ${failCtx()}`, { checkReadable: !handEditedSinceTapjob });

    // Every input-promised Job, ApplicationHistory row, Answer, Pass, and untouched Cell MUST now stand!
    const owed = inspectPromisesInSheet(raw, store);
    assert.deepEqual(owed.missingJobs, [], `${label}: missing input-promised Jobs!\n${failCtx()}`);
    assert.deepEqual(owed.missingHistory, [], `${label}: missing input-promised ApplicationHistory rows!\n${failCtx()}`);
    assert.deepEqual(owed.missingAnswers, [], `${label}: missing input-promised Answers!\n${failCtx()}`);
    assert.deepEqual(owed.missingCells, [], `${label}: missing/mismatched input-promised Cells!\n${failCtx()}`);
    assert.deepEqual(owed.missingPasses, [], `${label}: missing input-promised Pass rows!\n${failCtx()}`);

    // If a hand edit occurred on an active step's history/cells, verify MUST have closed with `changed` naming it!
    if (lastClosedResult) {
      assert.ok(
        Array.isArray(lastClosedResult.changed) && lastClosedResult.changed.length > 0,
        `${label}: ledgerClosed without naming changed cells!\n${failCtx()}`,
      );
      for (const ed of stepState.handEdits) {
        if (ed.mustBeNamed) {
          const named = lastClosedResult.changed.some((c) => c.includes(ed.id));
          assert.ok(named, `${label}: changed cell ${ed.tab}(${ed.id}, ${ed.header}) was NOT named in changed=${JSON.stringify(lastClosedResult.changed)}!\n${failCtx()}`);
        }
      }
    }

    // Coverage MUST NOT be confirmed by verify after a history rescue on an unconfirmed Sheet!
    const hadHistoryRescue = stepState.handEdits.some((e) => e.isHistoryRescue);
    if (stepState.askedCoverageConfirm) {
      if (hadHistoryRescue && !stepState.confirmedBeforeStep && !stepState.lateSaveDelivered) {
        assert.equal(
          store.profile.historyCoverage?.confirmed === true,
          false,
          `${label}: historyCoverage was wrongly confirmed after a history rescue!\n${failCtx()}`,
        );
      } else if (!hadHistoryRescue && !lastClosedResult) {
        assert.equal(
          store.profile.historyCoverage?.confirmed,
          true,
          `${label}: historyCoverage should be confirmed after clean save!\n${failCtx()}`,
        );
        promises.coverageEverConfirmed = true;
      }
    }

    resetStepState();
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

  const applyOrCut = async (res, label, { preferAtomCut = null } = {}) => {
    if (h.connector === 'plain') {
      const steps = buildSteps(res.writes);
      if (steps.length > 1 && rng() < 0.78) {
        const k = preferAtomCut !== null
          ? Math.max(1, Math.min(steps.length - 1, preferAtomCut))
          : Math.max(1, Math.floor(rng() * steps.length));
        await h.applySteps(steps.slice(0, k));
        if (rng() < 0.35) {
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
        handEditedSinceTapjob = false;
      }
    } else {
      const roll = rng();
      if (preferAtomCut !== null || roll < 0.4) {
        const atom = preferAtomCut ?? (1 + Math.floor(rng() * 3));
        const sent = h.sendSave({ mode: 'cutAtom', cutAtom: atom });
        log.push(`${label}: claude cutAtom ${sent.sentAtoms}/${sent.totalAtoms}`);
        if (sent.sentAtoms === sent.totalAtoms) handEditedSinceTapjob = false;
      } else if (roll < 0.65) {
        const lost = h.sendSave({ mode: 'lost503', cutAtom: 1 });
        inFlightWaitActive = true;
        pendingLateDelivery = { kind: 'claude-503', arriveLate: lost.arriveLate };
        log.push(`${label}: claude 503 lost-answer (atoms=${lost.totalAtoms})`);
      } else if (roll < 0.8) {
        const inf = h.sendSave({ mode: 'inFlight', cutAtom: 1 });
        inFlightWaitActive = true;
        pendingLateDelivery = { kind: 'claude-inFlight', deliver: inf.deliver };
        log.push(`${label}: claude in-flight write started (atoms=${inf.totalAtoms})`);
      } else {
        const sent = h.sendSave({ mode: 'full' });
        log.push(`${label}: claude full ${sent.sentAtoms}/${sent.totalAtoms}`);
        handEditedSinceTapjob = false;
      }
    }
  };

  assert.equal(await doLock(), true, `initial lock failed\n${failCtx()}`);

  for (let step = 0; step < moves; step += 1) {
    if (!runId) {
      await doLock();
      continue;
    }

    const { store: storeNow, owed } = await checkInvariants(`pre-step-${step}`);
    const curSearch = storedSearch(h.project);
    const hasPending = Boolean(curSearch?.ledger && owed.hasOwed);
    const r = rng();

    // Move A: Claude in-flight / 503 check — ALWAYS deliver late save!
    if (h.connector === 'claude' && inFlightWaitActive && pendingLateDelivery) {
      if (pendingLateDelivery.kind === 'claude-inFlight') {
        const earlySnap = h.takeSnapshotForRead();
        const { deliveredAtoms } = pendingLateDelivery.deliver({ atoms: 1 });
        h.finishSnapshotRead(earlySnap);
        stepState.lateSaveDelivered = true;
        pendingLateDelivery = null;
        inFlightWaitActive = false;
        const vEarly = await h.call('verify', { writes: 'latest' }, { existingRead: true });
        log.push(`verify(latest) read-before-write-over (delivered ${deliveredAtoms}) -> ok=${vEarly.ok}`);
        assert.equal(vEarly.ok, false, `verify(latest) must refuse read before write over\n${failCtx()}`);
        assert.equal(vEarly._rawWrites, undefined, `must not emit writes on read-before-write-over\n${failCtx()}`);
        continue;
      }
      if (pendingLateDelivery.kind === 'claude-503') {
        const vWait = await h.call('verify', { writes: 'latest' });
        log.push(`verify(latest) while 503 in-flight -> ok=${vWait.ok}`);
        assert.equal(vWait.ok, false, `verify(latest) must wait on 503\n${failCtx()}`);
        assert.equal(vWait._rawWrites, undefined, `must not emit writes while 503 in-flight\n${failCtx()}`);
        // ALWAYS deliver the late save!
        const delivered = pendingLateDelivery.arriveLate(1);
        log.push(`claude 503 late arrival delivered (${delivered} atom)`);
        stepState.lateSaveDelivered = true;
        h.advanceMs(4 * 60_000);
        pendingLateDelivery = null;
        inFlightWaitActive = false;
        continue;
      }
    }

    // Move B: Plain late arrival delivered after an intervening heartbeat (Point 5c / Point 1) or check!
    if (h.connector === 'plain' && pendingLateDelivery && r < 0.5) {
      if (rng() < 0.6) {
        const hb = await h.call('heartbeat', { runId });
        assert.equal(hb.ok, true, `heartbeat between save and late part failed: ${hb.reason}\n${failCtx()}`);
        const hbTouchesReadable = [...(hb.writes?.before ?? []), ...(hb.writes?.updates ?? [])].some((u) => u.tab === 'Jobs' && ['applicationStatus', 'employerHistory'].includes(u.header));
        if (storedSearch(h.project)?.ledger) {
          assert.equal(hbTouchesReadable, false, `Point 1: heartbeat touched readable columns while ledger was open!\n${failCtx()}`);
        }
        heartbeatWrites = hb.writes;
        await h.applySteps(buildSteps(hb.writes));
        log.push(`heartbeat between cut save and late part (readable untouched)`);
      } else {
        await h.call('check', { runId });
      }
      await flushLateDelivery(`step-${step}`);
      continue;
    }

    // Periodic mid-sequence recovery from intermediate states (NOT only at the end!)
    if (step > 0 && step % 9 === 0 && (hasPending || curSearch?.ledger)) {
      await recoverActiveStep(`mid-recover-${step}`);
      // Verify a fresh plan immediately works after mid-sequence recovery!
      empSeq += 1;
      passNum += 1;
      const midPlan = await h.call('plan', {
        runId, width: 'everything', sources: ['careers'],
        candidates: [leadFor(`MidOkCo${empSeq}`, { postingId: `MID-${empSeq}`, url: `https://jobs.mid${empSeq}.example/1`, pass: passNum, checkedAt: h.tick() })],
        passes: [{ source: 'careers', pass: passNum, query: `mid-q-${empSeq}`, cursor: '', complete: true, gaps: [] }],
      });
      assert.equal(midPlan.ok, true, `mid-sequence plan after recovery failed: ${midPlan.reason}\n${failCtx()}`);
      promises.jobs.set(`MID-${empSeq}`, { employer: `MidOkCo${empSeq}`, postingId: `MID-${empSeq}`, url: `https://jobs.mid${empSeq}.example/1` });
      promises.passes.set(`coverage/${runId}/careers/${passNum}`, { complete: true, query: `mid-q-${empSeq}` });
      activeListId = midPlan.summary?.listId ?? activeListId;
      activeWrites = h.connector === 'plain' ? midPlan.writes : midPlan._rawWrites;
      stepState.open = true;
      await applyOrCut(midPlan, `mid-plan-${step}`);
      continue;
    }

    const doHandEdit = async () => {
      const editKinds = [];
      const activeHistJobs = storeNow.jobs.filter((j) => stepState.expectedHistoryJobIds.has(j.jobId) && storeNow.applicationHistory.some((e) => e.jobId === j.jobId));
      const jobsWithHist = activeHistJobs.length ? activeHistJobs : storeNow.jobs.filter((j) => storeNow.applicationHistory.some((e) => e.jobId === j.jobId));
      if (jobsWithHist.length) editKinds.push('clearHistoryRows', 'editOldHistory', 'editFirstEventSource');
      if (!activeHistJobs.length) {
        const trimmedJobIds = [...promises.cells.values()].filter((c) => c.tab === 'Jobs' && c.header === 'selected').map((c) => c.id);
        const editableJob = storeNow.jobs.find((j) => trimmedJobIds.includes(j.jobId));
        if (editableJob) editKinds.push('editTrackedJobReason');
        if (storeNow.answers.length) editKinds.push('editAnswerValue');
      }
      if (!editKinds.length) return false;
      const kind = pick(editKinds);
      let did = false;
      if (kind === 'clearHistoryRows') {
        const j = pick(jobsWithHist);
        const covAlreadyConfirmed = Boolean(storeNow.profile.historyCoverage?.confirmed);
        did = await h.handEditCell('Jobs', j.jobId, 'historyRows', '');
        if (did) {
          const onActiveHistory = stepState.expectedHistoryJobIds.has(j.jobId);
          stepState.handEdits.push({ tab: 'Jobs', id: j.jobId, header: 'historyRows', isHistoryRescue: onActiveHistory && !covAlreadyConfirmed, mustBeNamed: onActiveHistory });
          log.push(`handEdit: Jobs(${j.jobId}).historyRows = ""`);
        }
      } else if (kind === 'editOldHistory') {
        const j = pick(jobsWithHist);
        const covAlreadyConfirmed = Boolean(storeNow.profile.historyCoverage?.confirmed);
        did = await h.handEditCell('Jobs', j.jobId, 'history', '[{"source":"hand","date":"2026-01-01","outcome":"applied","confidence":"confirmed"}]');
        if (did) {
          const onActiveHistory = stepState.expectedHistoryJobIds.has(j.jobId);
          stepState.handEdits.push({ tab: 'Jobs', id: j.jobId, header: 'history', isHistoryRescue: onActiveHistory && !covAlreadyConfirmed, mustBeNamed: onActiveHistory });
          log.push(`handEdit: Jobs(${j.jobId}).history (old cell)`);
        }
      } else if (kind === 'editFirstEventSource') {
        const j = pick(jobsWithHist);
        const covAlreadyConfirmed = Boolean(storeNow.profile.historyCoverage?.confirmed);
        const ev = storeNow.applicationHistory.find((e) => e.jobId === j.jobId);
        did = await h.handEditCell(APPLICATION_HISTORY_TAB, ev.eventId, 'source', 'hand-edited-source');
        if (did) {
          for (const req of promises.history) {
            if (req.postingId === j.postingId && req.source === ev.source && req.date === ev.date && req.outcome === ev.outcome) {
              req.source = null;
            }
          }
          const onActiveHistory = stepState.expectedHistoryJobIds.has(j.jobId);
          stepState.handEdits.push({ tab: 'Jobs', id: j.jobId, header: 'history', isHistoryRescue: onActiveHistory && !covAlreadyConfirmed, mustBeNamed: onActiveHistory });
          log.push(`handEdit: ApplicationHistory(${ev.eventId}).source`);
        }
      } else if (kind === 'editTrackedJobReason') {
        const j = storeNow.jobs.find((x) => promises.cells.has(`Jobs:${x.jobId}:selected`));
        did = await h.handEditCell('Jobs', j.jobId, 'reason', `Hand note ${step}`);
        if (did) {
          stepState.handEdits.push({ tab: 'Jobs', id: j.jobId, header: 'reason', isHistoryRescue: false, mustBeNamed: false });
          log.push(`handEdit: Jobs(${j.jobId}).reason`);
        }
      } else if (kind === 'editAnswerValue') {
        const a = pick(storeNow.answers);
        const nextVal = a.value === 'yes' ? 'no' : 'yes';
        did = await h.handEditCell('Answers', a.answerId, 'value', nextVal);
        if (did) {
          if (promises.answers.has(a.question)) promises.answers.set(a.question, { question: a.question, value: nextVal });
          stepState.handEdits.push({ tab: 'Answers', id: a.answerId, header: 'value', isHistoryRescue: false, mustBeNamed: false });
          log.push(`handEdit: Answers(${a.answerId}).value = ${nextVal}`);
        }
      }
      if (did) handEditedSinceTapjob = true;
      return did;
    };

    if (hasPending) {
      // Branch 1: batch.offer and batch.next MUST refuse with LEDGER_PENDING (nothing handed out while anything is owed!)
      if (r < 0.24) {
        const offered = await h.callBatch(batch.offer, { runId, listId: activeListId ?? ids.list });
        assert.equal(offered.ok, false, `batch.offer must refuse while writes are owed!\n${failCtx()}`);
        assert.equal(offered.code, 'LEDGER_PENDING', `batch.offer code: ${offered.code} (${offered.reason})\n${failCtx()}`);
        const nxt = await h.callBatch(batch.next, { runId, mode: 'away' });
        assert.equal(nxt.ok, false, `batch.next must refuse while writes are owed!\n${failCtx()}`);
        assert.equal(nxt.code, 'LEDGER_PENDING', `batch.next code: ${nxt.code} (${nxt.reason})\n${failCtx()}`);
        log.push(`batch.offer & batch.next refused with LEDGER_PENDING`);
        continue;
      }

      // Branch 2: Verify with an unrelated save (heartbeat / lock / older plan) — MUST NOT close open ledger or hand out old saves!
      if (r < 0.42) {
        const candidates = [
          heartbeatWrites && ['heartbeat', heartbeatWrites],
          lockWrites && ['lock', lockWrites],
          olderPlanWrites && ['olderPlan', olderPlanWrites],
        ].filter(Boolean);
        if (candidates.length) {
          const [kind, otherWrites] = pick(candidates);
          const vOther = await h.call('verify', { writes: otherWrites });
          log.push(`verify(${kind}) while pending -> ok=${vOther.ok}`);
          if (kind === 'olderPlan' && !vOther.ok) {
            assert.equal(vOther.writes, undefined, `older plan verify must return NO writes\n${failCtx()}`);
            assert.equal(vOther._rawWrites, undefined, `older plan verify must return NO save\n${failCtx()}`);
          }
          continue;
        }
      }

      // Branch 3: Try plan while ledger is pending -> MUST refuse with LEDGER_PENDING!
      if (r < 0.56) {
        empSeq += 1;
        const appliedItem = [...promises.confirmedPostings.values()][0];
        const cand = appliedItem
          ? leadFor(appliedItem.employer, { postingId: appliedItem.postingId, url: appliedItem.url, pass: passNum + 1, checkedAt: h.tick() })
          : leadFor(`BlockedCo${empSeq}`, { postingId: `BLK-${empSeq}`, url: `https://jobs.blocked${empSeq}.example/1`, pass: passNum + 1, checkedAt: h.tick() });
        const blocked = await h.call('plan', {
          runId, width: 'everything', sources: ['careers'],
          candidates: [cand],
          passes: [{ source: 'careers', pass: passNum + 1, query: `blk-q-${empSeq}`, cursor: '', complete: true, gaps: [] }],
        });
        assert.equal(blocked.ok, false, `plan must refuse while ledger owes!\n${failCtx()}`);
        assert.equal(blocked.code, 'LEDGER_PENDING', `expected LEDGER_PENDING, got ${blocked.code}\n${failCtx()}`);
        log.push(`plan refused with LEDGER_PENDING`);
        continue;
      }

      // Branch 4: Hand edit while ledger is pending -> tests rescue & changed-cell naming!
      if (r < 0.72) {
        if (await doHandEdit()) continue;
      }

      // Branch 5: Advance active recovery by one verify (or finish it)
      await flushLateDelivery(`verify-pre-${step}`);
      const vArg = h.connector === 'claude' ? { writes: 'latest' } : { writes: activeWrites };
      const v = await h.call('verify', vArg);
      log.push(`verify(active) -> ok=${v.ok} ledgerClosed=${Boolean(v.ledgerClosed)} changed=${JSON.stringify(v.changed ?? [])}`);
      if (v.ok) {
        olderPlanWrites = activeWrites;
        activeWrites = null;
        handEditedSinceTapjob = false;
        const postRaw = await h.rawTabs();
        const postStore = assertSheetHealthy(postRaw, `post-ok-${step} ${failCtx()}`, { checkReadable: true });
        const postOwed = inspectPromisesInSheet(postRaw, postStore);
        assert.deepEqual(postOwed.missingJobs, [], `post-ok missing jobs\n${failCtx()}`);
        assert.deepEqual(postOwed.missingHistory, [], `post-ok missing history\n${failCtx()}`);
        assert.deepEqual(postOwed.missingAnswers, [], `post-ok missing answers\n${failCtx()}`);
        assert.deepEqual(postOwed.missingCells, [], `post-ok missing cells\n${failCtx()}`);
        if (stepState.askedCoverageConfirm && !stepState.handEdits.some((e) => e.isHistoryRescue)) {
          assert.equal(postStore.profile.historyCoverage?.confirmed, true, `coverage must be confirmed\n${failCtx()}`);
          promises.coverageEverConfirmed = true;
        }
        resetStepState();
      } else if (v.ledgerClosed) {
        assert.ok(Array.isArray(v.changed) && v.changed.length > 0, `ledgerClosed must name changed cells!\n${failCtx()}`);
        for (const ed of stepState.handEdits) {
          if (ed.mustBeNamed) {
            assert.ok(v.changed.some((c) => c.includes(ed.id)), `changed cell ${ed.id} not named in ${JSON.stringify(v.changed)}\n${failCtx()}`);
          }
        }
        const postRaw = await h.rawTabs();
        const postStore = assertSheetHealthy(postRaw, `post-close-${step} ${failCtx()}`, { checkReadable: false });
        // Every input-promised ApplicationHistory row MUST have landed BEFORE ledger closed!
        const postOwed = inspectPromisesInSheet(postRaw, postStore);
        assert.deepEqual(postOwed.missingHistory, [], `ledgerClosed BEFORE missing ApplicationHistory rows landed!\n${failCtx()}`);
        if (stepState.askedCoverageConfirm && stepState.handEdits.some((e) => e.isHistoryRescue) && !stepState.confirmedBeforeStep && !stepState.lateSaveDelivered) {
          assert.equal(postStore.profile.historyCoverage?.confirmed === true, false, `coverage confirmed after rescue!\n${failCtx()}`);
        }
        activeWrites = null;
        resetStepState();
      } else if (v.writes || v._rawWrites) {
        activeWrites = h.connector === 'plain' ? v.writes : v._rawWrites;
        await applyOrCut(v, `verify-emit-${step}`);
      }
      continue;
    }

    // ---- No pending ledger (!hasPending) ----
    if (curSearch?.ledger) {
      // Ledger is still open even though our promises landed (e.g. final verify needed) -> close it cleanly
      await recoverActiveStep(`close-clean-${step}`);
      continue;
    }

    // Move C (Claude only): Occasionally test lost heartbeat save -> verify(latest) says SAVE_AGAIN and MUST NOT forget kept save!
    if (h.connector === 'claude' && r < 0.1) {
      const hb = await h.call('heartbeat', { runId });
      if (hb.ok) {
        h.sendSave({ mode: 'cutAtom', cutAtom: 0 });
        const vLost = await h.call('verify', { writes: 'latest' });
        assert.equal(vLost.ok, false, `lost heartbeat must not say ok\n${failCtx()}`);
        assert.ok(lastSave(h.project, h.getSession(), { lockRoot: h.lockRoot }), `verify must NOT forget kept save on lost heartbeat!\n${failCtx()}`);
        const resent = h.sendSave({ mode: 'full', saveReq: SAVE_AGAIN_REQUEST });
        assert.equal(resent.denied, false, `SAVE_AGAIN after lost heartbeat denied: ${resent.reason}\n${failCtx()}`);
        assert.equal((await h.call('verify', { writes: 'latest' })).ok, true);
        log.push(`claude lost heartbeat -> SAVE_AGAIN preserved and recovered`);
        continue;
      }
    }

    // Move D: Trim with 2 eligibility answers (cut INSIDE the 2-row Answers append!)
    const waitingJobs = storeNow.jobs.filter((j) => j.listId && !j.dismissed && !j.selected && j.reason.startsWith('Waiting on eligibility'));
    if (waitingJobs.length >= 2 && r < 0.36) {
      const listId = waitingJobs[0].listId;
      const sameList = waitingJobs.filter((j) => j.listId === listId).slice(0, 2);
      if (sameList.length >= 2) {
        const elig = Object.fromEntries(sameList.map((j) => [String(j.number), 'yes']));
        const tr = await h.call('trim', { runId, listId, eligibility: elig });
        log.push(`trim-elig(${Object.keys(elig).join(',')}) -> ok=${tr.ok}`);
        if (tr.ok) {
          // Derive ALL promised answers and ALL promised job cells strictly from INPUTS + pre-trim store!
          for (const j of sameList) {
            for (const q of waitingQuestionsOf(j.reason)) {
              promises.answers.set(q, { question: q, value: 'yes' });
            }
            const hasPriorOrSiblingBar = j.history.length > 0
              || storeNow.applicationHistory.some((e) => e.jobId === j.jobId)
              || storeNow.historyIntegrity?.get(j.jobId)?.whole === false
              || storeNow.jobs.some((o) => o.jobId !== j.jobId && o.employerKey === j.employerKey && ((o.selected && !o.dismissed) || o.history.some((hItem) => hItem.outcome === 'applied')));
            promises.cells.set(`Jobs:${j.jobId}:verification`, { tab: 'Jobs', id: j.jobId, header: 'verification', want: 'verified' });
            promises.cells.set(`Jobs:${j.jobId}:selected`, { tab: 'Jobs', id: j.jobId, header: 'selected', want: !hasPriorOrSiblingBar });
            promises.cells.set(`Jobs:${j.jobId}:dismissed`, { tab: 'Jobs', id: j.jobId, header: 'dismissed', want: false });
          }
          activeWrites = h.connector === 'plain' ? tr.writes : tr._rawWrites;
          stepState.open = true;
          // ALWAYS cut after 1 single Answers row (inside the 2-row appendCells in Claude mode!)
          await applyOrCut(tr, `trim-elig-${step}`, { preferAtomCut: 1 });
        }
        continue;
      }
    }

    // Move E: Trim remove / keep on an active listed job (tracks promised cells & exercises superseded verify!)
    const activeListed = storeNow.jobs.filter((j) => j.listId && j.verification === 'verified' && !j.reason.startsWith('Waiting on'));
    if (activeListed.length >= 1 && r < 0.48) {
      const target = pick(activeListed);
      const action = target.dismissed ? 'keep' : 'remove';
      const tr = await h.call('trim', { runId, listId: target.listId, [action]: [target.number] });
      log.push(`trim-${action}(#${target.number}) -> ok=${tr.ok}`);
      if (tr.ok) {
        if (action === 'remove') {
          promises.cells.set(`Jobs:${target.jobId}:dismissed`, { tab: 'Jobs', id: target.jobId, header: 'dismissed', want: true });
          promises.cells.set(`Jobs:${target.jobId}:selected`, { tab: 'Jobs', id: target.jobId, header: 'selected', want: false });
        } else {
          promises.cells.set(`Jobs:${target.jobId}:dismissed`, { tab: 'Jobs', id: target.jobId, header: 'dismissed', want: false });
          promises.cells.set(`Jobs:${target.jobId}:selected`, { tab: 'Jobs', id: target.jobId, header: 'selected', want: true });
        }
        activeWrites = h.connector === 'plain' ? tr.writes : tr._rawWrites;
        stepState.open = true;
        await applyOrCut(tr, `trim-${action}-${step}`);
      }
      continue;
    }

    // Move F: Answer a history question (`history.resolutions`) on a job with an ambiguous history record!
    const ambigJob = storeNow.jobs.find((j) => (
      storeNow.historyIntegrity?.get(j.jobId)?.whole !== false
      && storeNow.applicationHistory.some((e) => e.jobId === j.jobId && e.confidence === 'ambiguous')
      && j.history.some((hItem) => hItem.confidence === 'ambiguous')
    ));
    if (ambigJob && r < 0.64) {
      const mark = buildHistoryMark(storeNow, ambigJob, { now: h.tick() });
      const outcome = pick(['rejected', 'applied']);
      const ansDate = '2026-10-12';
      passNum += 1;
      const res = await h.call('plan', {
        runId, width: 'everything', sources: ['careers'], candidates: [],
        history: {
          resolutions: [{ jobId: ambigJob.jobId, outcome, date: ansDate, mark }],
        },
        passes: [{ source: 'careers', pass: passNum, query: `ans-q-${step}`, cursor: '', complete: true, gaps: [] }],
      });
      log.push(`plan(answer ${outcome} on ${ambigJob.postingId}) -> ok=${res.ok} reason=${res.reason ?? ''}`);
      if (res.ok) {
        if (outcome === 'rejected') {
          promises.history.push({ postingId: ambigJob.postingId, outcome: 'rejected', date: ansDate, source: 'your answer', confidence: 'confirmed' });
        } else {
          promises.history.push({ postingId: ambigJob.postingId, outcome: 'applied', date: null, source: null, confidence: 'confirmed' });
          promises.confirmedPostings.set(ambigJob.postingId, { employer: ambigJob.employer, postingId: ambigJob.postingId, url: ambigJob.url });
        }
        promises.passes.set(`coverage/${runId}/careers/${passNum}`, { complete: true, query: `ans-q-${step}` });
        activeWrites = h.connector === 'plain' ? res.writes : res._rawWrites;
        stepState.open = true;
        stepState.expectedHistoryJobIds.add(ambigJob.jobId);
        // Cut after `before` + 1st row so 2nd row is left pending!
        const beforeLen = (activeWrites.before ?? []).length;
        await applyOrCut(res, `plan-ans-${step}`, { preferAtomCut: Math.max(1, beforeLen + 1) });
      }
      continue;
    }

    // Move G: Plan (waitingPair, twoEvidenceOnExisting, ambigSeed, confirmedAndCoverage, or correctionFirst)
    if (r < 0.88) {
      const flavor = pick(['waitingPair', 'twoEvidenceOnExisting', 'ambigSeed', 'confirmedAndCoverage', 'correctionFirst']);

      if (flavor === 'correctionFirst') {
        const bad = await h.call('plan', {
          runId, width: 'everything', sources: ['careers'], candidates: [],
          passes: [{ source: 'careers', pass: passNum + 1, query: `bad-${step}`, cursor: '', complete: true, exhausted: 'web', gaps: [] }],
        });
        assert.equal(bad.ok, false, `bad plan should refuse\n${failCtx()}`);
        const fixed = await h.call('plan', {
          runId,
          passes: [{ source: 'careers', pass: passNum + 1, query: `fixed-q-${step}`, cursor: '', complete: true, gaps: [] }],
        });
        log.push(`plan(corrected) -> ok=${fixed.ok}`);
        if (fixed.ok) {
          passNum += 1;
          promises.passes.set(`coverage/${runId}/careers/${passNum}`, { complete: true, query: `fixed-q-${step}` });
          activeWrites = h.connector === 'plain' ? fixed.writes : fixed._rawWrites;
          stepState.open = true;
          await applyOrCut(fixed, `plan-corrected-${step}`);
        }
        continue;
      }

      if (flavor === 'twoEvidenceOnExisting') {
        const existingClean = storeNow.jobs.find((j) => (storeNow.historyIntegrity?.get(j.jobId)?.whole !== false) && j.postingId && j.url && !storeNow.applicationHistory.some((e) => e.jobId === j.jobId));
        if (existingClean) {
          passNum += 1;
          const askCov = !storeNow.profile.historyCoverage?.confirmed;
          const res = await h.call('plan', {
            runId, width: 'everything', sources: ['careers'], candidates: [],
            history: {
              ...(askCov ? {
                answered: true,
                sources: [{ name: `ev-log-${step}`, read: true, from: '2025-01-01', to: '2026-12-01' }],
                mail: { checked: true, complete: true, noMail: 'No mailbox' },
              } : {}),
              entries: [
                { employer: existingClean.employer, postingId: existingClean.postingId, url: existingClean.url, role: existingClean.title, date: '2026-10-01', disposition: 'applied', evidence: `ambig-${step}`, confidence: 'ambiguous' },
                { employer: existingClean.employer, postingId: existingClean.postingId, url: existingClean.url, role: existingClean.title, date: '2026-10-05', disposition: 'applied', evidence: `conf-${step}`, confidence: 'confirmed' },
              ],
            },
            passes: [{ source: 'careers', pass: passNum, query: `ev-q-${step}`, cursor: '', complete: true, gaps: [] }],
          });
          log.push(`plan(twoEvidence on ${existingClean.postingId}, askCov=${askCov}) -> ok=${res.ok}`);
          if (res.ok) {
            promises.history.push(
              { postingId: existingClean.postingId, outcome: 'applied', date: '2026-10-01', source: `ambig-${step}`, confidence: 'ambiguous' },
              { postingId: existingClean.postingId, outcome: 'applied', date: '2026-10-05', source: `conf-${step}`, confidence: 'confirmed' },
            );
            promises.confirmedPostings.set(existingClean.postingId, { employer: existingClean.employer, postingId: existingClean.postingId, url: existingClean.url });
            // Adding confirmed applied history supersedes any earlier trim keep/remove cell promise on this job.
            promises.cells.delete(`Jobs:${existingClean.jobId}:dismissed`);
            promises.cells.delete(`Jobs:${existingClean.jobId}:selected`);
            promises.passes.set(`coverage/${runId}/careers/${passNum}`, { complete: true, query: `ev-q-${step}` });
            activeWrites = h.connector === 'plain' ? res.writes : res._rawWrites;
            stepState.open = true;
            stepState.expectedHistoryJobIds.add(existingClean.jobId);
            stepState.askedCoverageConfirm = askCov;
            stepState.confirmedBeforeStep = Boolean(storeNow.profile.historyCoverage?.confirmed);
            const beforeLen = (activeWrites.before ?? []).length;
            await applyOrCut(res, `plan-twoEv-${step}`, { preferAtomCut: Math.max(1, beforeLen + 1) });
          }
          continue;
        }
      }

      if (flavor === 'ambigSeed') {
        empSeq += 1;
        passNum += 1;
        const emp = `AmbigCo${empSeq}`;
        const pid = `AMB-${empSeq}`;
        const url = `https://jobs.amb${empSeq}.example/1`;
        const res = await h.call('plan', {
          runId, width: 'everything', sources: ['careers'], candidates: [],
          history: {
            entries: [{ employer: emp, postingId: pid, url, role: 'Support Engineer', date: '2026-10-01', disposition: 'applied', evidence: `note-${empSeq}`, confidence: 'ambiguous' }],
          },
          passes: [{ source: 'careers', pass: passNum, query: `amb-q-${empSeq}`, cursor: '', complete: true, gaps: [] }],
        });
        log.push(`plan(ambigSeed ${pid}) -> ok=${res.ok}`);
        if (res.ok) {
          promises.jobs.set(pid, { employer: emp, postingId: pid, url });
          promises.history.push({ postingId: pid, outcome: 'applied', date: '2026-10-01', source: `note-${empSeq}`, confidence: 'ambiguous' });
          promises.passes.set(`coverage/${runId}/careers/${passNum}`, { complete: true, query: `amb-q-${empSeq}` });
          activeWrites = h.connector === 'plain' ? res.writes : res._rawWrites;
          stepState.open = true;
          await applyOrCut(res, `plan-ambig-${step}`);
        }
        continue;
      }

      if (flavor === 'waitingPair') {
        empSeq += 1;
        passNum += 1;
        const e1 = `WaitAlpha${empSeq}`;
        const e2 = `WaitBeta${empSeq}`;
        const res = await h.call('plan', {
          runId, width: 'everything', sources: ['careers'],
          candidates: [
            leadFor(e1, { postingId: `WA-${empSeq}`, url: `https://jobs.wa${empSeq}.example/1`, pass: passNum, eligibility: [{ question: `Hold licence ${empSeq}A?`, status: 'unknown' }], checkedAt: h.tick() }),
            leadFor(e2, { postingId: `WB-${empSeq}`, url: `https://jobs.wb${empSeq}.example/2`, pass: passNum, eligibility: [{ question: `Hold licence ${empSeq}B?`, status: 'unknown' }], checkedAt: h.tick() }),
          ],
          passes: [{ source: 'careers', pass: passNum, query: `wait-q-${empSeq}`, cursor: '', complete: true, gaps: [] }],
        });
        log.push(`plan(waitingPair ${e1},${e2}) -> ok=${res.ok}`);
        if (res.ok) {
          promises.jobs.set(`WA-${empSeq}`, { employer: e1, postingId: `WA-${empSeq}`, url: `https://jobs.wa${empSeq}.example/1` });
          promises.jobs.set(`WB-${empSeq}`, { employer: e2, postingId: `WB-${empSeq}`, url: `https://jobs.wb${empSeq}.example/2` });
          promises.passes.set(`coverage/${runId}/careers/${passNum}`, { complete: true, query: `wait-q-${empSeq}` });
          activeListId = res.summary?.listId ?? activeListId;
          activeWrites = h.connector === 'plain' ? res.writes : res._rawWrites;
          stepState.open = true;
          await applyOrCut(res, `plan-wait-${step}`);
        }
        continue;
      }

      // confirmedAndCoverage
      empSeq += 1;
      passNum += 1;
      const empG = `HistCo${empSeq}`;
      const empH = `AppliedCo${empSeq}`;
      const res = await h.call('plan', {
        runId, width: 'everything', sources: ['careers'],
        candidates: [leadFor(empG, { postingId: `HG-${empSeq}`, url: `https://jobs.hg${empSeq}.example/1`, pass: passNum, checkedAt: h.tick() })],
        history: {
          answered: true,
          sources: [{ name: `log-${empSeq}`, read: true, from: '2025-01-01', to: '2026-12-01' }],
          mail: { checked: true, complete: true, noMail: 'No mailbox' },
          entries: [{ employer: empH, postingId: `AP-${empSeq}`, url: `https://jobs.ap${empSeq}.example/1`, role: 'Support Engineer', date: '2026-11-01', disposition: 'applied', evidence: `mail-${empSeq}`, confidence: 'confirmed' }],
        },
        passes: [{ source: 'careers', pass: passNum, query: `hist-q-${empSeq}`, cursor: '', complete: true, gaps: [] }],
      });
      log.push(`plan(confirmed+cov ${empG}/${empH}) -> ok=${res.ok}`);
      if (res.ok) {
        promises.jobs.set(`HG-${empSeq}`, { employer: empG, postingId: `HG-${empSeq}`, url: `https://jobs.hg${empSeq}.example/1` });
        promises.jobs.set(`AP-${empSeq}`, { employer: empH, postingId: `AP-${empSeq}`, url: `https://jobs.ap${empSeq}.example/1` });
        promises.history.push({ postingId: `AP-${empSeq}`, outcome: 'applied', date: '2026-11-01', source: `mail-${empSeq}`, confidence: 'confirmed' });
        promises.confirmedPostings.set(`AP-${empSeq}`, { employer: empH, postingId: `AP-${empSeq}`, url: `https://jobs.ap${empSeq}.example/1` });
        promises.passes.set(`coverage/${runId}/careers/${passNum}`, { complete: true, query: `hist-q-${empSeq}` });
        activeListId = res.summary?.listId ?? activeListId;
        activeWrites = h.connector === 'plain' ? res.writes : res._rawWrites;
        stepState.open = true;
        stepState.askedCoverageConfirm = true;
        stepState.confirmedBeforeStep = Boolean(storeNow.profile.historyCoverage?.confirmed);
        await applyOrCut(res, `plan-hist-${step}`);
      }
      continue;
    }

    // Move H: Benign (heartbeat / check / report)
    if (r < 0.94) {
      const sub = pick(['heartbeat', 'check', 'report']);
      if (sub === 'heartbeat') {
        const hb = await h.call('heartbeat', { runId });
        if (hb.ok) {
          heartbeatWrites = h.connector === 'plain' ? hb.writes : hb._rawWrites;
          if (h.connector === 'plain') await h.applySteps(buildSteps(hb.writes));
          else h.sendSave({ mode: 'full' });
        }
      } else {
        await h.call(sub, { runId });
      }
      log.push(sub);
      continue;
    }

    // Move I: Unlock and start a new session — NEVER resetting `promises`!
    const ul = await h.call('unlock', { runId, stop: 'fuzz pause' });
    log.push(`unlock -> ok=${ul.ok}`);
    if (ul.ok) {
      if (h.connector === 'plain') await h.applySteps(buildSteps(ul.writes));
      else h.sendSave({ mode: 'full' });
      if (h.connector === 'claude') h.nextSession();
      runId = null;
      passNum = 0;
      lockWrites = null;
      heartbeatWrites = null;
      olderPlanWrites = null;
      activeWrites = null;
      resetStepState();
    }
  }

  // ---- Final Recovery & Complete Input-Promise Verification ----
  if (!runId) assert.equal(await doLock(), true, `final lock failed\n${failCtx()}`);
  await recoverActiveStep('final-recover');

  // A fresh `plan` MUST succeed after recovery!
  empSeq += 1;
  passNum += 1;
  const finalPlan = await h.call('plan', {
    runId, width: 'everything', sources: ['careers'],
    candidates: [leadFor(`FinalCo${empSeq}`, { postingId: `FIN-${empSeq}`, url: `https://jobs.fin${empSeq}.example/1`, pass: passNum, checkedAt: h.tick() })],
    passes: [{ source: 'careers', pass: passNum, query: `final-q-${empSeq}`, cursor: '', complete: true, gaps: [] }],
  });
  assert.equal(finalPlan.ok, true, `final plan after recovery must succeed: ${finalPlan.reason}\n${failCtx()}`);
  if (h.connector === 'plain') await h.applySteps(buildSteps(finalPlan.writes));
  else h.sendSave({ mode: 'full' });
  handEditedSinceTapjob = false;

  const finalRaw = await h.rawTabs();
  assertSheetHealthy(finalRaw, `final ${failCtx()}`, { checkReadable: true });

  const endUl = await h.call('unlock', { runId, stop: 'done' });
  if (endUl.ok) {
    if (h.connector === 'plain') await h.applySteps(buildSteps(endUl.writes));
    else h.sendSave({ mode: 'full' });
  }
}

export const PLAIN_SEEDS = [70044, 71041, 71069, 101, 202, 303, 404, 505, 606, 707, 808, 909, 1010, 1111, 1212, 1313];
export const CLAUDE_SEEDS = [81007, 2101, 2202, 2303, 2404, 2505, 2606, 2707, 2808, 2909, 3010, 3111, 3212, 3313, 3414, 3515];

test('seeded random v2 search ledger fuzz: plain connector (16 seeds, input-derived oracle)', async (t) => {
  for (const seed of PLAIN_SEEDS) {
    await runSeededSequence(t, 'plain', seed, { moves: 26 });
  }
});

test('seeded random v2 search ledger fuzz: Claude Code connector (16 seeds, input-derived oracle)', async (t) => {
  for (const seed of CLAUDE_SEEDS) {
    await runSeededSequence(t, 'claude', seed, { moves: 26 });
  }
});
