// Comprehensive tests for Slice 3 (Update a Sheet):
// migration (v1 -> v2), way back (v2 -> 2-to-1 -> v1), v1 parity, setup,
// copy-folder mark, installer compatibility, tab ID capabilities, and every
// failure/cut/delay/collision case across both Codex and Claude Code stand-ins.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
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
import { lists as findLists } from '../skills/tapjob-find/scripts/lists.mjs';
import { hasOpenSiteWarning, employerReservation, openHistory, priorAttempt, rulesOut, settleHistory, toldApplied } from '../skills/shared/lib/history.mjs';
import { claim as claimProof } from '../skills/shared/lib/proof.mjs';
import { buildHistoryMark, eventIdFor, formatHistoryRows, NOT_KEPT, planHistoryChange } from '../skills/shared/lib/history-events.mjs';
import { APPLICATION_STATUS, NO_EMPLOYER_HISTORY } from '../skills/shared/lib/readable-status.mjs';
import { encodeRecord, parseTable } from '../skills/shared/lib/table.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';
import { createClaudeConnector, createConnector } from '../skills/shared/practice/connector.mjs';
import { mark } from '../skills/shared/lib/claude-files.mjs';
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

  let timeMs = Date.now();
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

  const stamped = new Map();
  const syncReadTimes = (proj = project) => {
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
    syncReadTimes();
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
    if (mode === 'drop' || (app === 'codex' && mode === 'lostNotLanded')) return null;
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
      syncReadTimes();
      return fn;
    }
    if (mode === 'lostNotLanded') {
      endWrite({ ...ev, hook_event_name: 'PostToolUseFailure', error: '503 unavailable' }, hooks);
      syncReadTimes();
      return null;
    }
    const resp = connector.call('update_spreadsheet', filled.updatedInput);
    if (mode === 'lostLanded') {
      endWrite({ ...ev, hook_event_name: 'PostToolUseFailure', error: '504 timeout' }, hooks);
    } else {
      endWrite({ ...ev, hook_event_name: 'PostToolUse', tool_response: resp }, hooks);
    }
    syncReadTimes();
    return null;
  };

  const runToDone = ({ action = 'migrate', runId: initialRunId, maxSteps = 40, onDo } = {}) => {
    let runId = initialRunId;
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
      } else if (out.result.step === 'ask' && ['waitRollback', 'waitQuiet'].includes(out.result.ask)) {
        tick((out.result.waitMinutes ?? 15) + 1);
      } else {
        return { stopped: false, runId, history, last: out.result };
      }
    }
    throw new Error(`runToDone(${action}) did not settle`);
  };

  const snapshot = (tabNames = ALL_TAB_NAMES) => ({
    tabs: Object.fromEntries(sheet.tabs.filter((t2) => tabNames.includes(t2.title)).map((t2) => [t2.title, wholeTab(t2.rows.map((r) => [...r]))])),
  });
  const version = () => {
    const rows = tab('Profile').rows;
    const k = rows[0].indexOf('key');
    const v = rows[0].indexOf('value');
    return rows.find((r, i) => i > 0 && r[k] === 'schemaVersion')?.[v];
  };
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

    // In Codex, Step 3 is ONE atomic batchUpdate starting with addTab (R3).
    // If a non-atomic tool cuts it at ANY intermediate request (cutAt = 1..5), migrate stops and names R4,
    // and carrying out R4 (rename tab & partial headings, wait 15 min) completes cleanly at version 2!
    if (app === 'codex') {
      for (let cutAt = 1; cutAt <= 5; cutAt += 1) {
        const env = makeEnv(t, {
          app: 'codex',
          tabs: baseV1Data().tabs.map((tb) => {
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
              assert.equal(out.result.ops[0].op, 'addTab', 'R3: atomic structure op must start with addTab');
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
        const stopped1 = env.runToDone();
        assert.equal(stopped1.last.step, 'blocked', `Codex non-atomic Step 3 cutAt=${cutAt} must stop`);
        assert.match(stopped1.last.screen, /wait 15 (more )?minute/i);
        env.tick(16);
        const stopped2 = env.runToDone();
        assert.equal(stopped2.last.step, 'blocked');
        assert.match(stopped2.last.screen, /rename/i);
        // Carry out R4: rename ApplicationHistory and any partial v2 headings in Jobs, wait 15 min, rerun!
        const histTab = env.tab(APPLICATION_HISTORY_TAB);
        if (histTab) histTab.title = `OldHist-${cutAt}`;
        const jHeader = env.tab('Jobs').rows[0];
        for (let c = 0; c < jHeader.length; c += 1) {
          if (['applicationStatus', 'employerHistory', 'historyRows'].includes(jHeader[c])) jHeader[c] = `Old_${jHeader[c]}`;
        }
        env.newSession();
        env.tick(16);
        const finished = env.runToDone();
        assert.equal(finished.last.step, 'done', `Codex R4 recovery after cutAt=${cutAt}: ${finished.last.screen}`);
        assert.equal(env.version(), '2');
        const jobsHeader = env.tab('Jobs').rows[0];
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
      const droppedKinds = new Set();
      for (let i = 0; i < 60; i += 1) {
        const out = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
        runId = out.result.runId ?? runId;
        if (out.result.step === 'do') {
          saves += 1;
          const kindKey = out.result.ops.map((o) => `${o.op}:${o.tab ?? o.cells?.[0]?.tab ?? ''}:${o.cells?.[0]?.header ?? ''}`).join('|');
          const shouldLose = lostMode === 'lostLanded' ? (saves % 2 === 1) : !droppedKinds.has(kindKey);
          if (shouldLose) {
            droppedKinds.add(kindKey);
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
        } else if (out.result.step === 'ask' && ['waitQuiet', 'waitRollback'].includes(out.result.ask)) {
          env.tick((out.result.waitMinutes ?? 15) + 1);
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
      } else if (out.result.step === 'ask' && out.result.ask === 'waitQuiet') {
        env.tick((out.result.waitMinutes ?? 15) + 1);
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
  // (a) R7: On v1, text in our two readable columns (applicationStatus/employerHistory) blocks nothing and is overwritten in Step 6
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    env.runToDone();
    assert.equal(env.version(), '2');
    env.tick(16);
    assert.equal(env.runToDone({ action: 'rollback' }).last.step, 'done');
    env.tick(16);
    const jTab = env.tab('Jobs');
    jTab.rows[1][jTab.rows[0].indexOf('applicationStatus')] = 'User note while v1';
    const fin = env.runToDone({ action: 'migrate' });
    assert.equal(fin.last.step, 'done', `v1 readable text must not block: ${fin.last.screen}`);
    assert.notEqual(jTab.rows[1][jTab.rows[0].indexOf('applicationStatus')], 'User note while v1');
  }

  // (b) Mixed-version read: Profile=2 while Jobs misses historyRows (same grid size)
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let pausedBeforeSwitch = false;
    let migRunId;
    env.runToDone({
      onDo: (out) => {
        migRunId = out.result.runId ?? migRunId;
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
      project: env.project, action: 'migrate', runId: migRunId, confirmed: true,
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

  // (f) Lost replacement of a `notKept` row after migration -> job is not whole, notKept counts as doubtful (holds job & employer `.reserved === true`)
  {
    const data = baseV1Data({
      customize: (b) => {
        // Keep only j1 (with was->notKept row) and a fresh peer at the SAME employer (northwind-systems)
        b.Jobs = [
          b.Jobs[0],
          jobRecord('A2', {
            jobId: '00000000-0000-4000-8000-000000005099', employer: 'Northwind Systems', employerKey: 'northwind-systems',
            title: 'Support Analyst II', postingId: 'NW-199', url: 'https://northwind.example.test/jobs/199',
            listId: ids.list, number: 4, selected: true, dismissed: false, history: [],
          }),
        ];
        b.Applications = [];
      },
    });
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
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
    const jPeer = st.jobs.find((j) => j.jobId === '00000000-0000-4000-8000-000000005099');
    assert.equal(st.historyIntegrity.get(j1.jobId).whole, false, 'lost replacement of notKept row makes job not whole');
    assert.equal(openHistory(j1), true, 'lost replacement of notKept row counts as doubtful and holds job');
    const res = employerReservation(st, jPeer, { now: env.now() });
    assert.equal(res.reserved, true, 'employer stays reserved (.reserved === true)');
    assert.ok(res.by.includes(j1.jobId), 'employer reserved specifically by j1');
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
    const dummyDigests = Object.fromEntries(TAB_NAMES.map((name) => [name, { header: 'h', count: 0, rows: {} }]));
    writeFileSync(join(env.project, '.tapjob', 'migration.json'), JSON.stringify({
      version: 1, sheetId: 'other-sheet-999', tabId: 123456,
      columns: { startIndex: 23, applicationStatus: 23, employerHistory: 24, historyRows: 25 },
      jobsHeaderBefore: [], rowDigests: dummyDigests, state: 'migrating',
      migrationConfirmed: true, baselineLocked: false, pendingStop: null, rollback: null,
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

  // Way back to v1 (after 15-min quiet window per Point 4)
  env.tick(16);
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

  // 2nd migration (after 15-min version-1 window per R2)
  env.tick(16);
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
    probe.tick(16);
    let rbSaves = 0;
    assert.equal(probe.runToDone({
      action: 'rollback',
      onDo: (out) => { rbSaves += 1; probe.apply(out); },
    }).last.step, 'done');
    assert.ok(rbSaves >= 4);

    for (let stopAfter = 1; stopAfter <= rbSaves; stopAfter += 1) {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
      env.tick(16);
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
      env.tick(16);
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

      // Trying way back again after quiet window now refuses immediately because of the new v2 event!
      env.tick(16);
      const again = env.step({ action: 'rollback', confirmed: true });
      assert.equal(again.result.step, 'blocked');
    }

    // (c) Delayed `'1'` save (`sendingOne: true` already recorded): stops for supervised recovery (NEVER flips back to `2`!)
    {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
      env.tick(16);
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

  // (c) Binding a REAL second machine (`adoptExisting` with NO pre-written binding.json!)
  //     accepts BOTH v1 (without ever asking for ApplicationHistory!) and v2, and refuses `2-to-1`!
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
    const resumeDigest = sha256(readFileSync(resume));

    const base = ver === 1 ? records() : recordsV2();
    base.Profile = base.Profile.filter((p) => !['lock', 'schemaVersion', 'resumeDigest'].includes(p.key));
    base.Profile.push(
      { key: 'schemaVersion', value: String(ver), scope: '', source: 'setup', updatedAt: AT },
      { key: 'resumeDigest', value: resumeDigest, scope: '', source: 'setup', updatedAt: AT },
    );
    const tabList = ver === 1 ? TAB_NAMES : ALL_TAB_NAMES;
    const tabs = tabList.map((title, idx) => ({
      sheetId: idx + 10, title, rowCount: 50, columnCount: 26,
      rows: sheetValues(title, base[title] ?? [], { version: ver === 1 ? 1 : 2, includeOldHistory: ver === 1 }),
    }));
    const connector = createConnector({ gmail: [{ link_id: 'g1', address: ME }], drive: [{ link_id: 'd1', address: ME }] });
    const sheet = connector.add(ME, 'Tapjob - Sam Example', { tabs });
    // Deliberately NO binding.json written beforehand so adoptExisting really executes!
    assert.equal(existsSync(join(project, '.tapjob', 'binding.json')), false);

    const search = (query) => {
      const r = connector.call('google_drive_search', { link_id: 'd1', query });
      return { query, pages: [{ pageToken: null, files: r.files, nextPageToken: null }] };
    };
    const meta = connector.call('google_drive_get_file_metadata', { link_id: 'd1', fileId: sheet.id });
    const file = {
      ...meta,
      searches: {
        active: search(`name = '${sheet.title}' and trashed = false`),
        trashed: search(`name = '${sheet.title}' and trashed = true`),
      },
    };
    const snapFor = (wanted) => Object.fromEntries(sheet.tabs.filter((tb) => wanted.includes(tb.title)).map((tb) => [tb.title, wholeTab(tb.rows)]));

    let runId;
    let known = {};
    let useExisting;
    let last;
    let askedForAppHist = false;
    for (let i = 0; i < 15; i += 1) {
      last = planSetup({
        project, runId, capabilities: SETUP_CAPABILITIES, interpretsInput: false,
        accounts: { drive: [ME], gmail: [ME] }, useAccount: ME,
        name: 'Sam Example', resumeFile: resume, resumeName: 'resume.pdf',
        facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles',
        ...(useExisting ? { useExisting } : {}),
        ...known,
      }, { lockRoot, now: AT });
      runId = last.runId ?? runId;
      if (last.step === 'need') {
        if (last.tabs?.includes(APPLICATION_HISTORY_TAB)) askedForAppHist = true;
        if (last.need === 'found' && !last.sheetIds) {
          known.found = { searches: { active: search(last.queries.active), trashed: search(last.queries.trashed) }, files: [] };
        } else if (last.need === 'found') {
          known.found.files = last.sheetIds.map((fileId) => connector.call('google_drive_get_file_metadata', { link_id: 'd1', fileId }));
        } else if (last.read === 'metadata') {
          known.file = file;
        } else if (last.read === 'rows') {
          known.tabNames = sheet.tabs.map((x) => x.title);
          known.tabs = snapFor(last.tabs);
        }
        continue;
      }
      if (last.step === 'ask' && last.ask === 'existingSheet') {
        useExisting = sheet.id;
        continue;
      }
      break;
    }
    if (ver === '2-to-1') {
      assert.equal(last.step, 'blocked', 'real adoptExisting must refuse 2-to-1');
      assert.equal(existsSync(join(project, '.tapjob', 'binding.json')), false, 'must not write binding on 2-to-1');
    } else {
      assert.equal(existsSync(join(project, '.tapjob', 'binding.json')), true, `real adoptExisting must write binding.json for v${ver} (last=${JSON.stringify(last)})`);
      assert.equal(JSON.parse(readFileSync(join(project, '.tapjob', 'binding.json'), 'utf8')).sheetId, sheet.id);
      if (ver === 1) assert.equal(askedForAppHist, false, 'R12: adopting v1 Sheet must NEVER ask for ApplicationHistory');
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
  env.tick(16);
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

// ============================================================================
// 12. R1-R13 regression & boundary tests (reproducing every blocking finding)
// ============================================================================

test('R1 (A2): failed migration or rollback save never offers SAVE_AGAIN even after epoch or history changes', (t) => {
  // (a) Failed save of `1` -> change old history cell -> wait 4 min -> read again -> MUST NOT offer SAVE_AGAIN!
  {
    const env = makeEnv(t, { app: 'claude', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.tick(16);
    let runId;
    let failedOne = false;
    for (let i = 0; i < 30; i += 1) {
      const out = env.step({ action: 'rollback', runId, confirmed: true, oldRunStopped: true });
      runId = out.result.runId ?? runId;
      if (out.result.step === 'do') {
        const isOne = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '1')));
        if (isOne) {
          env.apply(out, { mode: 'lostNotLanded' });
          failedOne = true;
          break;
        }
        env.apply(out);
        env.tick(1);
      } else if (out.result.step === 'ask' && out.result.ask === 'waitRollback') {
        env.tick(16);
      }
    }
    assert.equal(failedOne, true);
    // Tamper old history cell, wait 4 minutes past in-flight window, read again in same session!
    const jTab = env.tab('Jobs');
    jTab.rows.find((r, i) => i > 0 && r[0] === '00000000-0000-4000-8000-000000005001')[jTab.rows[0].indexOf('history')] = '[]';
    env.tick(4);
    const next = env.step({ action: 'rollback', runId, confirmed: true });
    assert.ok(!/save:again/i.test(JSON.stringify(next.result)), `must NEVER offer SAVE_AGAIN: ${JSON.stringify(next.result)}`);
    assert.equal(env.version(), '2-to-1');
  }

  // (b) Failed save of `2` -> change writerEpoch -> wait 4 min -> read again -> MUST refuse, never offer SAVE_AGAIN!
  {
    const env = makeEnv(t, { app: 'claude', tabs: baseV1Data().tabs });
    let runId;
    let failedTwo = false;
    for (let i = 0; i < 30; i += 1) {
      const out = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
      runId = out.result.runId ?? runId;
      if (out.result.step === 'do') {
        const isTwo = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2')));
        if (isTwo) {
          env.apply(out, { mode: 'lostNotLanded' });
          failedTwo = true;
          break;
        }
        env.apply(out);
        env.tick(1);
      } else if (out.result.step === 'ask' && out.result.ask === 'waitQuiet') {
        env.tick((out.result.waitMinutes ?? 15) + 1);
      }
    }
    assert.equal(failedTwo, true);
    const pTab = env.tab('Profile');
    pTab.rows.find((r, i) => i > 0 && r[0] === 'writerEpoch')[1] = '2';
    env.tick(4);
    const next = env.step({ action: 'migrate', runId, confirmed: true });
    assert.ok(!/save:again/i.test(JSON.stringify(next.result)), `must NEVER offer SAVE_AGAIN after epoch change: ${JSON.stringify(next.result)}`);
    // Fresh read next -> must block on writerEpoch!
    const after = env.step({ action: 'migrate', runId, confirmed: true });
    assert.equal(after.result.step, 'blocked');
    assert.equal(env.version(), '1');
  }
});

test('R2 (O1, A8): version value never overtakes another; delayed 1 blocks new migration for 15 min; interrupted rollback always asks confirmation', (t) => {
  for (const app of ['codex', 'claude']) {
    const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.tick(16);
    const delayed = [];
    // Run rollback up to sending `1`, delay `1`, let a second try land `1`!
    let runId;
    for (let i = 0; i < 30; i += 1) {
      const out = env.step({ action: 'rollback', runId, confirmed: true, oldRunStopped: true });
      runId = out.result.runId ?? runId;
      if (out.result.step === 'do') {
        const isOne = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '1')));
        if (isOne) {
          env.apply(out, { mode: 'delay', delayed });
          break;
        }
        env.apply(out);
        env.tick(1);
      } else if (out.result.step === 'ask' && out.result.ask === 'waitRollback') {
        env.tick(16);
      }
    }
    assert.equal(delayed.length, 1);
    // Next fresh read while still on '2-to-1' starts the 15-min quiet window and waits!
    env.tick(4);
    let waitOne = env.step({ action: 'rollback', runId, confirmed: true, oldRunStopped: true });
    if (waitOne.result.step === 'need') waitOne = env.step({ action: 'rollback', runId, confirmed: true, oldRunStopped: true });
    assert.equal(waitOne.result.step, 'ask', `${app}: must wait while not quiet`);
    assert.equal(waitOne.result.ask, 'waitRollback');
    // Now deliver delayed `1` -> Sheet is at v1 while the quiet window has not finished (< 15 min)!
    env.tick(2);
    delayed.shift()();
    assert.equal(env.version(), '1');
    // "update my Sheet" within 15 min MUST wait (not quiet yet!) and change nothing!
    env.newSession();
    const tooSoon = env.step({ action: 'migrate', confirmed: false, oldRunStopped: true });
    assert.equal(tooSoon.result.step, 'ask', `${app}: migrate within 15 min of unconfirmed 1 must wait`);
    assert.equal(tooSoon.result.ask, 'waitQuiet');
    assert.match(tooSoon.result.screen, /\d+.*\bminute/i);
    assert.equal(env.version(), '1');

    // Clear rollback lock after 16 min total (> 15 min since first read after delayed `1`), then "update my Sheet" MUST ask for confirmMigrate!
    env.newSession();
    env.tick(16);
    env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1] = '';
    const askConfirm = env.step({ action: 'migrate', confirmed: false, oldRunStopped: true });
    assert.equal(askConfirm.result.step, 'ask', `${app}: new migration after interrupted rollback MUST ask confirmation`);
    assert.equal(askConfirm.result.ask, 'confirmMigrate');
  }
});

test('R3 (O2, A3, O7): structure is one atomic call starting with addSheet; reserved heading never overwrites user data; added column before step 3 refreshes places', (t) => {
  // (a) A3: Reserved heading typed at Z1 with KEEP ME in Z2 before Step 3 -> refuses, NEVER overwrites KEEP ME!
  for (const app of ['codex', 'claude']) {
    const data = baseV1Data();
    const jTab = data.tabs.find((x) => x.title === 'Jobs');
    jTab.columnCount = 26;
    while (jTab.rows[1].length < 26) jTab.rows[1].push('');
    jTab.rows[1][25] = 'KEEP ME'; // Z2
    const env = makeEnv(t, { app, tabs: data.tabs });
    // Stop right after ownership record is written, BEFORE Step 3 structural save!
    env.runToDone({
      onDo: (out) => {
        if (out.result.ops.some((o) => o.op === 'addTab')) return 'stop';
        env.apply(out);
        return undefined;
      },
    });
    // Person types `historyRows` into Z1!
    const jobs = env.tab('Jobs');
    while (jobs.rows[0].length < 26) jobs.rows[0].push('');
    jobs.rows[0][25] = 'historyRows';
    env.newSession();
    env.tick(16);
    const res = env.step({ action: 'migrate', confirmed: true, oldRunStopped: true });
    assert.equal(res.result.step, 'blocked', `${app}: must refuse when person owns historyRows at Z1`);
    assert.equal(env.tab('Jobs').rows[1][25], 'KEEP ME', `${app}: KEEP ME must never be overwritten`);
    assert.equal(env.version(), '1');
  }

  // (b) O7: Column added before Step 3 -> refreshes column places from current headings and succeeds!
  for (const app of ['codex', 'claude']) {
    const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
    env.runToDone({
      onDo: (out) => {
        if (out.result.ops.some((o) => o.op === 'addTab')) return 'stop';
        env.apply(out);
        return undefined;
      },
    });
    const jobs = env.tab('Jobs');
    jobs.rows[0].push('My Notes');
    jobs.rows[1].push('keep-note');
    env.newSession();
    env.tick(16);
    const fin = env.runToDone({ action: 'migrate' });
    assert.equal(fin.last.step, 'done', `${app}: adding column before step 3 must succeed: ${fin.last.screen}`);
    assert.equal(env.version(), '2');
    const hdr = env.tab('Jobs').rows[0];
    assert.equal(hdr[23], 'My Notes');
    assert.deepEqual(hdr.slice(24, 27), ['applicationStatus', 'employerHistory', 'historyRows']);
    assert.equal(env.tab('Jobs').rows[1][23], 'keep-note');
  }

  // (c) O2: Duplicate delayed Step 3 atomic batchUpdate fails as a whole because addSheet rejects duplicate tab/ID!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    const delayed = [];
    env.runToDone({
      onDo: (out) => {
        if (out.result.ops.some((o) => o.op === 'addTab')) {
          assert.equal(out.result.ops[0].op, 'addTab', 'Step 3 MUST start with addTab');
          assert.ok(out.result.ops.some((o) => o.op === 'insertColumns'), 'Step 3 MUST include insertColumns in the same call');
          env.apply(out, { mode: 'delay', delayed });
          return 'stop';
        }
        env.apply(out);
        return undefined;
      },
    });
    assert.equal(delayed.length, 1);
    env.newSession();
    env.tick(16);
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    assert.equal(env.version(), '2');
    // Late duplicate Step 3 arrives: MUST throw and leave Sheet completely intact (atomic rollback)!
    const before = JSON.stringify(env.sheet.tabs);
    assert.throws(() => delayed.shift()(), /already exists/i);
    assert.equal(JSON.stringify(env.sheet.tabs), before);
    assert.equal(loadStore(env.snapshot()).profile.schemaVersion, 2);
  }
});

test('R5 + Point 1 (A1, A2, O1, O3): rollback refuses half-saved site warning; update writes NO denial and reopens v1-cleared explicit warning while standing blocker stays open', (t) => {
  // (a) A1 / O3: Half-saved v2 site warning (historyWarning in evidence, history blocker NOT yet added) -> rollback MUST refuse!
  for (const app of ['codex', 'claude']) {
    const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
    const apTab = env.tab('Applications');
    apTab.rows[1][apTab.rows[0].indexOf('blockers')] = '[]';
    apTab.rows[1][apTab.rows[0].indexOf('evidence')] = '[]';
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.tick(16);
    apTab.rows[1][apTab.rows[0].indexOf('evidence')] = JSON.stringify([
      { at: env.now(), kind: 'historyWarning', detail: 'Site warned you already applied' },
    ]);
    const st2 = loadStore(env.snapshot());
    assert.equal(rulesOut(st2, st2.applications[0], env.now()), true, 'v2 must hold job on half-saved warning');
    const rb = env.step({ action: 'rollback', confirmed: true });
    assert.equal(rb.result.step, 'blocked', `${app}: rollback MUST refuse half-saved site warning`);
    assert.equal(env.version(), '2');
  }

  // (b) Point 1 (withdrawn Step 4c): Warning whose blocker was cleared on v1 stays untouched in Applications,
  //     reopens on v2 (holding job until answered), and a standing `history` blocker's warning also stays open!
  for (const app of ['codex', 'claude']) {
    const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
    const apTab = env.tab('Applications');
    apTab.rows[1][apTab.rows[0].indexOf('evidence')] = JSON.stringify([
      { at: '2026-12-26T10:00:00Z', kind: 'historyWarning', detail: 'Site warned of earlier application' },
    ]);
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    const stStanding = loadStore(env.snapshot());
    assert.equal(hasOpenSiteWarning(stStanding.applications[0], { version: 2 }), true, `${app}: standing blocker warning stays open`);
    assert.equal(rulesOut(stStanding, stStanding.applications[0], env.now()), true);
    assert.ok(!stStanding.applications[0].evidence.some((e) => e.kind === 'historyDenied'), `${app}: standing blocker must NEVER be treated as settled`);

    env.tick(16);
    assert.equal(env.runToDone({ action: 'rollback' }).last.step, 'done');
    assert.equal(env.version(), '1');
    apTab.rows[1][apTab.rows[0].indexOf('blockers')] = '[]';
    const appRowBefore = [...apTab.rows[1]];
    env.tick(16);
    const fin = env.runToDone({ action: 'migrate' });
    assert.equal(fin.last.step, 'done', `${app}: second migration must succeed without writing Applications: ${fin.last.screen}`);
    assert.equal(env.version(), '2');
    assert.deepEqual(apTab.rows[1], appRowBefore, `${app}: Applications row must be 100% untouched`);
    const st2 = loadStore(env.snapshot());
    assert.equal(hasOpenSiteWarning(st2.applications[0], { version: 2 }), true, `${app}: v1-cleared warning reopens on v2`);
    assert.equal(rulesOut(st2, st2.applications[0], env.now()), true, `${app}: reopened warning holds job on v2`);
    assert.ok(!st2.applications[0].evidence.some((e) => e.kind === 'historyDenied'), `${app}: update writes NO denial`);
  }
});

test('R4, R6, R7, R8, R9, R10, R11, R12 (O5, O6, O8, O9, O10, A4, A5, A6, A7, A9, A10)', (t) => {
  // O5 (R4): Way back on v2 without ownership record NEVER suggests renaming!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    rmSync(join(env.project, '.tapjob', 'migration.json'));
    const rb = env.step({ action: 'rollback', confirmed: true });
    assert.equal(rb.result.step, 'blocked');
    assert.ok(!/rename/i.test(rb.result.screen), `v2 refusal must NEVER suggest renaming: ${rb.result.screen}`);
  }

  // O6 (R6): Same thread with same runId after Step 5 check failure succeeds!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let runId;
    let injected = false;
    let sawBlock = false;
    for (let i = 0; i < 40; i += 1) {
      const out = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
      runId = out.result.runId ?? runId;
      if (out.result.step === 'do') {
        env.apply(out);
        if (!injected && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.header === 'historyRows'))) {
          injected = true;
          const jTab = env.tab('Jobs');
          jTab.rows.find((r, idx) => idx > 0 && r[0] === '00000000-0000-4000-8000-000000005003')[jTab.rows[0].indexOf('history')] = JSON.stringify([
            { source: 'mail', date: '2026-12-25', outcome: 'applied', confidence: 'confirmed' },
          ]);
        }
        env.tick(1);
      } else if (out.result.step === 'ask' && out.result.ask === 'waitQuiet') {
        env.tick((out.result.waitMinutes ?? 15) + 1);
      } else if (out.result.step === 'blocked') {
        sawBlock = true;
        // Keep the EXACT SAME runId in the same thread!
        env.tick(1);
      } else if (out.result.step === 'done') {
        break;
      }
    }
    assert.equal(sawBlock, true);
    assert.equal(env.version(), '2', 'same runId in same thread must succeed after Step 5 check failure');
  }

  // O8 & O9 (R7): Text in applicationStatus on v1 blocks nothing; post-switch hand edit finishes on second identical read!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.tick(16);
    assert.equal(env.runToDone({ action: 'rollback' }).last.step, 'done');
    env.tick(16);
    // Person types text into applicationStatus while on v1 -> blocks nothing, overwritten in Step 6!
    const jTab = env.tab('Jobs');
    jTab.rows[1][jTab.rows[0].indexOf('applicationStatus')] = 'Typed by me';
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    assert.notEqual(jTab.rows[1][jTab.rows[0].indexOf('applicationStatus')], 'Typed by me');

    // Post-switch hand edit: stop right after schemaVersion=2 lands, blank one job's historyRows ->
    // 1st read refuses ("read afresh"); 2nd separate identical read finishes and names the held job!
    const env2 = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    env2.runToDone({
      onDo: (out) => {
        env2.apply(out);
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env2.isVersionCell(c, '2')))) return 'stop';
        return undefined;
      },
    });
    const j2Tab = env2.tab('Jobs');
    j2Tab.rows[1][j2Tab.rows[0].indexOf('historyRows')] = '';
    env2.newSession();
    env2.tick(16);
    const r1 = env2.step({ action: 'migrate', confirmed: true, oldRunStopped: true });
    assert.equal(r1.result.step, 'blocked', '1st read of suspect mixed state must refuse');
    assert.match(r1.result.screen, /read.*fresh|afresh/i);
    const fin = env2.runToDone({ action: 'migrate', runId: r1.result.runId });
    assert.equal(fin.last.step, 'done', `2nd identical read must finish: ${fin.last.screen}`);
    assert.equal(fin.last.notWholeCount, 1);
  }

  // O10 (R9 + R4): Deleting a non-last ApplicationHistory row on v1 is cleanly re-added; renaming tab + headings voids old record after 15 min!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.tick(16);
    assert.equal(env.runToDone({ action: 'rollback' }).last.step, 'done');
    env.tick(16);
    // Delete the FIRST data row (row index 1, not the last!) in ApplicationHistory
    env.tab(APPLICATION_HISTORY_TAB).rows.splice(1, 1);
    const fin = env.runToDone({ action: 'migrate' });
    assert.equal(fin.last.step, 'done', `deleting non-last row must re-add cleanly: ${fin.last.screen}`);
    assert.equal(loadStore(env.snapshot()).jobs.every((j) => loadStore(env.snapshot()).historyIntegrity.get(j.jobId).whole), true);

    // Now test R4 start-over: wait 16 min, rollback, rename ApplicationHistory + 3 Jobs headings, wait 16 min -> new tabId + confirmation!
    env.tick(16);
    assert.equal(env.runToDone({ action: 'rollback' }).last.step, 'done');
    const oldTabId = JSON.parse(readFileSync(join(env.project, '.tapjob', 'migration.json'), 'utf8')).tabId;
    env.tab(APPLICATION_HISTORY_TAB).title = 'OldApplicationHistory';
    const jHdr = env.tab('Jobs').rows[0];
    for (const col of ['applicationStatus', 'employerHistory', 'historyRows']) {
      jHdr[jHdr.indexOf(col)] = `old_${col}`;
    }
    env.tick(16);
    const askStartOver = env.step({ action: 'migrate', confirmed: false, oldRunStopped: true });
    assert.equal(askStartOver.result.step, 'ask', `R4 start-over must ask confirmation: ${askStartOver.result.screen}`);
    assert.equal(askStartOver.result.ask, 'confirmMigrate');
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    const newTabId = JSON.parse(readFileSync(join(env.project, '.tapjob', 'migration.json'), 'utf8')).tabId;
    assert.notEqual(newTabId, oldTabId, 'R4 start-over must pick a brand-new tab ID');
  }

  // A5 & A6 (R8): Blank first column inserted in Profile, Jobs, Applications, ApplicationHistory!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    // Stop after Step 3 structural save, insert a blank first column in ALL four tabs, then finish migration + rollback!
    env.runToDone({
      onDo: (out) => {
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'addTab')) return 'stop';
        return undefined;
      },
    });
    for (const name of ['Profile', 'Jobs', 'Applications', APPLICATION_HISTORY_TAB]) {
      const tb = env.tab(name);
      tb.columnCount += 1;
      for (const r of tb.rows) r.unshift('');
    }
    env.newSession();
    env.tick(16);
    const fin = env.runToDone({ action: 'migrate' });
    assert.equal(fin.last.step, 'done', `blank first column in all 4 tabs must migrate cleanly: ${fin.last.screen}`);
    assert.equal(env.version(), '2');
    env.tick(16);
    const rb = env.runToDone({ action: 'rollback' });
    assert.equal(rb.last.step, 'done', `blank first column in all 4 tabs must roll back cleanly: ${rb.last.screen}`);
    assert.equal(env.version(), '1');
  }

  // A4 & A7 (R10): Missing Profile lock row refuses without appending; local-only open attempt refuses; foreign runId refuses!
  {
    // No lock row in Profile
    const data = baseV1Data({ customize: (b) => { b.Profile = b.Profile.filter((p) => p.key !== 'lock'); } });
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
    const out = env.step({ action: 'migrate', confirmed: true });
    assert.equal(out.result.step, 'blocked');
    assert.match(out.result.screen, /lock row/i);
    assert.ok(!env.tab('Profile').rows.some((r) => r.includes('lock')));

    // Local-only open attempt (Sheet row is 'prepared', local proof has open: true)
    const data2 = baseV1Data({ customize: (b) => { b.Applications[0].state = 'prepared'; } });
    const env2 = makeEnv(t, { app: 'codex', tabs: data2.tabs });
    claimProof(env2.project, data2.app1.applicationId, { applicationId: data2.app1.applicationId, attemptId: ids.make(7001), startedAt: env2.now() });
    const out2 = env2.step({ action: 'migrate', confirmed: true });
    assert.equal(out2.result.step, 'blocked');
    assert.match(out2.result.screen, /attempt is still open/i);

    // Foreign runId not issued by migrate.mjs
    const env3 = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    const out3 = env3.step({ action: 'migrate', runId: '00000000-0000-4000-8000-00000000abcd', confirmed: true });
    assert.equal(out3.result.step, 'blocked');
  }

  // A9 (R11): Copy mark refuses `lists.mjs` open AND refuses `find.mjs` plan BEFORE writing `search.json`!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs, bindingExtra: { copy: true } });
    const searchFile = join(env.project, '.tapjob', 'search.json');
    const initialSearch = JSON.stringify({ run: ids.run, started: env.now(), known: [] });
    writeFileSync(searchFile, initialSearch);
    const listRes = findLists('open', { root: env.project }, { now: env.now() });
    // Note: findLists is async; also check via CLI below!
    assert.ok(listRes instanceof Promise);
    const data = env.readCodex();
    const planRes = find('plan', { root: env.project, runId: ids.run, binding: env.binding, accounts: [ME], file: data.file, tabs: data.tabs, width: 'everything', sources: ['careers'], candidates: [], passes: [], now: env.now() }, { lockRoot: env.lockRoot, project: env.project });
    assert.equal(planRes.ok, false);
    assert.match(planRes.reason, /copy/i);
    assert.equal(readFileSync(searchFile, 'utf8'), initialSearch, 'find plan must NOT modify search.json in a copy-marked folder');
  }

  // A10 / O14 (R12): Bound v1 Setup with incomplete read (Profile only, or no rows) requests exact 8 v1 tabs (NO ApplicationHistory)!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    const data = env.readCodex();
    // Only Profile supplied, other tabs missing
    const partialRes = planSetup({
      project: env.project, capabilities: SETUP_CAPABILITIES, interpretsInput: false,
      accounts: { drive: [ME], gmail: [ME] }, name: 'Sam Example', resumeFile: env.binding.resumeFile, resumeName: 'resume.pdf',
      facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles',
      file: data.file, tabNames: data.tabNames, tabs: { Profile: data.tabs.Profile },
    }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(partialRes.step, 'need');
    assert.ok(!partialRes.tabs.includes(APPLICATION_HISTORY_TAB), `v1 partial setup must NOT ask for ApplicationHistory: ${JSON.stringify(partialRes.tabs)}`);
    // No rows supplied at all -> asks for metadata / 8 tabs, NOT ApplicationHistory
    const noRowsRes = planSetup({
      project: env.project, capabilities: SETUP_CAPABILITIES, interpretsInput: false,
      accounts: { drive: [ME], gmail: [ME] }, name: 'Sam Example', resumeFile: env.binding.resumeFile, resumeName: 'resume.pdf',
      facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles',
      file: data.file,
    }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(noRowsRes.step, 'need');
    assert.ok(!(noRowsRes.tabs ?? []).includes(APPLICATION_HISTORY_TAB), `v1 no-rows setup must NOT ask for ApplicationHistory: ${JSON.stringify(noRowsRes.tabs)}`);
  }
});

