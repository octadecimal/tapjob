// Comprehensive tests for Slice 3 (Update a Sheet):
// migration (v1 -> v2), way back (v2 -> 2-to-1 -> v1), v1 parity, setup,
// copy-folder mark, installer compatibility, tab ID capabilities, and every
// failure/cut/delay/collision case across both Codex and Claude Code stand-ins.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planMigration, MIGRATE_CAPABILITIES } from '../skills/tapjob-setup/scripts/migrate.mjs';
import { planSetup, CAPABILITIES as SETUP_CAPABILITIES } from '../skills/tapjob-setup/scripts/setup.mjs';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import * as runMod from '../skills/shared/lib/run.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { ALL_TAB_NAMES, APPLICATION_HISTORY_TAB, SCHEMA_VERSIONS, TAB_NAMES, TABS, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { employerReservation, openHistory, priorAttempt, settleHistory } from '../skills/shared/lib/history.mjs';
import { buildHistoryMark, eventIdFor, formatHistoryRows, NOT_KEPT, planHistoryChange } from '../skills/shared/lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../skills/shared/lib/readable-status.mjs';
import { encodeRecord, parseTable } from '../skills/shared/lib/table.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';
import { createClaudeConnector, createConnector } from '../skills/shared/practice/connector.mjs';
import { fillRead, keepRead, READ_FIELDS, SHEETS_READ } from '../skills/shared/lib/claude-reads.mjs';
import { askFile, endWrite, FILE_READS, fillWrite, keepFile, keepSave, SAVE_AGAIN_REQUEST, SAVE_REQUEST, SHEETS_WRITE } from '../skills/shared/lib/claude-saves.mjs';
import { applicationRecord, ids, jobRecord, NOW, records, recordsV2, sheetValues, wholeTab } from '../skills/shared/fixtures/records.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIGRATE_CLI = fileURLToPath(new URL('../skills/tapjob-setup/scripts/migrate.mjs', import.meta.url));
const PREPARE_CLI = fileURLToPath(new URL('../skills/tapjob-apply/prepare/cli.mjs', import.meta.url));
const APPLY_CLI = fileURLToPath(new URL('../skills/tapjob-apply/scripts/apply.mjs', import.meta.url));
const SUBMIT_CLI = fileURLToPath(new URL('../skills/tapjob-apply/submit/scripts/submit.mjs', import.meta.url));
const TRACK_CLI = fileURLToPath(new URL('../skills/tapjob-track/scripts/track.mjs', import.meta.url));
const INSTALLER_CLI = fileURLToPath(new URL('../install/tapjob-install.mjs', import.meta.url));

const ME = 'person@example.test';
const OTHER_DEVICE = '00000000-0000-4000-8000-000000009999';
const AT = '2026-12-26T10:00:00Z';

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
const typed = (value) => ({
  userEnteredValue: value === '' ? {} : { [{ string: 'stringValue', boolean: 'boolValue', number: 'numberValue' }[typeof value]]: value },
});

