// Seeded random test over all moves of Sheet migration (v1 -> v2) and the way back (v2 -> 2-to-1 -> v1):
// update -> way back -> second update in one run, warnings (whole and half-saved/cut) and answers on both
// versions, local-only open attempts, all 6 hand edits, delayed saves of every kind (including late `1`,
// late readable text save, and late historyRows list save) delivered up to 10 minutes after sent, another
// session, repeat in the same thread, second machine / wrong epoch, minimum history-row preservation,
// unheaded user-cell preservation, and following the shown text to convergence — across both Codex and Claude Code.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start as runStart } from '../skills/shared/lib/run.mjs';
import { planMigration, MIGRATE_CAPABILITIES } from '../skills/tapjob-setup/scripts/migrate.mjs';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { ALL_TAB_NAMES, APPLICATION_HISTORY_TAB, TAB_NAMES } from '../skills/shared/lib/schema.mjs';
import { appendSiteWarning, employerReservation, hasOpenSiteWarning, openHistory, priorAttempt, rulesOut, settleHistory, toldApplied } from '../skills/shared/lib/history.mjs';
import { formatHistoryRows, planHistoryChange } from '../skills/shared/lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY, readableTextsForStore } from '../skills/shared/lib/readable-status.mjs';
import { claim as claimProof } from '../skills/shared/lib/proof.mjs';
import { encodeRecord } from '../skills/shared/lib/table.mjs';
import { createClaudeConnector, createConnector } from '../skills/shared/practice/connector.mjs';
import { fillRead, keepRead, READ_FIELDS, SHEETS_READ } from '../skills/shared/lib/claude-reads.mjs';
import { askFile, endWrite, FILE_READS, fillWrite, keepFile, keepSave, SAVE_AGAIN_REQUEST, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { applicationRecord, ids, jobRecord, NOW, records, recordsV2, sheetValues, wholeTab } from '../skills/shared/fixtures/records.mjs';

const ME = 'person@example.test';
const OTHER_DEVICE = '00000000-0000-4000-8000-000000009999';
const NEVER_RENAME_RE = /\brename\b|\bdelete\b|\bclear\b.*\b(tab|column|version)\b/i;

function makeRng(seed) {
  let s = (seed >>> 0) + 0x9e3779b9;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}
const colLetter = (n) => {
  let s = '';
  let k = n;
  while (k > 0) {
    const r = (k - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    k = Math.floor((k - 1) / 26);
  }
  return s;
};
const typed = (v) => ({
  userEnteredValue: v === '' || v === null || v === undefined ? {} : { [{ string: 'stringValue', boolean: 'boolValue', number: 'numberValue' }[typeof v]]: v },
});

function buildStartingSheet(kind, seed) {
  const isV2New = kind === 'brandNewV2';
  const base = isV2New ? recordsV2() : records();
  base.Profile = base.Profile.filter((r) => !['lock'].includes(r.key));
  base.Profile.push({ key: 'lock', value: '', scope: '', source: 'setup', updatedAt: NOW });
  const j1 = jobRecord('A', {
    jobId: ids.make(4000 + seed * 10 + 1), employer: 'Alpha Works', employerKey: 'alpha-works',
    title: 'Support Analyst', postingId: `A-${seed}`, url: `https://alpha.example.test/${seed}/1`,
    listId: ids.list, number: 1, selected: true, dismissed: false,
    history: isV2New ? [] : [{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }],
  });
  const j2 = jobRecord('B', {
    jobId: ids.make(4000 + seed * 10 + 2), employer: 'Beta Labs', employerKey: 'beta-labs',
    title: 'Support Lead', postingId: `B-${seed}`, url: `https://beta.example.test/${seed}/2`,
    listId: ids.list, number: 2, selected: true, dismissed: false,
    history: isV2New ? [] : [{ source: 'mail', date: '2026-11-10', outcome: 'applied', confidence: 'confirmed', was: 'uncertain' }],
  });
  const j3 = jobRecord('C', {
    jobId: ids.make(4000 + seed * 10 + 3), employer: 'Gamma Corp', employerKey: 'gamma-corp',
    title: 'Support Engineer', postingId: `C-${seed}`, url: `https://gamma.example.test/${seed}/3`,
    listId: ids.list, number: 3, selected: true, dismissed: false,
    history: [],
  });
  const jobs = [j1, j2, j3];
  if (kind === 'multiEmployer') {
    jobs.push(jobRecord('D', {
      jobId: ids.make(4000 + seed * 10 + 4), employer: 'Alpha Works', employerKey: 'alpha-works',
      title: 'Support Analyst II', postingId: `A2-${seed}`, url: `https://alpha.example.test/${seed}/4`,
      listId: ids.list, number: 4, selected: true, dismissed: false,
      history: [{ source: 'mail', date: '2026-10-05', outcome: 'rejected', confidence: 'ambiguous' }],
    }));
  } else if (kind === 'oddConfidence') {
    jobs.push(jobRecord('D', {
      jobId: ids.make(4000 + seed * 10 + 4), employer: 'Delta Co', employerKey: 'delta-co',
      title: 'Help Desk', postingId: '', url: '', aliases: [],
      listId: null, number: null, selected: false, dismissed: false,
      history: [
        { source: 'notes', date: '', outcome: 'applied', confidence: '' },
        { source: 'import', date: '2026-10-01', outcome: 'closed', confidence: 'imported', was: 'applied' },
      ],
    }));
  }
  const app1 = applicationRecord('C', 'parked', {
    applicationId: ids.make(6000 + seed * 10 + 1), jobId: j3.jobId, batchId: ids.batch,
    blockers: ['history'], nextAction: 'Site said already applied',
    evidence: [
      { at: '2026-12-22T09:00:00Z', kind: 'approved', detail: 'Approved', title: j3.title, url: j3.url },
      { at: '2026-12-22T10:00:00Z', kind: 'historyWarning', detail: 'Site said already applied' },
    ],
    updatedAt: '2026-12-22T10:00:00Z',
  });
  const app2 = applicationRecord('B', 'prepared', {
    applicationId: ids.make(6000 + seed * 10 + 2), jobId: j2.jobId, batchId: ids.batch,
    blockers: [], nextAction: '',
    evidence: [{ at: '2026-12-22T09:00:00Z', kind: 'approved', detail: 'Approved', title: j2.title, url: j2.url }],
    updatedAt: '2026-12-22T09:30:00Z',
  });
  base.Jobs = jobs;
  base.Applications = [app1, app2];
  base.Replies = [];
  base.Answers = [];
  if (isV2New) {
    for (const j of base.Jobs) {
      j.historyRows = formatHistoryRows('', []);
      j.applicationStatus = j.jobId === j3.jobId ? APPLICATION_STATUS.NEEDS_REVIEW : APPLICATION_STATUS.NONE;
      j.employerHistory = NO_EMPLOYER_HISTORY;
    }
    base.ApplicationHistory = [];
  }
  const version = isV2New ? 2 : 1;
  const tabNames = isV2New ? ALL_TAB_NAMES : TAB_NAMES;
  const tabs = tabNames.map((title, idx) => {
    const rows = sheetValues(title, base[title] ?? [], { version, includeOldHistory: !isV2New });
    let columnCount = Math.max(26, rows[0].length);
    if (title === 'Jobs' && kind === 'narrowGrid') {
      columnCount = rows[0].length;
    }
    if (title === 'Jobs' && kind === 'userColumns') {
      rows[0].push('My Notes');
      for (let r = 1; r < rows.length; r += 1) {
        rows[r].push(`note-for-${r}`);
        rows[r].push(`unheaded-${r}`); // person's cell WITHOUT a heading!
      }
      columnCount = Math.max(26, rows[0].length + 2);
    }
    return { sheetId: idx + 10, title, rowCount: Math.max(50, rows.length + 10), columnCount, rows };
  });
  return { tabs, isV2New, jobs, app1, app2 };
}

function createHarness(t, { app, kind, seed }) {
  const root = mkdtempSync(join(tmpdir(), `tapjob-migfuzz-${seed}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const lockRoot = join(root, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  mkdirSync(lockRoot, { recursive: true });
  writeFileSync(join(project, '.tapjob', 'install.json'), JSON.stringify({
    revision: 'a'.repeat(40), entries: { shared: true, 'tapjob-setup': true, 'tapjob-find': true, 'tapjob-status': true },
  }));

  const { tabs, isV2New, jobs, app1, app2 } = buildStartingSheet(kind, seed);
  let timeMs = Date.now();
  const now = () => new Date(timeMs).toISOString().replace(/\.\d+Z$/, 'Z');
  const tick = (mins) => { timeMs += mins * 60000; };
  const nowMs = () => timeMs;

  let connector;
  let sheet;
  let sessionCounter = 1;
  let claudeSessionId = `sess-${seed}-1`;
  let callSeq = 0;

  if (app === 'codex') {
    connector = createConnector({
      gmail: [{ link_id: 'g1', address: ME }],
      drive: [{ link_id: 'd1', address: ME }],
      clock: () => timeMs,
    });
    sheet = connector.add(ME, `Tapjob - Fuzz ${seed}`, { tabs });
  } else {
    connector = createClaudeConnector({ address: ME });
    sheet = connector.add(ME, `Tapjob - Fuzz ${seed}`, { tabs });
  }

  const binding = {
    bindingVersion: 1, mailbox: ME, profileId: ids.profile, sheetId: sheet.id,
    deviceId: ids.device, writerEpoch: 1, active: true, resumeFile: join(root, 'resume.pdf'), installedRevision: 'a'.repeat(40),
  };
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify(binding));

  const tab = (title) => sheet.tabs.find((x) => x.title === title);
  const colOf = (title, header) => tab(title)?.rows?.[0]?.indexOf(header) ?? -1;
  const rowById = (title, idHeader, idVal) => {
    const tb = tab(title);
    if (!tb) return null;
    const c = tb.rows[0].indexOf(idHeader);
    return tb.rows.find((r, i) => i > 0 && r[c] === idVal) ?? null;
  };

  const stamped = new Map();
  const syncReadTimes = (proj) => {
    const dir = join(proj, '.tapjob', 'reads');
    if (!existsSync(dir)) return;
    const d = new Date(timeMs);
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      try {
        const cur = statSync(p).mtimeMs;
        if (stamped.get(p) !== cur) {
          utimesSync(p, d, d);
          stamped.set(p, statSync(p).mtimeMs);
        }
      } catch { /* ignore */ }
    }
  };

  const readCodex = () => {
    const link_id = 'd1';
    const meta = connector.call('google_drive_get_file_metadata', { link_id, fileId: sheet.id });
    const titleQ = `name = '${meta.title.replace(/[\\']/g, '\\$&')}'`;
    const search = (trashed) => {
      const query = `${titleQ} and trashed = ${trashed}`;
      const res = connector.call('google_drive_search', { link_id, query });
      return { query, pages: [{ pageToken: null, files: res.files, nextPageToken: res.nextPageToken ?? null }] };
    };
    const file = { ...meta, searches: { active: search(false), trashed: search(true) } };
    const before = connector.call('google_drive_get_spreadsheet_metadata', { link_id, spreadsheetId: sheet.id }).sheets;
    const tabNames = before.map((s) => s.properties.title);
    const tabIds = Object.fromEntries(before.map((s) => [s.properties.title, s.properties.sheetId]));
    const tabColumns = Object.fromEntries(before.map((s) => [s.properties.title, s.properties.gridProperties.columnCount]));
    const wanted = tabNames.filter((n) => ALL_TAB_NAMES.includes(n));
    const ranges = wanted.map((name) => {
      const s = before.find((x) => x.properties.title === name);
      return `'${name}'!A1:${colLetter(s.properties.gridProperties.columnCount)}${s.properties.gridProperties.rowCount}`;
    });
    const { valueRanges } = connector.call('google_drive_get_spreadsheet_ranges', {
      link_id, spreadsheetId: sheet.id, ranges, valueRenderOption: 'UNFORMATTED_VALUE',
    });
    const after = connector.call('google_drive_get_spreadsheet_metadata', { link_id, spreadsheetId: sheet.id }).sheets;
    const tabsObj = Object.fromEntries(wanted.map((name, i) => {
      const b = before.find((x) => x.properties.title === name).properties.gridProperties.rowCount;
      const a = after.find((x) => x.properties.title === name).properties.gridProperties.rowCount;
      return [name, { pages: [{ startRow: 1, count: b, values: valueRanges[i].values, more: false, grid: { before: b, after: a } }] }];
    }));
    return { file, tabNames, allTabNames: tabNames, tabIds, tabColumns, tabs: tabsObj };
  };

  const readClaude = () => {
    const hooks = { project, now: now(), lockRoot };
    const evBase = (tool_name, tool_input) => ({
      session_id: claudeSessionId, transcript_path: join(root, 'claude', `${claudeSessionId}.jsonl`),
      cwd: project, tool_name, tool_input, tool_use_id: `tu_${callSeq += 1}`,
    });
    for (const tool of FILE_READS) {
      const inp = tool.endsWith('get_file_metadata') ? { fileId: sheet.id, includeRichMetadata: true } : { fileId: sheet.id };
      const ev = evBase(tool, inp);
      askFile({ ...ev, hook_event_name: 'PreToolUse' }, hooks);
      const ans = connector.call(tool.replace(/^.*__/, ''), inp);
      keepFile({ ...ev, hook_event_name: 'PostToolUse', tool_response: ans }, hooks);
    }
    syncReadTimes(project);
    const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
    const readEv = evBase(SHEETS_READ, req);
    fillRead({ ...readEv, hook_event_name: 'PreToolUse' }, hooks);
    const ans = connector.call('get_spreadsheet', req);
    const out = keepRead({ ...readEv, hook_event_name: 'PostToolUse', tool_response: ans }, hooks);
    assert.ok(out?.hookSpecificOutput?.updatedMCPToolOutput?.startsWith('Kept'), out?.hookSpecificOutput?.updatedMCPToolOutput);
    syncReadTimes(project);
    return { file: 'latest', read: 'latest' };
  };

  const toCodexRequests = (ops) => {
    const meta = connector.call('google_drive_get_spreadsheet_metadata', { link_id: 'd1', spreadsheetId: sheet.id }).sheets;
    const idOf = new Map(meta.map((s) => [s.properties.title, s.properties.sheetId]));
    const colsOf = new Map(meta.map((s) => [s.properties.title, s.properties.gridProperties.columnCount]));
    const rowsIn = (list) => list.map((r) => ({ values: r.map(typed) }));
    return ops.flatMap((op) => {
      if (op.op === 'addTab') {
        idOf.set(op.tab, op.tabId);
        colsOf.set(op.tab, 26);
        return [{ addSheet: { properties: { title: op.tab, sheetId: op.tabId } } }];
      }
      if (op.op === 'writeHeader') {
        return [{ updateCells: { start: { sheetId: idOf.get(op.tab), rowIndex: 0, columnIndex: 0 }, rows: rowsIn([op.header]), fields: 'userEnteredValue' } }];
      }
      if (op.op === 'insertColumns') {
        const sid = idOf.get(op.tab);
        const w = colsOf.get(op.tab);
        colsOf.set(op.tab, w + op.count);
        if (op.index >= w) return [{ appendDimension: { sheetId: sid, dimension: 'COLUMNS', length: op.count } }];
        return [{ insertDimension: { range: { sheetId: sid, dimension: 'COLUMNS', startIndex: op.index, endIndex: op.index + op.count }, inheritFromBefore: false } }];
      }
      if (op.op === 'appendRows') {
        return [{ appendCells: { sheetId: idOf.get(op.tab), rows: rowsIn(op.rows), fields: 'userEnteredValue' } }];
      }
      if (op.op === 'updateCells') {
        return op.cells.map((c) => ({
          updateCells: { start: { sheetId: idOf.get(c.tab), rowIndex: c.row - 1, columnIndex: c.column }, rows: rowsIn([[c.value]]), fields: 'userEnteredValue' },
        }));
      }
      throw new Error(`Unknown op ${op.op}`);
    });
  };

  const runStep = ({ action = 'migrate', runId, confirmed = true, oldRunStopped = false, deviceOverride } = {}) => {
    if (deviceOverride) {
      const altProject = join(root, `alt-${callSeq += 1}`);
      mkdirSync(join(altProject, '.tapjob'), { recursive: true });
      writeFileSync(join(altProject, '.tapjob', 'install.json'), JSON.stringify({ revision: 'a'.repeat(40), entries: { shared: true, 'tapjob-setup': true } }));
      writeFileSync(join(altProject, '.tapjob', 'binding.json'), JSON.stringify({ ...binding, ...deviceOverride }));
      if (app === 'codex') {
        const data = readCodex();
        return {
          result: planMigration({
            project: altProject, action, runId, confirmed, oldRunStopped,
            capabilities: MIGRATE_CAPABILITIES, interpretsInput: false, accounts: [ME], ...data,
          }, { lockRoot, now: now() }),
        };
      }
      const altSession = `alt-sess-${callSeq}`;
      const altLockRoot = join(altProject, 'locks');
      mkdirSync(altLockRoot, { recursive: true });
      const hooks = { project: altProject, now: now(), lockRoot: altLockRoot };
      const evBase = (tool_name, tool_input) => ({
        session_id: altSession, transcript_path: join(root, 'claude', `${altSession}.jsonl`),
        cwd: altProject, tool_name, tool_input, tool_use_id: `tu_${callSeq += 1}`,
      });
      for (const tool of FILE_READS) {
        const inp = tool.endsWith('get_file_metadata') ? { fileId: sheet.id, includeRichMetadata: true } : { fileId: sheet.id };
        const ev = evBase(tool, inp);
        askFile({ ...ev, hook_event_name: 'PreToolUse' }, hooks);
        const ans = connector.call(tool.replace(/^.*__/, ''), inp);
        keepFile({ ...ev, hook_event_name: 'PostToolUse', tool_response: ans }, hooks);
      }
      syncReadTimes(altProject);
      const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
      const readEv = evBase(SHEETS_READ, req);
      fillRead({ ...readEv, hook_event_name: 'PreToolUse' }, hooks);
      const ans = connector.call('get_spreadsheet', req);
      keepRead({ ...readEv, hook_event_name: 'PostToolUse', tool_response: ans }, hooks);
      syncReadTimes(altProject);
      return {
        result: planMigration({
          project: altProject, action, runId, confirmed, oldRunStopped,
          capabilities: MIGRATE_CAPABILITIES.filter((c) => c !== 'accountMetadata'), interpretsInput: false, file: 'latest', read: 'latest',
        }, { lockRoot: altLockRoot, session: altSession, now: now() }),
      };
    }
    if (app === 'codex') {
      const data = readCodex();
      const result = planMigration({
        project, action, runId, confirmed, oldRunStopped,
        capabilities: MIGRATE_CAPABILITIES, interpretsInput: false, accounts: [ME], ...data,
      }, { lockRoot, now: now() });
      return { result };
    }
    const data = readClaude();
    let taken;
    const rawResult = planMigration({
      project, action, runId, confirmed, oldRunStopped,
      capabilities: MIGRATE_CAPABILITIES.filter((c) => c !== 'accountMetadata'), interpretsInput: false, ...data,
    }, { lockRoot, session: claudeSessionId, now: now(), onRead: (tRead) => { taken = tRead; } });
    assert.ok(!JSON.stringify(rawResult).includes(SAVE_AGAIN_REQUEST), `R1 violation: ${JSON.stringify(rawResult)}`);
    const { ops, ...rest } = rawResult;
    const shown = taken && ops
      ? keepSave(rest, { ops }, { session: claudeSessionId, project, taken, step: action, noRepeat: true, now: now(), lockRoot })
      : rawResult;
    syncReadTimes(project);
    return { result: rawResult, shown, ops };
  };

  const classifyOps = (ops) => {
    const profTab = tab('Profile');
    const kCol = profTab.rows[0].indexOf('key');
    const vCol = profTab.rows[0].indexOf('value');
    const verRowNum = profTab.rows.findIndex((r, i) => i > 0 && r[kCol] === 'schemaVersion') + 1;
    const versionCells = ops.flatMap((op) => (op.op === 'updateCells'
      ? op.cells.filter((c) => c.tab === 'Profile' && c.row === verRowNum && (c.header === 'value' || c.column === vCol))
      : []));
    if (versionCells.length) return `version:${versionCells[0].value}`;
    if (ops.some((op) => op.op === 'updateCells' && op.cells.some((c) => c.tab === 'Jobs' && c.header === 'historyRows'))) return 'list';
    if (ops.some((op) => op.op === 'updateCells' && op.cells.some((c) => c.tab === 'Jobs' && ['applicationStatus', 'employerHistory'].includes(c.header)))) return 'text';
    if (ops.some((op) => op.op === 'updateCells' && op.cells.some((c) => c.tab === 'Profile' && c.header === 'value' && c.value === ''))) return 'lock:release';
    return ops[0].op;
  };

  const applyOps = (stepOut, { mode = 'full', delayedQueue = null } = {}) => {
    const { result } = stepOut;
    if (result.step !== 'do') return null;
    // Point 1 invariant: update/rollback NEVER writes to Applications!
    assert.ok(!result.ops.some((op) => (op.op === 'updateCells' && op.cells.some((c) => c.tab === 'Applications')) || (op.op === 'appendRows' && op.tab === 'Applications')),
      'Point 1: migrate/rollback must NEVER write to Applications');
    const saveKind = classifyOps(result.ops);
    if (saveKind.startsWith('version:')) {
      assert.equal(result.ops.length, 1, 'schemaVersion op must be alone');
      assert.equal(result.ops[0].op, 'updateCells');
      assert.equal(result.ops[0].cells.length, 1, 'schemaVersion cell must be written alone');
    }
    if (result.ops.some((op) => op.op === 'insertColumns')) {
      assert.equal(result.ops[0].op, 'addTab', 'R3: insertColumns must only appear in atomic call starting with addTab');
    }
    if (mode === 'drop') return saveKind;
    if (app === 'codex') {
      const reqs = toCodexRequests(result.ops);
      const send = () => {
        if (!reqs.length) return;
        connector.call('google_drive_batch_update_spreadsheet', { link_id: 'd1', spreadsheetId: sheet.id, requests: reqs });
      };
      if (mode === 'delay' && delayedQueue) {
        delayedQueue.push({ sentAt: timeMs, kind: saveKind, run: send });
        return saveKind;
      }
      send();
      return saveKind;
    }
    const hooks = { project, now: now(), lockRoot };
    const ev = {
      session_id: claudeSessionId, transcript_path: join(root, 'claude', `${claudeSessionId}.jsonl`),
      cwd: project, hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE,
      tool_input: { spreadsheetId: sheet.id, requests: [SAVE_REQUEST] }, tool_use_id: `tu_${callSeq += 1}`,
    };
    const filled = fillWrite(ev, hooks)?.hookSpecificOutput;
    assert.ok(filled?.updatedInput, filled?.permissionDecisionReason);
    if (mode === 'delay' && delayedQueue) {
      const captured = structuredClone(filled.updatedInput);
      delayedQueue.push({ sentAt: timeMs, kind: saveKind, run: () => connector.call('update_spreadsheet', captured) });
      endWrite({ ...ev, hook_event_name: 'PostToolUseFailure', error: 'HTTP 504 timeout' }, hooks);
      syncReadTimes(project);
      return saveKind;
    }
    const resp = connector.call('update_spreadsheet', filled.updatedInput);
    endWrite({ ...ev, hook_event_name: mode === 'lostAnswer' ? 'PostToolUseFailure' : 'PostToolUse', ...(mode === 'lostAnswer' ? { error: 'network timeout' } : { tool_response: resp }) }, hooks);
    syncReadTimes(project);
    return saveKind;
  };

  const rawSnapshot = () => ({
    tabs: Object.fromEntries(sheet.tabs.filter((tb) => ALL_TAB_NAMES.includes(tb.title)).map((tb) => [tb.title, wholeTab(tb.rows.map((r) => [...r]))])),
  });

  const currentVersion = () => {
    const p = tab('Profile');
    const k = p.rows[0].indexOf('key');
    const v = p.rows[0].indexOf('value');
    return p.rows.find((r, i) => i > 0 && r[k] === 'schemaVersion')?.[v];
  };

  const newSession = () => {
    sessionCounter += 1;
    claudeSessionId = `sess-${seed}-${sessionCounter}`;
  };

  return {
    root, project, lockRoot, sheet, connector, binding, isV2New, jobs, app1, app2,
    now, nowMs, tick, tab, colOf, rowById, runStep, applyOps, classifyOps, rawSnapshot, currentVersion, newSession, readCodex,
  };
}