// ============================================================================
// 13. R11 dynamic CLI script copy-guard table (discovers every CLI under skills/)
// ============================================================================

test('R11 dynamic CLI table: every non-migration CLI script under skills/ refuses copy-marked folders without touching .tapjob/', (t) => {
  // Dynamically discover every executable CLI entry script under skills/
  const discover = (dir) => {
    const found = [];
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) found.push(...discover(full));
      else if (ent.name.endsWith('.mjs')) {
        const rel = full.slice(REPO_ROOT.length).replace(/\\/g, '/').replace(/^\//, '');
        if (rel === 'skills/shared/lib/cli.mjs') continue; // shared CLI runner library
        const src = readFileSync(full, 'utf8');
        if (src.includes('process.argv[1]') || /\brunCli\(/.test(src)) {
          found.push(rel);
        }
      }
    }
    return found;
  };

  const discovered = discover(join(REPO_ROOT, 'skills')).sort();

  // Explicit table of EVERY CLI script under skills/ (a new script without an entry fails here!)
  const CLI_TABLE = [
    { rel: 'skills/tapjob-apply/prepare/cli.mjs', kind: 'refuse', args: [], input: (p) => ({ root: p, project: p }) },
    { rel: 'skills/tapjob-apply/scripts/apply.mjs', kind: 'refuse', args: ['report'], input: (p) => ({ root: p, project: p }) },
    { rel: 'skills/tapjob-apply/submit/scripts/submit.mjs', kind: 'refuse', args: ['begin'], input: (p) => ({ root: p, project: p }) },
    { rel: 'skills/tapjob-find/scripts/find.mjs', kind: 'refuse-many', cases: [
      { args: ['report'], input: (p, b) => ({ root: p, project: p, binding: b, runId: ids.run, listId: ids.list }) },
      { args: ['plan'], input: (p, b) => ({ root: p, project: p, binding: b, runId: ids.run, width: 'everything', sources: ['careers'], candidates: [], passes: [] }) },
      { args: ['lock'], input: (p, b) => ({ root: p, project: p, binding: b }) },
      { args: ['check'], input: (p, b) => ({ root: p, project: p, binding: b }) },
    ] },
    { rel: 'skills/tapjob-find/scripts/lists.mjs', kind: 'refuse', args: ['open'], input: (p) => ({ root: p, project: p }) },
    { rel: 'skills/tapjob-setup/scripts/migrate.mjs', kind: 'allow' },
    { rel: 'skills/tapjob-setup/scripts/setup.mjs', kind: 'refuse', args: [], input: (p) => ({ project: p, capabilities: SETUP_CAPABILITIES, interpretsInput: false, accounts: { drive: [ME], gmail: [ME] } }) },
    { rel: 'skills/tapjob-status/scripts/status.mjs', kind: 'refuse', args: [], input: (p, b) => ({ root: p, project: p, binding: b }) },
    { rel: 'skills/tapjob-track/scripts/track.mjs', kind: 'refuse', args: ['report'], input: (p) => ({ root: p, project: p }) },
  ];

  assert.deepEqual(
    discovered,
    CLI_TABLE.map((c) => c.rel).sort(),
    'Every CLI script under skills/ MUST be listed in CLI_TABLE and guarded against copy-marked folders',
  );

  const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs, bindingExtra: { copy: true } });
  const tapjobDir = join(env.project, '.tapjob');
  writeFileSync(join(tapjobDir, 'search.json'), JSON.stringify({ run: ids.run, started: env.now(), known: [] }));
  // Plant a pending Claude save in `.tapjob/reads/` so removing ANY script's EARLY copy guard
  // (before retirePendingSave / takeRead / openSheet) mutates `.tapjob/reads/` and fails immediately!
  const readsDir = join(tapjobDir, 'reads');
  mkdirSync(readsDir, { recursive: true });
  writeFileSync(join(readsDir, `${mark('copy-sess')}-pending.save`), JSON.stringify({
    session: mark('copy-sess'),
    run: ids.run,
    held: true,
    step: 'migrate',
    sheetId: env.binding.sheetId,
    tabs: [],
    at: env.now(),
    asked: {},
    parts: [],
  }));
  const snapshotTree = (dir, base = '') => {
    const out = {};
    for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = join(dir, ent.name);
      const key = base ? `${base}/${ent.name}` : ent.name;
      if (ent.isDirectory()) Object.assign(out, snapshotTree(full, key));
      else out[key] = readFileSync(full, 'utf8');
    }
    return out;
  };
  const before = snapshotTree(tapjobDir);
  const childEnv = { ...process.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'copy-sess' };

  for (const entry of CLI_TABLE) {
    if (entry.kind === 'hook' || entry.kind === 'allow') continue;
    const cases = entry.kind === 'refuse-many' ? entry.cases : [{ args: entry.args, input: entry.input }];
    for (const c of cases) {
      const cliPath = join(REPO_ROOT, entry.rel);
      const run = spawnSync(process.execPath, [cliPath, ...c.args], {
        input: JSON.stringify(c.input(env.project, env.binding)),
        encoding: 'utf8',
        env: childEnv,
      });
      const outText = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
      assert.match(outText, /copy/i, `${entry.rel} ${c.args.join(' ')} must refuse copy-marked folder (got: ${outText})`);
      assert.deepEqual(snapshotTree(tapjobDir), before, `${entry.rel} ${c.args.join(' ')} must NOT write or retire anything under .tapjob/`);
    }
  }
});

