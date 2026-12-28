import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as schema from '../skills/shared/lib/schema.mjs';
import { parseTable, headerColumns, encodeCell, encodeRecord } from '../skills/shared/lib/table.mjs';
import { parseProfile } from '../skills/shared/lib/profile.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { cellUpdates, reconcileAppend } from '../skills/shared/lib/writes.mjs';
import { landed, partsOf } from '../skills/shared/lib/landed.mjs';
import { keepRead, READ_FIELDS, SHEETS_READ, takeRead } from '../skills/shared/lib/claude-reads.mjs';
import { openSheet, proven } from '../skills/shared/lib/context.mjs';
import {
  priorAttempt, openHistory, employerReservation, holders, standing, rulesOut, stopsRetry, settleHistory,
} from '../skills/shared/lib/history.mjs';
import { barred, jobState, jobStates } from '../skills/shared/lib/job-state.mjs';
import {
  HISTORY_ROWS_MAX_CHARS,
  HISTORY_ROWS_MAX_ENTRIES,
  NOT_KEPT,
  postingMatchFor,
  eventIdFor,
  eventDigest,
  rowToken,
  oldHistoryDigest,
  formatHistoryRows,
  parseHistoryRows,
  buildHistoryMark,
  parseHistoryMark,
  planHistoryChange,
  planHistoryEvidence,
  planOldCellCopy,
  planHistoryAnswer,
  planNewJobHistory,
} from '../skills/shared/lib/history-events.mjs';
import { wholeAnswer } from '../skills/shared/lib/claude-reads.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import {
  ids, records, recordsV2, sheetValues, snapshot, snapshotV2, pairedHistorySnapshots, wholeTab, NOW,
} from '../skills/shared/fixtures/records.mjs';

const code = (c) => (e) => e.code === c;
const V2 = { versions: [1, 2] };

// Helper: apply a v2 history change plan (or a subset of its parts) to a snapshot clone
function cloneV2(snap) {
  return structuredClone(snap);
}

function makeEventRow(job, fields, now = NOW) {
  const base = {
    jobId: job.jobId,
    position: 1,
    date: '2026-12-01',
    outcome: 'applied',
    confidence: 'confirmed',
    source: 'mail',
    postingMatch: postingMatchFor(job, fields),
    role: '',
    recordedAt: now,
    replaces: [],
    answerTo: '',
    ...fields,
  };
  return { ...base, eventId: fields.eventId ?? eventIdFor(base) };
}

function applyV2Parts(snap, jobId, { listValue, rows = [], warningUpdate, warningEvidence, warningBlocker, coverage } = {}) {
  const next = cloneV2(snap);
  if (listValue !== undefined) {
    const jobValues = next.tabs.Jobs.pages[0].values;
    const h = jobValues[0];
    const idAt = h.indexOf('jobId');
    const listAt = h.indexOf('historyRows');
    const row = jobValues.find((r, i) => i > 0 && r[idAt] === jobId);
    assert.ok(row, `job ${jobId} not found`);
    row[listAt] = listValue;
  }
  if (rows.length) {
    const histValues = next.tabs.ApplicationHistory.pages[0].values;
    const h = histValues[0];
    for (const r of rows) {
      histValues.push(encodeRecord('ApplicationHistory', r, h, { version: 2 }));
    }
    const page = next.tabs.ApplicationHistory.pages[0];
    if (histValues.length > page.count) {
      page.count = histValues.length;
      page.grid = { before: histValues.length, after: histValues.length };
    }
  }
  const applyAppUpdates = (list, { ev = true, blk = true } = {}) => {
    const appValues = next.tabs.Applications.pages[0].values;
    const h = appValues[0];
    const idAt = h.indexOf('applicationId');
    const evAt = h.indexOf('evidence');
    const blAt = h.indexOf('blockers');
    for (const upd of list) {
      const row = appValues.find((r, i) => i > 0 && r[idAt] === upd.applicationId);
      assert.ok(row);
      if (ev) row[evAt] = JSON.stringify(upd.evidence);
      if (blk) row[blAt] = JSON.stringify(upd.blockers);
    }
  };
  if (warningUpdate) applyAppUpdates(warningUpdate, { ev: true, blk: true });
  if (warningEvidence) applyAppUpdates(warningEvidence, { ev: true, blk: false });
  if (warningBlocker) applyAppUpdates(warningBlocker, { ev: false, blk: true });
  if (coverage) {
    const profValues = next.tabs.Profile.pages[0].values;
    const h = profValues[0];
    const kAt = h.indexOf('key');
    const vAt = h.indexOf('value');
    const row = profValues.find((r, i) => i > 0 && r[kAt] === 'historyCoverage');
    if (row) row[vAt] = JSON.stringify(coverage);
  }
  return next;
}

function editJobCell(snap, jobId, header, value) {
  const next = cloneV2(snap);
  const jobValues = next.tabs.Jobs.pages[0].values;
  const h = jobValues[0];
  const row = jobValues.find((r, i) => i > 0 && r[h.indexOf('jobId')] === jobId);
  assert.ok(row);
  row[h.indexOf(header)] = value;
  return next;
}

// ---- Task 1 tests: Schema, readers, claude-reads ----

test('tabs and headers are defined by schema version while version 1 stays unchanged', () => {
  assert.equal(schema.SCHEMA_VERSION, 1);
  assert.deepEqual(schema.TAB_NAMES, ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies', 'Outreach', 'Certifications']);
  assert.deepEqual(schema.tabNamesForVersion(1), schema.TAB_NAMES);
  assert.deepEqual(schema.workTabsForVersion(1), schema.WORK_TABS);
  assert.deepEqual(schema.tabNamesForVersion(2), [
    'Profile', 'Answers', 'Jobs', 'ApplicationHistory', 'Applications', 'Replies', 'Outreach', 'Certifications',
  ]);
  assert.deepEqual(schema.workTabsForVersion(2), [
    'Profile', 'Answers', 'Jobs', 'ApplicationHistory', 'Applications', 'Replies',
  ]);

  const v2Tabs = schema.tabsForVersion(2);
  assert.deepEqual(Object.keys(v2Tabs.ApplicationHistory.columns), [
    'eventId', 'jobId', 'position', 'date', 'outcome', 'confidence', 'source',
    'postingMatch', 'role', 'recordedAt', 'replaces', 'answerTo',
  ]);
  assert.ok(Object.hasOwn(v2Tabs.Jobs.columns, 'applicationStatus'));
  assert.ok(Object.hasOwn(v2Tabs.Jobs.columns, 'employerHistory'));
  assert.ok(Object.hasOwn(v2Tabs.Jobs.columns, 'historyRows'));
  assert.equal(Object.hasOwn(v2Tabs.Jobs.columns, 'history'), false);
  assert.equal(v2Tabs.Jobs.optional.history, 'text');
  assert.throws(() => schema.tabsForVersion(3), code('SCHEMA_VERSION'));
});

test('parseProfile accepts versions 1 and 2 by default, refuses 2-to-1 and 3, and respects versions: [1]', () => {
  const base = records().Profile;
  const setVersion = (v) => base.map((r) => (r.key === 'schemaVersion' ? { ...r, value: String(v) } : r));
  assert.equal(parseProfile(setVersion(1)).schemaVersion, 1);
  assert.equal(parseProfile(setVersion(2)).schemaVersion, 2);
  assert.throws(() => parseProfile(setVersion('2-to-1')), code('SCHEMA_VERSION'));
  assert.throws(() => parseProfile(setVersion(3)), code('SCHEMA_VERSION'));
  assert.throws(() => parseProfile(setVersion(2), { versions: [1] }), code('SCHEMA_VERSION'));
  assert.equal(parseProfile(setVersion(2), V2).schemaVersion, 2);
  assert.throws(() => parseProfile(setVersion('2-to-1'), V2), code('SCHEMA_VERSION'));
});

test('version 2 Jobs parses with or without the frozen history column and stops if v2 columns are missing', () => {
  const v2JobHeaders = Object.keys(schema.tabsForVersion(2).Jobs.columns);
  const migratedHeaders = [...Object.keys(schema.TABS.Jobs.columns), 'applicationStatus', 'employerHistory', 'historyRows'];
  const job = {
    ...records().Jobs[0],
    applicationStatus: 'No application recorded',
    employerHistory: 'None recorded under this employer name',
    historyRows: oldHistoryDigest(''),
  };

  const newRow = encodeRecord('Jobs', job, v2JobHeaders, { version: 2 });
  const parsedNew = parseTable('Jobs', [v2JobHeaders, newRow], { version: 2 });
  assert.equal(parsedNew.records.length, 1);
  assert.equal(parsedNew.records[0].historyRows, oldHistoryDigest(''));
  assert.equal(parsedNew.records[0]._hasOldHistory, false);
  assert.equal(parsedNew.records[0]._oldHistory, '');

  const oldJson = '[{"source":"mail","date":"2026-12-01","outcome":"applied","confidence":"confirmed"}]';
  const migratedRow = encodeRecord('Jobs', { ...job, oldHistory: oldJson }, migratedHeaders, { version: 2 });
  const parsedMigrated = parseTable('Jobs', [migratedHeaders, migratedRow], { version: 2 });
  assert.equal(parsedMigrated.records[0]._hasOldHistory, true);
  assert.equal(parsedMigrated.records[0]._oldHistory, oldJson);

  const v1Values = sheetValues('Jobs', [records().Jobs[0]]);
  assert.throws(() => parseTable('Jobs', v1Values, { version: 2 }), code('HEADERS'));
  assert.throws(() => headerColumns('Jobs', [...migratedHeaders, 'history'], { version: 2 }), code('HEADERS'));

  const updates = cellUpdates('Jobs', parsedMigrated, job.jobId, { historyRows: oldHistoryDigest('') }, { version: 2 });
  assert.equal(updates[0].header, 'historyRows');
  assert.throws(() => cellUpdates('Jobs', parsedMigrated, job.jobId, { history: '[]' }, { version: 2 }), code('MALFORMED'));
});

test('ApplicationHistory table counts duplicate identical rows once and stops on conflicting content', () => {
  const headers = Object.keys(schema.tabsForVersion(2).ApplicationHistory.columns);
  const e1 = {
    eventId: ids.make(901), jobId: ids.job.A, position: 1, date: '2026-12-01',
    outcome: 'applied', confidence: 'confirmed', source: 'mail', postingMatch: 'exact',
    role: 'Example Role', recordedAt: '2026-12-22T10:00:00Z', replaces: [ids.make(900), ids.make(899)], answerTo: '',
  };
  const e1Twice = {
    ...e1,
    recordedAt: '2026-12-23T15:30:00Z',
    postingMatch: 'unclear',
    replaces: [ids.make(899), ids.make(900)],
  };
  const r1 = encodeRecord('ApplicationHistory', e1, headers, { version: 2 });
  const r2 = encodeRecord('ApplicationHistory', e1Twice, headers, { version: 2 });
  const parsed = parseTable('ApplicationHistory', [headers, r1, r2], { version: 2 });
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].eventId, e1.eventId);

  const e1Conflict = { ...e1, outcome: 'rejected' };
  const rConflict = encodeRecord('ApplicationHistory', e1Conflict, headers, { version: 2 });
  assert.throws(() => parseTable('ApplicationHistory', [headers, r1, rConflict], { version: 2 }), code('DUPLICATE_ID'));

  assert.throws(() => encodeCell('int', -1), code('MALFORMED'));
  assert.throws(() => encodeCell('int', ''), code('MALFORMED'));

  const rec = reconcileAppend('ApplicationHistory', [e1], [e1Twice], { version: 2 });
  assert.deepEqual(rec, { landed: [e1.eventId], missing: [], conflicting: [] });
  const recBad = reconcileAppend('ApplicationHistory', [e1], [e1Conflict], { version: 2 });
  assert.deepEqual(recBad, { landed: [], missing: [], conflicting: [e1.eventId] });

  const parts = partsOf([{ tab: 'ApplicationHistory', rows: [r1] }], [{ title: 'ApplicationHistory', values: [headers] }]);
  assert.equal(landed(parts, [{ title: 'ApplicationHistory', values: [headers] }]), 'lost');
  assert.equal(landed(parts, [{ title: 'ApplicationHistory', values: [headers, r1] }]), 'landed');
});

test('claude-reads missing-tab refusal never asks version 1 to restore ApplicationHistory, and requires it for version 2', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-claude-v-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const lockRoot = join(root, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const me = 'person@example.test';
  const connector = createClaudeConnector({ address: me });

  const makeSheet = (version, omitTabs = []) => {
    const all = version === 2 ? recordsV2() : records();
    const tabList = schema.tabNamesForVersion(version).filter((name) => !omitTabs.includes(name));
    const tabs = tabList.map((title, i) => ({
      sheetId: i + 1, title, rowCount: 1000, rows: sheetValues(title, all[title] ?? [], { version }),
    }));
    return connector.add(me, `Tapjob - Test v${version}`, { tabs });
  };

  let callNum = 0;
  const readViaHook = (sheet) => {
    writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify({
      profileId: ids.profile, deviceId: ids.device, mailbox: me, sheetId: sheet.id, writerEpoch: 1, active: true,
    }));
    const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
    const answer = connector.call('get_spreadsheet', req);
    const told = keepRead({
      session_id: 'sess-1', transcript_path: join(root, 'sess-1.jsonl'), cwd: project,
      hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_input: req, tool_response: answer,
      tool_use_id: `toolu_${callNum += 1}`,
    }, { project, now: NOW, lockRoot }).hookSpecificOutput.updatedMCPToolOutput;
    const read = /Its name is "([\w-]+)"/.exec(told)[1];
    return takeRead({ root: project, read }, { session: 'sess-1', now: NOW, lockRoot }, { project });
  };

  const v1Sheet = makeSheet(1);
  const v1Taken = readViaHook(v1Sheet);
  assert.equal(v1Taken.refusal, undefined);
  assert.equal(v1Taken.input.tabs.ApplicationHistory, undefined);

  const v1MissingReplies = makeSheet(1, ['Replies']);
  const v1Refused = readViaHook(v1MissingReplies);
  assert.match(v1Refused.refusal.reason, /no tab named Replies/);
  assert.doesNotMatch(v1Refused.refusal.reason, /ApplicationHistory/);

  const v2MissingHistory = makeSheet(2, ['ApplicationHistory']);
  const v2Refused = readViaHook(v2MissingHistory);
  assert.match(v2Refused.refusal.reason, /no tab named ApplicationHistory/);

  const v2Full = makeSheet(2);
  const v2Taken = readViaHook(v2Full);
  assert.equal(v2Taken.refusal, undefined);
  assert.ok(v2Taken.input.tabs.ApplicationHistory);
});

test('context proven and openSheet respect version, refuse v2 by default, and work end-to-end when v2 is enabled', (t) => {
  const s = snapshotV2();
  const root = mkdtempSync(join(tmpdir(), 'tapjob-ctx-v2-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const lockRoot = join(root, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const binding = { profileId: ids.profile, deviceId: ids.device, mailbox: 'person@example.test', sheetId: ids.sheet, writerEpoch: 1, active: true };
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify(binding));
  const input = { root: project, tabs: s.tabs, accounts: ['person@example.test'], file: { id: ids.sheet, owner: 'person@example.test', sharedWith: [], trashed: false } };

  // With versions: [1], v2 is still refused by both proven and openSheet
  assert.equal(proven(input, binding, { versions: [1] })?.refusal.code, 'SCHEMA_VERSION');
  const refused = openSheet(input, { now: NOW, lockRoot }, { versions: [1] });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'SCHEMA_VERSION');

  // By default (install reads [1, 2]), openSheet opens v2, loads historyIntegrity, appends ApplicationHistory, updates Jobs, and refuses updating ApplicationHistory
  assert.equal(proven(input, binding), null);
  const ctx = openSheet(input, { now: NOW, lockRoot });
  assert.equal(ctx.ok, true, ctx.reason);
  assert.equal(ctx.store.profile.schemaVersion, 2);
  assert.equal(ctx.store.historyIntegrity.get(ids.job.F).whole, true);
  const jobF = ctx.store.jobs.find((j) => j.jobId === ids.job.F);
  const ev = makeEventRow(jobF, { position: 1, outcome: 'applied', confidence: 'confirmed' });
  const appended = ctx.append('ApplicationHistory', ev);
  assert.equal(appended.tab, 'ApplicationHistory');
  assert.equal(appended.values[0], ev.eventId);
  const updated = ctx.update('Jobs', jobF.jobId, { historyRows: formatHistoryRows('', [ev]) });
  assert.equal(updated[0].header, 'historyRows');

  // Missing ApplicationHistory tab is refused by openSheet
  const missingTab = cloneV2(s);
  delete missingTab.tabs.ApplicationHistory;
  const missRes = openSheet({ ...input, tabs: missingTab.tabs }, { now: NOW, lockRoot }, V2);
  assert.equal(missRes.ok, false);
  assert.deepEqual(missRes.missing, ['tabs.ApplicationHistory']);
});

// ---- Task 2 tests: Loader, parity with v1, postingMatch, faults, subsets, repair, size limit ----

test('postingMatch covers exact, employerOnly (including confirmed), and unclear', () => {
  const withPosting = { postingId: 'P-1', url: '', aliases: [] };
  const withUrl = { postingId: '', url: 'https://jobs.example.test/1', aliases: [] };
  const withAlias = { postingId: '', url: '', aliases: ['https://jobs.example.test/alias'] };
  const employerOnly = { postingId: '', url: '', aliases: [] };

  for (const job of [withPosting, withUrl, withAlias]) {
    assert.equal(postingMatchFor(job, { confidence: 'confirmed' }), 'exact');
    for (const conf of ['ambiguous', '', 'imported', NOT_KEPT]) {
      assert.equal(postingMatchFor(job, { confidence: conf }), 'unclear', conf);
    }
  }
  for (const conf of ['confirmed', 'ambiguous', '', 'imported', NOT_KEPT]) {
    assert.equal(postingMatchFor(employerOnly, { confidence: conf }), 'employerOnly', conf);
  }
});

test('same invented history loaded from JSON (v1) and from rows (v2) matches deeply across every decision', () => {
  const { v1, v2 } = pairedHistorySnapshots();
  // With versions: [1], v2 is still refused; by default both versions load
  assert.throws(() => loadStore(v2, { versions: [1] }), code('SCHEMA_VERSION'));

  const s1 = loadStore(v1);
  const s2 = loadStore(v2);

  assert.equal(s2.profile.schemaVersion, 2);
  assert.equal(s1.jobs.length, s2.jobs.length);
  for (const j2 of s2.jobs) {
    assert.equal(s2.historyIntegrity.get(j2.jobId).whole, true, `job ${j2.jobId} whole`);
  }

  // Deep-compare job.history and every decision function
  const here = (row) => row.proofDevice === ids.device;
  for (let i = 0; i < s1.jobs.length; i += 1) {
    const j1 = s1.jobs[i];
    const j2 = s2.jobs[i];
    assert.equal(j1.jobId, j2.jobId);
    assert.deepEqual(j2.history, j1.history, `history parity for ${j1.employer}`);
    assert.deepEqual(priorAttempt(s2, j2), priorAttempt(s1, j1), `priorAttempt ${j1.employer}`);
    assert.equal(openHistory(j2), openHistory(j1), `openHistory ${j1.employer}`);
    assert.deepEqual(employerReservation(s2, j2, { now: NOW }), employerReservation(s1, j1, { now: NOW }), `employerReservation ${j1.employer}`);
    assert.deepEqual(
      holders(s2, s2.jobs, j2, NOW).map((j) => j.jobId),
      holders(s1, s1.jobs, j1, NOW).map((j) => j.jobId),
      `holders ${j1.employer}`,
    );
    const st1 = standing(s1, s1.jobs, j1, { now: NOW });
    const st2 = standing(s2, s2.jobs, j2, { now: NOW });
    assert.deepEqual(
      { past: st2.past.map((j) => j.jobId), prior: st2.prior, taken: st2.taken },
      { past: st1.past.map((j) => j.jobId), prior: st1.prior, taken: st1.taken },
      `standing ${j1.employer}`,
    );
    const b1 = barred(s1, j1, NOW);
    const b2 = barred(s2, j2, NOW);
    if (!b1) {
      assert.equal(b2, null, `barred ${j1.employer}`);
    } else if (b1.ask || b1.kind === 'open') {
      assert.equal(b2.kind, b1.kind, `barred.kind ${j1.employer}`);
      assert.equal(b2.open, b1.open, `barred.open ${j1.employer}`);
      if (b1.ask) {
        assert.deepEqual(
          b2.ask,
          b1.ask.map((item) => ({ ...item, mark: buildHistoryMark(s2, s2.jobs.find((j) => j.jobId === item.jobId), { now: NOW }) })),
          `barred.ask ${j1.employer}`,
        );
      } else {
        assert.equal(b2.ask, undefined, `barred.ask undefined ${j1.employer}`);
      }
      // Build the EXACT expected version 2 text from the version 1 text plus what version 2 adds
      // (employer name before each role entry) and compare it character-for-character.
      let expectedV2Why;
      if (b1.open) {
        const m = /^Open at this employer: (.*?)\. (.*)$/.exec(b1.why);
        assert.ok(m, `unexpected v1 open why format: ${b1.why}`);
        const v2Names = m[1].split('; ').map((entry) => `${j1.employer}, ${entry}`).join('; ');
        expectedV2Why = `Open at this employer: ${v2Names}. ${m[2]}`;
      } else {
        const v1Names = b1.ask.slice(0, 3).map((item) => [item.role || 'an unnamed role', item.date].filter(Boolean).join(', ')).join('; ')
          + (b1.ask.length > 3 ? ` and ${b1.ask.length - 3} more` : '');
        const v2Names = b1.ask.slice(0, 3).map((item) => [item.employer || 'an unnamed employer', item.role || 'an unnamed role', item.date].filter(Boolean).join(', ')).join('; ')
          + (b1.ask.length > 3 ? ` and ${b1.ask.length - 3} more` : '');
        assert.ok(b1.why.includes(v1Names), `v1 why must contain v1 role names: ${b1.why}`);
        expectedV2Why = b1.why.replace(v1Names, v2Names);
      }
      assert.equal(b2.why, expectedV2Why, `exact v2 barred.why for ${j1.employer}`);
    } else {
      assert.deepEqual(b2, b1, `barred ${j1.employer}`);
    }
    const js1 = jobState(s1, j1, { now: NOW, here });
    const js2 = jobState(s2, j2, { now: NOW, here });
    assert.deepEqual(
      { label: js2.label, done: js2.done, needs: js2.needs, minutes: js2.minutes, waits: js2.waits },
      { label: js1.label, done: js1.done, needs: js1.needs, minutes: js1.minutes, waits: js1.waits },
      `jobState ${j1.employer}`,
    );
    assert.deepEqual(js2.held, js1.held ? b2 : null, `jobState.held ${j1.employer}`);
    assert.equal(js2.next, js1.held ? b2.why : js1.next, `jobState.next ${j1.employer}`);
  }
  for (const app1 of s1.applications) {
    const app2 = s2.applications.find((a) => a.applicationId === app1.applicationId);
    assert.equal(rulesOut(s2, app2, NOW), rulesOut(s1, app1, NOW), `rulesOut ${app1.applicationId}`);
    assert.equal(stopsRetry(s2, app2, NOW), stopsRetry(s1, app1, NOW), `stopsRetry ${app1.applicationId}`);
  }
  const all1 = jobStates(s1, s1.jobs, { now: NOW, here });
  const all2 = jobStates(s2, s2.jobs, { now: NOW, here });
  assert.equal(all2.aside, all1.aside);
  assert.deepEqual(all2.entries.map((e) => [e.job.jobId, e.label, e.done, e.needs]), all1.entries.map((e) => [e.job.jobId, e.label, e.done, e.needs]));

  // Verify specific paired fixture coverage: all 3 postingMatch values, chain of 3, same-day ending, blank & unexpected confidence
  const matches = new Set(s2.applicationHistory.map((r) => r.postingMatch));
  assert.deepEqual([...matches].sort(), ['employerOnly', 'exact', 'unclear']);

  // Sorted rows in ApplicationHistory (reverse and sorted by date) still load identically
  for (const sortFn of [
    (rows) => [...rows].reverse(),
    (rows) => [...rows].sort((a, b) => String(a[3]).localeCompare(String(b[3]))),
  ]) {
    const reordered = cloneV2(v2);
    const [head, ...body] = reordered.tabs.ApplicationHistory.pages[0].values;
    reordered.tabs.ApplicationHistory.pages[0].values = [head, ...sortFn(body)];
    const sReordered = loadStore(reordered, V2);
    for (let i = 0; i < s2.jobs.length; i += 1) {
      assert.deepEqual(sReordered.jobs[i].history, s2.jobs[i].history);
      assert.equal(sReordered.historyIntegrity.get(sReordered.jobs[i].jobId).whole, true);
    }
  }
});

test('blank old cell, Sheet without history column, new job in v2, replaces order, and duplicate row with two times', () => {
  // 1. Sheet without history column
  const noOld = snapshotV2(undefined, { includeOldHistory: false });
  const sNoOld = loadStore(noOld, V2);
  for (const j of sNoOld.jobs) {
    assert.equal(sNoOld.historyIntegrity.get(j.jobId).whole, true);
    assert.equal(sNoOld.historyIntegrity.get(j.jobId).oldHistoryColumn, false);
  }

  // 2. New job in version 2 (0 events and with 2 events)
  const newJob = {
    jobId: ids.make(950), employer: 'Nova Corp', employerKey: 'nova-corp', title: 'Analyst',
    location: 'Remote', postingId: 'N-1', url: 'https://nova.example.test/1', aliases: [],
    source: 'synthetic', checkedAt: NOW, verification: 'verified', payMin: null, payMax: null,
    currency: '', period: '', basis: '', fit: 'strong', reason: 'test', listId: ids.list,
    number: 9, selected: true, dismissed: false, applicationStatus: '', employerHistory: '',
  };
  const initEmpty = planNewJobHistory(newJob, [], { now: NOW, version: 2 });
  assert.equal(initEmpty.ok, true);
  assert.equal(initEmpty.historyRows, oldHistoryDigest(''));
  assert.equal(initEmpty.rows.length, 0);

  const initTwo = planNewJobHistory(newJob, [
    { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', role: 'Analyst' },
    { source: 'mail', date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed', role: 'Analyst' },
  ], { now: NOW, version: 2 });
  assert.equal(initTwo.ok, true);
  assert.equal(initTwo.rows.length, 2);

  // Add new job with blank old cell on migrated Sheet
  const withNew = snapshotV2((all) => {
    all.Jobs.push({ ...newJob, oldHistory: '', historyRows: initTwo.historyRows });
    all.ApplicationHistory.push(...initTwo.rows);
  }, { includeOldHistory: true });
  const sNew = loadStore(withNew, V2);
  const loadedNew = sNew.jobs.find((j) => j.jobId === newJob.jobId);
  assert.equal(sNew.historyIntegrity.get(newJob.jobId).whole, true);
  assert.equal(loadedNew.history.length, 2);
  assert.equal(openHistory(loadedNew), false);

  // 3. replaces in another order and one row landing twice with two recordedAt times
  const eA = makeEventRow(newJob, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' });
  const eB = makeEventRow(newJob, { position: 2, date: '2026-12-02', outcome: 'uncertain', confidence: 'ambiguous' });
  const eMerge1 = makeEventRow(newJob, {
    position: 3, date: '2026-12-03', outcome: 'applied', confidence: 'confirmed',
    replaces: [eA.eventId, eB.eventId], recordedAt: '2026-12-23T10:00:00Z', postingMatch: 'exact',
  });
  const eMerge2 = {
    ...eMerge1,
    replaces: [eB.eventId, eA.eventId],
    recordedAt: '2026-12-24T12:00:00Z',
    postingMatch: 'unclear',
  };
  assert.equal(eventIdFor(eMerge1), eventIdFor(eMerge2));
  assert.equal(eventDigest(eMerge1), eventDigest(eMerge2));
  assert.equal(rowToken(eMerge1), rowToken(eMerge2));

  const dupSnap = snapshotV2((all) => {
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    const a = makeEventRow(j, { position: 1, outcome: 'uncertain', confidence: 'ambiguous' });
    const b = makeEventRow(j, { position: 2, outcome: 'uncertain', confidence: 'ambiguous' });
    const m1 = makeEventRow(j, { position: 3, outcome: 'applied', confidence: 'confirmed', replaces: [a.eventId, b.eventId], recordedAt: '2026-12-23T10:00:00Z' });
    const m2 = { ...m1, replaces: [b.eventId, a.eventId], recordedAt: '2026-12-24T10:00:00Z', postingMatch: 'unclear' };
    j.historyRows = formatHistoryRows('', [a, b, m1]);
    all.ApplicationHistory.push(a, b, m1, m2);
  });
  const sDup = loadStore(dupSnap, V2);
  assert.equal(sDup.historyIntegrity.get(ids.job.F).whole, true);
  assert.equal(sDup.jobs.find((j) => j.jobId === ids.job.F).history.length, 1);
  assert.equal(sDup.jobs.find((j) => j.jobId === ids.job.F).history[0].was, 'uncertain');
});

test('loader stops on every hard fault: conflicting ID, unknown job, loops, and replacing another job', () => {
  // 1. One ID with different contents
  const conflictSnap = snapshotV2((all) => {
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    const e1 = makeEventRow(j, { position: 1, outcome: 'applied' });
    const e2 = { ...e1, outcome: 'rejected' };
    all.ApplicationHistory.push(e1, e2);
  });
  assert.throws(() => loadStore(conflictSnap, V2), code('DUPLICATE_ID'));

  // 2. Unknown job
  const unknownJobSnap = snapshotV2((all) => {
    const ghost = { jobId: ids.make(9999), postingId: 'P-X', url: '', aliases: [] };
    all.ApplicationHistory.push(makeEventRow(ghost, { position: 1 }));
  });
  assert.throws(() => loadStore(unknownJobSnap, V2), code('REFERENCE'));

  // 3. Self-loop, 2-cycle, 3-cycle
  for (const cycleLen of [1, 2, 3]) {
    const cycleSnap = snapshotV2((all) => {
      const j = all.Jobs.find((x) => x.jobId === ids.job.F);
      const evIds = Array.from({ length: cycleLen }, (_, i) => ids.make(9800 + i));
      for (let i = 0; i < cycleLen; i += 1) {
        all.ApplicationHistory.push(makeEventRow(j, {
          eventId: evIds[i], position: i + 1, replaces: [evIds[(i + 1) % cycleLen]],
        }));
      }
    });
    assert.throws(() => loadStore(cycleSnap, V2), code('REFERENCE'), `cycle ${cycleLen}`);
  }

  // 4. Replaces a row belonging to another job
  const crossJobSnap = snapshotV2((all) => {
    const jA = all.Jobs.find((x) => x.jobId === ids.job.A);
    const jF = all.Jobs.find((x) => x.jobId === ids.job.F);
    const eA = makeEventRow(jA, { position: 1 });
    const eF = makeEventRow(jF, { position: 1, replaces: [eA.eventId] });
    all.ApplicationHistory.push(eA, eF);
  });
  assert.throws(() => loadStore(crossJobSnap, V2), code('REFERENCE'));

  // 5. Version 2 without ApplicationHistory tab is refused
  const missingTab = snapshotV2();
  delete missingTab.tabs.ApplicationHistory;
  assert.throws(() => loadStore(missingTab, V2), code('INCOMPLETE_READ'));
});

test('every subset of an evidence save holds unless exact before/after, and repeat recovers even when recordedAt differs', () => {
  const siblingId = ids.make(788);
  const baseSnap = snapshotV2((all) => {
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    const e0 = makeEventRow(j, { position: 1, date: '2026-11-15', outcome: 'rejected', confidence: 'confirmed', source: 'inventory' });
    j.historyRows = formatHistoryRows('', [e0]);
    all.ApplicationHistory.push(e0);
    all.Jobs.push({
      ...j,
      jobId: siblingId, postingId: 'P-F-sib', url: 'https://jobs.example.test/F-sib',
      selected: false, listId: null, number: null, historyRows: oldHistoryDigest(''),
    });
  });
  const baseStore = loadStore(baseSnap, V2);
  const jobF = baseStore.jobs.find((j) => j.jobId === ids.job.F);
  const newEntries = [
    { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', role: 'Example Role' },
    { source: 'mail', date: '2026-12-05', outcome: 'rejected', confidence: 'confirmed', role: 'Example Role' },
  ];

  const plan = planHistoryEvidence(baseStore, jobF, newEntries, { now: '2026-12-23T10:00:00Z' });
  assert.equal(plan.ok, true);
  assert.equal(plan.rows.length, 2);
  const [r1, r2] = plan.rows;

  // Expected final state
  const fullSnap = applyV2Parts(baseSnap, jobF.jobId, { listValue: plan.historyRows, rows: [r1, r2] });
  const fullStore = loadStore(fullSnap, V2);
  assert.equal(fullStore.historyIntegrity.get(jobF.jobId).whole, true);
  const targetHistory = fullStore.jobs.find((j) => j.jobId === jobF.jobId).history;

  // Try all 2^3 = 8 subsets of { list, r1, r2 }
  for (let mask = 0; mask < 8; mask += 1) {
    const hasList = Boolean(mask & 1);
    const hasR1 = Boolean(mask & 2);
    const hasR2 = Boolean(mask & 4);
    const subSnap = applyV2Parts(baseSnap, jobF.jobId, {
      ...(hasList && { listValue: plan.historyRows }),
      rows: [...(hasR1 ? [r1] : []), ...(hasR2 ? [r2] : [])],
    });
    const subStore = loadStore(subSnap, V2);
    const subJob = subStore.jobs.find((j) => j.jobId === jobF.jobId);
    const sibJob = subStore.jobs.find((j) => j.jobId === siblingId);
    const whole = subStore.historyIntegrity.get(jobF.jobId).whole;
    if (mask === 0 || mask === 7) {
      assert.equal(whole, true, `mask ${mask} must be whole`);
      assert.equal(openHistory(subJob), false, `mask ${mask} not open`);
    } else {
      assert.equal(whole, false, `mask ${mask} must be held`);
      assert.equal(openHistory(subJob), true, `mask ${mask} holds employer`);
      assert.ok(priorAttempt(subStore, subJob) !== null, `mask ${mask} holds posting`);
      assert.equal(employerReservation(subStore, sibJob, { now: NOW }).reserved, true, `mask ${mask} reserves employer`);
      assert.ok(holders(subStore, subStore.jobs, sibJob, NOW).some((j) => j.jobId === subJob.jobId), `mask ${mask} in sibling holders`);
    }

    // Same-run repeat with DIFFERENT recordedAt ends in exact target set on EVERY subset
    const repeat = planHistoryEvidence(subStore, subJob, newEntries, { now: '2026-12-24T18:45:00Z', repeating: plan });
    assert.equal(repeat.ok, true, `same-run repeat mask ${mask}: ${repeat.reason}`);
    const recoveredSnap = applyV2Parts(subSnap, jobF.jobId, {
      ...(repeat.jobUpdate && { listValue: repeat.jobUpdate.historyRows }),
      rows: repeat.rows,
    });
    const recoveredStore = loadStore(recoveredSnap, V2);
    assert.equal(recoveredStore.historyIntegrity.get(jobF.jobId).whole, true, `recovered mask ${mask} whole`);
    assert.deepEqual(recoveredStore.jobs.find((j) => j.jobId === jobF.jobId).history, targetHistory, `recovered mask ${mask} history`);

    // Later-session repeat (without `repeating`): completes when list already named the rows, stays held when unlisted rows landed without list!
    const laterRepeat = planHistoryEvidence(subStore, subJob, newEntries, { now: '2026-12-24T18:45:00Z' });
    assert.equal(laterRepeat.ok, true, `later-session mask ${mask}`);
    const laterSnap = applyV2Parts(subSnap, jobF.jobId, {
      ...(laterRepeat.jobUpdate && { listValue: laterRepeat.jobUpdate.historyRows }),
      rows: laterRepeat.rows,
    });
    const laterStore = loadStore(laterSnap, V2);
    if (hasList || mask === 0) {
      assert.equal(laterStore.historyIntegrity.get(jobF.jobId).whole, true, `later-session recovered mask ${mask}`);
    } else {
      assert.equal(laterStore.historyIntegrity.get(jobF.jobId).whole, false, `later-session keeps unlisted mask ${mask} held`);
    }

    // After each subset: deleted row -> held!
    const delSnap = cloneV2(subSnap);
    delSnap.tabs.ApplicationHistory.pages[0].values.splice(1, 1); // delete e0
    const delStore = loadStore(delSnap, V2);
    assert.equal(delStore.historyIntegrity.get(jobF.jobId).whole, false, `deleted after mask ${mask}`);

    // After each subset: changed row -> held!
    const chgSnap = cloneV2(subSnap);
    const h = chgSnap.tabs.ApplicationHistory.pages[0].values[0];
    chgSnap.tabs.ApplicationHistory.pages[0].values[1][h.indexOf('outcome')] = 'withdrawn';
    const chgStore = loadStore(chgSnap, V2);
    assert.equal(chgStore.historyIntegrity.get(jobF.jobId).whole, false, `changed after mask ${mask}`);

    // After each subset: late older v1 save touching old history cell -> held!
    const lateSnap = editJobCell(subSnap, jobF.jobId, 'history', JSON.stringify([{ source: 'late', date: '2026-11-20', outcome: 'applied', confidence: 'confirmed' }]));
    const lateStore = loadStore(lateSnap, V2);
    assert.equal(lateStore.historyIntegrity.get(jobF.jobId).whole, false, `late v1 save after mask ${mask}`);
  }
});

test('every subset of an answer save holds unless exact before/after, retries recover with different recordedAt, and faults/second answers are refused', () => {
  const baseSnap = snapshotV2((all) => {
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    const e1 = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const e2 = makeEventRow(j, { position: 2, date: '2026-12-02', outcome: 'applied', confidence: 'ambiguous', source: 'mail' });
    j.historyRows = formatHistoryRows('', [e1, e2]);
    all.ApplicationHistory.push(e1, e2);
  });
  const baseStore = loadStore(baseSnap, V2);
  const jobF = baseStore.jobs.find((j) => j.jobId === ids.job.F);
  const mark = buildHistoryMark(baseStore, jobF, { now: '2026-12-03T12:00:00Z' });
  assert.equal(parseHistoryMark(mark).day, '2026-12-03');

  // Settling with an ending replaces both rows and adds a 3rd standalone row (3 rows + list = 4 parts => 16 subsets)
  const plan = planHistoryAnswer(baseStore, jobF, { outcome: 'rejected', date: '', mark }, { now: '2026-12-03T12:05:00Z' });
  assert.equal(plan.ok, true);
  assert.equal(plan.rows.length, 3);
  assert.equal(plan.rows[2].date, '2026-12-03');
  const [a1, a2, a3] = plan.rows;

  // Verify deep parity with v1 settleHistory
  const fullSnap = applyV2Parts(baseSnap, jobF.jobId, { listValue: plan.historyRows, rows: plan.rows });
  const fullStore = loadStore(fullSnap, V2);
  assert.equal(fullStore.historyIntegrity.get(jobF.jobId).whole, true);
  const targetHistory = fullStore.jobs.find((j) => j.jobId === jobF.jobId).history;
  assert.deepEqual(targetHistory, settleHistory(jobF.history, { outcome: 'rejected', date: '' }, '2026-12-03T12:05:00Z'));

  // All 2^4 = 16 subsets of { list, a1, a2, a3 }
  for (let mask = 0; mask < 16; mask += 1) {
    const hasList = Boolean(mask & 1);
    const presentRows = [a1, a2, a3].filter((_, idx) => Boolean(mask & (1 << (idx + 1))));
    const subSnap = applyV2Parts(baseSnap, jobF.jobId, {
      ...(hasList && { listValue: plan.historyRows }),
      rows: presentRows,
    });
    const subStore = loadStore(subSnap, V2);
    const subJob = subStore.jobs.find((j) => j.jobId === jobF.jobId);
    const whole = subStore.historyIntegrity.get(jobF.jobId).whole;
    if (mask === 0 || mask === 15) {
      assert.equal(whole, true, `answer mask ${mask} whole`);
    } else {
      assert.equal(whole, false, `answer mask ${mask} held`);
      assert.equal(openHistory(subJob), true, `answer mask ${mask} openHistory`);
    }

    // Repeat on the NEXT DAY with DIFFERENT recordedAt and no date: gets day in mark and ends in exact target set!
    const retry = planHistoryAnswer(subStore, subJob, { outcome: 'rejected', date: '', mark }, { now: '2026-12-04T09:00:00Z' });
    assert.equal(retry.ok, true, `answer retry mask ${mask}: ${retry.reason}`);
    const recoveredSnap = applyV2Parts(subSnap, jobF.jobId, {
      ...(retry.jobUpdate && { listValue: retry.jobUpdate.historyRows }),
      rows: retry.rows,
    });
    const recoveredStore = loadStore(recoveredSnap, V2);
    assert.equal(recoveredStore.historyIntegrity.get(jobF.jobId).whole, true, `answer recovered mask ${mask}`);
    assert.deepEqual(recoveredStore.jobs.find((j) => j.jobId === jobF.jobId).history, targetHistory, `answer history mask ${mask}`);

    // Second (different) answer to the same question after ANY non-empty subset is REFUSED (both outcome AND date)!
    if (mask > 0) {
      const secondOutcome = planHistoryAnswer(subStore, subJob, { outcome: 'applied', date: '', mark }, { now: '2026-12-03T12:10:00Z' });
      assert.equal(secondOutcome.ok, false, `second outcome refused on mask ${mask}`);
      const secondDate = planHistoryAnswer(subStore, subJob, { outcome: 'rejected', date: '2026-12-02', mark }, { now: '2026-12-03T12:10:00Z' });
      assert.equal(secondDate.ok, false, `second date refused on mask ${mask}`);
    }

    // After each subset: deleted base row -> held AND retry refused!
    const delSnap = cloneV2(subSnap);
    delSnap.tabs.ApplicationHistory.pages[0].values.splice(1, 1);
    const delStore = loadStore(delSnap, V2);
    assert.equal(delStore.historyIntegrity.get(jobF.jobId).whole, false);
    assert.equal(planHistoryAnswer(delStore, delStore.jobs.find((j) => j.jobId === jobF.jobId), { outcome: 'rejected', date: '', mark }, { now: '2026-12-03T12:10:00Z' }).ok, false, `deleted blocks retry mask ${mask}`);

    // After each subset: changed row -> held AND retry refused!
    const chgSnap = cloneV2(subSnap);
    const h = chgSnap.tabs.ApplicationHistory.pages[0].values[0];
    chgSnap.tabs.ApplicationHistory.pages[0].values[1][h.indexOf('source')] = 'tampered';
    const chgStore = loadStore(chgSnap, V2);
    assert.equal(chgStore.historyIntegrity.get(jobF.jobId).whole, false);
    assert.equal(planHistoryAnswer(chgStore, chgStore.jobs.find((j) => j.jobId === jobF.jobId), { outcome: 'rejected', date: '', mark }, { now: '2026-12-03T12:10:00Z' }).ok, false, `changed blocks retry mask ${mask}`);

    // After each subset: late older save mutating old history cell -> held AND retry refused!
    const lateSnap = editJobCell(subSnap, jobF.jobId, 'history', '[{"source":"old","date":"2026-11-01","outcome":"applied","confidence":"confirmed"}]');
    const lateStore = loadStore(lateSnap, V2);
    assert.equal(lateStore.historyIntegrity.get(jobF.jobId).whole, false);
    assert.equal(planHistoryAnswer(lateStore, lateStore.jobs.find((j) => j.jobId === jobF.jobId), { outcome: 'rejected', date: '', mark }, { now: '2026-12-03T12:10:00Z' }).ok, false, `late save blocks retry mask ${mask}`);
  }
});

test('still open repair never frees the employer, including Dec 1 applied, Dec 2 ending, answer on Dec 3', () => {
  // Use a dedicated job with NO queued application and selected: false so ONLY its history can reserve the employer.
  const targetId = ids.make(776);
  const siblingId = ids.make(777);
  const makePair = (broken = true) => snapshotV2((all) => {
    const template = all.Jobs.find((x) => x.jobId === ids.job.F);
    const target = {
      ...template, jobId: targetId, employer: 'Willow Corp', employerKey: 'willow-corp',
      postingId: 'W-1', url: 'https://willow.example.test/1', selected: false, listId: null, number: null,
    };
    const sibling = {
      ...template, jobId: siblingId, employer: 'Willow Corp', employerKey: 'willow-corp',
      postingId: 'W-2', url: 'https://willow.example.test/2', selected: false, listId: null, number: null,
      historyRows: oldHistoryDigest(''),
    };
    const e1 = makeEventRow(target, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const e2 = makeEventRow(target, { position: 2, date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    const deleted = makeEventRow(target, { position: 3, date: '2026-12-02', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    target.historyRows = formatHistoryRows('', broken ? [e1, e2, deleted] : [e1, e2]);
    all.Jobs.push(target, sibling);
    all.ApplicationHistory.push(e1, e2);
  });

  // Control check: when whole and ended (Dec 1 applied, Dec 2 rejected), nothing else reserves Willow Corp!
  const controlStore = loadStore(makePair(false), V2);
  assert.equal(controlStore.historyIntegrity.get(targetId).whole, true);
  assert.equal(employerReservation(controlStore, controlStore.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-04T00:00:00Z' }).reserved, false, 'control: nothing else reserves the employer');

  // Test every date the person might pass on Dec 3 (blank -> Dec 3, Dec 1, Dec 2, Dec 3, Dec 5)
  for (const givenDate of ['', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-05']) {
    const brokenSnap = makePair(true);
    const brokenStore = loadStore(brokenSnap, V2);
    const jobT = brokenStore.jobs.find((j) => j.jobId === targetId);
    assert.equal(brokenStore.historyIntegrity.get(targetId).whole, false);
    const mark = buildHistoryMark(brokenStore, jobT, { now: '2026-12-03T15:00:00Z' });

    const repair = planHistoryAnswer(brokenStore, jobT, { outcome: 'applied', date: givenDate, mark }, { now: '2026-12-03T15:01:00Z' });
    assert.equal(repair.ok, true, `still open date=${givenDate}: ${repair.reason}`);
    const repairedSnap = applyV2Parts(brokenSnap, targetId, { listValue: repair.historyRows, rows: repair.rows });
    const repairedStore = loadStore(repairedSnap, V2);
    const repairedJob = repairedStore.jobs.find((j) => j.jobId === targetId);
    const sibling = repairedStore.jobs.find((j) => j.jobId === siblingId);

    assert.equal(repairedStore.historyIntegrity.get(targetId).whole, true, `whole date=${givenDate}`);
    assert.equal(openHistory(repairedJob), true, `openHistory date=${givenDate}`);
    assert.equal(employerReservation(repairedStore, sibling, { now: '2026-12-04T00:00:00Z' }).reserved, true, `employer held date=${givenDate}`);

    // Also test partial save & retry of this repair answer (list only landed, different recordedAt!)
    const listOnlySnap = applyV2Parts(brokenSnap, targetId, { listValue: repair.historyRows });
    const listOnlyStore = loadStore(listOnlySnap, V2);
    assert.equal(listOnlyStore.historyIntegrity.get(targetId).whole, false);
    const retry = planHistoryAnswer(listOnlyStore, listOnlyStore.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: givenDate, mark }, { now: '2026-12-04T10:00:00Z' });
    assert.equal(retry.ok, true, `repair retry date=${givenDate}: ${retry.reason}`);
    const retriedSnap = applyV2Parts(listOnlySnap, targetId, { rows: retry.rows });
    const retriedStore = loadStore(retriedSnap, V2);
    assert.equal(retriedStore.historyIntegrity.get(targetId).whole, true, `retried whole date=${givenDate}`);
    assert.equal(openHistory(retriedStore.jobs.find((j) => j.jobId === targetId)), true);
  }

  // Also undated ending replaced by still open repair
  const undatedSnap = snapshotV2((all) => {
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    const e1 = makeEventRow(j, { position: 1, date: '', outcome: 'closed', confidence: 'confirmed', source: 'mail' });
    j.historyRows = ''; // blank list -> not whole
    all.ApplicationHistory.push(e1);
  });
  const uStore = loadStore(undatedSnap, V2);
  const uJob = uStore.jobs.find((j) => j.jobId === ids.job.F);
  const uMark = buildHistoryMark(uStore, uJob, { now: '2026-12-03T15:00:00Z' });
  const uRepair = planHistoryAnswer(uStore, uJob, { outcome: 'applied', date: '2026-12-03', mark: uMark }, { now: '2026-12-03T15:01:00Z' });
  assert.equal(uRepair.ok, true);
  const uAfter = loadStore(applyV2Parts(undatedSnap, uJob.jobId, { listValue: uRepair.historyRows, rows: uRepair.rows }), V2);
  assert.equal(uAfter.historyIntegrity.get(uJob.jobId).whole, true);
  assert.equal(openHistory(uAfter.jobs.find((j) => j.jobId === uJob.jobId)), true);
});

test('copying late entries from the old cell preserves them, keeps the job held, and did-not-apply leaves certain applications alone', () => {
  const lateOldJson = JSON.stringify([
    { source: 'mail', date: '2026-11-10', outcome: 'uncertain', confidence: 'ambiguous' },
    { source: 'late v1 run', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
  ]);
  const snap = snapshotV2((all) => {
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    const e1 = makeEventRow(j, { position: 1, date: '2026-11-10', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    j.oldHistory = lateOldJson;
    // historyRows still has the OLD digest (from before late v1 run added the 2nd entry)
    j.historyRows = formatHistoryRows(JSON.stringify([{ source: 'mail', date: '2026-11-10', outcome: 'uncertain', confidence: 'ambiguous' }]), [e1]);
    all.ApplicationHistory.push(e1);
  });

  const s0 = loadStore(snap, V2);
  const j0 = s0.jobs.find((j) => j.jobId === ids.job.F);
  assert.equal(s0.historyIntegrity.get(j0.jobId).whole, false);
  assert.equal(s0.historyIntegrity.get(j0.jobId).oldCellChanged, true);

  // Premature answer before copying late entries is refused so the late application cannot be lost
  const prematureMark = buildHistoryMark(s0, j0, { now: '2026-12-03T10:00:00Z' });
  const premature = planHistoryAnswer(s0, j0, { outcome: 'notApplied', date: '', mark: prematureMark }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(premature.ok, false);
  assert.equal(premature.code, 'UNCOPIED_OLD_HISTORY');

  // Step 1: copy late entries -> only the missing late application is copied; first 12 chars (digest) STAY unchanged!
  const copy = planOldCellCopy(s0, j0, { now: '2026-12-03T10:02:00Z' });
  assert.equal(copy.ok, true);
  assert.equal(copy.rows.length, 1);
  assert.equal(copy.rows[0].source, 'late v1 run');
  assert.equal(copy.rows[0].date, '2026-12-01');
  assert.equal(copy.rows[0].outcome, 'applied');
  assert.equal(copy.rows[0].confidence, 'confirmed');
  assert.equal(copy.historyRows.slice(0, 12), j0.historyRows.slice(0, 12), 'digest stays unchanged');

  // Retry copy after list-only partial save with different recordedAt
  const listOnlyCopy = applyV2Parts(snap, j0.jobId, { listValue: copy.historyRows });
  const retryCopy = planOldCellCopy(loadStore(listOnlyCopy, V2), loadStore(listOnlyCopy, V2).jobs.find((j) => j.jobId === j0.jobId), { now: '2026-12-03T11:00:00Z' });
  assert.equal(retryCopy.ok, true);
  assert.equal(retryCopy.rows.length, 1);
  assert.equal(retryCopy.rows[0].eventId, copy.rows[0].eventId);

  // Apply copy fully -> job STILL held because digest still mismatches old cell
  const afterCopySnap = applyV2Parts(snap, j0.jobId, { listValue: copy.historyRows, rows: copy.rows });
  const s1 = loadStore(afterCopySnap, V2);
  const j1 = s1.jobs.find((j) => j.jobId === j0.jobId);
  assert.equal(s1.historyIntegrity.get(j1.jobId).whole, false, 'job stays held after copy');
  assert.equal(planOldCellCopy(s1, j1, { now: '2026-12-03T10:03:00Z' }).rows.length, 0, 'copy is idempotent');

  // Step 2: person answers "Did not apply" -> settles the uncertain entry, LEAVES the certain application from the old cell alone!
  const mark1 = buildHistoryMark(s1, j1, { now: '2026-12-03T10:05:00Z' });
  const answer = planHistoryAnswer(s1, j1, { outcome: 'notApplied', date: '', mark: mark1 }, { now: '2026-12-03T10:06:00Z' });
  assert.equal(answer.ok, true, answer.reason);
  const s2 = loadStore(applyV2Parts(afterCopySnap, j1.jobId, { listValue: answer.historyRows, rows: answer.rows }), V2);
  const j2 = s2.jobs.find((j) => j.jobId === j1.jobId);
  assert.equal(s2.historyIntegrity.get(j2.jobId).whole, true, 'one answer repairs job');
  assert.equal(priorAttempt(s2, j2).reason, 'applied', 'certain application from old cell stays');
  assert.equal(openHistory(j2), true, 'certain application from old cell still holds employer');
});

test('one answer repairs competing rows, lost notKept replacement, malformed list, and site warnings in mark', () => {
  // 0. Malformed historyRows (explicitly malformed values!) is held and repaired in one answer
  for (const badList of ['bad', 'ZZZZZZZZZZZZ', `${oldHistoryDigest('')} short`, `${oldHistoryDigest('')}  ${'a'.repeat(24)}`, `${oldHistoryDigest('').toUpperCase()}`]) {
    const malSnap = editJobCell(snapshotV2(), ids.job.F, 'historyRows', badList);
    const sMal = loadStore(malSnap, V2);
    const jMal = sMal.jobs.find((j) => j.jobId === ids.job.F);
    assert.equal(sMal.historyIntegrity.get(jMal.jobId).whole, false, badList);
    assert.equal(sMal.historyIntegrity.get(jMal.jobId).listMalformed, true, badList);
    assert.equal(openHistory(jMal), true, badList);
    const malMark = buildHistoryMark(sMal, jMal, { now: '2026-12-03T10:00:00Z' });
    const malPlan = planHistoryAnswer(sMal, jMal, { outcome: 'notApplied', date: '', mark: malMark }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(malPlan.ok, true, `${badList}: ${malPlan.reason}`);
    const sFixed = loadStore(applyV2Parts(malSnap, jMal.jobId, { listValue: malPlan.historyRows, rows: malPlan.rows }), V2);
    assert.equal(sFixed.historyIntegrity.get(jMal.jobId).whole, true, `repaired ${badList}`);
  }

  // 1. Competing rows: direct fork, including one certain application + did not apply
  const forkSnap = snapshotV2((all) => {
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    const e0 = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' });
    const c1 = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', replaces: [e0.eventId] });
    const c2 = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', replaces: [e0.eventId] });
    j.historyRows = formatHistoryRows('', [e0, c1, c2]);
    all.ApplicationHistory.push(e0, c1, c2);
  });
  const sFork = loadStore(forkSnap, V2);
  const jFork = sFork.jobs.find((j) => j.jobId === ids.job.F);
  assert.equal(sFork.historyIntegrity.get(jFork.jobId).whole, false);
  assert.equal(sFork.historyIntegrity.get(jFork.jobId).competingGroups.length, 1);

  const forkMark = buildHistoryMark(sFork, jFork, { now: '2026-12-03T10:00:00Z' });
  for (const outcome of ['applied', 'rejected', 'notApplied']) {
    const plan = planHistoryAnswer(sFork, jFork, { outcome, date: '', mark: forkMark }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(plan.ok, true, outcome);
    const after = loadStore(applyV2Parts(forkSnap, jFork.jobId, { listValue: plan.historyRows, rows: plan.rows }), V2);
    assert.equal(after.historyIntegrity.get(jFork.jobId).whole, true, `fork repaired with ${outcome}`);
    if (outcome === 'notApplied') {
      // Competing group contained a certain application -> preserved!
      assert.equal(priorAttempt(after, after.jobs.find((j) => j.jobId === jFork.jobId)).reason, 'applied');
    }
  }

  // 2. Lost replacement of a `notKept` row: counts as doubtful and repaired by did-not-apply
  const notKeptSnap = snapshotV2((all) => {
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    const old = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: NOT_KEPT });
    const repl = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', replaces: [old.eventId] });
    j.historyRows = formatHistoryRows('', [old, repl]);
    all.ApplicationHistory.push(old); // repl lost!
  });
  const sNk = loadStore(notKeptSnap, V2);
  const jNk = sNk.jobs.find((j) => j.jobId === ids.job.F);
  assert.equal(sNk.historyIntegrity.get(jNk.jobId).whole, false);
  assert.equal(jNk.history[0].confidence, 'ambiguous');
  const nkMark = buildHistoryMark(sNk, jNk, { now: '2026-12-03T10:00:00Z' });
  const nkPlan = planHistoryAnswer(sNk, jNk, { outcome: 'notApplied', date: '', mark: nkMark }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(nkPlan.ok, true);
  const nkAfter = loadStore(applyV2Parts(notKeptSnap, jNk.jobId, { listValue: nkPlan.historyRows, rows: nkPlan.rows }), V2);
  assert.equal(nkAfter.historyIntegrity.get(jNk.jobId).whole, true);
  assert.equal(openHistory(nkAfter.jobs.find((j) => j.jobId === jNk.jobId)), false);

  // 3. Site warning in mark: new warning refuses old mark; did-not-apply emits warningDenials covering only mark's warnings
  const warnSnap = snapshotV2((all) => {
    const appF = all.Applications.find((a) => a.jobId === ids.job.F);
    appF.state = 'parked';
    appF.blockers = ['history'];
    appF.evidence.push({ at: '2026-12-03T09:00:00Z', kind: 'historyWarning', detail: 'site said applied' });
  });
  const sWarn = loadStore(warnSnap, V2);
  const jWarn = sWarn.jobs.find((j) => j.jobId === ids.job.F);
  const warnMark = buildHistoryMark(sWarn, jWarn, { now: '2026-12-03T10:00:00Z' });

  // A second warning arrives -> old mark is refused!
  const warn2Snap = snapshotV2((all) => {
    const appF = all.Applications.find((a) => a.jobId === ids.job.F);
    appF.state = 'parked';
    appF.blockers = ['history'];
    appF.evidence.push(
      { at: '2026-12-03T09:00:00Z', kind: 'historyWarning', detail: 'site said applied' },
      { at: '2026-12-03T09:30:00Z', kind: 'historyWarning', detail: 'site warned again' },
    );
  });
  const sWarn2 = loadStore(warn2Snap, V2);
  assert.equal(planHistoryAnswer(sWarn2, sWarn2.jobs.find((j) => j.jobId === ids.job.F), { outcome: 'notApplied', date: '', mark: warnMark }, { now: '2026-12-03T10:05:00Z' }).ok, false);

  // Without new warning: did-not-apply succeeds and produces warningDenials with the mark
  const deny = planHistoryAnswer(sWarn, jWarn, { outcome: 'notApplied', date: '', mark: warnMark }, { now: '2026-12-03T10:05:00Z' });
  assert.equal(deny.ok, true);
  assert.equal(deny.rows.length, 0);
  assert.equal(deny.warningDenials.length, 1);
  assert.equal(deny.warningDenials[0].entry.mark, warnMark);
});

test('at the 1,999-row / 50,000-char size limit, the next save is refused as a whole and names the job while the hold stays', () => {
  const maxSnap = snapshotV2((all) => {
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    const rows = [];
    for (let i = 1; i <= HISTORY_ROWS_MAX_ENTRIES; i += 1) {
      rows.push(makeEventRow(j, { position: i, date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', source: `s-${i}` }));
    }
    j.historyRows = formatHistoryRows('', rows);
    assert.ok(j.historyRows.length <= HISTORY_ROWS_MAX_CHARS);
    assert.ok(j.historyRows.length + 25 > HISTORY_ROWS_MAX_CHARS);
    all.ApplicationHistory.push(...rows);
  });

  const store = loadStore(maxSnap, V2);
  const jobF = store.jobs.find((j) => j.jobId === ids.job.F);
  assert.equal(store.historyIntegrity.get(jobF.jobId).whole, true);

  // Next evidence save does not fit -> refused as a whole and names the job
  const evRefused = planHistoryEvidence(store, jobF, [{ source: 'overflow', date: '2026-12-02', outcome: 'applied', confidence: 'confirmed' }], { now: NOW });
  assert.equal(evRefused.ok, false);
  assert.equal(evRefused.code, 'HISTORY_ROWS_LIMIT');
  assert.equal(evRefused.jobId, jobF.jobId);
  assert.match(evRefused.reason, new RegExp(jobF.jobId));

  // Held job at 1,999 rows (valid empty old JSON array -> digest mismatch) -> repair adds 1 row -> exceeds 50,000 -> refused and hold stays!
  const heldAtMax = editJobCell(maxSnap, jobF.jobId, 'history', '[]');
  const sHeld = loadStore(heldAtMax, V2);
  const jHeld = sHeld.jobs.find((j) => j.jobId === jobF.jobId);
  assert.equal(sHeld.historyIntegrity.get(jHeld.jobId).whole, false);
  const mark = buildHistoryMark(sHeld, jHeld, { now: NOW });
  const repRefused = planHistoryAnswer(sHeld, jHeld, { outcome: 'rejected', date: '', mark }, { now: NOW });
  assert.equal(repRefused.ok, false);
  assert.equal(repRefused.code, 'HISTORY_ROWS_LIMIT');
  assert.equal(repRefused.jobId, jobF.jobId);
  assert.equal(sHeld.historyIntegrity.get(jHeld.jobId).whole, false, 'hold stays');

  // Held job with 1,998 rows present (1 deleted from 1,999) -> 1-row repair fits at 1,999 rows!
  const oneDeleted = cloneV2(maxSnap);
  oneDeleted.tabs.ApplicationHistory.pages[0].values.pop();
  const s1998 = loadStore(oneDeleted, V2);
  const j1998 = s1998.jobs.find((j) => j.jobId === jobF.jobId);
  assert.equal(s1998.historyIntegrity.get(j1998.jobId).whole, false);
  const mark1998 = buildHistoryMark(s1998, j1998, { now: NOW });
  const repFits = planHistoryAnswer(s1998, j1998, { outcome: 'notApplied', date: '', mark: mark1998 }, { now: NOW });
  assert.equal(repFits.ok, true, repFits.reason);
  assert.equal(repFits.rows.length, 1);
  assert.ok(repFits.historyRows.length <= HISTORY_ROWS_MAX_CHARS);
});

test('pressure-tests: still-open repair edge cases, old-cell late settlements & blank list, and recordedAt-only retries across all subsets', () => {
  // A. Still-open repair: multiple endings (past, same-day timestamp, future, undated) + competing fork
  const complexSnap = snapshotV2((all) => {
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    const e0 = makeEventRow(j, { position: 1, date: '2026-11-20', outcome: 'uncertain', confidence: 'ambiguous' });
    const c1 = makeEventRow(j, { position: 1, date: '2026-11-20', outcome: 'applied', confidence: 'confirmed', replaces: [e0.eventId] });
    const c2 = makeEventRow(j, { position: 1, date: '2026-11-20', outcome: 'rejected', confidence: 'confirmed', replaces: [e0.eventId] });
    const endPast = makeEventRow(j, { position: 2, date: '2026-12-01', outcome: 'withdrawn', confidence: 'confirmed' });
    const endSameTs = makeEventRow(j, { position: 3, date: '2026-12-03T18:00:00Z', outcome: 'rejected', confidence: 'confirmed' });
    const endFuture = makeEventRow(j, { position: 4, date: '2026-12-05', outcome: 'closed', confidence: 'imported' });
    const endUndated = makeEventRow(j, { position: 5, date: '', outcome: 'rejected', confidence: '' });
    j.historyRows = formatHistoryRows('', [e0, c1, c2, endPast, endSameTs, endFuture, endUndated]);
    all.ApplicationHistory.push(e0, c1, c2, endPast, endSameTs, endFuture, endUndated);
  });
  const sComplex = loadStore(complexSnap, V2);
  const jComplex = sComplex.jobs.find((j) => j.jobId === ids.job.F);
  assert.equal(sComplex.historyIntegrity.get(jComplex.jobId).whole, false);
  const cMark = buildHistoryMark(sComplex, jComplex, { now: '2026-12-03T12:00:00Z' });
  const cPlan = planHistoryAnswer(sComplex, jComplex, { outcome: 'applied', date: '', mark: cMark }, { now: '2026-12-03T12:05:00Z' });
  assert.equal(cPlan.ok, true, cPlan.reason);
  assert.equal(cPlan.rows.length, 2, '1 merged competing row + 1 own row replacing the 3 non-earlier endings');

  // Test ALL 2^3 = 8 subsets of this repair save with next-day recordedAt-only retry!
  const [cr1, cr2] = cPlan.rows;
  for (let mask = 0; mask < 8; mask += 1) {
    const subSnap = applyV2Parts(complexSnap, jComplex.jobId, {
      ...(Boolean(mask & 1) && { listValue: cPlan.historyRows }),
      rows: [cr1, cr2].filter((_, idx) => Boolean(mask & (1 << (idx + 1)))),
    });
    const subStore = loadStore(subSnap, V2);
    const subJob = subStore.jobs.find((j) => j.jobId === jComplex.jobId);
    assert.equal(subStore.historyIntegrity.get(jComplex.jobId).whole, mask === 7, `repair mask ${mask}`);
    assert.equal(openHistory(subJob), true, `repair mask ${mask} openHistory`);

    // Retry next day with different recordedAt recovers to exact whole open state
    const retry = planHistoryAnswer(subStore, subJob, { outcome: 'applied', date: '', mark: cMark }, { now: '2026-12-04T20:00:00Z' });
    assert.equal(retry.ok, true, `repair retry mask ${mask}: ${retry.reason}`);
    const afterSnap = applyV2Parts(subSnap, jComplex.jobId, {
      ...(retry.jobUpdate && { listValue: retry.jobUpdate.historyRows }),
      rows: retry.rows,
    });
    const afterStore = loadStore(afterSnap, V2);
    assert.equal(afterStore.historyIntegrity.get(jComplex.jobId).whole, true, `repair recovered mask ${mask}`);
    assert.equal(openHistory(afterStore.jobs.find((j) => j.jobId === jComplex.jobId)), true);

    // Different answer (rejected) with same mark is refused on every non-empty subset
    if (mask > 0) {
      assert.equal(planHistoryAnswer(subStore, subJob, { outcome: 'rejected', date: '', mark: cMark }, { now: '2026-12-03T12:10:00Z' }).ok, false, `repair second answer mask ${mask}`);
    }
  }

  // B. Late v1 save settling an entry in-place (`was` in old cell) + new v1 job with blank historyRows + unparseable old cell
  const settledOld = JSON.stringify([
    { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', was: 'uncertain' },
    { source: 'import', date: '2026-12-02', outcome: 'applied', confidence: '' },
  ]);
  const blankListSnap = snapshotV2((all) => {
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    j.oldHistory = settledOld;
    j.historyRows = ''; // late v1 job with blank historyRows
  });
  const sBlank = loadStore(blankListSnap, V2);
  const jBlank = sBlank.jobs.find((j) => j.jobId === ids.job.F);
  assert.equal(sBlank.historyIntegrity.get(jBlank.jobId).listBlank, true);
  const copyBlank = planOldCellCopy(sBlank, jBlank, { now: '2026-12-03T10:00:00Z' });
  assert.equal(copyBlank.ok, true);
  assert.equal(copyBlank.rows.length, 2);
  assert.equal(copyBlank.historyRows, '', 'blank historyRows stays blank during old-cell copy');
  assert.equal(copyBlank.jobUpdate, null);
  assert.equal(copyBlank.rows[1].confidence, '');
  assert.equal(copyBlank.rows[1].postingMatch, 'unclear');

  const afterCopyBlank = applyV2Parts(blankListSnap, jBlank.jobId, { rows: copyBlank.rows });
  const sAfterCopy = loadStore(afterCopyBlank, V2);
  const jAfterCopy = sAfterCopy.jobs.find((j) => j.jobId === jBlank.jobId);
  assert.equal(sAfterCopy.historyIntegrity.get(jBlank.jobId).whole, false);
  const blankMark = buildHistoryMark(sAfterCopy, jAfterCopy, { now: '2026-12-03T10:05:00Z' });
  const denyBlank = planHistoryAnswer(sAfterCopy, jAfterCopy, { outcome: 'notApplied', date: '', mark: blankMark }, { now: '2026-12-03T10:06:00Z' });
  assert.equal(denyBlank.ok, true);
  const sFinalBlank = loadStore(applyV2Parts(afterCopyBlank, jBlank.jobId, { listValue: denyBlank.historyRows, rows: denyBlank.rows }), V2);
  assert.equal(sFinalBlank.historyIntegrity.get(jBlank.jobId).whole, true);
  assert.equal(priorAttempt(sFinalBlank, sFinalBlank.jobs.find((j) => j.jobId === jBlank.jobId)).reason, 'applied');

  // Unparseable old cell holds job, copy returns unparseableOldCell, and repair refuses so it never ends up free
  const corruptOldSnap = editJobCell(snapshotV2(), ids.job.F, 'history', '{broken');
  const sCorrupt = loadStore(corruptOldSnap, V2);
  const jCorrupt = sCorrupt.jobs.find((j) => j.jobId === ids.job.F);
  assert.equal(sCorrupt.historyIntegrity.get(jCorrupt.jobId).whole, false);
  const corruptCopy = planOldCellCopy(sCorrupt, jCorrupt, { now: NOW });
  assert.equal(corruptCopy.ok, false);
  assert.equal(corruptCopy.code, 'UNPARSEABLE_OLD_HISTORY');
  assert.equal(corruptCopy.unparseableOldCell, true);
  const corruptMark = buildHistoryMark(sCorrupt, jCorrupt, { now: NOW });
  const corruptRepair = planHistoryAnswer(sCorrupt, jCorrupt, { outcome: 'notApplied', date: '', mark: corruptMark }, { now: NOW });
  assert.equal(corruptRepair.ok, false);
  assert.equal(corruptRepair.code, 'UNPARSEABLE_OLD_HISTORY');
  assert.equal(openHistory(jCorrupt), true);

  // C. Mark is invariant to recordedAt and postingMatch changes
  const snapT1 = snapshotV2((all) => {
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    const r = makeEventRow(j, { position: 1, outcome: 'applied', confidence: 'confirmed', recordedAt: '2026-12-22T01:00:00Z', postingMatch: 'exact' });
    j.historyRows = formatHistoryRows('', [r]);
    all.ApplicationHistory.push(r);
  });
  const snapT2 = snapshotV2((all) => {
    const j = all.Jobs.find((x) => x.jobId === ids.job.F);
    const r = makeEventRow(j, { position: 1, outcome: 'applied', confidence: 'confirmed', recordedAt: '2026-12-25T23:59:59Z', postingMatch: 'unclear' });
    j.historyRows = formatHistoryRows('', [r]);
    all.ApplicationHistory.push(r);
  });
  const st1 = loadStore(snapT1, V2);
  const st2 = loadStore(snapT2, V2);
  assert.equal(
    buildHistoryMark(st1, st1.jobs.find((j) => j.jobId === ids.job.F), { now: NOW }),
    buildHistoryMark(st2, st2.jobs.find((j) => j.jobId === ids.job.F), { now: NOW }),
  );
});

test('planHistoryChange dispatches cleanly for both version 1 and version 2, and practice services support version 2', async () => {
  // Version 1 via planHistoryChange
  const s1 = loadStore(snapshot());
  const j1 = s1.jobs.find((j) => j.jobId === ids.job.F);
  const ev1 = planHistoryChange(s1, j1, { kind: 'evidence', entries: [{ source: 'mail', date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous' }] }, { now: NOW });
  assert.equal(ev1.ok, true);
  assert.equal(ev1.version, 1);
  assert.equal(ev1.history.length, 1);
  const ans1 = planHistoryChange(s1, { ...j1, history: ev1.history }, { kind: 'answer', outcome: 'applied', date: '2026-12-01' }, { now: NOW });
  assert.equal(ans1.ok, true);
  assert.equal(ans1.history[0].outcome, 'applied');
  assert.equal(ans1.history[0].was, 'uncertain');

  // Practice services with version 2 records
  const services = createPracticeServices(recordsV2(), { version: 2, rowsPerRead: 3 });
  const snap = await readSnapshot(services);
  const loaded = loadStore(snap, V2);
  assert.equal(loaded.profile.schemaVersion, 2);
  assert.equal(loaded.jobs.length, 8);
});

// ---- Review findings 1-13 ----

function cleanJobPair(employer = 'Review Corp', employerKey = 'review-corp', baseId = 850) {
  const targetId = ids.make(baseId);
  const siblingId = ids.make(baseId + 1);
  const snap = snapshotV2((all) => {
    const template = all.Jobs.find((x) => x.jobId === ids.job.F);
    all.Jobs.push(
      {
        ...template, jobId: targetId, employer, employerKey,
        postingId: `P-${baseId}`, url: `https://${employerKey}.example.test/1`,
        selected: false, listId: null, number: null, oldHistory: '', historyRows: oldHistoryDigest(''),
      },
      {
        ...template, jobId: siblingId, employer, employerKey,
        postingId: `P-${baseId + 1}`, url: `https://${employerKey}.example.test/2`,
        selected: false, listId: null, number: null, oldHistory: '', historyRows: oldHistoryDigest(''),
      },
    );
  });
  return { snap, targetId, siblingId };
}

test('finding 1: malformed historyRows with uncopied old-cell application refuses until copied, and unparseable old cell cannot end up free', () => {
  // 1a: historyRows="bad" + old JSON with one confirmed application of Dec 1 + no rows + "did not apply"
  const { snap, targetId, siblingId } = cleanJobPair('Oak Co', 'oak-co', 850);
  const badSnap = editJobCell(
    editJobCell(snap, targetId, 'historyRows', 'bad'),
    targetId,
    'history',
    JSON.stringify([{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }]),
  );
  const s0 = loadStore(badSnap, V2);
  const j0 = s0.jobs.find((j) => j.jobId === targetId);
  assert.equal(s0.historyIntegrity.get(targetId).listMalformed, true);
  assert.equal(s0.historyIntegrity.get(targetId).whole, false);
  const mark0 = buildHistoryMark(s0, j0, { now: '2026-12-03T10:00:00Z' });
  const premature = planHistoryAnswer(s0, j0, { outcome: 'notApplied', date: '', mark: mark0 }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(premature.ok, false, 'malformed historyRows with uncopied old entry must refuse until copied');
  assert.equal(premature.code, 'UNCOPIED_OLD_HISTORY');

  // After copying, did-not-apply repairs malformed list while preserving the Dec 1 confirmed application!
  const copy = planOldCellCopy(s0, j0, { now: '2026-12-03T10:02:00Z' });
  assert.equal(copy.ok, true);
  assert.equal(copy.rows.length, 1);
  const afterCopy = applyV2Parts(badSnap, targetId, { rows: copy.rows });
  const s1 = loadStore(afterCopy, V2);
  const j1 = s1.jobs.find((j) => j.jobId === targetId);
  const mark1 = buildHistoryMark(s1, j1, { now: '2026-12-03T10:03:00Z' });
  const rep = planHistoryAnswer(s1, j1, { outcome: 'notApplied', date: '', mark: mark1 }, { now: '2026-12-03T10:04:00Z' });
  assert.equal(rep.ok, true, rep.reason);
  const s2 = loadStore(applyV2Parts(afterCopy, targetId, { listValue: rep.historyRows, rows: rep.rows }), V2);
  assert.equal(s2.historyIntegrity.get(targetId).whole, true);
  assert.equal(employerReservation(s2, s2.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-04T00:00:00Z' }).reserved, true);

  // 1b: unparseable old cell must NEVER end up free via did-not-apply or an ending
  const corruptSnap = editJobCell(snap, targetId, 'history', '{not-json');
  const sc = loadStore(corruptSnap, V2);
  const jc = sc.jobs.find((j) => j.jobId === targetId);
  const mc = buildHistoryMark(sc, jc, { now: '2026-12-03T10:00:00Z' });
  for (const outcome of ['notApplied', 'rejected']) {
    const res = planHistoryAnswer(sc, jc, { outcome, date: '', mark: mc }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(res.ok, false, `unparseable old cell must not be freed by ${outcome}`);
  }
  assert.equal(employerReservation(sc, sc.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-04T00:00:00Z' }).reserved, true);
});

test('finding 2: list-only retry of a repair refuses when new evidence arrived after the question mark', () => {
  const { snap, targetId } = cleanJobPair('Elm Co', 'elm-co', 852);
  const sInit = loadStore(snap, V2);
  const jInit = sInit.jobs.find((j) => j.jobId === targetId);
  const appDec1 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  // Blank list + confirmed Dec 1 application
  const beforeSnap = editJobCell(applyV2Parts(snap, targetId, { rows: [appDec1] }), targetId, 'historyRows', '');
  const sBefore = loadStore(beforeSnap, V2);
  const jBefore = sBefore.jobs.find((j) => j.jobId === targetId);
  const mark = buildHistoryMark(sBefore, jBefore, { now: '2026-12-03T10:00:00Z' });

  // Save ONLY the list of a Dec 3 "did not apply"
  const ans = planHistoryAnswer(sBefore, jBefore, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(ans.ok, true);
  const listOnlySnap = applyV2Parts(beforeSnap, targetId, { listValue: ans.historyRows });

  // Now save Dec 2 rejection evidence (updates list + appends rejection row)
  const sMid = loadStore(listOnlySnap, V2);
  const jMid = sMid.jobs.find((j) => j.jobId === targetId);
  const evPlan = planHistoryEvidence(sMid, jMid, [{ source: 'mail', date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed' }], { now: '2026-12-03T10:02:00Z' });
  assert.equal(evPlan.ok, true);
  const afterEvSnap = applyV2Parts(listOnlySnap, targetId, { listValue: evPlan.historyRows, rows: evPlan.rows });

  // Retrying the old mark MUST be refused!
  const sAfterEv = loadStore(afterEvSnap, V2);
  const jAfterEv = sAfterEv.jobs.find((j) => j.jobId === targetId);
  const retry = planHistoryAnswer(sAfterEv, jAfterEv, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:03:00Z' });
  assert.equal(retry.ok, false, 'stale repair mark must be refused after new evidence arrived');
  assert.equal(retry.code, 'STALE_MARK');
});

test('finding 3: loader holds the job if any row eventId does not match eventIdFor or replaces names a missing row', () => {
  const { snap, targetId, siblingId } = cleanJobPair('Pine Co', 'pine-co', 854);
  const sInit = loadStore(snap, V2);
  const jInit = sInit.jobs.find((j) => j.jobId === targetId);
  const rej = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
  const app = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail', replaces: [rej.eventId] });
  const goodSnap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [rej, app]), rows: [rej, app] });
  assert.equal(loadStore(goodSnap, V2).historyIntegrity.get(targetId).whole, true);

  // Tamper ONLY the last character of the replaced rejection's eventId!
  const lastHex = rej.eventId.at(-1);
  const altHex = lastHex === '0' ? '1' : '0';
  const tamperedId = `${rej.eventId.slice(0, -1)}${altHex}`;
  const tamperedSnap = cloneV2(goodSnap);
  const histVals = tamperedSnap.tabs.ApplicationHistory.pages[0].values;
  const idCol = histVals[0].indexOf('eventId');
  const rejRow = histVals.find((r, i) => i > 0 && r[idCol] === rej.eventId);
  rejRow[idCol] = tamperedId;

  const sTampered = loadStore(tamperedSnap, V2);
  const info = sTampered.historyIntegrity.get(targetId);
  assert.equal(info.whole, false, 'tampering last char of eventId must hold job');
  assert.equal(employerReservation(sTampered, sTampered.jobs.find((j) => j.jobId === siblingId), { now: NOW }).reserved, true);

  // Also: deleting the replaced row AND manually removing its token from historyRows still leaves dangling replaces -> must hold!
  const dangSnap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [app]), rows: [app] });
  const sDang = loadStore(dangSnap, V2);
  assert.equal(sDang.historyIntegrity.get(targetId).whole, false, 'dangling replaces must hold job even if list was edited');
  assert.equal(employerReservation(sDang, sDang.jobs.find((j) => j.jobId === siblingId), { now: NOW }).reserved, true);

  // One repair answer repairs BOTH the tampered-ID job and the dangling-replaces job!
  for (const broken of [tamperedSnap, dangSnap]) {
    const sb = loadStore(broken, V2);
    const jb = sb.jobs.find((j) => j.jobId === targetId);
    const m = buildHistoryMark(sb, jb, { now: '2026-12-03T10:00:00Z' });
    const rep = planHistoryAnswer(sb, jb, { outcome: 'applied', date: '', mark: m }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(rep.ok, true, rep.reason);
    const sFixed = loadStore(applyV2Parts(broken, targetId, { listValue: rep.historyRows, rows: rep.rows }), V2);
    assert.equal(sFixed.historyIntegrity.get(targetId).whole, true, 'one repair answer fixes tampered/dangling row');
    assert.equal(openHistory(sFixed.jobs.find((j) => j.jobId === targetId)), true);
  }
});

test('finding 4: later session never adds an unlisted row to historyRows; same-run repeat completes its own plan', () => {
  const { snap, targetId, siblingId } = cleanJobPair('Ash Co', 'ash-co', 856);
  const s0 = loadStore(snap, V2);
  const j0 = s0.jobs.find((j) => j.jobId === targetId);
  const entries = [
    { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
    { source: 'mail', date: '2026-11-30', outcome: 'rejected', confidence: 'confirmed' },
  ];
  const plan1 = planHistoryEvidence(s0, j0, entries, { now: '2026-12-23T10:00:00Z' });
  assert.equal(plan1.ok, true);
  const [appRow, rejRow] = plan1.rows;

  // Partial failure: ONLY the rejection row landed (no list update, no application row)!
  const partialSnap = applyV2Parts(snap, targetId, { rows: [rejRow] });
  const sPartial = loadStore(partialSnap, V2);
  const jPartial = sPartial.jobs.find((j) => j.jobId === targetId);
  assert.equal(sPartial.historyIntegrity.get(targetId).whole, false);

  // Later session (no `repeating` plan) finds ONLY the rejection -> MUST NOT add unlisted row to historyRows; job stays HELD!
  const later = planHistoryEvidence(sPartial, jPartial, [entries[1]], { now: '2026-12-24T10:00:00Z' });
  assert.equal(later.ok, true);
  assert.equal(later.jobUpdate, null, 'later session must not add unlisted row to historyRows');
  assert.equal(later.rows.length, 0);
  const sAfterLater = loadStore(applyV2Parts(partialSnap, targetId, { rows: later.rows }), V2);
  assert.equal(sAfterLater.historyIntegrity.get(targetId).whole, false, 'job stays held after later session');
  assert.equal(employerReservation(sAfterLater, sAfterLater.jobs.find((j) => j.jobId === siblingId), { now: NOW }).reserved, true);

  // Same run repeating `plan1` (different recordedAt) completes the missing application row AND list!
  const sameRun = planHistoryEvidence(sPartial, jPartial, entries, { now: '2026-12-23T10:05:00Z', repeating: plan1 });
  assert.equal(sameRun.ok, true, sameRun.reason);
  assert.equal(sameRun.rows.length, 1);
  assert.equal(sameRun.rows[0].eventId, appRow.eventId);
  assert.equal(sameRun.jobUpdate.historyRows, plan1.historyRows);
  const sComplete = loadStore(applyV2Parts(partialSnap, targetId, { listValue: sameRun.jobUpdate.historyRows, rows: sameRun.rows }), V2);
  assert.equal(sComplete.historyIntegrity.get(targetId).whole, true);
  assert.equal(openHistory(sComplete.jobs.find((j) => j.jobId === targetId)), true, 'Dec 1 application stays open over Nov 30 rejection');
});

test('finding 5: competing group on did-not-apply preserves the latest-dated certain application', () => {
  const { snap, targetId, siblingId } = cleanJobPair('Larch Co', 'larch-co', 858);
  const s0 = loadStore(snap, V2);
  const j0 = s0.jobs.find((j) => j.jobId === targetId);
  const eEnd = makeEventRow(j0, { position: 1, date: '2026-12-05', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
  const cDec1 = makeEventRow(j0, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'your answer', replaces: [eEnd.eventId] });
  const cDec3 = makeEventRow(j0, { position: 1, date: '2026-12-03', outcome: 'applied', confidence: 'confirmed', source: 'your answer', replaces: [eEnd.eventId] });
  const rejDec2 = makeEventRow(j0, { position: 2, date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });

  const forkSnap = applyV2Parts(snap, targetId, {
    listValue: formatHistoryRows('', [eEnd, cDec1, cDec3, rejDec2]),
    rows: [eEnd, cDec1, cDec3, rejDec2],
  });
  const sFork = loadStore(forkSnap, V2);
  const jFork = sFork.jobs.find((j) => j.jobId === targetId);
  assert.equal(sFork.historyIntegrity.get(targetId).competingGroups.length, 1);

  const mark = buildHistoryMark(sFork, jFork, { now: '2026-12-06T10:00:00Z' });
  const rep = planHistoryAnswer(sFork, jFork, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-06T10:01:00Z' });
  assert.equal(rep.ok, true, rep.reason);
  const sAfter = loadStore(applyV2Parts(forkSnap, targetId, { listValue: rep.historyRows, rows: rep.rows }), V2);
  const jAfter = sAfter.jobs.find((j) => j.jobId === targetId);
  assert.equal(sAfter.historyIntegrity.get(targetId).whole, true);
  assert.equal(openHistory(jAfter), true, 'Dec 3 confirmed application must beat Dec 1 and stay open over Dec 2 rejection');
  assert.equal(employerReservation(sAfter, sAfter.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-07T00:00:00Z' }).reserved, true);
});

test('finding 6: still-open repair over 1,300 endings splits replaces so every cell fits <= 50,000 chars and repairs within list limit', () => {
  const { snap, targetId, siblingId } = cleanJobPair('Sequoia Co', 'sequoia-co', 860);
  const s0 = loadStore(snap, V2);
  const j0 = s0.jobs.find((j) => j.jobId === targetId);
  const endings = [];
  for (let i = 1; i <= 1300; i += 1) {
    endings.push(makeEventRow(j0, { position: i, date: '2026-12-05', outcome: 'rejected', confidence: 'confirmed', source: `s-${i}` }));
  }
  // Make job not whole by leaving historyRows blank
  const bigSnap = editJobCell(applyV2Parts(snap, targetId, { rows: endings }), targetId, 'historyRows', '');
  const sBig = loadStore(bigSnap, V2);
  const jBig = sBig.jobs.find((j) => j.jobId === targetId);
  const mark = buildHistoryMark(sBig, jBig, { now: '2026-12-03T10:00:00Z' });

  const rep = planHistoryAnswer(sBig, jBig, { outcome: 'applied', date: '2026-12-03', mark }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(rep.ok, true, rep.reason);
  assert.ok(rep.rows.length >= 2, '1,300 replaced endings divided across >= 2 rows');
  assert.ok(rep.historyRows.length <= HISTORY_ROWS_MAX_CHARS);
  for (const r of rep.rows) {
    assert.ok(JSON.stringify(r.replaces).length <= 50000, `replaces cell length ${JSON.stringify(r.replaces).length} <= 50,000`);
  }
  const sAfter = loadStore(applyV2Parts(bigSnap, targetId, { listValue: rep.historyRows, rows: rep.rows }), V2);
  assert.equal(sAfter.historyIntegrity.get(targetId).whole, true);
  assert.equal(openHistory(sAfter.jobs.find((j) => j.jobId === targetId)), true);
  assert.equal(employerReservation(sAfter, sAfter.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-04T00:00:00Z' }).reserved, true);

  // At 1,998 endings (1,998 + 2 split rows = 2,000 > 1,999): truly cannot fit -> refused naming the job!
  const atLimitEndings = [...endings];
  for (let i = 1301; i <= 1998; i += 1) {
    atLimitEndings.push(makeEventRow(j0, { position: i, date: '2026-12-05', outcome: 'rejected', confidence: 'confirmed', source: `s-${i}` }));
  }
  const limitSnap = editJobCell(applyV2Parts(snap, targetId, { rows: atLimitEndings }), targetId, 'historyRows', '');
  const sLimit = loadStore(limitSnap, V2);
  const jLimit = sLimit.jobs.find((j) => j.jobId === targetId);
  const limMark = buildHistoryMark(sLimit, jLimit, { now: '2026-12-03T10:00:00Z' });
  const limRes = planHistoryAnswer(sLimit, jLimit, { outcome: 'applied', date: '2026-12-03', mark: limMark }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(limRes.ok, false);
  assert.equal(limRes.code, 'HISTORY_ROWS_LIMIT');
  assert.equal(limRes.jobId, targetId);
});

test('finding 7: new evidence never steals the position of a missing listed row so found-again evidence restores the original ID', () => {
  const { snap, targetId } = cleanJobPair('Rowan Co', 'rowan-co', 862);
  const s0 = loadStore(snap, V2);
  const j0 = s0.jobs.find((j) => j.jobId === targetId);
  const appEntry = { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' };
  const rejEntry = { source: 'mail', date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed' };

  // Step 1: list-only save for application at position 1
  const appPlan = planHistoryEvidence(s0, j0, [appEntry], { now: '2026-12-23T10:00:00Z' });
  const origAppRow = appPlan.rows[0];
  assert.equal(origAppRow.position, 1);
  const listOnlySnap = applyV2Parts(snap, targetId, { listValue: appPlan.historyRows });

  // Step 2: new rejection arrives -> must take position > 1 (not 1!)
  const s1 = loadStore(listOnlySnap, V2);
  const j1 = s1.jobs.find((j) => j.jobId === targetId);
  const rejPlan = planHistoryEvidence(s1, j1, [rejEntry], { now: '2026-12-23T11:00:00Z' });
  assert.equal(rejPlan.ok, true);
  assert.ok(rejPlan.rows[0].position > 1, `rejection took position ${rejPlan.rows[0].position}, expected > 1`);
  const afterRejSnap = applyV2Parts(listOnlySnap, targetId, { listValue: rejPlan.historyRows, rows: rejPlan.rows });
  assert.equal(loadStore(afterRejSnap, V2).historyIntegrity.get(targetId).whole, false, 'gap stays a gap');

  // Step 3: the same application is found again in a later session -> fills the gap at position 1 with the exact original ID!
  const s2 = loadStore(afterRejSnap, V2);
  const j2 = s2.jobs.find((j) => j.jobId === targetId);
  const fillPlan = planHistoryEvidence(s2, j2, [appEntry], { now: '2026-12-24T10:00:00Z' });
  assert.equal(fillPlan.ok, true);
  assert.equal(fillPlan.rows.length, 1);
  assert.equal(fillPlan.rows[0].eventId, origAppRow.eventId);
  assert.equal(fillPlan.rows[0].position, 1);
  assert.equal(fillPlan.jobUpdate, null);
  const sFinal = loadStore(applyV2Parts(afterRejSnap, targetId, { rows: fillPlan.rows }), V2);
  assert.equal(sFinal.historyIntegrity.get(targetId).whole, true);
});

test('finding 8: duplicate evidence entry twice in one batch makes one row in v2 matching v1', () => {
  const { snap, targetId } = cleanJobPair('Hazel Co', 'hazel-co', 864);
  const s2 = loadStore(snap, V2);
  const j2 = s2.jobs.find((j) => j.jobId === targetId);
  const dup = { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' };

  const s1 = loadStore(snapshot());
  const j1 = s1.jobs.find((j) => j.jobId === ids.job.F);
  const v1Res = planHistoryEvidence(s1, j1, [dup, dup], { now: NOW, version: 1 });
  const v2Res = planHistoryEvidence(s2, j2, [dup, dup], { now: NOW, version: 2 });
  assert.equal(v1Res.history.length, 1);
  assert.equal(v2Res.rows.length, 1, 'duplicate entry in one batch must produce one row in v2');
});

test('finding 9: legacy site warning (no historyWarning evidence) survives identical retry after denial removes blocker and moves updatedAt', () => {
  const legacySnap = snapshotV2((all) => {
    const appF = all.Applications.find((a) => a.jobId === ids.job.F);
    appF.state = 'parked';
    appF.blockers = ['history'];
    appF.updatedAt = '2026-12-22T17:00:00Z';
  });
  const s0 = loadStore(legacySnap, V2);
  const j0 = s0.jobs.find((j) => j.jobId === ids.job.F);
  const mark = buildHistoryMark(s0, j0, { now: '2026-12-23T10:00:00Z' });

  const deny = planHistoryAnswer(s0, j0, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-23T10:01:00Z' });
  assert.equal(deny.ok, true);
  assert.equal(deny.warningDenials.length, 1);

  // Apply denial: removes 'history' blocker AND moves updatedAt forward!
  const afterFull = applyV2Parts(legacySnap, ids.job.F, { warningUpdate: deny.warningDenials });
  const appVals = afterFull.tabs.Applications.pages[0].values;
  const h = appVals[0];
  const appRow = appVals.find((r, i) => i > 0 && r[h.indexOf('jobId')] === ids.job.F);
  appRow[h.indexOf('updatedAt')] = '2026-12-23T10:01:00Z';

  // Retry after full save must succeed cleanly (NOT STALE_MARK)!
  const sAfterFull = loadStore(afterFull, V2);
  const retryFull = planHistoryAnswer(sAfterFull, sAfterFull.jobs.find((j) => j.jobId === ids.job.F), { outcome: 'notApplied', date: '', mark }, { now: '2026-12-23T10:05:00Z' });
  assert.equal(retryFull.ok, true, `legacy warning full retry failed: ${retryFull.reason}`);
  assert.equal(retryFull.warningDenials.length, 0);

  // Retry after partial save (evidence updated + updatedAt moved, blocker NOT yet removed) must succeed and finish removing blocker!
  const afterPartial = cloneV2(afterFull);
  const pRow = afterPartial.tabs.Applications.pages[0].values.find((r, i) => i > 0 && r[h.indexOf('jobId')] === ids.job.F);
  pRow[h.indexOf('blockers')] = JSON.stringify(['history']);
  const sAfterPartial = loadStore(afterPartial, V2);
  const retryPartial = planHistoryAnswer(sAfterPartial, sAfterPartial.jobs.find((j) => j.jobId === ids.job.F), { outcome: 'notApplied', date: '', mark }, { now: '2026-12-23T10:06:00Z' });
  assert.equal(retryPartial.ok, true, `legacy warning partial retry failed: ${retryPartial.reason}`);
  assert.equal(retryPartial.warningDenials.length, 1);
  assert.deepEqual(retryPartial.warningDenials[0].blockers, []);
});

test('finding 10: cellUpdates refuses updating ApplicationHistory in place, and evidence/init refuse saving the integrity hold entry', () => {
  const headers = Object.keys(schema.tabsForVersion(2).ApplicationHistory.columns);
  const { snap, targetId } = cleanJobPair('Cedar2 Co', 'cedar2-co', 866);
  const s0 = loadStore(snap, V2);
  const j0 = s0.jobs.find((j) => j.jobId === targetId);
  const ev = makeEventRow(j0, { position: 1, outcome: 'applied', confidence: 'confirmed' });
  const table = parseTable('ApplicationHistory', [headers, encodeRecord('ApplicationHistory', ev, headers, { version: 2 })], { version: 2 });
  assert.throws(() => cellUpdates('ApplicationHistory', table, ev.eventId, { outcome: 'rejected' }, { version: 2 }), (e) => e.code === 'IMMUTABLE');

  // Integrity hold entry from a not-whole job cannot be saved as evidence (known by its marker only)
  const broken = loadStore(editJobCell(snap, targetId, 'historyRows', ''), V2);
  const holdEntry = broken.jobs.find((j) => j.jobId === targetId).history[0];
  assert.equal(holdEntry._integrityHold, true);
  const resEv = planHistoryEvidence(s0, j0, [holdEntry], { now: NOW });
  assert.equal(resEv.ok, false, 'integrity hold entry must be refused by planHistoryEvidence');
  const resInit = planNewJobHistory(j0, [holdEntry], { now: NOW, version: 2 });
  assert.equal(resInit.ok, false, 'integrity hold entry must be refused by planNewJobHistory');
});

test('finding 11: planHistoryChange with kind init uses the store schema version', () => {
  const s2 = loadStore(snapshotV2(), V2);
  const newJob = { jobId: ids.make(868), postingId: 'N-868', url: 'https://n868.example.test', aliases: [] };
  const res = planHistoryChange(s2, newJob, { kind: 'init', entries: [{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }] }, { now: NOW });
  assert.equal(res.ok, true);
  assert.equal(res.version, 2, 'planHistoryChange init must inherit store version 2');
  assert.equal(res.rows.length, 1);
  assert.ok(typeof res.historyRows === 'string' && res.historyRows.length === 37);
});

test('finding 12: version 1 Sheet with a chart tab named ApplicationHistory is accepted by wholeAnswer', () => {
  const me = 'person@example.test';
  const connector = createClaudeConnector({ address: me });
  const all = records();
  const tabs = schema.TAB_NAMES.map((title, i) => ({
    sheetId: i + 1, title, rowCount: 1000, rows: sheetValues(title, all[title] ?? []),
  }));
  const sheet = connector.add(me, 'Tapjob - v1 chart', { tabs });
  const raw = JSON.parse(connector.call('get_spreadsheet', { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS }));
  // Add a chart sheet (no gridProperties.rowCount) named ApplicationHistory on a version 1 Sheet
  raw.content.sheets.push({ properties: { title: 'ApplicationHistory', sheetId: 99 } });
  const parsed = wholeAnswer(JSON.stringify(raw));
  assert.ok(parsed !== null, 'version 1 Sheet with chart named ApplicationHistory must not fail wholeAnswer');
  assert.equal(parsed.some((t) => t.title === 'ApplicationHistory'), false);
});

test('finding 13: replacement-only partial save refuses a different answer date', () => {
  const { snap, targetId } = cleanJobPair('Maple2 Co', 'maple2-co', 870);
  const sInit = loadStore(snap, V2);
  const jInit = sInit.jobs.find((j) => j.jobId === targetId);
  const e1 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
  const baseSnap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e1]), rows: [e1] });
  const sBase = loadStore(baseSnap, V2);
  const jBase = sBase.jobs.find((j) => j.jobId === targetId);
  const mark = buildHistoryMark(sBase, jBase, { now: '2026-12-03T10:00:00Z' });
  const ans = planHistoryAnswer(sBase, jBase, { outcome: 'rejected', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(ans.ok, true);
  assert.equal(ans.rows.length, 2); // replacement row + standalone row

  // Only the replacement row landed (neither list nor standalone row)
  const replOnlySnap = applyV2Parts(baseSnap, targetId, { rows: [ans.rows[0]] });
  const sRepl = loadStore(replOnlySnap, V2);
  const jRepl = sRepl.jobs.find((j) => j.jobId === targetId);
  const diffDate = planHistoryAnswer(sRepl, jRepl, { outcome: 'rejected', date: '2026-12-02', mark }, { now: '2026-12-03T10:02:00Z' });
  assert.equal(diffDate.ok, false, 'replacement-only partial save must refuse a different answer date');
  assert.equal(diffDate.code, 'STALE_MARK');
});

function canonicalJobRows(store, jobId) {
  return (store.historyIntegrity.get(jobId)?.rows ?? [])
    .map(({ recordedAt, ...rest }) => rest)
    .sort((a, b) => a.eventId.localeCompare(b.eventId));
}

function canonicalAppEvidence(evidence) {
  return evidence.map((e) => (e.kind === 'historyDenied' ? { ...e, at: '<at>' } : e));
}

function assertTargetCellsEqual(actualStore, expectedStore, jobId, label) {
  const actualJob = actualStore.jobs.find((j) => j.jobId === jobId);
  const expectedJob = expectedStore.jobs.find((j) => j.jobId === jobId);
  assert.equal(actualJob.historyRows, expectedJob.historyRows, `${label}: exact historyRows`);
  assert.deepEqual(canonicalJobRows(actualStore, jobId), canonicalJobRows(expectedStore, jobId), `${label}: exact ApplicationHistory rows`);
  const actualApps = actualStore.applications.filter((a) => a.jobId === jobId).sort((a, b) => a.applicationId.localeCompare(b.applicationId));
  const expectedApps = expectedStore.applications.filter((a) => a.jobId === jobId).sort((a, b) => a.applicationId.localeCompare(b.applicationId));
  assert.equal(actualApps.length, expectedApps.length, `${label}: app count`);
  for (let i = 0; i < actualApps.length; i += 1) {
    assert.deepEqual(actualApps[i].blockers, expectedApps[i].blockers, `${label}: exact blockers for ${actualApps[i].applicationId}`);
    assert.deepEqual(canonicalAppEvidence(actualApps[i].evidence), canonicalAppEvidence(expectedApps[i].evidence), `${label}: exact evidence/denials for ${actualApps[i].applicationId}`);
    const denyMarks = actualApps[i].evidence.filter((e) => e.kind === 'historyDenied').map((e) => e.mark);
    assert.equal(denyMarks.length, new Set(denyMarks).size, `${label}: no duplicate denials for ${actualApps[i].applicationId}`);
  }
}

function applyPlanSave(snap, jobId, plan) {
  const evUpdates = (plan.warningDenials ?? []).filter((d) => d.writeEvidence !== false);
  const blkUpdates = (plan.warningDenials ?? []).filter((d) => d.writeBlocker !== false);
  return applyV2Parts(snap, jobId, {
    ...(plan.jobUpdate && { listValue: plan.jobUpdate.historyRows }),
    rows: plan.rows ?? [],
    ...(evUpdates.length && { warningEvidence: evUpdates }),
    ...(blkUpdates.length && { warningBlocker: blkUpdates }),
  });
}

// Helper for the full 8-scenario subset + follow-up matrix (Finding 13, Round 2 Item 15, Round 3 TESTS).
// Lets every cell land separately (list, each row, warningEvidence, warningBlocker, coverage),
// compares every target cell on repeat (list, rows, denials with no duplicates, blockers),
// tampers every rule-read column including replaces and eventId, uses real earlier list/rows/JSON
// for late older saves, counts every check with zero silent skips, and returns the exact counts.
function verifySubsetMatrix({
  name, baseSnap, targetId, siblingId, parts, isEvidence = false,
  plan, entries, mark, outcome, date = '', altOutcome, altDate,
  expectedAfterWhole = true, earlierList, earlierRow, earlierJson,
}) {
  const beforeStore = loadStore(baseSnap, V2);
  const beforeJob = beforeStore.jobs.find((j) => j.jobId === targetId);
  const beforeFree = !employerReservation(beforeStore, beforeStore.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved;
  const beforeWhole = beforeStore.historyIntegrity.get(targetId).whole;
  const beforeRowIds = beforeStore.historyIntegrity.get(targetId).rows.map((r) => r.eventId).sort().join(',');
  const beforeListVal = beforeJob.historyRows;

  const realEarlierJson = earlierJson ?? JSON.stringify([{ source: 'earlier-v1', date: '2026-11-01', outcome: 'applied', confidence: 'confirmed' }]);
  const realEarlierRow = earlierRow ?? makeEventRow(beforeJob, { position: 98, date: '2026-11-02', outcome: 'applied', confidence: 'confirmed', source: 'earlier-v2' });
  const realEarlierList = earlierList ?? formatHistoryRows('', [realEarlierRow]);

  const applyMask = (mask) => {
    let listValue;
    const rows = [];
    const warningEvidence = [];
    const warningBlocker = [];
    let coverage;
    for (let bit = 0; bit < parts.length; bit += 1) {
      if (!(mask & (1 << bit))) continue;
      const p = parts[bit];
      if (p.kind === 'list') listValue = p.value;
      else if (p.kind === 'row') rows.push(p.row);
      else if (p.kind === 'warningEvidence') warningEvidence.push(...p.denials);
      else if (p.kind === 'warningBlocker') warningBlocker.push(...p.denials);
      else if (p.kind === 'coverage') coverage = p.value;
    }
    return applyV2Parts(baseSnap, targetId, {
      listValue,
      rows,
      ...(warningEvidence.length && { warningEvidence }),
      ...(warningBlocker.length && { warningBlocker }),
      coverage,
    });
  };

  const fullMask = (1 << parts.length) - 1;
  const afterSnap = applyMask(fullMask);
  const afterStore = loadStore(afterSnap, V2);
  assert.equal(afterStore.historyIntegrity.get(targetId).whole, expectedAfterWhole, `${name}: full save whole=${expectedAfterWhole}`);
  const afterFree = !employerReservation(afterStore, afterStore.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved;
  const afterHistory = afterStore.jobs.find((j) => j.jobId === targetId).history;
  const afterRowIds = afterStore.historyIntegrity.get(targetId).rows.map((r) => r.eventId).sort().join(',');
  const mayBeFree = beforeFree || afterFree;

  const jobRowIndices = (snap) => {
    const vals = snap.tabs.ApplicationHistory.pages[0].values;
    const jCol = vals[0].indexOf('jobId');
    const out = [];
    for (let i = 1; i < vals.length; i += 1) if (vals[i][jCol] === targetId) out.push(i);
    return out;
  };

  const retryOf = (snap, nowStr, opts = {}) => {
    const st = loadStore(snap, V2);
    const jb = st.jobs.find((j) => j.jobId === targetId);
    if (isEvidence) return planHistoryEvidence(st, jb, entries, { now: nowStr, ...opts });
    return planHistoryAnswer(st, jb, { outcome, date, mark }, { now: nowStr });
  };

  const mutateColumn = (row, header, colName) => {
    const idx = header.indexOf(colName);
    if (colName === 'position') row[idx] = Number(row[idx]) + 77;
    else if (colName === 'date') row[idx] = row[idx] === '2026-01-01' ? '2026-01-02' : '2026-01-01';
    else if (colName === 'outcome') row[idx] = row[idx] === 'withdrawn' ? 'closed' : 'withdrawn';
    else if (colName === 'confidence') row[idx] = row[idx] === 'confirmed' ? 'ambiguous' : 'confirmed';
    else if (colName === 'source') row[idx] = `${row[idx]}-edited`;
    else if (colName === 'role') row[idx] = `${row[idx]}-edited`;
    else if (colName === 'replaces') {
      const cur = row[idx] ? JSON.parse(row[idx]) : [];
      row[idx] = JSON.stringify([...cur, ids.make(999)]);
    } else if (colName === 'answerTo') row[idx] = `${row[idx]}-edited`;
    else if (colName === 'eventId') {
      const cur = row[idx];
      row[idx] = `${cur.slice(0, -1)}${cur.at(-1) === '0' ? '1' : '0'}`;
    }
  };
  const RULE_COLUMNS = ['position', 'date', 'outcome', 'confidence', 'source', 'role', 'replaces', 'answerTo', 'eventId'];

  const counts = {
    subsets: 0,
    repeatCellChecks: 0,
    altOutcomeAccepted: 0,
    altOutcomeRefused: 0,
    altDateAccepted: 0,
    altDateRefused: 0,
    blockerOnlyMasks: 0,
  };

  for (let mask = 0; mask <= fullMask; mask += 1) {
    counts.subsets += 1;
    const subSnap = applyMask(mask);
    const subStore = loadStore(subSnap, V2);
    const subJob = subStore.jobs.find((j) => j.jobId === targetId);
    const subWhole = subStore.historyIntegrity.get(targetId).whole;
    const subRowIds = subStore.historyIntegrity.get(targetId).rows.map((r) => r.eventId).sort().join(',');
    const subFree = !employerReservation(subStore, subStore.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved;

    const exactBefore = mask === 0 && beforeWhole;
    const exactAfter = mask === fullMask && expectedAfterWhole;
    const historyBits = parts.map((p, bit) => (p.kind === 'list' || p.kind === 'row' ? bit : -1)).filter((b) => b >= 0);
    const historySet = historyBits.filter((b) => Boolean(mask & (1 << b))).length;
    const partialHistory = historySet > 0 && historySet < historyBits.length;
    if (!exactBefore && !exactAfter && subRowIds !== beforeRowIds && subRowIds !== afterRowIds) {
      assert.equal(subWhole, false, `${name} mask=${mask}: intermediate state must be held`);
    }
    if (partialHistory) {
      assert.equal(subWhole, false, `${name} mask=${mask}: partial history/list state must be held`);
    }
    if (!mayBeFree) {
      assert.equal(subFree, false, `${name} mask=${mask}: employer must not become free`);
    }

    // Follow-up A: Repeat in the same run (different recordedAt, next day) -> exact target cells (list, rows, denials, blockers)
    const rep = retryOf(subSnap, '2026-12-04T15:00:00Z', isEvidence ? { repeating: plan } : {});
    assert.equal(rep.ok, true, `${name} mask=${mask} same-run repeat: ${rep.reason}`);
    const evLandedAppIds = new Set();
    const blkLandedAppIds = new Set();
    for (let bit = 0; bit < parts.length; bit += 1) {
      if (!(mask & (1 << bit))) continue;
      if (parts[bit].kind === 'warningEvidence') for (const d of parts[bit].denials) evLandedAppIds.add(d.applicationId);
      if (parts[bit].kind === 'warningBlocker') for (const d of parts[bit].denials) blkLandedAppIds.add(d.applicationId);
    }
    for (const d of (rep.warningDenials ?? [])) {
      if (evLandedAppIds.has(d.applicationId) && !blkLandedAppIds.has(d.applicationId)) {
        assert.equal(d.writeEvidence, false, `${name} mask=${mask}: when only blocker left, never write second denial`);
        assert.equal(d.writeBlocker, true, `${name} mask=${mask}: when only blocker left, write blocker`);
        assert.equal(d.entry, undefined, `${name} mask=${mask}: when only blocker left, emit no new denial entry`);
      }
    }
    const recSnap = applyPlanSave(subSnap, targetId, rep);
    const recStore = loadStore(recSnap, V2);
    assert.equal(recStore.historyIntegrity.get(targetId).whole, expectedAfterWhole, `${name} mask=${mask} recovered whole=${expectedAfterWhole}`);
    assert.deepEqual(recStore.jobs.find((j) => j.jobId === targetId).history, afterHistory, `${name} mask=${mask} recovered history`);
    assertTargetCellsEqual(recStore, afterStore, targetId, `${name} mask=${mask} repeat`);
    if (!isEvidence) {
      const idemp = retryOf(recSnap, '2026-12-04T15:05:00Z');
      assert.equal(idemp.ok, true, `${name} mask=${mask} idempotent repeat`);
      assert.equal(idemp.rows.length, 0);
      assert.equal(idemp.jobUpdate, null);
      assert.equal(idemp.warningDenials.length, 0);
    }
    counts.repeatCellChecks += 1;

    // Follow-up A2 (evidence): later-session repeat (no `repeating`)
    if (isEvidence && expectedAfterWhole) {
      const later = retryOf(subSnap, '2026-12-04T15:00:00Z');
      assert.equal(later.ok, true, `${name} mask=${mask} later-session`);
      const hasListPart = parts.some((p) => p.kind === 'list');
      const hasList = parts.some((p, bit) => p.kind === 'list' && Boolean(mask & (1 << bit)));
      const hasRow = parts.some((p, bit) => p.kind === 'row' && Boolean(mask & (1 << bit)));
      const laterSnap = applyV2Parts(subSnap, targetId, {
        ...(later.jobUpdate && { listValue: later.jobUpdate.historyRows }),
        rows: later.rows,
      });
      const laterStore = loadStore(laterSnap, V2);
      if (!hasListPart || hasList || !hasRow) {
        assert.equal(laterStore.historyIntegrity.get(targetId).whole, true, `${name} mask=${mask} later-session completes`);
        assertTargetCellsEqual(laterStore, afterStore, targetId, `${name} mask=${mask} later-session`);
      } else {
        assert.equal(laterStore.historyIntegrity.get(targetId).whole, false, `${name} mask=${mask} later-session keeps unlisted held`);
      }
    }

    // Follow-up B: Delete EACH row belonging to targetId -> held unless exact before (or deleting the lone unlisted extra row restores the clean prior listed state), base-row repeat refused!
    const beforeInfo = beforeStore.historyIntegrity.get(targetId);
    const beforeListedIds = [...beforeInfo.listedRowSet].map((r) => r.eventId).sort().join(',');
    const beforeExtraIds = new Set(beforeInfo.extraRows.map((r) => r.eventId));
    const indices = jobRowIndices(subSnap);
    for (const rowIdx of indices) {
      const vals = subSnap.tabs.ApplicationHistory.pages[0].values;
      const ansCol = vals[0].indexOf('answerTo');
      const idCol = vals[0].indexOf('eventId');
      const deletedId = vals[rowIdx][idCol];
      const delSnap = cloneV2(subSnap);
      delSnap.tabs.ApplicationHistory.pages[0].values.splice(rowIdx, 1);
      const delStore = loadStore(delSnap, V2);
      const delJob = delStore.jobs.find((j) => j.jobId === targetId);
      const delRowIds = delStore.historyIntegrity.get(targetId).rows.map((r) => r.eventId).sort().join(',');
      const delWhole = delStore.historyIntegrity.get(targetId).whole;
      const delFree = !employerReservation(delStore, delStore.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved;
      const restoredExactBefore = beforeWhole && delRowIds === beforeRowIds && delJob.historyRows === beforeListVal;
      const restoredPriorListed = !beforeWhole && beforeExtraIds.has(deletedId) && delRowIds === beforeListedIds && delJob.historyRows === beforeListVal;
      if (!restoredExactBefore && !restoredPriorListed) {
        assert.equal(delWhole, false, `${name} mask=${mask} del row ${rowIdx} held`);
        assert.equal(delFree, false, `${name} mask=${mask} del row ${rowIdx} employer held`);
      } else if (restoredExactBefore) {
        assert.equal(delFree, beforeFree, `${name} mask=${mask} del row ${rowIdx} matches exact before state`);
      }
      const isPlannedRow = isEvidence
        ? plan.rows.some((r) => r.eventId === deletedId)
        : Boolean(mark && (vals[rowIdx][ansCol] === mark || vals[rowIdx][ansCol].startsWith(`${mark}|`)));
      if (!isPlannedRow) {
        const delRetry = retryOf(delSnap, '2026-12-04T15:00:00Z', isEvidence ? { repeating: plan } : {});
        assert.equal(delRetry.ok, false, `${name} mask=${mask} del base row ${rowIdx} must refuse retry`);
      }
    }

    // Follow-up C: Change EACH rule-read column (including replaces & eventId) of EACH row belonging to targetId!
    for (const rowIdx of indices) {
      for (const colName of RULE_COLUMNS) {
        const chgSnap = cloneV2(subSnap);
        const vals = chgSnap.tabs.ApplicationHistory.pages[0].values;
        mutateColumn(vals[rowIdx], vals[0], colName);
        const chgStore = loadStore(chgSnap, V2);
        assert.equal(chgStore.historyIntegrity.get(targetId).whole, false, `${name} mask=${mask} chg row ${rowIdx} col=${colName} held`);
        assert.equal(employerReservation(chgStore, chgStore.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, true, `${name} mask=${mask} chg row ${rowIdx} col=${colName} employer held`);
        const chgRetry = retryOf(chgSnap, '2026-12-04T15:00:00Z', isEvidence ? { repeating: plan } : {});
        assert.equal(chgRetry.ok, false, `${name} mask=${mask} chg row ${rowIdx} col=${colName} must refuse retry`);
      }
    }

    // Follow-up D: Late older saves using REAL earlier JSON, REAL earlier list, and REAL earlier event row
    const lateJson = editJobCell(subSnap, targetId, 'history', realEarlierJson);
    const sLateJson = loadStore(lateJson, V2);
    assert.equal(sLateJson.historyIntegrity.get(targetId).whole, false, `${name} mask=${mask} late JSON held`);
    assert.equal(employerReservation(sLateJson, sLateJson.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, true);
    assert.equal(retryOf(lateJson, '2026-12-04T15:00:00Z', isEvidence ? { repeating: plan } : {}).ok, false, `${name} mask=${mask} late JSON refuses retry`);

    const lateList = editJobCell(subSnap, targetId, 'historyRows', realEarlierList);
    const sLateList = loadStore(lateList, V2);
    assert.equal(sLateList.historyIntegrity.get(targetId).whole, false, `${name} mask=${mask} late list held`);
    assert.equal(employerReservation(sLateList, sLateList.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, true);
    assert.equal(retryOf(lateList, '2026-12-04T15:00:00Z', isEvidence ? { repeating: plan } : {}).ok, false, `${name} mask=${mask} late list refuses retry`);

    const lateEvSnap = applyV2Parts(subSnap, targetId, { rows: [realEarlierRow] });
    const sLateEv = loadStore(lateEvSnap, V2);
    assert.equal(sLateEv.historyIntegrity.get(targetId).whole, false, `${name} mask=${mask} late event held`);
    assert.equal(employerReservation(sLateEv, sLateEv.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, true);
    assert.equal(retryOf(lateEvSnap, '2026-12-04T15:00:00Z', isEvidence ? { repeating: plan } : {}).ok, false, `${name} mask=${mask} late event refuses retry`);

    // Follow-up E (answers): second answer with another outcome AND another date — zero silent skips!
    if (!isEvidence) {
      const anyNonCoverage = parts.some((p, bit) => p.kind !== 'coverage' && Boolean(mask & (1 << bit)));
      const anyDateBearing = parts.some((p, bit) => (p.kind === 'list' || p.kind === 'row' || p.kind === 'warningEvidence') && Boolean(mask & (1 << bit)));
      const rAltOut = planHistoryAnswer(subStore, subJob, { outcome: altOutcome, date, mark }, { now: '2026-12-03T12:10:00Z' });
      const rAltDate = planHistoryAnswer(subStore, subJob, { outcome, date: altDate, mark }, { now: '2026-12-03T12:10:00Z' });
      if (!anyNonCoverage) {
        assert.equal(rAltOut.ok, true, `${name} mask=${mask} alt outcome before any part lands is valid`);
        assert.equal(rAltDate.ok, true, `${name} mask=${mask} alt date before any part lands is valid`);
        counts.altOutcomeAccepted += 1;
        counts.altDateAccepted += 1;
      } else {
        assert.equal(rAltOut.ok, false, `${name} mask=${mask} alt outcome refused once part landed`);
        counts.altOutcomeRefused += 1;
        if (anyDateBearing) {
          assert.equal(rAltDate.ok, false, `${name} mask=${mask} alt date refused once list/row/denial part landed`);
          counts.altDateRefused += 1;
        } else {
          // Only `warningBlocker` (`blockers: []`) landed: blockers carries no date bits,
          // while altOutcome was already refused above.
          counts.blockerOnlyMasks += 1;
        }
      }
    }
  }
  return counts;
}

test('full Verify subset and follow-up matrix across all 8 save kinds', () => {
  // 1. Evidence save (with coverage cell landing independently too)
  {
    const { snap, targetId, siblingId } = cleanJobPair('M1 Corp', 'm1-corp', 910);
    const sInit = loadStore(snap, V2);
    const jInit = sInit.jobs.find((j) => j.jobId === targetId);
    const e0 = makeEventRow(jInit, { position: 1, date: '2026-11-15', outcome: 'rejected', confidence: 'confirmed', source: 'inventory' });
    const baseSnap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e0]), rows: [e0] });
    const s0 = loadStore(baseSnap, V2);
    const entries = [
      { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
      { source: 'mail', date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed' },
    ];
    const plan = planHistoryEvidence(s0, s0.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-03T10:00:00Z' });
    const c = verifySubsetMatrix({
      name: '1:evidence', baseSnap, targetId, siblingId, isEvidence: true, plan, entries,
      earlierList: oldHistoryDigest(''),
      parts: [
        { kind: 'list', value: plan.historyRows },
        { kind: 'row', row: plan.rows[0] },
        { kind: 'row', row: plan.rows[1] },
        { kind: 'coverage', value: { confirmed: true, gaps: [] } },
      ],
    });
    assert.deepEqual(c, { subsets: 16, repeatCellChecks: 16, altOutcomeAccepted: 0, altOutcomeRefused: 0, altDateAccepted: 0, altDateRefused: 0, blockerOnlyMasks: 0 });
  }

  // 2. Ordinary answer
  {
    const { snap, targetId, siblingId } = cleanJobPair('M2 Corp', 'm2-corp', 912);
    const sInit = loadStore(snap, V2);
    const jInit = sInit.jobs.find((j) => j.jobId === targetId);
    const e1 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const e2 = makeEventRow(jInit, { position: 2, date: '2026-12-02', outcome: 'applied', confidence: 'ambiguous', source: 'mail' });
    const earlierList = formatHistoryRows('', [e1]);
    const baseSnap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e1, e2]), rows: [e1, e2] });
    const s0 = loadStore(baseSnap, V2);
    const j0 = s0.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(s0, j0, { now: '2026-12-03T10:00:00Z' });
    const plan = planHistoryAnswer(s0, j0, { outcome: 'rejected', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
    const c = verifySubsetMatrix({
      name: '2:ordinary-answer', baseSnap, targetId, siblingId, plan, mark, earlierList,
      outcome: 'rejected', date: '', altOutcome: 'applied', altDate: '2026-12-02',
      parts: [{ kind: 'list', value: plan.historyRows }, ...plan.rows.map((row) => ({ kind: 'row', row }))],
    });
    assert.deepEqual(c, { subsets: 16, repeatCellChecks: 16, altOutcomeAccepted: 1, altOutcomeRefused: 15, altDateAccepted: 1, altDateRefused: 15, blockerOnlyMasks: 0 });
  }

  // 3. Competing "still open" repair
  {
    const { snap, targetId, siblingId } = cleanJobPair('M3 Corp', 'm3-corp', 914);
    const sInit = loadStore(snap, V2);
    const jInit = sInit.jobs.find((j) => j.jobId === targetId);
    const e0 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const c1 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail', replaces: [e0.eventId] });
    const c2 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', source: 'mail', replaces: [e0.eventId] });
    const endLater = makeEventRow(jInit, { position: 2, date: '2026-12-04', outcome: 'closed', confidence: 'confirmed', source: 'mail' });
    const earlierList = formatHistoryRows('', [e0]);
    const baseSnap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e0, c1, c2, endLater]), rows: [e0, c1, c2, endLater] });
    const s0 = loadStore(baseSnap, V2);
    const j0 = s0.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(s0, j0, { now: '2026-12-03T10:00:00Z' });
    const plan = planHistoryAnswer(s0, j0, { outcome: 'applied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
    const c = verifySubsetMatrix({
      name: '3:competing-still-open', baseSnap, targetId, siblingId, plan, mark, earlierList,
      outcome: 'applied', date: '', altOutcome: 'rejected', altDate: '2026-12-02',
      parts: [{ kind: 'list', value: plan.historyRows }, ...plan.rows.map((row) => ({ kind: 'row', row }))],
    });
    assert.deepEqual(c, { subsets: 8, repeatCellChecks: 8, altOutcomeAccepted: 1, altOutcomeRefused: 7, altDateAccepted: 1, altDateRefused: 7, blockerOnlyMasks: 0 });
  }

  // 4. Repair after copying late entries from old cell
  {
    const { snap, targetId, siblingId } = cleanJobPair('M4 Corp', 'm4-corp', 916);
    const sInit = loadStore(snap, V2);
    const jInit = sInit.jobs.find((j) => j.jobId === targetId);
    const e1 = makeEventRow(jInit, { position: 1, date: '2026-11-20', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const oldBefore = JSON.stringify([{ source: 'mail', date: '2026-11-20', outcome: 'uncertain', confidence: 'ambiguous' }]);
    const oldAfter = JSON.stringify([
      { source: 'mail', date: '2026-11-20', outcome: 'uncertain', confidence: 'ambiguous' },
      { source: 'late-v1', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
    ]);
    const earlierList = formatHistoryRows(oldBefore, [e1]);
    const sPre = editJobCell(applyV2Parts(snap, targetId, { listValue: earlierList, rows: [e1] }), targetId, 'history', oldAfter);
    const copy = planOldCellCopy(loadStore(sPre, V2), loadStore(sPre, V2).jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T09:50:00Z' });
    assert.equal(copy.ok, true);
    const baseSnap = applyV2Parts(sPre, targetId, { listValue: copy.historyRows, rows: copy.rows });
    const s0 = loadStore(baseSnap, V2);
    const j0 = s0.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(s0, j0, { now: '2026-12-03T10:00:00Z' });
    const plan = planHistoryAnswer(s0, j0, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
    const c = verifySubsetMatrix({
      name: '4:repair-after-old-cell-copy', baseSnap, targetId, siblingId, plan, mark,
      earlierList, earlierJson: JSON.stringify([]),
      outcome: 'notApplied', date: '', altOutcome: 'rejected', altDate: '2026-12-02',
      parts: [{ kind: 'list', value: plan.historyRows }, ...plan.rows.map((row) => ({ kind: 'row', row }))],
    });
    assert.deepEqual(c, { subsets: 8, repeatCellChecks: 8, altOutcomeAccepted: 1, altOutcomeRefused: 7, altDateAccepted: 1, altDateRefused: 7, blockerOnlyMasks: 0 });
  }

  // 5. "Did not apply" with a site warning — warningEvidence, warningBlocker, and coverage each land separately!
  {
    const { snap, targetId, siblingId } = cleanJobPair('M5 Corp', 'm5-corp', 918);
    const withApp = cloneV2(snap);
    const sInit = loadStore(withApp, V2);
    const jInit = sInit.jobs.find((j) => j.jobId === targetId);
    const e1 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const appRow = encodeRecord('Applications', {
      applicationId: ids.make(919), jobId: targetId, batchId: ids.batch, runId: null, attemptId: null,
      channel: 'web', destination: jInit.url, state: 'parked', blockers: ['history'], answerIds: [],
      nextAction: 'confirm', referencesUsed: [], proofDevice: null, proofPath: '', letterPath: '',
      attemptedAt: null, mailDay: null, replyState: '', updatedAt: '2026-12-02T10:00:00Z',
      evidence: [{ at: '2026-12-02T10:00:00Z', kind: 'historyWarning', detail: 'site warning' }],
    }, withApp.tabs.Applications.pages[0].values[0], { version: 2 });
    withApp.tabs.Applications.pages[0].values.push(appRow);
    const baseSnap = applyV2Parts(withApp, targetId, { listValue: formatHistoryRows('', [e1]), rows: [e1] });
    const s0 = loadStore(baseSnap, V2);
    const j0 = s0.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(s0, j0, { now: '2026-12-03T10:00:00Z' });
    const plan = planHistoryAnswer(s0, j0, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(plan.warningDenials.length, 1);
    const c = verifySubsetMatrix({
      name: '5:did-not-apply-with-warning', baseSnap, targetId, siblingId, plan, mark,
      earlierList: oldHistoryDigest(''),
      outcome: 'notApplied', date: '', altOutcome: 'applied', altDate: '2026-12-02',
      parts: [
        { kind: 'list', value: plan.historyRows },
        ...plan.rows.map((row) => ({ kind: 'row', row })),
        { kind: 'warningEvidence', denials: plan.warningDenials },
        { kind: 'warningBlocker', denials: plan.warningDenials },
        { kind: 'coverage', value: { confirmed: true, gaps: [] } },
      ],
    });
    // 32 subsets: 2 have 0 job/warning parts (mask 0 & coverage-only), 28 have list/row/warningEvidence (refuse both altOutcome & altDate),
    // 2 have warningBlocker only (with/without coverage: refuse altOutcome; blockers: [] holds no date).
    assert.deepEqual(c, { subsets: 32, repeatCellChecks: 32, altOutcomeAccepted: 2, altOutcomeRefused: 30, altDateAccepted: 2, altDateRefused: 28, blockerOnlyMasks: 2 });
  }

  // 6. `notKept` repair (lost replacement of a migrated `notKept` row)
  {
    const { snap, targetId, siblingId } = cleanJobPair('M6 Corp', 'm6-corp', 920);
    const sInit = loadStore(snap, V2);
    const jInit = sInit.jobs.find((j) => j.jobId === targetId);
    const oldNk = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: NOT_KEPT, source: 'mail' });
    const lostRepl = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', source: 'mail', replaces: [oldNk.eventId] });
    const earlierList = oldHistoryDigest('');
    const baseSnap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [oldNk, lostRepl]), rows: [oldNk] });
    const s0 = loadStore(baseSnap, V2);
    const j0 = s0.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(s0, j0, { now: '2026-12-03T10:00:00Z' });
    const plan = planHistoryAnswer(s0, j0, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
    const c = verifySubsetMatrix({
      name: '6:notKept-repair', baseSnap, targetId, siblingId, plan, mark, earlierList,
      outcome: 'notApplied', date: '', altOutcome: 'applied', altDate: '2026-12-02',
      parts: [{ kind: 'list', value: plan.historyRows }, ...plan.rows.map((row) => ({ kind: 'row', row }))],
    });
    assert.deepEqual(c, { subsets: 8, repeatCellChecks: 8, altOutcomeAccepted: 1, altOutcomeRefused: 7, altDateAccepted: 1, altDateRefused: 7, blockerOnlyMasks: 0 });
  }

  // 7. Edited row found again (Item 15 & Item 6): goes to new position, stays held on every subset, no DUPLICATE_ID
  {
    const { snap, targetId, siblingId } = cleanJobPair('M7 Corp', 'm7-corp', 922);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const orig = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const baseSnap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [orig]), rows: [orig] });
    const ah = baseSnap.tabs.ApplicationHistory.pages[0].values;
    ah.at(-1)[ah[0].indexOf('outcome')] = 'rejected';
    const s0 = loadStore(baseSnap, V2);
    const entries = [{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }];
    const plan = planHistoryEvidence(s0, s0.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-03T10:00:00Z' });
    assert.equal(plan.ok, true);
    const c = verifySubsetMatrix({
      name: '7:edited-row-found-again', baseSnap, targetId, siblingId, isEvidence: true,
      plan, entries, expectedAfterWhole: false, earlierList: oldHistoryDigest(''),
      parts: [{ kind: 'list', value: plan.historyRows }, ...plan.rows.map((row) => ({ kind: 'row', row }))],
    });
    assert.deepEqual(c, { subsets: 4, repeatCellChecks: 4, altOutcomeAccepted: 0, altOutcomeRefused: 0, altDateAccepted: 0, altDateRefused: 0, blockerOnlyMasks: 0 });
  }

  // 8. Gap found together with new evidence (Item 15 & Item 3): two ordered saves
  {
    const { snap, targetId, siblingId } = cleanJobPair('M8 Corp', 'm8-corp', 924);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eClose = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'closed', confidence: 'confirmed', source: 'mail' });
    const earlierList = oldHistoryDigest('');
    const baseSnap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp, eClose]), rows: [eApp] });
    const s0 = loadStore(baseSnap, V2);
    const entries = [
      { source: 'mail', date: '2026-12-03', outcome: 'closed', confidence: 'confirmed' },
      { source: 'mail', date: '2026-12-04', outcome: 'applied', confidence: 'confirmed' },
    ];
    const plan = planHistoryEvidence(s0, s0.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-05T10:00:00Z' });
    assert.equal(plan.ok, true);
    assert.equal(plan.saves.length, 2);
    const [save1, save2] = plan.saves;
    const c1 = verifySubsetMatrix({
      name: '8a:gap-plus-new-save1', baseSnap, targetId, siblingId, isEvidence: true,
      plan: save1, entries, expectedAfterWhole: false, earlierList,
      parts: [{ kind: 'list', value: save1.historyRows }, ...save1.rows.map((row) => ({ kind: 'row', row }))],
    });
    assert.deepEqual(c1, { subsets: 4, repeatCellChecks: 4, altOutcomeAccepted: 0, altOutcomeRefused: 0, altDateAccepted: 0, altDateRefused: 0, blockerOnlyMasks: 0 });
    const afterSave1 = applyV2Parts(baseSnap, targetId, { listValue: save1.historyRows, rows: save1.rows });
    const c2 = verifySubsetMatrix({
      name: '8b:gap-plus-new-save2', baseSnap: afterSave1, targetId, siblingId, isEvidence: true,
      plan: save2, entries, expectedAfterWhole: true, earlierList,
      parts: save2.rows.map((row) => ({ kind: 'row', row })),
    });
    assert.deepEqual(c2, { subsets: 2, repeatCellChecks: 2, altOutcomeAccepted: 0, altOutcomeRefused: 0, altDateAccepted: 0, altDateRefused: 0, blockerOnlyMasks: 0 });
  }
});

test('generator sibling fix: did-not-apply repair never launders a tainted (dangling or tampered) rejected row into freeing a confirmed application', () => {
  // Case A: dangling `replaces` on a rejected row beside a confirmed Dec 1 application
  {
    const { snap, targetId, siblingId } = cleanJobPair('Taint Corp', 'taint-corp', 930);
    const sInit = loadStore(snap, V2);
    const jInit = sInit.jobs.find((j) => j.jobId === targetId);
    const e1 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const rBad = makeEventRow(jInit, { position: 2, date: '2026-12-04', outcome: 'rejected', confidence: 'confirmed', source: 'mail', replaces: [ids.make(999)] });
    const sPre = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e1]), rows: [e1, rBad] });
    const st = loadStore(sPre, V2);
    assert.equal(st.historyIntegrity.get(targetId).whole, false);
    const job = st.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(st, job, { now: '2026-12-05T10:00:00Z' });
    const plan = planHistoryAnswer(st, job, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-05T10:01:00Z' });
    assert.equal(plan.ok, true);
    const sAfter = applyV2Parts(sPre, targetId, { listValue: plan.jobUpdate.historyRows, rows: plan.rows });
    const stAfter = loadStore(sAfter, V2);
    assert.equal(stAfter.historyIntegrity.get(targetId).whole, true);
    assert.equal(employerReservation(stAfter, stAfter.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, true, 'dangling rejected row must not free confirmed applied row');
  }

  // Case B: tampered eventId on a rejected row beside a confirmed Dec 1 application
  {
    const { snap, targetId, siblingId } = cleanJobPair('Tamper Corp', 'tamper-corp', 932);
    const sInit = loadStore(snap, V2);
    const jInit = sInit.jobs.find((j) => j.jobId === targetId);
    const e1 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const rRej = makeEventRow(jInit, { position: 2, date: '2026-12-04', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    const tamperedId = `${rRej.eventId.slice(0, -1)}${rRej.eventId.at(-1) === '0' ? '1' : '0'}`;
    const rTampered = { ...rRej, eventId: tamperedId };
    const sPre = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e1]), rows: [e1, rTampered] });
    const st = loadStore(sPre, V2);
    assert.equal(st.historyIntegrity.get(targetId).whole, false);
    const job = st.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(st, job, { now: '2026-12-05T10:00:00Z' });
    const plan = planHistoryAnswer(st, job, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-05T10:01:00Z' });
    assert.equal(plan.ok, true);
    const sAfter = applyV2Parts(sPre, targetId, { listValue: plan.jobUpdate.historyRows, rows: plan.rows });
    const stAfter = loadStore(sAfter, V2);
    assert.equal(stAfter.historyIntegrity.get(targetId).whole, true);
    assert.equal(employerReservation(stAfter, stAfter.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, true, 'tampered rejected row must not free confirmed applied row');
  }
});

test('seeded generator: no sequence of saves, partial losses, column edits, warnings, mark swaps and answers frees an employer or breaks settlement', () => {
  // Mulberry32 deterministic PRNG
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rand = rng(0x20261226);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const dates = ['2026-11-28', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', ''];
  const outcomes = ['applied', 'rejected', 'withdrawn', 'closed', 'uncertain', 'notApplied'];
  const confs = ['confirmed', 'ambiguous', '', 'imported'];
  const roles = ['', 'Engineer', 'Staff Engineer', 'Lead'];
  const answers = ['applied', 'notApplied', 'rejected', 'withdrawn', 'closed'];
  const { snap: rawTemplate, targetId, siblingId } = cleanJobPair('Gen Corp', 'gen-corp', 940);
  // Seed one Applications row on targetId so warning ops can append equal-timestamp warnings & test separate cells.
  const templateSnap = cloneV2(rawTemplate);
  const appId = ids.make(942);
  const jInit = loadStore(templateSnap, V2).jobs.find((j) => j.jobId === targetId);
  templateSnap.tabs.Applications.pages[0].values.push(encodeRecord('Applications', {
    applicationId: appId, jobId: targetId, batchId: ids.batch, runId: null, attemptId: null,
    channel: 'web', destination: jInit.url, state: 'parked', blockers: [], answerIds: [],
    nextAction: 'confirm', referencesUsed: [], proofDevice: null, proofPath: '', letterPath: '',
    attemptedAt: null, mailDay: null, replyState: '', updatedAt: '2026-12-02T09:00:00Z',
    evidence: [],
  }, templateSnap.tabs.Applications.pages[0].values[0], { version: 2 }));

  const TRIALS = 200;
  for (let trial = 0; trial < TRIALS; trial += 1) {
    let snap = cloneV2(templateSnap);
    let presentCertainApps = new Map();
    let missingListedApps = new Set();
    let oldCellCertainApps = [];
    let hasUnparseableOld = false;
    let savedMark = null;
    let savedEvPlan = null;
    const seenEntries = [];
    let clockMin = 0;
    const nextNow = () => new Date(Date.parse('2026-12-03T08:00:00Z') + (clockMin += 5) * 60000).toISOString().replace(/\.\d+Z$/, 'Z');

    const releaseByDate = (endDate) => {
      const tEnd = Date.parse(endDate);
      if (Number.isNaN(tEnd)) return;
      for (const [id, d] of presentCertainApps) if (d && Date.parse(d) <= tEnd) presentCertainApps.delete(id);
      oldCellCertainApps = oldCellCertainApps.filter((d) => !d || Date.parse(d) > tEnd);
    };

    const checkInvariants = (stepLabel) => {
      // Sheet MUST load without any hard stop after every single step!
      const st = loadStore(snap, V2);
      const job = st.jobs.find((j) => j.jobId === targetId);
      const sib = st.jobs.find((j) => j.jobId === siblingId);
      const info = st.historyIntegrity.get(targetId);
      const reserved = employerReservation(st, sib, { now: '2026-12-05T00:00:00Z' }).reserved;

      if (!info.whole) {
        assert.equal(openHistory(job), true, `trial ${trial} ${stepLabel}: not-whole must have openHistory`);
        assert.equal(reserved, true, `trial ${trial} ${stepLabel}: not-whole must reserve employer`);
        const exemptStore = { ...st, profile: { ...st.profile, onePerEmployer: false } };
        assert.equal(employerReservation(exemptStore, sib, { now: '2026-12-05T00:00:00Z' }).reserved, true, `trial ${trial} ${stepLabel}: not-whole must hold even when exempt`);
      }

      if (hasUnparseableOld) {
        assert.equal(reserved, true, `trial ${trial} ${stepLabel}: unparseable old cell must not be free`);
      }
      if (presentCertainApps.size > 0 || missingListedApps.size > 0 || oldCellCertainApps.length > 0) {
        assert.equal(reserved, true, `trial ${trial} ${stepLabel}: unended certain application must not be free`);
      }
    };

    const STEPS = 15;
    for (let step = 0; step < STEPS; step += 1) {
      const op = Math.floor(rand() * 11);
      const st = loadStore(snap, V2);
      const job = st.jobs.find((j) => j.jobId === targetId);
      const sib = st.jobs.find((j) => j.jobId === siblingId);
      const info = st.historyIntegrity.get(targetId);

      if (op === 0) {
        // Save new evidence (handling both single-save and 2-save gap+new plans)
        const e1 = { source: `s${step}a`, date: pick(dates), outcome: pick(outcomes), confidence: pick(confs), role: pick(roles) };
        const e2 = { source: `s${step}b`, date: pick(dates), outcome: pick(outcomes), confidence: pick(confs), role: pick(roles) };
        const batch = rand() < 0.5 ? [e1] : [e1, e2];
        const plan = planHistoryEvidence(st, job, batch, { now: nextNow() });
        if (plan.ok) {
          for (const e of batch) seenEntries.push(e);
          const firstSave = plan.saves[0];
          savedEvPlan = { plan: firstSave, batch };
          const listLands = rand() < 0.7;
          const landedRows = firstSave.rows.filter(() => rand() < 0.7);
          const allLanded = listLands && landedRows.length === firstSave.rows.length;
          snap = applyV2Parts(snap, targetId, {
            ...(listLands && firstSave.jobUpdate && { listValue: firstSave.jobUpdate.historyRows }),
            rows: landedRows,
          });
          for (const r of firstSave.rows) {
            if (r.outcome === 'applied' && r.confidence !== 'ambiguous' && r.confidence !== NOT_KEPT) {
              if (landedRows.includes(r)) presentCertainApps.set(r.eventId, r.date);
              else if (listLands && firstSave.jobUpdate) missingListedApps.add(r.eventId);
            }
          }
          if (allLanded && plan.saves.length === 1 && info.whole) {
            for (const r of landedRows) {
              if (['rejected', 'withdrawn', 'closed'].includes(r.outcome) && r.confidence !== 'ambiguous' && r.date) releaseByDate(r.date);
            }
          }
        }
      } else if (op === 1 && (savedEvPlan || seenEntries.length)) {
        // Same-run repeat, later-session repeat, OR re-found evidence with another role/confidence!
        if (seenEntries.length && rand() < 0.5) {
          const orig = pick(seenEntries);
          const refound = { ...orig, role: pick(roles), confidence: pick(confs) };
          const plan = planHistoryEvidence(st, job, [refound], { now: nextNow() });
          if (plan.ok && plan.saves.length) {
            const sv = plan.saves[0];
            snap = applyV2Parts(snap, targetId, {
              ...(sv.jobUpdate && { listValue: sv.jobUpdate.historyRows }),
              rows: sv.rows,
            });
            for (const r of sv.rows) {
              if (r.outcome === 'applied' && r.confidence !== 'ambiguous' && r.confidence !== NOT_KEPT) {
                presentCertainApps.set(r.eventId, r.date);
                missingListedApps.delete(r.eventId);
              }
            }
          }
        } else if (savedEvPlan) {
          const sameRun = rand() < 0.5;
          const plan = planHistoryEvidence(st, job, savedEvPlan.batch, { now: nextNow(), ...(sameRun && { repeating: savedEvPlan.plan }) });
          if (plan.ok && plan.saves.length) {
            const sv = plan.saves[0];
            snap = applyV2Parts(snap, targetId, {
              ...(sv.jobUpdate && { listValue: sv.jobUpdate.historyRows }),
              rows: sv.rows,
            });
            const afterSt = loadStore(snap, V2);
            const nowWhole = afterSt.historyIntegrity.get(targetId).whole;
            for (const r of sv.rows) {
              if (r.outcome === 'applied' && r.confidence !== 'ambiguous' && r.confidence !== NOT_KEPT) {
                presentCertainApps.set(r.eventId, r.date);
                missingListedApps.delete(r.eventId);
              }
            }
            if (nowWhole) {
              missingListedApps.clear();
              for (const r of afterSt.historyIntegrity.get(targetId).currentRows) {
                if (['rejected', 'withdrawn', 'closed'].includes(r.outcome) && r.confidence !== 'ambiguous' && r.date) releaseByDate(r.date);
              }
            }
          }
        }
      } else if (op === 2) {
        // Fresh mark + answer (with separate warningEvidence and warningBlocker landing!)
        // Round 3 TESTS: land a random subset, repeat the identical answer, and assert every cell matches target!
        const mark = buildHistoryMark(st, job, { now: nextNow() });
        const outcome = pick(answers);
        const date = pick(['', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
        savedMark = { mark, outcome, date };
        const plan = planHistoryAnswer(st, job, { outcome, date, mark }, { now: nextNow() });
        if (plan.ok) {
          const targetSnap = applyPlanSave(snap, targetId, plan);
          const targetStore = loadStore(targetSnap, V2);
          const listLands = rand() < 0.75;
          const landedRows = plan.rows.filter(() => rand() < 0.75);
          const evLands = rand() < 0.7;
          const blkLands = rand() < 0.7;
          const subSnap = applyV2Parts(snap, targetId, {
            ...(listLands && plan.jobUpdate && { listValue: plan.jobUpdate.historyRows }),
            rows: landedRows,
            ...(evLands && plan.warningDenials?.length && { warningEvidence: plan.warningDenials }),
            ...(blkLands && plan.warningDenials?.length && { warningBlocker: plan.warningDenials }),
          });
          // Verify identical repeat completes the random subset to exact target cells!
          const subSt = loadStore(subSnap, V2);
          const rep = planHistoryAnswer(subSt, subSt.jobs.find((j) => j.jobId === targetId), { outcome, date, mark }, { now: nextNow() });
          assert.equal(rep.ok, true, `trial ${trial} step=${step}: identical repeat after subset failed: ${rep.reason}`);
          const completedSnap = applyPlanSave(subSnap, targetId, rep);
          const completedSt = loadStore(completedSnap, V2);
          assertTargetCellsEqual(completedSt, targetStore, targetId, `trial ${trial} step=${step} answer repeat`);

          // Keep the partial subset (half the time) or completed target (half the time) for subsequent chaos steps
          const keepPartial = rand() < 0.5;
          snap = keepPartial ? subSnap : completedSnap;
          const afterSt = loadStore(snap, V2);
          const afterInfo = afterSt.historyIntegrity.get(targetId);
          if (afterInfo.whole) {
            missingListedApps.clear();
            if (['rejected', 'withdrawn', 'closed'].includes(outcome)) {
              presentCertainApps.clear();
              oldCellCertainApps = [];
            } else if (outcome === 'applied') {
              const eff = date || parseHistoryMark(mark).day;
              const own = plan.rows.at(-1);
              if (own) presentCertainApps.set(own.eventId, eff);
            } else if (outcome === 'notApplied') {
              // Under D1, a valid Tapjob ending row (current or replacing an app directly) ends what it covers.
              const byId = new Map(afterInfo.rows.map((r) => [r.eventId, r]));
              const endedIds = new Set();
              const markReplaced = (row) => {
                for (const id of row.replaces) {
                  if (endedIds.has(id)) continue;
                  endedIds.add(id);
                  const parent = byId.get(id);
                  if (parent && parent.eventId === eventIdFor(parent)) markReplaced(parent);
                }
              };
              for (const r of afterInfo.currentRows) {
                if (['rejected', 'withdrawn', 'closed'].includes(r.outcome) && r.confidence !== 'ambiguous') {
                  if (r.date) releaseByDate(r.date);
                  markReplaced(r);
                }
              }
              for (const id of endedIds) presentCertainApps.delete(id);
            }
          }
        }
      } else if (op === 3) {
        // Exchange marks between targetId and siblingId (must ALWAYS be refused!), OR retry savedMark
        const mTarget = buildHistoryMark(st, job, { now: nextNow() });
        const mSib = buildHistoryMark(st, sib, { now: nextNow() });
        assert.equal(planHistoryAnswer(st, sib, { outcome: 'notApplied', date: '', mark: mTarget }, { now: nextNow() }).code, 'STALE_MARK');
        assert.equal(planHistoryAnswer(st, job, { outcome: 'notApplied', date: '', mark: mSib }, { now: nextNow() }).code, 'STALE_MARK');
        if (savedMark) {
          const same = rand() < 0.6;
          const outcome = same ? savedMark.outcome : pick(answers);
          const date = same ? savedMark.date : pick(['', '2026-11-29', '2026-12-04']);
          const plan = planHistoryAnswer(st, job, { outcome, date, mark: savedMark.mark }, { now: nextNow() });
          if (plan.ok) {
            snap = applyV2Parts(snap, targetId, {
              ...(plan.jobUpdate && { listValue: plan.jobUpdate.historyRows }),
              rows: plan.rows,
              ...(plan.warningDenials?.length && { warningUpdate: plan.warningDenials }),
            });
            const afterSt = loadStore(snap, V2);
            if (afterSt.historyIntegrity.get(targetId).whole) {
              missingListedApps.clear();
              if (['rejected', 'withdrawn', 'closed'].includes(outcome)) {
                presentCertainApps.clear();
                oldCellCertainApps = [];
              } else if (outcome === 'applied') {
                const eff = date || parseHistoryMark(savedMark.mark).day;
                const own = afterSt.historyIntegrity.get(targetId).currentRows.find((r) => r.outcome === 'applied' && r.date === eff);
                if (own) presentCertainApps.set(own.eventId, eff);
              }
            }
          }
        }
      } else if (op === 4) {
        const copy = planOldCellCopy(st, job, { now: nextNow() });
        if (copy.ok && copy.rows.length) {
          const listLands = rand() < 0.7;
          const landedRows = copy.rows.filter(() => rand() < 0.8);
          snap = applyV2Parts(snap, targetId, {
            ...(listLands && copy.jobUpdate && { listValue: copy.jobUpdate.historyRows }),
            rows: landedRows,
          });
          for (const r of copy.rows) {
            if (r.outcome === 'applied' && r.confidence !== 'ambiguous' && r.confidence !== NOT_KEPT) {
              if (landedRows.includes(r)) presentCertainApps.set(r.eventId, r.date);
              else if (listLands && copy.jobUpdate) missingListedApps.add(r.eventId);
            }
          }
        }
      } else if (op === 5) {
        if (rand() < 0.15) {
          snap = editJobCell(snap, targetId, 'history', '{corrupt');
          hasUnparseableOld = true;
          oldCellCertainApps = [];
        } else {
          const d = rand() < 0.2 ? 20261201 : pick(dates);
          const lateEntry = { source: `v1-${step}`, date: d, outcome: 'applied', confidence: 'confirmed' };
          snap = editJobCell(snap, targetId, 'history', JSON.stringify([lateEntry]));
          hasUnparseableOld = false;
          oldCellCertainApps = [String(d)];
        }
      } else if (op === 6) {
        snap = editJobCell(snap, targetId, 'historyRows', rand() < 0.5 ? '' : 'malformed-list');
      } else if (op === 7 && info.rows.length > 0) {
        // Delete a row OR edit ANY rule-read column (including MAX_SAFE_INTEGER position, replaces, eventId)!
        const vals = snap.tabs.ApplicationHistory.pages[0].values;
        const h = vals[0];
        const jCol = h.indexOf('jobId');
        const idCol = h.indexOf('eventId');
        const idxs = [];
        for (let i = 1; i < vals.length; i += 1) if (vals[i][jCol] === targetId) idxs.push(i);
        if (idxs.length) {
          const idx = pick(idxs);
          const targetEvId = vals[idx][idCol];
          const parsedL = parseHistoryRows(job.historyRows);
          const wasListed = parsedL.ok && parsedL.tokens.some((tok) => tok.startsWith(targetEvId.replace(/-/g, '').slice(0, 12)));
          const editKind = Math.floor(rand() * 10);
          if (editKind === 0) {
            vals.splice(idx, 1);
            if (presentCertainApps.has(targetEvId)) {
              presentCertainApps.delete(targetEvId);
              if (wasListed) missingListedApps.add(targetEvId);
            }
          } else if (editKind === 1) {
            const alt = targetEvId.at(-1) === '0' ? '1' : '0';
            const newId = `${targetEvId.slice(0, -1)}${alt}`;
            if (!vals.some((r, i) => i > 0 && r[idCol] === newId)) {
              vals[idx][idCol] = newId;
              if (presentCertainApps.has(targetEvId)) {
                const d = presentCertainApps.get(targetEvId);
                presentCertainApps.delete(targetEvId);
                presentCertainApps.set(newId, d);
              }
            }
          } else if (editKind === 2) {
            vals[idx][h.indexOf('position')] = rand() < 0.5 ? Number.MAX_SAFE_INTEGER : Number(vals[idx][h.indexOf('position')]) + 55;
          } else if (editKind === 3) {
            vals[idx][h.indexOf('date')] = pick(dates);
            if (presentCertainApps.has(targetEvId)) presentCertainApps.set(targetEvId, vals[idx][h.indexOf('date')]);
          } else if (editKind === 4) {
            vals[idx][h.indexOf('outcome')] = pick(outcomes);
            if (presentCertainApps.has(targetEvId) && vals[idx][h.indexOf('outcome')] !== 'applied') {
              presentCertainApps.delete(targetEvId);
              if (wasListed) missingListedApps.add(targetEvId);
            }
          } else if (editKind === 5) {
            vals[idx][h.indexOf('confidence')] = pick(confs);
            if (presentCertainApps.has(targetEvId) && vals[idx][h.indexOf('confidence')] === 'ambiguous') {
              presentCertainApps.delete(targetEvId);
              if (wasListed) missingListedApps.add(targetEvId);
            }
          } else if (editKind === 6) {
            vals[idx][h.indexOf('source')] = `ed-${step}`;
          } else if (editKind === 7) {
            vals[idx][h.indexOf('role')] = `Role-${step}`;
          } else if (editKind === 8) {
            vals[idx][h.indexOf('answerTo')] = `tampered-${step}`;
          } else if (editKind === 9) {
            // Point replaces to an earlier row (index < idx, so acyclic!) or nonexistent UUID
            const repCol = h.indexOf('replaces');
            const earlierIdxs = idxs.filter((i) => i < idx);
            const targetRep = earlierIdxs.length && rand() < 0.5 ? vals[pick(earlierIdxs)][idCol] : ids.make(999);
            vals[idx][repCol] = JSON.stringify([targetRep]);
          }
        }
      } else if (op === 8 && info.currentRows.length > 0) {
        const baseRow = pick(info.currentRows);
        if (baseRow.eventId === eventIdFor(baseRow) && baseRow.position < Number.MAX_SAFE_INTEGER - 2048) {
          const f1 = makeEventRow(job, { position: baseRow.position, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: `f1-${step}`, replaces: [baseRow.eventId] });
          const f2 = makeEventRow(job, { position: baseRow.position, date: '2026-12-03', outcome: 'applied', confidence: 'confirmed', source: `f2-${step}`, replaces: [baseRow.eventId] });
          snap = applyV2Parts(snap, targetId, { rows: [f1, f2] });
          presentCertainApps.set(f2.eventId, '2026-12-03');
        }
      } else if (op === 9 && info.rows.length > 0) {
        const fake = makeEventRow(job, { position: 99 + step, date: '2026-12-04', outcome: 'rejected', confidence: 'confirmed', source: `dang-${step}`, replaces: [ids.make(999)] });
        snap = applyV2Parts(snap, targetId, { rows: [fake] });
      } else if (op === 10) {
        // Add a site warning (often with equal timestamp '2026-12-02T10:00:00Z'!)
        const appVals = snap.tabs.Applications.pages[0].values;
        const h = appVals[0];
        const aRow = appVals.find((r, i) => i > 0 && r[h.indexOf('applicationId')] === appId);
        const ev = JSON.parse(aRow[h.indexOf('evidence')]);
        const blk = JSON.parse(aRow[h.indexOf('blockers')]);
        const wAt = rand() < 0.6 ? '2026-12-02T10:00:00Z' : nextNow();
        ev.push({ at: wAt, kind: 'historyWarning', detail: `warn-${step}` });
        aRow[h.indexOf('evidence')] = JSON.stringify(ev);
        if (!blk.includes('history')) aRow[h.indexOf('blockers')] = JSON.stringify([...blk, 'history']);
      }

      checkInvariants(`step=${step} op=${op}`);
    }

    // End-of-trial settlement invariant (Item 17):
    // If the old cell is readable, one answer (after the required old-cell copy) MUST settle the job cleanly!
    if (!hasUnparseableOld) {
      let endSnap = cloneV2(snap);
      const stPre = loadStore(endSnap, V2);
      const jPre = stPre.jobs.find((j) => j.jobId === targetId);
      const copy = planOldCellCopy(stPre, jPre, { now: nextNow() });
      assert.equal(copy.ok, true, `trial ${trial} final copy: ${copy.reason}`);
      if (copy.rows.length || copy.jobUpdate) {
        endSnap = applyV2Parts(endSnap, targetId, {
          ...(copy.jobUpdate && { listValue: copy.jobUpdate.historyRows }),
          rows: copy.rows,
        });
      }
      const stCopied = loadStore(endSnap, V2);
      const jCopied = stCopied.jobs.find((j) => j.jobId === targetId);
      const finalOutcome = pick(['applied', 'notApplied', 'rejected']);
      const finalMark = buildHistoryMark(stCopied, jCopied, { now: nextNow() });
      assert.ok(parseHistoryMark(finalMark), `trial ${trial}: final mark must parse`);
      const finalPlan = planHistoryAnswer(stCopied, jCopied, { outcome: finalOutcome, date: '', mark: finalMark }, { now: nextNow() });
      assert.equal(finalPlan.ok, true, `trial ${trial} final answer (${finalOutcome}) failed: ${finalPlan.reason}`);
      endSnap = applyV2Parts(endSnap, targetId, {
        ...(finalPlan.jobUpdate && { listValue: finalPlan.jobUpdate.historyRows }),
        rows: finalPlan.rows,
        ...(finalPlan.warningDenials?.length && { warningUpdate: finalPlan.warningDenials }),
      });
      const stSettled = loadStore(endSnap, V2);
      assert.equal(stSettled.historyIntegrity.get(targetId).whole, true, `trial ${trial} final answer (${finalOutcome}) must make job whole`);
      if (finalOutcome === 'notApplied') {
        const appAfter = stSettled.applications.find((a) => a.applicationId === appId);
        assert.equal(appAfter.blockers.includes('history'), false, `trial ${trial}: final notApplied must clear history blocker`);
      }
    }
  }
});

// ---- Round 2 review findings (items 1-14) + mutation killers (item 16) ------

test('round 2 item 1: unsound row with edited replaces cannot hide confirmed old-cell application on did-not-apply', () => {
  const { snap, targetId, siblingId } = cleanJobPair('R2-1 Corp', 'r2-1-corp', 950);
  const oldArr = [{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }];
  const oldText = JSON.stringify(oldArr);
  const sInit = loadStore(snap, V2);
  const jInit = sInit.jobs.find((j) => j.jobId === targetId);
  const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  const eUnc = makeEventRow(jInit, { position: 2, date: '2026-12-02', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
  let s1 = editJobCell(applyV2Parts(snap, targetId, { listValue: formatHistoryRows(oldText, [eApp, eUnc]), rows: [eApp, eUnc] }), targetId, 'history', oldText);
  // Tamper eUnc's replaces cell in place to name eApp!
  const ah = s1.tabs.ApplicationHistory.pages[0].values;
  const idCol = ah[0].indexOf('eventId');
  const repCol = ah[0].indexOf('replaces');
  const uncRow = ah.find((r, i) => i > 0 && r[idCol] === eUnc.eventId);
  uncRow[repCol] = JSON.stringify([eApp.eventId]);

  const st1 = loadStore(s1, V2);
  const j1 = st1.jobs.find((j) => j.jobId === targetId);
  assert.equal(st1.historyIntegrity.get(targetId).whole, false);
  // Unsound row must NOT hide eApp!
  assert.ok(st1.historyIntegrity.get(targetId).currentRows.some((r) => r.eventId === eApp.eventId), 'eApp must remain current');
  const copy = planOldCellCopy(st1, j1, { now: '2026-12-03T09:50:00Z' });
  assert.equal(copy.ok, true);
  assert.equal(copy.rows.length, 0);

  const mark = buildHistoryMark(st1, j1, { now: '2026-12-03T10:00:00Z' });
  const ans = planHistoryAnswer(st1, j1, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(ans.ok, true, ans.reason);
  const s2 = applyV2Parts(s1, targetId, { listValue: ans.jobUpdate.historyRows, rows: ans.rows });
  const st2 = loadStore(s2, V2);
  const j2 = st2.jobs.find((j) => j.jobId === targetId);
  assert.equal(st2.historyIntegrity.get(targetId).whole, true);
  assert.ok(st2.historyIntegrity.get(targetId).currentRows.some((r) => r.eventId === eApp.eventId), 'eApp must stay current after did-not-apply');
  assert.equal(openHistory(j2), true);
  assert.equal(employerReservation(st2, st2.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true, 'employer must stay held');
});

test('round 2 item 2: evidence already on record (including replaced rows, answer endings, and different role/confidence) never undoes still-open or duplicates', () => {
  const { snap, targetId, siblingId } = cleanJobPair('R2-2 Corp', 'r2-2-corp', 952);
  const sInit = loadStore(snap, V2);
  const jInit = sInit.jobs.find((j) => j.jobId === targetId);
  const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  const eRej = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail', role: '' });
  // Make job not whole (blank list) so repair "still open" dated Dec 2 replaces Dec 3 rejection
  const sPre = applyV2Parts(snap, targetId, { listValue: '', rows: [eApp, eRej] });
  const st0 = loadStore(sPre, V2);
  const j0 = st0.jobs.find((j) => j.jobId === targetId);
  const mark = buildHistoryMark(st0, j0, { now: '2026-12-02T10:00:00Z' });
  const repair = planHistoryAnswer(st0, j0, { outcome: 'applied', date: '2026-12-02', mark }, { now: '2026-12-02T10:01:00Z' });
  assert.equal(repair.ok, true, repair.reason);
  const sOpen = applyV2Parts(sPre, targetId, { listValue: repair.jobUpdate.historyRows, rows: repair.rows });
  const stOpen = loadStore(sOpen, V2);
  assert.equal(stOpen.historyIntegrity.get(targetId).whole, true);
  assert.equal(employerReservation(stOpen, stOpen.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);

  // Now the same Dec 3 rejection is found again WITH a role and different confidence -> MUST be known and NOT appended!
  const jOpen = stOpen.jobs.find((j) => j.jobId === targetId);
  const again = planHistoryEvidence(stOpen, jOpen, [
    { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'ambiguous', role: 'Staff Engineer' },
  ], { now: '2026-12-04T10:00:00Z' });
  assert.equal(again.ok, true);
  assert.equal(again.rows.length, 0, 'replaced rejection found again with role/confidence must not add a new row');
  assert.equal(again.jobUpdate, null);

  // Also: same batch saved twice with different role/confidence adds 0 rows the second time
  const ev1 = planHistoryEvidence(stOpen, jOpen, [
    { source: 'inbox', date: '2026-12-04', outcome: 'applied', confidence: 'confirmed', role: '' },
  ], { now: '2026-12-04T11:00:00Z' });
  assert.equal(ev1.rows.length, 1);
  const sAfterEv1 = applyV2Parts(sOpen, targetId, { listValue: ev1.jobUpdate.historyRows, rows: ev1.rows });
  const stAfterEv1 = loadStore(sAfterEv1, V2);
  const ev2 = planHistoryEvidence(stAfterEv1, stAfterEv1.jobs.find((j) => j.jobId === targetId), [
    { source: 'inbox', date: '2026-12-04', outcome: 'applied', confidence: 'ambiguous', role: 'Lead' },
  ], { now: '2026-12-04T12:00:00Z' });
  assert.equal(ev2.ok, true);
  assert.equal(ev2.rows.length, 0, 'same batch with different role/confidence must not add a second row');

  // Also: an ending that an answer wrote (source 'your answer', date '2026-12-04', outcome 'withdrawn') is known
  const m2 = buildHistoryMark(stAfterEv1, stAfterEv1.jobs.find((j) => j.jobId === targetId), { now: '2026-12-04T13:00:00Z' });
  const endAns = planHistoryAnswer(stAfterEv1, stAfterEv1.jobs.find((j) => j.jobId === targetId), { outcome: 'withdrawn', date: '2026-12-04', mark: m2 }, { now: '2026-12-04T13:01:00Z' });
  const sEnded = applyV2Parts(sAfterEv1, targetId, { listValue: endAns.jobUpdate.historyRows, rows: endAns.rows });
  const stEnded = loadStore(sEnded, V2);
  const dupAns = planHistoryEvidence(stEnded, stEnded.jobs.find((j) => j.jobId === targetId), [
    { source: 'your answer', date: '2026-12-04', outcome: 'withdrawn', confidence: 'ambiguous', role: 'X' },
  ], { now: '2026-12-04T14:00:00Z' });
  assert.equal(dupAns.ok, true);
  assert.equal(dupAns.rows.length, 0, 'ending written by an answer must be known');
});

test('round 2 item 3: evidence filling a gap and adding new entries splits into two ordered saves (new + list first, gap row last)', () => {
  const { snap, targetId, siblingId } = cleanJobPair('R2-3 Corp', 'r2-3-corp', 954);
  const sInit = loadStore(snap, V2);
  const jInit = sInit.jobs.find((j) => j.jobId === targetId);
  const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  const eClose = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'closed', confidence: 'confirmed', source: 'mail' });
  // Closing deleted -> only eApp in tab, both tokens in list
  const sGap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp, eClose]), rows: [eApp] });
  const stGap = loadStore(sGap, V2);
  assert.equal(stGap.historyIntegrity.get(targetId).whole, false);

  const plan = planHistoryEvidence(stGap, stGap.jobs.find((j) => j.jobId === targetId), [
    { source: 'mail', date: '2026-12-03', outcome: 'closed', confidence: 'confirmed' },
    { source: 'mail', date: '2026-12-04', outcome: 'applied', confidence: 'confirmed' },
  ], { now: '2026-12-05T10:00:00Z' });
  assert.equal(plan.ok, true, plan.reason);
  assert.ok(Array.isArray(plan.saves), 'plan must return ordered saves array');
  assert.equal(plan.saves.length, 2, 'must split into two saves: new+list first, gap last');
  const [save1, save2] = plan.saves;
  assert.equal(save1.rows.length, 1);
  assert.equal(save1.rows[0].date, '2026-12-04');
  assert.ok(save1.jobUpdate?.historyRows, 'save 1 updates list while gap still holds job');
  assert.equal(save2.rows.length, 1);
  assert.equal(save2.rows[0].eventId, eClose.eventId, 'save 2 restores exact missing gap ID');
  assert.equal(save2.jobUpdate, null);

  // Every partial landing of save1 leaves job held and employer reserved
  for (const part of [{ listValue: save1.jobUpdate.historyRows }, { rows: save1.rows }, { listValue: save1.jobUpdate.historyRows, rows: save1.rows }]) {
    const sMid = applyV2Parts(sGap, targetId, part);
    const stMid = loadStore(sMid, V2);
    assert.equal(stMid.historyIntegrity.get(targetId).whole, false);
    assert.equal(employerReservation(stMid, stMid.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, true);
  }
  // Applying save1 then save2 ends whole with Dec 4 application holding the employer!
  const sAfter1 = applyV2Parts(sGap, targetId, { listValue: save1.jobUpdate.historyRows, rows: save1.rows });
  const sAfter2 = applyV2Parts(sAfter1, targetId, { rows: save2.rows });
  const stFinal = loadStore(sAfter2, V2);
  assert.equal(stFinal.historyIntegrity.get(targetId).whole, true);
  assert.equal(employerReservation(stFinal, stFinal.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, true);
});

test('round 2 item 4: mark belongs strictly to its job and commits to day, nextPosition, and whole flag', () => {
  const { snap, targetId, siblingId } = cleanJobPair('R2-4 Corp', 'r2-4-corp', 956);
  const st = loadStore(snap, V2);
  const jobA = st.jobs.find((j) => j.jobId === targetId);
  const jobB = st.jobs.find((j) => j.jobId === siblingId);
  const markA = buildHistoryMark(st, jobA, { now: '2026-12-03T10:00:00Z' });

  // Mark of jobA used for jobB -> refused!
  const crossJob = planHistoryAnswer(st, jobB, { outcome: 'applied', date: '', mark: markA }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(crossJob.ok, false, 'mark of one job must be refused on another job');
  assert.equal(crossJob.code, 'STALE_MARK');

  // Changed day in mark -> refused!
  const parts = markA.split(':');
  assert.equal(parts.length, 7);
  const badDay = [parts[0], '2026-12-09', parts[2], parts[3], parts[4], parts[5], parts[6]].join(':');
  const resBadDay = planHistoryAnswer(st, jobA, { outcome: 'applied', date: '', mark: badDay }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(resBadDay.ok, false, 'changed day in mark must be refused');
  assert.equal(resBadDay.code, 'STALE_MARK');

  // Flipped whole flag in mark -> refused!
  const flipped = [parts[0], parts[1], parts[2], parts[3] === '1' ? '0' : '1', parts[4], parts[5], parts[6]].join(':');
  const resFlipped = planHistoryAnswer(st, jobA, { outcome: 'applied', date: '', mark: flipped }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(resFlipped.ok, false, 'flipped whole flag in mark must be refused');
  assert.equal(resFlipped.code, 'STALE_MARK');

  // Tampered blockedIds and tampered listDigest -> both refused!
  const badBlocked = [parts[0], parts[1], parts[2], parts[3], ids.make(999), parts[5], parts[6]].join(':');
  assert.equal(planHistoryAnswer(st, jobA, { outcome: 'applied', date: '', mark: badBlocked }, { now: '2026-12-03T10:01:00Z' }).code, 'STALE_MARK');
  const altList = `${parts[5].slice(0, -1)}${parts[5].at(-1) === '0' ? '1' : '0'}`;
  const badList = [parts[0], parts[1], parts[2], parts[3], parts[4], altList, parts[6]].join(':');
  assert.equal(planHistoryAnswer(st, jobA, { outcome: 'applied', date: '', mark: badList }, { now: '2026-12-03T10:01:00Z' }).code, 'STALE_MARK');
});

test('round 2 item 5: two warnings on one application with the exact same timestamp are counted separately', () => {
  const { snap, targetId } = cleanJobPair('R2-5 Corp', 'r2-5-corp', 958);
  const withApp = cloneV2(snap);
  const jInit = loadStore(withApp, V2).jobs.find((j) => j.jobId === targetId);
  const appRow = encodeRecord('Applications', {
    applicationId: ids.make(959), jobId: targetId, batchId: ids.batch, runId: null, attemptId: null,
    channel: 'web', destination: jInit.url, state: 'parked', blockers: ['history'], answerIds: [],
    nextAction: 'confirm', referencesUsed: [], proofDevice: null, proofPath: '', letterPath: '',
    attemptedAt: null, mailDay: null, replyState: '', updatedAt: '2026-12-02T10:00:00Z',
    evidence: [{ at: '2026-12-02T10:00:00Z', kind: 'historyWarning', detail: 'first warning' }],
  }, withApp.tabs.Applications.pages[0].values[0], { version: 2 });
  withApp.tabs.Applications.pages[0].values.push(appRow);

  const st1 = loadStore(withApp, V2);
  const mark1 = buildHistoryMark(st1, st1.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
  const plan1 = planHistoryAnswer(st1, st1.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '', mark: mark1 }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(plan1.ok, true);

  // Now a SECOND warning arrives on the SAME application at the EXACT SAME timestamp!
  const withTwo = cloneV2(withApp);
  const appHeader = withTwo.tabs.Applications.pages[0].values[0];
  const aRow = withTwo.tabs.Applications.pages[0].values.at(-1);
  const evCol = appHeader.indexOf('evidence');
  const ev = JSON.parse(aRow[evCol]);
  ev.push({ at: '2026-12-02T10:00:00Z', kind: 'historyWarning', detail: 'second warning same timestamp' });
  aRow[evCol] = JSON.stringify(ev);

  const st2 = loadStore(withTwo, V2);
  // Retrying mark1 (which only saw 1 warning) MUST be refused as STALE_MARK!
  const staleRetry = planHistoryAnswer(st2, st2.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '', mark: mark1 }, { now: '2026-12-03T10:02:00Z' });
  assert.equal(staleRetry.ok, false, 'mark1 saw only 1 warning; second same-timestamp warning must make mark1 stale');
  assert.equal(staleRetry.code, 'STALE_MARK');

  // Even if denial1 (lifting 1 warning) landed before the second same-timestamp warning arrived, 1 warning stays open!
  const withDenyAndSecond = cloneV2(withTwo);
  const aRow2 = withDenyAndSecond.tabs.Applications.pages[0].values.at(-1);
  const ev2 = JSON.parse(aRow2[evCol]);
  ev2.splice(1, 0, plan1.warningDenials[0].entry);
  aRow2[evCol] = JSON.stringify(ev2);
  const st3 = loadStore(withDenyAndSecond, V2);
  const mark3 = buildHistoryMark(st3, st3.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:05:00Z' });
  const plan3 = planHistoryAnswer(st3, st3.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '', mark: mark3 }, { now: '2026-12-03T10:06:00Z' });
  assert.equal(plan3.ok, true);
  assert.equal(plan3.warningDenials.length, 1, 'second same-timestamp warning must still require its own denial');
  assert.deepEqual(plan3.warningDenials[0].entry.warnings, ['2026-12-02T10:00:00Z']);
});

test('round 2 item 6: edited row found again never causes DUPLICATE_ID in evidence or old-cell copy; goes to new position and settles in one answer', () => {
  // Evidence case
  {
    const { snap, targetId } = cleanJobPair('R2-6A Corp', 'r2-6a-corp', 960);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const orig = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const edited = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [orig]), rows: [orig] });
    const ah = edited.tabs.ApplicationHistory.pages[0].values;
    ah.at(-1)[ah[0].indexOf('outcome')] = 'rejected';

    const st = loadStore(edited, V2);
    const plan = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
    ], { now: '2026-12-04T10:00:00Z' });
    assert.equal(plan.ok, true, plan.reason);
    assert.equal(plan.rows.length, 1);
    assert.notEqual(plan.rows[0].eventId, orig.eventId, 'must NOT reuse in-use edited row eventId');
    const afterEv = applyV2Parts(edited, targetId, { ...(plan.jobUpdate && { listValue: plan.jobUpdate.historyRows }), rows: plan.rows });
    const stAfter = loadStore(afterEv, V2); // must NOT throw DUPLICATE_ID!
    assert.equal(stAfter.historyIntegrity.get(targetId).whole, false, 'job stays held until answered');
    const mark = buildHistoryMark(stAfter, stAfter.jobs.find((j) => j.jobId === targetId), { now: '2026-12-04T11:00:00Z' });
    const ans = planHistoryAnswer(stAfter, stAfter.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-01', mark }, { now: '2026-12-04T11:01:00Z' });
    assert.equal(ans.ok, true);
    const settled = applyV2Parts(afterEv, targetId, { listValue: ans.jobUpdate.historyRows, rows: ans.rows });
    assert.equal(loadStore(settled, V2).historyIntegrity.get(targetId).whole, true);
  }

  // Old-cell copy case
  {
    const { snap, targetId } = cleanJobPair('R2-6B Corp', 'r2-6b-corp', 962);
    const oldText = JSON.stringify([{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }]);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const orig = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const edited = editJobCell(applyV2Parts(snap, targetId, { listValue: formatHistoryRows(oldText, [orig]), rows: [orig] }), targetId, 'history', oldText);
    const ah = edited.tabs.ApplicationHistory.pages[0].values;
    ah.at(-1)[ah[0].indexOf('outcome')] = 'rejected';

    const st = loadStore(edited, V2);
    const copy = planOldCellCopy(st, st.jobs.find((j) => j.jobId === targetId), { now: '2026-12-04T10:00:00Z' });
    assert.equal(copy.ok, true, copy.reason);
    assert.equal(copy.rows.length, 1);
    assert.notEqual(copy.rows[0].eventId, orig.eventId, 'old-cell copy must NOT reuse in-use edited row eventId');
    const afterCopy = applyV2Parts(edited, targetId, { ...(copy.jobUpdate && { listValue: copy.jobUpdate.historyRows }), rows: copy.rows });
    const stAfter = loadStore(afterCopy, V2); // must NOT throw DUPLICATE_ID!
    assert.equal(stAfter.historyIntegrity.get(targetId).whole, false);
  }
});

test('round 2 item 7: denial without blocker removal settles on next-day question, and blocker removal without denial recognizes retry', () => {
  const { snap, targetId } = cleanJobPair('R2-7 Corp', 'r2-7-corp', 964);
  const withApp = cloneV2(snap);
  const jInit = loadStore(withApp, V2).jobs.find((j) => j.jobId === targetId);
  const appId = ids.make(965);
  const appRow = encodeRecord('Applications', {
    applicationId: appId, jobId: targetId, batchId: ids.batch, runId: null, attemptId: null,
    channel: 'web', destination: jInit.url, state: 'parked', blockers: ['history'], answerIds: [],
    nextAction: 'confirm', referencesUsed: [], proofDevice: null, proofPath: '', letterPath: '',
    attemptedAt: null, mailDay: null, replyState: '', updatedAt: '2026-12-02T10:00:00Z',
    evidence: [{ at: '2026-12-02T10:00:00Z', kind: 'historyWarning', detail: 'site warning' }],
  }, withApp.tabs.Applications.pages[0].values[0], { version: 2 });
  withApp.tabs.Applications.pages[0].values.push(appRow);

  const st0 = loadStore(withApp, V2);
  const mark1 = buildHistoryMark(st0, st0.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
  const plan1 = planHistoryAnswer(st0, st0.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '', mark: mark1 }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(plan1.ok, true);
  assert.equal(plan1.warningDenials.length, 1);

  const appHeader = withApp.tabs.Applications.pages[0].values[0];
  const evCol = appHeader.indexOf('evidence');
  const blkCol = appHeader.indexOf('blockers');

  // Case A: ONLY denial evidence landed, 'history' blocker did NOT go -> next-day new question settles the blocker!
  const denyOnly = cloneV2(withApp);
  denyOnly.tabs.Applications.pages[0].values.at(-1)[evCol] = JSON.stringify(plan1.warningDenials[0].evidence);
  const stDenyOnly = loadStore(denyOnly, V2);
  const markNextDay = buildHistoryMark(stDenyOnly, stDenyOnly.jobs.find((j) => j.jobId === targetId), { now: '2026-12-04T10:00:00Z' });
  const planNextDay = planHistoryAnswer(stDenyOnly, stDenyOnly.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '', mark: markNextDay }, { now: '2026-12-04T10:01:00Z' });
  assert.equal(planNextDay.ok, true, planNextDay.reason);
  assert.equal(planNextDay.warningDenials.length, 1, 'next-day answer must clear lingering history blocker');
  assert.deepEqual(planNextDay.warningDenials[0].blockers, []);

  // Case B: ONLY blocker removal landed (evidence did NOT land) -> retry of mark1 is recognized, NOT STALE_MARK!
  const blkOnly = cloneV2(withApp);
  blkOnly.tabs.Applications.pages[0].values.at(-1)[blkCol] = JSON.stringify([]);
  const stBlkOnly = loadStore(blkOnly, V2);
  const retry1 = planHistoryAnswer(stBlkOnly, stBlkOnly.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '', mark: mark1 }, { now: '2026-12-04T10:00:00Z' });
  assert.equal(retry1.ok, true, `blocker-only partial save retry must succeed, got: ${retry1.reason}`);
  assert.equal(retry1.warningDenials.length, 1);
  assert.equal(retry1.warningDenials[0].entry.mark, mark1);
});

test('round 2 item 8: sparse position 20 is restored on re-find, and MAX_SAFE_INTEGER edited position does not break marks', () => {
  // Sparse position 20
  {
    const { snap, targetId } = cleanJobPair('R2-8A Corp', 'r2-8a-corp', 966);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const row20 = makeEventRow(jInit, { position: 20, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const sMissing = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [row20]), rows: [] });
    const st = loadStore(sMissing, V2);
    const plan = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
    ], { now: '2026-12-03T10:00:00Z' });
    assert.equal(plan.ok, true);
    assert.equal(plan.rows.length, 1);
    assert.equal(plan.rows[0].position, 20, 'sparse position 20 must be restored');
    assert.equal(plan.rows[0].eventId, row20.eventId, 'original ID at position 20 must be restored');
    assert.equal(plan.jobUpdate, null);
  }

  // Edited MAX_SAFE_INTEGER position must not steer nextPosition or invalidate marks
  {
    const { snap, targetId } = cleanJobPair('R2-8B Corp', 'r2-8b-corp', 968);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const row1 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const sBad = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [row1]), rows: [row1] });
    const ah = sBad.tabs.ApplicationHistory.pages[0].values;
    ah.at(-1)[ah[0].indexOf('position')] = Number.MAX_SAFE_INTEGER;

    const st = loadStore(sBad, V2);
    const job = st.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(st, job, { now: '2026-12-03T10:00:00Z' });
    assert.ok(parseHistoryMark(mark), `mark must be valid even with MAX_SAFE_INTEGER tampered row: ${mark}`);
    const ans = planHistoryAnswer(st, job, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(ans.ok, true, ans.reason);
    const sRepaired = applyV2Parts(sBad, targetId, { listValue: ans.jobUpdate.historyRows, rows: ans.rows });
    assert.equal(loadStore(sRepaired, V2).historyIntegrity.get(targetId).whole, true);
  }
});

test('round 2 item 9: uncertain is never a certain ending in a competing group and did-not-apply settles it', () => {
  const { snap, targetId, siblingId } = cleanJobPair('R2-9 Corp', 'r2-9-corp', 970);
  const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
  const e0 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
  const c1 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'confirmed', source: 'mail', replaces: [e0.eventId] });
  const c2 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'notApplied', confidence: 'confirmed', source: 'mail', replaces: [e0.eventId] });
  const sComp = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e0, c1, c2]), rows: [e0, c1, c2] });
  const st = loadStore(sComp, V2);
  const job = st.jobs.find((j) => j.jobId === targetId);
  const mark = buildHistoryMark(st, job, { now: '2026-12-03T10:00:00Z' });
  const plan = planHistoryAnswer(st, job, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(plan.ok, true);
  const sAfter = applyV2Parts(sComp, targetId, { listValue: plan.jobUpdate.historyRows, rows: plan.rows });
  const stAfter = loadStore(sAfter, V2);
  const jAfter = stAfter.jobs.find((j) => j.jobId === targetId);
  assert.equal(stAfter.historyIntegrity.get(targetId).whole, true);
  assert.equal(openHistory(jAfter), false, 'uncertain with confirmed confidence must be settled to notApplied');
  assert.equal(employerReservation(stAfter, stAfter.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, false);
});

test('round 2 item 10: Applications evidence cell exceeding 50,000 characters is refused naming only the job ID', () => {
  const { snap, targetId } = cleanJobPair('Secret Employer Name', 'secret-employer', 972);
  const withApp = cloneV2(snap);
  const jInit = loadStore(withApp, V2).jobs.find((j) => j.jobId === targetId);
  const bigEvidence = [
    { at: '2026-12-02T10:00:00Z', kind: 'historyWarning', detail: 'x'.repeat(49900) },
  ];
  const appRow = encodeRecord('Applications', {
    applicationId: ids.make(973), jobId: targetId, batchId: ids.batch, runId: null, attemptId: null,
    channel: 'web', destination: jInit.url, state: 'parked', blockers: ['history'], answerIds: [],
    nextAction: 'confirm', referencesUsed: [], proofDevice: null, proofPath: '', letterPath: '',
    attemptedAt: null, mailDay: null, replyState: '', updatedAt: '2026-12-02T10:00:00Z',
    evidence: bigEvidence,
  }, withApp.tabs.Applications.pages[0].values[0], { version: 2 });
  withApp.tabs.Applications.pages[0].values.push(appRow);

  const st = loadStore(withApp, V2);
  const job = st.jobs.find((j) => j.jobId === targetId);
  const mark = buildHistoryMark(st, job, { now: '2026-12-03T10:00:00Z' });
  const plan = planHistoryAnswer(st, job, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(plan.ok, false, 'Applications evidence cell > 50,000 chars must be refused');
  assert.equal(plan.code, 'HISTORY_ROWS_LIMIT');
  assert.equal(plan.jobId, targetId);
  assert.ok(plan.reason.includes(targetId));
  assert.ok(!plan.reason.includes('Secret Employer Name'), 'reason must not leak employer name');
});

test('round 2 item 11: only migration may write notKept; evidence, new jobs, and answers refuse it', () => {
  const { snap, targetId } = cleanJobPair('R2-11 Corp', 'r2-11-corp', 974);
  const st = loadStore(snap, V2);
  const job = st.jobs.find((j) => j.jobId === targetId);
  const nkEntry = { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: NOT_KEPT };

  const rNew = planNewJobHistory(job, [nkEntry], { now: '2026-12-03T10:00:00Z', version: 2 });
  assert.equal(rNew.ok, false, 'planNewJobHistory must refuse notKept');
  const rEv = planHistoryEvidence(st, job, [nkEntry], { now: '2026-12-03T10:00:00Z' });
  assert.equal(rEv.ok, false, 'planHistoryEvidence must refuse notKept');
  const mark = buildHistoryMark(st, job, { now: '2026-12-03T10:00:00Z' });
  const rAns = planHistoryAnswer(st, job, { outcome: 'applied', date: '2026-12-01', mark, confidence: NOT_KEPT }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(rAns.ok, false, 'planHistoryAnswer must refuse notKept');
});

test('round 2 item 12: errors and reasons never include employer names, cell text, or given values (only job ID)', () => {
  const { snap, targetId } = cleanJobPair('Private Employer Co', 'private-employer', 976);
  const st = loadStore(snap, V2);
  const job = st.jobs.find((j) => j.jobId === targetId);

  const rSize = planNewJobHistory(job, [{ source: 'PRIVATE_CELL_TEXT_123', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', role: 'y'.repeat(50001) }], { now: '2026-12-03T10:00:00Z', version: 2 });
  assert.equal(rSize.ok, false);
  assert.ok(rSize.reason.includes(targetId));
  assert.ok(!rSize.reason.includes('Private Employer Co'));
  assert.ok(!rSize.reason.includes('PRIVATE_CELL_TEXT_123'));

  const rBadAns = planHistoryAnswer(st, job, { outcome: 'SECRET_OUTCOME_XYZ', date: '', mark: '' }, { now: '2026-12-03T10:00:00Z' });
  assert.equal(rBadAns.ok, false);
  assert.ok(!rBadAns.reason.includes('SECRET_OUTCOME_XYZ'));

  assert.throws(
    () => planHistoryChange(st, job, { kind: 'SECRET_KIND_ABC' }, { now: '2026-12-03T10:00:00Z' }),
    (err) => err.code === 'MALFORMED' && !err.message.includes('SECRET_KIND_ABC'),
  );
});

test('round 2 item 13: version 1 loadStore and openSheet refuse in the exact same order and code as 4a64a86', () => {
  // Combination 1: malformed Profile (unknown key) + missing Replies -> INCOMPLETE_READ (Replies checked before parseProfile)
  const s1 = snapshot();
  s1.tabs.Profile.pages[0].values.push(['unknownKey', 'x', 'global', 'setup', NOW]);
  delete s1.tabs.Replies;
  assert.throws(() => loadStore(s1), (e) => e.code === 'INCOMPLETE_READ', 'malformed Profile + missing Replies must give INCOMPLETE_READ');

  // Combination 2: malformed Profile + missing Jobs heading -> HEADERS (Jobs headers checked before parseProfile)
  const s2 = snapshot();
  s2.tabs.Profile.pages[0].values.push(['unknownKey', 'x', 'global', 'setup', NOW]);
  s2.tabs.Jobs.pages[0].values[0][1] = 'wrongHeader';
  assert.throws(() => loadStore(s2), (e) => e.code === 'HEADERS', 'malformed Profile + missing Jobs heading must give HEADERS');

  // Combination 3: Profile-only openSheet without root when Jobs has a bad heading -> HEADERS (proven checks WORK_TABS, not only Profile)
  const s3 = snapshot();
  s3.tabs.Jobs.pages[0].values[0][1] = 'wrongHeader';
  const r3 = openSheet({ tabs: s3.tabs }, { now: NOW }, { tabs: ['Profile'] });
  assert.equal(r3.ok, false);
  assert.equal(r3.code, 'HEADERS', `Profile-only openSheet without root must report Jobs HEADERS, got ${JSON.stringify(r3)}`);
});

test('round 2 item 14: old cell parsing accepts everything version 1 reads (such as numeric dates)', () => {
  const { snap, targetId, siblingId } = cleanJobPair('R2-14 Corp', 'r2-14-corp', 978);
  const oldWithNumericDate = JSON.stringify([{ source: 'mail', date: 20261201, outcome: 'applied', confidence: 'confirmed' }]);
  // Verify v1 loads this cell cleanly
  const v1Snap = snapshot();
  const jh = v1Snap.tabs.Jobs.pages[0].values[0];
  v1Snap.tabs.Jobs.pages[0].values[1][jh.indexOf('history')] = oldWithNumericDate;
  assert.doesNotThrow(() => loadStore(v1Snap));

  // v2 old-cell copy must also read and copy it (NOT refuse as UNPARSEABLE_OLD_HISTORY!)
  const sOld = editJobCell(snap, targetId, 'history', oldWithNumericDate);
  const st = loadStore(sOld, V2);
  const copy = planOldCellCopy(st, st.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
  assert.equal(copy.ok, true);
  assert.equal(copy.unparseableOldCell, undefined);
  assert.equal(copy.rows.length, 1, 'numeric-date old entry must be copied');
  assert.equal(copy.rows[0].date, '20261201');
  const sCopied = applyV2Parts(sOld, targetId, { listValue: copy.jobUpdate.historyRows, rows: copy.rows });
  const stCopied = loadStore(sCopied, V2);
  const mark = buildHistoryMark(stCopied, stCopied.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:05:00Z' });
  const ans = planHistoryAnswer(stCopied, stCopied.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:06:00Z' });
  assert.equal(ans.ok, true, ans.reason);
  const sAfter = applyV2Parts(sCopied, targetId, { listValue: ans.jobUpdate.historyRows, rows: ans.rows });
  const stAfter = loadStore(sAfter, V2);
  assert.equal(stAfter.historyIntegrity.get(targetId).whole, true);
  assert.equal(employerReservation(stAfter, stAfter.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);
});

test('round 2 item 16: mutation-killing assertions (absent history column, employer-only hold, undated ending on still-open, mark day, wrong-ID isolation, baseDigest isolation)', () => {
  // 16a. Dropping loaded history when old history column is absent
  {
    const { snap, targetId, siblingId } = cleanJobPair('R2-16A Corp', 'r2-16a-corp', 979);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const e1 = makeEventRow(jInit, { position: 1, date: '2026-11-20', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const withRow = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e1]), rows: [e1] });
    // Strip the frozen `history` column completely from Jobs!
    const jVals = withRow.tabs.Jobs.pages[0].values;
    const hCol = jVals[0].indexOf('history');
    assert.ok(hCol >= 0);
    for (const row of jVals) row.splice(hCol, 1);
    assert.equal(jVals[0].includes('history'), false, 'old history column must be absent');

    const st = loadStore(withRow, V2);
    const job = st.jobs.find((j) => j.jobId === targetId);
    assert.equal(st.historyIntegrity.get(targetId).whole, true);
    assert.deepEqual(job.history, [{ source: 'mail', date: '2026-11-20', outcome: 'applied', confidence: 'confirmed' }]);
    assert.equal(openHistory(job), true);
    assert.equal(priorAttempt(st, job)?.reason, 'applied');
    assert.equal(employerReservation(st, st.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);
  }

  // 16b. Hold on employer-only job (no postingId, url, or aliases)
  {
    const snap = snapshotV2();
    const empJobId = ids.make(980);
    const sibId = ids.make(981);
    const headers = snap.tabs.Jobs.pages[0].values[0];
    snap.tabs.Jobs.pages[0].values.push(
      encodeRecord('Jobs', {
        jobId: empJobId, employer: 'EmpOnly Corp', employerKey: 'emponly-corp', title: 'Prior', location: '',
        postingId: '', url: '', aliases: [], source: 'mail', checkedAt: null, verification: '',
        payMin: null, payMax: null, currency: '', period: '', basis: '', fit: '', reason: '',
        listId: null, number: null, selected: false, dismissed: false,
        history: '', applicationStatus: '', employerHistory: '', historyRows: '',
      }, headers, { version: 2 }),
      encodeRecord('Jobs', {
        jobId: sibId, employer: 'EmpOnly Corp', employerKey: 'emponly-corp', title: 'Open Role', location: 'Remote',
        postingId: 'EO-1', url: 'https://example.test/eo/1', aliases: [], source: 'fixture', checkedAt: NOW, verification: 'verified',
        payMin: null, payMax: null, currency: '', period: '', basis: '', fit: 'strong', reason: 'fit',
        listId: ids.list, number: 99, selected: false, dismissed: false,
        history: '', applicationStatus: '', employerHistory: '', historyRows: oldHistoryDigest(''),
      }, headers, { version: 2 }),
    );
    const st = loadStore(snap, V2);
    const empJob = st.jobs.find((j) => j.jobId === empJobId);
    const sib = st.jobs.find((j) => j.jobId === sibId);
    assert.equal(postingMatchFor(empJob, { confidence: 'confirmed' }), 'employerOnly');
    assert.equal(st.historyIntegrity.get(empJobId).whole, false);
    assert.equal(openHistory(empJob), true);
    assert.equal(employerReservation(st, sib, { now: '2026-12-05T00:00:00Z' }).reserved, true);
    const exempt = { ...st, profile: { ...st.profile, onePerEmployer: false } };
    assert.equal(employerReservation(exempt, sib, { now: '2026-12-05T00:00:00Z' }).reserved, true);
  }

  // 16c. Undated ending must be replaced by "still open" repair (not left current)
  {
    const { snap, targetId, siblingId } = cleanJobPair('R2-16C Corp', 'r2-16c-corp', 982);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eUndatedEnd = makeEventRow(jInit, { position: 2, date: '', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    const sPre = applyV2Parts(snap, targetId, { listValue: '', rows: [eApp, eUndatedEnd] });
    const st = loadStore(sPre, V2);
    const job = st.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(st, job, { now: '2026-12-03T10:00:00Z' });
    const plan = planHistoryAnswer(st, job, { outcome: 'applied', date: '2026-12-03', mark }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(plan.ok, true);
    const sAfter = applyV2Parts(sPre, targetId, { listValue: plan.jobUpdate.historyRows, rows: plan.rows });
    const stAfter = loadStore(sAfter, V2);
    const current = stAfter.historyIntegrity.get(targetId).currentRows;
    assert.equal(stAfter.historyIntegrity.get(targetId).whole, true);
    assert.equal(current.some((r) => r.eventId === eUndatedEnd.eventId), false, 'undated ending must NOT be left current by still-open');
    assert.deepEqual(current.map((r) => r.outcome), ['applied', 'applied']);
    assert.equal(employerReservation(stAfter, stAfter.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);
  }

  // 16d. Mark uses the real day from `now` (not hardcoded Dec 3, 2026)
  {
    const { snap, targetId } = cleanJobPair('R2-16D Corp', 'r2-16d-corp', 984);
    const st = loadStore(snap, V2);
    const job = st.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(st, job, { now: '2026-12-09T10:00:00Z' });
    assert.equal(parseHistoryMark(mark).day, '2026-12-09');
    const plan = planHistoryAnswer(st, job, { outcome: 'applied', date: '', mark }, { now: '2026-12-10T10:00:00Z' });
    assert.equal(plan.ok, true);
    assert.equal(plan.rows[0].date, '2026-12-09', 'undated answer must get the real day from the mark');
  }

  // 16e. Isolated wrong-ID check (historyRows matches the bad row's exact token!)
  {
    const { snap, targetId, siblingId } = cleanJobPair('R2-16E Corp', 'r2-16e-corp', 986);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const good = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    const badId = `${good.eventId.slice(0, -1)}${good.eventId.at(-1) === '0' ? '1' : '0'}`;
    const badRow = { ...good, eventId: badId };
    // Explicitly match historyRows to badRow's token so ONLY the eventId === eventIdFor check catches it!
    const sBad = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [badRow]), rows: [badRow] });
    const st = loadStore(sBad, V2);
    assert.equal(st.historyIntegrity.get(targetId).whole, false, 'wrong eventId must hold even when historyRows lists its token');
    assert.equal(st.historyIntegrity.get(targetId).badIdRows.length, 1);
    assert.equal(employerReservation(st, st.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);
  }

  // 16f. Isolated baseDigest check on mark (mutated baseDigest with intact listDigest is refused)
  {
    const { snap, targetId } = cleanJobPair('R2-16F Corp', 'r2-16f-corp', 988);
    const st = loadStore(snap, V2);
    const job = st.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(st, job, { now: '2026-12-03T10:00:00Z' });
    const p = mark.split(':');
    assert.equal(p.length, 7);
    const badBase = `${p[0]}:${p[1]}:${p[2]}:${p[3]}:${p[4]}:${p[5]}:${p[6].slice(0, -1)}${p[6].at(-1) === '0' ? '1' : '0'}`;
    assert.ok(parseHistoryMark(badBase), 'mutated baseDigest must still be syntactically valid');
    const res = planHistoryAnswer(st, job, { outcome: 'applied', date: '2026-12-03', mark: badBase }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(res.ok, false, 'tampered baseDigest must be refused even when listDigest matches');
    assert.equal(res.code, 'STALE_MARK');
  }
});

// ---- Round 3 design (D1-D4) and items 1-7 ----

test('round 3 D1-D4: 8 application warning records, unlisted ending kept by D1, denial carries date, and every subset completes cleanly with no duplicate denials', () => {
  // 8 application records with site warnings (must work without any 6-record limit!)
  const { snap, targetId } = cleanJobPair('R3-D2 Corp', 'r3-d2-corp', 1001);
  const with8 = cloneV2(snap);
  const jInit = loadStore(with8, V2).jobs.find((j) => j.jobId === targetId);
  const appHeader = with8.tabs.Applications.pages[0].values[0];
  const appIds = [];
  for (let i = 0; i < 8; i += 1) {
    const aId = ids.make(1010 + i);
    appIds.push(aId);
    with8.tabs.Applications.pages[0].values.push(encodeRecord('Applications', {
      applicationId: aId, jobId: targetId, batchId: ids.batch, runId: null, attemptId: null,
      channel: 'web', destination: jInit.url, state: 'parked', blockers: ['history'], answerIds: [],
      nextAction: 'confirm', referencesUsed: [], proofDevice: null, proofPath: '', letterPath: '',
      attemptedAt: null, mailDay: null, replyState: '', updatedAt: '2026-12-02T10:00:00Z',
      evidence: [{ at: '2026-12-02T10:00:00Z', kind: 'historyWarning', detail: `warn-${i}` }],
    }, appHeader, { version: 2 }));
  }
  const st0 = loadStore(with8, V2);
  const mark = buildHistoryMark(st0, st0.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
  const targetPlan = planHistoryAnswer(st0, st0.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '2026-12-03', mark }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(targetPlan.ok, true, targetPlan.reason);
  assert.equal(targetPlan.warningDenials.length, 8);
  // Denial entry must carry the answer's date!
  assert.equal(targetPlan.warningDenials[0].entry.date, '2026-12-03', 'denial entry must hold answerDate');

  // Partial save: remove blocker on ALL 8 apps without writing any denial evidence!
  const blkOnlyAll8 = applyV2Parts(with8, targetId, { warningBlocker: targetPlan.warningDenials });
  const stBlk8 = loadStore(blkOnlyAll8, V2);
  const retry8 = planHistoryAnswer(stBlk8, stBlk8.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '2026-12-03', mark }, { now: '2026-12-04T10:00:00Z' });
  assert.equal(retry8.ok, true, `8-app blocker-only retry must succeed without 6-record limit: ${retry8.reason}`);
  assert.equal(retry8.warningDenials.length, 8);

  // Partial save: ONLY warningEvidence landed on app 0 -> another date MUST be refused!
  const evOnly0 = applyV2Parts(with8, targetId, { warningEvidence: [targetPlan.warningDenials[0]] });
  const stEv0 = loadStore(evOnly0, V2);
  const diffDateOnDenial = planHistoryAnswer(stEv0, stEv0.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '2026-12-02', mark }, { now: '2026-12-04T10:00:00Z' });
  assert.equal(diffDateOnDenial.ok, false, 'once denial evidence landed, another answer date must be refused');
  assert.equal(diffDateOnDenial.code, 'STALE_MARK');

  // Complete save retry returns nothing (0 rows, null jobUpdate, 0 warningDenials)
  const doneSnap = applyV2Parts(with8, targetId, { warningUpdate: targetPlan.warningDenials });
  const stDone = loadStore(doneSnap, V2);
  const retryDone = planHistoryAnswer(stDone, stDone.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '2026-12-03', mark }, { now: '2026-12-04T10:00:00Z' });
  assert.equal(retryDone.ok, true);
  assert.equal(retryDone.rows.length, 0);
  assert.equal(retryDone.jobUpdate, null);
  assert.equal(retryDone.warningDenials.length, 0, 'complete save retry must return 0 denials');
});

test('round 3 item 1: known evidence matches v1 current history + all job endings (including repaired edited ending), never middle-of-chain application or wrong-ID row in held job', () => {
  // 1a. Whole job with an edited Dec 3 rejection replaced by "still open" Dec 2 -> re-found rejection must NOT free employer
  {
    const { snap, targetId, siblingId } = cleanJobPair('R3-1A Corp', 'r3-1a-corp', 1020);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eRej = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail', role: '' });
    const sPre = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp, eRej]), rows: [eApp, eRej] });
    // Edit Dec 3 rejection's role in place!
    const ah = sPre.tabs.ApplicationHistory.pages[0].values;
    ah.at(-1)[ah[0].indexOf('role')] = 'Edited Role';
    const stPre = loadStore(sPre, V2);
    assert.equal(stPre.historyIntegrity.get(targetId).whole, false);
    const mark = buildHistoryMark(stPre, stPre.jobs.find((j) => j.jobId === targetId), { now: '2026-12-02T10:00:00Z' });
    const rep = planHistoryAnswer(stPre, stPre.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark }, { now: '2026-12-02T10:01:00Z' });
    assert.equal(rep.ok, true, rep.reason);
    const sWhole = applyV2Parts(sPre, targetId, { listValue: rep.jobUpdate.historyRows, rows: rep.rows });
    const stWhole = loadStore(sWhole, V2);
    assert.equal(stWhole.historyIntegrity.get(targetId).whole, true);
    const ev = planHistoryEvidence(stWhole, stWhole.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', role: '' },
    ], { now: '2026-12-04T10:00:00Z' });
    assert.equal(ev.ok, true);
    assert.equal(ev.rows.length, 0, 'repaired edited rejection found again in whole job must be known and not undo still-open');
    assert.equal(employerReservation(stWhole, stWhole.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);
  }

  // 1b. Middle-of-chain application is NOT known (matches v1): undated uncertain -> "still open" -> "rejected" -> undated application MUST be added and stay open!
  {
    const { snap, targetId, siblingId } = cleanJobPair('R3-1B Corp', 'r3-1b-corp', 1022);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eUnc = makeEventRow(jInit, { position: 1, date: '', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const s0 = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eUnc]), rows: [eUnc] });
    // Answer 1: "still open" (applied, undated row replaced with applied)
    const st0 = loadStore(s0, V2);
    const m1 = buildHistoryMark(st0, st0.jobs.find((j) => j.jobId === targetId), { now: '2026-12-01T10:00:00Z' });
    const a1 = planHistoryAnswer(st0, st0.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '', mark: m1 }, { now: '2026-12-01T10:01:00Z' });
    assert.equal(a1.ok, true);
    const s1 = applyV2Parts(s0, targetId, { listValue: a1.jobUpdate.historyRows, rows: a1.rows });
    // Answer 2: "rejected"
    const st1 = loadStore(s1, V2);
    const m2 = buildHistoryMark(st1, st1.jobs.find((j) => j.jobId === targetId), { now: '2026-12-02T10:00:00Z' });
    const a2 = planHistoryAnswer(st1, st1.jobs.find((j) => j.jobId === targetId), { outcome: 'rejected', date: '2026-12-02', mark: m2 }, { now: '2026-12-02T10:01:00Z' });
    assert.equal(a2.ok, true);
    const s2 = applyV2Parts(s1, targetId, { listValue: a2.jobUpdate.historyRows, rows: a2.rows });
    const st2 = loadStore(s2, V2);
    assert.equal(st2.historyIntegrity.get(targetId).whole, true);
    // Verify v1 ALSO adds undated applied here!
    const v1After = planHistoryEvidence(st2, { ...st2.jobs.find((j) => j.jobId === targetId) }, [
      { source: 'mail', date: '', outcome: 'applied', confidence: 'confirmed' },
    ], { now: '2026-12-03T10:00:00Z', version: 1 });
    assert.equal(v1After.history.some((h) => h.outcome === 'applied' && h.date === ''), true, 'v1 adds undated application');
    // Now v2 MUST ALSO add the undated application and keep the job open!
    const ev2 = planHistoryEvidence(st2, st2.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '', outcome: 'applied', confidence: 'confirmed' },
    ], { now: '2026-12-03T10:00:00Z' });
    assert.equal(ev2.ok, true);
    assert.equal(ev2.rows.length, 1, 'middle-of-chain application must NOT be treated as known; must be added like v1');
    const s3 = applyV2Parts(s2, targetId, { listValue: ev2.jobUpdate.historyRows, rows: ev2.rows });
    const st3 = loadStore(s3, V2);
    assert.equal(st3.historyIntegrity.get(targetId).whole, true);
    assert.equal(openHistory(st3.jobs.find((j) => j.jobId === targetId)), true);
    assert.equal(employerReservation(st3, st3.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);
  }

  // 1c. In a held job, rows with a wrong ID cover nothing
  {
    const { snap, targetId } = cleanJobPair('R3-1C Corp', 'r3-1c-corp', 1023);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eRej = makeEventRow(jInit, { position: 1, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    const badRej = { ...eRej, eventId: `${eRej.eventId.slice(0, -1)}${eRej.eventId.at(-1) === '0' ? '1' : '0'}` };
    const sHeld = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [badRej]), rows: [badRej] });
    const stHeld = loadStore(sHeld, V2);
    assert.equal(stHeld.historyIntegrity.get(targetId).whole, false);
    const ev = planHistoryEvidence(stHeld, stHeld.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed' },
    ], { now: '2026-12-04T10:00:00Z' });
    assert.equal(ev.ok, true);
    assert.equal(ev.rows.length, 1, 'wrong-ID row in held job must cover nothing');
  }
});

test('round 3 item 2: schemaVersion "02" is parsed identically by profile, store, context, and claude-reads', (t) => {
  const { snap, targetId, siblingId } = cleanJobPair('R3-2 Corp', 'r3-2-corp', 1024);
  const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
  const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  const sWithApp = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp]), rows: [eApp] });
  // Set schemaVersion to "02" in Profile!
  const pRow = sWithApp.tabs.Profile.pages[0].values.find((r, i) => i > 0 && r[0] === 'schemaVersion');
  pRow[1] = '02';

  // With versions: [1], "02" is still refused with SCHEMA_VERSION!
  assert.throws(() => loadStore(sWithApp, { versions: [1] }), (e) => e.code === 'SCHEMA_VERSION');
  // Default [1, 2] MUST load ApplicationHistory (NOT empty history / free employer)!
  const st = loadStore(sWithApp);
  assert.equal(st.profile.schemaVersion, 2);
  assert.equal(st.jobs.find((j) => j.jobId === targetId).history.length, 1, 'schemaVersion "02" must load v2 ApplicationHistory');
  assert.equal(employerReservation(st, st.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);

  // context.openSheet with "02" refuses with versions: [1] and loads v2 by default
  const root = mkdtempSync(join(tmpdir(), 'tapjob-r3-02-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const lockRoot = join(root, 'locks');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  const me = 'person@example.test';
  const binding = { profileId: ids.profile, deviceId: ids.device, mailbox: me, sheetId: ids.sheet, writerEpoch: 1, active: true };
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify(binding));
  const baseInput = { root: project, accounts: [me], file: { id: ids.sheet, owner: me, sharedWith: [], trashed: false }, tabs: sWithApp.tabs };
  const refused = openSheet(baseInput, { now: NOW, lockRoot }, { versions: [1] });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'SCHEMA_VERSION');
  const opened = openSheet(baseInput, { now: NOW, lockRoot });
  assert.equal(opened.ok, true, opened.reason);
  assert.equal(opened.store.jobs.find((j) => j.jobId === targetId).history.length, 1, 'openSheet must load v2 ApplicationHistory for "02"');

  // claude-reads wholeAnswer/takeRead treats "02" as version 2 (requires ApplicationHistory!)
  const connector = createClaudeConnector({ address: me });
  const all = recordsV2();
  all.Profile = all.Profile.map((r) => (r.key === 'schemaVersion' ? { ...r, value: '02' } : r));
  const tabsWithoutHist = schema.TAB_NAMES.map((title, i) => ({
    sheetId: i + 1, title, rowCount: 1000, rows: sheetValues(title, all[title] ?? [], { version: 2 }),
  }));
  const sheet = connector.add(me, 'Tapjob - 02 missing hist', { tabs: tabsWithoutHist });
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify({ ...binding, sheetId: sheet.id }));
  const req = { spreadsheetId: sheet.id, includeGridData: true, fields: READ_FIELDS };
  const raw = connector.call('get_spreadsheet', req);
  const kept = keepRead({
    session_id: 'sess-02', transcript_path: join(root, 'sess-02.jsonl'), cwd: project,
    hook_event_name: 'PostToolUse', tool_name: SHEETS_READ, tool_input: req, tool_response: raw,
    tool_use_id: 'toolu_02',
  }, { project, now: NOW, lockRoot }).hookSpecificOutput.updatedMCPToolOutput;
  assert.ok(kept.includes('Kept'));
  const read = /Its name is "([\w-]+)"/.exec(kept)[1];
  const taken = takeRead({ root: project, read }, { session: 'sess-02', now: NOW, lockRoot }, { project });
  assert.equal(taken.refusal?.ok, false, 'claude-reads must require ApplicationHistory when schemaVersion is "02"');
  assert.match(taken.refusal.reason, /ApplicationHistory/);
});

test('round 3 item 3: restoring a deleted row named in another job damaged replaces gives a new position instead of crashing the whole Sheet', () => {
  const { snap, targetId, siblingId } = cleanJobPair('R3-3 Corp', 'r3-3-corp', 1026);
  const stInit = loadStore(snap, V2);
  const jobA = stInit.jobs.find((j) => j.jobId === targetId);
  const jobB = stInit.jobs.find((j) => j.jobId === siblingId);
  const eA = makeEventRow(jobA, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  // Job A has eA listed in historyRows, but eA was deleted from ApplicationHistory.
  // Job B has a damaged row whose `replaces` names eA.eventId!
  const damagedB = makeEventRow(jobB, { position: 1, date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed', source: 'mail', replaces: [eA.eventId] });
  let sPre = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eA]), rows: [] });
  sPre = applyV2Parts(sPre, siblingId, { listValue: formatHistoryRows('', [damagedB]), rows: [damagedB] });

  const stPre = loadStore(sPre, V2); // loads cleanly right now because eA is missing
  const plan = planHistoryEvidence(stPre, stPre.jobs.find((j) => j.jobId === targetId), [
    { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
  ], { now: '2026-12-03T10:00:00Z' });
  assert.equal(plan.ok, true, plan.reason);
  assert.equal(plan.rows.length, 1);
  assert.notEqual(plan.rows[0].eventId, eA.eventId, 'must NOT restore eA.eventId when another job names it in replaces');
  const sAfter = applyV2Parts(sPre, targetId, { ...(plan.jobUpdate && { listValue: plan.jobUpdate.historyRows }), rows: plan.rows });
  // Whole Sheet MUST still load cleanly (no cross-job REFERENCE crash)!
  assert.doesNotThrow(() => loadStore(sAfter, V2), 'whole Sheet must load without cross-job REFERENCE stop');
});

test('round 3 item 4: real old-cell entry with source "history check" copies cleanly, while old-cell "notKept" is refused as unreadable', () => {
  // Real old entry with source "history check" copies and settles cleanly
  {
    const { snap, targetId, siblingId } = cleanJobPair('R3-4A Corp', 'r3-4a-corp', 1028);
    const oldJson = JSON.stringify([
      { source: 'history check', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
    ]);
    const sOld = editJobCell(snap, targetId, 'history', oldJson);
    const st0 = loadStore(sOld, V2);
    const copy = planOldCellCopy(st0, st0.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
    assert.equal(copy.ok, true, `old cell with "history check" must copy cleanly: ${copy.reason}`);
    assert.equal(copy.rows.length, 1);
    const sCopied = applyV2Parts(sOld, targetId, { listValue: copy.jobUpdate.historyRows, rows: copy.rows });
    const stCopied = loadStore(sCopied, V2);
    const mark = buildHistoryMark(stCopied, stCopied.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:05:00Z' });
    const ans = planHistoryAnswer(stCopied, stCopied.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:06:00Z' });
    assert.equal(ans.ok, true, ans.reason);
    const sSettled = applyV2Parts(sCopied, targetId, { listValue: ans.jobUpdate.historyRows, rows: ans.rows });
    const stSettled = loadStore(sSettled, V2);
    assert.equal(stSettled.historyIntegrity.get(targetId).whole, true);
    assert.equal(employerReservation(stSettled, stSettled.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);
  }

  // Old cell containing confidence "notKept" counts as unreadable: held, copy refused with UNPARSEABLE_OLD_HISTORY, answer refused, message names only jobId
  {
    const { snap, targetId, siblingId } = cleanJobPair('R3-4B SecretCo', 'r3-4b-secretco', 1029);
    const oldJson = JSON.stringify([
      { source: 'mail', date: '2026-12-02', outcome: 'applied', confidence: NOT_KEPT },
    ]);
    // Even if historyRows matches oldHistoryDigest(oldJson), unreadable old cell MUST hold the job!
    const sOld = editJobCell(editJobCell(snap, targetId, 'history', oldJson), targetId, 'historyRows', oldHistoryDigest(oldJson));
    const st0 = loadStore(sOld, V2);
    assert.equal(st0.historyIntegrity.get(targetId).whole, false, 'old cell with notKept must hold the job');
    assert.equal(employerReservation(st0, st0.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);

    const copy = planOldCellCopy(st0, st0.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
    assert.equal(copy.ok, false, 'copying old cell containing notKept must be refused');
    assert.equal(copy.code, 'UNPARSEABLE_OLD_HISTORY');
    assert.equal(copy.jobId, targetId);
    assert.ok(copy.reason.includes(targetId));
    assert.equal(copy.reason.includes('R3-4B SecretCo'), false);
    assert.equal(copy.reason.includes('notKept'), false);

    const mark = buildHistoryMark(st0, st0.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:05:00Z' });
    const ans = planHistoryAnswer(st0, st0.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:06:00Z' });
    assert.equal(ans.ok, false, 'answering job with notKept in old cell must be refused');
    assert.equal(ans.code, 'UNPARSEABLE_OLD_HISTORY');
    assert.equal(ans.jobId, targetId);
  }
});

test('round 3 item 5: MISSING_ROW_SEARCH_LIMIT (5000) restores sparse position 4500, adds missing row past 5000 as new row, and never refuses position 5001', () => {
  // Sparse position 4500 restored
  const { snap, targetId } = cleanJobPair('R3-5 Corp', 'r3-5-corp', 1030);
  const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
  const row4500 = makeEventRow(jInit, { position: 4500, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  const sMissing = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [row4500]), rows: [] });
  const stMiss = loadStore(sMissing, V2);
  const restored = planHistoryEvidence(stMiss, stMiss.jobs.find((j) => j.jobId === targetId), [
    { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
  ], { now: '2026-12-03T10:00:00Z' });
  assert.equal(restored.ok, true);
  assert.equal(restored.rows[0].position, 4500, 'sparse position 4500 must be restored');
  assert.equal(restored.rows[0].eventId, row4500.eventId);

  // Missing row beyond search limit (position 5005): added as new row, and one answer repairs the job!
  const row5005 = makeEventRow(jInit, { position: 5005, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  const sBeyond = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [row5005]), rows: [] });
  const stBeyond = loadStore(sBeyond, V2);
  const added = planHistoryEvidence(stBeyond, stBeyond.jobs.find((j) => j.jobId === targetId), [
    { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
  ], { now: '2026-12-03T10:00:00Z' });
  assert.equal(added.ok, true, added.reason);
  assert.equal(added.rows.length, 1);
  assert.notEqual(added.rows[0].eventId, row5005.eventId);
  const sAdded = applyPlanSave(sBeyond, targetId, added);
  const stAdded = loadStore(sAdded, V2);
  assert.equal(stAdded.historyIntegrity.get(targetId).whole, false);
  const mRep = buildHistoryMark(stAdded, stAdded.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T11:00:00Z' });
  const ansRep = planHistoryAnswer(stAdded, stAdded.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-03', mark: mRep }, { now: '2026-12-03T11:01:00Z' });
  assert.equal(ansRep.ok, true, ansRep.reason);
  assert.equal(loadStore(applyPlanSave(sAdded, targetId, ansRep), V2).historyIntegrity.get(targetId).whole, true);
});

test('round 3 item 6: returned evidence retry keeps expectedWhole so it can itself be repeated', () => {
  const { snap, targetId } = cleanJobPair('R3-6 Corp', 'r3-6-corp', 1032);
  const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
  const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  const eClose = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'closed', confidence: 'confirmed', source: 'mail' });
  const sGap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp, eClose]), rows: [eApp] });
  const st0 = loadStore(sGap, V2);
  const entries = [
    { source: 'mail', date: '2026-12-03', outcome: 'closed', confidence: 'confirmed' },
    { source: 'mail', date: '2026-12-04', outcome: 'applied', confidence: 'confirmed' },
  ];
  const plan = planHistoryEvidence(st0, st0.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-05T10:00:00Z' });
  assert.equal(plan.ok, true);
  const [save1] = plan.saves;
  assert.equal(save1.expectedWhole, false);
  // Partial save1 (list only), repeat save1 -> returned retry MUST preserve expectedWhole: false so repeating the retry also works!
  const sListOnly = applyV2Parts(sGap, targetId, { listValue: save1.jobUpdate.historyRows });
  const stMid = loadStore(sListOnly, V2);
  const retry1 = planHistoryEvidence(stMid, stMid.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-05T10:05:00Z', repeating: save1 });
  assert.equal(retry1.ok, true, retry1.reason);
  assert.equal(retry1.expectedWhole, false, 'returned retry must preserve expectedWhole');
  const retry2 = planHistoryEvidence(stMid, stMid.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-05T10:10:00Z', repeating: retry1 });
  assert.equal(retry2.ok, true, `repeating a retry must succeed: ${retry2.reason}`);
});

test('round 3 item 7: changing a replaced row ID, repairing twice, and restoring the ID must hold the job (full eventId in row digest)', () => {
  const { snap, targetId, siblingId } = cleanJobPair('R3-7 Corp', 'r3-7-corp', 1034);
  const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
  const e1 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  const e2 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', source: 'mail', replaces: [e1.eventId] });
  let s = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e1, e2]), rows: [e1, e2] });
  // Change e1's last hex char (keeping first 12 hex chars and content identical!)
  const tamperedId = `${e1.eventId.slice(0, -1)}${e1.eventId.at(-1) === '0' ? '1' : '0'}`;
  const setRowId = (sn, fromId, toId) => {
    const out = cloneV2(sn);
    const vals = out.tabs.ApplicationHistory.pages[0].values;
    const idCol = vals[0].indexOf('eventId');
    const row = vals.find((r, i) => i > 0 && r[idCol] === fromId);
    assert.ok(row);
    row[idCol] = toId;
    return out;
  };
  s = setRowId(s, e1.eventId, tamperedId);
  // Repair #1 (notApplied)
  const st1 = loadStore(s, V2);
  const m1 = buildHistoryMark(st1, st1.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
  const r1 = planHistoryAnswer(st1, st1.jobs.find((j) => j.jobId === targetId), { outcome: 'rejected', date: '2026-12-03', mark: m1 }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(r1.ok, true, r1.reason);
  s = applyV2Parts(s, targetId, { listValue: r1.jobUpdate.historyRows, rows: r1.rows });
  assert.equal(loadStore(s, V2).historyIntegrity.get(targetId).whole, true);
  // Repair #2 (blank list then repair again so tamperedId is a replaced row listed in historyRows)
  s = editJobCell(s, targetId, 'historyRows', '');
  const st2 = loadStore(s, V2);
  const m2 = buildHistoryMark(st2, st2.jobs.find((j) => j.jobId === targetId), { now: '2026-12-04T10:00:00Z' });
  const r2 = planHistoryAnswer(st2, st2.jobs.find((j) => j.jobId === targetId), { outcome: 'rejected', date: '2026-12-04', mark: m2 }, { now: '2026-12-04T10:01:00Z' });
  assert.equal(r2.ok, true, r2.reason);
  s = applyV2Parts(s, targetId, { listValue: r2.jobUpdate.historyRows, rows: r2.rows });
  assert.equal(loadStore(s, V2).historyIntegrity.get(targetId).whole, true);
  // Restore e1's original eventId -> MUST NOT match historyRows! Job MUST be held!
  const sRestored = setRowId(s, tamperedId, e1.eventId);
  const stRestored = loadStore(sRestored, V2);
  assert.equal(stRestored.historyIntegrity.get(targetId).whole, false, 'restoring replaced row ID must fail full-ID digest check and hold job');
  assert.equal(employerReservation(stRestored, stRestored.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);
});


test('round 3 D4 + round 4 item 7a: all 13 repair kinds run all 5 Verify follow-ups after every subset (no sampling), plus 8-app plain test', () => {
  const makeApp = (appId, jobId, url, { blockers = ['history'], evidence = [{ at: '2026-12-02T10:00:00Z', kind: 'historyWarning', detail: 'site warning' }], updatedAt = '2026-12-02T10:00:00Z' } = {}) => ({
    applicationId: appId, jobId, batchId: ids.batch, runId: null, attemptId: null,
    channel: 'web', destination: url, state: 'parked', blockers, answerIds: [],
    nextAction: 'confirm', referencesUsed: [], proofDevice: null, proofPath: '', letterPath: '',
    attemptedAt: null, mailDay: null, replyState: '', updatedAt, evidence,
  });

  // Run ALL 5 Verify follow-ups (deleted row, changed row, repeat to exact cells, late older save,
  // second answer with alt outcome + alt date) after EVERY subset (0..2^k-1, ZERO sampling).
  const checkAllFollowUps = (label, baseSnap, targetId, siblingId, { outcome, altOutcome, date = '', altDate = '2026-12-02', earlierJson } = {}) => {
    const st0 = loadStore(baseSnap, V2);
    const j0 = st0.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(st0, j0, { now: '2026-12-03T10:00:00Z' });
    const plan = planHistoryAnswer(st0, j0, { outcome, date, mark }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(plan.ok, true, `${label} (${outcome}): initial plan failed: ${plan.reason}`);
    const parts = [];
    if (plan.jobUpdate) parts.push({ kind: 'list', value: plan.jobUpdate.historyRows });
    for (const row of plan.rows) parts.push({ kind: 'row', row });
    for (const d of (plan.warningDenials ?? [])) {
      if (d.writeEvidence !== false) parts.push({ kind: 'warningEvidence', denials: [d] });
      if (d.writeBlocker !== false) parts.push({ kind: 'warningBlocker', denials: [d] });
    }
    const counts = verifySubsetMatrix({
      name: `${label}:${outcome}`,
      baseSnap,
      targetId,
      siblingId,
      plan,
      mark,
      outcome,
      date,
      altOutcome,
      altDate,
      earlierJson,
      parts,
    });
    assert.equal(counts.subsets, 1 << parts.length, `${label}: every subset must be checked with zero sampling`);
    assert.equal(counts.repeatCellChecks, counts.subsets);
    return counts.subsets;
  };

  let totalSubsets = 0;
  let seq = 1040;
  const fresh = (label) => cleanJobPair(`R3D4-${label}`, `r3d4-${label}`, (seq += 2));

  // 1. Blank list
  {
    const { snap, targetId, siblingId } = fresh('blank');
    const j = loadStore(snap, V2).jobs.find((x) => x.jobId === targetId);
    const e1 = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const s = applyV2Parts(snap, targetId, { listValue: '', rows: [e1] });
    for (const [outcome, altOutcome] of [['notApplied', 'rejected'], ['applied', 'rejected'], ['rejected', 'applied']]) {
      totalSubsets += checkAllFollowUps('1:blank-list', s, targetId, siblingId, { outcome, altOutcome });
    }
  }

  // 2. Malformed list
  {
    const { snap, targetId, siblingId } = fresh('malformed');
    const j = loadStore(snap, V2).jobs.find((x) => x.jobId === targetId);
    const e1 = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const s = applyV2Parts(snap, targetId, { listValue: 'not-a-valid-list', rows: [e1] });
    for (const [outcome, altOutcome] of [['notApplied', 'applied'], ['applied', 'rejected'], ['rejected', 'applied']]) {
      totalSubsets += checkAllFollowUps('2:malformed-list', s, targetId, siblingId, { outcome, altOutcome });
    }
  }

  // 3. Changed list (wrong digest / stale token)
  {
    const { snap, targetId, siblingId } = fresh('changed-list');
    const j = loadStore(snap, V2).jobs.find((x) => x.jobId === targetId);
    const e1 = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eOld = makeEventRow(j, { position: 1, date: '2026-11-01', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    const s = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eOld]), rows: [e1] });
    for (const [outcome, altOutcome] of [['notApplied', 'rejected'], ['applied', 'rejected'], ['rejected', 'applied']]) {
      totalSubsets += checkAllFollowUps('3:changed-list', s, targetId, siblingId, { outcome, altOutcome });
    }
  }

  // 4. Unlisted ending (under D1: kept on notApplied, replaced by still-open if dated >= answerDate)
  {
    const { snap, targetId, siblingId } = fresh('unlisted-end');
    const j = loadStore(snap, V2).jobs.find((x) => x.jobId === targetId);
    const eApp = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eRej = makeEventRow(j, { position: 2, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    const s = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp]), rows: [eApp, eRej] });
    const st0 = loadStore(s, V2);
    const m = buildHistoryMark(st0, st0.jobs.find((x) => x.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
    const pNot = planHistoryAnswer(st0, st0.jobs.find((x) => x.jobId === targetId), { outcome: 'notApplied', date: '', mark: m }, { now: '2026-12-03T10:01:00Z' });
    const stNot = loadStore(applyPlanSave(s, targetId, pNot), V2);
    assert.equal(employerReservation(stNot, stNot.jobs.find((x) => x.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, false, 'D1: unlisted valid ending is kept on notApplied');
    const pOpen = planHistoryAnswer(st0, st0.jobs.find((x) => x.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark: m }, { now: '2026-12-03T10:01:00Z' });
    const stOpen = loadStore(applyPlanSave(s, targetId, pOpen), V2);
    assert.equal(employerReservation(stOpen, stOpen.jobs.find((x) => x.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true, 'D1: still-open replaces unlisted ending');
    for (const [outcome, altOutcome] of [['notApplied', 'applied'], ['applied', 'rejected'], ['rejected', 'applied']]) {
      totalSubsets += checkAllFollowUps('4:unlisted-ending', s, targetId, siblingId, { outcome, altOutcome });
    }
  }

  // 5. Unlisted application
  {
    const { snap, targetId, siblingId } = fresh('unlisted-app');
    const j = loadStore(snap, V2).jobs.find((x) => x.jobId === targetId);
    const eApp = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const s = applyV2Parts(snap, targetId, { listValue: oldHistoryDigest(''), rows: [eApp] });
    for (const [outcome, altOutcome] of [['notApplied', 'rejected'], ['applied', 'rejected'], ['rejected', 'applied']]) {
      totalSubsets += checkAllFollowUps('5:unlisted-app', s, targetId, siblingId, { outcome, altOutcome });
    }
  }

  // 6. Edited row (wrong eventId)
  {
    const { snap, targetId, siblingId } = fresh('edited-row');
    const j = loadStore(snap, V2).jobs.find((x) => x.jobId === targetId);
    const e1 = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    const s = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e1]), rows: [e1] });
    const ah = s.tabs.ApplicationHistory.pages[0].values;
    ah.at(-1)[ah[0].indexOf('role')] = 'Tampered';
    for (const [outcome, altOutcome] of [['notApplied', 'applied'], ['applied', 'rejected'], ['rejected', 'applied']]) {
      totalSubsets += checkAllFollowUps('6:edited-row', s, targetId, siblingId, { outcome, altOutcome });
    }
  }

  // 7. Missing row
  {
    const { snap, targetId, siblingId } = fresh('missing-row');
    const j = loadStore(snap, V2).jobs.find((x) => x.jobId === targetId);
    const e1 = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const e2 = makeEventRow(j, { position: 2, date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    const s = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e1, e2]), rows: [e1] });
    for (const [outcome, altOutcome] of [['notApplied', 'rejected'], ['applied', 'rejected'], ['rejected', 'applied']]) {
      totalSubsets += checkAllFollowUps('7:missing-row', s, targetId, siblingId, { outcome, altOutcome });
    }
  }

  // 8. Competing rows
  {
    const { snap, targetId, siblingId } = fresh('competing');
    const j = loadStore(snap, V2).jobs.find((x) => x.jobId === targetId);
    const e0 = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const c1 = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail', replaces: [e0.eventId] });
    const c2 = makeEventRow(j, { position: 1, date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed', source: 'mail', replaces: [e0.eventId] });
    const s = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e0, c1, c2]), rows: [e0, c1, c2] });
    for (const [outcome, altOutcome] of [['notApplied', 'rejected'], ['applied', 'rejected'], ['rejected', 'applied']]) {
      totalSubsets += checkAllFollowUps('8:competing-rows', s, targetId, siblingId, { outcome, altOutcome });
    }
  }

  // 9. Changed old cell with copies
  {
    const { snap, targetId, siblingId } = fresh('old-copy');
    const oldText = JSON.stringify([{ source: 'late-v1', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }]);
    const sPre = editJobCell(snap, targetId, 'history', oldText);
    const stPre = loadStore(sPre, V2);
    const copy = planOldCellCopy(stPre, stPre.jobs.find((x) => x.jobId === targetId), { now: '2026-12-03T09:50:00Z' });
    assert.equal(copy.ok, true);
    const s = applyV2Parts(sPre, targetId, { listValue: copy.jobUpdate.historyRows, rows: copy.rows });
    const earlierJson = JSON.stringify([{ source: 'ancient-v1', date: '2026-10-01', outcome: 'applied', confidence: 'confirmed' }]);
    for (const [outcome, altOutcome] of [['notApplied', 'rejected'], ['applied', 'rejected'], ['rejected', 'applied']]) {
      totalSubsets += checkAllFollowUps('9:old-cell-copy', s, targetId, siblingId, { outcome, altOutcome, earlierJson });
    }
  }

  // 10. notKept
  {
    const { snap, targetId, siblingId } = fresh('notKept');
    const j = loadStore(snap, V2).jobs.find((x) => x.jobId === targetId);
    const nk = makeEventRow(j, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: NOT_KEPT, source: 'mail' });
    const s = applyV2Parts(snap, targetId, { listValue: '', rows: [nk] });
    for (const [outcome, altOutcome] of [['notApplied', 'applied'], ['applied', 'rejected'], ['rejected', 'applied']]) {
      totalSubsets += checkAllFollowUps('10:notKept', s, targetId, siblingId, { outcome, altOutcome });
    }
  }

  // 11. Site warnings with 1 application record (all 2^4 = 16 subsets, all 5 follow-ups)
  {
    const { snap, targetId, siblingId } = fresh('warn-1');
    const s = cloneV2(snap);
    const j = loadStore(s, V2).jobs.find((x) => x.jobId === targetId);
    const appHeader = s.tabs.Applications.pages[0].values[0];
    s.tabs.Applications.pages[0].values.push(encodeRecord('Applications', makeApp(ids.make((seq += 1)), targetId, j.url), appHeader, { version: 2 }));
    const sRepair = editJobCell(s, targetId, 'historyRows', '');
    totalSubsets += checkAllFollowUps('11:site-warning-1app', sRepair, targetId, siblingId, { outcome: 'notApplied', altOutcome: 'applied', date: '2026-12-03', altDate: '2026-12-02' });
  }

  // 12. Site warnings with 2 application records (all 2^6 = 64 subsets, all 5 follow-ups, ZERO sampling)
  {
    const { snap, targetId, siblingId } = fresh('warn-2');
    const s = cloneV2(snap);
    const j = loadStore(s, V2).jobs.find((x) => x.jobId === targetId);
    const appHeader = s.tabs.Applications.pages[0].values[0];
    for (let i = 0; i < 2; i += 1) {
      s.tabs.Applications.pages[0].values.push(encodeRecord('Applications', makeApp(ids.make((seq += 1)), targetId, j.url), appHeader, { version: 2 }));
    }
    const sRepair = editJobCell(s, targetId, 'historyRows', '');
    totalSubsets += checkAllFollowUps('12:site-warning-2apps', sRepair, targetId, siblingId, { outcome: 'notApplied', altOutcome: 'applied', date: '2026-12-03', altDate: '2026-12-02' });
  }

  // 13. Leftover blocker of an earlier half-saved denial (all 2^4 = 16 subsets, all 5 follow-ups)
  {
    const { snap, targetId, siblingId } = fresh('leftover-blk');
    const s = cloneV2(snap);
    const j = loadStore(s, V2).jobs.find((x) => x.jobId === targetId);
    const appHeader = s.tabs.Applications.pages[0].values[0];
    s.tabs.Applications.pages[0].values.push(encodeRecord('Applications', makeApp(ids.make((seq += 1)), targetId, j.url), appHeader, { version: 2 }));
    const st0 = loadStore(s, V2);
    const m0 = buildHistoryMark(st0, st0.jobs.find((x) => x.jobId === targetId), { now: '2026-12-02T10:00:00Z' });
    const p0 = planHistoryAnswer(st0, st0.jobs.find((x) => x.jobId === targetId), { outcome: 'notApplied', date: '', mark: m0 }, { now: '2026-12-02T10:01:00Z' });
    const sLeftover = editJobCell(applyV2Parts(s, targetId, { warningEvidence: p0.warningDenials }), targetId, 'historyRows', '');
    totalSubsets += checkAllFollowUps('13:leftover-blocker', sLeftover, targetId, siblingId, { outcome: 'notApplied', altOutcome: 'applied', date: '2026-12-03', altDate: '2026-12-02' });
  }

  // Plain 8-application-record test (no 6-record limit; full save, blocker-only all 8, evidence-only all 8, mixed)
  {
    const { snap, targetId } = fresh('warn-8');
    const s = cloneV2(snap);
    const j = loadStore(s, V2).jobs.find((x) => x.jobId === targetId);
    const appHeader = s.tabs.Applications.pages[0].values[0];
    for (let i = 0; i < 8; i += 1) {
      s.tabs.Applications.pages[0].values.push(encodeRecord('Applications', makeApp(ids.make((seq += 1)), targetId, j.url), appHeader, { version: 2 }));
    }
    const sRepair = editJobCell(s, targetId, 'historyRows', '');
    const st0 = loadStore(sRepair, V2);
    const mark = buildHistoryMark(st0, st0.jobs.find((x) => x.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
    const plan = planHistoryAnswer(st0, st0.jobs.find((x) => x.jobId === targetId), { outcome: 'notApplied', date: '2026-12-03', mark }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(plan.ok, true);
    assert.equal(plan.warningDenials.length, 8);
    const targetStore = loadStore(applyPlanSave(sRepair, targetId, plan), V2);
    for (const partial of [
      applyV2Parts(sRepair, targetId, { warningBlocker: plan.warningDenials }),
      applyV2Parts(sRepair, targetId, { warningEvidence: plan.warningDenials }),
      applyV2Parts(sRepair, targetId, { listValue: plan.jobUpdate.historyRows, warningEvidence: plan.warningDenials.slice(0, 4), warningBlocker: plan.warningDenials.slice(4) }),
    ]) {
      const stPart = loadStore(partial, V2);
      const rep = planHistoryAnswer(stPart, stPart.jobs.find((x) => x.jobId === targetId), { outcome: 'notApplied', date: '2026-12-03', mark }, { now: '2026-12-04T12:00:00Z' });
      assert.equal(rep.ok, true, `8-app repeat failed: ${rep.reason}`);
      assertTargetCellsEqual(loadStore(applyPlanSave(partial, targetId, rep), V2), targetStore, targetId, '8-app plain repeat');
    }
  }

  assert.equal(totalSubsets, 296, `expected exact 296 full-matrix subsets across all 13 repair kinds, got ${totalSubsets}`);
});

test('round 3 generator: undamaged sequences of evidence and answers match version 1 decisions at every step', () => {
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rand = rng(0x20261227);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const dates = ['2026-11-28', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', ''];
  const outcomes = ['applied', 'rejected', 'withdrawn', 'closed', 'uncertain', 'notApplied'];
  const confs = ['confirmed', 'ambiguous'];
  const sources = ['mail', 'inbox', 'portal'];
  const answers = ['applied', 'notApplied', 'rejected', 'withdrawn', 'closed'];
  const { snap: v2Template, targetId, siblingId } = cleanJobPair('Parity Corp', 'parity-corp', 1100);
  const v1Base = snapshot((all) => {
    const t = all.Jobs.find((j) => j.jobId === ids.job.E);
    all.Jobs.push(
      { ...t, jobId: targetId, employer: 'Parity Corp', employerKey: 'parity-corp', postingId: 'P-1100', url: 'https://parity-corp.example.test/1100', aliases: [], selected: false, dismissed: false, listId: null, verification: 'verified', history: [] },
      { ...t, jobId: siblingId, employer: 'Parity Corp', employerKey: 'parity-corp', postingId: 'P-1101', url: 'https://parity-corp.example.test/1101', aliases: [], selected: false, dismissed: false, listId: null, verification: 'verified', history: [] },
    );
  });

  let stepsCompared = 0;
  for (let trial = 0; trial < 80; trial += 1) {
    let v2Snap = cloneV2(v2Template);
    let v1Snap = structuredClone(v1Base);
    let clockMin = 0;
    const nextNow = () => new Date(Date.parse('2026-12-03T08:00:00Z') + (clockMin += 5) * 60000).toISOString().replace(/\.\d+Z$/, 'Z');

    for (let step = 0; step < 10; step += 1) {
      const nowStr = nextNow();
      const st1 = loadStore(v1Snap);
      const st2 = loadStore(v2Snap, V2);
      const j1 = st1.jobs.find((j) => j.jobId === targetId);
      const j2 = st2.jobs.find((j) => j.jobId === targetId);

      if (rand() < 0.55) {
        // Evidence batch
        const batch = [
          { source: pick(sources), date: pick(dates), outcome: pick(outcomes), confidence: pick(confs) },
          ...(rand() < 0.4 ? [{ source: pick(sources), date: pick(dates), outcome: pick(outcomes), confidence: pick(confs) }] : []),
        ];
        const p1 = planHistoryEvidence(st1, j1, batch, { now: nowStr, version: 1 });
        const p2 = planHistoryEvidence(st2, j2, batch, { now: nowStr });
        assert.equal(p1.ok, true);
        assert.equal(p2.ok, true);
        v1Snap = editJobCell(v1Snap, targetId, 'history', JSON.stringify(p1.history));
        v2Snap = applyPlanSave(v2Snap, targetId, p2);
      } else {
        // Answer
        const outcome = pick(answers);
        const date = pick(['', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
        const mark = buildHistoryMark(st2, j2, { now: nowStr });
        const p1 = planHistoryAnswer(st1, j1, { outcome, date }, { now: nowStr, version: 1 });
        const p2 = planHistoryAnswer(st2, j2, { outcome, date, mark }, { now: nowStr });
        assert.equal(p1.ok, true);
        assert.equal(p2.ok, true);
        v1Snap = editJobCell(v1Snap, targetId, 'history', JSON.stringify(p1.history));
        v2Snap = applyPlanSave(v2Snap, targetId, p2);
      }

      // Compare EVERY decision between v1 and v2!
      const s1 = loadStore(v1Snap);
      const s2 = loadStore(v2Snap, V2);
      assert.equal(s2.historyIntegrity.get(targetId).whole, true, `parity trial ${trial} step ${step}: v2 must remain whole`);
      const t1 = s1.jobs.find((j) => j.jobId === targetId);
      const t2 = s2.jobs.find((j) => j.jobId === targetId);
      const b1 = s1.jobs.find((j) => j.jobId === siblingId);
      const b2 = s2.jobs.find((j) => j.jobId === siblingId);
      const checkNow = '2026-12-05T00:00:00Z';

      assert.equal(openHistory(t2), openHistory(t1), `parity trial ${trial} step ${step}: openHistory`);
      assert.deepEqual(priorAttempt(s2, t2), priorAttempt(s1, t1), `parity trial ${trial} step ${step}: priorAttempt`);
      assert.deepEqual(employerReservation(s2, b2, { now: checkNow }), employerReservation(s1, b1, { now: checkNow }), `parity trial ${trial} step ${step}: employerReservation`);
      assert.deepEqual(holders(s2, s2.jobs, b2, checkNow).map((x) => x.jobId), holders(s1, s1.jobs, b1, checkNow).map((x) => x.jobId), `parity trial ${trial} step ${step}: holders`);
      const stg1 = standing(s1, s1.jobs, b1, { now: checkNow });
      const stg2 = standing(s2, s2.jobs, b2, { now: checkNow });
      assert.deepEqual(
        { past: stg2.past.map((x) => x.jobId), prior: stg2.prior, taken: stg2.taken },
        { past: stg1.past.map((x) => x.jobId), prior: stg1.prior, taken: stg1.taken },
        `parity trial ${trial} step ${step}: standing`,
      );
      stepsCompared += 1;
    }
  }
  assert.equal(stepsCompared, 800);
});


// ---- Round 4 review fixes (items 1-6 and 7b guards) -------------------------

test('round 4 item 1: overruled edited ending stays known even while job is held (3 variants + generator)', () => {
  // Helper: applied Dec 1 + rejected Dec 3 -> edit rejection (role or eventId) -> "still open" Dec 2 in full
  const setupOverruled = (seedNum, editMode) => {
    const { snap, targetId, siblingId } = cleanJobPair(`R4-1-${seedNum} Corp`, `r4-1-${seedNum}-corp`, seedNum);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eRej = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail', role: '' });
    const sPre = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp, eRej]), rows: [eApp, eRej] });
    const ah = sPre.tabs.ApplicationHistory.pages[0].values;
    if (editMode === 'role') {
      ah.at(-1)[ah[0].indexOf('role')] = 'Edited Role';
    } else {
      const idCol = ah[0].indexOf('eventId');
      const cur = ah.at(-1)[idCol];
      ah.at(-1)[idCol] = `${cur.slice(0, -1)}${cur.at(-1) === '0' ? '1' : '0'}`;
    }
    const stPre = loadStore(sPre, V2);
    assert.equal(stPre.historyIntegrity.get(targetId).whole, false);
    const mark = buildHistoryMark(stPre, stPre.jobs.find((j) => j.jobId === targetId), { now: '2026-12-02T10:00:00Z' });
    const rep = planHistoryAnswer(stPre, stPre.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark }, { now: '2026-12-02T10:01:00Z' });
    assert.equal(rep.ok, true, rep.reason);
    const sWhole = applyPlanSave(sPre, targetId, rep);
    const stWhole = loadStore(sWhole, V2);
    assert.equal(stWhole.historyIntegrity.get(targetId).whole, true);
    assert.equal(employerReservation(stWhole, stWhole.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);
    return { sWhole, targetId, siblingId, eApp, eRej };
  };

  // Variant A: role edited, Dec 1 app deleted (held), next search finds both mails -> restores app, skips rejection, whole & NOT free!
  {
    const { sWhole, targetId, siblingId, eApp } = setupOverruled(1200, 'role');
    const sHeld = cloneV2(sWhole);
    const vals = sHeld.tabs.ApplicationHistory.pages[0].values;
    const idCol = vals[0].indexOf('eventId');
    const idx = vals.findIndex((r, i) => i > 0 && r[idCol] === eApp.eventId);
    assert.ok(idx > 0);
    vals.splice(idx, 1);
    const stHeld = loadStore(sHeld, V2);
    assert.equal(stHeld.historyIntegrity.get(targetId).whole, false);
    const ev = planHistoryEvidence(stHeld, stHeld.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed' },
    ], { now: '2026-12-04T10:00:00Z' });
    assert.equal(ev.ok, true, ev.reason);
    assert.equal(ev.saves.length, 1);
    assert.equal(ev.rows.length, 1, 'must restore only the missing app and skip overruled edited rejection');
    assert.equal(ev.rows[0].eventId, eApp.eventId);
    const sAfter = applyPlanSave(sHeld, targetId, ev);
    const stAfter = loadStore(sAfter, V2);
    assert.equal(stAfter.historyIntegrity.get(targetId).whole, true);
    assert.equal(employerReservation(stAfter, stAfter.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true, 'employer must stay held');
  }

  // Variant B: no deleted row, later evidence save lands ONLY its list (held), next search finds rejection -> skips rejection!
  {
    const { sWhole, targetId, siblingId } = setupOverruled(1202, 'role');
    const stWhole = loadStore(sWhole, V2);
    const laterEv = planHistoryEvidence(stWhole, stWhole.jobs.find((j) => j.jobId === targetId), [
      { source: 'portal', date: '2026-12-04', outcome: 'applied', confidence: 'confirmed' },
    ], { now: '2026-12-04T10:00:00Z' });
    const sListOnly = applyV2Parts(sWhole, targetId, { listValue: laterEv.jobUpdate.historyRows });
    const stHeld = loadStore(sListOnly, V2);
    assert.equal(stHeld.historyIntegrity.get(targetId).whole, false);
    const ev = planHistoryEvidence(stHeld, stHeld.jobs.find((j) => j.jobId === targetId), [
      { source: 'portal', date: '2026-12-04', outcome: 'applied', confidence: 'confirmed' },
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed' },
    ], { now: '2026-12-04T11:00:00Z' });
    assert.equal(ev.ok, true, ev.reason);
    assert.equal(ev.rows.length, 1, 'must restore only portal app and skip overruled edited rejection');
    assert.equal(ev.rows[0].source, 'portal');
    const stAfter = loadStore(applyPlanSave(sListOnly, targetId, ev), V2);
    assert.equal(stAfter.historyIntegrity.get(targetId).whole, true);
    assert.equal(employerReservation(stAfter, stAfter.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);
  }

  // Variant C: rejection eventId was edited, Dec 1 app deleted (held), next search finds both mails -> skips rejection!
  {
    const { sWhole, targetId, siblingId, eApp } = setupOverruled(1204, 'eventId');
    const sHeld = cloneV2(sWhole);
    const vals = sHeld.tabs.ApplicationHistory.pages[0].values;
    const idCol = vals[0].indexOf('eventId');
    vals.splice(vals.findIndex((r, i) => i > 0 && r[idCol] === eApp.eventId), 1);
    const stHeld = loadStore(sHeld, V2);
    const ev = planHistoryEvidence(stHeld, stHeld.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed' },
    ], { now: '2026-12-04T10:00:00Z' });
    assert.equal(ev.ok, true, ev.reason);
    assert.equal(ev.rows.length, 1, 'eventId-edited overruled rejection must stay known while job is held');
    assert.equal(ev.rows[0].eventId, eApp.eventId);
    const stAfter = loadStore(applyPlanSave(sHeld, targetId, ev), V2);
    assert.equal(stAfter.historyIntegrity.get(targetId).whole, true);
    assert.equal(employerReservation(stAfter, stAfter.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);
  }

  // Mini edited-ending generator: after "still open" overrules an edited ending, random holds + re-searches NEVER end whole & free!
  {
    const editModes = ['role', 'eventId'];
    let seed = 0x41414141;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let trial = 0; trial < 30; trial += 1) {
      const { sWhole, targetId, siblingId, eApp } = setupOverruled(1210 + trial * 2, editModes[trial % 2]);
      let cur = sWhole;
      const mode = trial % 3;
      if (mode === 0) {
        cur = cloneV2(cur);
        const vals = cur.tabs.ApplicationHistory.pages[0].values;
        vals.splice(vals.findIndex((r, i) => i > 0 && r[vals[0].indexOf('eventId')] === eApp.eventId), 1);
      } else if (mode === 1) {
        const st = loadStore(cur, V2);
        const p = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [
          { source: 'extra', date: '2026-12-04', outcome: 'applied', confidence: 'confirmed' },
        ], { now: '2026-12-04T09:00:00Z' });
        cur = applyV2Parts(cur, targetId, { listValue: p.jobUpdate.historyRows });
      } else {
        cur = editJobCell(cur, targetId, 'historyRows', '');
      }
      const st = loadStore(cur, V2);
      const searchEntries = [
        ...(rand() < 0.8 ? [{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }] : []),
        { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', role: rand() < 0.5 ? 'Other' : '' },
        ...(mode === 1 ? [{ source: 'extra', date: '2026-12-04', outcome: 'applied', confidence: 'confirmed' }] : []),
      ];
      const plan = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), searchEntries, { now: '2026-12-04T12:00:00Z' });
      assert.equal(plan.ok, true);
      for (const sv of plan.saves) {
        cur = applyPlanSave(cur, targetId, sv);
      }
      const stEnd = loadStore(cur, V2);
      const free = !employerReservation(stEnd, stEnd.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved;
      assert.equal(stEnd.historyIntegrity.get(targetId).whole && free, false, `edited-ending trial ${trial}: must never end whole and free after still-open`);
    }
  }
});

test('round 4 item 2: legacy warning time in mark rejects pre-save updatedAt change, allows denial-only/blocker-only retries, and rejects post-denial change', () => {
  const legacySnap = snapshotV2((all) => {
    const appF = all.Applications.find((a) => a.jobId === ids.job.F);
    appF.state = 'parked';
    appF.blockers = ['history'];
    appF.evidence = [];
    appF.updatedAt = '2026-12-20T10:00:00Z';
  });
  const setAppField = (snap, field, value) => {
    const out = cloneV2(snap);
    const vals = out.tabs.Applications.pages[0].values;
    const h = vals[0];
    const row = vals.find((r, i) => i > 0 && r[h.indexOf('jobId')] === ids.job.F);
    row[h.indexOf(field)] = value;
    return out;
  };

  const s0 = loadStore(legacySnap, V2);
  const j0 = s0.jobs.find((j) => j.jobId === ids.job.F);
  const mark = buildHistoryMark(s0, j0, { now: '2026-12-21T10:00:00Z' });
  const plan = planHistoryAnswer(s0, j0, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-21T10:05:00Z' });
  assert.equal(plan.ok, true, plan.reason);
  assert.equal(plan.warningDenials.length, 1);

  // 1. Before anything landed: updatedAt changes Dec 20 -> Dec 22 while blocker still there -> MUST be STALE_MARK!
  const changedBefore = setAppField(legacySnap, 'updatedAt', '2026-12-22T10:00:00Z');
  const stChangedBefore = loadStore(changedBefore, V2);
  const resBefore = planHistoryAnswer(stChangedBefore, stChangedBefore.jobs.find((j) => j.jobId === ids.job.F), { outcome: 'notApplied', date: '', mark }, { now: '2026-12-22T10:05:00Z' });
  assert.equal(resBefore.ok, false, 'legacy warning with updatedAt changed before any save landed must be STALE_MARK');
  assert.equal(resBefore.code, 'STALE_MARK');

  // 2. After ONLY denial landed (updatedAt moved to denial.at = 2026-12-21T10:05:00Z, blocker still present): retry succeeds and removes blocker only!
  const denialOnly = setAppField(
    applyV2Parts(legacySnap, ids.job.F, { warningEvidence: plan.warningDenials }),
    'updatedAt',
    '2026-12-21T10:05:00Z',
  );
  const stDenialOnly = loadStore(denialOnly, V2);
  const resDenialOnly = planHistoryAnswer(stDenialOnly, stDenialOnly.jobs.find((j) => j.jobId === ids.job.F), { outcome: 'notApplied', date: '', mark }, { now: '2026-12-21T10:10:00Z' });
  assert.equal(resDenialOnly.ok, true, `denial-only retry must succeed: ${resDenialOnly.reason}`);
  assert.equal(resDenialOnly.warningDenials.length, 1);
  assert.equal(resDenialOnly.warningDenials[0].writeEvidence, false);
  assert.equal(resDenialOnly.warningDenials[0].writeBlocker, true);

  // 3. After ONLY blocker removal landed (updatedAt moved to 2026-12-21T10:05:00Z, denial missing): retry succeeds and writes denial only!
  const blockerOnly = setAppField(
    applyV2Parts(legacySnap, ids.job.F, { warningBlocker: plan.warningDenials }),
    'updatedAt',
    '2026-12-21T10:05:00Z',
  );
  const stBlockerOnly = loadStore(blockerOnly, V2);
  const resBlockerOnly = planHistoryAnswer(stBlockerOnly, stBlockerOnly.jobs.find((j) => j.jobId === ids.job.F), { outcome: 'notApplied', date: '', mark }, { now: '2026-12-21T10:10:00Z' });
  assert.equal(resBlockerOnly.ok, true, `blocker-only retry with moved updatedAt must succeed: ${resBlockerOnly.reason}`);
  assert.equal(resBlockerOnly.warningDenials.length, 1);
  assert.equal(resBlockerOnly.warningDenials[0].writeEvidence, true);
  assert.equal(resBlockerOnly.warningDenials[0].writeBlocker, false);

  // 4. Later change AFTER denial landed (blocker still/again present, updatedAt moved to Dec 22 > denial.at): MUST be STALE_MARK!
  const laterAfterDenial = setAppField(denialOnly, 'updatedAt', '2026-12-22T12:00:00Z');
  const stLater = loadStore(laterAfterDenial, V2);
  const resLater = planHistoryAnswer(stLater, stLater.jobs.find((j) => j.jobId === ids.job.F), { outcome: 'notApplied', date: '', mark }, { now: '2026-12-22T12:05:00Z' });
  assert.equal(resLater.ok, false, 'later updatedAt after denial with blocker present must be STALE_MARK');
  assert.equal(resLater.code, 'STALE_MARK');
});

test('round 4 item 3: next position uses max(highest, present + missing) + 1 so repeated saves with missing rows stay compact and far below 5000', () => {
  // 999 entries whose list landed without rows, then five separate saves must get positions 1000..1004 (NOT 1000..5000)!
  const { snap, targetId } = cleanJobPair('R4-3 Corp', 'r4-3-corp', 1270);
  const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
  const missing999 = [];
  for (let i = 1; i <= 999; i += 1) {
    missing999.push(makeEventRow(jInit, { position: i, date: '2026-11-01', outcome: 'rejected', confidence: 'confirmed', source: `m-${i}` }));
  }
  let cur = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', missing999), rows: [] });
  const gotPositions = [];
  for (let k = 1; k <= 5; k += 1) {
    const st = loadStore(cur, V2);
    const plan = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [
      { source: `new-${k}`, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
    ], { now: `2026-12-0${k}T10:00:00Z` });
    assert.equal(plan.ok, true, `save ${k} failed: ${plan.reason}`);
    assert.equal(plan.rows.length, 1);
    gotPositions.push(plan.rows[0].position);
    cur = applyPlanSave(cur, targetId, plan);
  }
  assert.deepEqual(gotPositions, [1000, 1001, 1002, 1003, 1004], 'five separate saves after 999 missing rows must get positions 1000..1004');

  // At the row limit (1,998 listed with 1,000 missing + 998 present) plus an answer stays far below MAX_HISTORY_POSITION (5000)
  const stAfter5 = loadStore(cur, V2);
  const jAfter5 = stAfter5.jobs.find((j) => j.jobId === targetId);
  const mark = buildHistoryMark(stAfter5, jAfter5, { now: '2026-12-06T10:00:00Z' });
  const ans = planHistoryAnswer(stAfter5, jAfter5, { outcome: 'applied', date: '2026-12-06', mark }, { now: '2026-12-06T10:01:00Z' });
  assert.equal(ans.ok, true, `answer after 5 saves must succeed: ${ans.reason}`);
  assert.ok(ans.rows.every((r) => r.position <= 1010), 'answer positions must stay far below 5000');

  // Near the 1,999-entry list limit with 999 missing + 999 present -> answer stays far below 5000!
  const { snap: snap2, targetId: t2 } = cleanJobPair('R4-3B Corp', 'r4-3b-corp', 1272);
  const j2 = loadStore(snap2, V2).jobs.find((j) => j.jobId === t2);
  const all1998 = [];
  for (let i = 1; i <= 1998; i += 1) {
    all1998.push(makeEventRow(j2, { position: i, date: '2026-11-01', outcome: 'applied', confidence: 'confirmed', source: `s-${i}` }));
  }
  const sLimit = applyV2Parts(snap2, t2, { listValue: formatHistoryRows('', all1998), rows: all1998.slice(0, 999) });
  const stLim = loadStore(sLimit, V2);
  const mLim = buildHistoryMark(stLim, stLim.jobs.find((j) => j.jobId === t2), { now: '2026-12-06T10:00:00Z' });
  const aLim = planHistoryAnswer(stLim, stLim.jobs.find((j) => j.jobId === t2), { outcome: 'notApplied', date: '2026-12-06', mark: mLim }, { now: '2026-12-06T10:01:00Z' });
  assert.equal(aLim.ok, true, `answer near row limit must succeed: ${aLim.reason}`);
  assert.ok(aLim.rows.every((r) => r.position < 2500), 'positions at row limit must stay far below 5000');
});

test('round 4 item 5: init via planHistoryChange checks the whole Sheet and skips IDs named in another job replaces', () => {
  const { snap, targetId: jobBId } = cleanJobPair('R4-5 Corp', 'r4-5-corp', 1274);
  const jobA = {
    jobId: ids.make(1276), employer: 'NewCo', employerKey: 'newco',
    postingId: 'N-1276', url: 'https://newco.example.test/1276', aliases: [],
    selected: false, dismissed: false, listId: null, verification: 'verified', history: [],
  };
  const entry = { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' };
  const expectedPos1 = makeEventRow(jobA, { position: 1, ...entry });

  // Job B has a damaged row whose `replaces` names the EXACT ID jobA's position-1 event would get!
  const jB = loadStore(snap, V2).jobs.find((j) => j.jobId === jobBId);
  const damagedB = makeEventRow(jB, { position: 1, date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed', source: 'mail', replaces: [expectedPos1.eventId] });
  const sWithB = applyV2Parts(snap, jobBId, { listValue: formatHistoryRows('', [damagedB]), rows: [damagedB] });
  const stB = loadStore(sWithB, V2);

  const initPlan = planHistoryChange(stB, jobA, { kind: 'init', entries: [entry] }, { now: '2026-12-03T10:00:00Z' });
  assert.equal(initPlan.ok, true, initPlan.reason);
  assert.equal(initPlan.rows.length, 1);
  assert.notEqual(initPlan.rows[0].eventId, expectedPos1.eventId, 'init via planHistoryChange must skip eventId named in another job replaces');
  assert.equal(initPlan.rows[0].position, 2);

  // Add jobA and its init row to the Sheet -> full loadStore MUST NOT throw REFERENCE!
  const sCombined = cloneV2(sWithB);
  const jobHeaders = sCombined.tabs.Jobs.pages[0].values[0];
  const tpl = loadStore(sWithB, V2).jobs.find((j) => j.jobId === jobBId);
  sCombined.tabs.Jobs.pages[0].values.push(encodeRecord('Jobs', { ...tpl, ...jobA, historyRows: initPlan.historyRows }, jobHeaders, { version: 2 }));
  const jPage = sCombined.tabs.Jobs.pages[0];
  jPage.count = jPage.values.length;
  jPage.grid = { before: jPage.count, after: jPage.count };
  const sAfter = applyV2Parts(sCombined, jobA.jobId, { rows: initPlan.rows });
  assert.doesNotThrow(() => loadStore(sAfter, V2), 'whole Sheet must load cleanly after init');
  assert.equal(loadStore(sAfter, V2).historyIntegrity.get(jobA.jobId).whole, true);

  // Direct call to planNewJobHistory without a store still works as before
  const direct = planNewJobHistory(jobA, [entry], { now: '2026-12-03T10:00:00Z', version: 2 });
  assert.equal(direct.ok, true);
  assert.equal(direct.rows[0].position, 1);
});

test('round 4 item 6: repeating a returned evidence retry (or its saves[0]) works with 2 and 3 rows and retries of retries', () => {
  // 2 rows: land app -> retry1 -> land list only -> repeat with retry1.saves[0] -> must succeed and return closing!
  {
    const { snap, targetId } = cleanJobPair('R4-6A Corp', 'r4-6a-corp', 1278);
    const st0 = loadStore(snap, V2);
    const entries = [
      { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
      { source: 'mail', date: '2026-12-03', outcome: 'closed', confidence: 'confirmed' },
    ];
    const orig = planHistoryEvidence(st0, st0.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-04T10:00:00Z' });
    assert.equal(orig.ok, true);
    assert.equal(orig.rows.length, 2);

    // Land only the application row
    const s1 = applyV2Parts(snap, targetId, { rows: [orig.rows[0]] });
    const st1 = loadStore(s1, V2);
    const retry1 = planHistoryEvidence(st1, st1.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-04T10:05:00Z', repeating: orig });
    assert.equal(retry1.ok, true, retry1.reason);
    assert.equal(retry1.rows.length, 1);
    assert.ok(retry1.jobUpdate?.historyRows);

    // Land only retry1's list
    const s2 = applyV2Parts(s1, targetId, { listValue: retry1.jobUpdate.historyRows });
    const st2 = loadStore(s2, V2);
    const retry2 = planHistoryEvidence(st2, st2.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-04T10:10:00Z', repeating: retry1.saves[0] });
    assert.equal(retry2.ok, true, `repeating retry1.saves[0] must not return STALE_REPEAT: ${retry2.reason}`);
    assert.equal(retry2.rows.length, 1);
    assert.equal(retry2.rows[0].eventId, orig.rows[1].eventId);
    assert.equal(retry2.jobUpdate, null);

    // Apply closing -> whole!
    const sDone = applyPlanSave(s2, targetId, retry2);
    const stDone = loadStore(sDone, V2);
    assert.equal(stDone.historyIntegrity.get(targetId).whole, true);
    const retry3 = planHistoryEvidence(stDone, stDone.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-04T10:15:00Z', repeating: retry2 });
    assert.equal(retry3.ok, true);
    assert.equal(retry3.rows.length, 0);
    assert.equal(retry3.jobUpdate, null);
  }

  // 3 rows: land row 0 -> retry1 -> land list -> retry2 (using retry1) -> land row 1 -> retry3 (using retry2.saves[0]) -> land row 2 -> whole!
  {
    const { snap, targetId } = cleanJobPair('R4-6B Corp', 'r4-6b-corp', 1280);
    const st0 = loadStore(snap, V2);
    const entries = [
      { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
      { source: 'mail', date: '2026-12-02', outcome: 'uncertain', confidence: 'ambiguous' },
      { source: 'mail', date: '2026-12-03', outcome: 'closed', confidence: 'confirmed' },
    ];
    const orig = planHistoryEvidence(st0, st0.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-04T10:00:00Z' });
    assert.equal(orig.ok, true);
    assert.equal(orig.rows.length, 3);

    const s1 = applyV2Parts(snap, targetId, { rows: [orig.rows[0]] });
    const r1 = planHistoryEvidence(loadStore(s1, V2), loadStore(s1, V2).jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-04T10:05:00Z', repeating: orig });
    assert.equal(r1.ok, true);
    assert.equal(r1.rows.length, 2);

    const s2 = applyV2Parts(s1, targetId, { listValue: r1.jobUpdate.historyRows });
    const r2 = planHistoryEvidence(loadStore(s2, V2), loadStore(s2, V2).jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-04T10:10:00Z', repeating: r1 });
    assert.equal(r2.ok, true, `retry of retry (3 rows, step 2) failed: ${r2.reason}`);
    assert.equal(r2.rows.length, 2);
    assert.equal(r2.jobUpdate, null);

    const s3 = applyV2Parts(s2, targetId, { rows: [r2.rows[0]] });
    const r3 = planHistoryEvidence(loadStore(s3, V2), loadStore(s3, V2).jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-04T10:15:00Z', repeating: r2.saves[0] });
    assert.equal(r3.ok, true, `retry of retry of retry (3 rows, step 3) failed: ${r3.reason}`);
    assert.equal(r3.rows.length, 1);
    assert.equal(r3.rows[0].eventId, orig.rows[2].eventId);

    const sDone = applyPlanSave(s3, targetId, r3);
    assert.equal(loadStore(sDone, V2).historyIntegrity.get(targetId).whole, true);
  }
});

test('round 4 item 7b: each of the four guards is exercised and fails if removed', () => {
  // Guard 1: verifyPlannedSave partial-landing check catches a combined gap+new repeating save whose partial landing becomes whole
  {
    const { snap, targetId } = cleanJobPair('R4-7B1 Corp', 'r4-7b1-corp', 1282);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eClose = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'closed', confidence: 'confirmed', source: 'mail' });
    const eNew = makeEventRow(jInit, { position: 3, date: '2026-12-04', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const baseList = formatHistoryRows('', [eApp, eClose]);
    const sGap = applyV2Parts(snap, targetId, { listValue: baseList, rows: [eApp] });
    const st = loadStore(sGap, V2);
    // Get valid baseStateDigest via real 2-save plan, then pass an illegal combined single save as `repeating`
    const realPlan = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-03', outcome: 'closed', confidence: 'confirmed' },
      { source: 'mail', date: '2026-12-04', outcome: 'applied', confidence: 'confirmed' },
    ], { now: '2026-12-05T10:00:00Z' });
    const illegalCombined = {
      rows: [eClose, eNew],
      historyRows: formatHistoryRows('', [eApp, eClose, eNew]),
      baseStateDigest: realPlan.saves[0].baseStateDigest,
      baseHistoryRows: baseList,
      expectedWhole: true,
    };
    const res = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [], { now: '2026-12-05T10:05:00Z', repeating: illegalCombined });
    assert.equal(res.ok, false, 'partial-landing guard in verifyPlannedSave must refuse combined gap+new save');
    assert.equal(res.code, 'PLAN_INVALID');
    assert.equal(res.jobId, targetId);
  }

  // Guard 2: two own denials for the same mark in app.evidence must be refused as STALE_MARK (never append a 3rd)
  {
    const { snap, targetId } = cleanJobPair('R4-7B2 Corp', 'r4-7b2-corp', 1284);
    const s = cloneV2(snap);
    const jInit = loadStore(s, V2).jobs.find((j) => j.jobId === targetId);
    s.tabs.Applications.pages[0].values.push(encodeRecord('Applications', {
      applicationId: ids.make(1285), jobId: targetId, batchId: ids.batch, runId: null, attemptId: null,
      channel: 'web', destination: jInit.url, state: 'parked', blockers: ['history'], answerIds: [],
      nextAction: 'confirm', referencesUsed: [], proofDevice: null, proofPath: '', letterPath: '',
      attemptedAt: null, mailDay: null, replyState: '', updatedAt: '2026-12-02T10:00:00Z',
      evidence: [{ at: '2026-12-02T10:00:00Z', kind: 'historyWarning', detail: 'site warning' }],
    }, s.tabs.Applications.pages[0].values[0], { version: 2 }));
    const st0 = loadStore(s, V2);
    const mark = buildHistoryMark(st0, st0.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
    const p = planHistoryAnswer(st0, st0.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(p.ok, true);
    const sDup = cloneV2(s);
    const vals = sDup.tabs.Applications.pages[0].values;
    const evCol = vals[0].indexOf('evidence');
    const ev = JSON.parse(vals.at(-1)[evCol]);
    ev.push(p.warningDenials[0].entry, p.warningDenials[0].entry);
    vals.at(-1)[evCol] = JSON.stringify(ev);
    const stDup = loadStore(sDup, V2);
    const res = planHistoryAnswer(stDup, stDup.jobs.find((j) => j.jobId === targetId), { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:05:00Z' });
    assert.equal(res.ok, false, 'two own denials for same mark must be refused');
    assert.equal(res.code, 'STALE_MARK');
  }

  // Guard 3: order and uniqueness of blocked records in mark (reverse order and duplicates both rejected by parseHistoryMark)
  {
    const idA = ids.make(1286);
    const idB = ids.make(1287);
    assert.ok(idA < idB);
    const baseTail = `${'a'.repeat(12)}:${'b'.repeat(16)}`;
    assert.ok(parseHistoryMark(`v2:2026-12-03:1:1:${idA},${idB}:${baseTail}`), 'sorted unique blocked IDs parse');
    assert.equal(parseHistoryMark(`v2:2026-12-03:1:1:${idB},${idA}:${baseTail}`), null, 'unsorted blocked IDs must be rejected');
    assert.equal(parseHistoryMark(`v2:2026-12-03:1:1:${idA},${idA}:${baseTail}`), null, 'duplicate blocked IDs must be rejected');
  }

  // Guard 4: whole-Sheet check in verifyPlannedSave catches cross-job replaces collision in planHistoryAnswer
  {
    const { snap, targetId: jobAId, siblingId: jobBId } = cleanJobPair('R4-7B4 Corp', 'r4-7b4-corp', 1288);
    const st0 = loadStore(snap, V2);
    const jobA = st0.jobs.find((j) => j.jobId === jobAId);
    const jobB = st0.jobs.find((j) => j.jobId === jobBId);
    const markA = buildHistoryMark(st0, jobA, { now: '2026-12-03T10:00:00Z' });
    const dryRun = planHistoryAnswer(st0, jobA, { outcome: 'applied', date: '2026-12-03', mark: markA }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(dryRun.ok, true);
    const targetEvId = dryRun.rows[0].eventId;
    // Now add a damaged row on jobB whose `replaces` names targetEvId!
    const damagedB = makeEventRow(jobB, { position: 1, date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed', source: 'mail', replaces: [targetEvId] });
    const sCollision = applyV2Parts(snap, jobBId, { listValue: formatHistoryRows('', [damagedB]), rows: [damagedB] });
    const stCol = loadStore(sCollision, V2);
    const res = planHistoryAnswer(stCol, stCol.jobs.find((j) => j.jobId === jobAId), { outcome: 'applied', date: '2026-12-03', mark: markA }, { now: '2026-12-03T10:02:00Z' });
    assert.equal(res.ok, false, 'whole-Sheet check in verifyPlannedSave must refuse answer colliding with another job replaces');
    assert.equal(res.code, 'PLAN_INVALID');
    assert.equal(res.jobId, jobAId);
  }
});


// ---- Round 5 review fixes (items 1-5) ---------------------------------------

test('round 5 item 1: code-unit sort order handles mixed-case blocked UUIDs without locale mismatch', () => {
  const { snap, targetId } = cleanJobPair('R5-1 Corp', 'r5-1-corp', 1300);
  const s = cloneV2(snap);
  const jInit = loadStore(s, V2).jobs.find((j) => j.jobId === targetId);
  const appHeader = s.tabs.Applications.pages[0].values[0];
  const lowerId = 'aaaaaaaa-0000-4000-8000-000000000001';
  const upperId = 'BBBBBBBB-0000-4000-8000-000000000002';
  for (const appId of [lowerId, upperId]) {
    s.tabs.Applications.pages[0].values.push(encodeRecord('Applications', {
      applicationId: appId, jobId: targetId, batchId: ids.batch, runId: null, attemptId: null,
      channel: 'web', destination: jInit.url, state: 'parked', blockers: ['history'], answerIds: [],
      nextAction: 'confirm', referencesUsed: [], proofDevice: null, proofPath: '', letterPath: '',
      attemptedAt: null, mailDay: null, replyState: '', updatedAt: '2026-12-02T10:00:00Z',
      evidence: [{ at: '2026-12-02T10:00:00Z', kind: 'historyWarning', detail: 'site warning' }],
    }, appHeader, { version: 2 }));
  }
  const st = loadStore(s, V2);
  const job = st.jobs.find((j) => j.jobId === targetId);
  const mark = buildHistoryMark(st, job, { now: '2026-12-03T10:00:00Z' });
  const parsed = parseHistoryMark(mark);
  assert.ok(parsed !== null, `fresh mark with mixed-case blocked IDs must parse, got null for ${mark}`);
  assert.deepEqual(parsed.blockedIds, [upperId, lowerId], 'code-unit sort puts uppercase B before lowercase a');
  const ans = planHistoryAnswer(st, job, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
  assert.equal(ans.ok, true, `answer with mixed-case blocked IDs must succeed: ${ans.reason}`);
  assert.equal(ans.warningDenials.length, 2);
});

test('round 5 item 2: loader never throws on exotic JSON values in old history cell and leaves other jobs unaffected', () => {
  const exoticCells = [
    ['null-proto-like toString:0', JSON.stringify([{ source: { toString: 0 }, outcome: 'applied' }])],
    ['nested arrays', JSON.stringify([{ source: [1, [2, { toString: 0 }]], date: [2026, 12, 1], outcome: 'applied', confidence: 'confirmed' }])],
    ['null fields', JSON.stringify([{ source: null, date: null, outcome: 'applied', confidence: null }])],
    ['numbers and booleans', JSON.stringify([{ source: true, date: 20261201, outcome: 'applied', confidence: false }])],
    ['object with toJSON key', JSON.stringify([{ source: { toJSON: 0, a: 1 }, date: { toJSON: 'x' }, outcome: 'applied', confidence: 'confirmed' }])],
  ];

  let seq = 1310;
  for (const [label, cellText] of exoticCells) {
    const { snap, targetId, siblingId } = cleanJobPair(`R5-2-${seq}`, `r5-2-${seq}`, (seq += 2));
    // Give siblingId a healthy settled event so we verify it is completely unaffected
    const jSibInit = loadStore(snap, V2).jobs.find((j) => j.jobId === siblingId);
    const sibEv = makeEventRow(jSibInit, { position: 1, date: '2026-11-20', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    let s = applyV2Parts(snap, siblingId, { listValue: formatHistoryRows('', [sibEv]), rows: [sibEv] });
    s = editJobCell(s, targetId, 'history', cellText);

    let st;
    assert.doesNotThrow(() => {
      st = loadStore(s, V2);
    }, `${label}: loadStore must never throw on exotic old history cell`);
    assert.equal(st.historyIntegrity.get(siblingId).whole, true, `${label}: healthy sibling job must remain whole and unaffected`);
    assert.equal(st.jobs.find((j) => j.jobId === siblingId).history.length, 1);
    assert.equal(st.historyIntegrity.get(targetId).whole, false, `${label}: changed old cell holds target job`);

    const copy = planOldCellCopy(st, st.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
    assert.equal(copy.ok, true, `${label}: old-cell copy failed: ${copy.reason}`);
    assert.equal(copy.rows.length, 1);
    const sCopied = applyPlanSave(s, targetId, copy);
    const stCopied = loadStore(sCopied, V2);
    const mark = buildHistoryMark(stCopied, stCopied.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:05:00Z' });
    const ans = planHistoryAnswer(stCopied, stCopied.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-03', mark }, { now: '2026-12-03T10:06:00Z' });
    assert.equal(ans.ok, true, `${label}: repair answer failed: ${ans.reason}`);
    assert.equal(loadStore(applyPlanSave(sCopied, targetId, ans), V2).historyIntegrity.get(targetId).whole, true);
  }
});

test('round 5 item 3: position never refuses anything — 3x1666 partial-save sequence, all 5 answers, evidence and old-cell copy past 5000', () => {
  // Coordinator's exact scenario: 3 times plan 1,666 new applications, land only list and last row,
  // repairing with "did not apply" after the first two -> rows at 1666, 1667, 3333, 3334, 5000!
  const { snap, targetId } = cleanJobPair('R5-3 Corp', 'r5-3-corp', 1330);
  let cur = cloneV2(snap);
  for (let round = 1; round <= 3; round += 1) {
    const st = loadStore(cur, V2);
    const job = st.jobs.find((j) => j.jobId === targetId);
    const batch = [];
    for (let i = 1; i <= 1666; i += 1) {
      batch.push({ source: `r${round}-${i}`, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' });
    }
    const plan = planHistoryEvidence(st, job, batch, { now: `2026-12-0${round}T10:00:00Z` });
    assert.equal(plan.ok, true, `round ${round} evidence plan failed: ${plan.reason}`);
    assert.equal(plan.rows.length, 1666);
    // Land ONLY the list and the last row!
    cur = applyV2Parts(cur, targetId, { listValue: plan.jobUpdate.historyRows, rows: [plan.rows.at(-1)] });
    if (round < 3) {
      const stMid = loadStore(cur, V2);
      const jMid = stMid.jobs.find((j) => j.jobId === targetId);
      const mark = buildHistoryMark(stMid, jMid, { now: `2026-12-0${round}T11:00:00Z` });
      const rep = planHistoryAnswer(stMid, jMid, { outcome: 'notApplied', date: '', mark }, { now: `2026-12-0${round}T11:01:00Z` });
      assert.equal(rep.ok, true, `round ${round} repair failed: ${rep.reason}`);
      cur = applyPlanSave(cur, targetId, rep);
    }
  }

  const stAt5000 = loadStore(cur, V2);
  const positions = stAt5000.historyIntegrity.get(targetId).rows.map((r) => r.position).sort((a, b) => a - b);
  assert.deepEqual(positions, [1666, 1667, 3333, 3334, 5000]);

  // All FIVE answers MUST succeed past position 5000!
  const j5000 = stAt5000.jobs.find((j) => j.jobId === targetId);
  const mark5000 = buildHistoryMark(stAt5000, j5000, { now: '2026-12-05T10:00:00Z' });
  for (const outcome of ['applied', 'notApplied', 'rejected', 'withdrawn', 'closed']) {
    const ans = planHistoryAnswer(stAt5000, j5000, { outcome, date: '2026-12-05', mark: mark5000 }, { now: '2026-12-05T10:01:00Z' });
    assert.equal(ans.ok, true, `answer ${outcome} past position 5000 must succeed: ${ans.reason}`);
    assert.ok(ans.rows.some((r) => r.position === 5001));
    assert.equal(loadStore(applyPlanSave(cur, targetId, ans), V2).historyIntegrity.get(targetId).whole, true);
  }

  // Evidence AND old-cell copy after a row at position 5000 MUST also succeed!
  const { snap: snap2, targetId: t2 } = cleanJobPair('R5-3B Corp', 'r5-3b-corp', 1332);
  const j2Init = loadStore(snap2, V2).jobs.find((j) => j.jobId === t2);
  const row5000 = makeEventRow(j2Init, { position: 5000, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  const s5000 = applyV2Parts(snap2, t2, { listValue: formatHistoryRows('', [row5000]), rows: [row5000] });
  const st2 = loadStore(s5000, V2);
  const evPast = planHistoryEvidence(st2, st2.jobs.find((j) => j.jobId === t2), [
    { source: 'mail', date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed' },
  ], { now: '2026-12-03T10:00:00Z' });
  assert.equal(evPast.ok, true, `evidence past position 5000 must succeed: ${evPast.reason}`);
  assert.equal(evPast.rows[0].position, 5001);

  const sOld5000 = editJobCell(s5000, t2, 'history', JSON.stringify([{ source: 'late-v1', date: '2026-12-02', outcome: 'applied', confidence: 'confirmed' }]));
  const stOld = loadStore(sOld5000, V2);
  const copyPast = planOldCellCopy(stOld, stOld.jobs.find((j) => j.jobId === t2), { now: '2026-12-03T10:00:00Z' });
  assert.equal(copyPast.ok, true, `old-cell copy past position 5000 must succeed: ${copyPast.reason}`);
  assert.equal(copyPast.rows[0].position, 5001);
});

test('round 5 item 4 + round 6 item 1: damaged job never saves a new ending as certain across every edited column (whole & held) + all-column/deletion generator', () => {
  const keyChangedModes = new Set(['date', 'outcome->closed', 'outcome->applied', 'outcome->uncertain', 'source']);
  const editModes = [
    ['date', (r, h) => { r[h.indexOf('date')] = '2026-12-04'; }],
    ['outcome->closed', (r, h) => { r[h.indexOf('outcome')] = 'closed'; }],
    ['outcome->applied', (r, h) => { r[h.indexOf('outcome')] = 'applied'; }],
    ['outcome->uncertain', (r, h) => { r[h.indexOf('outcome')] = 'uncertain'; }],
    ['source', (r, h) => { r[h.indexOf('source')] = 'edited-source'; }],
    ['confidence', (r, h) => { r[h.indexOf('confidence')] = 'ambiguous'; }],
    ['role', (r, h) => { r[h.indexOf('role')] = 'Edited Role'; }],
    ['position', (r, h) => { r[h.indexOf('position')] = 99; }],
    ['replaces', (r, h) => { r[h.indexOf('replaces')] = JSON.stringify([ids.make(999)]); }],
    ['answerTo', (r, h) => { r[h.indexOf('answerTo')] = 'tampered-mark'; }],
    ['eventId', (r, h) => {
      const c = h.indexOf('eventId');
      r[c] = `${r[c].slice(0, -1)}${r[c].at(-1) === '0' ? '1' : '0'}`;
    }],
  ];

  const setupForEdit = (seedNum, mutateFn) => {
    const { snap, targetId, siblingId } = cleanJobPair(`R5-4-${seedNum}`, `r5-4-${seedNum}`, seedNum);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eRej = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail', role: '' });
    const sPre = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp, eRej]), rows: [eApp, eRej] });
    const ah = sPre.tabs.ApplicationHistory.pages[0].values;
    mutateFn(ah.at(-1), ah[0]);
    const stPre = loadStore(sPre, V2);
    assert.equal(stPre.historyIntegrity.get(targetId).whole, false);
    const mark = buildHistoryMark(stPre, stPre.jobs.find((j) => j.jobId === targetId), { now: '2026-12-02T10:00:00Z' });
    const rep = planHistoryAnswer(stPre, stPre.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark }, { now: '2026-12-02T10:01:00Z' });
    assert.equal(rep.ok, true, rep.reason);
    const sWhole = applyPlanSave(sPre, targetId, rep);
    assert.equal(loadStore(sWhole, V2).historyIntegrity.get(targetId).whole, true);
    return { sWhole, targetId, siblingId, eApp };
  };

  let seq = 1340;
  for (const [colLabel, mutateFn] of editModes) {
    const keyChanged = keyChangedModes.has(colLabel);

    // Whole job: key-preserved edits are skipped; key-changed edits add 1 doubtful row, hold employer, and settle with every answer!
    {
      const { sWhole, targetId, siblingId } = setupForEdit((seq += 2), mutateFn);
      const st = loadStore(sWhole, V2);
      const ev = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [
        { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', role: '' },
      ], { now: '2026-12-04T10:00:00Z' });
      assert.equal(ev.ok, true);
      if (!keyChanged) {
        assert.equal(ev.rows.length, 0, `${colLabel} (whole): known by (source,date,outcome)`);
        assert.equal(employerReservation(st, st.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);
      } else {
        assert.equal(ev.rows.length, 1, `${colLabel} (whole): key-changed damaged job adds 1 doubtful row`);
        assert.equal(ev.rows[0].confidence, 'ambiguous', `${colLabel} (whole): new ending in damaged job must be ambiguous`);
        const sWithDoubt = applyPlanSave(sWhole, targetId, ev);
        const stDoubt = loadStore(sWithDoubt, V2);
        assert.equal(stDoubt.historyIntegrity.get(targetId).whole, true);
        assert.equal(employerReservation(stDoubt, stDoubt.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true, `${colLabel}: employer must stay held`);
        // Mail found a third time adds nothing!
        const ev3 = planHistoryEvidence(stDoubt, stDoubt.jobs.find((j) => j.jobId === targetId), [
          { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', role: 'Another Role' },
        ], { now: '2026-12-04T11:00:00Z' });
        assert.equal(ev3.ok, true);
        assert.equal(ev3.rows.length, 0, `${colLabel}: third search must add nothing`);
        // Each of the 5 answers settles the job cleanly!
        const mark = buildHistoryMark(stDoubt, stDoubt.jobs.find((j) => j.jobId === targetId), { now: '2026-12-04T12:00:00Z' });
        for (const outcome of ['applied', 'notApplied', 'rejected', 'withdrawn', 'closed']) {
          const ans = planHistoryAnswer(stDoubt, stDoubt.jobs.find((j) => j.jobId === targetId), { outcome, date: '2026-12-04', mark }, { now: '2026-12-04T12:01:00Z' });
          assert.equal(ans.ok, true, `${colLabel} settle with ${outcome}: ${ans.reason}`);
          const stSettled = loadStore(applyPlanSave(sWithDoubt, targetId, ans), V2);
          assert.equal(stSettled.historyIntegrity.get(targetId).whole, true);
          const reserved = employerReservation(stSettled, stSettled.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved;
          assert.equal(reserved, outcome === 'applied' || outcome === 'notApplied', `${colLabel} settle with ${outcome}`);
        }
      }
    }

    // Held job (Dec 1 app deleted): re-finding both mails never frees employer!
    {
      const { sWhole, targetId, siblingId, eApp } = setupForEdit((seq += 2), mutateFn);
      const sHeld = cloneV2(sWhole);
      const vals = sHeld.tabs.ApplicationHistory.pages[0].values;
      vals.splice(vals.findIndex((r, i) => i > 0 && r[vals[0].indexOf('eventId')] === eApp.eventId), 1);
      const stHeld = loadStore(sHeld, V2);
      assert.equal(stHeld.historyIntegrity.get(targetId).whole, false);
      const ev = planHistoryEvidence(stHeld, stHeld.jobs.find((j) => j.jobId === targetId), [
        { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
        { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', role: '' },
      ], { now: '2026-12-04T10:00:00Z' });
      assert.equal(ev.ok, true);
      let sAfter = sHeld;
      for (const sv of ev.saves) sAfter = applyPlanSave(sAfter, targetId, sv);
      const stAfter = loadStore(sAfter, V2);
      assert.equal(stAfter.historyIntegrity.get(targetId).whole, true);
      assert.equal(employerReservation(stAfter, stAfter.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true, `${colLabel} (held): employer must stay held`);
    }
  }

  // Extended generator: any single edit OR deletion after "still open", then mail found again
  // with random role and confidence -> NEVER ends free without a new answer!
  let seed = 0x54545454;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const roles = ['', 'Staff Engineer', 'Lead', 'Principal'];
  const confs = ['confirmed', 'ambiguous'];
  for (let trial = 0; trial < 55; trial += 1) {
    const [, mutateFn] = editModes[trial % editModes.length];
    const { sWhole, targetId, siblingId, eApp } = setupForEdit((seq += 2), mutateFn);
    let cur = sWhole;
    const holdMode = trial % 5;
    if (holdMode === 1) {
      // Delete Dec 1 application row
      cur = cloneV2(cur);
      const vals = cur.tabs.ApplicationHistory.pages[0].values;
      vals.splice(vals.findIndex((r, i) => i > 0 && r[vals[0].indexOf('eventId')] === eApp.eventId), 1);
    } else if (holdMode === 2) {
      // List-only later evidence
      const st = loadStore(cur, V2);
      const p = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [
        { source: 'extra', date: '2026-12-04', outcome: 'applied', confidence: 'confirmed' },
      ], { now: '2026-12-04T09:00:00Z' });
      cur = applyV2Parts(cur, targetId, { listValue: p.jobUpdate.historyRows });
    } else if (holdMode === 3) {
      // Blank list
      cur = editJobCell(cur, targetId, 'historyRows', '');
    } else if (holdMode === 4) {
      // Delete the replaced rejection row itself and repair again with still-open!
      cur = cloneV2(cur);
      const vals = cur.tabs.ApplicationHistory.pages[0].values;
      const jCol = vals[0].indexOf('jobId');
      const idCol = vals[0].indexOf('eventId');
      const delIdx = vals.findIndex((r, i) => i > 0 && r[jCol] === targetId && r[idCol] !== eApp.eventId);
      if (delIdx > 0) vals.splice(delIdx, 1);
      const stDel = loadStore(cur, V2);
      const m2 = buildHistoryMark(stDel, stDel.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
      const r2 = planHistoryAnswer(stDel, stDel.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark: m2 }, { now: '2026-12-03T10:01:00Z' });
      assert.equal(r2.ok, true);
      cur = applyPlanSave(cur, targetId, r2);
    }
    const st = loadStore(cur, V2);
    const search = [
      ...(rand() < 0.8 ? [{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }] : []),
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: confs[Math.floor(rand() * confs.length)], role: roles[Math.floor(rand() * roles.length)] },
      ...(holdMode === 2 ? [{ source: 'extra', date: '2026-12-04', outcome: 'applied', confidence: 'confirmed' }] : []),
    ];
    const plan = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), search, { now: '2026-12-04T12:00:00Z' });
    assert.equal(plan.ok, true);
    for (const sv of plan.saves) cur = applyPlanSave(cur, targetId, sv);
    const stEnd = loadStore(cur, V2);
    const free = !employerReservation(stEnd, stEnd.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved;
    assert.equal(free, false, `all-column/deletion trial ${trial}: must never end free without a new answer`);
  }
});

test('round 5 item 5: five targeted guard/formula tests (replacing-row ID, present rows in nextPos, gap pos in nextPos, init whole-Sheet check, mark outcome validation)', () => {
  // 5a. The replacing row needs a right ID: a wrong-ID row naming an edited rejection in `replaces` does NOT make it known in a held job!
  {
    const { snap, targetId } = cleanJobPair('R5-5A Corp', 'r5-5a-corp', 1500);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eRej = makeEventRow(jInit, { position: 1, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    const badRej = { ...eRej, role: 'Edited' }; // wrong eventId!
    const replGood = makeEventRow(jInit, { position: 2, date: '2026-12-02', outcome: 'applied', confidence: 'confirmed', source: 'your answer', replaces: [badRej.eventId] });
    const badRepl = { ...replGood, eventId: `${replGood.eventId.slice(0, -1)}${replGood.eventId.at(-1) === '0' ? '1' : '0'}` }; // replacing row ALSO has wrong ID!
    const sHeld = applyV2Parts(snap, targetId, { listValue: '', rows: [badRej, badRepl] });
    const stHeld = loadStore(sHeld, V2);
    const ev = planHistoryEvidence(stHeld, stHeld.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed' },
    ], { now: '2026-12-04T10:00:00Z' });
    assert.equal(ev.ok, true);
    assert.equal(ev.rows.length, 1, 'wrong-ID replacing row must NOT mark an edited ending as known');
  }

  // 5b. Rows present count in nextAppendPosition (2 rows at pos 1 + 2 missing rows => nextPos = max(1, 2 + 2) + 1 = 5, not 3)
  {
    const { snap, targetId } = cleanJobPair('R5-5B Corp', 'r5-5b-corp', 1502);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const e1 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const e1r = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail', replaces: [e1.eventId] });
    const e2 = makeEventRow(jInit, { position: 2, date: '2026-12-02', outcome: 'applied', confidence: 'confirmed', source: 's2' });
    const e3 = makeEventRow(jInit, { position: 3, date: '2026-12-03', outcome: 'applied', confidence: 'confirmed', source: 's3' });
    // e1 & e1r present (both at pos 1 -> baseMaxPos=1, existingRows.length=2); e2 & e3 missing (missingCount=2)
    const s = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e1, e1r, e2, e3]), rows: [e1, e1r] });
    const st = loadStore(s, V2);
    const plan = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [
      { source: 's4', date: '2026-12-04', outcome: 'applied', confidence: 'confirmed' },
    ], { now: '2026-12-05T10:00:00Z' });
    assert.equal(plan.ok, true);
    assert.equal(plan.rows[0].position, 5, 'existingRows.length (2) + missingCount (2) + 1 = 5 must keep missing pos 3 free');
  }

  // 5c. Gap positions count in nextAppendPosition (missing row at sparse pos 20 restored alongside new entry => new entry gets pos 21)
  {
    const { snap, targetId } = cleanJobPair('R5-5C Corp', 'r5-5c-corp', 1504);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eGap20 = makeEventRow(jInit, { position: 20, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const s = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eGap20]), rows: [] });
    const st = loadStore(s, V2);
    const plan = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' },
      { source: 'portal', date: '2026-12-02', outcome: 'applied', confidence: 'confirmed' },
    ], { now: '2026-12-03T10:00:00Z' });
    assert.equal(plan.ok, true);
    assert.equal(plan.saves.length, 2);
    assert.equal(plan.saves[0].rows[0].position, 21, 'new row must get position > restored gap position 20');
    assert.equal(plan.saves[1].rows[0].position, 20);
  }

  // 5d. New job's final check uses the whole Sheet (store with an invalid other-job row makes verifyPlannedSave fail PLAN_INVALID)
  {
    const { snap } = cleanJobPair('R5-5D Corp', 'r5-5d-corp', 1506);
    const st = loadStore(snap, V2);
    const newJob = {
      jobId: ids.make(1508), employer: 'FreshCo', employerKey: 'freshco',
      postingId: 'F-1508', url: 'https://freshco.example.test/1508', aliases: [],
      selected: false, dismissed: false, listId: null, verification: 'verified', history: [],
    };
    const orphanOther = makeEventRow({ jobId: ids.make(1509), postingId: 'X', url: 'https://x.example.test', aliases: [] }, {
      position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail',
    });
    const brokenStore = { ...st, applicationHistory: [...st.applicationHistory, orphanOther] };
    const res = planHistoryChange(brokenStore, newJob, {
      kind: 'init',
      entries: [{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }],
    }, { now: '2026-12-03T10:00:00Z' });
    assert.equal(res.ok, false, 'init verifyPlannedSave must validate against the full Sheet');
    assert.equal(res.code, 'PLAN_INVALID');
    assert.equal(res.jobId, newJob.jobId);
  }

  // 5e. Outcome in a mark suffix (`mark|date|outcome`) is checked when read by parseHistoryMark
  {
    const { snap, targetId } = cleanJobPair('R5-5E Corp', 'r5-5e-corp', 1510);
    const st = loadStore(snap, V2);
    const mark = buildHistoryMark(st, st.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
    const good = parseHistoryMark(`${mark}|2026-12-03|applied`);
    assert.ok(good !== null);
    assert.equal(good.answerDate, '2026-12-03');
    assert.equal(good.answerOutcome, 'applied');
    assert.equal(parseHistoryMark(`${mark}|2026-12-03|bogusOutcome`), null, 'invalid outcome in mark suffix must be rejected');
  }
});


// ---- Round 6 review fixes (items 1-3) ---------------------------------------

test('round 6 item 1: damaged job downgrades any new ending to ambiguous (role/confidence change, unlisted->deleted->re-found, new later ending, three hand edits, undamaged control)', () => {
  // 1a. Edited date/outcome/source -> still open -> mail found again with changed role, changed confidence (ambiguous->confirmed), and BOTH changed at once
  for (const [label, initConf, nextRole, nextConf, seqNum] of [
    ['different role', 'confirmed', 'Staff Engineer', 'confirmed', 1600],
    ['ambiguous->confirmed', 'ambiguous', '', 'confirmed', 1602],
    ['role AND confidence changed', 'ambiguous', 'Principal Engineer', 'confirmed', 1604],
  ]) {
    const { snap, targetId, siblingId } = cleanJobPair(`R6-1A-${seqNum}`, `r6-1a-${seqNum}`, seqNum);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eRej = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'rejected', confidence: initConf, source: 'mail', role: '' });
    const sPre = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp, eRej]), rows: [eApp, eRej] });
    // Edit rejection date Dec 3 -> Dec 4
    const ah = sPre.tabs.ApplicationHistory.pages[0].values;
    ah.at(-1)[ah[0].indexOf('date')] = '2026-12-04';
    const stPre = loadStore(sPre, V2);
    const m = buildHistoryMark(stPre, stPre.jobs.find((j) => j.jobId === targetId), { now: '2026-12-02T10:00:00Z' });
    const rep = planHistoryAnswer(stPre, stPre.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark: m }, { now: '2026-12-02T10:01:00Z' });
    const sOpen = applyPlanSave(sPre, targetId, rep);
    const stOpen = loadStore(sOpen, V2);
    assert.equal(stOpen.historyIntegrity.get(targetId).whole, true);

    const ev = planHistoryEvidence(stOpen, stOpen.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: nextConf, role: nextRole },
    ], { now: '2026-12-04T10:00:00Z' });
    assert.equal(ev.ok, true);
    assert.equal(ev.rows.length, 1, `${label}: must save doubtful row`);
    assert.equal(ev.rows[0].confidence, 'ambiguous', `${label}: ending in damaged job must be ambiguous`);
    const sDoubt = applyPlanSave(sOpen, targetId, ev);
    const stDoubt = loadStore(sDoubt, V2);
    assert.equal(employerReservation(stDoubt, stDoubt.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true, `${label}: employer must stay held`);

    // Found a third time adds nothing
    const ev3 = planHistoryEvidence(stDoubt, stDoubt.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', role: 'Yet Another' },
    ], { now: '2026-12-04T11:00:00Z' });
    assert.equal(ev3.rows.length, 0, `${label}: third find must add nothing`);
  }

  // 1b. Rejection row saved without list -> still open -> rejection row deleted -> still open again -> mail found again -> doubtful, employer held!
  {
    const { snap, targetId, siblingId } = cleanJobPair('R6-1B Corp', 'r6-1b-corp', 1610);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eRej = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    // Rejection saved WITHOUT list
    const sUnlisted = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp]), rows: [eApp, eRej] });
    // Still open #1
    const st1 = loadStore(sUnlisted, V2);
    const m1 = buildHistoryMark(st1, st1.jobs.find((j) => j.jobId === targetId), { now: '2026-12-02T10:00:00Z' });
    const r1 = planHistoryAnswer(st1, st1.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark: m1 }, { now: '2026-12-02T10:01:00Z' });
    const sOpen1 = applyPlanSave(sUnlisted, targetId, r1);
    // Delete eRej row (leaving r1's ownRow with dangling replaces: [eRej.eventId]!)
    const sDel = cloneV2(sOpen1);
    const vals = sDel.tabs.ApplicationHistory.pages[0].values;
    vals.splice(vals.findIndex((r, i) => i > 0 && r[vals[0].indexOf('eventId')] === eRej.eventId), 1);
    // Still open #2
    const st2 = loadStore(sDel, V2);
    const m2 = buildHistoryMark(st2, st2.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
    const r2 = planHistoryAnswer(st2, st2.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark: m2 }, { now: '2026-12-03T10:01:00Z' });
    const sOpen2 = applyPlanSave(sDel, targetId, r2);
    const stOpen2 = loadStore(sOpen2, V2);
    assert.equal(stOpen2.historyIntegrity.get(targetId).whole, true);
    // Mail found again -> dangling replaces in job makes it damaged -> saved as doubtful, employer stays held!
    const ev = planHistoryEvidence(stOpen2, stOpen2.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed' },
    ], { now: '2026-12-04T10:00:00Z' });
    assert.equal(ev.ok, true);
    assert.equal(ev.rows.length, 1);
    assert.equal(ev.rows[0].confidence, 'ambiguous', 'dangling replaces in job must downgrade new ending to ambiguous');
    const stAfter = loadStore(applyPlanSave(sOpen2, targetId, ev), V2);
    assert.equal(employerReservation(stAfter, stAfter.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true);
  }

  // 1c. Really new, later ending in a damaged job is saved as doubtful, and "rejected" answer frees the employer!
  {
    const { snap, targetId, siblingId } = cleanJobPair('R6-1C Corp', 'r6-1c-corp', 1612);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eRej = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    const sPre = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp, eRej]), rows: [eApp, eRej] });
    sPre.tabs.ApplicationHistory.pages[0].values.at(-1)[sPre.tabs.ApplicationHistory.pages[0].values[0].indexOf('role')] = 'Edited';
    const stPre = loadStore(sPre, V2);
    const m = buildHistoryMark(stPre, stPre.jobs.find((j) => j.jobId === targetId), { now: '2026-12-02T10:00:00Z' });
    const sOpen = applyPlanSave(sPre, targetId, planHistoryAnswer(stPre, stPre.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark: m }, { now: '2026-12-02T10:01:00Z' }));
    const stOpen = loadStore(sOpen, V2);
    // Brand-new Dec 5 rejection arrives
    const ev = planHistoryEvidence(stOpen, stOpen.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-05', outcome: 'rejected', confidence: 'confirmed' },
    ], { now: '2026-12-05T10:00:00Z' });
    assert.equal(ev.ok, true);
    assert.equal(ev.rows.length, 1);
    assert.equal(ev.rows[0].confidence, 'ambiguous');
    const sDoubt = applyPlanSave(sOpen, targetId, ev);
    const stDoubt = loadStore(sDoubt, V2);
    assert.equal(employerReservation(stDoubt, stDoubt.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, true);
    // Person answers "rejected" -> frees employer!
    const m2 = buildHistoryMark(stDoubt, stDoubt.jobs.find((j) => j.jobId === targetId), { now: '2026-12-05T11:00:00Z' });
    const settle = planHistoryAnswer(stDoubt, stDoubt.jobs.find((j) => j.jobId === targetId), { outcome: 'rejected', date: '2026-12-05', mark: m2 }, { now: '2026-12-05T11:01:00Z' });
    const stFreed = loadStore(applyPlanSave(sDoubt, targetId, settle), V2);
    assert.equal(stFreed.historyIntegrity.get(targetId).whole, true);
    assert.equal(employerReservation(stFreed, stFreed.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, false, '"rejected" answer must settle doubtful ending and free employer');
  }

  // 1d. Three hand edits: edit rejection -> save "still open" -> edit "still open" row -> find mail -> undo edit to "still open" -> stays held!
  {
    const { snap, targetId, siblingId } = cleanJobPair('R6-1D Corp', 'r6-1d-corp', 1614);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eRej = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
    const sPre = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp, eRej]), rows: [eApp, eRej] });
    // Hand edit 1: edit rejection's role
    const ah1 = sPre.tabs.ApplicationHistory.pages[0].values;
    ah1.at(-1)[ah1[0].indexOf('role')] = 'Edit1';
    const stPre = loadStore(sPre, V2);
    const m = buildHistoryMark(stPre, stPre.jobs.find((j) => j.jobId === targetId), { now: '2026-12-02T10:00:00Z' });
    const rep = planHistoryAnswer(stPre, stPre.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark: m }, { now: '2026-12-02T10:01:00Z' });
    const sOpen = applyPlanSave(sPre, targetId, rep);
    // Hand edit 2: edit "still open" row's role (making its ID wrong too!)
    const sEdit2 = cloneV2(sOpen);
    const ah2 = sEdit2.tabs.ApplicationHistory.pages[0].values;
    const roleCol = ah2[0].indexOf('role');
    const openRowIdx = ah2.length - 1;
    const origRole = ah2[openRowIdx][roleCol];
    ah2[openRowIdx][roleCol] = 'Edit2';
    // Find mail while "still open" is edited -> job is damaged -> mail saved as doubtful!
    const stEdit2 = loadStore(sEdit2, V2);
    const ev = planHistoryEvidence(stEdit2, stEdit2.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed' },
    ], { now: '2026-12-04T10:00:00Z' });
    assert.equal(ev.ok, true);
    assert.equal(ev.rows.length, 1);
    assert.equal(ev.rows[0].confidence, 'ambiguous');
    const sFound = applyPlanSave(sEdit2, targetId, ev);
    // Hand edit 3: undo edit 2 on "still open" row -> doubtful ending STILL holds employer!
    const sUndone = cloneV2(sFound);
    sUndone.tabs.ApplicationHistory.pages[0].values[openRowIdx][roleCol] = origRole;
    const stUndone = loadStore(sUndone, V2);
    assert.equal(employerReservation(stUndone, stUndone.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-05T00:00:00Z' }).reserved, true, 'undoing edit to still-open row must leave employer held by doubtful ending');
  }

  // 1e. Control: missing token only (no bad eventId and no dangling replaces) is NOT damaged -> new ending keeps confidence 'confirmed'
  {
    const { snap, targetId } = cleanJobPair('R6-1E Corp', 'r6-1e-corp', 1616);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const sMissingOnly = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp]), rows: [] });
    const st = loadStore(sMissingOnly, V2);
    const ev = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed' },
    ], { now: '2026-12-04T10:00:00Z' });
    assert.equal(ev.ok, true);
    assert.equal(ev.rows[0].confidence, 'confirmed', 'missing-token-only job is not damaged');
  }
});

test('round 6 item 2: deeply nested old history cell (10,000 levels) never overflows stack during load, copy, or answer, and healthy job is unaffected', () => {
  const { snap, targetId, siblingId } = cleanJobPair('R6-2 Corp', 'r6-2-corp', 1620);
  const jSibInit = loadStore(snap, V2).jobs.find((j) => j.jobId === siblingId);
  const sibEv = makeEventRow(jSibInit, { position: 1, date: '2026-11-20', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
  let s = applyV2Parts(snap, siblingId, { listValue: formatHistoryRows('', [sibEv]), rows: [sibEv] });

  // 10,000-level nested array inside old history cell (triggers RangeError in JSON.parse or JSON.stringify)
  const deepCell = `[{"source":{"x":${'['.repeat(10000)}0${']'.repeat(10000)}},"outcome":"applied"}]`;
  s = editJobCell(s, targetId, 'history', deepCell);

  let st;
  assert.doesNotThrow(() => {
    st = loadStore(s, V2);
  }, 'loadStore must never throw RangeError on deeply nested old history cell');
  assert.equal(st.historyIntegrity.get(siblingId).whole, true, 'healthy sibling job loads unaffected');
  assert.equal(st.jobs.find((j) => j.jobId === siblingId).history.length, 1);
  assert.equal(st.historyIntegrity.get(targetId).whole, false, 'target job with deeply nested old cell must be held');

  const job = st.jobs.find((j) => j.jobId === targetId);
  let copy;
  assert.doesNotThrow(() => {
    copy = planOldCellCopy(st, job, { now: '2026-12-03T10:00:00Z' });
  });
  assert.equal(copy.ok, false);
  assert.equal(copy.code, 'UNPARSEABLE_OLD_HISTORY');
  assert.equal(copy.jobId, targetId);

  const mark = buildHistoryMark(st, job, { now: '2026-12-03T10:05:00Z' });
  let ans;
  assert.doesNotThrow(() => {
    ans = planHistoryAnswer(st, job, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:06:00Z' });
  });
  assert.equal(ans.ok, false);
  assert.equal(ans.code, 'UNPARSEABLE_OLD_HISTORY');
  assert.equal(ans.jobId, targetId);
});

test('round 6 item 3: rows above 5,000 count for next position, and answers keep the position of a row above 5,000', () => {
  // 3a. Valid row at position 5005 counts for next position (next new row gets 5006, not 2)
  {
    const { snap, targetId } = cleanJobPair('R6-3A Corp', 'r6-3a-corp', 1622);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const row5005 = makeEventRow(jInit, { position: 5005, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const s = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [row5005]), rows: [row5005] });
    const st = loadStore(s, V2);
    const ev = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [
      { source: 'portal', date: '2026-12-02', outcome: 'applied', confidence: 'confirmed' },
    ], { now: '2026-12-03T10:00:00Z' });
    assert.equal(ev.ok, true, ev.reason);
    assert.equal(ev.rows[0].position, 5006, 'valid row at position 5005 must count so next position is 5006');
  }

  // 3b. Repair answer keeps the position of a valid row above 5,000 (both single row and competing group at 5005!)
  {
    const { snap, targetId } = cleanJobPair('R6-3B Corp', 'r6-3b-corp', 1624);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const unc5005 = makeEventRow(jInit, { position: 5005, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const sBlank = applyV2Parts(snap, targetId, { listValue: '', rows: [unc5005] });
    const st = loadStore(sBlank, V2);
    const job = st.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(st, job, { now: '2026-12-03T10:00:00Z' });
    assert.equal(parseHistoryMark(mark).nextPosition, 5006);
    const ans = planHistoryAnswer(st, job, { outcome: 'applied', date: '2026-12-03', mark }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(ans.ok, true, ans.reason);
    const replRow = ans.rows.find((r) => r.replaces.includes(unc5005.eventId));
    const ownRow = ans.rows.find((r) => r.source === 'your answer');
    assert.equal(replRow.position, 5005, 'repair answer must keep position 5005 of valid row above 5000');
    assert.equal(ownRow.position, 5006, 'answer own row must sit at nextPosition 5006');
  }

  // Competing group at position 5005 also keeps minPos = 5005
  {
    const { snap, targetId } = cleanJobPair('R6-3C Corp', 'r6-3c-corp', 1626);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const base = makeEventRow(jInit, { position: 5005, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const c1 = makeEventRow(jInit, { position: 5005, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail', replaces: [base.eventId] });
    const c2 = makeEventRow(jInit, { position: 5005, date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed', source: 'mail', replaces: [base.eventId] });
    const s = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [base, c1, c2]), rows: [base, c1, c2] });
    const st = loadStore(s, V2);
    const job = st.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(st, job, { now: '2026-12-03T10:00:00Z' });
    const ans = planHistoryAnswer(st, job, { outcome: 'rejected', date: '2026-12-03', mark }, { now: '2026-12-03T10:01:00Z' });
    assert.equal(ans.ok, true, ans.reason);
    const replRow = ans.rows.find((r) => r.replaces.length === 2);
    assert.equal(replRow.position, 5005, 'competing group repair must keep position 5005');
  }
});


// ---- Round 7 review fixes (items 1-2) ---------------------------------------

test('round 7 item 1: gap fill in damaged job tries incoming form first then doubtful form (verifySubsetMatrix across edited date/outcome/source and deleted row, plus certain-token restoration)', () => {
  const buildDamagedWhole = (seqNum, mode) => {
    const { snap, targetId, siblingId } = cleanJobPair(`R7-1-${seqNum}`, `r7-1-${seqNum}`, seqNum);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eRej = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail', role: '' });
    if (mode === 'deleted') {
      // Rejection saved without list -> still open -> rejection deleted -> still open again (dangling replaces)
      const sUnlisted = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp]), rows: [eApp, eRej] });
      const st1 = loadStore(sUnlisted, V2);
      const m1 = buildHistoryMark(st1, st1.jobs.find((j) => j.jobId === targetId), { now: '2026-12-02T10:00:00Z' });
      const sOpen1 = applyPlanSave(sUnlisted, targetId, planHistoryAnswer(st1, st1.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark: m1 }, { now: '2026-12-02T10:01:00Z' }));
      const sDel = cloneV2(sOpen1);
      const vals = sDel.tabs.ApplicationHistory.pages[0].values;
      vals.splice(vals.findIndex((r, i) => i > 0 && r[vals[0].indexOf('eventId')] === eRej.eventId), 1);
      const st2 = loadStore(sDel, V2);
      const m2 = buildHistoryMark(st2, st2.jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T10:00:00Z' });
      const sWhole = applyPlanSave(sDel, targetId, planHistoryAnswer(st2, st2.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark: m2 }, { now: '2026-12-03T10:01:00Z' }));
      return { baseSnap: sWhole, targetId, siblingId };
    }
    const sPre = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp, eRej]), rows: [eApp, eRej] });
    const ah = sPre.tabs.ApplicationHistory.pages[0].values;
    if (mode === 'date') ah.at(-1)[ah[0].indexOf('date')] = '2026-12-04';
    else if (mode === 'outcome') ah.at(-1)[ah[0].indexOf('outcome')] = 'closed';
    else if (mode === 'source') ah.at(-1)[ah[0].indexOf('source')] = 'edited-source';
    const stPre = loadStore(sPre, V2);
    const m = buildHistoryMark(stPre, stPre.jobs.find((j) => j.jobId === targetId), { now: '2026-12-02T10:00:00Z' });
    const sWhole = applyPlanSave(sPre, targetId, planHistoryAnswer(stPre, stPre.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark: m }, { now: '2026-12-02T10:01:00Z' }));
    return { baseSnap: sWhole, targetId, siblingId };
  };

  let seq = 1700;
  for (const mode of ['date', 'outcome', 'source', 'deleted']) {
    const { baseSnap, targetId, siblingId } = buildDamagedWhole((seq += 2), mode);
    const s0 = loadStore(baseSnap, V2);
    assert.equal(s0.historyIntegrity.get(targetId).whole, true);
    const entries = [
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', role: 'Staff Engineer' },
    ];
    const plan = planHistoryEvidence(s0, s0.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-04T10:00:00Z' });
    assert.equal(plan.ok, true, `${mode}: ${plan.reason}`);
    assert.equal(plan.rows.length, 1);
    assert.equal(plan.rows[0].confidence, 'ambiguous');
    assert.equal(plan.rows[0].postingMatch, 'unclear');
    const c = verifySubsetMatrix({
      name: `r7-1:damaged-${mode}`,
      baseSnap,
      targetId,
      siblingId,
      isEvidence: true,
      plan,
      entries,
      earlierList: oldHistoryDigest(''),
      parts: [
        { kind: 'list', value: plan.historyRows },
        { kind: 'row', row: plan.rows[0] },
      ],
    });
    assert.equal(c.subsets, 4);
    assert.equal(c.repeatCellChecks, 4);
  }

  // A damaged job whose missing token belongs to the CERTAIN (`confirmed`) form still gets that exact row back!
  {
    const { snap, targetId } = cleanJobPair('R7-1-certain', 'r7-1-certain', 1720);
    const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
    const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
    const eRej = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail', role: 'Staff Engineer' });
    // Damage eApp (wrong eventId via edited role), and delete eRej (so eRej's `confirmed` token is missing!)
    const sPre = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp, eRej]), rows: [eApp] });
    const ah = sPre.tabs.ApplicationHistory.pages[0].values;
    ah.at(-1)[ah[0].indexOf('role')] = 'Damaged';
    const st = loadStore(sPre, V2);
    const plan = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [
      { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', role: 'Staff Engineer' },
    ], { now: '2026-12-04T10:00:00Z' });
    assert.equal(plan.ok, true, plan.reason);
    assert.equal(plan.rows.length, 1);
    assert.equal(plan.rows[0].eventId, eRej.eventId, 'missing certain-form token must be restored with its exact original eventId');
    assert.equal(plan.rows[0].confidence, 'confirmed');
    assert.equal(plan.rows[0].postingMatch, 'exact');
    assert.equal(plan.jobUpdate, null);
  }
});

test('round 7 item 2: unlisted doubtful row in damaged job is not added twice when mail is found again as confirmed', () => {
  const { snap, targetId } = cleanJobPair('R7-2 Corp', 'r7-2-corp', 1722);
  const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
  const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  const eRej = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail', role: '' });
  const sPre = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [eApp, eRej]), rows: [eApp, eRej] });
  sPre.tabs.ApplicationHistory.pages[0].values.at(-1)[sPre.tabs.ApplicationHistory.pages[0].values[0].indexOf('date')] = '2026-12-04';
  const stPre = loadStore(sPre, V2);
  const m = buildHistoryMark(stPre, stPre.jobs.find((j) => j.jobId === targetId), { now: '2026-12-02T10:00:00Z' });
  const sWhole = applyPlanSave(sPre, targetId, planHistoryAnswer(stPre, stPre.jobs.find((j) => j.jobId === targetId), { outcome: 'applied', date: '2026-12-02', mark: m }, { now: '2026-12-02T10:01:00Z' }));

  const st0 = loadStore(sWhole, V2);
  const entries = [{ source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', role: 'Staff Engineer' }];
  const plan1 = planHistoryEvidence(st0, st0.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-04T10:00:00Z' });
  assert.equal(plan1.ok, true);
  assert.equal(plan1.rows.length, 1);
  assert.equal(plan1.rows[0].confidence, 'ambiguous');

  // Land ONLY the doubtful row (without its list)!
  const sRowOnly = applyV2Parts(sWhole, targetId, { rows: plan1.rows });
  const stRowOnly = loadStore(sRowOnly, V2);
  assert.equal(stRowOnly.historyIntegrity.get(targetId).whole, false);

  // Later session finds the same mail again as `confirmed`: MUST leave unlisted doubtful row alone (0 rows, null jobUpdate)!
  const later = planHistoryEvidence(stRowOnly, stRowOnly.jobs.find((j) => j.jobId === targetId), entries, { now: '2026-12-04T11:00:00Z' });
  assert.equal(later.ok, true, later.reason);
  assert.equal(later.rows.length, 0, 'unlisted doubtful row must not be added twice when mail is re-found as confirmed');
  assert.equal(later.jobUpdate, null);
});

// ---- Slice 2 follow-ups from Slice 1 ----

test('slice 2 follow-up: copied integrity-hold entry (spread, JSON, structuredClone) is still refused by writers', () => {
  const { snap, targetId } = cleanJobPair('S2-Hold Corp', 's2-hold-corp', 1800);
  const s0 = loadStore(snap, V2);
  const j0 = s0.jobs.find((j) => j.jobId === targetId);
  const broken = loadStore(editJobCell(snap, targetId, 'historyRows', ''), V2);
  const holdEntry = broken.jobs.find((j) => j.jobId === targetId).history[0];
  const copies = [
    { name: 'spread', value: { ...holdEntry } },
    { name: 'json', value: JSON.parse(JSON.stringify(holdEntry)) },
    { name: 'structuredClone', value: structuredClone(holdEntry) },
  ];
  for (const { name, value } of copies) {
    const resEv = planHistoryEvidence(s0, j0, [value], { now: NOW });
    assert.equal(resEv.ok, false, `planHistoryEvidence must refuse ${name} copy of integrity hold`);
    assert.equal(resEv.code, 'MALFORMED');
    const resInit = planNewJobHistory(j0, [value], { now: NOW, version: 2 });
    assert.equal(resInit.ok, false, `planNewJobHistory must refuse ${name} copy of integrity hold`);
    assert.equal(resInit.code, 'MALFORMED');
  }
});

test('slice 2 follow-up: missing row above position 5,000 found again together with a new entry avoids PLAN_INVALID and splits saves safely', () => {
  const { snap, targetId, siblingId } = cleanJobPair('S2-5000 Corp', 's2-5000-corp', 1802);
  const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
  const e5004 = makeEventRow(jInit, { position: 5004, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  const e5005 = makeEventRow(jInit, { position: 5005, date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed', source: 'mail' });
  // Only e5004 is present; e5005 (above 5,000) is missing from ApplicationHistory while listed in historyRows.
  const snapMissing = applyV2Parts(snap, targetId, {
    listValue: formatHistoryRows('', [e5004, e5005]),
    rows: [e5004],
  });
  const st = loadStore(snapMissing, V2);
  const job = st.jobs.find((j) => j.jobId === targetId);
  assert.equal(st.historyIntegrity.get(targetId).whole, false);

  const plan = planHistoryEvidence(st, job, [
    { source: 'mail', date: '2026-12-02', outcome: 'rejected', confidence: 'confirmed' },
    { source: 'mail', date: '2026-12-03', outcome: 'applied', confidence: 'confirmed' },
  ], { now: '2026-12-04T10:00:00Z' });
  assert.equal(plan.ok, true, `must not fail with PLAN_INVALID: ${plan.code} ${plan.reason}`);
  assert.equal(plan.saves.length, 2, 'must split into [new+list, gap] saves');
  assert.equal(plan.saves[0].rows.length, 1);
  assert.equal(plan.saves[0].rows[0].outcome, 'applied');
  assert.equal(plan.saves[0].expectedWhole, false);
  assert.equal(plan.saves[1].rows.length, 1);
  assert.equal(plan.saves[1].rows[0].eventId, e5005.eventId);
  assert.equal(plan.saves[1].jobUpdate, null);
  assert.equal(plan.saves[1].expectedWhole, true);

  // Applying save 1 keeps job held; applying save 2 makes it whole with Dec 3 application open!
  const after1 = applyPlanSave(snapMissing, targetId, plan.saves[0]);
  assert.equal(loadStore(after1, V2).historyIntegrity.get(targetId).whole, false);
  assert.equal(employerReservation(loadStore(after1, V2), loadStore(after1, V2).jobs.find((j) => j.jobId === siblingId), { now: NOW }).reserved, true);
  const after2 = applyPlanSave(after1, targetId, plan.saves[1]);
  const st2 = loadStore(after2, V2);
  assert.equal(st2.historyIntegrity.get(targetId).whole, true);
  assert.equal(openHistory(st2.jobs.find((j) => j.jobId === targetId)), true);
});

test('slice 2 follow-up: damaged job with both certain and doubtful forms of an ending missing restores the certain form first', () => {
  const { snap, targetId } = cleanJobPair('S2-BothForms Corp', 's2-bothforms-corp', 1804);
  const jInit = loadStore(snap, V2).jobs.find((j) => j.jobId === targetId);
  const eApp = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
  const eCertain = makeEventRow(jInit, { position: 2, date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', source: 'mail', role: 'Staff Engineer' });
  const eDoubtful = makeEventRow(jInit, { position: 3, date: '2026-12-03', outcome: 'rejected', confidence: 'ambiguous', source: 'mail', role: 'Staff Engineer' });
  // Damage eApp (tampered role so eventId !== eventIdFor), and omit BOTH eCertain and eDoubtful from ApplicationHistory!
  const sPre = applyV2Parts(snap, targetId, {
    listValue: formatHistoryRows('', [eApp, eCertain, eDoubtful]),
    rows: [eApp],
  });
  const ah = sPre.tabs.ApplicationHistory.pages[0].values;
  ah.at(-1)[ah[0].indexOf('role')] = 'Tampered';

  const st = loadStore(sPre, V2);
  const plan = planHistoryEvidence(st, st.jobs.find((j) => j.jobId === targetId), [
    { source: 'mail', date: '2026-12-03', outcome: 'rejected', confidence: 'confirmed', role: 'Staff Engineer' },
  ], { now: '2026-12-04T10:00:00Z' });
  assert.equal(plan.ok, true, plan.reason);
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.rows[0].eventId, eCertain.eventId, 'certain form must be restored first');
  assert.equal(plan.rows[0].confidence, 'confirmed');
  assert.equal(plan.rows[0].postingMatch, 'exact');
  assert.equal(plan.jobUpdate, null);
});

test('slice 2 follow-up: planning evidence across 600 jobs shares whole-Sheet verification cleanly and catches cross-job faults', () => {
  const bigSnap = snapshotV2((all) => {
    const template = all.Jobs.find((x) => x.jobId === ids.job.F);
    for (let i = 0; i < 600; i += 1) {
      const jobId = ids.make(5000 + i);
      const job = {
        ...template, jobId, employer: `Bulk Co ${i}`, employerKey: `bulk-co-${i}`,
        postingId: `BULK-${i}`, url: `https://bulk-${i}.example.test/1`,
        selected: false, listId: null, number: null, oldHistory: '', historyRows: '',
      };
      const ev = makeEventRow(job, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: 'mail' });
      job.historyRows = formatHistoryRows('', [ev]);
      all.Jobs.push(job);
      all.ApplicationHistory.push(ev);
    }
  });
  const st = loadStore(bigSnap, V2);
  const bulkJobs = st.jobs.filter((j) => j.employerKey.startsWith('bulk-co-'));
  assert.equal(bulkJobs.length, 600);

  const started = Date.now();
  for (const job of bulkJobs) {
    const res = planHistoryEvidence(st, job, [
      { source: 'mail', date: '2026-12-05', outcome: 'rejected', confidence: 'confirmed' },
    ], { now: '2026-12-06T10:00:00Z' });
    assert.equal(res.ok, true, `${job.jobId}: ${res.reason}`);
    assert.equal(res.rows.length, 1);
  }
  const elapsedMs = Date.now() - started;
  assert.ok(elapsedMs < 5000, `600-job evidence planning took ${elapsedMs} ms, expected < 5000 ms`);

  // The whole-Sheet check must STILL catch a cross-job replaces fault in the store!
  const target = bulkJobs[0];
  const other = bulkJobs[1];
  const otherEv = st.applicationHistory.find((r) => r.jobId === other.jobId);
  const poisoned = {
    ...st,
    applicationHistory: [...st.applicationHistory, { ...otherEv, replaces: [st.applicationHistory.find((r) => r.jobId === target.jobId).eventId] }],
  };
  const bad = planHistoryEvidence(poisoned, target, [
    { source: 'mail', date: '2026-12-05', outcome: 'rejected', confidence: 'confirmed' },
  ], { now: '2026-12-06T10:00:00Z' });
  assert.equal(bad.ok, false, 'cross-job fault in store must still be refused');
  assert.equal(bad.code, 'PLAN_INVALID');
});
