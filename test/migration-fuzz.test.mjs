// Seeded random test over all moves of Sheet migration (v1 -> v2) and the way back (v2 -> 2-to-1 -> v1):
// every step, cuts after every part, lost answers, delayed saves, new sessions, second machines,
// version 1 work in between, version 2 new events, and one hand edit — across both Codex and Claude stand-ins.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planMigration, MIGRATE_CAPABILITIES } from '../skills/tapjob-setup/scripts/migrate.mjs';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { ALL_TAB_NAMES, APPLICATION_HISTORY_TAB, TAB_NAMES, TABS, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { employerReservation, openHistory, priorAttempt, settleHistory, toldApplied } from '../skills/shared/lib/history.mjs';
import { formatHistoryRows, planHistoryChange } from '../skills/shared/lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../skills/shared/lib/readable-status.mjs';
import { encodeRecord } from '../skills/shared/lib/table.mjs';
import { createClaudeConnector, createConnector } from '../skills/shared/practice/connector.mjs';
import { fillRead, keepRead, READ_FIELDS, SHEETS_READ } from '../skills/shared/lib/claude-reads.mjs';
import { askFile, endWrite, FILE_READS, fillWrite, keepFile, keepSave, SAVE_AGAIN_REQUEST, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { applicationRecord, ids, jobRecord, NOW, records, recordsV2, sheetValues, wholeTab } from '../skills/shared/fixtures/records.mjs';

const ME = 'person@example.test';
const OTHER_DEVICE = '00000000-0000-4000-8000-000000009999';

function makeRng(seed) {
  let s = (seed >>> 0) + 0x9e3779b9;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}
const pick = (rng, list) => list[Math.floor(rng() * list.length)];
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
    evidence: [{ at: '2026-12-22T09:00:00Z', kind: 'approved', detail: 'Approved', title: j3.title, url: j3.url }],
    updatedAt: '2026-12-22T10:00:00Z',
  });
  base.Jobs = jobs;
  base.Applications = [app1];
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
      columnCount = rows[0].length; // exact 23 columns
    }
    if (title === 'Jobs' && kind === 'userColumns') {
      rows[0].push('My Notes');
      for (let r = 1; r < rows.length; r += 1) {
        rows[r].push(`note-for-${r}`);
        rows[r].push(`unheaded-${r}`);
      }
      columnCount = Math.max(26, rows[0].length + 2);
    }
    return { sheetId: idx + 10, title, rowCount: Math.max(50, rows.length + 10), columnCount, rows };
  });
  return { tabs, isV2New, jobs, app1 };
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

  const { tabs, isV2New, jobs, app1 } = buildStartingSheet(kind, seed);
  let timeMs = Date.parse('2026-12-26T10:00:00Z');
  const now = () => new Date(timeMs).toISOString().replace(/\.\d+Z$/, 'Z');
  const tick = (mins) => { timeMs += mins * 60000; };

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

  const syncReadTimes = (proj) => {
    const dir = join(proj, '.tapjob', 'reads');
    if (!existsSync(dir)) return;
    const d = new Date(timeMs);
    for (const f of readdirSync(dir)) {
      if (/\.(json|file|asked)$/.test(f)) {
        try { utimesSync(join(dir, f), d, d); } catch { /* ignore */ }
      }
    }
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
    const colOf = new Map(meta.map((s) => [s.properties.title, s.properties.gridProperties.columnCount]));
    const rowsIn = (list) => list.map((r) => ({ values: r.map(typed) }));
    return ops.flatMap((op) => {
      if (op.op === 'addTab') {
        idOf.set(op.tab, op.tabId);
        colOf.set(op.tab, 26);
        return [{ addSheet: { properties: { title: op.tab, sheetId: op.tabId } } }];
      }
      if (op.op === 'writeHeader') {
        return [{ updateCells: { start: { sheetId: idOf.get(op.tab), rowIndex: 0, columnIndex: 0 }, rows: rowsIn([op.header]), fields: 'userEnteredValue' } }];
      }
      if (op.op === 'insertColumns') {
        const sid = idOf.get(op.tab);
        const w = colOf.get(op.tab);
        colOf.set(op.tab, w + op.count);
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
      // Claude stand-in from another machine / wrong epoch (has its own local lock directory)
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
    const { ops, ...rest } = rawResult;
    const shown = taken && ops ? keepSave(rest, { ops }, { session: claudeSessionId, project, taken, step: 'migrate', now: now(), lockRoot }) : rawResult;
    return { result: rawResult, shown, ops };
  };

  const applyOps = (stepOut, { mode = 'full', cutAt = null, delayedQueue = null } = {}) => {
    const { result } = stepOut;
    if (result.step !== 'do') return;
    // Invariant 2: version cell is ALWAYS written alone!
    const profTab = sheet.tabs.find((x) => x.title === 'Profile');
    const verRowNum = profTab.rows.findIndex((r, i) => i > 0 && r[0] === 'schemaVersion') + 1;
    const versionCells = result.ops.flatMap((op) => (op.op === 'updateCells' ? op.cells.filter((c) => c.tab === 'Profile' && c.row === verRowNum && c.header === 'value') : []));
    if (versionCells.length) {
      assert.equal(result.ops.length, 1, 'schemaVersion op must be alone');
      assert.equal(result.ops[0].op, 'updateCells');
      assert.equal(result.ops[0].cells.length, 1, 'schemaVersion cell must be written alone');
    }
    const isCellOnly = result.ops.every((op) => op.op === 'updateCells' || op.op === 'writeHeader');
    const effectiveMode = mode === 'delay' && !isCellOnly ? 'lostAnswer' : mode;
    if (effectiveMode === 'drop') return;
    if (app === 'codex') {
      const reqs = toCodexRequests(result.ops);
      const send = (list) => {
        if (!list.length) return;
        connector.call('google_drive_batch_update_spreadsheet', { link_id: 'd1', spreadsheetId: sheet.id, requests: list });
      };
      if (effectiveMode === 'delay' && delayedQueue) {
        delayedQueue.push(() => send(reqs));
        return;
      }
      if (effectiveMode === 'cut' && cutAt !== null && cutAt < reqs.length) {
        send(reqs.slice(0, cutAt));
        return;
      }
      send(reqs);
      return;
    }
    // Claude Code: atomic update_spreadsheet through the real hook!
    const hooks = { project, now: now(), lockRoot };
    const ev = {
      session_id: claudeSessionId, transcript_path: join(root, 'claude', `${claudeSessionId}.jsonl`),
      cwd: project, hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE,
      tool_input: { spreadsheetId: sheet.id, requests: [SAVE_REQUEST] }, tool_use_id: `tu_${callSeq += 1}`,
    };
    const filled = fillWrite(ev, hooks)?.hookSpecificOutput;
    assert.ok(filled?.updatedInput, filled?.permissionDecisionReason);
    if (effectiveMode === 'delay' && delayedQueue) {
      const captured = structuredClone(filled.updatedInput);
      delayedQueue.push(() => connector.call('update_spreadsheet', captured));
      endWrite({ ...ev, hook_event_name: 'PostToolUseFailure', error: 'HTTP 504 timeout' }, hooks);
      return;
    }
    const resp = connector.call('update_spreadsheet', filled.updatedInput);
    if (effectiveMode !== 'lostAnswer') {
      endWrite({ ...ev, hook_event_name: 'PostToolUse', tool_response: resp }, hooks);
    } else {
      endWrite({ ...ev, hook_event_name: 'PostToolUseFailure', error: 'network timeout' }, hooks);
    }
  };

  const rawSnapshot = () => ({
    tabs: Object.fromEntries(sheet.tabs.filter((tab) => ALL_TAB_NAMES.includes(tab.title)).map((tab) => [tab.title, wholeTab(tab.rows.map((r) => [...r]))])),
  });

  const currentVersion = () => {
    const p = sheet.tabs.find((x) => x.title === 'Profile');
    return p.rows.find((r, i) => i > 0 && r[0] === 'schemaVersion')?.[1];
  };

  const newSession = () => {
    sessionCounter += 1;
    claudeSessionId = `sess-${seed}-${sessionCounter}`;
  };

  return { root, project, lockRoot, sheet, connector, binding, isV2New, jobs, app1, now, tick, runStep, applyOps, rawSnapshot, currentVersion, newSession, readCodex };
}

test('seeded random test over all migration and way-back moves across both stand-ins and all 6 starting states', (t) => {
  const KINDS = ['simple', 'userColumns', 'narrowGrid', 'multiEmployer', 'oddConfidence', 'brandNewV2'];
  const seenKinds = new Set();
  const seenApps = new Set();
  const SEEDS = 48;

  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const rng = makeRng(10000 + seed);
    const kind = pick(rng, KINDS);
    const app = pick(rng, ['codex', 'claude']);
    seenKinds.add(kind);
    seenApps.add(app);

    const h = createHarness(t, { app, kind, seed });
    const delayed = [];
    const oracle = {
      v2NewEvent: false,
      handDeletedRow: false,
      lostOwnership: false,
      minHistRows: 0,
      heldJobIds: new Set(h.isV2New ? [h.app1.jobId] : [h.jobs[0].jobId, h.jobs[1].jobId, h.app1.jobId]),
      userNotes: kind === 'userColumns' ? h.jobs.map((j, idx) => [j.jobId, `note-for-${idx + 1}`, `unheaded-${idx + 1}`]) : [],
    };

    const assertInvariants = (where) => {
      const ver = h.currentVersion();
      const snap = h.rawSnapshot();
      const histTab = h.sheet.tabs.find((x) => x.title === APPLICATION_HISTORY_TAB);
      if (histTab && !oracle.handDeletedRow) {
        const count = Math.max(0, histTab.rows.length - 1);
        assert.ok(count >= oracle.minHistRows, `seed=${seed} ${where}: ApplicationHistory shrank ${count} < ${oracle.minHistRows}`);
        oracle.minHistRows = count;
      }
      // User columns must never be lost or overwritten!
      if (oracle.userNotes.length) {
        const jTab = h.sheet.tabs.find((x) => x.title === 'Jobs');
        const noteCol = jTab.rows[0].indexOf('My Notes');
        assert.ok(noteCol >= 0, `seed=${seed} ${where}: My Notes header lost`);
        for (const [jid, note, unheaded] of oracle.userNotes) {
          const row = jTab.rows.find((r, i) => i > 0 && r[0] === jid);
          assert.equal(row[noteCol], note, `seed=${seed} ${where}: My Notes changed`);
          assert.ok(row.includes(unheaded), `seed=${seed} ${where}: unheaded user cell lost`);
        }
      }
      // Site warning on app1 must never be lost!
      const appTab = h.sheet.tabs.find((x) => x.title === 'Applications');
      const appRow = appTab.rows.find((r, i) => i > 0 && r[0] === h.app1.applicationId);
      assert.ok(appRow, `seed=${seed} ${where}: site warning application row lost`);
      assert.ok(appRow[appTab.rows[0].indexOf('blockers')].includes('history'), `seed=${seed} ${where}: site warning blocker lost`);

      if (ver === '2-to-1') {
        assert.throws(() => loadStore(snap), (e) => e.code === 'SCHEMA_VERSION', `seed=${seed} ${where}: loadStore must refuse 2-to-1`);
        const data = app === 'codex'
          ? h.readCodex()
          : { file: { id: h.sheet.id, title: h.sheet.title, owner: ME, trashed: false, visibility: 'private', permissions: [{ emailAddress: ME, role: 'owner' }] }, tabs: snap.tabs };
        const chk = find('check', { root: h.project, binding: h.binding, accounts: [ME], file: data.file, tabs: data.tabs, now: h.now() }, { lockRoot: h.lockRoot });
        assert.equal(chk.ok, false, `seed=${seed} ${where}: find must refuse 2-to-1`);
        const st = statusScreen({ root: h.project, binding: h.binding, accounts: [ME], file: data.file, tabs: data.tabs, now: h.now() }, { lockRoot: h.lockRoot });
        assert.equal(st.blocked, true, `seed=${seed} ${where}: status must refuse 2-to-1`);
        return;
      }
      const store = loadStore(snap);
      assert.equal(store.profile.schemaVersion, ver === '2' ? 2 : 1, `seed=${seed} ${where}`);
      for (const jid of oracle.heldJobIds) {
        const job = store.jobs.find((j) => j.jobId === jid);
        assert.ok(job, `seed=${seed} ${where}: held job ${jid} missing`);
        const isHeld = Boolean(
          priorAttempt(store, job)
          || openHistory(job)
          || toldApplied(store, job).length > 0
          || (ver === '2' && store.historyIntegrity?.get(jid)?.whole === false),
        );
        assert.equal(isHeld, true, `seed=${seed} ${where}: job ${jid} became free!`);
      }
    };

    let runId;
    let action = 'migrate';
    for (let step = 0; step < 18; step += 1) {
      assertInvariants(`before-${step}`);
      const roll = rng();

      if (roll < 0.08) {
        // Second machine / wrong epoch must ALWAYS refuse and write nothing!
        const alt = h.runStep({ action, deviceOverride: rng() < 0.5 ? { deviceId: OTHER_DEVICE } : { writerEpoch: 99 } });
        assert.equal(alt.result.step, 'blocked', `seed=${seed} step=${step}: second machine must be blocked (got ${JSON.stringify(alt.result)})`);
        continue;
      }

      if (roll < 0.16 && delayed.length) {
        // Deliver a delayed save now!
        const fn = delayed.shift();
        try { fn(); } catch { /* conflict if already applied */ }
        h.tick(1);
        continue;
      }

      if (roll < 0.28 && h.currentVersion() === '1' && !delayed.some((d) => d.kind === 'v1')) {
        // Version 1 work in between: only when no earlier v1 edit is still in flight
        // (real v1 writers hold the Sheet lock so two v1 edits never overwrite each other out of order).
        const jTab = h.sheet.tabs.find((x) => x.title === 'Jobs');
        const hCol = jTab.rows[0].indexOf('history');
        if (hCol >= 0) {
          const target = h.jobs[1];
          const row = jTab.rows.find((r, i) => i > 0 && r[0] === target.jobId);
          const cur = row[hCol] ? JSON.parse(row[hCol]) : [];
          const nextHist = rng() < 0.5
            ? [...cur, { source: 'mail', date: '2026-12-25', outcome: 'applied', confidence: 'confirmed' }]
            : settleHistory(cur, { outcome: 'closed', date: '2026-12-25' }, h.now());
          const doV1Edit = Object.assign(() => { row[hCol] = JSON.stringify(nextHist); }, { kind: 'v1' });
          if (rng() < 0.35) {
            delayed.push(doV1Edit);
          } else {
            doV1Edit();
          }
          oracle.heldJobIds.add(target.jobId);
        }
        h.tick(2);
        continue;
      }

      if (roll < 0.35 && h.currentVersion() === '2' && !oracle.v2NewEvent) {
        // Record one new v2 event -> way back MUST refuse from now on!
        const snap = h.rawSnapshot();
        const st = loadStore(snap);
        const lockFree = !st.profile.lock;
        if (lockFree) {
          const target = st.jobs[0];
          const plan = planHistoryChange(st, target, {
            kind: 'evidence',
            entries: [{ source: 'mail', date: '2026-12-26', outcome: 'applied', confidence: 'confirmed' }],
          }, { now: h.now() });
          if (plan.ok && plan.saves.length === 1 && plan.saves[0].rows.length) {
            const s0 = plan.saves[0];
            const jTab = h.sheet.tabs.find((x) => x.title === 'Jobs');
            const hTab = h.sheet.tabs.find((x) => x.title === APPLICATION_HISTORY_TAB);
            const jRow = jTab.rows.find((r, i) => i > 0 && r[0] === target.jobId);
            if (s0.jobUpdate?.historyRows) jRow[jTab.rows[0].indexOf('historyRows')] = s0.jobUpdate.historyRows;
            for (const r of s0.rows) hTab.rows.push(encodeRecord(APPLICATION_HISTORY_TAB, r, hTab.rows[0], { version: 2 }));
            oracle.v2NewEvent = true;
            oracle.heldJobIds.add(target.jobId);
            const rb = h.runStep({ action: 'rollback', confirmed: true });
            assert.equal(rb.result.step, 'blocked', `seed=${seed} step=${step}: rollback must refuse after new v2 event`);
          }
        }
        h.tick(1);
        continue;
      }

      if (roll < 0.38 && !oracle.didHandEdit) {
        // One hand edit during the sequence:
        // - For userColumns, edit the person's own column cell (must be preserved verbatim);
        // - Otherwise, edit a non-history column (reason) on an existing job (must not lose records or block convergence).
        const jTab = h.sheet.tabs.find((x) => x.title === 'Jobs');
        if (kind === 'userColumns') {
          const noteCol = jTab.rows[0].indexOf('My Notes');
          if (noteCol >= 0 && jTab.rows[1]) {
            const edited = `hand-edited-note-${seed}-${step}`;
            jTab.rows[1][noteCol] = edited;
            oracle.userNotes[0][1] = edited;
            oracle.didHandEdit = true;
          }
        } else {
          const reasonCol = jTab.rows[0].indexOf('reason');
          if (reasonCol >= 0 && jTab.rows[1]) {
            jTab.rows[1][reasonCol] = `Hand note ${seed}-${step}`;
            oracle.didHandEdit = true;
          }
        }
        h.tick(1);
        continue;
      }

      if (roll < 0.44) {
        // New session takes over after 16 minutes
        h.newSession();
        runId = undefined;
        h.tick(16);
        action = rng() < 0.4 ? 'rollback' : 'migrate';
      }

      // Take one migration or rollback step!
      const out = h.runStep({ action, runId, confirmed: true, oldRunStopped: true });
      runId = out.result.runId ?? runId;
      if (out.result.step === 'do') {
        const modeRoll = rng();
        const mode = modeRoll < 0.15 ? 'drop'
          : modeRoll < 0.30 ? 'lostAnswer'
            : modeRoll < 0.42 ? 'delay'
              : modeRoll < 0.55 ? 'cut' : 'full';
        h.applyOps(out, { mode, cutAt: 1, delayedQueue: delayed });
        if (mode === 'lostAnswer' || mode === 'drop') {
          h.tick(app === 'claude' ? 4 : 1);
        } else {
          h.tick(1);
        }
      } else if (out.result.step === 'need') {
        h.tick(1);
      } else if (out.result.step === 'ask' && out.result.ask === 'waitRollback') {
        h.tick(16);
      } else if (out.result.step === 'done') {
        // Flip direction to exercise migrate -> rollback -> migrate cycles!
        action = h.currentVersion() === '2' && !h.isV2New && !oracle.v2NewEvent ? 'rollback' : 'migrate';
        runId = undefined;
        h.tick(2);
      } else {
        // blocked: try advancing time or switching to finish 2-to-1
        h.tick(16);
        runId = undefined;
        if (h.currentVersion() === '2-to-1') action = 'rollback';
        else action = 'migrate';
      }
    }

    assertInvariants('after-random-walk');

    // Invariant 5 (Always a way on): flush no more random interference; a fresh session after 16 min can converge cleanly
    // unless rollback hit supervised recovery (sendingOne + changed Sheet).
    h.newSession();
    h.tick(16);
    const migFile = join(h.project, '.tapjob', 'migration.json');
    const migRec = existsSync(migFile) ? JSON.parse(readFileSync(migFile, 'utf8')) : null;
    const supervisedRecovery = h.currentVersion() === '2-to-1' && (!migRec || migRec.rollback?.sendingOne === true);
    if (!supervisedRecovery) {
      const targetAction = h.currentVersion() === '2-to-1' ? 'rollback' : 'migrate';
      let settled = false;
      let finishRun;
      let lastRes = null;
      for (let i = 0; i < 40; i += 1) {
        const out = h.runStep({ action: targetAction, runId: finishRun, confirmed: true, oldRunStopped: true });
        lastRes = out.result;
        finishRun = out.result.runId ?? finishRun;
        if (out.result.step === 'do') {
          h.applyOps(out, { mode: 'full' });
          h.tick(1);
        } else if (out.result.step === 'need') {
          h.tick(1);
        } else if (out.result.step === 'ask' && out.result.ask === 'waitRollback') {
          h.tick(16);
        } else if (out.result.step === 'done') {
          settled = true;
          break;
        } else if (out.result.step === 'blocked' && h.currentVersion() === '2-to-1' && existsSync(migFile) && JSON.parse(readFileSync(migFile, 'utf8')).rollback?.sendingOne === true) {
          settled = true; // supervised recovery is the intended terminal state
          break;
        } else {
          // e.g. Step 5 check failed because a delayed v1 save landed during this run -> rerun!
          finishRun = undefined;
          h.tick(16);
        }
      }
      assert.equal(settled, true, `seed=${seed} kind=${kind} app=${app}: must always have a way on (ver=${h.currentVersion()}, last=${JSON.stringify({ step: lastRes?.step, ask: lastRes?.ask, reason: lastRes?.reason, screen: lastRes?.screen })})`);
      assertInvariants('final');
    }
  }

  assert.equal(seenKinds.size, KINDS.length, `all ${KINDS.length} starting states must occur`);
  assert.equal(seenApps.size, 2, 'both Codex and Claude stand-ins must occur');
});