// ============================================================================
// 14. R13 stop-text & way-on table (every stop, its version, and way on to end)
// ============================================================================

test('R13 stop-text table: every stop is truthful for its version (never rename on v2/2-to-1) and its named way on reaches end', (t) => {
  const NEVER_RENAME_RE = /\brename\b|\bdelete\b|\bclear\b.*\b(tab|column|version)\b/i;

  const cases = [
    {
      name: 'v1: missing Profile lock row -> add lock row via ordinary step -> done',
      version: '1',
      run: () => {
        const data = baseV1Data({ customize: (b) => { b.Profile = b.Profile.filter((p) => p.key !== 'lock'); } });
        const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
        const stop = env.step({ action: 'migrate', confirmed: true });
        assert.equal(stop.result.step, 'blocked');
        assert.match(stop.result.screen, /lock row/i);
        // Way on: ordinary step adds Profile.lock row
        env.tab('Profile').rows.push(['lock', '', '', 'tapjob', env.now()]);
        assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
      },
    },
    {
      name: 'v1: local-only open attempt -> settle attempt -> done',
      version: '1',
      run: () => {
        const data = baseV1Data({ customize: (b) => { b.Applications[0].state = 'prepared'; } });
        const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
        claimProof(env.project, data.app1.applicationId, { applicationId: data.app1.applicationId, attemptId: ids.make(7099), startedAt: env.now() });
        const stop = env.step({ action: 'migrate', confirmed: true });
        assert.equal(stop.result.step, 'blocked');
        assert.match(stop.result.screen, /attempt is still open/i);
        // Way on: settle open attempt
        rmSync(join(env.project, 'proof'), { recursive: true, force: true });
        assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
      },
    },
    {
      name: 'v1: repeated version 1 save under way (< 15 min) -> wait remaining minutes -> done',
      version: '1',
      run: () => {
        const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
        assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
        const delayed = [];
        let rbRun;
        env.runToDone({
          action: 'rollback',
          onDo: (out) => {
            rbRun = out.result.runId ?? rbRun;
            if (!delayed.length && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '1')))) {
              env.apply(out, { mode: 'delay', delayed });
              return 'stop';
            }
            env.apply(out);
            return undefined;
          },
        });
        env.tick(2);
        const w1 = env.step({ action: 'rollback', runId: rbRun, confirmed: true, oldRunStopped: true });
        assert.equal(w1.result.step, 'ask');
        assert.equal(w1.result.ask, 'waitRollback');
        // Deliver delayed '1' -> Sheet is on v1 while the quiet window has not finished (< 15 min)!
        env.tick(2);
        delayed.shift()();
        const stop = env.step({ action: 'migrate', confirmed: true });
        assert.equal(stop.result.step, 'ask');
        assert.equal(stop.result.ask, 'waitQuiet');
        assert.match(stop.result.screen, /wait \d+ more minute/i);
        // Way on: wait >= 15 min
        env.tick(16);
        assert.equal(env.runToDone({ action: 'rollback', runId: rbRun }).last.step, 'done');
        assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
      },
    },
    {
      name: 'v1: person owns ApplicationHistory tab -> Point 2 wait 15 min -> R4 rename -> done',
      version: '1',
      run: () => {
        const data = baseV1Data();
        data.tabs.push({ sheetId: 777, title: APPLICATION_HISTORY_TAB, rowCount: 20, columnCount: 10, rows: [['myCol'], ['keep']] });
        const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
        const stop1 = env.step({ action: 'migrate', confirmed: true });
        assert.equal(stop1.result.step, 'blocked');
        assert.match(stop1.result.screen, /wait 15 (more )?minute/i);
        assert.doesNotMatch(stop1.result.screen, /\brename\b/i);
        env.tick(16);
        const stop2 = env.step({ action: 'migrate', confirmed: true });
        assert.equal(stop2.result.step, 'blocked');
        assert.match(stop2.result.screen, /rename/i);
        // Way on: rename person's tab, rerun
        env.tab(APPLICATION_HISTORY_TAB).title = 'MyOwnHistory';
        assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
        assert.equal(env.tab('MyOwnHistory').rows[1][0], 'keep');
      },
    },
    {
      name: 'v1: foreign tab ID with existing ownership record -> wait 15 min -> R4 rename + wait 15 min -> done',
      version: '1',
      run: () => {
        const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
        let runId;
        env.runToDone({
          onDo: (out) => {
            runId = out.result.runId ?? runId;
            env.apply(out);
            if (out.result.ops.some((o) => o.op === 'addTab')) return 'stop';
            return undefined;
          },
        });
        // While not quiet yet mid-migration, foreign tab ID must NOT show rename text yet!
        env.tab(APPLICATION_HISTORY_TAB).sheetId = 999999; // foreign tab ID!
        const stop1 = env.step({ action: 'migrate', runId, confirmed: true });
        assert.equal(stop1.result.step, 'blocked');
        assert.match(stop1.result.screen, /ID does not match/i);
        assert.doesNotMatch(stop1.result.screen, /\brename\b/i);
        env.tick(16);
        const rel = env.step({ action: 'migrate', runId, confirmed: true });
        assert.equal(rel.result.step, 'do');
        env.apply(rel);
        const stop2 = env.step({ action: 'migrate', runId, confirmed: true });
        assert.equal(stop2.result.step, 'blocked');
        assert.match(stop2.result.screen, /rename/i);
        // Way on: rename tab & v2 headings, wait 15 min
        env.tab(APPLICATION_HISTORY_TAB).title = 'ForeignHist';
        const jh = env.tab('Jobs').rows[0];
        for (let c = 0; c < jh.length; c += 1) if (['applicationStatus', 'employerHistory', 'historyRows'].includes(jh[c])) jh[c] = `Old_${jh[c]}`;
        env.tick(16);
        assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
      },
    },
    {
      name: 'v1: Step 5 digest mismatch -> repeat in SAME thread -> done',
      version: '1',
      run: () => {
        const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
        let mutated = false;
        let runId;
        let stopped;
        for (let i = 0; i < 30; i += 1) {
          const out = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
          runId = out.result.runId ?? runId;
          if (out.result.step === 'do') {
            env.apply(out);
            if (!mutated && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.header === 'historyRows'))) {
              mutated = true;
              const jTab = env.tab('Jobs');
              jTab.rows[1][jTab.rows[0].indexOf('reason')] = 'Changed before switch';
            }
            env.tick(1);
          } else if (out.result.step === 'ask' && out.result.ask === 'waitQuiet') {
            env.tick((out.result.waitMinutes ?? 15) + 1);
          } else if (out.result.step === 'blocked') {
            stopped = out.result;
            break;
          }
        }
        assert.equal(stopped.step, 'blocked');
        assert.match(stopped.screen, /changed during migration/i);
        // Way on: say "update my Sheet" again in the SAME thread (keeping runId!)
        let done = false;
        for (let i = 0; i < 30; i += 1) {
          const out = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
          if (out.result.step === 'do') { env.apply(out); env.tick(1); }
          else if (out.result.step === 'ask' && out.result.ask === 'waitQuiet') { env.tick((out.result.waitMinutes ?? 15) + 1); }
          else if (out.result.step === 'done') { done = true; break; }
          else assert.fail(`same-thread retry failed: ${out.result.screen}`);
        }
        assert.equal(done, true);
      },
    },
    {
      name: 'v2: missing ownership record on rollback -> NEVER suggests rename/delete/clear',
      version: '2',
      run: () => {
        const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
        assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
        rmSync(join(env.project, '.tapjob', 'migration.json'));
        const stop = env.step({ action: 'rollback', confirmed: true });
        assert.equal(stop.result.step, 'blocked');
        assert.doesNotMatch(stop.result.screen, NEVER_RENAME_RE);
        assert.equal(env.version(), '2');
        // Version 2 still works!
        assert.equal(loadStore(env.snapshot()).profile.schemaVersion, 2);
      },
    },
    {
      name: 'v2: foreign tab ID on rollback -> NEVER suggests rename/delete/clear',
      version: '2',
      run: () => {
        const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
        assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
        env.tab(APPLICATION_HISTORY_TAB).sheetId = 888888;
        const stop = env.step({ action: 'rollback', confirmed: true });
        assert.equal(stop.result.step, 'blocked');
        assert.doesNotMatch(stop.result.screen, NEVER_RENAME_RE);
        assert.equal(env.version(), '2');
      },
    },
    {
      name: 'v2: suspect mixed read on Step 6 -> read afresh -> 2nd read finishes and names held job',
      version: '2',
      run: () => {
        const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
        env.runToDone({
          onDo: (out) => {
            env.apply(out);
            if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2')))) return 'stop';
            return undefined;
          },
        });
        env.tab('Jobs').rows[1][env.tab('Jobs').rows[0].indexOf('historyRows')] = '';
        env.newSession();
        env.tick(16);
        const stop = env.step({ action: 'migrate', confirmed: true, oldRunStopped: true });
        assert.equal(stop.result.step, 'blocked');
        assert.doesNotMatch(stop.result.screen, NEVER_RENAME_RE);
        assert.match(stop.result.screen, /read.*afresh/i);
        // Way on: read afresh and rerun -> finishes and names held job!
        const fin = env.runToDone({ action: 'migrate', runId: stop.result.runId });
        assert.equal(fin.last.step, 'done');
        assert.equal(fin.last.notWholeCount, 1);
      },
    },
    {
      name: '2-to-1: no ownership record -> supervised recovery, NEVER suggests rename/delete/clear',
      version: '2-to-1',
      run: () => {
        const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
        assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
        env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'schemaVersion')[1] = '2-to-1';
        rmSync(join(env.project, '.tapjob', 'migration.json'));
        const stop = env.step({ action: 'rollback', confirmed: true });
        assert.equal(stop.result.step, 'blocked');
        assert.match(stop.result.screen, /supervised recovery/i);
        assert.doesNotMatch(stop.result.screen, NEVER_RENAME_RE);
      },
    },
    {
      name: '2-to-1: migrate action tells person to finish rollback, NEVER suggests rename',
      version: '2-to-1',
      run: () => {
        const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
        assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
        env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'schemaVersion')[1] = '2-to-1';
        const stop = env.step({ action: 'migrate', confirmed: true });
        assert.equal(stop.result.step, 'blocked');
        assert.doesNotMatch(stop.result.screen, NEVER_RENAME_RE);
        assert.match(stop.result.screen, /take my Sheet back/i);
      },
    },
  ];

  for (const c of cases) c.run();
});

// ============================================================================
// 15. Verify gaps & planted-fault guards (both apps, >200 rows, wait, post-wait recheck, parity, confirmation)
// ============================================================================

test('Verify gaps and planted-fault guards: both apps (takeover, mixed reads, round-trip, epoch), >200 rows, 15-min wait, post-wait recheck, confirmation', (t) => {
  // (a) Both apps: takeover (late v1 change before Step 5), mixed reads (1st refuse, 2nd finish),
  //     full round-trip, and changed writerEpoch after failed switch (`2`, `2-to-1`, `1`)!
  for (const app of ['codex', 'claude']) {
    // Takeover with late v1 change before Step 5 check
    {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      let didLate = false;
      env.runToDone({
        onDo: (out) => {
          env.apply(out);
          if (!didLate && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.header === 'historyRows'))) {
            didLate = true;
            const jTab = env.tab('Jobs');
            const j3Row = jTab.rows.find((r, i) => i > 0 && r[0] === '00000000-0000-4000-8000-000000005003');
            j3Row[jTab.rows[0].indexOf('history')] = JSON.stringify([{ source: 'mail', date: '2026-12-26', outcome: 'applied', confidence: 'confirmed' }]);
            return 'stop';
          }
          return undefined;
        },
      });
      env.newSession();
      env.tick(16);
      const fin = env.runToDone({ action: 'migrate' });
      assert.equal(fin.last.step, 'done', `${app} takeover after late v1 change: ${fin.last.screen}`);
      const st = loadStore(env.snapshot());
      assert.equal(st.jobs.find((j) => j.jobId === '00000000-0000-4000-8000-000000005003').history.length, 1);
    }

    // Mixed read on v2 (1st refuse, 2nd finish naming held job) in both apps
    {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      env.runToDone({
        onDo: (out) => {
          env.apply(out);
          if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2')))) return 'stop';
          return undefined;
        },
      });
      env.tab('Jobs').rows[1][env.tab('Jobs').rows[0].indexOf('historyRows')] = '';
      env.newSession();
      env.tick(16);
      const r1 = env.step({ action: 'migrate', confirmed: true, oldRunStopped: true });
      assert.equal(r1.result.step, 'blocked', `${app} mixed read 1st try must refuse`);
      const fin = env.runToDone({ action: 'migrate', runId: r1.result.runId });
      assert.equal(fin.last.step, 'done', `${app} mixed read 2nd try must finish`);
      assert.equal(fin.last.notWholeCount, 1);
    }

    // Full round-trip (migrate -> 16 min -> rollback -> v1 settle -> 16 min -> 2nd migrate) in both apps
    {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
      const hist1 = env.tab(APPLICATION_HISTORY_TAB).rows.map((r) => [...r]);
      env.tick(16);
      assert.equal(env.runToDone({ action: 'rollback' }).last.step, 'done');
      const jTab = env.tab('Jobs');
      const j1Row = jTab.rows.find((r, i) => i > 0 && r[0] === '00000000-0000-4000-8000-000000005001');
      const hCol = jTab.rows[0].indexOf('history');
      j1Row[hCol] = JSON.stringify(settleHistory(JSON.parse(j1Row[hCol]), { outcome: 'closed', date: '2026-12-27' }, env.now()));
      env.tick(16);
      assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
      for (let i = 0; i < hist1.length; i += 1) assert.deepEqual(env.tab(APPLICATION_HISTORY_TAB).rows[i], hist1[i]);
    }

    // Changed writerEpoch after failed switch (`2`, `2-to-1`, `1`) in BOTH apps
    for (const targetVer of ['2', '2-to-1', '1']) {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      if (targetVer !== '2') {
        assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
        env.tick(16);
      }
      let dropped = false;
      env.runToDone({
        action: targetVer === '2' ? 'migrate' : 'rollback',
        onDo: (out) => {
          if (!dropped && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, targetVer)))) {
            dropped = true;
            env.apply(out, { mode: 'lostNotLanded' });
            return 'stop';
          }
          env.apply(out);
          return undefined;
        },
      });
      assert.equal(dropped, true, `${app} must reach ${targetVer} switch`);
      // Bump writerEpoch in Profile -> next step MUST refuse without touching schemaVersion (never SAVE_AGAIN)!
      const pRows = env.tab('Profile').rows;
      pRows.find((r, i) => i > 0 && r[0] === 'writerEpoch')[1] = '2';
      const verBefore = env.version();
      env.tick(4);
      const after1 = env.step({ action: targetVer === '2' ? 'migrate' : 'rollback', confirmed: true, oldRunStopped: true });
      assert.ok(!JSON.stringify(after1.result).includes(SAVE_AGAIN_REQUEST), `${app} must never offer SAVE_AGAIN`);
      const after = after1.result.step === 'need'
        ? env.step({ action: targetVer === '2' ? 'migrate' : 'rollback', confirmed: true, oldRunStopped: true })
        : after1;
      assert.equal(after.result.step, 'blocked', `${app} epoch change after failed ${targetVer} must block (got ${JSON.stringify(after.result)})`);
      assert.equal(env.version(), verBefore, `${app} version must not change after epoch bump`);
    }
  }

  // (b) More than 200 rows in one migration (75 jobs x 3 entries = 225 rows -> multiple Step 4a batches!)
  {
    const data = baseV1Data({
      customize: (b) => {
        b.Jobs = Array.from({ length: 75 }, (_, i) => jobRecord(`J${i}`, {
          jobId: ids.make(9000 + i), employer: `Emp ${i}`, employerKey: `emp-${i}`,
          title: `Role ${i}`, postingId: `P-${i}`, url: `https://emp${i}.example.test/1`,
          listId: null, number: null, selected: false, dismissed: false,
          history: [
            { source: 'mail', date: '2026-10-01', outcome: 'applied', confidence: 'confirmed' },
            { source: 'mail', date: '2026-10-15', outcome: 'rejected', confidence: 'confirmed' },
            { source: 'mail', date: '2026-11-01', outcome: 'applied', confidence: 'ambiguous' },
          ],
        }));
        b.Applications = [];
      },
    });
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
    let appendBatches = 0;
    const fin = env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        if (out.result.ops.some((o) => o.op === 'appendRows' && o.tab === APPLICATION_HISTORY_TAB)) appendBatches += 1;
        env.apply(out);
      },
    });
    assert.equal(fin.last.step, 'done', fin.last.screen);
    assert.ok(appendBatches >= 2, `225 rows must span >= 2 Step 4a batches (got ${appendBatches})`);
    const st = loadStore(env.snapshot());
    assert.equal(st.applicationHistory.length, 225);
    assert.equal(st.jobs.every((j) => st.historyIntegrity.get(j.jobId).whole), true);
  }

  // (c) Planted-fault guards: 15-min quiet wait on 2-to-1 (fails if VERSION_WINDOW_MINUTES=0!),
  //     post-wait recheck (fails if skipped!), and confirmation gate (fails if skipped!)
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    // Confirmation gate on new migration: MUST ask `confirmMigrate` and write NOTHING when confirmed !== true
    const snap0 = JSON.stringify(env.sheet.tabs);
    const askMig = env.step({ action: 'migrate', confirmed: false });
    assert.equal(askMig.result.step, 'ask');
    assert.equal(askMig.result.ask, 'confirmMigrate');
    assert.equal(JSON.stringify(env.sheet.tabs), snap0);

    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.tick(16);

    // Confirmation gate on new rollback: MUST ask `confirmRollback` and write NOTHING when confirmed !== true
    const snap2 = JSON.stringify(env.sheet.tabs);
    const askRb = env.step({ action: 'rollback', confirmed: false });
    assert.equal(askRb.result.step, 'ask');
    assert.equal(askRb.result.ask, 'confirmRollback');
    assert.equal(JSON.stringify(env.sheet.tabs), snap2);

    // Advance rollback until `2-to-1` lands
    let rbRunId;
    env.runToDone({
      action: 'rollback',
      onDo: (out) => {
        rbRunId = out.result.runId ?? rbRunId;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2-to-1')))) return 'stop';
        return undefined;
      },
    });
    assert.equal(env.version(), '2-to-1');
    // Immediately (0 min elapsed): MUST ask `waitRollback` with 15 min!
    const w0 = env.step({ action: 'rollback', runId: rbRunId, confirmed: true });
    assert.equal(w0.result.step, 'ask');
    assert.equal(w0.result.ask, 'waitRollback');
    assert.equal(w0.result.waitMinutes, 15);
    assert.equal(env.version(), '2-to-1');
    // After 14 minutes: STILL MUST ask `waitRollback` (1 min left) — catches wait=0 fault!
    env.tick(14);
    const w14 = env.step({ action: 'rollback', runId: rbRunId, confirmed: true });
    assert.equal(w14.result.step, 'ask');
    assert.equal(w14.result.ask, 'waitRollback');
    assert.equal(w14.result.waitMinutes, 1);
    assert.equal(env.version(), '2-to-1');

    // Now wait 2 more min (16 min total), BUT mutate v1 history right BEFORE the post-wait recheck!
    // Catches post-wait recheck skipped!
    env.tick(2);
    const jTab = env.tab('Jobs');
    const j3Row = jTab.rows.find((r, i) => i > 0 && r[0] === '00000000-0000-4000-8000-000000005003');
    j3Row[jTab.rows[0].indexOf('history')] = JSON.stringify([{ source: 'mail', date: '2026-12-27', outcome: 'applied', confidence: 'confirmed' }]);
    let postWait = env.step({ action: 'rollback', runId: rbRunId, confirmed: true, oldRunStopped: true });
    // After 16 min the lock heartbeat may refresh first; apply any lock refresh, then check the version write!
    if (postWait.result.step === 'do' && !postWait.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c)))) {
      env.apply(postWait);
      postWait = env.step({ action: 'rollback', runId: rbRunId, confirmed: true, oldRunStopped: true });
    }
    assert.equal(postWait.result.step, 'do', 'post-wait recheck failure must restore version 2 (not write 1)');
    assert.ok(
      postWait.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2'))),
      'must write version 2, NEVER version 1, when post-wait recheck fails',
    );
  }

  // (d) Planted-fault guard for Step 5 final parity check:
  //     Two valid-ID rows that both replace the same `notKept` ancestor (competing replacements)
  //     pass Step 1, Step 4 planning, and rowDigests, and are caught ONLY by Step 5 verifyV1V2Parity!
  {
    const data = baseV1Data({
      customize: (b) => {
        b.Jobs[0].history = [
          { source: 'mail', date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', was: 'applied' },
          { source: 'mail', date: '2026-12-05', outcome: 'closed', confidence: 'confirmed', was: 'applied' },
        ];
      },
    });
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
    // Run to right after Step 4b `historyRows` lands (just BEFORE Step 5 runs!)
    let pausedBeforeSwitch = false;
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        env.apply(out);
        if (!pausedBeforeSwitch && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.header === 'historyRows'))) {
          pausedBeforeSwitch = true;
          return 'stop';
        }
        return undefined;
      },
    });
    assert.equal(pausedBeforeSwitch, true);
    assert.equal(env.version(), '1');
    // Replace j1's 4 rows with 3 valid-ID rows where BOTH Row B (pos 1) and Row C (pos 2) replace Row A (competing!),
    // and update j1's historyRows to list those 3 rows, leaving ALL v1 columns (and rowDigests!) untouched!
    const hTab = env.tab(APPLICATION_HISTORY_TAB);
    const jTab = env.tab('Jobs');
    const j1Id = '00000000-0000-4000-8000-000000005001';
    const makeRow = (fields) => {
      const base = {
        jobId: j1Id, position: fields.position, date: fields.date, outcome: fields.outcome,
        confidence: fields.confidence, source: 'mail', postingMatch: 'exact', role: '',
        recordedAt: env.now(), replaces: fields.replaces, answerTo: '',
      };
      return { ...base, eventId: eventIdFor(base) };
    };
    const rowA = makeRow({ position: 1, date: '2026-12-01', outcome: 'applied', confidence: NOT_KEPT, replaces: [] });
    const rowB = makeRow({ position: 1, date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', replaces: [rowA.eventId] });
    const rowC = makeRow({ position: 2, date: '2026-12-05', outcome: 'closed', confidence: 'confirmed', replaces: [rowA.eventId] });
    const jobIdColH = hTab.rows[0].indexOf('jobId');
    hTab.rows = [
      hTab.rows[0],
      ...hTab.rows.slice(1).filter((r) => r[jobIdColH] !== j1Id),
      ...[rowA, rowB, rowC].map((r) => encodeRecord(APPLICATION_HISTORY_TAB, r, hTab.rows[0], { version: 2 })),
    ];
    const j1Row = jTab.rows.find((r, i) => i > 0 && r[0] === j1Id);
    j1Row[jTab.rows[0].indexOf('historyRows')] = formatHistoryRows(j1Row[jTab.rows[0].indexOf('history')], [rowA, rowB, rowC]);

    // First fresh read after Step 4b starts the 15-min quiet window (O7); after 16 min,
    // Step 5 parity check runs on the fresh read and MUST catch the broken historyRows (NEVER emit schemaVersion = '2'!)
    let step5 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    if (step5.result.step === 'ask' && step5.result.ask === 'waitQuiet') {
      env.tick((step5.result.waitMinutes ?? 15) + 1);
      step5 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    }
    if (step5.result.step === 'do') {
      assert.ok(
        !step5.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2'))),
        'Step 5 parity check must NEVER allow writing schemaVersion = 2 when v2 integrity/parity fails',
      );
      env.apply(step5);
      const afterRelease = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
      assert.equal(afterRelease.result.step, 'blocked');
      assert.match(afterRelease.result.screen, /Pre-switch check failed/i);
    } else {
      assert.equal(step5.result.step, 'blocked');
      assert.match(step5.result.screen, /Pre-switch check failed/i);
    }
    assert.equal(env.version(), '1');
  }
});