test('seeded random test over all migration, rollback, warning, hand-edit, and delayed-save moves across both apps', (t) => {
  const KINDS = ['simple', 'userColumns', 'narrowGrid', 'multiEmployer', 'oddConfidence', 'brandNewV2'];
  const HAND_EDITS = ['textInReadable', 'deleteMiddleRow', 'blankHistoryRows', 'addUserCol', 'insertFirstCol', 'reservedHeading'];
  const seenKinds = new Set();
  const seenApps = new Set();
  const seenHandEdits = new Set();
  const counts = {
    fullCycle: 0,
    lateOne: 0,
    lateTwo: 0,
    lateTextSave: 0,
    lateListSave: 0,
    lateLockRelease: 0,
    halfSavedWarning: 0,
    v1WarningSettled: 0,
    localAttempt: 0,
    sameThreadRepeat: 0,
    anotherSession: 0,
    sessionChangeAtWait: 0,
    postStopWork: 0,
    postDoneWork: 0,
  };
  const SEEDS = 36;

  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const rng = makeRng(30000 + seed);
    const kind = KINDS[(seed - 1) % KINDS.length];
    const app = seed % 2 === 1 ? 'codex' : 'claude';
    const plannedEdit = HAND_EDITS[((seed - 1) + Math.floor((seed - 1) / KINDS.length)) % HAND_EDITS.length];
    // Seeds 1-10 focus on full migrate -> rollback -> migrate cycles + late 1/text/list saves;
    // Seeds 11-16 focus on warnings (half-saved v2 + v1 cleared); Seeds 17-36 exercise all random/hand-edit mixes!
    const cycleFocus = seed <= 10 && kind !== 'brandNewV2';
    const warningFocus = seed >= 11 && seed <= 16 && kind !== 'brandNewV2';
    seenKinds.add(kind);
    seenApps.add(app);

    const h = createHarness(t, { app, kind, seed });
    const delayed = [];
    const oracle = {
      heldJobIds: new Set(h.isV2New ? [h.jobs[2].jobId] : [h.jobs[0].jobId, h.jobs[1].jobId, h.jobs[2].jobId]),
      heldEmployers: new Set(kind === 'multiEmployer' ? ['alpha-works'] : []),
      warningClearedOnV1: false,
      halfSavedWarningJobId: null,
      v2NewEvent: false,
      userCells: [],
      unheadedUserCells: [],
      minHistoryRows: 0,
      didHandEdit: false,
      cycleStage: 0, // 0=start, 1=v2, 2=rolled back to v1, 3=migrated to v2 again
    };
    if (kind === 'userColumns') {
      const jTab = h.tab('Jobs');
      const noteCol = jTab.rows[0].indexOf('My Notes');
      const idCol = jTab.rows[0].indexOf('jobId');
      for (let r = 1; r < jTab.rows.length; r += 1) {
        oracle.userCells.push({ jobId: jTab.rows[r][idCol], header: 'My Notes', value: jTab.rows[r][noteCol] });
        // Track the person's cell WITHOUT a heading right next to `My Notes` (brought back from 67c67e5!)
        oracle.unheadedUserCells.push({ jobId: jTab.rows[r][idCol], afterHeader: 'My Notes', offset: 1, value: jTab.rows[r][noteCol + 1] });
      }
    }

    const flushValidDelayed = (maxCount = 1) => {
      let delivered = 0;
      while (delayed.length && delivered < maxCount) {
        const item = delayed.shift();
        if (h.nowMs() - item.sentAt > 10 * 60000) continue;
        try {
          item.run();
          if (item.kind === 'version:1') counts.lateOne += 1;
          else if (item.kind === 'version:2') counts.lateTwo += 1;
          else if (item.kind === 'text') counts.lateTextSave += 1;
          else if (item.kind === 'list') counts.lateListSave += 1;
          else if (item.kind === 'lock:release') counts.lateLockRelease += 1;
        } catch { /* atomic rejection */ }
        delivered += 1;
      }
      return delivered;
    };

    const assertInvariants = (where) => {
      const ver = h.currentVersion();
      assert.ok(['1', '2', '2-to-1'].includes(ver), `seed=${seed} ${where}: bad version ${ver}`);

      // Every headed user cell MUST NEVER change!
      for (const uc of oracle.userCells) {
        const jTab = h.tab('Jobs');
        const col = uc.header ? jTab.rows[0].indexOf(uc.header) : uc.col;
        const row = h.rowById('Jobs', 'jobId', uc.jobId);
        assert.ok(col >= 0 && row, `seed=${seed} ${where}: user cell missing (${uc.header ?? uc.col})`);
        assert.equal(row[col], uc.value, `seed=${seed} ${where}: person's headed cell changed!`);
      }
      // Every UNHEADED user cell MUST NEVER change (brought back from 67c67e5)!
      for (const uu of oracle.unheadedUserCells) {
        const jTab = h.tab('Jobs');
        const anchor = jTab.rows[0].indexOf(uu.afterHeader);
        const row = h.rowById('Jobs', 'jobId', uu.jobId);
        assert.ok(anchor >= 0 && row, `seed=${seed} ${where}: unheaded user cell anchor missing`);
        // Each migration's atomic Step 3 inserts 3 columns right after the last headed column;
        // count inserted triplets (including any renamed earlier ones if R4 ran).
        const hasInserted = jTab.rows[0].includes('applicationStatus') && jTab.rows[0].includes('employerHistory') && jTab.rows[0].includes('historyRows');
        const renamedTriplets = jTab.rows[0].filter((hName) => /^Old_applicationStatus_/.test(String(hName))).length;
        const col = anchor + uu.offset + (hasInserted ? 3 : 0) + renamedTriplets * 3;
        assert.equal(row[col], uu.value, `seed=${seed} ${where}: person's unheaded cell changed!`);
      }

      // Minimum ApplicationHistory row count check (brought back from 67c67e5): rows are never lost!
      const hTab = h.tab(APPLICATION_HISTORY_TAB);
      if (hTab && oracle.minHistoryRows > 0) {
        assert.ok(hTab.rows.length - 1 >= oracle.minHistoryRows, `seed=${seed} ${where}: history rows shrank below ${oracle.minHistoryRows}`);
      }

      const snap = h.rawSnapshot();
      if (ver === '2-to-1') {
        assert.throws(() => loadStore(snap), (e) => e.code === 'SCHEMA_VERSION', `seed=${seed} ${where}: 2-to-1 must fail loadStore`);
        const file = app === 'codex'
          ? h.readCodex().file
          : { id: h.sheet.id, title: h.sheet.title, owner: ME, trashed: false, visibility: 'private', permissions: [{ emailAddress: ME, role: 'owner' }] };
        assert.equal(find('check', { root: h.project, binding: h.binding, accounts: [ME], file, tabs: snap.tabs, now: h.now() }, { lockRoot: h.lockRoot }).ok, false);
        assert.equal(statusScreen({ root: h.project, binding: h.binding, accounts: [ME], file, tabs: snap.tabs, now: h.now() }, { lockRoot: h.lockRoot }).blocked, true);
        return;
      }

      const store = loadStore(snap);
      assert.equal(store.profile.schemaVersion, ver === '2' ? 2 : 1, `seed=${seed} ${where}`);
      if (ver === '2' && !h.isV2New) {
        oracle.minHistoryRows = Math.max(oracle.minHistoryRows, store.applicationHistory.length);
      }

      for (const jid of oracle.heldJobIds) {
        const job = store.jobs.find((j) => j.jobId === jid);
        assert.ok(job, `seed=${seed} ${where}: held job ${jid} missing`);
        const appRows = store.applications.filter((a) => a.jobId === jid);
        const isHeld = Boolean(
          priorAttempt(store, job)
          || openHistory(job)
          || toldApplied(store, job).length > 0
          || appRows.some((a) => hasOpenSiteWarning(a, { version: store.profile.schemaVersion }) || rulesOut(store, a, h.now()))
          || (ver === '2' && store.historyIntegrity?.get(jid)?.whole === false),
        );
        assert.equal(isHeld, true, `seed=${seed} ${where}: job ${jid} became free!`);
      }

      for (const empKey of oracle.heldEmployers) {
        const peer = store.jobs.find((j) => j.employerKey === empKey && j.jobId !== h.jobs[0].jobId);
        if (peer) {
          assert.equal(employerReservation(store, peer, { now: h.now() }).reserved, true, `seed=${seed} ${where}: employer ${empKey} became unreserved!`);
        }
      }

      if (oracle.halfSavedWarningJobId) {
        assert.equal(ver, '2', `seed=${seed} ${where}: Sheet with half-saved site warning must NEVER roll back to v1!`);
      }

      // Point 1: a warning whose blocker was cleared on v1 reopens on v2 and holds the job!
      if (oracle.warningClearedOnV1 && ver === '2') {
        const appC = store.applications.find((a) => a.applicationId === h.app1.applicationId);
        assert.equal(hasOpenSiteWarning(appC, { version: 2 }), true, `seed=${seed} ${where}: v1-cleared explicit warning must stay open on v2`);
        assert.equal(rulesOut(store, appC, h.now()), true);
      }
    };

    // Point 8: After `done`, perform ordinary work of the current version (new application, site warning,
    // or attempt), update readable texts as ordinary v2 steps do, then deliver any delayed save still within
    // 10 minutes of when it was sent, and assert: NO job is held less AND NO text says less than the records!
    const doPostDoneWorkAndLateDelivery = (vNow, tag) => {
      let checkedTextJobIds = [];
      if (vNow === '2') {
        const snap = h.rawSnapshot();
        const st = loadStore(snap);
        const target = st.jobs.find((j) => j.jobId === h.jobs[1].jobId) ?? st.jobs[0];
        const jTab = h.tab('Jobs');
        const hTab = h.tab(APPLICATION_HISTORY_TAB);
        if (target && jTab && hTab && st.historyIntegrity?.get(target.jobId)?.whole) {
          const workKind = seed % 3; // 0: new confirmed application, 1: site warning, 2: attempt
          if (workKind === 0) {
            const planned = planHistoryChange(st, target, {
              kind: 'evidence',
              entries: [{ source: 'mail', date: '2026-12-27', outcome: 'applied', confidence: 'confirmed' }],
            }, { now: h.now() });
            const s0 = planned.ok ? planned.saves?.[0] : null;
            if (s0?.rows?.length) {
              for (const row of s0.rows) {
                hTab.rows.push(encodeRecord(APPLICATION_HISTORY_TAB, row, hTab.rows[0], { version: 2 }));
              }
              const jRow = h.rowById('Jobs', 'jobId', target.jobId);
              const hRowsCol = h.colOf('Jobs', 'historyRows');
              if (jRow && hRowsCol >= 0 && s0.jobUpdate?.historyRows) jRow[hRowsCol] = s0.jobUpdate.historyRows;
              oracle.heldJobIds.add(target.jobId);
              oracle.v2NewEvent = true;
              checkedTextJobIds.push(target.jobId);
            }
          } else if (workKind === 1) {
            // Complete site warning on app2 (or app1)
            const aRow = h.rowById('Applications', 'applicationId', h.app2.applicationId) ?? h.rowById('Applications', 'applicationId', h.app1.applicationId);
            if (aRow) {
              const eCol = h.colOf('Applications', 'evidence');
              const bCol = h.colOf('Applications', 'blockers');
              const ev = aRow[eCol] ? JSON.parse(aRow[eCol]) : [];
              ev.push({ at: h.now(), kind: 'historyWarning', detail: `Post-done site warning ${seed}` });
              aRow[eCol] = JSON.stringify(ev);
              const blk = aRow[bCol] ? JSON.parse(aRow[bCol]) : [];
              if (!blk.includes('history')) blk.push('history');
              aRow[bCol] = JSON.stringify(blk);
              const jid = aRow[h.colOf('Applications', 'jobId')];
              oracle.heldJobIds.add(jid);
              checkedTextJobIds.push(jid);
            }
          } else {
            // Recorded submitted attempt on app2
            const aRow = h.rowById('Applications', 'applicationId', h.app2.applicationId);
            if (aRow) {
              aRow[h.colOf('Applications', 'state')] = 'submitted';
              const jid = aRow[h.colOf('Applications', 'jobId')];
              oracle.heldJobIds.add(jid);
              checkedTextJobIds.push(jid);
            }
          }
          const stAfter = loadStore(h.rawSnapshot());
          const texts = readableTextsForStore(stAfter);
          const asCol = h.colOf('Jobs', 'applicationStatus');
          const ehCol = h.colOf('Jobs', 'employerHistory');
          for (const j of stAfter.jobs) {
            const rj = h.rowById('Jobs', 'jobId', j.jobId);
            if (rj && asCol >= 0) rj[asCol] = texts.get(j.jobId).applicationStatus;
            if (rj && ehCol >= 0) rj[ehCol] = texts.get(j.jobId).employerHistory;
          }
          counts.postDoneWork += 1;
        }
      } else if (vNow === '1') {
        const jRow = h.rowById('Jobs', 'jobId', h.jobs[1].jobId);
        const hCol = h.colOf('Jobs', 'history');
        if (jRow && hCol >= 0) {
          const cur = jRow[hCol] ? JSON.parse(jRow[hCol]) : [];
          jRow[hCol] = JSON.stringify([...cur, { source: 'mail', date: '2026-12-27', outcome: 'applied', confidence: 'confirmed' }]);
          oracle.heldJobIds.add(h.jobs[1].jobId);
          counts.postDoneWork += 1;
        }
      }
      // Deliver EVERY delayed save still within 10 minutes of when it was sent!
      flushValidDelayed(delayed.length);
      assertInvariants(tag);
      if (h.currentVersion() === '2' && checkedTextJobIds.length) {
        const stCheck = loadStore(h.rawSnapshot());
        const expectedTexts = readableTextsForStore(stCheck);
        for (const jid of checkedTextJobIds) {
          const job = stCheck.jobs.find((j) => j.jobId === jid);
          const want = expectedTexts.get(jid);
          if (job && want && want.applicationStatus !== APPLICATION_STATUS.NONE) {
            assert.notEqual(job.applicationStatus, APPLICATION_STATUS.NONE,
              `seed=${seed} ${tag}: job ${jid} text understated as "${APPLICATION_STATUS.NONE}" after late delivery!`);
          }
          if (job && want && want.employerHistory !== NO_EMPLOYER_HISTORY) {
            assert.notEqual(job.employerHistory, NO_EMPLOYER_HISTORY,
              `seed=${seed} ${tag}: job ${jid} employerHistory understated as "${NO_EMPLOYER_HISTORY}" after late delivery!`);
          }
        }
      }
    };

    const tryHandEdit = () => {
      if (oracle.didHandEdit) return false;
      const ver = h.currentVersion();
      const jTab = h.tab('Jobs');
      if (plannedEdit === 'textInReadable' && ver === '1' && jTab.rows[0].includes('applicationStatus')) {
        jTab.rows[1][jTab.rows[0].indexOf('applicationStatus')] = `Typed note ${seed}`;
        oracle.didHandEdit = true;
        seenHandEdits.add(plannedEdit);
        return true;
      }
      if (plannedEdit === 'deleteMiddleRow' && ver === '1') {
        const hTab = h.tab(APPLICATION_HISTORY_TAB);
        if (hTab && hTab.rows.length > 3) {
          hTab.rows.splice(1, 1);
          oracle.minHistoryRows = Math.max(0, oracle.minHistoryRows - 1);
          oracle.didHandEdit = true;
          seenHandEdits.add(plannedEdit);
          return true;
        }
      }
      if (plannedEdit === 'blankHistoryRows' && ver === '2' && jTab.rows[0].includes('historyRows')) {
        jTab.rows[1][jTab.rows[0].indexOf('historyRows')] = '';
        oracle.didHandEdit = true;
        seenHandEdits.add(plannedEdit);
        return true;
      }
      if (plannedEdit === 'addUserCol' && ver === '1' && !jTab.rows[0].includes('historyRows') && kind !== 'userColumns') {
        const colIdx = jTab.rows[0].length;
        jTab.columnCount = Math.max(jTab.columnCount, colIdx + 4);
        jTab.rows[0].push('Added Notes');
        const idCol = jTab.rows[0].indexOf('jobId');
        for (let r = 1; r < jTab.rows.length; r += 1) {
          while (jTab.rows[r].length < colIdx) jTab.rows[r].push('');
          const val = `extra-user-${seed}-${r}`;
          jTab.rows[r][colIdx] = val;
          oracle.userCells.push({ jobId: jTab.rows[r][idCol], header: 'Added Notes', value: val });
        }
        oracle.didHandEdit = true;
        seenHandEdits.add(plannedEdit);
        return true;
      }
      if (plannedEdit === 'insertFirstCol' && delayed.length === 0 && h.tab('Profile').rows[0][0] !== '') {
        for (const name of ['Profile', 'Jobs', 'Applications', APPLICATION_HISTORY_TAB]) {
          const tb = h.tab(name);
          if (!tb) continue;
          tb.columnCount += 1;
          for (const r of tb.rows) r.unshift('');
        }
        oracle.didHandEdit = true;
        seenHandEdits.add(plannedEdit);
        return true;
      }
      if (plannedEdit === 'reservedHeading' && ver === '1' && !h.tab(APPLICATION_HISTORY_TAB) && !jTab.rows[0].includes('historyRows') && kind !== 'userColumns') {
        const plannedIdx = jTab.rows[0].length;
        jTab.columnCount = Math.max(jTab.columnCount, plannedIdx + 1);
        jTab.rows[0][plannedIdx] = 'historyRows';
        while (jTab.rows[1].length <= plannedIdx) jTab.rows[1].push('');
        const sentinel = `KEEP-USER-${seed}`;
        jTab.rows[1][plannedIdx] = sentinel;
        oracle.userCells.push({ jobId: jTab.rows[1][jTab.rows[0].indexOf('jobId')], col: plannedIdx, value: sentinel });
        oracle.didHandEdit = true;
        seenHandEdits.add(plannedEdit);
        return true;
      }
      return false;
    };

    let runId;
    let action = 'migrate';
    const maxSteps = cycleFocus ? 48 : 26;
    for (let step = 0; step < maxSteps; step += 1) {
      assertInvariants(`before-${step}`);
      const roll = rng();

      if (!cycleFocus && roll < 0.05) {
        const snapBefore = JSON.stringify(h.sheet.tabs);
        const alt = h.runStep({ action, deviceOverride: rng() < 0.5 ? { deviceId: OTHER_DEVICE } : { writerEpoch: 99 } });
        assert.equal(alt.result.step, 'blocked');
        assert.equal(JSON.stringify(h.sheet.tabs), snapBefore);
        continue;
      }

      if (delayed.length && (roll < 0.25 || (cycleFocus && delayed.some((d) => ['version:1', 'text', 'list'].includes(d.kind))))) {
        flushValidDelayed(1);
        h.tick(1);
        continue;
      }

      if (!cycleFocus && !oracle.didHandEdit && roll < 0.30) {
        if (tryHandEdit()) {
          h.tick(1);
          continue;
        }
      }

      if (!cycleFocus && roll < 0.36 && h.currentVersion() === '1') {
        claimProof(h.project, h.app2.applicationId, { applicationId: h.app2.applicationId, attemptId: ids.make(7500 + seed), startedAt: h.now() });
        h.tick(4);
        let blocked = h.runStep({ action: 'migrate', confirmed: true });
        if (blocked.result.step === 'need') blocked = h.runStep({ action: 'migrate', confirmed: true });
        assert.equal(blocked.result.step, 'blocked');
        assert.match(blocked.result.screen, /attempt is still open|save of version 1/i);
        if (/attempt is still open/i.test(blocked.result.screen)) counts.localAttempt += 1;
        rmSync(join(h.project, 'proof'), { recursive: true, force: true });
        h.tick(1);
        continue;
      }

      if (!cycleFocus && roll < 0.44 && h.currentVersion() === '1' && !delayed.some((d) => d.kind === 'v1')) {
        if (!oracle.warningClearedOnV1 && (warningFocus || rng() < 0.35) && !h.isV2New) {
          const aRow = h.rowById('Applications', 'applicationId', h.app1.applicationId);
          const bCol = h.colOf('Applications', 'blockers');
          const sCol = h.colOf('Applications', 'state');
          if (aRow && bCol >= 0) {
            aRow[bCol] = '[]';
            aRow[sCol] = 'queued';
            oracle.warningClearedOnV1 = true;
            oracle.heldJobIds.delete(h.jobs[2].jobId);
            counts.v1WarningSettled += 1;
          }
        } else {
          const hCol = h.colOf('Jobs', 'history');
          const row = h.rowById('Jobs', 'jobId', h.jobs[1].jobId);
          if (hCol >= 0 && row) {
            const cur = row[hCol] ? JSON.parse(row[hCol]) : [];
            const nextHist = rng() < 0.5
              ? [...cur, { source: 'mail', date: '2026-12-25', outcome: 'applied', confidence: 'confirmed' }]
              : settleHistory(cur, { outcome: 'closed', date: '2026-12-25' }, h.now());
            const doV1 = () => { row[hCol] = JSON.stringify(nextHist); };
            if (rng() < 0.3) delayed.push({ sentAt: h.nowMs(), kind: 'v1', run: doV1 });
            else doV1();
            oracle.heldJobIds.add(h.jobs[1].jobId);
          }
        }
        h.tick(2);
        continue;
      }

      if (h.currentVersion() === '2' && !oracle.v2NewEvent && !oracle.halfSavedWarningJobId && (warningFocus || (!cycleFocus && roll < 0.50))) {
        const st = loadStore(h.rawSnapshot());
        const ownPath = join(h.project, '.tapjob', 'migration.json');
        const ownNow = existsSync(ownPath) ? JSON.parse(readFileSync(ownPath, 'utf8')) : null;
        if (!st.profile.lock && ownNow?.state === 'done' && !ownNow?.rollback?.restoringTwo) {
          const appObj = st.applications.find((a) => a.applicationId === h.app2.applicationId);
          if ((warningFocus || rng() < 0.55) && appObj && !appObj.blockers.includes('history')) {
            const aRow = h.rowById('Applications', 'applicationId', h.app2.applicationId);
            const evCol = h.colOf('Applications', 'evidence');
            aRow[evCol] = JSON.stringify(appendSiteWarning(appObj, { at: h.now(), detail: 'Half-saved warning' }));
            oracle.halfSavedWarningJobId = h.jobs[1].jobId;
            oracle.heldJobIds.add(h.jobs[1].jobId);
            counts.halfSavedWarning += 1;
            h.tick(16);
            let rb = h.runStep({ action: 'rollback', confirmed: true });
            if (rb.result.step === 'ask' && rb.result.ask === 'waitQuiet') {
              h.tick((rb.result.waitMinutes ?? 15) + 1);
              rb = h.runStep({ action: 'rollback', confirmed: true });
            }
            assert.equal(rb.result.step, 'blocked', `seed=${seed}: rollback must refuse half-saved v2 warning`);
          } else {
            const target = st.jobs[0];
            const plan = planHistoryChange(st, target, {
              kind: 'evidence',
              entries: [{ source: 'mail', date: '2026-12-26', outcome: 'applied', confidence: 'confirmed' }],
            }, { now: h.now() });
            if (plan.ok && plan.saves.length === 1 && plan.saves[0].rows.length) {
              const s0 = plan.saves[0];
              const jRow = h.rowById('Jobs', 'jobId', target.jobId);
              const hTab = h.tab(APPLICATION_HISTORY_TAB);
              if (s0.jobUpdate?.historyRows) jRow[h.colOf('Jobs', 'historyRows')] = s0.jobUpdate.historyRows;
              for (const r of s0.rows) hTab.rows.push(encodeRecord(APPLICATION_HISTORY_TAB, r, hTab.rows[0], { version: 2 }));
              oracle.v2NewEvent = true;
              oracle.heldJobIds.add(target.jobId);
              h.tick(16);
              let rb = h.runStep({ action: 'rollback', confirmed: true });
              if (rb.result.step === 'ask' && rb.result.ask === 'waitQuiet') {
                h.tick((rb.result.waitMinutes ?? 15) + 1);
                rb = h.runStep({ action: 'rollback', confirmed: true });
              }
              assert.equal(rb.result.step, 'blocked', `seed=${seed}: rollback must refuse after new v2 event`);
            }
          }
          h.tick(1);
          continue;
        }
      }

      if (!cycleFocus && roll < 0.56) {
        if (rng() < 0.5) {
          h.newSession();
          runId = undefined;
          counts.anotherSession += 1;
          h.tick(16);
        } else {
          counts.sameThreadRepeat += 1;
          h.tick(1);
        }
        action = h.currentVersion() === '2-to-1' ? 'rollback' : (rng() < 0.35 && h.currentVersion() === '2' ? 'rollback' : 'migrate');
      }

      const out = h.runStep({ action, runId, confirmed: true, oldRunStopped: true });
      runId = out.result.runId ?? runId;
      if (out.result.screen && ['2', '2-to-1'].includes(h.currentVersion())) {
        assert.doesNotMatch(out.result.screen, NEVER_RENAME_RE, `seed=${seed} step=${step}: illegal rename text on v${h.currentVersion()}: ${out.result.screen}`);
      }
      if (out.result.step === 'do') {
        const opKind = h.classifyOps(out.result.ops);
        let mode;
        if (cycleFocus) {
          // Reliably exercise delayed late `1`, late `2`, late `text`, late `list`, and late `lock:release` saves!
          if ((opKind === 'version:1' && counts.lateOne < 3)
            || (opKind === 'version:2' && counts.lateTwo < 2)
            || (opKind === 'text' && counts.lateTextSave < 3)
            || (opKind === 'list' && counts.lateListSave < 3)
            || (opKind === 'lock:release' && counts.lateLockRelease < 2)) {
            mode = 'delay';
          } else {
            mode = rng() < 0.08 ? 'lostAnswer' : 'full';
          }
        } else {
          const mr = rng();
          mode = mr < 0.12 ? 'drop' : mr < 0.24 ? 'lostAnswer' : mr < 0.42 ? 'delay' : 'full';
        }
        h.applyOps(out, { mode, delayedQueue: delayed });
        h.tick(mode === 'lostAnswer' || mode === 'drop' || mode === 'delay' ? (app === 'claude' ? 4 : 1) : 1);
      } else if (out.result.step === 'need') {
        h.tick(1);
      } else if (out.result.step === 'ask' && ['waitRollback', 'waitQuiet'].includes(out.result.ask)) {
        if (rng() < 0.5) {
          // Point 5: change session during/after waits (new thread drops runId, takes over cleanly with no extra wait!)
          h.newSession();
          runId = undefined;
          counts.sessionChangeAtWait += 1;
        }
        h.tick((out.result.waitMinutes ?? 15) + 1);
      } else if (out.result.step === 'done') {
        const vNow = h.currentVersion();
        if (vNow === '2' && oracle.cycleStage === 0) oracle.cycleStage = 1;
        else if (vNow === '1' && oracle.cycleStage === 1) oracle.cycleStage = 2;
        else if (vNow === '2' && oracle.cycleStage === 2) {
          oracle.cycleStage = 3;
          counts.fullCycle += 1;
        }
        // On non-cycle seeds (or after a full cycle finishes), run post-done ordinary work + <=10m late delivery check!
        if (!cycleFocus || oracle.cycleStage === 3) {
          doPostDoneWorkAndLateDelivery(vNow, `post-done-step-${step}`);
        }
        action = vNow === '2' && !h.isV2New && !oracle.v2NewEvent && !oracle.halfSavedWarningJobId ? 'rollback' : 'migrate';
        runId = undefined;
        h.tick(1);
      } else {
        // After a stop: if no lock is held, ordinary work of the current version can run AND <=10m late saves may land!
        // If a lock IS held (stop kept locks while not quiet), ordinary `run.start` must be blocked!
        const pTab = h.tab('Profile');
        const lockVal = pTab.rows.find((r, i) => i > 0 && r[pTab.rows[0].indexOf('key')] === 'lock')?.[pTab.rows[0].indexOf('value')] ?? '';
        const vStop = h.currentVersion();
        if (vStop !== '2-to-1') {
          if (lockVal) {
            const file = app === 'codex'
              ? h.readCodex().file
              : { id: h.sheet.id, title: h.sheet.title, owner: ME, trashed: false, visibility: 'private', permissions: [{ emailAddress: ME, role: 'owner' }] };
            const tried = runStart({ root: h.project, accounts: [ME], file, tabs: h.rawSnapshot().tabs }, { lockRoot: h.lockRoot, now: h.now() });
            assert.equal(tried.ok, false, `seed=${seed} step=${step}: ordinary run must NOT take lock held after stop`);
          } else if (!cycleFocus) {
            doPostDoneWorkAndLateDelivery(vStop, `post-stop-step-${step}`);
            counts.postStopWork += 1;
          }
        }
        if (delayed.length && rng() < 0.5) flushValidDelayed(1);
        h.tick(16);
        runId = undefined;
        action = h.currentVersion() === '2-to-1' ? 'rollback' : 'migrate';
      }
    }

    flushValidDelayed(delayed.length);
    assertInvariants('after-random-walk');

    // Follow the SHOWN TEXT to convergence within a few steps!
    h.newSession();
    counts.anotherSession += 1;
    h.tick(16);
    let targetAction = h.currentVersion() === '2-to-1' ? 'rollback' : 'migrate';
    let settled = false;
    let finishRun;
    let lastRes = null;
    for (let i = 0; i < 30; i += 1) {
      const out = h.runStep({ action: targetAction, runId: finishRun, confirmed: true, oldRunStopped: true });
      lastRes = out.result;
      finishRun = out.result.runId ?? finishRun;
      if (out.result.screen && ['2', '2-to-1'].includes(h.currentVersion())) {
        assert.doesNotMatch(out.result.screen, NEVER_RENAME_RE, `seed=${seed} finish: illegal rename text on v${h.currentVersion()}`);
      }
      if (out.result.step === 'do') {
        h.applyOps(out, { mode: 'full' });
        h.tick(1);
      } else if (out.result.step === 'need') {
        h.tick(1);
      } else if (out.result.step === 'ask' && ['waitRollback', 'waitQuiet'].includes(out.result.ask)) {
        h.tick((out.result.waitMinutes ?? 15) + 1);
      } else if (out.result.step === 'done') {
        settled = true;
        break;
      } else if (out.result.step === 'blocked') {
        const scr = out.result.screen ?? '';
        if (/supervised recovery|returned safely to version 2/i.test(scr)) {
          settled = true;
          break;
        }
        if (/take my Sheet back/i.test(scr) && h.currentVersion() === '2-to-1') {
          targetAction = 'rollback';
          finishRun = undefined;
          h.tick(1);
          continue;
        }
        if (/rename/i.test(scr)) {
          assert.equal(h.currentVersion(), '1', `seed=${seed}: rename advice MUST only appear on v1`);
          const hTab = h.tab(APPLICATION_HISTORY_TAB);
          if (hTab) hTab.title = `UserBackup_${seed}_${i}`;
          const jh = h.tab('Jobs').rows[0];
          for (let c = 0; c < jh.length; c += 1) {
            if (['applicationStatus', 'employerHistory', 'historyRows'].includes(jh[c])) jh[c] = `Old_${jh[c]}_${i}`;
          }
          oracle.minHistoryRows = 0;
          finishRun = undefined;
          h.tick(16);
          continue;
        }
        if (/wait (\d+)(?: more)? minute/i.test(scr)) {
          const m = /wait (\d+)(?: more)? minute/i.exec(scr);
          h.tick(Number(m[1]) + 1);
          finishRun = undefined;
          continue;
        }
        if (/read.*afresh/i.test(scr)) {
          h.tick(1);
          continue;
        }
        h.tick(16);
      }
    }
    assert.equal(settled, true, `seed=${seed} kind=${kind} app=${app} edit=${plannedEdit}: following shown text must converge (ver=${h.currentVersion()}, last=${JSON.stringify({ step: lastRes?.step, ask: lastRes?.ask, screen: lastRes?.screen })})`);
    if (lastRes?.step === 'done') doPostDoneWorkAndLateDelivery(h.currentVersion(), 'post-done-final');
    assertInvariants('final');
  }

  // Assert EVERY promised kind, app, hand edit, and move ACTUALLY occurred (A9)!
  assert.equal(seenKinds.size, KINDS.length, 'all 6 starting states covered');
  assert.equal(seenApps.size, 2, 'both Codex and Claude stand-ins covered');
  assert.equal(seenHandEdits.size, HAND_EDITS.length, `all 6 hand-edit types covered (got ${[...seenHandEdits].join(', ')})`);
  for (const [move, n] of Object.entries(counts)) {
    assert.ok(n > 0, `promised move "${move}" did not occur (count=${n}); all counts=${JSON.stringify(counts)}`);
  }
});