function baseV1Data({ extraTabs = [], customize } = {}) {
  const base = records();
  base.Profile = base.Profile.filter((p) => p.key !== 'lock' && p.key !== 'schemaVersion');
  base.Profile.push({ key: 'schemaVersion', value: '1', scope: '', source: 'setup', updatedAt: AT });
  base.Profile.push({ key: 'lock', value: '', scope: '', source: 'setup', updatedAt: AT });
  const j1 = jobRecord('A', {
    jobId: '00000000-0000-4000-8000-000000005001',
    employer: 'Northwind Systems',
    employerKey: 'northwind-systems',
    title: 'Support Engineer',
    postingId: 'NW-101',
    url: 'https://northwind.example.test/jobs/101',
    history: [
      { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
      { source: 'mail', date: '2026-12-05', outcome: 'rejected', confidence: 'confirmed', was: 'applied' },
    ],
  });
  const j2 = jobRecord('B', {
    jobId: '00000000-0000-4000-8000-000000005002',
    employer: 'Northwind Systems',
    employerKey: 'northwind-systems',
    title: 'Support Specialist',
    postingId: 'NW-102',
    url: 'https://northwind.example.test/jobs/102',
    history: [
      { source: 'mail', date: '2026-12-10', outcome: 'applied', confidence: '' },
      { source: 'mail', date: '2026-12-11', outcome: 'uncertain', confidence: 'maybe-weird' },
    ],
  });
  const j3 = jobRecord('C', {
    jobId: '00000000-0000-4000-8000-000000005003',
    employer: 'Clearwater Labs',
    employerKey: 'clearwater-labs',
    title: 'Field Support',
    postingId: '',
    url: 'https://clearwater.example.test/jobs/3',
    history: [],
  });
  base.Jobs = [j1, j2, j3];
  const app1 = applicationRecord('A', 'parked', {
    applicationId: '00000000-0000-4000-8000-000000006001',
    jobId: j3.jobId,
    blockers: ['history'],
    evidence: [{ at: AT, kind: 'history', detail: 'Site warned of earlier application' }],
    nextAction: 'Ask the person about earlier application',
  });
  base.Applications = [app1];
  customize?.(base, { j1, j2, j3, app1 });
  const tabs = TAB_NAMES.map((title, idx) => {
    const rows = sheetValues(title, base[title] ?? [], { version: 1, includeOldHistory: true });
    return { sheetId: idx + 10, title, rowCount: Math.max(50, rows.length + 10), columnCount: Math.max(26, rows[0].length), rows };
  });
  for (const extra of extraTabs) tabs.push(extra);
  return { tabs, base, j1, j2, j3, app1 };
}

function makeEnv(t, { app = 'codex', title = 'Tapjob - Test', tabs, bindingExtra = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), `tapjob-mig-${app}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const lockRoot = join(root, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  mkdirSync(lockRoot, { recursive: true });
  writeFileSync(join(project, '.tapjob', 'install.json'), JSON.stringify({
    revision: 'a'.repeat(40), entries: { shared: true, 'tapjob-setup': true, 'tapjob-find': true, 'tapjob-status': true },
  }));

  let timeMs = Date.parse(AT);
  const now = () => new Date(timeMs).toISOString().replace(/\.\d+Z$/, 'Z');
  const tick = (mins) => { timeMs += mins * 60000; };

  const connector = app === 'codex'
    ? createConnector({ gmail: [{ link_id: 'g1', address: ME }], drive: [{ link_id: 'd1', address: ME }], clock: () => timeMs })
    : createClaudeConnector({ address: ME });
  const sheet = connector.add(ME, title, { tabs });

  writeFileSync(join(root, 'resume.pdf'), 'pdf');
  const binding = {
    bindingVersion: 1, mailbox: ME, profileId: ids.profile, sheetId: sheet.id,
    deviceId: ids.device, writerEpoch: 1, active: true, resumeFile: join(root, 'resume.pdf'), installedRevision: 'a'.repeat(40),
    ...bindingExtra,
  };
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify(binding));

  let sessionNum = 1;
  let claudeSessionId = `mig-sess-${sessionNum}`;
  let callSeq = 0;

  const syncReadTimes = (proj = project) => {
    const dir = join(proj, '.tapjob', 'reads');
    if (!existsSync(dir)) return;
    const d = new Date(timeMs);
    for (const f of readdirSync(dir)) {
      if (/\.(json|file|asked)$/.test(f)) {
        try { utimesSync(join(dir, f), d, d); } catch { /* ignore */ }
      }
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
    const allTabNames = before.map((s) => s.properties.title);
    const gridSheets = before.filter((s) => s.properties.gridProperties?.rowCount !== undefined);
    const tabNames = gridSheets.map((s) => s.properties.title);
    const tabIds = Object.fromEntries(before.map((s) => [s.properties.title, s.properties.sheetId]));
    const tabColumns = Object.fromEntries(gridSheets.map((s) => [s.properties.title, s.properties.gridProperties.columnCount]));
    const wanted = tabNames.filter((n) => ALL_TAB_NAMES.includes(n));
    const ranges = wanted.map((name) => {
      const s = gridSheets.find((x) => x.properties.title === name);
      return `'${name}'!A1:${colLetter(s.properties.gridProperties.columnCount)}${s.properties.gridProperties.rowCount}`;
    });
    const { valueRanges } = connector.call('google_drive_get_spreadsheet_ranges', {
      link_id, spreadsheetId: sheet.id, ranges, valueRenderOption: 'UNFORMATTED_VALUE',
    });
    const after = connector.call('google_drive_get_spreadsheet_metadata', { link_id, spreadsheetId: sheet.id }).sheets;
    const tabsObj = Object.fromEntries(wanted.map((name, i) => {
      const b = gridSheets.find((x) => x.properties.title === name).properties.gridProperties.rowCount;
      const a = after.find((x) => x.properties.title === name).properties.gridProperties.rowCount;
      return [name, { pages: [{ startRow: 1, count: b, values: valueRanges[i].values, more: false, grid: { before: b, after: a } }] }];
    }));
    return { file, tabNames, allTabNames, tabIds, tabColumns, tabs: tabsObj };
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
    syncReadTimes();
    const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
    const readEv = evBase(SHEETS_READ, req);
    fillRead({ ...readEv, hook_event_name: 'PreToolUse' }, hooks);
    const ans = connector.call('get_spreadsheet', req);
    const kept = keepRead({ ...readEv, hook_event_name: 'PostToolUse', tool_response: ans }, hooks);
    assert.ok(kept?.hookSpecificOutput?.updatedMCPToolOutput?.startsWith('Kept'), kept?.hookSpecificOutput?.updatedMCPToolOutput);
    syncReadTimes();
    return { file: 'latest', read: 'latest' };
  };

  const toCodexRequests = (ops) => {
    const meta = connector.call('google_drive_get_spreadsheet_metadata', { link_id: 'd1', spreadsheetId: sheet.id }).sheets;
    const idOf = new Map(meta.map((s) => [s.properties.title, s.properties.sheetId]));
    const colOf = new Map(meta.filter((s) => s.properties.gridProperties).map((s) => [s.properties.title, s.properties.gridProperties.columnCount]));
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

  const step = ({ action = 'migrate', runId, confirmed = true, oldRunStopped = false, capabilities, overrides = {} } = {}) => {
    if (app === 'codex') {
      const data = readCodex();
      const result = planMigration({
        project, action, runId, confirmed, oldRunStopped,
        capabilities: capabilities ?? MIGRATE_CAPABILITIES, interpretsInput: false, accounts: [ME], ...data, ...overrides,
      }, { lockRoot, now: now() });
      return { result };
    }
    const data = readClaude();
    let taken;
    const rawResult = planMigration({
      project, action, runId, confirmed, oldRunStopped,
      capabilities: capabilities ?? MIGRATE_CAPABILITIES.filter((c) => c !== 'accountMetadata'), interpretsInput: false, ...data, ...overrides,
    }, { lockRoot, session: claudeSessionId, now: now(), onRead: (tRead) => { taken = tRead; } });
    const { ops, ...rest } = rawResult;
    const shown = taken && ops ? keepSave(rest, { ops }, { session: claudeSessionId, project, taken, step: action, now: now(), lockRoot }) : rawResult;
    return { result: rawResult, shown, ops };
  };

  const tab = (name) => sheet.tabs.find((x) => x.title === name);
  const versionRowNum = () => tab('Profile').rows.findIndex((r, i) => i > 0 && r[0] === 'schemaVersion') + 1;
  const isVersionCell = (c, val) => c.tab === 'Profile' && c.row === versionRowNum() && c.header === 'value' && (val === undefined || c.value === val);

  const apply = (stepOut, { mode = 'full', cutAt = null, delayed = null, again = false } = {}) => {
    const { result } = stepOut;
    if (result.step !== 'do') return null;
    // Every version cell write MUST be alone!
    const verCells = result.ops.flatMap((op) => (op.op === 'updateCells' ? op.cells.filter((c) => isVersionCell(c)) : []));
    if (verCells.length) {
      assert.equal(result.ops.length, 1, 'schemaVersion must be written alone');
      assert.equal(result.ops[0].cells.length, 1, 'schemaVersion cell must be written alone');
    }
    if (mode === 'drop') return null;
    if (app === 'codex') {
      const reqs = toCodexRequests(result.ops);
      const send = (list) => {
        if (!list.length) return;
        connector.call('google_drive_batch_update_spreadsheet', { link_id: 'd1', spreadsheetId: sheet.id, requests: list });
      };
      if (mode === 'delay' && delayed) {
        const fn = () => send(reqs);
        delayed.push(fn);
        return fn;
      }
      if (mode === 'cut' && cutAt !== null) {
        send(reqs.slice(0, cutAt));
        return null;
      }
      send(reqs);
      return null;
    }
    const hooks = { project, now: now(), lockRoot };
    const ev = {
      session_id: claudeSessionId, transcript_path: join(root, 'claude', `${claudeSessionId}.jsonl`),
      cwd: project, hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE,
      tool_input: { spreadsheetId: sheet.id, requests: [again ? SAVE_AGAIN_REQUEST : SAVE_REQUEST] }, tool_use_id: `tu_${callSeq += 1}`,
    };
    const filled = fillWrite(ev, hooks)?.hookSpecificOutput;
    assert.ok(filled?.updatedInput, filled?.permissionDecisionReason);
    if (mode === 'delay' && delayed) {
      const captured = structuredClone(filled.updatedInput);
      const fn = () => connector.call('update_spreadsheet', captured);
      delayed.push(fn);
      endWrite({ ...ev, hook_event_name: 'PostToolUseFailure', error: '504 timeout' }, hooks);
      return fn;
    }
    if (mode === 'lostNotLanded') {
      endWrite({ ...ev, hook_event_name: 'PostToolUseFailure', error: '503 unavailable' }, hooks);
      return null;
    }
    const resp = connector.call('update_spreadsheet', filled.updatedInput);
    if (mode === 'lostLanded') {
      endWrite({ ...ev, hook_event_name: 'PostToolUseFailure', error: '504 timeout' }, hooks);
    } else {
      endWrite({ ...ev, hook_event_name: 'PostToolUse', tool_response: resp }, hooks);
    }
    return null;
  };

  const runToDone = ({ action = 'migrate', maxSteps = 40, onDo } = {}) => {
    let runId;
    const history = [];
    for (let i = 0; i < maxSteps; i += 1) {
      const out = step({ action, runId, confirmed: true, oldRunStopped: true });
      history.push(out.result);
      runId = out.result.runId ?? runId;
      if (out.result.step === 'do') {
        if (onDo) {
          const ctrl = onDo(out, history.length - 1);
          if (ctrl === 'stop') return { stopped: true, runId, history, last: out.result };
        } else {
          apply(out);
        }
        tick(1);
      } else if (out.result.step === 'need') {
        tick(1);
      } else if (out.result.step === 'ask' && out.result.ask === 'waitRollback') {
        tick(16);
      } else {
        return { stopped: false, runId, history, last: out.result };
      }
    }
    throw new Error(`runToDone(${action}) did not settle`);
  };

  const snapshot = (tabNames = ALL_TAB_NAMES) => ({
    tabs: Object.fromEntries(sheet.tabs.filter((t2) => tabNames.includes(t2.title)).map((t2) => [t2.title, wholeTab(t2.rows.map((r) => [...r]))])),
  });
  const version = () => tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'schemaVersion')?.[1];
  const newSession = () => { sessionNum += 1; claudeSessionId = `mig-sess-${sessionNum}`; };
  const fileObj = () => (app === 'codex'
    ? readCodex().file
    : { id: sheet.id, title: sheet.title, owner: ME, trashed: false, visibility: 'private', permissions: [{ emailAddress: ME, role: 'owner' }] });

  return { root, project, lockRoot, connector, sheet, binding, now, tick, step, apply, runToDone, snapshot, tab, version, isVersionCell, newSession, readCodex, fileObj };
}

// ============================================================================
// 1. Stop after every save, lost answers, and v1 work between tries (both apps)
// ============================================================================

for (const app of ['codex', 'claude']) {
  test(`stop after every save and finish with a rerun (${app}), including intermediate Codex cuts`, (t) => {
    // First count how many saves a clean migration takes.
    const probe = makeEnv(t, { app, tabs: baseV1Data().tabs });
    let totalSaves = 0;
    const probeDone = probe.runToDone({
      onDo: (out) => {
        totalSaves += 1;
        probe.apply(out);
      },
    });
    assert.equal(probeDone.last.step, 'done');
    assert.equal(probe.version(), '2');
    assert.ok(totalSaves >= 6, `expected at least 6 saves, got ${totalSaves}`);

    // Stop right after each save k = 1 .. totalSaves, start a new session after 16 min, and finish cleanly.
    for (let stopAfter = 1; stopAfter <= totalSaves; stopAfter += 1) {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      let seen = 0;
      env.runToDone({
        onDo: (out) => {
          seen += 1;
          env.apply(out);
          if (seen === stopAfter) return 'stop';
          return undefined;
        },
      });
      env.newSession();
      env.tick(16);
      const finished = env.runToDone();
      assert.equal(finished.last.step, 'done', `${app} stopAfter=${stopAfter}: ${finished.last.screen}`);
      assert.equal(env.version(), '2');
      const st = loadStore(env.snapshot());
      assert.equal(st.profile.schemaVersion, 2);
      assert.equal(st.jobs.every((j) => st.historyIntegrity.get(j.jobId).whole), true);
      assert.equal(st.applicationHistory.length, 5, '2 rows for j1 (1 + 2-row was) + 2 rows for j2 = 5 rows');
    }

    // In Codex, also cut Step 3 (addTab + writeHeader + insertColumns + 3 header cells) at EVERY intermediate request!
    if (app === 'codex') {
      for (let cutAt = 1; cutAt <= 5; cutAt += 1) {
        const env = makeEnv(t, {
          app: 'codex',
          tabs: baseV1Data({
            customize: (b) => { /* user column added after sheetValues */ },
          }).tabs.map((tb) => {
            if (tb.title !== 'Jobs') return tb;
            tb.rows[0].push('My Notes');
            for (let r = 1; r < tb.rows.length; r += 1) tb.rows[r].push(`keep-${r}`);
            return tb;
          }),
        });
        let didCut = false;
        env.runToDone({
          onDo: (out) => {
            if (!didCut && out.result.ops.some((o) => o.op === 'addTab')) {
              didCut = true;
              env.apply(out, { mode: 'cut', cutAt });
              return 'stop';
            }
            env.apply(out);
            return undefined;
          },
        });
        assert.equal(didCut, true);
        env.newSession();
        env.tick(16);
        const finished = env.runToDone();
        assert.equal(finished.last.step, 'done', `Codex Step 3 cutAt=${cutAt}: ${finished.last.screen}`);
        assert.equal(env.version(), '2');
        const jobsHeader = env.tab('Jobs').rows[0];
        assert.equal(jobsHeader.indexOf('My Notes') + 1, jobsHeader.indexOf('applicationStatus'), '3 cols inserted right after My Notes');
        assert.equal(env.tab('Jobs').rows[1][jobsHeader.indexOf('My Notes')], 'keep-1');
      }
    }
  });

  test(`lost answers (landed and not landed) and version 1 work between two tries (${app})`, (t) => {
    // Lost answer: both landed and not landed on every save.
    for (const lostMode of ['lostLanded', 'lostNotLanded']) {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      let runId;
      let saves = 0;
      let done = false;
      for (let i = 0; i < 60; i += 1) {
        const out = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
        runId = out.result.runId ?? runId;
        if (out.result.step === 'do') {
          saves += 1;
          if (saves % 2 === 1) {
            if (app === 'codex') {
              env.apply(out, { mode: lostMode === 'lostLanded' ? 'full' : 'drop' });
            } else {
              env.apply(out, { mode: lostMode });
              env.tick(4); // wait past Claude's 3-minute in-flight window
            }
          } else {
            env.apply(out, { mode: 'full' });
          }
          env.tick(1);
        } else if (out.result.step === 'need') {
          if (app === 'claude' && /tapjob:save:again/.test(out.result.reason ?? '')) {
            // Resend pending save via SAVE_AGAIN
            env.tick(4);
            env.newSession();
            env.tick(16);
            runId = undefined;
          } else {
            env.tick(1);
          }
        } else if (out.result.step === 'done') {
          done = true;
          break;
        } else {
          env.newSession();
          env.tick(16);
          runId = undefined;
        }
      }
      assert.equal(done, true, `${app} ${lostMode} must converge cleanly`);
      assert.equal(env.version(), '2');
      assert.equal(loadStore(env.snapshot()).applicationHistory.length, 5);
    }

    // Version 1 work between two migration tries (adds new mail entry + settles existing entry).
    const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
    let stoppedMid = false;
    env.runToDone({
      onDo: (out) => {
        env.apply(out);
        if (!stoppedMid && out.result.ops.some((o) => o.op === 'appendRows' && o.tab === APPLICATION_HISTORY_TAB)) {
          stoppedMid = true;
          return 'stop';
        }
        return undefined;
      },
    });
    assert.equal(stoppedMid, true);
    assert.equal(env.version(), '1');

    // Release stale lock and perform real v1 work in between!
    const jobsTab = env.tab('Jobs');
    const hCol = jobsTab.rows[0].indexOf('history');
    const j1Row = jobsTab.rows.find((r, i) => i > 0 && r[0] === '00000000-0000-4000-8000-000000005001');
    const j1Hist = JSON.parse(j1Row[hCol]);
    j1Row[hCol] = JSON.stringify(settleHistory(j1Hist, { outcome: 'closed', date: '2026-12-27' }, env.now()));
    const j3Row = jobsTab.rows.find((r, i) => i > 0 && r[0] === '00000000-0000-4000-8000-000000005003');
    j3Row[hCol] = JSON.stringify([{ source: 'mail', date: '2026-12-27', outcome: 'applied', confidence: 'confirmed' }]);

    env.newSession();
    env.tick(16);
    const fin = env.runToDone();
    assert.equal(fin.last.step, 'done', fin.last.screen);
    assert.equal(env.version(), '2');
    const st = loadStore(env.snapshot());
    assert.equal(st.jobs.every((j) => st.historyIntegrity.get(j.jobId).whole), true);
    const j1V2 = st.jobs.find((j) => j.jobId === '00000000-0000-4000-8000-000000005001');
    assert.ok(j1V2.history.some((e) => e.outcome === 'closed' && e.was === 'applied'));
    const j3V2 = st.jobs.find((j) => j.jobId === '00000000-0000-4000-8000-000000005003');
    assert.equal(j3V2.history.length, 1);
    assert.equal(j3V2.history[0].source, 'mail');
    assert.equal(j3V2.history[0].date, '2026-12-27');
  });
}

// ============================================================================
// 2. Late version 1 changes: before Step 5 check, between check & switch, after switch, new job
// ============================================================================

test('late v1 change before Step 5 check fails check and rerun copies it; between check and switch or after holds job and "did not apply" leaves late application', (t) => {
  // (a) Before Step 5 check -> check fails, releases lock, rerun copies change!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let injected = false;
    let sawCheckFailure = false;
    let runId;
    for (let i = 0; i < 30; i += 1) {
      const out = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
      runId = out.result.runId ?? runId;
      if (out.result.step === 'do') {
        env.apply(out);
        // Right after Step 4b (historyRows written), inject a late v1 change BEFORE Step 5 read!
        if (!injected && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.header === 'historyRows'))) {
          injected = true;
          const jTab = env.tab('Jobs');
          const j3Row = jTab.rows.find((r, i2) => i2 > 0 && r[0] === '00000000-0000-4000-8000-000000005003');
          j3Row[jTab.rows[0].indexOf('history')] = JSON.stringify([
            { source: 'mail', date: '2026-12-24', outcome: 'applied', confidence: 'confirmed' },
          ]);
        }
        env.tick(1);
      } else if (out.result.step === 'blocked') {
        sawCheckFailure = true;
        assert.equal(env.version(), '1', 'must NOT switch to v2 when Step 5 check fails');
        runId = undefined;
        env.tick(2);
      } else if (out.result.step === 'done') {
        break;
      }
    }
    assert.equal(injected, true);
    assert.equal(sawCheckFailure, true, 'Step 5 check must fail when v1 changed before check');
    assert.equal(env.version(), '2');
    const st = loadStore(env.snapshot());
    const j3 = st.jobs.find((j) => j.jobId === '00000000-0000-4000-8000-000000005003');
    assert.equal(st.historyIntegrity.get(j3.jobId).whole, true);
    assert.deepEqual(j3.history, [{ source: 'mail', date: '2026-12-24', outcome: 'applied', confidence: 'confirmed' }]);
  }

  // (b) Late v1 change BETWEEN Step 5 check and switch, AND (c) AFTER switch:
  // job is NOT whole, is HELD, late application copied with source & date, and "did not apply" leaves it!
  for (const timing of ['betweenCheckAndSwitch', 'afterSwitch']) {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    const lateEntry = { source: 'mail', date: '2026-12-23', outcome: 'applied', confidence: 'confirmed' };
    const injectLate = () => {
      const jTab = env.tab('Jobs');
      const j3Row = jTab.rows.find((r, i) => i > 0 && r[0] === '00000000-0000-4000-8000-000000005003');
      j3Row[jTab.rows[0].indexOf('history')] = JSON.stringify([lateEntry]);
    };
    let injected = false;
    const fin = env.runToDone({
      onDo: (out) => {
        const isSwitch = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2')));
        if (timing === 'betweenCheckAndSwitch' && isSwitch && !injected) {
          // Late v1 write lands right BEFORE the schemaVersion=2 write (after Step 5 read already passed)!
          injectLate();
          injected = true;
        }
        env.apply(out);
        if (timing === 'afterSwitch' && isSwitch && !injected) {
          injectLate();
          injected = true;
        }
      },
    });
    assert.equal(injected, true);
    assert.equal(fin.last.step, 'done');
    assert.equal(env.version(), '2');

    const st = loadStore(env.snapshot());
    const j3 = st.jobs.find((j) => j.jobId === '00000000-0000-4000-8000-000000005003');
    assert.equal(st.historyIntegrity.get(j3.jobId).whole, false, `${timing}: late v1 change must mark job not whole`);
    assert.ok(openHistory(j3) || priorAttempt(st, j3), `${timing}: job must be held`);

    // Copy the uncopied old-cell application via planHistoryChange -> preserves original source & date!
    const copyPlan = planHistoryChange(st, j3, { kind: 'oldCell' }, { now: env.now() });
    assert.equal(copyPlan.ok, true, copyPlan.reason);
    const copiedRow = copyPlan.saves.flatMap((s) => s.rows).find((r) => r.outcome === 'applied');
    assert.ok(copiedRow, `${timing}: late application must be copied`);
    assert.equal(copiedRow.source, 'mail');
    assert.equal(copiedRow.date, '2026-12-23');

    // Apply copyPlan to Sheet and answer "did not apply" (`notApplied`): the copied late application stays!
    const hTab = env.tab(APPLICATION_HISTORY_TAB);
    const jTab = env.tab('Jobs');
    const j3Row = jTab.rows.find((r, i) => i > 0 && r[0] === j3.jobId);
    for (const s of copyPlan.saves) {
      if (s.jobUpdate?.historyRows) j3Row[jTab.rows[0].indexOf('historyRows')] = s.jobUpdate.historyRows;
      for (const r of s.rows) hTab.rows.push(encodeRecord(APPLICATION_HISTORY_TAB, r, hTab.rows[0], { version: 2 }));
    }
    const stCopied = loadStore(env.snapshot());
    const j3Copied = stCopied.jobs.find((j) => j.jobId === j3.jobId);
    assert.equal(stCopied.historyIntegrity.get(j3.jobId).whole, false, `${timing}: job stays held until person answers`);
    const mark = buildHistoryMark(stCopied, j3Copied, { now: env.now() });
    const denyPlan = planHistoryChange(stCopied, j3Copied, { kind: 'answer', outcome: 'notApplied', date: '2026-12-27', mark }, { now: env.now() });
    assert.equal(denyPlan.ok, true, denyPlan.reason);
    for (const s of denyPlan.saves) {
      if (s.jobUpdate?.historyRows) j3Row[jTab.rows[0].indexOf('historyRows')] = s.jobUpdate.historyRows;
      for (const r of s.rows) hTab.rows.push(encodeRecord(APPLICATION_HISTORY_TAB, r, hTab.rows[0], { version: 2 }));
    }
    const stAfter = loadStore(env.snapshot());
    const j3After = stAfter.jobs.find((j) => j.jobId === j3.jobId);
    assert.equal(stAfter.historyIntegrity.get(j3.jobId).whole, true, `${timing}: job becomes whole after person answers`);
    assert.ok(j3After.history.some((e) => e.outcome === 'applied' && e.source === 'mail' && e.date === '2026-12-23'),
      `${timing}: "did not apply" must leave the copied late application`);
    assert.ok(priorAttempt(stAfter, j3After), `${timing}: job stays held after "did not apply"`);
  }

  // (d) Late v1 addition of a new job after Step 5 check -> blank historyRows -> held!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    const newJob = jobRecord('D', {
      jobId: '00000000-0000-4000-8000-000000005099',
      employer: 'Late Co',
      employerKey: 'late-co',
      title: 'Late Role',
      postingId: 'LATE-1',
      url: 'https://late.example.test/1',
      history: [],
    });
    env.runToDone({
      onDo: (out) => {
        const isSwitch = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2')));
        if (isSwitch) {
          const jTab = env.tab('Jobs');
          const row = encodeRecord('Jobs', newJob, Object.keys(TABS.Jobs.columns), { version: 1 });
          // Pad for the 3 inserted columns (all blank)
          while (row.length < jTab.rows[0].length) row.push('');
          jTab.rows.push(row);
        }
        env.apply(out);
      },
    });
    const st = loadStore(env.snapshot());
    const lateJ = st.jobs.find((j) => j.jobId === newJob.jobId);
    assert.equal(lateJ.historyRows, '');
    assert.equal(st.historyIntegrity.get(lateJ.jobId).whole, false, 'late new job with blank historyRows is not whole');
    assert.ok(openHistory(lateJ), 'late new job is held');
  }
});

// ============================================================================
// 3. Mixed-version reads, writer/epoch, >500 rows, lost notKept replacement
// ============================================================================

test('mixed-version reads with same grid size, changed writer/epoch, >500 rows, invalid v1 entry, and lost notKept replacement', (t) => {
  // (a) Mixed-version read: Profile=1 with filled v2 readable columns in our owned columns
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    env.runToDone();
    assert.equal(env.version(), '2');
    // Corrupt read to report Profile schemaVersion=1 while Jobs still has filled applicationStatus/employerHistory!
    const data = env.readCodex();
    const profVals = data.tabs.Profile.pages[0].values.map((r) => [...r]);
    profVals.find((r, i) => i > 0 && r[0] === 'schemaVersion')[1] = '1';
    data.tabs.Profile.pages[0].values = profVals;
    const res = planMigration({
      project: env.project, action: 'migrate', confirmed: true,
      capabilities: MIGRATE_CAPABILITIES, interpretsInput: false, accounts: [ME], ...data,
    }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(res.step, 'blocked');
    assert.match(res.screen, /mixed versions/i);
  }

  // (b) Mixed-version read: Profile=2 while Jobs misses historyRows (same grid size)
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let pausedBeforeSwitch = false;
    env.runToDone({
      onDo: (out) => {
        if (!pausedBeforeSwitch && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.header === 'historyRows'))) {
          pausedBeforeSwitch = true;
          return 'stop';
        }
        env.apply(out);
        return undefined;
      },
    });
    assert.equal(pausedBeforeSwitch, true);
    const data = env.readCodex();
    const profVals = data.tabs.Profile.pages[0].values.map((r) => [...r]);
    profVals.find((r, i) => i > 0 && r[0] === 'schemaVersion')[1] = '2';
    data.tabs.Profile.pages[0].values = profVals;
    const res = planMigration({
      project: env.project, action: 'migrate', confirmed: true,
      capabilities: MIGRATE_CAPABILITIES, interpretsInput: false, accounts: [ME], ...data,
    }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(res.step, 'blocked');
    assert.match(res.screen, /mixed versions/i);
  }

  // (c) Changed writer deviceId or writerEpoch -> refused before any change
  for (const override of [{ deviceId: OTHER_DEVICE }, { writerEpoch: 99 }]) {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs, bindingExtra: override });
    const before = JSON.stringify(env.sheet.tabs);
    const out = env.step({ action: 'migrate', confirmed: true });
    assert.equal(out.result.step, 'blocked');
    assert.equal(JSON.stringify(env.sheet.tabs), before);
  }

  // (d) Job needing > 500 rows (251 `was` entries = 502 rows) -> refused in Step 1 before any change
  {
    const data = baseV1Data({
      customize: (b) => {
        b.Jobs[0].history = Array.from({ length: 251 }, (_, i) => ({
          source: 'mail', date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', was: `applied-${i}`,
        }));
      },
    });
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
    const before = JSON.stringify(env.sheet.tabs);
    const out = env.step({ action: 'migrate', confirmed: true });
    assert.equal(out.result.step, 'blocked');
    assert.match(out.result.screen, /500/);
    assert.equal(JSON.stringify(env.sheet.tabs), before);
  }

  // (e) Unknown field or reserved confidence 'notKept' in v1 entry -> refused before any change
  for (const badEntry of [
    { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', extraField: 'nope' },
    { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: NOT_KEPT },
  ]) {
    const data = baseV1Data({ customize: (b) => { b.Jobs[0].history = [badEntry]; } });
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
    const before = JSON.stringify(env.sheet.tabs);
    const out = env.step({ action: 'migrate', confirmed: true });
    assert.equal(out.result.step, 'blocked');
    assert.equal(JSON.stringify(env.sheet.tabs), before);
  }

  // (f) Lost replacement of a `notKept` row after migration -> job is not whole, notKept counts as doubtful (holds job & employer)
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    env.runToDone();
    const hTab = env.tab(APPLICATION_HISTORY_TAB);
    const repCol = hTab.rows[0].indexOf('replaces');
    const confCol = hTab.rows[0].indexOf('confidence');
    const notKeptRow = hTab.rows.find((r, i) => i > 0 && r[confCol] === NOT_KEPT);
    assert.ok(notKeptRow, 'migrated was entry must create a notKept row');
    // Delete the replacing row pointing at the notKept row!
    const replacerIdx = hTab.rows.findIndex((r, i) => i > 0 && String(r[repCol]).includes(notKeptRow[0]));
    assert.ok(replacerIdx > 0);
    hTab.rows.splice(replacerIdx, 1);
    const st = loadStore(env.snapshot());
    const j1 = st.jobs.find((j) => j.jobId === '00000000-0000-4000-8000-000000005001');
    assert.equal(st.historyIntegrity.get(j1.jobId).whole, false, 'lost replacement of notKept row makes job not whole');
    assert.equal(openHistory(j1), true, 'lost replacement of notKept row counts as doubtful and holds job');
    assert.ok(employerReservation(st, j1, { now: env.now() }), 'employer stays held');
  }
});

// ============================================================================
// 4. Person's own tabs/columns, empty v2-headed tab, chart tab, other Sheet record,
//    lost ownership record, narrow grid, open attempt, unfinished setup
// ============================================================================

test('person tabs/columns, chart tab, foreign/lost ownership record, open attempt, unfinished setup refuse cleanly; narrow grid and user columns migrate intact', (t) => {
  // (a) Person's own tab named ApplicationHistory (with own data) -> refused, untouched
  {
    const data = baseV1Data({
      extraTabs: [{ sheetId: 901, title: APPLICATION_HISTORY_TAB, rowCount: 20, columnCount: 12, rows: [['MyCol'], ['KeepMe']] }],
    });
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
    const before = JSON.stringify(env.sheet.tabs);
    const out = env.step({ action: 'migrate', confirmed: true });
    assert.equal(out.result.step, 'blocked');
    assert.equal(JSON.stringify(env.sheet.tabs), before);
  }

  // (b) Person's own EMPTY tab named ApplicationHistory with our EXACT headings -> refused, untouched
  {
    const histHeaders = Object.keys(tabsForVersion(2).ApplicationHistory.columns);
    const data = baseV1Data({
      extraTabs: [{ sheetId: 902, title: APPLICATION_HISTORY_TAB, rowCount: 20, columnCount: 12, rows: [histHeaders] }],
    });
    const env = makeEnv(t, { app: 'claude', tabs: data.tabs });
    const before = JSON.stringify(env.sheet.tabs);
    const out = env.step({ action: 'migrate', confirmed: true });
    assert.equal(out.result.step, 'blocked');
    assert.equal(JSON.stringify(env.sheet.tabs), before);
  }

  // (c) Chart tab named ApplicationHistory -> refused, untouched
  {
    const data = baseV1Data({
      extraTabs: [{ sheetId: 903, title: APPLICATION_HISTORY_TAB, chart: true }],
    });
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
    const before = JSON.stringify(env.sheet.tabs);
    const out = env.step({ action: 'migrate', confirmed: true });
    assert.equal(out.result.step, 'blocked');
    assert.equal(JSON.stringify(env.sheet.tabs), before);
  }

  // (d) Person's own column named applicationStatus / employerHistory / historyRows -> refused, untouched
  for (const colName of ['applicationStatus', 'employerHistory', 'historyRows']) {
    const data = baseV1Data();
    const jTab = data.tabs.find((x) => x.title === 'Jobs');
    jTab.rows[0].push(colName);
    jTab.rows[1].push('mine');
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
    const before = JSON.stringify(env.sheet.tabs);
    const out = env.step({ action: 'migrate', confirmed: true });
    assert.equal(out.result.step, 'blocked');
    assert.equal(JSON.stringify(env.sheet.tabs), before);
  }

  // (e) Ownership record from ANOTHER Sheet -> refused, untouched
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    writeFileSync(join(env.project, '.tapjob', 'migration.json'), JSON.stringify({
      version: 1, sheetId: 'other-sheet-999', tabId: 123456,
      columns: { startIndex: 23, applicationStatus: 23, employerHistory: 24, historyRows: 25 },
      jobsHeaderBefore: [], rowDigests: {}, state: 'migrating',
    }));
    const before = JSON.stringify(env.sheet.tabs);
    const out = env.step({ action: 'migrate', confirmed: true });
    assert.equal(out.result.step, 'blocked');
    assert.match(out.result.screen, /another Sheet/i);
    assert.equal(JSON.stringify(env.sheet.tabs), before);
  }

  // (f) Lost ownership record after Step 3 created tab & columns -> refused, untouched
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    env.runToDone({
      onDo: (out) => {
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'addTab')) return 'stop';
        return undefined;
      },
    });
    rmSync(join(env.project, '.tapjob', 'migration.json'));
    const before = JSON.stringify(env.sheet.tabs);
    env.newSession();
    env.tick(16);
    const out = env.step({ action: 'migrate', confirmed: true, oldRunStopped: true });
    assert.equal(out.result.step, 'blocked');
    assert.match(out.result.screen, /no migration ownership record/i);
    assert.equal(JSON.stringify(env.sheet.tabs), before);
  }

  // (g) Open attempt (`submitting`) -> refused before any change
  {
    const data = baseV1Data({ customize: (b) => { b.Applications[0].state = 'submitting'; } });
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
    const before = JSON.stringify(env.sheet.tabs);
    const out = env.step({ action: 'migrate', confirmed: true });
    assert.equal(out.result.step, 'blocked');
    assert.match(out.result.screen, /attempt is still open/i);
    assert.equal(JSON.stringify(env.sheet.tabs), before);
  }

  // (h) Unfinished setup (`setupComplete: false`) -> refused before any change
  {
    const data = baseV1Data({
      customize: (b) => {
        b.Profile.find((p) => p.key === 'setupComplete').value = 'false';
      },
    });
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
    const before = JSON.stringify(env.sheet.tabs);
    const out = env.step({ action: 'migrate', confirmed: true });
    assert.equal(out.result.step, 'blocked');
    assert.match(out.result.screen, /Setup is not finished/i);
    assert.equal(JSON.stringify(env.sheet.tabs), before);
  }

  // (i) Narrow grid (exact 23-col Jobs) + user headed & unheaded columns -> migrates cleanly on BOTH apps!
  for (const app of ['codex', 'claude']) {
    // Narrow 23-column grid
    const narrowData = baseV1Data();
    const narrowJobs = narrowData.tabs.find((x) => x.title === 'Jobs');
    narrowJobs.columnCount = narrowJobs.rows[0].length; // exact 23
    const envNarrow = makeEnv(t, { app, tabs: narrowData.tabs });
    const doneNarrow = envNarrow.runToDone();
    assert.equal(doneNarrow.last.step, 'done', `${app} narrow grid: ${doneNarrow.last.screen}`);
    assert.equal(envNarrow.tab('Jobs').columnCount, 26);
    assert.equal(envNarrow.version(), '2');

    // User headed column + unheaded column after it
    const userData = baseV1Data();
    const userJobs = userData.tabs.find((x) => x.title === 'Jobs');
    userJobs.rows[0].push('Personal Rank');
    for (let r = 1; r < userJobs.rows.length; r += 1) {
      userJobs.rows[r].push(`rank-${r}`);
      userJobs.rows[r].push(`unheaded-${r}`);
    }
    userJobs.columnCount = 30;
    const envUser = makeEnv(t, { app, tabs: userData.tabs });
    const doneUser = envUser.runToDone();
    assert.equal(doneUser.last.step, 'done', `${app} user cols: ${doneUser.last.screen}`);
    const hdr = envUser.tab('Jobs').rows[0];
    assert.equal(hdr[23], 'Personal Rank');
    assert.deepEqual(hdr.slice(24, 27), ['applicationStatus', 'employerHistory', 'historyRows']);
    assert.equal(envUser.tab('Jobs').rows[1][23], 'rank-1');
    assert.equal(envUser.tab('Jobs').rows[1][27], 'unheaded-1', 'unheaded user cell shifted intact');
  }
});

// ============================================================================
// 5. Row-by-row round-trip: migrate -> way back -> v1 settle replaced entry -> migrate again
// ============================================================================

test('row-by-row ApplicationHistory and site warnings preserved across migrate -> way back -> v1 settle replaced entry -> second migration', (t) => {
  const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
  // 1st migration
  assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
  assert.equal(env.version(), '2');
  const histAfterFirst = env.tab(APPLICATION_HISTORY_TAB).rows.map((r) => [...r]);
  const appAfterFirst = env.tab('Applications').rows.map((r) => [...r]);
  assert.equal(histAfterFirst.length, 6); // header + 5 rows

  // Way back to v1
  env.tick(2);
  assert.equal(env.runToDone({ action: 'rollback' }).last.step, 'done');
  assert.equal(env.version(), '1');
  // Every ApplicationHistory row and every site warning stayed intact!
  assert.deepEqual(env.tab(APPLICATION_HISTORY_TAB).rows, histAfterFirst);
  assert.deepEqual(env.tab('Applications').rows, appAfterFirst);

  // Version 1 work settles an ALREADY-REPLACED entry (j1 entry 2: rejected, was: applied -> closed, was: applied)
  const jTab = env.tab('Jobs');
  const hCol = jTab.rows[0].indexOf('history');
  const j1Row = jTab.rows.find((r, i) => i > 0 && r[0] === '00000000-0000-4000-8000-000000005001');
  const beforeSettle = JSON.parse(j1Row[hCol]);
  const afterSettle = settleHistory(beforeSettle, { outcome: 'closed', date: '2026-12-27' }, env.now());
  j1Row[hCol] = JSON.stringify(afterSettle);

  // 2nd migration
  env.tick(2);
  assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
  assert.equal(env.version(), '2');

  const histAfterSecond = env.tab(APPLICATION_HISTORY_TAB).rows;
  // Every single row from the 1st migration MUST still exist row-for-row in its exact slot!
  for (let i = 0; i < histAfterFirst.length; i += 1) {
    assert.deepEqual(histAfterSecond[i], histAfterFirst[i], `row ${i} from first migration must not be lost or altered`);
  }
  assert.ok(histAfterSecond.length > histAfterFirst.length, 'second migration appends replacing + settled rows');
  assert.deepEqual(env.tab('Applications').rows, appAfterFirst, 'site warnings in Applications untouched');

  // Verify the v2 store matches v1 JSON 1-to-1 and every job is whole!
  const stV2 = loadStore(env.snapshot());
  assert.equal(stV2.jobs.every((j) => stV2.historyIntegrity.get(j.jobId).whole), true);
  const j1V2 = stV2.jobs.find((j) => j.jobId === '00000000-0000-4000-8000-000000005001');
  assert.deepEqual(j1V2.history, afterSettle);
});

// ============================================================================
// 6. Way back: stop at each step, delay 2-to-1 and 1, supervised recovery, refuse after new event & on brand-new v2
// ============================================================================

for (const app of ['codex', 'claude']) {
  test(`way back stops at every step, delays version saves, never hides history, and refuses after new v2 event (${app})`, (t) => {
    // (a) Stop after each rollback save and finish in a new session
    const probe = makeEnv(t, { app, tabs: baseV1Data().tabs });
    assert.equal(probe.runToDone({ action: 'migrate' }).last.step, 'done');
    let rbSaves = 0;
    assert.equal(probe.runToDone({
      action: 'rollback',
      onDo: (out) => { rbSaves += 1; probe.apply(out); },
    }).last.step, 'done');
    assert.ok(rbSaves >= 4);

    for (let stopAfter = 1; stopAfter <= rbSaves; stopAfter += 1) {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
      let seen = 0;
      env.runToDone({
        action: 'rollback',
        onDo: (out) => {
          seen += 1;
          env.apply(out);
          if (seen === stopAfter) return 'stop';
          return undefined;
        },
      });
      env.newSession();
      env.tick(16);
      const fin = env.runToDone({ action: 'rollback' });
      assert.equal(fin.last.step, 'done', `${app} rollback stopAfter=${stopAfter}: ${fin.last.screen}`);
      assert.equal(env.version(), '1');
    }

    // (b) Delayed `2-to-1`: lands AFTER another session recorded a new v2 event -> normal steps refuse `2-to-1`,
    //     way back sees history changed (sendingOne=false), restores `2` alone and refills readable columns -> NO history hidden!
    {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
      const delayed = [];
      env.runToDone({
        action: 'rollback',
        onDo: (out) => {
          const isTwoToOne = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2-to-1')));
          if (isTwoToOne) {
            env.apply(out, { mode: 'delay', delayed });
            return 'stop';
          }
          env.apply(out);
          return undefined;
        },
      });
      assert.equal(delayed.length, 1);
      assert.equal(env.version(), '2');

      // Another session records a new v2 event on j3!
      const st2 = loadStore(env.snapshot());
      const j3 = st2.jobs.find((j) => j.jobId === '00000000-0000-4000-8000-000000005003');
      const plan = planHistoryChange(st2, j3, {
        kind: 'evidence',
        entries: [{ source: 'mail', date: '2026-12-27', outcome: 'applied', confidence: 'confirmed' }],
      }, { now: env.now() });
      assert.equal(plan.ok, true);
      const hTab = env.tab(APPLICATION_HISTORY_TAB);
      const jTab = env.tab('Jobs');
      const j3Row = jTab.rows.find((r, i) => i > 0 && r[0] === j3.jobId);
      j3Row[jTab.rows[0].indexOf('historyRows')] = plan.saves[0].jobUpdate.historyRows;
      for (const r of plan.saves[0].rows) hTab.rows.push(encodeRecord(APPLICATION_HISTORY_TAB, r, hTab.rows[0], { version: 2 }));

      // Now the delayed `2-to-1` lands!
      delayed.shift()();
      assert.equal(env.version(), '2-to-1');

      // Normal steps MUST refuse `2-to-1`!
      assert.throws(() => loadStore(env.snapshot()), (e) => e.code === 'SCHEMA_VERSION');
      assert.equal(find('check', { root: env.project, binding: env.binding, accounts: [ME], file: env.fileObj(), tabs: env.snapshot().tabs, now: env.now() }, { lockRoot: env.lockRoot }).ok, false);
      assert.equal(statusScreen({ root: env.project, binding: env.binding, accounts: [ME], file: env.fileObj(), tabs: env.snapshot().tabs, now: env.now() }, { lockRoot: env.lockRoot }).blocked, true);

      // Way back runs after 16 min -> sees new v2 event (sendingOne is false), restores version 2 & readable columns, then stops!
      env.newSession();
      env.tick(16);
      const recovered = env.runToDone({ action: 'rollback' });
      assert.equal(recovered.last.step, 'blocked');
      assert.match(recovered.last.screen, /returned safely to version 2/i);
      assert.equal(env.version(), '2');
      const stAfter = loadStore(env.snapshot());
      const j3After = stAfter.jobs.find((j) => j.jobId === j3.jobId);
      assert.equal(j3After.history.length, 1, 'new v2 event is preserved and never hidden');
      assert.ok(j3After.applicationStatus && j3After.applicationStatus !== '', 'readable column refilled');

      // Trying way back again now refuses immediately because of the new v2 event!
      const again = env.step({ action: 'rollback', confirmed: true });
      assert.equal(again.result.step, 'blocked');
    }

    // (c) Delayed `'1'` save (`sendingOne: true` already recorded): stops for supervised recovery (NEVER flips back to `2`!)
    {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
      const delayed = [];
      env.runToDone({
        action: 'rollback',
        onDo: (out) => {
          const isOne = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '1')));
          if (isOne) {
            env.apply(out, { mode: 'delay', delayed });
            return 'stop';
          }
          env.apply(out);
          return undefined;
        },
      });
      assert.equal(delayed.length, 1);
      assert.equal(env.version(), '2-to-1');
      // Corrupt / add a new row while `2-to-1` stands and `sendingOne: true` is recorded -> MUST stop for supervised recovery!
      const jTab = env.tab('Jobs');
      const j3Row = jTab.rows.find((r, i) => i > 0 && r[0] === '00000000-0000-4000-8000-000000005003');
      j3Row[jTab.rows[0].indexOf('history')] = JSON.stringify([{ source: 'mail', date: '2026-12-27', outcome: 'applied', confidence: 'confirmed' }]);
      env.newSession();
      env.tick(16);
      const stopRes = env.step({ action: 'rollback', confirmed: true, oldRunStopped: true });
      assert.equal(stopRes.result.step, 'blocked');
      assert.match(stopRes.result.screen, /supervised recovery/i);
      assert.equal(env.version(), '2-to-1', 'must NEVER flip back to 2 once sendingOne is true');
    }
  });
}

test('brand-new version 2 Sheet (no history column) refuses way back; 2-to-1 with no ownership record stops for supervised recovery', (t) => {
  // Brand-new v2 Sheet
  const baseV2 = recordsV2();
  baseV2.Profile = baseV2.Profile.filter((p) => p.key !== 'lock');
  baseV2.Profile.push({ key: 'lock', value: '', scope: '', source: 'setup', updatedAt: AT });
  const tabsV2 = ALL_TAB_NAMES.map((title, idx) => {
    const rows = sheetValues(title, baseV2[title] ?? [], { version: 2, includeOldHistory: false });
    return { sheetId: idx + 10, title, rowCount: 50, columnCount: Math.max(26, rows[0].length), rows };
  });
  const env = makeEnv(t, { app: 'codex', tabs: tabsV2 });
  const rb = env.step({ action: 'rollback', confirmed: true });
  assert.equal(rb.result.step, 'blocked');
  assert.match(rb.result.screen, /no way back/i);

  // `2-to-1` with no ownership record -> stops for supervised recovery
  const data = baseV1Data();
  const env2 = makeEnv(t, { app: 'codex', tabs: data.tabs });
  env2.runToDone({ action: 'migrate' });
  env2.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'schemaVersion')[1] = '2-to-1';
  rmSync(join(env2.project, '.tapjob', 'migration.json'));
  const rb2 = env2.step({ action: 'rollback', confirmed: true });
  assert.equal(rb2.result.step, 'blocked');
  assert.match(rb2.result.screen, /supervised recovery|no migration ownership record/i);
});

// ============================================================================
// 7. Pre-plan code (versions:[1]) on half-copied Sheet & installer compatibility
// ============================================================================

test('pre-plan code (versions:[1]) works on half-copied Sheet and refuses 2 and 2-to-1; installer checks schema-compat', (t) => {
  const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
  // Stop right after Step 4a (ApplicationHistory exists + 3 inserted Jobs cols + rows copied, schemaVersion still 1)
  env.runToDone({
    onDo: (out) => {
      env.apply(out);
      if (out.result.ops.some((o) => o.op === 'appendRows' && o.tab === APPLICATION_HISTORY_TAB)) return 'stop';
      return undefined;
    },
  });
  assert.equal(env.version(), '1');
  assert.ok(env.tab(APPLICATION_HISTORY_TAB));
  // Clear lock so pre-plan status/find can run
  env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1] = '';

  const snapV1Only = env.snapshot(TAB_NAMES);
  const prePlanStore = loadStore(snapV1Only, { tabs: TAB_NAMES, versions: [1] });
  assert.equal(prePlanStore.profile.schemaVersion, 1);
  assert.equal(prePlanStore.jobs.length, 3);
  const stRes = statusScreen({
    root: env.project, binding: env.binding, accounts: [ME], file: env.fileObj(), tabs: snapV1Only.tabs, now: env.now(),
  }, { lockRoot: env.lockRoot, versions: [1] });
  assert.equal(stRes.blocked, false, stRes.reason);

  // Pre-plan code refuses `2` and `2-to-1`
  for (const badVer of ['2', '2-to-1']) {
    const modSnap = env.snapshot(TAB_NAMES);
    modSnap.tabs.Profile.pages[0].values.find((r, i) => i > 0 && r[0] === 'schemaVersion')[1] = badVer;
    assert.throws(() => loadStore(modSnap, { tabs: TAB_NAMES, versions: [1] }), (e) => e.code === 'SCHEMA_VERSION');
  }

  // Real installer (`install/tapjob-install.mjs`) with an isolated local git repo containing a pre-plan commit (`[1]`) and current (`[1, 2]`)
  const tmp = mkdtempSync(join(tmpdir(), 'tapjob-inst-compat-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const remote = join(tmp, 'remote.git');
  const seed = join(tmp, 'seed');
  const clone = join(tmp, 'clone');
  const git = (cwd, ...args) => execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.test', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.test' },
  }).trim();
  git(tmp, 'init', '--bare', remote);
  git(tmp, 'clone', remote, seed);
  mkdirSync(join(seed, 'install'), { recursive: true });
  mkdirSync(join(seed, 'skills', 'shared'), { recursive: true });
  mkdirSync(join(seed, 'skills', 'tapjob-status'), { recursive: true });
  writeFileSync(join(seed, 'install', 'tapjob-install.mjs'), readFileSync(INSTALLER_CLI, 'utf8'));
  writeFileSync(join(seed, 'skills', 'shared', 'note.md'), 'hi\n');
  writeFileSync(join(seed, 'skills', 'tapjob-status', 'SKILL.md'), '---\nname: tapjob-status\n---\n');
  // Commit 1: pre-plan schema-compat [1]
  writeFileSync(join(seed, 'install', 'schema-compat.json'), JSON.stringify({ schemaVersions: [1] }) + '\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'pre-plan');
  const prePlanRev = git(seed, 'rev-parse', 'HEAD');
  // Commit 2: current schema-compat [1, 2]
  writeFileSync(join(seed, 'install', 'schema-compat.json'), readFileSync(join(REPO_ROOT, 'install', 'schema-compat.json'), 'utf8'));
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'slice-3');
  git(seed, 'push', '-u', 'origin', 'HEAD:master');
  git(tmp, 'clone', remote, clone);

  const cloneInst = join(clone, 'install', 'tapjob-install.mjs');
  const runInst = (args) => spawnSync(process.execPath, [cloneInst, ...args], { encoding: 'utf8' });
  const proj1 = join(tmp, 'p1');
  const proj2 = join(tmp, 'p2');
  const projBad = join(tmp, 'pBad');
  const proj3 = join(tmp, 'p3');
  for (const p of [proj1, proj2, projBad, proj3]) mkdirSync(p, { recursive: true });
  const i1 = runInst(['install', '--data', proj1, '--origin', remote, '--sheet-schema', '1', '--copy']);
  assert.equal(i1.status, 0, i1.stderr + i1.stdout);
  const i2 = runInst(['install', '--data', proj2, '--origin', remote, '--sheet-schema', '2', '--copy']);
  assert.equal(i2.status, 0, i2.stderr + i2.stdout);
  assert.notEqual(runInst(['install', '--data', projBad, '--origin', remote, '--sheet-schema', '2-to-1', '--copy']).status, 0);
  assert.notEqual(runInst(['install', '--data', proj3, '--origin', remote, '--sheet-schema', '3', '--copy']).status, 0);
  // Pre-plan revision refuses rollback with --sheet-schema 2, accepts --sheet-schema 1!
  const rb2 = runInst(['rollback', '--data', proj2, '--to', prePlanRev, '--idle', '--sheet-schema', '2']);
  assert.notEqual(rb2.status, 0);
  assert.match(rb2.stderr + rb2.stdout, /does not support Sheet schema 2/);
});

// ============================================================================
// 8. Setup: v1 untouched, interrupted pre-version setup upgrades to v2, second machine adopts v1 & v2
// ============================================================================

test('setup leaves existing v1 Sheet untouched, upgrades interrupted pre-version setup to v2, and adopts both v1 and v2 on a second machine', (t) => {
  // (a) Existing v1 Sheet -> setup never adds ApplicationHistory or changes headers
  {
    const env = makeEnv(t, {
      app: 'codex',
      tabs: baseV1Data({
        customize: (b) => {
          const d = b.Profile.find((p) => p.key === 'resumeDigest');
          if (d) d.value = sha256('pdf');
        },
      }).tabs,
    });
    const beforeTabs = env.sheet.tabs.map((x) => x.title);
    const data = env.readCodex();
    const res = planSetup({
      project: env.project, capabilities: SETUP_CAPABILITIES, interpretsInput: false,
      accounts: { drive: [ME], gmail: [ME] }, name: 'Sam Example', resumeFile: env.binding.resumeFile, resumeName: 'resume.pdf',
      facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles',
      file: data.file, tabNames: data.tabNames, tabs: data.tabs,
    }, { lockRoot: env.lockRoot, now: env.now() });
    assert.ok(['ask', 'done'].includes(res.step), res.screen);
    assert.ok(!(res.ops ?? []).some((o) => o.tab === APPLICATION_HISTORY_TAB || o.tab === 'Jobs'), 'setup must never add ApplicationHistory or alter v1 Jobs');
    assert.deepEqual(env.sheet.tabs.map((x) => x.title), beforeTabs);
    assert.ok(!env.tab(APPLICATION_HISTORY_TAB), 'setup must NEVER add ApplicationHistory to a v1 Sheet');
  }

  // (b) Interrupted pre-version setup with old v1 Jobs headers and NO non-Profile records -> upgrades to v2 headers + adds ApplicationHistory
  {
    const root = mkdtempSync(join(tmpdir(), 'tapjob-setup-upgrade-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const project = join(root, 'project');
    const lockRoot = join(root, 'locks');
    mkdirSync(join(project, '.tapjob'), { recursive: true });
    mkdirSync(lockRoot, { recursive: true });
    writeFileSync(join(project, '.tapjob', 'install.json'), JSON.stringify({ revision: 'a'.repeat(40), entries: { shared: true, 'tapjob-setup': true } }));
    const resume = join(root, 'resume.pdf');
    writeFileSync(resume, 'pdf');

    const tabs = TAB_NAMES.map((title, idx) => ({
      sheetId: idx + 10, title, rowCount: 50, columnCount: 26,
      rows: [Object.keys(TABS[title].columns)],
    }));
    const connector = createConnector({ gmail: [{ link_id: 'g1', address: ME }], drive: [{ link_id: 'd1', address: ME }] });
    const sheet = connector.add(ME, 'Tapjob - Sam Example', { tabs });
    writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify({
      bindingVersion: 1, mailbox: ME, profileId: ids.profile, sheetId: sheet.id,
      deviceId: ids.device, writerEpoch: 1, active: true, resumeFile: resume, installedRevision: 'a'.repeat(40),
    }));
    const meta = connector.call('google_drive_get_file_metadata', { link_id: 'd1', fileId: sheet.id });
    const search = (trashed) => {
      const query = `name = 'Tapjob - Sam Example' and trashed = ${trashed}`;
      const r = connector.call('google_drive_search', { link_id: 'd1', query });
      return { query, pages: [{ pageToken: null, files: r.files, nextPageToken: null }] };
    };
    const file = { ...meta, searches: { active: search(false), trashed: search(true) } };
    const snap = () => Object.fromEntries(sheet.tabs.map((tb) => [tb.title, wholeTab(tb.rows)]));

    const firstRes = planSetup({
      project, capabilities: SETUP_CAPABILITIES, interpretsInput: false, accounts: { drive: [ME], gmail: [ME] },
      name: 'Sam Example', resumeFile: resume, resumeName: 'resume.pdf',
      facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles',
      file, tabNames: sheet.tabs.map((x) => x.title), tabs: snap(),
    }, { lockRoot, now: AT });
    const res = firstRes.step === 'need'
      ? planSetup({
        project, runId: firstRes.runId, capabilities: SETUP_CAPABILITIES, interpretsInput: false, accounts: { drive: [ME], gmail: [ME] },
        name: 'Sam Example', resumeFile: resume, resumeName: 'resume.pdf',
        facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles',
        file, tabNames: sheet.tabs.map((x) => x.title), tabs: snap(),
      }, { lockRoot, now: AT })
      : firstRes;
    assert.equal(res.step, 'do', JSON.stringify(res));
    assert.ok(res.ops.some((o) => o.op === 'addTab' && o.tab === APPLICATION_HISTORY_TAB), 'adds ApplicationHistory');
    assert.ok(res.ops.some((o) => o.op === 'writeHeader' && o.tab === 'Jobs' && o.header.includes('historyRows') && !o.header.includes('history')),
      'replaces v1 Jobs headers with v2 headers (no history column)');
  }

  // (c) Binding a second machine (`adoptExisting`) accepts BOTH v1 and v2, refuses `2-to-1`
  for (const ver of [1, 2, '2-to-1']) {
    const root = mkdtempSync(join(tmpdir(), `tapjob-adopt-v${ver}-`));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const project = join(root, 'project');
    const lockRoot = join(root, 'locks');
    mkdirSync(join(project, '.tapjob'), { recursive: true });
    mkdirSync(lockRoot, { recursive: true });
    writeFileSync(join(project, '.tapjob', 'install.json'), JSON.stringify({ revision: 'a'.repeat(40), entries: { shared: true, 'tapjob-setup': true } }));
    const resume = join(root, 'resume.pdf');
    writeFileSync(resume, 'pdf');

    const base = ver === 1 ? records() : recordsV2();
    base.Profile = base.Profile.filter((p) => p.key !== 'lock' && p.key !== 'schemaVersion');
    base.Profile.push({ key: 'schemaVersion', value: String(ver), scope: '', source: 'setup', updatedAt: AT });
    const tabList = ver === 1 ? TAB_NAMES : ALL_TAB_NAMES;
    const tabs = tabList.map((title, idx) => ({
      sheetId: idx + 10, title, rowCount: 50, columnCount: 26,
      rows: sheetValues(title, base[title] ?? [], { version: ver === 1 ? 1 : 2, includeOldHistory: ver === 1 }),
    }));
    const connector = createConnector({ gmail: [{ link_id: 'g1', address: ME }], drive: [{ link_id: 'd1', address: ME }] });
    const sheet = connector.add(ME, 'Tapjob - Sam Example', { tabs });
    writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify({
      bindingVersion: 1, mailbox: ME, profileId: ids.profile, sheetId: sheet.id,
      deviceId: ids.device, writerEpoch: 1, active: true, resumeFile: resume, installedRevision: 'a'.repeat(40),
    }));
    const meta = connector.call('google_drive_get_file_metadata', { link_id: 'd1', fileId: sheet.id });
    const search = (trashed) => {
      const query = `name = 'Tapjob - Sam Example' and trashed = ${trashed}`;
      const r = connector.call('google_drive_search', { link_id: 'd1', query });
      return { query, pages: [{ pageToken: null, files: r.files, nextPageToken: null }] };
    };
    const file = { ...meta, searches: { active: search(false), trashed: search(true) } };
    const snap = Object.fromEntries(sheet.tabs.map((tb) => [tb.title, wholeTab(tb.rows)]));
    const found = {
      searches: file.searches,
      files: [{ ...meta, searches: file.searches }],
    };

    const res = planSetup({
      project, capabilities: SETUP_CAPABILITIES, interpretsInput: false, accounts: { drive: [ME], gmail: [ME] },
      name: 'Sam Example', resumeFile: resume, resumeName: 'resume.pdf',
      facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles',
      useExisting: sheet.id, found, file, tabNames: sheet.tabs.map((x) => x.title), tabs: snap,
    }, { lockRoot, now: AT });
    if (ver === '2-to-1') {
      assert.equal(res.step, 'blocked', 'adoptExisting must refuse 2-to-1');
    } else {
      assert.ok(['ask', 'done'].includes(res.step), `adoptExisting must accept v${ver}: ${res.screen}`);
      assert.equal(JSON.parse(readFileSync(join(project, '.tapjob', 'binding.json'), 'utf8')).sheetId, sheet.id);
    }
  }
});

// ============================================================================
// 9. Tab ID capability check (both Codex and Claude)
// ============================================================================

for (const app of ['codex', 'claude']) {
  test(`tool that cannot give or set tab IDs refuses before any change (${app})`, (t) => {
    for (const dropCap of ['tabIds', 'setTabId', 'insertColumns']) {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      const before = JSON.stringify(env.sheet.tabs);
      const caps = (app === 'codex' ? MIGRATE_CAPABILITIES : MIGRATE_CAPABILITIES.filter((c) => c !== 'accountMetadata'))
        .filter((c) => c !== dropCap);
      const out = env.step({ action: 'migrate', confirmed: true, capabilities: caps });
      assert.equal(out.result.step, 'blocked', `${app} missing ${dropCap} must block`);
      assert.equal(JSON.stringify(env.sheet.tabs), before);
    }

    // Missing numeric tabIds in Codex metadata
    if (app === 'codex') {
      const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
      const before = JSON.stringify(env.sheet.tabs);
      const out = env.step({ action: 'migrate', confirmed: true, overrides: { tabIds: undefined } });
      assert.equal(out.result.step, 'blocked');
      assert.match(out.result.screen, /numeric tab IDs/i);
      assert.equal(JSON.stringify(env.sheet.tabs), before);
    }
  });
}

// ============================================================================
// 10. Copy-folder mark (`"copy": true` in .tapjob/binding.json):
//     migrate.mjs works (even with non-"Tapjob - " title); EVERY other step refuses!
// ============================================================================

test('copy-marked folder works in migrate.mjs (even with non-Tapjob title) and is refused by every other step', (t) => {
  const env = makeEnv(t, {
    app: 'codex',
    title: 'Private Rehearsal Copy 2026', // deliberately NOT starting with "Tapjob - "
    tabs: baseV1Data().tabs,
    bindingExtra: { copy: true },
  });

  // (a) migrate.mjs succeeds on the copy-marked folder (and way back succeeds too!)
  const done = env.runToDone({ action: 'migrate' });
  assert.equal(done.last.step, 'done', done.last.screen);
  assert.equal(env.version(), '2');
  const rb = env.runToDone({ action: 'rollback' });
  assert.equal(rb.last.step, 'done', rb.last.screen);
  assert.equal(env.version(), '1');

  // (b) EVERY other step refuses to work in a copy-marked folder!
  const data = env.readCodex();
  // 1. setup
  const setupRes = planSetup({
    project: env.project, capabilities: SETUP_CAPABILITIES, interpretsInput: false, accounts: { drive: [ME], gmail: [ME] },
    name: 'Sam Example', resumeFile: env.binding.resumeFile, resumeName: 'resume.pdf',
    facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles',
    file: data.file, tabNames: data.tabNames, tabs: data.tabs,
  }, { lockRoot: env.lockRoot, now: env.now() });
  assert.equal(setupRes.step, 'blocked');
  assert.match(setupRes.screen, /copy/i);

  // 2. find (both `check` and `searches`)
  const findCheck = find('check', { root: env.project, binding: env.binding, accounts: [ME], file: data.file, tabs: data.tabs, now: env.now() }, { lockRoot: env.lockRoot, project: env.project });
  assert.equal(findCheck.ok, false);
  assert.match(findCheck.reason, /copy/i);
  const findSearches = find('searches', { root: env.project, binding: env.binding, now: env.now() }, { lockRoot: env.lockRoot, project: env.project });
  assert.equal(findSearches.ok, false);
  assert.match(findSearches.reason, /copy/i);

  // 3. status
  const statusRes = statusScreen({ root: env.project, binding: env.binding, accounts: [ME], file: data.file, tabs: data.tabs, now: env.now() }, { lockRoot: env.lockRoot });
  assert.equal(statusRes.blocked, true);
  assert.match(statusRes.text ?? statusRes.reason ?? statusRes.screen, /copy/i);

  // 4. apply (batch.offer) & CLI
  const applyRes = batch.offer({ root: env.project, binding: env.binding, accounts: [ME], file: data.file, tabs: data.tabs, listId: ids.list, now: env.now() }, { lockRoot: env.lockRoot });
  assert.equal(applyRes.ok, false);
  assert.match(applyRes.reason, /copy/i);
  const applyCli = JSON.parse(spawnSync(process.execPath, [APPLY_CLI, 'offer'], {
    input: JSON.stringify({ root: env.project, binding: env.binding, accounts: [ME], file: data.file, tabs: data.tabs, listId: ids.list }),
    encoding: 'utf8',
  }).stdout);
  assert.equal(applyCli.ok, false);
  assert.match(applyCli.reason, /copy/i);

  // 5. prepare CLI
  const prepCli = JSON.parse(spawnSync(process.execPath, [PREPARE_CLI], {
    input: JSON.stringify({ project: env.project, applicationId: ids.app.A, runId: ids.run, accounts: [ME], file: data.file, tabs: data.tabs }),
    encoding: 'utf8',
  }).stdout);
  assert.equal(prepCli.status, 'refused');
  assert.match((prepCli.reasons ?? []).join(' '), /copy/i);

  // 6. submit (run.mjs & CLI)
  const subRes = runMod.start({ root: env.project, binding: env.binding, accounts: [ME], file: data.file, tabs: data.tabs, now: env.now() }, { lockRoot: env.lockRoot });
  assert.equal(subRes.ok, false);
  assert.match(subRes.reason, /copy/i);
  const subCli = JSON.parse(spawnSync(process.execPath, [SUBMIT_CLI, 'start'], {
    input: JSON.stringify({ root: env.project, binding: env.binding, accounts: [ME], file: data.file, tabs: data.tabs }),
    encoding: 'utf8',
  }).stdout);
  assert.equal(subCli.ok, false);
  assert.match(subCli.reason, /copy/i);

  // 7. track CLI
  const trackCli = JSON.parse(spawnSync(process.execPath, [TRACK_CLI, 'start'], {
    input: JSON.stringify({ root: env.project, binding: env.binding, accounts: [ME], file: data.file, tabs: data.tabs }),
    encoding: 'utf8',
  }).stdout);
  assert.equal(trackCli.ok, false);
  assert.match(trackCli.reason, /copy/i);
});

// ============================================================================
// 11. CLI subprocess check for migrate.mjs (stdin -> stdout, confirmation gate)
// ============================================================================

test('migrate.mjs CLI asks for confirmation before touching the Sheet and accepts JSON on stdin', (t) => {
  const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
  const data = env.readCodex();
  const proc = spawnSync(process.execPath, [MIGRATE_CLI], {
    input: JSON.stringify({
      project: env.project, action: 'migrate', capabilities: MIGRATE_CAPABILITIES, interpretsInput: false,
      accounts: [ME], ...data,
    }),
    encoding: 'utf8',
  });
  assert.equal(proc.status, 0, proc.stderr);
  const out = JSON.parse(proc.stdout);
  assert.equal(out.step, 'ask');
  assert.equal(out.ask, 'confirmMigrate');
  assert.match(out.screen, /15 minutes/);
  assert.ok(!existsSync(join(env.project, '.tapjob', 'migration.json')), 'confirmation gate must write no ownership record yet');
});