// ============================================================================
// 16. Fix Round 2 (Points 1-11: A1-A9, O1-O8)
// ============================================================================

test('Fix Round 2: Points 1-11 (no denial write, safe rename wait, full mixed digest, blank texts before 1, setup v1 retry, damaged record, v2 start guards, copy guard null/both folders, refused runId x3, central lock release, true texts)', (t) => {
  // Point 1 (A1, A2, O1): Update writes NO denial to Applications; every cell outside ApplicationHistory,
  // 3 new Jobs columns, Profile.schemaVersion and Profile.lock is unchanged; confirmation names reopened warning jobs!
  {
    const data = baseV1Data({
      customize: (b, { j3 }) => {
        b.Applications = [applicationRecord('C', 'queued', {
          applicationId: '00000000-0000-4000-8000-000000006020',
          jobId: j3.jobId,
          blockers: [],
          evidence: [
            { at: AT, kind: 'approved', detail: 'Approved', title: j3.title, url: j3.url },
            { at: AT, kind: 'historyWarning', detail: 'Site warned before' },
          ],
          nextAction: '',
        })];
      },
    });
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
    const beforeNonNew = Object.fromEntries(
      TAB_NAMES.map((name) => [name, env.tab(name).rows.map((r) => [...r])]),
    );
    const askRes = env.step({ action: 'migrate', confirmed: false });
    assert.equal(askRes.result.step, 'ask');
    assert.equal(askRes.result.ask, 'confirmMigrate');
    assert.equal(askRes.result.reopenedWarningJobs, 1, 'confirmation must report count of reopened warning jobs');
    assert.match(askRes.result.screen, /1 job.*asked about again|asked about again.*1 job/i);

    const touchedApps = [];
    const fin = env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        for (const op of out.result.ops) {
          if (op.op === 'updateCells' && op.cells.some((c) => c.tab === 'Applications')) touchedApps.push(op);
          if (op.op === 'appendRows' && op.tab === 'Applications') touchedApps.push(op);
        }
        env.apply(out);
      },
    });
    assert.equal(fin.last.step, 'done', fin.last.screen);
    assert.equal(touchedApps.length, 0, 'Point 1: update must NEVER write to Applications');
    for (const name of TAB_NAMES) {
      const afterRows = env.tab(name).rows;
      const beforeRows = beforeNonNew[name];
      assert.equal(afterRows.length, beforeRows.length, `${name} row count unchanged`);
      for (let r = 0; r < beforeRows.length; r += 1) {
        for (let c = 0; c < beforeRows[r].length; c += 1) {
          if (name === 'Profile' && r > 0 && ['schemaVersion', 'lock'].includes(beforeRows[r][0])) continue;
          assert.equal(afterRows[r][c], beforeRows[r][c], `Point 1: ${name} row ${r + 1} col ${c} must NOT change`);
        }
      }
    }
    const st2 = loadStore(env.snapshot());
    const app2 = st2.applications[0];
    assert.equal(hasOpenSiteWarning(app2, { version: 2 }), true, 'warning reopens on v2');
    assert.equal(rulesOut(st2, app2, env.now()), true, 'reopened warning holds job on v2');
  }

  // Point 2 (A3): Rename text comes ONLY after 15 min wait on v1; v1 pendingStop / wait note discarded on v2!
  {
    const data = baseV1Data();
    data.tabs.push({ sheetId: 777, title: APPLICATION_HISTORY_TAB, rowCount: 20, columnCount: 12, rows: [['myCol'], ['keep']] });
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
    const s1 = env.step({ action: 'migrate', confirmed: true });
    assert.equal(s1.result.step, 'blocked');
    assert.doesNotMatch(s1.result.screen, /\brename\b/i, 'Point 2: first stop must NOT show rename text yet');
    assert.match(s1.result.screen, /wait 15 (more )?minute/i);
    env.tick(5);
    const s2 = env.step({ action: 'migrate', confirmed: true });
    assert.equal(s2.result.step, 'blocked');
    assert.doesNotMatch(s2.result.screen, /\brename\b/i, 'Point 2: at 5 min still must NOT show rename text');
    assert.match(s2.result.screen, /wait 10 more minute/i);
    env.tick(11);
    const s3 = env.step({ action: 'migrate', confirmed: true });
    assert.equal(s3.result.step, 'blocked');
    assert.match(s3.result.screen, /\brename\b/i, 'Point 2: after 15 min still on v1, NOW shows rename text');

    // A v1 pendingStop is NEVER shown if the Sheet switched to v2 before the next read!
    const env2 = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let runId;
    env2.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env2.isVersionCell(c, '2')))) return 'stop';
        env2.apply(out);
        return undefined;
      },
    });
    const jh = env2.tab('Jobs').rows[0];
    jh[jh.indexOf('applicationStatus')] = 'BROKEN_HEAD';
    // Right after returning '2', stop keeps lock until quiet; after 16 min, releases lock with pendingStop!
    const holdStep = env2.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(holdStep.result.step, 'blocked');
    env2.tick(16);
    const releaseStep = env2.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(releaseStep.result.step, 'do');
    env2.apply(releaseStep);
    jh[jh.indexOf('BROKEN_HEAD')] = 'applicationStatus';
    env2.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'schemaVersion')[1] = '2';
    const afterV2 = env2.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.doesNotMatch(afterV2.result.screen ?? '', /\brename\b/i, 'Point 2: v1 pendingStop must NEVER be shown on v2');
  }

  // Point 3 (A4): Mixed-read digest covers ALL of Jobs (including old `history` cells!), Applications, ApplicationHistory, Profile (sans lock)!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    env.runToDone({
      onDo: (out) => {
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2')))) return 'stop';
        return undefined;
      },
    });
    const jTab = env.tab('Jobs');
    jTab.rows[1][jTab.rows[0].indexOf('historyRows')] = '';
    const hCol = jTab.rows[0].indexOf('history');
    const oldJ3Hist = jTab.rows[3][hCol];
    jTab.rows[3][hCol] = JSON.stringify([{ source: 'mail', date: '2026-12-27', outcome: 'applied', confidence: 'confirmed' }]);
    env.newSession();
    env.tick(16);
    const r1 = env.step({ action: 'migrate', confirmed: true, oldRunStopped: true });
    assert.equal(r1.result.step, 'blocked');
    assert.match(r1.result.screen, /read.*afresh/i);
    jTab.rows[3][hCol] = oldJ3Hist;
    const r2 = env.step({ action: 'migrate', runId: r1.result.runId, confirmed: true, oldRunStopped: true });
    assert.equal(r2.result.step, 'blocked', 'Point 3: read with different old history cell must restart comparison, not finish');
    assert.match(r2.result.screen, /read.*afresh/i);
    const fin = env.runToDone({ action: 'migrate', runId: r2.result.runId });
    assert.equal(fin.last.step, 'done', fin.last.screen);
  }

  // Point 4 (O2): Confirmation says to stop everything; if a late text lands on `2-to-1`,
  //               rollback blanks it and reads back before sending `1`!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.tick(16);
    const askRb = env.step({ action: 'rollback', confirmed: false });
    assert.equal(askRb.result.step, 'ask');
    assert.equal(askRb.result.ask, 'confirmRollback');
    assert.match(askRb.result.screen, /stop.*15 minute|15 minute.*stop/i);

    let rbRunId;
    env.runToDone({
      action: 'rollback',
      onDo: (out) => {
        rbRunId = out.result.runId ?? rbRunId;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2-to-1')))) return 'stop';
        return undefined;
      },
    });
    assert.equal(env.version(), '2-to-1');
    const w0 = env.step({ action: 'rollback', runId: rbRunId, confirmed: true });
    assert.equal(w0.result.ask, 'waitRollback');
    const jTab = env.tab('Jobs');
    jTab.rows[3][jTab.rows[0].indexOf('applicationStatus')] = 'No application recorded';
    env.tick(16);
    let nextStep = env.step({ action: 'rollback', runId: rbRunId, confirmed: true, oldRunStopped: true });
    if (nextStep.result.step === 'do' && nextStep.result.ops.every((o) => o.op === 'updateCells' && o.cells.every((c) => c.tab === 'Profile'))) {
      assert.ok(!nextStep.result.ops.some((o) => o.cells.some((c) => env.isVersionCell(c, '1'))), 'Point 4: must NEVER send 1 while text is present!');
      env.apply(nextStep);
      nextStep = env.step({ action: 'rollback', runId: rbRunId, confirmed: true, oldRunStopped: true });
    }
    assert.equal(nextStep.result.step, 'do');
    assert.ok(!nextStep.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '1'))), 'Point 4: must blank leftover text before sending 1');
    assert.ok(nextStep.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.tab === 'Jobs' && c.value === '')), 'Point 4: must emit blanking cells');
    env.apply(nextStep);
    env.tick(16);
    const doneRb = env.runToDone({ action: 'rollback' });
    assert.equal(doneRb.last.step, 'done', doneRb.last.screen);
    assert.equal(env.version(), '1');
    assert.equal(jTab.rows[3][jTab.rows[0].indexOf('applicationStatus')], '');
  }

  // Point 5 (A5, O7): Version 1 Setup retry with leftover ApplicationHistory tab + CHANGED_READ NEVER requests ApplicationHistory!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.tick(16);
    assert.equal(env.runToDone({ action: 'rollback' }).last.step, 'done');
    assert.equal(env.version(), '1');
    const data = env.readCodex();
    const badTabs = structuredClone(data.tabs);
    badTabs.Jobs.pages[0].grid.after += 1;
    const retry = planSetup({
      project: env.project, capabilities: SETUP_CAPABILITIES, interpretsInput: false,
      accounts: { drive: [ME], gmail: [ME] }, name: 'Sam Example', resumeFile: env.binding.resumeFile, resumeName: 'resume.pdf',
      facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles',
      file: data.file, tabNames: data.tabNames, tabs: badTabs,
    }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(retry.step, 'need');
    assert.equal(retry.need, 'again');
    const partial = planSetup({
      project: env.project, runId: retry.runId, capabilities: SETUP_CAPABILITIES, interpretsInput: false,
      accounts: { drive: [ME], gmail: [ME] }, name: 'Sam Example', resumeFile: env.binding.resumeFile, resumeName: 'resume.pdf',
      facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles',
      file: data.file, tabNames: data.tabNames, tabs: { Profile: data.tabs.Profile },
    }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(partial.step, 'need');
    assert.ok(!partial.tabs.includes(APPLICATION_HISTORY_TAB), `Point 5 (A5): v1 retry must NOT ask for ApplicationHistory: ${JSON.stringify(partial.tabs)}`);
    const noProf = planSetup({
      project: env.project, capabilities: SETUP_CAPABILITIES, interpretsInput: false,
      accounts: { drive: [ME], gmail: [ME] }, name: 'Sam Example', resumeFile: env.binding.resumeFile, resumeName: 'resume.pdf',
      facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles',
      file: data.file, tabNames: data.tabNames, tabs: {},
    }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(noProf.step, 'need');
    assert.ok(!noProf.tabs.includes(APPLICATION_HISTORY_TAB), `Point 5 (O7): without Profile must NOT ask for ApplicationHistory: ${JSON.stringify(noProf.tabs)}`);
  }

  // Point 6 (A6): Removing a required field from rolledBack ownership record makes it damaged/lost -> refuses immediate remigration!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    assert.equal(env.runToDone({ action: 'rollback' }).last.step, 'done');
    const ownPath = join(env.project, '.tapjob', 'migration.json');
    const rec = JSON.parse(readFileSync(ownPath, 'utf8'));
    delete rec.tabId;
    writeFileSync(ownPath, JSON.stringify(rec));
    const blocked = env.step({ action: 'migrate', confirmed: true });
    assert.equal(blocked.result.step, 'blocked', 'Point 6: damaged rolledBack record without tabId must be treated as lost');
    assert.doesNotMatch(blocked.result.screen, /\brename\b/i, 'Point 6 + Point 2: must wait 15 min first');
  }

  // Point 7 (A7): On version 2 with open attempt, active search ledger (its run holds lock), or only missing texts, migrate takes NO lock and writes NOTHING!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.tab('Jobs').rows[1][env.tab('Jobs').rows[0].indexOf('applicationStatus')] = '';
    // (a) Only missing readable texts on already-done v2 (once quiet): takes NO lock, says Sheet is on v2 & next ordinary step fills them!
    env.tick(16);
    const snapTexts = JSON.stringify(env.sheet.tabs);
    const textsOnly = env.step({ action: 'migrate', confirmed: true });
    assert.equal(textsOnly.result.step, 'done', 'Point 7: already-done v2 with only missing texts must not take a lock');
    assert.equal(textsOnly.result.alreadyVersion2, true);
    assert.equal(JSON.stringify(env.sheet.tabs), snapTexts);
    assert.match(textsOnly.result.screen, /version 2/i);
    assert.match(textsOnly.result.screen, /ordinary step.*fill|fill.*readable/i);

    // (b) Open search.json ledger whose run holds the Sheet lock on v2: refuses without taking a lock!
    const searchFile = join(env.project, '.tapjob', 'search.json');
    writeFileSync(searchFile, JSON.stringify({ run: ids.run, ledger: { runId: ids.run, saves: [] } }));
    const lockRow = env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock');
    lockRow[1] = JSON.stringify({ device: env.binding.deviceId, run: ids.run, epoch: 1, start: env.now(), heartbeat: env.now() });
    const snapSearch = JSON.stringify(env.sheet.tabs);
    const outSearch = env.step({ action: 'migrate', confirmed: true });
    assert.equal(outSearch.result.step, 'blocked', 'Point 7: v2 migrate must refuse when active search holds lock');
    assert.equal(JSON.stringify(env.sheet.tabs), snapSearch);
    assert.match(outSearch.result.screen, /version 2/i);
    assert.match(outSearch.result.screen, /ordinary step|fills/i);
    lockRow[1] = '';
    rmSync(searchFile, { force: true });

    // (c) Open attempt (`submitting`) on v2: refuses without taking a lock!
    env.tab('Applications').rows[1][env.tab('Applications').rows[0].indexOf('state')] = 'submitting';
    const snapBefore = JSON.stringify(env.sheet.tabs);
    const out = env.step({ action: 'migrate', confirmed: true });
    assert.equal(out.result.step, 'blocked', 'Point 7: v2 migrate must refuse when attempt is open');
    assert.equal(JSON.stringify(env.sheet.tabs), snapBefore);
    assert.match(out.result.screen, /version 2/i);
    assert.match(out.result.screen, /ordinary step|fills/i);
  }

  // Point 8 (A8, O5): Copy guard checks BOTH root and project; non-object inputs (`null`, `[]`, `123`) never crash with TypeError!
  {
    const unmarked = mkdtempSync(join(tmpdir(), 'tapjob-unmarked-'));
    t.after(() => rmSync(unmarked, { recursive: true, force: true }));
    mkdirSync(join(unmarked, '.tapjob'), { recursive: true });
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs, bindingExtra: { copy: true } });
    const res = planSetup({
      root: unmarked, project: env.project, capabilities: SETUP_CAPABILITIES, interpretsInput: false,
      accounts: { drive: [ME], gmail: [ME] }, name: 'Sam Example', resumeFile: env.binding.resumeFile, resumeName: 'resume.pdf',
    }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(res.step, 'blocked');
    assert.match(res.screen, /copy/i);

    for (const cli of [APPLY_CLI, SUBMIT_CLI, TRACK_CLI]) {
      for (const badJson of ['null', '[]', '123']) {
        const run = spawnSync(process.execPath, [cli, 'report'], { input: badJson, encoding: 'utf8' });
        assert.notEqual(run.status, 1, `${cli} with ${badJson} crashed: ${run.stderr}`);
        assert.doesNotMatch(`${run.stdout}\n${run.stderr}`, /TypeError/i);
      }
    }
  }

  // Point 9 (O3): Refused foreign runId stays refused on 1st, 2nd, AND 3rd try for BOTH migrate and rollback!
  {
    const foreignId = '00000000-0000-4000-8000-00000000f00d';
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const r = env.step({ action: 'migrate', runId: foreignId, confirmed: true });
      assert.equal(r.result.step, 'blocked', `Point 9: migrate foreign runId try ${attempt} must be refused`);
    }
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.tick(16);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const r = env.step({ action: 'rollback', runId: foreignId, confirmed: true });
      assert.equal(r.result.step, 'blocked', `Point 9: rollback foreign runId try ${attempt} must be refused`);
    }
  }

  // Point 10 (O4): Mid-migration thrown stop (>500 rows or unknown field) releases BOTH locks and does not falsely say "Nothing was changed"!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'addTab')) return 'stop';
        return undefined;
      },
    });
    const jTab = env.tab('Jobs');
    jTab.rows[1][jTab.rows[0].indexOf('history')] = JSON.stringify([
      { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', bogusField: 'x' },
    ]);
    // While not quiet yet, mid-migration stop keeps BOTH locks and names the wait; once quiet, releases lock!
    const sHold = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(sHold.result.step, 'blocked', 'Point 10 + Round 4: while not quiet, stop keeps lock');
    assert.match(sHold.result.screen, /15 more minute/i);
    assert.notEqual(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '', 'lock stays held until quiet');
    env.tick(16);
    const s1 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(s1.result.step, 'do', 'Point 10: mid-migration stop releases Sheet lock once quiet');
    env.apply(s1);
    const prof = env.tab('Profile').rows;
    assert.equal(prof.find((r, i) => i > 0 && r[0] === 'lock')[1], '', 'Point 10: Sheet lock must be cleared');
    const s2 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(s2.result.step, 'blocked');
    assert.doesNotMatch(s2.result.screen, /nothing was changed/i, 'Point 10: must NOT claim nothing was changed after saves landed');
  }

  // Point 11 (O8): Failed rollback returning to v2 when a history row was deleted does NOT claim "Your version 2 records are intact"!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.tick(16);
    env.runToDone({
      action: 'rollback',
      onDo: (out) => {
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2-to-1')))) return 'stop';
        return undefined;
      },
    });
    env.tab(APPLICATION_HISTORY_TAB).rows.splice(1, 1);
    env.newSession();
    env.tick(16);
    const fin = env.runToDone({ action: 'rollback' });
    assert.equal(fin.last.step, 'blocked');
    assert.equal(env.version(), '2');
    assert.doesNotMatch(fin.last.screen, /records are intact/i, 'Point 11: must NOT say records are intact when a row is missing');
  }

  // Extra planted-fault guards from Fix Round 2 Tests:
  // (a) Wait after another try of `2-to-1` before `1` (recent quietSince resets the 15-min wait!)
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    let rbRunId;
    env.runToDone({
      action: 'rollback',
      onDo: (out) => {
        rbRunId = out.result.runId ?? rbRunId;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2-to-1')))) return 'stop';
        return undefined;
      },
    });
    env.step({ action: 'rollback', runId: rbRunId, confirmed: true });
    env.tick(20);
    // Simulate a recent save recorded 5 min ago in migration-quiet.json for this run!
    const quietPath = join(env.project, '.tapjob', 'migration-quiet.json');
    writeFileSync(quietPath, JSON.stringify({
      version: 1,
      sheetId: env.binding.sheetId,
      runId: rbRunId,
      quietSince: new Date(Date.parse(env.now()) - 5 * 60000).toISOString().replace(/\.\d+Z$/, 'Z'),
      releaseCount: 0,
      atRest: false,
    }));
    const waitMore = env.step({ action: 'rollback', runId: rbRunId, confirmed: true });
    assert.equal(waitMore.result.step, 'ask', 'must still wait when quietSince is only 5 min ago');
    assert.equal(waitMore.result.ask, 'waitRollback');
    assert.equal(waitMore.result.waitMinutes, 10);
  }

  // (b) 15-minute wait when starting over (R4): renaming immediately (< 15 min since last save) MUST wait!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let runId;
    env.runToDone({
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'addTab')) return 'stop';
        return undefined;
      },
    });
    env.tab(APPLICATION_HISTORY_TAB).title = 'RenamedEarly';
    const jh = env.tab('Jobs').rows[0];
    for (let c = 0; c < jh.length; c += 1) if (['applicationStatus', 'employerHistory', 'historyRows'].includes(jh[c])) jh[c] = `Old_${jh[c]}`;
    env.tick(4);
    const waitStartOver = env.step({ action: 'migrate', runId, confirmed: true });
    assert.equal(waitStartOver.result.step, 'ask', 'must wait 15 min before starting over');
    assert.equal(waitStartOver.result.ask, 'waitQuiet');
    assert.match(waitStartOver.result.screen, /wait \d+ more minute/i);
  }

  // (c) rowsDontFit stopWithRenameWait counts from quiet note and shows rename text after 15 min
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.tick(16);
    assert.equal(env.runToDone({ action: 'rollback' }).last.step, 'done');
    env.tick(16);
    // Shrink j1's v1 history to [] so existing ApplicationHistory rows exceed v1 entries (`rowsDontFit`)
    const jTab = env.tab('Jobs');
    jTab.rows[1][jTab.rows[0].indexOf('history')] = '[]';
    // Force not-quiet (e.g., right after an interrupted attempt or damaged quiet note)
    writeFileSync(join(env.project, '.tapjob', 'migration-quiet.json'), JSON.stringify({
      version: 1, sheetId: env.binding.sheetId, runId: ids.make(9901), quietSince: env.now(), releaseCount: 0, atRest: false,
    }));
    const first = env.step({ action: 'migrate', confirmed: true });
    assert.equal(first.result.step, 'ask');
    assert.equal(first.result.ask, 'waitQuiet');
    assert.doesNotMatch(first.result.screen, /\brename\b/i);
    assert.match(first.result.screen, /wait 15 (more )?minute/i);
    env.tick(16);
    const second = env.step({ action: 'migrate', confirmed: true });
    assert.equal(second.result.step, 'blocked');
    assert.match(second.result.screen, /\brename\b/i, '16 min later rowsDontFit must show rename text, not reset wait');
  }
});


// ============================================================================
// 17. Fix Round 3 (Points 1-8: A1-A7, O1-O5)
// ============================================================================

test('Fix Round 3: Points 1-8 (quiet wait on delayed saves, action-scoped runIds, full record validation, abandoned ledger, failed account writes nothing, find copy-guard before step check, O4/O5 texts)', (t) => {
  // Point 1 (A1): Delayed Step 4b `historyRows` save retried -> Step 5 MUST wait 15 min before switching to '2',
  // counting from the first fresh read after the save (both Codex and Claude)!
  for (const app of ['codex', 'claude']) {
    const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
    let delayedList = false;
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        if (!delayedList && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.tab === 'Jobs' && c.header === 'historyRows'))) {
          delayedList = true;
          env.apply(out, { mode: 'lostNotLanded' });
          return 'stop';
        }
        env.apply(out);
        return undefined;
      },
    });
    assert.equal(delayedList, true, `${app}: must reach Step 4b list save`);
    env.tick(4);
    // Repeat missing list save (allowed immediately!)
    let retryStep = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    if (retryStep.result.step === 'need') retryStep = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(retryStep.result.step, 'do', `${app}: missing list save may be repeated at once`);
    assert.ok(retryStep.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.header === 'historyRows')));
    env.apply(retryStep);
    env.tick(1);
    // Next step MUST NOT write schemaVersion='2', MUST NOT release locks, MUST wait 15 min from THIS first fresh read!
    const waitStep = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(waitStep.result.step, 'ask', `${app}: Step 5 must wait for quiet time (got ${JSON.stringify(waitStep.result)})`);
    assert.equal(waitStep.result.ask, 'waitQuiet');
    assert.equal(waitStep.result.waitMinutes, 15);
    assert.equal(env.version(), '1', `${app}: version must stay 1 while waiting`);
    assert.notEqual(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '', `${app}: Sheet lock must stay held while waiting`);
    // After 16 more min, finishes cleanly!
    env.tick(16);
    const fin = env.runToDone({ action: 'migrate', runId });
    assert.equal(fin.last.step, 'done', `${app}: finishes after quiet window: ${fin.last.screen}`);
    assert.equal(env.version(), '2');
  }

  // Point 1 (A2): Delayed Step 6 readable-column save retried -> Step 6 MUST wait 15 min before releasing locks / saying done!
  for (const app of ['codex', 'claude']) {
    const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
    let delayedText = false;
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        if (!delayedText && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.tab === 'Jobs' && ['applicationStatus', 'employerHistory'].includes(c.header)))) {
          delayedText = true;
          env.apply(out, { mode: 'lostNotLanded' });
          return 'stop';
        }
        env.apply(out);
        return undefined;
      },
    });
    assert.equal(delayedText, true, `${app}: must reach Step 6 text save`);
    env.tick(4);
    let retryText = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    if (retryText.result.step === 'need') retryText = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(retryText.result.step, 'do', `${app}: missing text save may be repeated at once`);
    env.apply(retryText);
    env.tick(1);
    const waitDone = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(waitDone.result.step, 'ask', `${app}: Step 6 must NOT finish or release locks before quiet time (got ${JSON.stringify(waitDone.result)})`);
    assert.equal(waitDone.result.ask, 'waitQuiet');
    assert.notEqual(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '', `${app}: Sheet lock stays held while waiting`);
    env.tick(16);
    const fin = env.runToDone({ action: 'migrate', runId });
    assert.equal(fin.last.step, 'done', `${app}: finishes after quiet window: ${fin.last.screen}`);
  }

  // Point 1 (Last save: delayed lock:release waits 15 min keeping local lock before retrying release!)
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    const delayedRelease = [];
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        const isRelease = env.version() === '2' && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.tab === 'Profile' && c.value === ''));
        if (!delayedRelease.length && isRelease) {
          env.apply(out, { mode: 'delay', delayed: delayedRelease });
          return 'stop';
        }
        env.apply(out);
        return undefined;
      },
    });
    assert.equal(delayedRelease.length, 1, 'must hit Step 6 lock release');
    env.tick(4);
    // At t=4: sees lock still held -> starts 15m quiet wait from THIS read, keeps BOTH locks!
    const waitRel = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(waitRel.result.step, 'ask', `must wait while delayed lock release has not landed (got ${JSON.stringify(waitRel.result)})`);
    assert.equal(waitRel.result.ask, 'waitQuiet');
    // Late lock:release arrives at t=8 (within 10 min!), clearing Profile.lock on the Sheet!
    env.tick(4);
    delayedRelease.shift()();
    assert.equal(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '');
    // Another run (`run.start`) at t=8 STILL cannot take the lock on this machine because local lock stays held!
    const otherTry = runMod.start({ root: env.project, accounts: [ME], file: env.readCodex().file, tabs: env.readCodex().tabs }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(otherTry.ok, false, 'other run cannot take lock while local lock is held');
    // Now release was sent ONCE and landed -> next read finishes cleanly at once!
    const fin = env.runToDone({ action: 'migrate', runId });
    assert.equal(fin.last.step, 'done', fin.last.screen);
  }

  // Point 2 (A3, O2, O3): Action-scoped runIds (including on `done`), rollback cannot reuse migrate's runId/lock,
  // and rollback on v1 during unfinished migration says so clearly without "Nothing was changed"!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    // Advance migrate until right after '2' lands (still holding lock!)
    let migRunId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        migRunId = out.result.runId ?? migRunId;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2')))) return 'stop';
        return undefined;
      },
    });
    // Passing migrate's runId to rollback with confirmed:false MUST be refused (saying leave out runId), NEVER write 2-to-1!
    const cross = env.step({ action: 'rollback', runId: migRunId, confirmed: false });
    assert.equal(cross.result.step, 'blocked', 'Point 2 (A3): rollback must refuse migrate runId');
    assert.match(cross.result.screen, /leave out.*runId|belongs to.*update/i);
    assert.equal(env.version(), '2');
    // Finish migrate -> once quiet, `done` returns a runId; passing THAT done runId to migrate works, to rollback is refused!
    const fin = env.runToDone({ action: 'migrate', runId: migRunId });
    assert.equal(fin.last.step, 'done');
    env.tick(16);
    const doneAgain = env.step({ action: 'migrate' });
    assert.equal(doneAgain.result.step, 'done');
    assert.ok(doneAgain.result.runId, 'done returns runId');
    const sameAct = env.step({ action: 'migrate', runId: doneAgain.result.runId });
    assert.equal(sameAct.result.step, 'done', 'Point 2 (O3): runId returned by done is accepted by same action');
    const otherAct = env.step({ action: 'rollback', runId: doneAgain.result.runId });
    assert.equal(otherAct.result.step, 'blocked', 'Point 2 (O3): runId returned by done is refused by other action');
    assert.match(otherAct.result.screen, /leave out.*runId/i);

    // O2: "Take my Sheet back" while an update is unfinished on v1 (after quiet time, says unfinished and names lock!)
    const env2 = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    env2.runToDone({
      action: 'migrate',
      onDo: (out) => {
        env2.apply(out);
        if (out.result.ops.some((o) => o.op === 'addTab')) return 'stop';
        return undefined;
      },
    });
    // First read starts quiet time (wait); after 16 min, reports unfinished update truthfully!
    const rbMidWait = env2.step({ action: 'rollback', confirmed: true });
    assert.equal(rbMidWait.result.step, 'ask');
    assert.equal(rbMidWait.result.ask, 'waitQuiet');
    env2.tick(16);
    const rbMid = env2.step({ action: 'rollback', confirmed: true });
    assert.doesNotMatch(rbMid.result.screen, /nothing was changed/i, 'Point 2 (O2): must NEVER say Nothing was changed during unfinished update');
    assert.match(rbMid.result.screen, /version 1/i);
    assert.match(rbMid.result.screen, /ignored/i);
    assert.match(rbMid.result.screen, /update my Sheet/i);
    assert.match(rbMid.result.screen, /lock/i, 'Point 2 (O2): must name the lock that is still held');
  }

  // Point 3 (A4): Damaged nested `rowDigests.Jobs.rows` AND missing `rollback.sendingOne` count as damaged/lost (never crash!)
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'addTab')) return 'stop';
        return undefined;
      },
    });
    const ownPath = join(env.project, '.tapjob', 'migration.json');
    const rec = JSON.parse(readFileSync(ownPath, 'utf8'));
    delete rec.rowDigests.Jobs.rows;
    writeFileSync(ownPath, JSON.stringify(rec));
    const sHold = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(sHold.result.step, 'blocked', 'Point 3 (A4) + Round 4: while not quiet, holds lock and does not crash');
    env.tick(16);
    const s1 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(s1.result.step, 'do', 'Point 3 (A4): once quiet, releases lock, never crashes');
    env.apply(s1);
    assert.equal(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '');
    const s2 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(s2.result.step, 'blocked');
    assert.doesNotMatch(s2.result.screen, /Cannot convert undefined/i);

    // Missing `rollback.sendingOne` on 2-to-1 must count as lost/damaged and stop for supervised recovery!
    const env2 = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env2.runToDone({ action: 'migrate' }).last.step, 'done');
    let rbRun;
    env2.runToDone({
      action: 'rollback',
      onDo: (out) => {
        rbRun = out.result.runId ?? rbRun;
        env2.apply(out);
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env2.isVersionCell(c, '2-to-1')))) return 'stop';
        return undefined;
      },
    });
    env2.step({ action: 'rollback', runId: rbRun, confirmed: true });
    env2.tick(16);
    const p2 = join(env2.project, '.tapjob', 'migration.json');
    const r2 = JSON.parse(readFileSync(p2, 'utf8'));
    delete r2.rollback.sendingOne;
    writeFileSync(p2, JSON.stringify(r2));
    const stop2 = env2.step({ action: 'rollback', runId: rbRun, confirmed: true, oldRunStopped: true });
    assert.notEqual(env2.version(), '1', 'Point 3 (A4): damaged rollback record must NEVER permit switching to 1');
    if (stop2.result.step === 'do') {
      assert.ok(!stop2.result.ops.some((o) => o.cells?.some((c) => env2.isVersionCell(c, '1'))));
      env2.apply(stop2);
      const stop2b = env2.step({ action: 'rollback', runId: rbRun, confirmed: true, oldRunStopped: true });
      assert.equal(stop2b.result.step, 'blocked');
    } else {
      assert.equal(stop2.result.step, 'blocked');
    }
  }

  // Point 4 (A5): Abandoned search.json ledger (when its run does NOT hold any lock) does NOT block rollback or migrate!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    writeFileSync(join(env.project, '.tapjob', 'search.json'), JSON.stringify({
      run: '00000000-0000-4000-8000-00000000dead',
      ledger: { runId: '00000000-0000-4000-8000-00000000dead', saves: [] },
    }));
    const fin = env.runToDone({ action: 'rollback' });
    assert.equal(fin.last.step, 'done', `Point 4 (A5): abandoned search ledger must NOT block rollback: ${fin.last.screen}`);
    assert.equal(env.version(), '1');
  }

  // Point 5 (A6): After a failed account check while holding the Sheet lock, write NOTHING (not even Profile.lock!)
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'appendRows')) return 'stop';
        return undefined;
      },
    });
    const lockBefore = env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1];
    assert.ok(lockBefore.includes(runId));
    const read = env.readCodex();
    const badAcct = planMigration({
      project: env.project, runId, action: 'migrate', confirmed: true, oldRunStopped: true,
      capabilities: MIGRATE_CAPABILITIES, interpretsInput: false,
      accounts: ['other@example.test'], file: read.file,
      tabNames: read.tabNames, allTabNames: read.allTabNames, tabIds: read.tabIds, tabColumns: read.tabColumns, tabs: read.tabs,
    }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(badAcct.step, 'blocked', `Point 5 (A6): failed account check must return blocked, NEVER do (got ${JSON.stringify(badAcct)})`);
    assert.match(badAcct.screen, /lock/i, 'Point 5 (A6): must mention that the lock is still held');
    assert.equal(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], lockBefore);
  }

  // Point 6 (A7): Find CLI `report` with conflicting `step:"check"` in copy-marked folder refuses copy mark BEFORE retiring `.save`!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs, bindingExtra: { copy: true } });
    const readsDir = join(env.project, '.tapjob', 'reads');
    mkdirSync(readsDir, { recursive: true });
    const savePath = join(readsDir, `${mark('copy-find-twice')}-pending.save`);
    const saveContent = JSON.stringify({ session: mark('copy-find-twice'), run: ids.run, held: true, step: 'migrate', sheetId: env.binding.sheetId, tabs: [], at: env.now(), asked: {}, parts: [] });
    writeFileSync(savePath, saveContent);
    const run = spawnSync(process.execPath, [join(REPO_ROOT, 'skills/tapjob-find/scripts/find.mjs'), 'report'], {
      input: JSON.stringify({ root: env.project, step: 'check' }),
      encoding: 'utf8',
      env: { ...process.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'copy-find-twice' },
    });
    assert.match(`${run.stdout}\n${run.stderr}`, /copy/i, `Point 6 (A7): find report with conflicting step must refuse copy mark first (got ${run.stdout})`);
    assert.equal(existsSync(savePath), true, 'Point 6 (A7): pending .save must NOT be retired before copy guard');
    assert.equal(readFileSync(savePath, 'utf8'), saveContent);
  }

  // Point 7 (O5) + Point 8 (O4a & O4b):
  // (a) O4a: Confirmation with BOTH a standing-blocker warning AND a v1-cleared warning reports reopenedWarningJobs === 1 (NOT 2!)
  // (b) O5: Way back blocked ONLY by reopened warning tells person to answer it first ("did not apply" opens way back; other answer closes it),
  //         and answering "did not apply" opens way back again!
  {
    const data = baseV1Data({
      customize: (b, { j2, j3 }) => {
        b.Applications = [
          applicationRecord('B', 'queued', {
            applicationId: '00000000-0000-4000-8000-000000006021',
            jobId: j2.jobId,
            blockers: ['history'],
            evidence: [
              { at: AT, kind: 'approved', detail: 'Approved', title: j2.title, url: j2.url },
              { at: AT, kind: 'historyWarning', detail: 'Standing warning' },
            ],
            nextAction: 'Ask person',
          }),
          applicationRecord('C', 'queued', {
            applicationId: '00000000-0000-4000-8000-000000006022',
            jobId: j3.jobId,
            blockers: [],
            evidence: [
              { at: AT, kind: 'approved', detail: 'Approved', title: j3.title, url: j3.url },
              { at: AT, kind: 'historyWarning', detail: 'Reopened warning' },
            ],
            nextAction: '',
          }),
        ];
      },
    });
    const env = makeEnv(t, { app: 'codex', tabs: data.tabs });
    const askRes = env.step({ action: 'migrate', confirmed: false });
    assert.equal(askRes.result.reopenedWarningJobs, 1, 'Point 8 (O4a): standing-blocker warning must NOT be counted as reopened');
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.tick(16);

    // Rollback blocked ONLY by the reopened warning -> says to answer it first ("did not apply" opens way back; any other answer closes it)!
    const rbStop = env.step({ action: 'rollback', confirmed: true });
    assert.equal(rbStop.result.step, 'blocked');
    assert.match(rbStop.result.screen, /did not apply/i, 'Point 7 (O5): refusal must explain that "did not apply" opens the way back again');
    assert.match(rbStop.result.screen, /answer/i);
  }

  // (c) O4b: A v1 pendingStop is thrown away on v2 (afterV2 MUST NOT return blocked with the v1 stop!)
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2')))) return 'stop';
        env.apply(out);
        return undefined;
      },
    });
    const jh = env.tab('Jobs').rows[0];
    jh[jh.indexOf('applicationStatus')] = 'BROKEN_HEAD';
    const holdStep = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(holdStep.result.step, 'blocked');
    env.tick(16);
    const releaseStep = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(releaseStep.result.step, 'do');
    env.apply(releaseStep);
    // Restore heading and switch Sheet to v2 (simulating late `2` landing!)
    jh[jh.indexOf('BROKEN_HEAD')] = 'applicationStatus';
    env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'schemaVersion')[1] = '2';
    const afterV2 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.notEqual(afterV2.result.step, 'blocked', `Point 8 (O4b): v1 pendingStop must be discarded on v2, never shown (got ${JSON.stringify(afterV2.result)})`);
  }
});


// ============================================================================
// 18. Fix Round 4 (Points 1-4: A1-A5, O1-O7 — one quiet time, always)
// ============================================================================

test('Fix Round 4: one quiet time (two equal retries, old Jobs read, v2 stop keeps lock, interpretsInput:true, quiet from first read, no heartbeat loop, release once vs twice, both files lost, O3 ordinary lock, O6 cwd copy guard)', (t) => {
  // 1. Quiet time counts from FIRST fresh read after save (O7), NOT from when save was returned;
  //    every wait ends after ONE round with a stale lock (no heartbeat save during/after wait!);
  //    normal update has EXACTLY 2 waits (before '2' and before end); normal rollback has EXACTLY 2 waits (on '2-to-1' and before end),
  //    with '2-to-1' following blanked texts at once!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    const askMig = env.step({ action: 'migrate', confirmed: false });
    assert.equal(askMig.result.step, 'ask');
    assert.match(askMig.result.screen, /30 minute/i, 'confirmMigrate must mention ~30 minutes');

    let runId;
    const waitPoints = [];
    let heartbeatsAfterWait = 0;
    let justWaited = false;
    for (let i = 0; i < 30; i += 1) {
      const out = env.step({ action: 'migrate', ...(runId && { runId }), confirmed: true, oldRunStopped: true });
      runId = out.result.runId ?? runId;
      if (out.result.step === 'done') break;
      if (out.result.step === 'do') {
        const isHeartbeat = out.result.ops.every((o) => o.op === 'updateCells' && o.cells.every((c) => c.tab === 'Profile' && c.header === 'value' && c.value !== '' && !env.isVersionCell(c)));
        if (justWaited && isHeartbeat) heartbeatsAfterWait += 1;
        justWaited = false;
        const isLists = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.header === 'historyRows'));
        env.apply(out);
        if (isLists) {
          // O7: Wait 9 minutes BEFORE sending the next fresh read -> quiet time must STILL be 15 min from THIS read!
          env.tick(9);
        }
      } else if (out.result.step === 'ask' && out.result.ask === 'waitQuiet') {
        waitPoints.push({ ver: env.version(), waitMinutes: out.result.waitMinutes });
        assert.equal(out.result.waitMinutes, 15, 'O7: quiet time must start at 15m from first fresh read after save, not save return time');
        assert.match(out.result.screen, /lock.*held|held.*lock/i, 'every wait must say the lock is held until then');
        // After 9 more minutes -> still 6 minutes left!
        env.tick(9);
        const mid = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
        assert.equal(mid.result.step, 'ask');
        assert.equal(mid.result.ask, 'waitQuiet');
        assert.equal(mid.result.waitMinutes, 6, 'O7: 9m after first read must leave 6m');
        // Finish remaining 7 min (16 min total -> Sheet lock is now STALE!) -> next step must proceed in ONE round with NO heartbeat!
        env.tick(7);
        justWaited = true;
      } else {
        assert.fail(`Unexpected step on normal migrate: ${JSON.stringify(out.result)}`);
      }
    }
    assert.equal(env.version(), '2');
    assert.equal(heartbeatsAfterWait, 0, 'Point 1: NO heartbeat save may be emitted right after a quiet wait');
    assert.deepEqual(waitPoints.map((w) => w.ver), ['1', '2'], 'Point 1: normal update has EXACTLY 2 waits (before 2, and before release/end)');

    // Wait 16 min so update's lock:release is quiet, then run normal rollback -> EXACTLY 2 waits (on 2-to-1 and before end on 1),
    // and 2-to-1 follows blanked texts AT ONCE!
    env.tick(16);
    const askRb = env.step({ action: 'rollback', confirmed: false });
    assert.equal(askRb.result.step, 'ask');
    assert.match(askRb.result.screen, /30 minute/i, 'confirmRollback must mention ~30 minutes');
    let rbRun;
    const rbWaits = [];
    let prevWasBlank = false;
    let twoToOneFollowedBlankAtOnce = false;
    for (let i = 0; i < 30; i += 1) {
      const out = env.step({ action: 'rollback', ...(rbRun && { runId: rbRun }), confirmed: true, oldRunStopped: true });
      rbRun = out.result.runId ?? rbRun;
      if (out.result.step === 'done') break;
      if (out.result.step === 'do') {
        const isBlank = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.tab === 'Jobs' && c.value === ''));
        const isTwoToOne = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2-to-1')));
        if (prevWasBlank && isTwoToOne) twoToOneFollowedBlankAtOnce = true;
        prevWasBlank = isBlank;
        env.apply(out);
      } else if (out.result.step === 'ask' && ['waitRollback', 'waitQuiet'].includes(out.result.ask)) {
        rbWaits.push({ ver: env.version(), ask: out.result.ask, waitMinutes: out.result.waitMinutes });
        prevWasBlank = false;
        env.tick((out.result.waitMinutes ?? 15) + 1);
      } else {
        assert.fail(`Unexpected step on normal rollback: ${JSON.stringify(out.result)}`);
      }
    }
    assert.equal(twoToOneFollowedBlankAtOnce, true, 'Point 1: 2-to-1 must follow blanked texts at once without a wait');
    assert.deepEqual(rbWaits.map((w) => w.ver), ['2-to-1', '1'], 'Point 1: normal rollback has EXACTLY 2 waits (on 2-to-1, and before release/end on 1)');
    assert.equal(env.version(), '1');
  }

  // 2. Two equal retries with the second one late (A1): second retry resets quiet time so command waits 15m after retry!
  for (const app of ['codex', 'claude']) {
    const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
    const delayed = [];
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        if (!delayed.length && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.header === 'historyRows'))) {
          env.apply(out, { mode: 'delay', delayed });
          return 'stop';
        }
        env.apply(out);
        return undefined;
      },
    });
    env.tick(9);
    // Repeat identical list save at minute 9 and delay it too!
    let retry2 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    if (retry2.result.step === 'need') retry2 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(retry2.result.step, 'do');
    env.apply(retry2, { mode: 'delay', delayed });
    // Now deliver try #1! Next fresh read at t=13 sees matching historyRows, YET quiet time MUST start at t=13 (15 min left), NOT 6 min!
    env.tick(4);
    delayed.shift()();
    const waitAfterRetry = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(waitAfterRetry.result.step, 'ask', `${app} A1: delivering #1 must NOT settle #2's quiet time`);
    assert.equal(waitAfterRetry.result.waitMinutes, 15, `${app} A1: full 15 min wait must start from first read after #2`);
    assert.equal(env.version(), '1');
  }

  // 3. Old Jobs read matching texts (A2): MUST NOT settle delayed Step 6 text save — still waits 15 min!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    const oldJobsSnapshot = env.tab('Jobs').rows.map((r) => [...r]);
    env.tick(16);
    assert.equal(env.runToDone({ action: 'rollback' }).last.step, 'done');
    env.tick(16);
    const delayedText = [];
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        if (!delayedText.length && env.version() === '2' && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => ['applicationStatus', 'employerHistory'].includes(c.header)))) {
          env.apply(out, { mode: 'delay', delayed: delayedText });
          return 'stop';
        }
        env.apply(out);
        return undefined;
      },
    });
    assert.equal(delayedText.length, 1);
    // Feed the old Jobs rows (which already had the filled texts!) while delayed text save is in flight!
    env.tab('Jobs').rows = oldJobsSnapshot;
    const res = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(res.result.step, 'ask', 'A2: old Jobs read with matching texts must STILL wait 15m quiet time');
    assert.equal(res.result.waitMinutes, 15);
    assert.notEqual(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '', 'A2: lock must NOT be released early');
  }

  // 4. Stop on version 2 after deleted row OR stale read while not quiet (A3, O1): MUST NOT release either lock!
  for (const kind of ['deletedRow', 'staleRead']) {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let runId;
    const delayedText = [];
    let staleJobs = null;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        if (!staleJobs && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.header === 'historyRows'))) {
          staleJobs = env.tab('Jobs').rows.map((r) => [...r]);
        }
        if (!delayedText.length && env.version() === '2' && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => ['applicationStatus', 'employerHistory'].includes(c.header)))) {
          env.apply(out, { mode: 'delay', delayed: delayedText });
          return 'stop';
        }
        env.apply(out);
        return undefined;
      },
    });
    if (kind === 'deletedRow') env.tab(APPLICATION_HISTORY_TAB).rows.splice(1, 1);
    else env.tab('Jobs').rows = staleJobs;

    const stopped = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(stopped.result.step, 'blocked', `A3/O1 (${kind}): stop while not quiet must return blocked, NEVER do (lock release)!`);
    assert.match(stopped.result.screen, /15.*minute|minute.*lock/i, `A3/O1 (${kind}): must tell how many minutes until lock can be released`);
    assert.notEqual(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '', `A3/O1 (${kind}): Sheet lock MUST remain held!`);
    // Other run cannot start while lock stays held!
    const tryFind = runMod.start({ root: env.project, accounts: [ME], file: env.readCodex().file, tabs: env.readCodex().tabs }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(tryFind.ok, false, `A3/O1 (${kind}): ordinary run cannot take lock while stop is waiting for quiet`);
  }

  // 5. `interpretsInput: true` end-to-end (O2): strip leading apostrophe on written cells -> migrate AND rollback finish cleanly!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    const stripApostrophes = () => {
      for (const tab of env.sheet.tabs) {
        for (const r of tab.rows) {
          for (let c = 0; c < r.length; c += 1) {
            if (typeof r[c] === 'string' && r[c].startsWith("'")) r[c] = r[c].slice(1);
          }
        }
      }
    };
    let runId;
    let doneMig = false;
    for (let i = 0; i < 30; i += 1) {
      const read = env.readCodex();
      const res = planMigration({
        project: env.project, ...(runId && { runId }), action: 'migrate', confirmed: true, oldRunStopped: true,
        capabilities: MIGRATE_CAPABILITIES, interpretsInput: true, accounts: [ME], ...read,
      }, { lockRoot: env.lockRoot, now: env.now() });
      runId = res.runId ?? runId;
      if (res.step === 'done') { doneMig = true; break; }
      if (res.step === 'do') { env.apply({ result: res }); stripApostrophes(); }
      else if (res.step === 'ask') env.tick((res.waitMinutes ?? 15) + 1);
      else assert.fail(`O2 interpretsInput:true migrate failed: ${JSON.stringify(res)}`);
    }
    assert.equal(doneMig, true, 'O2: interpretsInput:true must finish migration cleanly');
    assert.equal(env.version(), '2');
  }

  // 6. Both files lost on migrated Sheet with our tab (A4, O4) + lost/damaged quiet note (O5): ALWAYS count 15m from now!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        env.apply(out);
        if (env.version() === '2' && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => ['applicationStatus', 'employerHistory'].includes(c.header)))) return 'stop';
        return undefined;
      },
    });
    // Remove BOTH migration.json AND migration-quiet.json!
    rmSync(join(env.project, '.tapjob', 'migration.json'), { force: true });
    rmSync(join(env.project, '.tapjob', 'migration-quiet.json'), { force: true });
    env.tick(3);
    const res = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(res.result.step, 'ask', `O4: losing BOTH files must wait 15m, NOT release lock (got ${JSON.stringify(res.result)})`);
    assert.equal(res.result.waitMinutes, 15);
    assert.notEqual(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '');

    // Corrupt migration-quiet.json -> MUST also wait 15m from now!
    writeFileSync(join(env.project, '.tapjob', 'migration-quiet.json'), '{broken');
    env.tick(20);
    const resBad = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(resBad.result.step, 'ask', 'O5: damaged quiet note must count 15m from now');
    assert.equal(resBad.result.waitMinutes, 15);
  }

  // 7. Release sent twice -> keeps local lock for one more quiet time! (Point 1 bullet 8)
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let runId;
    let droppedRel = false;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        const isRel = env.version() === '2' && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.tab === 'Profile' && c.value === ''));
        if (!droppedRel && isRel) {
          droppedRel = true;
          env.apply(out, { mode: 'drop' });
          return 'stop';
        }
        env.apply(out);
        return undefined;
      },
    });
    assert.equal(droppedRel, true);
    // First read sees lock still held -> waits 15m quiet time, then sends release a 2nd time!
    const w1 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(w1.result.step, 'ask');
    env.tick(16);
    const rel2 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(rel2.result.step, 'do');
    env.apply(rel2);
    assert.equal(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '');
    // Release was sent TWICE -> next read MUST keep local lock for ONE MORE quiet time (15m)!
    const w2 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(w2.result.step, 'ask', 'Point 1: releaseCount > 1 must wait one more quiet time keeping local lock');
    assert.equal(w2.result.waitMinutes, 15);
    const blockedOther = runMod.start({ root: env.project, accounts: [ME], file: env.readCodex().file, tabs: env.readCodex().tabs }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(blockedOther.ok, false, 'local lock stays held during extra quiet time');
    env.tick(16);
    const fin = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(fin.result.step, 'done');
  }

  // 8. O5 gaps: way back cannot begin while not quiet (e.g., active/damaged quiet note); restored v2 waits before releasing lock!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    // Simulate a not-at-rest quiet note -> way back MUST wait quiet before beginning!
    writeFileSync(join(env.project, '.tapjob', 'migration-quiet.json'), JSON.stringify({
      version: 1, sheetId: env.binding.sheetId, runId: ids.make(9902), quietSince: env.now(), releaseCount: 0, atRest: false,
    }));
    const rbTooSoon = env.step({ action: 'rollback', confirmed: true });
    assert.equal(rbTooSoon.result.step, 'ask', 'O5: way back must not begin while not quiet');
    assert.equal(rbTooSoon.result.waitMinutes, 15);

    // Wait quiet, start rollback to 2-to-1, corrupt history so 2-to-1 restores v2 -> restored v2 MUST wait quiet before releasing lock!
    env.tick(16);
    let rbRun;
    env.runToDone({
      action: 'rollback',
      onDo: (out) => {
        rbRun = out.result.runId ?? rbRun;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2-to-1')))) return 'stop';
        return undefined;
      },
    });
    const w21 = env.step({ action: 'rollback', runId: rbRun, confirmed: true });
    assert.equal(w21.result.step, 'ask');
    env.tick(16);
    env.tab(APPLICATION_HISTORY_TAB).rows.splice(1, 1);
    const restore2 = env.step({ action: 'rollback', runId: rbRun, confirmed: true, oldRunStopped: true });
    assert.equal(restore2.result.step, 'do');
    env.apply(restore2);
    assert.equal(env.version(), '2');
    // Refill readable columns, then next step MUST wait quiet before releasing lock!
    let stepAfter = env.step({ action: 'rollback', runId: rbRun, confirmed: true, oldRunStopped: true });
    if (stepAfter.result.step === 'do') {
      env.apply(stepAfter);
      stepAfter = env.step({ action: 'rollback', runId: rbRun, confirmed: true, oldRunStopped: true });
    }
    assert.equal(stepAfter.result.step, 'ask', 'O5: after restoring v2 and refilling texts, must wait quiet before releasing lock');
    assert.equal(stepAfter.result.waitMinutes, 15);
    assert.notEqual(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '');
  }

  // 9. Point 2 (A5, O3): Ordinary lock on untouched v1 Sheet -> "take my Sheet back" gives ordinary lock text, NEVER "unfinished update"!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    const lockRow = env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock');
    lockRow[1] = JSON.stringify({ device: env.binding.deviceId, run: ids.make(8888), epoch: 1, start: env.now(), heartbeat: env.now() });
    const rb = env.step({ action: 'rollback', confirmed: true });
    assert.equal(rb.result.step, 'blocked', 'A5/O3: ordinary lock on v1 must block with ordinary lock text, not unfinished-update done');
    assert.doesNotMatch(rb.result.screen, /unfinished/i);
    assert.match(rb.result.screen, /another run|active|lock/i);
  }

  // 10. Point 3 (O6): Running ALL 7 non-migration scripts with cwd inside copy-marked folder and {}, empty "", or broken JSON
  //     refuses copy mark WITHOUT retiring `.tapjob/reads/<sess>-pending.save`!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs, bindingExtra: { copy: true } });
    const readsDir = join(env.project, '.tapjob', 'reads');
    mkdirSync(readsDir, { recursive: true });
    const savePath = join(readsDir, `${mark('cwd-copy-sess')}-pending.save`);
    const saveContent = JSON.stringify({ session: mark('cwd-copy-sess'), run: ids.run, held: true, step: 'migrate', sheetId: env.binding.sheetId, tabs: [], at: env.now(), asked: {}, parts: [] });
    writeFileSync(savePath, saveContent);
    const scripts = [
      ['skills/tapjob-setup/scripts/setup.mjs', []],
      ['skills/tapjob-find/scripts/find.mjs', ['report']],
      ['skills/tapjob-status/scripts/status.mjs', []],
      ['skills/tapjob-apply/scripts/apply.mjs', ['report']],
      ['skills/tapjob-apply/submit/scripts/submit.mjs', ['report']],
      ['skills/tapjob-track/scripts/track.mjs', ['report']],
      ['skills/tapjob-apply/prepare/cli.mjs', []],
    ];
    for (const [rel, args] of scripts) {
      for (const payload of ['{}', '', '{broken']) {
        const run = spawnSync(process.execPath, [join(REPO_ROOT, rel), ...args], {
          cwd: env.project,
          input: payload,
          encoding: 'utf8',
          env: { ...process.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'cwd-copy-sess' },
        });
        assert.match(`${run.stdout}\n${run.stderr}`, /copy/i, `O6: ${rel} with cwd=copy and payload=${JSON.stringify(payload)} must refuse copy mark`);
        assert.equal(existsSync(savePath), true, `O6: ${rel} (${JSON.stringify(payload)}) must NOT retire pending .save in cwd copy folder`);
        assert.equal(readFileSync(savePath, 'utf8'), saveContent);
      }
    }
  }
});


// ============================================================================
// 19. Fix Round 5 (A1-A5, O1-O4: one run across threads, quiet note bound to run,
//     at-rest after done, honest wait lock text, O2 ordinary lock on unfinished update, O3 clock-back)
// ============================================================================

test('Fix Round 5: one run across thread changes (A1 stale-read & deleted-row takeover, A2 6 thread changes both directions/apps, v2 unfinished-update rollback no dead end, local-lock-only stop, A4 note runId, O1/A3 at-rest & wait text, O2 lock owner, O3 clock-back)', (t) => {
  // 1. A1 (blocking): Takeover in a new thread followed by a stop (both stale Jobs read AND deleted history row)
  //    MUST adopt the same runId, write NO lock to the Sheet, and keep BOTH locks until quiet (Codex & Claude)!
  for (const app of ['codex', 'claude']) {
    for (const stopCause of ['staleRead', 'deletedRow']) {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      let runId;
      let oldJobsSnapshot = null;
      const delayedTexts = [];
      env.runToDone({
        action: 'migrate',
        onDo: (out) => {
          runId = out.result.runId ?? runId;
          const isLists = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.header === 'historyRows'));
          const isTexts = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => ['applicationStatus', 'employerHistory'].includes(c.header)));
          if (isLists && !oldJobsSnapshot) oldJobsSnapshot = env.tab('Jobs').rows.map((r) => [...r]);
          if (isTexts) {
            env.apply(out, { mode: 'delay', delayed: delayedTexts });
            return 'stop';
          }
          env.apply(out);
          return undefined;
        },
      });
      assert.equal(delayedTexts.length, 1);
      assert.equal(env.version(), '2');

      // Wait 16 minutes -> new thread (NO runId!) takes over!
      // First without oldRunStopped -> MUST ask oldRunStopped!
      env.newSession();
      env.tick(16);
      const askOld = env.step({ action: 'migrate', confirmed: true, oldRunStopped: false });
      assert.equal(askOld.result.step, 'ask', `${app}/${stopCause}: new thread must ask oldRunStopped first`);
      assert.equal(askOld.result.ask, 'oldRunStopped');

      // Inject stale read or deleted row BEFORE confirming oldRunStopped!
      const realJobsRows = env.tab('Jobs').rows.map((r) => [...r]);
      if (stopCause === 'staleRead') {
        env.tab('Jobs').rows = oldJobsSnapshot.map((r) => [...r]);
      } else {
        env.tab(APPLICATION_HISTORY_TAB).rows.splice(1, 1);
      }

      // Confirm oldRunStopped (passing back askOld's runId OR omitting runId):
      // MUST adopt original `runId`, write NO lock to Sheet, and STOP keeping BOTH locks for 15m!
      const stopRes = env.step({ action: 'migrate', runId: askOld.result.runId, confirmed: true, oldRunStopped: true });
      assert.equal(stopRes.result.step, 'blocked', `${app}/${stopCause}: takeover + stop before quiet must NOT release lock`);
      assert.equal(stopRes.result.runId, runId, `${app}/${stopCause}: takeover must carry original runId`);
      assert.match(stopRes.result.screen, /15 more minute/i);
      const lockVal = env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1];
      assert.ok(lockVal.includes(runId), `${app}/${stopCause}: Sheet lock must STILL belong to original runId`);

      // Ordinary run MUST be blocked while lock is held!
      if (stopCause === 'staleRead') env.tab('Jobs').rows = realJobsRows;
      const otherTry = runMod.start({ root: env.project, accounts: [ME], file: env.fileObj(), tabs: env.snapshot().tabs }, { lockRoot: env.lockRoot, now: env.now() });
      assert.equal(otherTry.ok, false, `${app}/${stopCause}: ordinary run cannot take lock during quiet wait`);

      // Delayed text save lands safely at min 18 (2 min after first read) while lock is held!
      env.tick(2);
      delayedTexts.shift()();
      // Finish cleanly after quiet window! (On deletedRow, delayedTexts landing changed Jobs between
      // read 1 and read 2, so read 2 records the settled digest and read 3 confirms and finishes!)
      env.tick(14);
      let fin = env.runToDone({ action: 'migrate', runId });
      if (stopCause === 'deletedRow' && fin.last.step === 'blocked' && /read.*afresh/i.test(fin.last.screen)) {
        fin = env.runToDone({ action: 'migrate' });
      }
      assert.equal(fin.last.step, 'done', `${app}/${stopCause}: finishes cleanly after quiet (${fin.last.screen})`);
    }
  }

  // 2. A2: Six consecutive thread changes in a row, BOTH directions, BOTH apps ->
  //    NO takeover lock writes and NO extra waits (EXACTLY 2 waits each direction)!
  for (const app of ['codex', 'claude']) {
    const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
    let origMigRun = null;
    let migWaits = 0;
    let migLockClaims = 0;
    let migLockClears = 0;
    let migHeartbeatsAfterWait = 0;
    let migJustWaited = false;
    let migThreadChanges = 0;
    let curRun;
    for (let i = 0; i < 40; i += 1) {
      const out = env.step({ action: 'migrate', ...(curRun && { runId: curRun }), confirmed: true, oldRunStopped: true });
      curRun = out.result.runId ?? curRun;
      if (out.result.step === 'done') break;
      if (out.result.step === 'do') {
        const isLockSave = out.result.ops.every((o) => o.op === 'updateCells' && o.cells.every((c) => c.tab === 'Profile' && !env.isVersionCell(c)));
        if (isLockSave) {
          const val = out.result.ops[0].cells.find((c) => c.header === 'value')?.value ?? '';
          const hadLockBefore = env.tab('Profile').rows.find((r, idx) => idx > 0 && r[0] === 'lock')[1] !== '';
          if (val === '') migLockClears += 1;
          else if (!hadLockBefore) { migLockClaims += 1; if (!origMigRun) origMigRun = curRun; }
          else if (migJustWaited) migHeartbeatsAfterWait += 1;
        }
        migJustWaited = false;
        env.apply(out);
        if (migThreadChanges < 6 && origMigRun && !out.result.ops.some((o) => o.cells?.some((c) => c.tab === 'Profile' && c.value === ''))) {
          env.newSession();
          curRun = undefined;
          env.tick(16);
          migThreadChanges += 1;
        } else {
          env.tick(1);
        }
      } else if (out.result.step === 'ask' && out.result.ask === 'waitQuiet') {
        migWaits += 1;
        assert.equal(curRun, origMigRun, `${app} migrate wait ${migWaits}: must keep original runId`);
        env.newSession();
        curRun = undefined;
        env.tick((out.result.waitMinutes ?? 15) + 1);
        migJustWaited = true;
        migThreadChanges += 1;
      } else if (out.result.step === 'need') {
        env.tick(1);
      } else {
        assert.fail(`${app} migrate unexpected step: ${JSON.stringify(out.result)}`);
      }
    }
    assert.equal(env.version(), '2');
    assert.ok(migThreadChanges >= 6, `${app} migrate must exercise >= 6 thread changes (got ${migThreadChanges})`);
    assert.equal(migWaits, 2, `${app} migrate across 6 thread changes must have EXACTLY 2 waits (got ${migWaits})`);
    assert.equal(migLockClaims, 1, `${app} migrate must NEVER re-claim lock on takeover (got ${migLockClaims})`);
    assert.equal(migLockClears, 1, `${app} migrate must NEVER clear lock on takeover (got ${migLockClears})`);
    assert.equal(migHeartbeatsAfterWait, 0, `${app} migrate must emit ZERO heartbeats right after a quiet wait`);

    // Point 3 (O1, A3): Immediately after `done` (0 min later!), rollback starts AT ONCE with no 3rd wait
    // (checked BEFORE alreadyV2 so `done` itself must have marked the quiet note at rest!),
    // and migrate says already v2 at once!
    const askRb = env.step({ action: 'rollback', confirmed: false });
    assert.equal(askRb.result.step, 'ask');
    assert.equal(askRb.result.ask, 'confirmRollback', `${app}: after done, rollback begins immediately with no 3rd wait`);

    const alreadyV2 = env.step({ action: 'migrate' });
    assert.equal(alreadyV2.result.step, 'done', `${app}: after done, migrate must immediately say already v2`);
    assert.equal(alreadyV2.result.alreadyVersion2, true);

    let origRbRun = null;
    let rbWaits = 0;
    let rbLockClaims = 0;
    let rbLockClears = 0;
    let rbHeartbeatsAfterWait = 0;
    let rbJustWaited = false;
    let rbThreadChanges = 0;
    let rbRun;
    for (let i = 0; i < 40; i += 1) {
      const out = env.step({ action: 'rollback', ...(rbRun && { runId: rbRun }), confirmed: true, oldRunStopped: true });
      rbRun = out.result.runId ?? rbRun;
      if (out.result.step === 'done') break;
      if (out.result.step === 'do') {
        const isLockSave = out.result.ops.every((o) => o.op === 'updateCells' && o.cells.every((c) => c.tab === 'Profile' && !env.isVersionCell(c)));
        if (isLockSave) {
          const val = out.result.ops[0].cells.find((c) => c.header === 'value')?.value ?? '';
          const hadLockBefore = env.tab('Profile').rows.find((r, idx) => idx > 0 && r[0] === 'lock')[1] !== '';
          if (val === '') rbLockClears += 1;
          else if (!hadLockBefore) { rbLockClaims += 1; if (!origRbRun) origRbRun = rbRun; }
          else if (rbJustWaited) rbHeartbeatsAfterWait += 1;
        }
        rbJustWaited = false;
        env.apply(out);
        if (rbThreadChanges < 6 && origRbRun && !out.result.ops.some((o) => o.cells?.some((c) => c.tab === 'Profile' && c.value === ''))) {
          env.newSession();
          rbRun = undefined;
          env.tick(16);
          rbThreadChanges += 1;
        } else {
          env.tick(1);
        }
      } else if (out.result.step === 'ask' && ['waitRollback', 'waitQuiet'].includes(out.result.ask)) {
        rbWaits += 1;
        assert.equal(rbRun, origRbRun, `${app} rollback wait ${rbWaits}: must keep original runId`);
        env.newSession();
        rbRun = undefined;
        env.tick((out.result.waitMinutes ?? 15) + 1);
        rbJustWaited = true;
        rbThreadChanges += 1;
      } else if (out.result.step === 'need') {
        env.tick(1);
      } else {
        assert.fail(`${app} rollback unexpected step: ${JSON.stringify(out.result)}`);
      }
    }
    assert.equal(env.version(), '1');
    assert.ok(rbThreadChanges >= 6, `${app} rollback must exercise >= 6 thread changes (got ${rbThreadChanges})`);
    assert.equal(rbWaits, 2, `${app} rollback across 6 thread changes must have EXACTLY 2 waits (got ${rbWaits})`);
    assert.equal(rbLockClaims, 1, `${app} rollback must NEVER re-claim lock on takeover (got ${rbLockClaims})`);
    assert.equal(rbLockClears, 1, `${app} rollback must NEVER clear lock on takeover (got ${rbLockClears})`);
    assert.equal(rbHeartbeatsAfterWait, 0, `${app} rollback must emit ZERO heartbeats right after a quiet wait`);

    // Immediately after rollback `done` (0 min later!), rollback says already v1 at once!
    const alreadyV1 = env.step({ action: 'rollback' });
    assert.equal(alreadyV1.result.step, 'done', `${app}: after rollback done, rollback must immediately say already v1`);
    assert.equal(alreadyV1.result.alreadyVersion1, true);
  }

  // 3. Point 1 bullet 4: "take my Sheet back" while update is unfinished on v2 asks to finish update first;
  //    if update can only stop there, its locks get free after quiet and rollback is NOT dead-ended!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let migRun;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        migRun = out.result.runId ?? migRun;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2')))) return 'stop';
        return undefined;
      },
    });
    assert.equal(env.version(), '2');
    // Calling rollback while migrate holds its lock on v2 -> asks to finish update first!
    const rbMid = env.step({ action: 'rollback', confirmed: true });
    assert.equal(rbMid.result.step, 'blocked');
    assert.match(rbMid.result.screen, /unfinished/i);
    assert.match(rbMid.result.screen, /update my Sheet/i);
    // Simulate a stop on v2 where update can ONLY stop (foreign tabId) -> update waits quiet, then releases locks!
    const hTab = env.tab(APPLICATION_HISTORY_TAB);
    const savedTabId = hTab.sheetId;
    hTab.sheetId = 999888;
    const st1 = env.step({ action: 'migrate', runId: migRun, confirmed: true, oldRunStopped: true });
    assert.equal(st1.result.step, 'blocked');
    assert.match(st1.result.screen, /15 more minute/i);
    env.tick(16);
    const rel = env.step({ action: 'migrate', runId: migRun, confirmed: true, oldRunStopped: true });
    assert.equal(rel.result.step, 'do');
    env.apply(rel);
    const finStop = env.step({ action: 'migrate', runId: migRun, confirmed: true, oldRunStopped: true });
    assert.equal(finStop.result.step, 'blocked');
    assert.equal(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '', 'update lock is now free');
    // Restore tabId -> rollback is NOT dead-ended: after quiet it begins!
    hTab.sheetId = savedTabId;
    const rbWaitOrAsk = env.step({ action: 'rollback', confirmed: false });
    if (rbWaitOrAsk.result.step === 'ask' && rbWaitOrAsk.result.ask === 'waitQuiet') {
      assert.doesNotMatch(rbWaitOrAsk.result.screen, /your lock stays held/i, 'A3/O1: wait with no lock held must NOT claim lock is held');
      assert.match(rbWaitOrAsk.result.screen, /nothing else may run/i);
      env.tick(16);
    }
    const rbGo = env.step({ action: 'rollback', confirmed: false });
    assert.equal(rbGo.result.step, 'ask');
    assert.equal(rbGo.result.ask, 'confirmRollback', 'rollback must NOT be dead-ended after update freed its locks');
  }

  // 4. Point 1 bullet 5: Local-lock-only stop before quiet keeps the local lock (never released in stopReleasing/catch/letGo)!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'addTab')) return 'stop';
        return undefined;
      },
    });
    // Blank ONLY the Sheet lock so ONLY the local lock remains, and break Jobs header so stopReleasing runs!
    env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1] = '';
    const jh = env.tab('Jobs').rows[0];
    jh[jh.indexOf('applicationStatus')] = 'BROKEN';
    const stopped = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(stopped.result.step, 'blocked');
    assert.match(stopped.result.screen, /15 more minute/i);
    // Ordinary run MUST STILL be blocked by the kept local lock!
    const tried = runMod.start({ root: env.project, accounts: [ME], file: env.readCodex().file, tabs: env.readCodex().tabs }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(tried.ok, false, 'Point 1: local-only lock must stay held when stopping before quiet');
    // After 16 min (quiet!), stop releases the local lock cleanly!
    env.tick(16);
    const stopped2 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(stopped2.result.step, 'blocked');
    const triedAfter = runMod.start({ root: env.project, accounts: [ME], file: env.readCodex().file, tabs: env.readCodex().tabs }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(triedAfter.ok, true, 'after quiet, local-only lock is released on stop');
  }

  // 5. Point 2 (A4): Restoring an earlier run's valid quiet note (same Sheet, different runId or atRest:true)
  //    while an update is active counts as damaged -> waits 15m from now!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    assert.equal(env.runToDone({ action: 'rollback' }).last.step, 'done');
    const oldQuietNote = readFileSync(join(env.project, '.tapjob', 'migration-quiet.json'), 'utf8');
    // Advance 30 min so the saved old note's quietSince looks > 15 min old!
    env.tick(30);
    // Start a second migration, delay Step 6 text save, let retry land, then overwrite quiet note with oldQuietNote!
    let runId;
    const delayed = [];
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        const isTexts = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => ['applicationStatus', 'employerHistory'].includes(c.header)));
        if (isTexts && !delayed.length) {
          env.apply(out, { mode: 'delay', delayed });
          return 'stop';
        }
        env.apply(out);
        return undefined;
      },
    });
    env.tick(2);
    const retry = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(retry.result.step, 'do');
    env.apply(retry);
    // Overwrite quiet note with the valid earlier rollback's note (and also test with atRest:false + old runId)!
    for (const mutated of [oldQuietNote, JSON.stringify({ ...JSON.parse(oldQuietNote), atRest: false })]) {
      writeFileSync(join(env.project, '.tapjob', 'migration-quiet.json'), mutated);
      const mustWait = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
      assert.equal(mustWait.result.step, 'ask', 'A4: restored note from another run must count as damaged and wait');
      assert.equal(mustWait.result.ask, 'waitQuiet');
      assert.equal(mustWait.result.waitMinutes, 15);
    }
    env.tick(16);
    assert.equal(env.runToDone({ action: 'migrate', runId }).last.step, 'done');
  }

  // 6. Point 4 (O2): On an unfinished update on v1, an ordinary run's lock gets ordinary lock text
  //    (NOT "The unfinished update still holds a lock"), while the update's own lock gets the update lock text!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'appendRows')) return 'stop';
        return undefined;
      },
    });
    env.step({ action: 'rollback', confirmed: true }); // starts quiet window
    env.tick(16);
    // With update's OWN lock held:
    const ownLockRes = env.step({ action: 'rollback', confirmed: true });
    assert.equal(ownLockRes.result.step, 'done');
    assert.equal(ownLockRes.result.unfinishedMigration, true);
    assert.match(ownLockRes.result.screen, /unfinished update still holds a lock/i);
    // Replace Sheet lock with an ORDINARY run's lock (not issued by migrate!):
    const ordRunId = ids.make(7777);
    env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1] = JSON.stringify({
      device: env.binding.deviceId, run: ordRunId, epoch: 1, start: env.now(), heartbeat: env.now(),
    });
    const ordLockRes = env.step({ action: 'rollback', confirmed: true });
    assert.equal(ordLockRes.result.step, 'done');
    assert.equal(ordLockRes.result.unfinishedMigration, true);
    assert.doesNotMatch(ordLockRes.result.screen, /unfinished update still holds a lock/i, 'O2: must NOT call ordinary lock the update lock');
    assert.match(ordLockRes.result.screen, /another run on this machine/i, 'O2: must give ordinary text about another run');
  }

  // 7. Point 5 (O3): Clock moved backward during a quiet wait MUST restart the 15-minute wait from the earlier `now`!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.header === 'historyRows'))) return 'stop';
        return undefined;
      },
    });
    // First read starts quietSince = T0
    const w0 = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(w0.result.step, 'ask');
    assert.equal(w0.result.waitMinutes, 15);
    // Move clock BACKWARD 60 minutes -> quietSince MUST reset to T0 - 60m!
    env.tick(-60);
    const wBack = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(wBack.result.step, 'ask', 'O3: backward clock jump must wait 15m from earlier now');
    assert.equal(wBack.result.waitMinutes, 15);
    // Advance 10 min (now = T0 - 50m, still < T0!) -> MUST wait 5 more min (if quietSince was NOT reset, elapsed=-50m would still say 15m!)
    env.tick(10);
    const wMid = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(wMid.result.step, 'ask');
    assert.equal(wMid.result.waitMinutes, 5, 'O3: clock-back must have restarted quietSince at T0-60m so +10m leaves 5m, not 15m');
    // Advance 6 more min (now = T0 - 44m, >= 15m after T0 - 60m) -> proceeds cleanly to version 2!
    env.tick(6);
    const sw = env.step({ action: 'migrate', runId, confirmed: true, oldRunStopped: true });
    assert.equal(sw.result.step, 'do', 'O3: 16 min after restarted quietSince must proceed to switch');
    assert.ok(sw.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2'))));
  }
});


// ============================================================================
// 20. Follow-up fixes (Points 1-5: A1-A4, O1-O5)
// ============================================================================

test('Follow-up fixes: 25 single-save threads & metadata-first threads (A2/A4/O5), no pre-quiet clear on other action/lost notes/2-to-1 (A1), unconfirmed ask writes nothing (A3), atRest only when lock blank (O1), wait said once (O2), localOwnSame & atRest tests (O3)', (t) => {
  // 1A. Point 1 (A4, O5): 25 threads in a row, each doing at most ONE save (changing session, dropping runId,
  //     and ticking 16 min after every single save and wait), in BOTH directions and BOTH apps -> ZERO
  //     heartbeat-only saves and finishes cleanly!
  for (const app of ['codex', 'claude']) {
    const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
    const runSingleSaveThreads = (action) => {
      let threadCount = 0;
      let heartbeats = 0;
      let realSaves = 0;
      let waits = 0;
      let origRunId = null;
      let runId;
      for (let i = 0; i < 40; i += 1) {
        const out = env.step({ action, ...(runId && { runId }), confirmed: true, oldRunStopped: true });
        runId = out.result.runId ?? runId;
        if (out.result.step === 'done') return { threadCount, heartbeats, realSaves, waits };
        if (out.result.step === 'do') {
          const isLockOnly = out.result.ops.every((o) => o.op === 'updateCells' && o.cells.every((c) => c.tab === 'Profile' && !env.isVersionCell(c)));
          const lockVal = isLockOnly ? (out.result.ops[0].cells.find((c) => c.header === 'value')?.value ?? '') : null;
          const hadLock = env.tab('Profile').rows.find((r, idx) => idx > 0 && r[0] === 'lock')[1] !== '';
          if (isLockOnly && lockVal && hadLock) {
            heartbeats += 1;
          } else {
            realSaves += 1;
          }
          if (!origRunId) origRunId = runId;
          assert.equal(runId, origRunId, `${app}/${action}: takeover must keep original runId`);
          env.apply(out);
          // Switch to a brand-new thread after EVERY single save (up to 25 threads in a row)!
          if (threadCount < 25) {
            env.newSession();
            runId = undefined;
            env.tick(16);
            threadCount += 1;
          } else {
            env.tick(1);
          }
        } else if (out.result.step === 'ask' && ['waitQuiet', 'waitRollback'].includes(out.result.ask)) {
          waits += 1;
          env.newSession();
          runId = undefined;
          env.tick((out.result.waitMinutes ?? 15) + 1);
          threadCount += 1;
        } else if (out.result.step === 'need') {
          env.tick(1);
        } else {
          assert.fail(`${app}/${action}: unexpected step ${JSON.stringify(out.result)}`);
        }
      }
      assert.fail(`${app}/${action}: did not finish within 40 steps`);
    };

    // Exercise 25 consecutive single-save threads across repeated migrate -> rollback -> migrate cycles!
    let totalThreads = 0;
    let totalHeartbeats = 0;
    for (const action of ['migrate', 'rollback', 'migrate', 'rollback', 'migrate']) {
      const stats = runSingleSaveThreads(action);
      totalThreads += stats.threadCount;
      totalHeartbeats += stats.heartbeats;
      assert.equal(stats.heartbeats, 0, `${app}/${action}: takeover must emit ZERO heartbeat-only saves`);
      assert.equal(stats.waits, 2, `${app}/${action}: must need only the 2 quiet waits`);
    }
    assert.ok(totalThreads >= 25, `${app}: must exercise >= 25 single-save threads in a row (got ${totalThreads})`);
    assert.equal(totalHeartbeats, 0, `${app}: zero heartbeats across all 25+ single-save threads`);
    assert.equal(env.version(), '2');
  }

  // 1B. Point 1 (A2): New threads that begin with the normal metadata request (`need` assigns a fresh runId
  //     that has saved nothing!) still resume an existing no-lock quiet wait in BOTH directions and BOTH apps!
  for (const app of ['codex', 'claude']) {
    const startWithMetadataNeed = (env, action, { confirmed = true } = {}) => {
      const caps = app === 'codex' ? MIGRATE_CAPABILITIES : MIGRATE_CAPABILITIES.filter((c) => c !== 'accountMetadata');
      const need1 = planMigration({
        project: env.project, action, confirmed, capabilities: caps, interpretsInput: false,
        ...(app === 'codex' ? { accounts: [ME] } : {}),
      }, { lockRoot: env.lockRoot, ...(app === 'claude' ? { session: `meta-sess-${Math.random()}` } : {}), now: env.now() });
      assert.equal(need1.step, 'need', `${app}/${action}: first call without file must return need`);
      assert.ok(need1.runId, `${app}/${action}: need must assign a runId`);
      return need1.runId;
    };

    // Direction 1: migrate stops after releasing locks (not at rest yet), then a brand-new thread starts with
    // metadata `need` (gets a fresh runId that saved nothing), waits 15m, another brand-new metadata-first thread returns -> proceeds!
    {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      let migRun;
      env.runToDone({
        action: 'migrate',
        onDo: (out) => {
          migRun = out.result.runId ?? migRun;
          env.apply(out);
          if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2')))) return 'stop';
          return undefined;
        },
      });
      // Release both locks via foreign tabId stop after quiet, leaving a no-lock un-rested quiet note (`atRest: false`).
      const hTab = env.tab(APPLICATION_HISTORY_TAB);
      const realId = hTab.sheetId;
      hTab.sheetId = 888777;
      // First read after schemaVersion='2' starts the quiet window, then +16m releases the Sheet lock.
      const st0 = env.step({ action: 'migrate', runId: migRun, confirmed: true, oldRunStopped: true });
      assert.equal(st0.result.step, 'blocked');
      env.tick(16);
      const rel = env.step({ action: 'migrate', runId: migRun, confirmed: true, oldRunStopped: true });
      assert.equal(rel.result.step, 'do');
      env.apply(rel);
      const stopped = env.step({ action: 'migrate', runId: migRun, confirmed: true, oldRunStopped: true });
      assert.equal(stopped.result.step, 'blocked');
      assert.equal(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '');
      hTab.sheetId = realId;

      // Write an un-rested no-lock quiet wait note from `migRun` (simulating a wait after lock release)
      // and have a brand-new metadata-first thread arrive after 16 min!
      writeFileSync(join(env.project, '.tapjob', 'migration-quiet.json'), JSON.stringify({
        version: 1, sheetId: env.binding.sheetId, runId: migRun, quietSince: env.now(), releaseCount: 0, atRest: false,
      }));
      env.newSession();
      env.tick(16);
      const needRunId = startWithMetadataNeed(env, 'migrate');
      const res = env.step({ action: 'migrate', runId: needRunId, confirmed: true, oldRunStopped: true });
      assert.notEqual(res.result.ask, 'waitQuiet', `${app}/migrate: metadata-first new thread must NOT restart no-lock quiet wait`);
      assert.equal(res.result.runId, migRun, `${app}/migrate: must adopt wait's runId`);
      if (res.result.step === 'do') env.apply(res);
      const fin = env.runToDone({ action: 'migrate', runId: res.result.runId });
      assert.equal(fin.last.step, 'done', `${app}/migrate: finishes cleanly: ${fin.last.screen}`);
    }

    // Direction 2: rollback stops with no lock held (un-rested wait), brand-new metadata-first thread returns after 16m -> confirms & finishes!
    {
      const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
      assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
      // First rollback call while not quiet starts a no-lock quiet wait note!
      writeFileSync(join(env.project, '.tapjob', 'migration-quiet.json'), JSON.stringify({
        version: 1, sheetId: env.binding.sheetId, runId: ids.make(9950), quietSince: env.now(), releaseCount: 0, atRest: false,
      }));
      env.newSession();
      const rbNeed1 = startWithMetadataNeed(env, 'rollback', { confirmed: false });
      const w1 = env.step({ action: 'rollback', runId: rbNeed1, confirmed: false });
      assert.equal(w1.result.step, 'ask');
      assert.equal(w1.result.ask, 'waitQuiet');
      // Now a SECOND brand-new metadata-first thread returns 16 min later!
      env.newSession();
      env.tick(16);
      const rbNeed2 = startWithMetadataNeed(env, 'rollback', { confirmed: false });
      const askConfirm = env.step({ action: 'rollback', runId: rbNeed2, confirmed: false });
      assert.equal(askConfirm.result.step, 'ask', `${app}/rollback: metadata-first new thread must reach confirmRollback`);
      assert.equal(askConfirm.result.ask, 'confirmRollback', `${app}/rollback: must NOT restart no-lock quiet wait`);
      const fin = env.runToDone({ action: 'rollback', runId: askConfirm.result.runId });
      assert.equal(fin.last.step, 'done');
      assert.equal(env.version(), '1');
    }
  }

  // 2. Point 2 (A1): No lock of this command is cleared before it is quiet — including for the OTHER action,
  //    when `migrate-runs.json` is lost on a Sheet with our tab/unsettled ownership, and `migrate` on `2-to-1` writes nothing!
  for (const app of ['codex', 'claude']) {
    // (a) Other action: rollback blanks readable columns on v2, 16m later user asks for `migrate` ->
    //     first read starts quiet time; confirming oldRunStopped at that timestamp MUST wait 15m, NOT clear lock!
    const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    env.runToDone({
      action: 'rollback',
      onDo: (out) => {
        env.apply(out);
        const blankedTexts = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.header === 'applicationStatus' && c.value === ''));
        if (blankedTexts) return 'stop';
        return undefined;
      },
    });
    assert.equal(env.version(), '2');
    const lockBefore = env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1];
    assert.notEqual(lockBefore, '');
    env.newSession();
    env.tick(16);
    const tryMig = env.step({ action: 'migrate', confirmed: true, oldRunStopped: true });
    assert.equal(tryMig.result.step, 'ask', `${app}: switching from rollback to migrate must NOT clear lock before quiet (got ${JSON.stringify(tryMig.result)})`);
    assert.equal(tryMig.result.ask, 'waitQuiet');
    assert.equal(tryMig.result.waitMinutes, 15);
    assert.equal(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], lockBefore, `${app}: rollback Sheet lock must stay untouched before quiet`);
    // After 16 more min (quiet!), migrate clears the stale rollback lock, refills readable columns, and finishes cleanly!
    env.tick(16);
    const fin = env.runToDone({ action: 'migrate', runId: tryMig.result.runId });
    assert.equal(fin.last.step, 'done', `${app}: migrate recovers cleanly after quiet: ${fin.last.screen}`);
    assert.equal(env.version(), '2');
  }

  // (b) Lost run notes (`migrate-runs.json` deleted) during unfinished update -> stale lock counts as ours ->
  //     first read starts quiet time and waits 15m before clearing!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'appendRows')) return 'stop';
        return undefined;
      },
    });
    rmSync(join(env.lockRoot, 'migrate-runs.json'), { force: true });
    env.newSession();
    env.tick(16);
    const res = env.step({ action: 'migrate', confirmed: true, oldRunStopped: true });
    assert.equal(res.result.step, 'ask', `lost run notes: stale lock on Sheet with our tab/unsettled record must wait quiet before clearing (got ${JSON.stringify(res.result)})`);
    assert.equal(res.result.ask, 'waitQuiet');
    assert.equal(res.result.waitMinutes, 15);
    assert.notEqual(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '');
    env.tick(16);
    const fin = env.runToDone({ action: 'migrate', runId: res.result.runId });
    assert.equal(fin.last.step, 'done', fin.last.screen);
  }

  // (c) Asking for an update (`migrate`) on `2-to-1` writes NOTHING (no Sheet ops, no lock release, no migration.json or quiet-note mutation)!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    let rbRun;
    env.runToDone({
      action: 'rollback',
      onDo: (out) => {
        rbRun = out.result.runId ?? rbRun;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '2-to-1')))) return 'stop';
        return undefined;
      },
    });
    assert.equal(env.version(), '2-to-1');
    const ownBefore = readFileSync(join(env.project, '.tapjob', 'migration.json'), 'utf8');
    const quietBefore = readFileSync(join(env.project, '.tapjob', 'migration-quiet.json'), 'utf8');
    const sheetBefore = JSON.stringify(env.sheet.tabs);
    const askMig = env.step({ action: 'migrate', confirmed: true, oldRunStopped: true });
    assert.equal(askMig.result.step, 'blocked');
    assert.match(askMig.result.screen, /take my Sheet back/i);
    assert.equal(readFileSync(join(env.project, '.tapjob', 'migration.json'), 'utf8'), ownBefore, 'migrate on 2-to-1 must not touch migration.json');
    assert.equal(readFileSync(join(env.project, '.tapjob', 'migration-quiet.json'), 'utf8'), quietBefore, 'migrate on 2-to-1 must not touch migration-quiet.json');
    assert.equal(JSON.stringify(env.sheet.tabs), sheetBefore, 'migrate on 2-to-1 must not touch Sheet');
    // Rollback still finishes cleanly afterward!
    const finRb = env.runToDone({ action: 'rollback', runId: rbRun });
    assert.equal(finRb.last.step, 'done');
    assert.equal(env.version(), '1');
  }

  // 3. Point 3 (A3): Asking changes nothing — unconfirmed "update my Sheet" after rollback wrote `1` (before final release)
  //    must NOT mutate migration.json to `rolledBack`, so returning to rollback releases both locks cleanly!
  for (const app of ['codex', 'claude']) {
    const env = makeEnv(t, { app, tabs: baseV1Data().tabs });
    assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
    let rbRun;
    env.runToDone({
      action: 'rollback',
      onDo: (out) => {
        rbRun = out.result.runId ?? rbRun;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => env.isVersionCell(c, '1')))) return 'stop';
        return undefined;
      },
    });
    assert.equal(env.version(), '1');
    // Final 15-minute wait finishes on v1 while rollback still holds both locks!
    const wFinal = env.step({ action: 'rollback', runId: rbRun, confirmed: true });
    assert.equal(wFinal.result.step, 'ask');
    env.tick(16);
    const ownBefore = readFileSync(join(env.project, '.tapjob', 'migration.json'), 'utf8');
    assert.equal(JSON.parse(ownBefore).state, 'rollingBack');

    // Ask for an UNCONFIRMED update -> must NOT change migration.json!
    const askMig = env.step({ action: 'migrate', confirmed: false });
    assert.equal(askMig.result.step, 'ask');
    assert.equal(askMig.result.ask, 'confirmMigrate');
    assert.equal(readFileSync(join(env.project, '.tapjob', 'migration.json'), 'utf8'), ownBefore, `${app}: unconfirmed migrate must NOT change migration.json`);

    // Return to rollback -> releases both locks cleanly and reaches `done`!
    const finRb = env.runToDone({ action: 'rollback', runId: rbRun });
    assert.equal(finRb.last.step, 'done', `${app}: rollback finishes cleanly after unconfirmed migrate`);
    assert.equal(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '', `${app}: Sheet lock must be released`);
    const fileObj = app === 'codex'
      ? env.readCodex().file
      : { id: env.sheet.id, title: env.sheet.title, owner: ME, trashed: false, shared: false, permissions: [{ type: 'user', emailAddress: ME, role: 'owner' }] };
    const tried = runMod.start({ root: env.project, accounts: [ME], file: fileObj, tabs: env.snapshot().tabs }, { lockRoot: env.lockRoot, now: env.now() });
    assert.equal(tried.ok, true, `${app}: ordinary work must succeed after rollback releases both locks`);
  }

  // 4. Point 4 (O1): "Done" and `atRest` need a fresh read showing the lock blank, WITH OR WITHOUT an ownership record!
  {
    for (const sameThread of [true, false]) {
      const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
      assert.equal(env.runToDone({ action: 'migrate' }).last.step, 'done');
      let rbRun;
      let delayedRel = false;
      env.runToDone({
        action: 'rollback',
        onDo: (out) => {
          rbRun = out.result.runId ?? rbRun;
          const isRel = env.version() === '1' && out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => c.tab === 'Profile' && c.value === ''));
          if (!delayedRel && isRel) {
            delayedRel = true;
            env.apply(out, { mode: 'drop' }); // simulate release not yet landed
            return 'stop';
          }
          env.apply(out);
          return undefined;
        },
      });
      assert.equal(delayedRel, true);
      assert.notEqual(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '');
      // Delete migration.json while Sheet lock is still held!
      rmSync(join(env.project, '.tapjob', 'migration.json'), { force: true });
      if (!sameThread) {
        env.newSession();
        env.tick(16);
      }
      const res = env.step({ action: 'rollback', ...(sameThread ? { runId: rbRun } : {}), confirmed: true, oldRunStopped: !sameThread });
      assert.equal(res.result.step, 'ask', `O1 (sameThread=${sameThread}): must wait quiet before retrying lock release`);
      assert.equal(res.result.ask, 'waitQuiet', `O1 (sameThread=${sameThread}): same thread must wait quiet, not ask oldRunStopped`);
      const qAfter = JSON.parse(readFileSync(join(env.project, '.tapjob', 'migration-quiet.json'), 'utf8'));
      assert.equal(qAfter.atRest, false, `O1 (sameThread=${sameThread}): MUST NOT set atRest:true while Sheet lock is still held!`);
      // Follow through until lock is seen blank -> finishes cleanly with atRest: true!
      const fin = env.runToDone({ action: 'rollback', runId: res.result.runId });
      assert.equal(fin.last.step, 'done');
      assert.equal(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '');
      assert.equal(JSON.parse(readFileSync(join(env.project, '.tapjob', 'migration-quiet.json'), 'utf8')).atRest, true);
    }

    // Also on version 2 (`state: 'done'`): if a Sheet lock is still present, `migrate` must NOT say done or set atRest:true!
    const env2 = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    assert.equal(env2.runToDone({ action: 'migrate' }).last.step, 'done');
    env2.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1] = JSON.stringify({
      device: env2.binding.deviceId, run: ids.make(7788), epoch: 1, start: env2.now(), heartbeat: env2.now(),
    });
    writeFileSync(join(env2.project, '.tapjob', 'migration-quiet.json'), JSON.stringify({
      version: 1, sheetId: env2.binding.sheetId, runId: ids.make(7789), quietSince: env2.now(), releaseCount: 0, atRest: false,
    }));
    const v2Locked = env2.step({ action: 'migrate', confirmed: true, oldRunStopped: true });
    assert.notEqual(v2Locked.result.step, 'done', 'O1: v2 migrate must NOT say done while Profile.lock is non-blank');
    assert.equal(JSON.parse(readFileSync(join(env2.project, '.tapjob', 'migration-quiet.json'), 'utf8')).atRest, false);
  }

  // 5A. Point 5 (O2): Wait sentence in a stop before quiet is printed EXACTLY ONCE (both Sheet lock and local-only lock)!
  {
    // Sheet lock held
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let runId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        runId = out.result.runId ?? runId;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'addTab')) return 'stop';
        return undefined;
      },
    });
    const jh = env.tab('Jobs').rows[0];
    jh[jh.indexOf('applicationStatus')] = 'BROKEN';
    const stopSheet = env.step({ action: 'migrate', runId, confirmed: true });
    assert.equal(stopSheet.result.step, 'blocked');
    assert.equal((stopSheet.result.screen.match(/An earlier save may still be on its way/gi) ?? []).length, 1,
      `O2 (Sheet lock): wait sentence must appear exactly once:\n${stopSheet.result.screen}`);

    // Local-only lock held
    env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1] = '';
    const stopLocal = env.step({ action: 'migrate', runId, confirmed: true });
    assert.equal(stopLocal.result.step, 'blocked');
    assert.equal((stopLocal.result.screen.match(/An earlier save may still be on its way/gi) ?? []).length, 1,
      `O2 (local-only lock): wait sentence must appear exactly once:\n${stopLocal.result.screen}`);
  }

  // 5B. Point 5 (O3): Test that FAILS without `localOwnSame` (new thread finds ONLY local lock of this command
  //     with `pendingStop` recorded for origRunId -> adopts origRunId and finishes pendingStop!)
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let origRunId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        origRunId = out.result.runId ?? origRunId;
        env.apply(out);
        if (out.result.ops.some((o) => o.op === 'addTab')) return 'stop';
        return undefined;
      },
    });
    // Trigger stopReleasing after quiet -> releases Sheet lock while keeping local lock & writing pendingStop(origRunId)!
    const hTab = env.tab(APPLICATION_HISTORY_TAB);
    const savedId = hTab.sheetId;
    hTab.sheetId = 999444;
    // First read after addTab starts the quiet window, then +16m releases the Sheet lock.
    const st0 = env.step({ action: 'migrate', runId: origRunId, confirmed: true });
    assert.equal(st0.result.step, 'blocked');
    env.tick(16);
    const rel = env.step({ action: 'migrate', runId: origRunId, confirmed: true });
    assert.equal(rel.result.step, 'do');
    env.apply(rel);
    assert.equal(env.tab('Profile').rows.find((r, i) => i > 0 && r[0] === 'lock')[1], '', 'Sheet lock is blank; ONLY local lock remains');
    // Restore tabId so ONLY `pendingStop` (matching origRunId!) produces the blocked stop; wait 16m and take over in a NEW thread!
    hTab.sheetId = savedId;
    env.newSession();
    env.tick(16);
    const took = env.step({ action: 'migrate', confirmed: true, oldRunStopped: true });
    assert.equal(took.result.runId, origRunId, 'O3: localOwnSame must adopt earlier local lock runId');
    assert.equal(took.result.step, 'blocked', 'O3: adopting origRunId via localOwnSame must deliver pendingStop');
    assert.match(took.result.screen, /ID does not match/i);
  }

  // 5C. Point 5 (O3): Test that FAILS without the `value.atRest` check in `reconcileQuiet`!
  //     Same `runId` as the active migration + `atRest: true` + old `quietSince` MUST count as damaged and wait 15m!
  {
    const env = makeEnv(t, { app: 'codex', tabs: baseV1Data().tabs });
    let migRunId;
    env.runToDone({
      action: 'migrate',
      onDo: (out) => {
        migRunId = out.result.runId ?? migRunId;
        env.apply(out);
        const isTexts = out.result.ops.some((o) => o.op === 'updateCells' && o.cells.some((c) => ['applicationStatus', 'employerHistory'].includes(c.header)));
        if (isTexts) return 'stop';
        return undefined;
      },
    });
    // Overwrite quiet note with the SAME runId (`migRunId`), old quietSince (-30m), and `atRest: true`!
    const past = new Date(Date.parse(env.now()) - 30 * 60000).toISOString().replace(/\.\d+Z$/, 'Z');
    writeFileSync(join(env.project, '.tapjob', 'migration-quiet.json'), JSON.stringify({
      version: 1, sheetId: env.binding.sheetId, runId: migRunId, quietSince: past, releaseCount: 0, atRest: true,
    }));
    const mustWait = env.step({ action: 'migrate', runId: migRunId, confirmed: true });
    assert.equal(mustWait.result.step, 'ask', 'O3: atRest:true with SAME runId during active migration must count as damaged and wait');
    assert.equal(mustWait.result.ask, 'waitQuiet');
    assert.equal(mustWait.result.waitMinutes, 15);
  }
});
