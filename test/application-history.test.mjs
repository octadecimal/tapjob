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

function applyV2Parts(snap, jobId, { listValue, rows = [], warningUpdate } = {}) {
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
  if (warningUpdate) {
    const appValues = next.tabs.Applications.pages[0].values;
    const h = appValues[0];
    const idAt = h.indexOf('applicationId');
    const evAt = h.indexOf('evidence');
    const blAt = h.indexOf('blockers');
    for (const upd of warningUpdate) {
      const row = appValues.find((r, i) => i > 0 && r[idAt] === upd.applicationId);
      assert.ok(row);
      row[evAt] = JSON.stringify(upd.evidence);
      row[blAt] = JSON.stringify(upd.blockers);
    }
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

test('parseProfile refuses version 2 and 2-to-1 by default, and accepts version 2 only when opted in', () => {
  const base = records().Profile;
  const setVersion = (v) => base.map((r) => (r.key === 'schemaVersion' ? { ...r, value: String(v) } : r));
  assert.equal(parseProfile(setVersion(1)).schemaVersion, 1);
  assert.throws(() => parseProfile(setVersion(2)), code('SCHEMA_VERSION'));
  assert.throws(() => parseProfile(setVersion('2-to-1')), code('SCHEMA_VERSION'));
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

  // Default (outside tests): v2 is refused by both proven and openSheet
  assert.equal(proven(input, binding)?.refusal.code, 'SCHEMA_VERSION');
  const refused = openSheet(input, { now: NOW, lockRoot });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'SCHEMA_VERSION');

  // With versions: [1, 2], openSheet opens v2, loads historyIntegrity, appends ApplicationHistory, updates Jobs, and refuses updating ApplicationHistory
  assert.equal(proven(input, binding, V2), null);
  const ctx = openSheet(input, { now: NOW, lockRoot }, V2);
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
  // Outside tests (default versions = [1]), v2 is still refused
  assert.throws(() => loadStore(v2), code('SCHEMA_VERSION'));

  const s1 = loadStore(v1);
  const s2 = loadStore(v2, V2);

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
    assert.deepEqual(barred(s2, j2, NOW), barred(s1, j1, NOW), `barred ${j1.employer}`);
    const js1 = jobState(s1, j1, { now: NOW, here });
    const js2 = jobState(s2, j2, { now: NOW, here });
    assert.deepEqual(
      { label: js2.label, done: js2.done, needs: js2.needs, minutes: js2.minutes, next: js2.next, held: js2.held, waits: js2.waits },
      { label: js1.label, done: js1.done, needs: js1.needs, minutes: js1.minutes, next: js1.next, held: js1.held, waits: js1.waits },
      `jobState ${j1.employer}`,
    );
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

  // Integrity hold entry from a not-whole job cannot be saved as evidence (neither direct nor cloned)
  const broken = loadStore(editJobCell(snap, targetId, 'historyRows', ''), V2);
  const holdEntry = broken.jobs.find((j) => j.jobId === targetId).history[0];
  assert.equal(holdEntry._integrityHold, true);
  for (const candidate of [holdEntry, { ...holdEntry }]) {
    const resEv = planHistoryEvidence(s0, j0, [candidate], { now: NOW });
    assert.equal(resEv.ok, false, 'integrity hold entry must be refused by planHistoryEvidence');
    const resInit = planNewJobHistory(j0, [candidate], { now: NOW, version: 2 });
    assert.equal(resInit.ok, false, 'integrity hold entry must be refused by planNewJobHistory');
  }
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

// Helper for the full 6-scenario subset + follow-up matrix (Finding 13).
function verifySubsetMatrix({
  name, baseSnap, targetId, siblingId, parts, isEvidence = false,
  plan, entries, mark, outcome, date = '', altOutcome, altDate,
}) {
  const beforeStore = loadStore(baseSnap, V2);
  const beforeFree = !employerReservation(beforeStore, beforeStore.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved;
  const beforeWhole = beforeStore.historyIntegrity.get(targetId).whole;
  const beforeRowIds = beforeStore.historyIntegrity.get(targetId).rows.map((r) => r.eventId).sort().join(',');

  const applyMask = (mask) => {
    let listValue;
    const rows = [];
    let warningUpdate;
    for (let bit = 0; bit < parts.length; bit += 1) {
      if (!(mask & (1 << bit))) continue;
      const p = parts[bit];
      if (p.kind === 'list') listValue = p.value;
      else if (p.kind === 'row') rows.push(p.row);
      else if (p.kind === 'warning') warningUpdate = p.denials;
    }
    return applyV2Parts(baseSnap, targetId, { listValue, rows, warningUpdate });
  };

  const fullMask = (1 << parts.length) - 1;
  const afterSnap = applyMask(fullMask);
  const afterStore = loadStore(afterSnap, V2);
  assert.equal(afterStore.historyIntegrity.get(targetId).whole, true, `${name}: full save must be whole`);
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

  for (let mask = 0; mask <= fullMask; mask += 1) {
    const subSnap = applyMask(mask);
    const subStore = loadStore(subSnap, V2);
    const subJob = subStore.jobs.find((j) => j.jobId === targetId);
    const subWhole = subStore.historyIntegrity.get(targetId).whole;
    const subRowIds = subStore.historyIntegrity.get(targetId).rows.map((r) => r.eventId).sort().join(',');
    const subFree = !employerReservation(subStore, subStore.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved;

    // Rule: held unless exact set before (when before was whole) or after; never freer than before/after!
    const exactBefore = mask === 0 && beforeWhole;
    const exactAfter = mask === fullMask;
    const nonWarnBits = parts.map((p, bit) => (p.kind !== 'warning' ? bit : -1)).filter((b) => b >= 0);
    const nonWarnSet = nonWarnBits.filter((b) => Boolean(mask & (1 << b))).length;
    const partialHistory = nonWarnSet > 0 && nonWarnSet < nonWarnBits.length;
    if (!exactBefore && !exactAfter && subRowIds !== beforeRowIds && subRowIds !== afterRowIds) {
      assert.equal(subWhole, false, `${name} mask=${mask}: intermediate state must be held`);
    }
    if (partialHistory) {
      assert.equal(subWhole, false, `${name} mask=${mask}: partial history/list state must be held`);
    }
    if (!mayBeFree) {
      assert.equal(subFree, false, `${name} mask=${mask}: employer must not become free`);
    }

    // Follow-up A: Repeat in the same run (different recordedAt, next day) -> ends in exact target set
    const rep = retryOf(subSnap, '2026-12-04T15:00:00Z', isEvidence ? { repeating: plan } : {});
    assert.equal(rep.ok, true, `${name} mask=${mask} same-run repeat: ${rep.reason}`);
    const recSnap = applyV2Parts(subSnap, targetId, {
      ...(rep.jobUpdate && { listValue: rep.jobUpdate.historyRows }),
      rows: rep.rows,
      ...(rep.warningDenials?.length && { warningUpdate: rep.warningDenials }),
    });
    const recStore = loadStore(recSnap, V2);
    assert.equal(recStore.historyIntegrity.get(targetId).whole, true, `${name} mask=${mask} recovered whole`);
    assert.deepEqual(recStore.jobs.find((j) => j.jobId === targetId).history, afterHistory, `${name} mask=${mask} recovered history`);

    // Follow-up A2 (evidence): later-session repeat (no `repeating`)
    if (isEvidence) {
      const later = retryOf(subSnap, '2026-12-04T15:00:00Z');
      assert.equal(later.ok, true, `${name} mask=${mask} later-session`);
      const hasList = parts.some((p, bit) => p.kind === 'list' && Boolean(mask & (1 << bit)));
      const laterSnap = applyV2Parts(subSnap, targetId, {
        ...(later.jobUpdate && { listValue: later.jobUpdate.historyRows }),
        rows: later.rows,
      });
      const laterStore = loadStore(laterSnap, V2);
      if (hasList || mask === 0) assert.equal(laterStore.historyIntegrity.get(targetId).whole, true, `${name} mask=${mask} later-session completes`);
      else assert.equal(laterStore.historyIntegrity.get(targetId).whole, false, `${name} mask=${mask} later-session keeps unlisted held`);
    }

    // Follow-up B: Delete EACH row belonging to targetId -> held unless exact before, employer held, base-row repeat refused!
    const beforeListVal = beforeStore.jobs.find((j) => j.jobId === targetId).historyRows;
    const indices = jobRowIndices(subSnap);
    for (const rowIdx of indices) {
      const delSnap = cloneV2(subSnap);
      delSnap.tabs.ApplicationHistory.pages[0].values.splice(rowIdx, 1);
      const delStore = loadStore(delSnap, V2);
      const delJob = delStore.jobs.find((j) => j.jobId === targetId);
      const delRowIds = delStore.historyIntegrity.get(targetId).rows.map((r) => r.eventId).sort().join(',');
      const delWhole = delStore.historyIntegrity.get(targetId).whole;
      const delFree = !employerReservation(delStore, delStore.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved;
      const restoredExactBefore = beforeWhole && delRowIds === beforeRowIds && delJob.historyRows === beforeListVal;
      if (!restoredExactBefore) {
        assert.equal(delWhole, false, `${name} mask=${mask} del row ${rowIdx} held`);
        assert.equal(delFree, false, `${name} mask=${mask} del row ${rowIdx} employer held`);
      } else {
        assert.equal(delFree, beforeFree, `${name} mask=${mask} del row ${rowIdx} matches exact before state`);
      }
      // If a base row was deleted (not an answer row that retry is supposed to replace), repeat MUST fail!
      const vals = subSnap.tabs.ApplicationHistory.pages[0].values;
      const ansCol = vals[0].indexOf('answerTo');
      const idCol = vals[0].indexOf('eventId');
      const isPlannedRow = isEvidence
        ? plan.rows.some((r) => r.eventId === vals[rowIdx][idCol])
        : Boolean(mark && (vals[rowIdx][ansCol] === mark || vals[rowIdx][ansCol].startsWith(`${mark}|`)));
      if (!isPlannedRow) {
        const delRetry = retryOf(delSnap, '2026-12-04T15:00:00Z', isEvidence ? { repeating: plan } : {});
        assert.equal(delRetry.ok, false, `${name} mask=${mask} del base row ${rowIdx} must refuse retry`);
      }
    }

    // Follow-up C: Change EACH row belonging to targetId -> held, employer held, repeat refused!
    for (const rowIdx of indices) {
      const chgSnap = cloneV2(subSnap);
      const vals = chgSnap.tabs.ApplicationHistory.pages[0].values;
      const srcCol = vals[0].indexOf('source');
      vals[rowIdx][srcCol] = `${vals[rowIdx][srcCol]}-edited`;
      const chgStore = loadStore(chgSnap, V2);
      assert.equal(chgStore.historyIntegrity.get(targetId).whole, false, `${name} mask=${mask} chg row ${rowIdx} held`);
      assert.equal(employerReservation(chgStore, chgStore.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, true, `${name} mask=${mask} chg row ${rowIdx} employer held`);
      const chgRetry = retryOf(chgSnap, '2026-12-04T15:00:00Z', isEvidence ? { repeating: plan } : {});
      assert.equal(chgRetry.ok, false, `${name} mask=${mask} chg row ${rowIdx} must refuse retry`);
    }

    // Follow-up D: Late older saves — (1) JSON old cell, (2) older list, (3) late older event row
    // D1: JSON old-cell mutation
    const lateJson = editJobCell(subSnap, targetId, 'history', JSON.stringify([{ source: 'late-v1', date: '2026-11-01', outcome: 'applied', confidence: 'confirmed' }]));
    const sLateJson = loadStore(lateJson, V2);
    assert.equal(sLateJson.historyIntegrity.get(targetId).whole, false, `${name} mask=${mask} late JSON held`);
    assert.equal(employerReservation(sLateJson, sLateJson.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, true);
    assert.equal(retryOf(lateJson, '2026-12-04T15:00:00Z', isEvidence ? { repeating: plan } : {}).ok, false, `${name} mask=${mask} late JSON refuses retry`);

    // D2: Late older list overwrite
    const fakeOlderList = `${oldHistoryDigest('older-list')} ${'a'.repeat(24)}`;
    const lateList = editJobCell(subSnap, targetId, 'historyRows', fakeOlderList);
    const sLateList = loadStore(lateList, V2);
    assert.equal(sLateList.historyIntegrity.get(targetId).whole, false, `${name} mask=${mask} late list held`);
    assert.equal(employerReservation(sLateList, sLateList.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, true);
    assert.equal(retryOf(lateList, '2026-12-04T15:00:00Z', isEvidence ? { repeating: plan } : {}).ok, false, `${name} mask=${mask} late list refuses retry`);

    // D3: Late older event row appended
    const lateEv = makeEventRow(subJob, { position: 99, date: '2026-11-02', outcome: 'applied', confidence: 'confirmed', source: 'late-v2' });
    const lateEvSnap = applyV2Parts(subSnap, targetId, { rows: [lateEv] });
    const sLateEv = loadStore(lateEvSnap, V2);
    assert.equal(sLateEv.historyIntegrity.get(targetId).whole, false, `${name} mask=${mask} late event held`);
    assert.equal(employerReservation(sLateEv, sLateEv.jobs.find((j) => j.jobId === siblingId), { now: '2026-12-06T00:00:00Z' }).reserved, true);
    assert.equal(retryOf(lateEvSnap, '2026-12-04T15:00:00Z', isEvidence ? { repeating: plan } : {}).ok, false, `${name} mask=${mask} late event refuses retry`);

    // Follow-up E (answers): second answer to the same question with another outcome AND another date
    if (!isEvidence && mask > 0) {
      const rAltOut = planHistoryAnswer(subStore, subJob, { outcome: altOutcome, date, mark }, { now: '2026-12-03T12:10:00Z' });
      assert.equal(rAltOut.ok, false, `${name} mask=${mask} alt outcome refused`);
      // Only test altDate when the answer writes at least one row (notApplied on whole job with 0 unsettled rows writes 0 history rows; only warning denial lands)
      const writesHistoryRows = plan.rows.length > 0;
      if (writesHistoryRows && parts.some((p, bit) => p.kind !== 'warning' && Boolean(mask & (1 << bit)))) {
        const rAltDate = planHistoryAnswer(subStore, subJob, { outcome, date: altDate, mark }, { now: '2026-12-03T12:10:00Z' });
        assert.equal(rAltDate.ok, false, `${name} mask=${mask} alt date refused`);
      }
    }
  }
}

test('full Verify subset and follow-up matrix across all 6 save kinds', () => {
  // 1. Evidence save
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
    verifySubsetMatrix({
      name: '1:evidence', baseSnap, targetId, siblingId, isEvidence: true, plan, entries,
      parts: [{ kind: 'list', value: plan.historyRows }, { kind: 'row', row: plan.rows[0] }, { kind: 'row', row: plan.rows[1] }],
    });
  }

  // 2. Ordinary answer
  {
    const { snap, targetId, siblingId } = cleanJobPair('M2 Corp', 'm2-corp', 912);
    const sInit = loadStore(snap, V2);
    const jInit = sInit.jobs.find((j) => j.jobId === targetId);
    const e1 = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'uncertain', confidence: 'ambiguous', source: 'mail' });
    const e2 = makeEventRow(jInit, { position: 2, date: '2026-12-02', outcome: 'applied', confidence: 'ambiguous', source: 'mail' });
    const baseSnap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e1, e2]), rows: [e1, e2] });
    const s0 = loadStore(baseSnap, V2);
    const j0 = s0.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(s0, j0, { now: '2026-12-03T10:00:00Z' });
    const plan = planHistoryAnswer(s0, j0, { outcome: 'rejected', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
    verifySubsetMatrix({
      name: '2:ordinary-answer', baseSnap, targetId, siblingId, plan, mark,
      outcome: 'rejected', date: '', altOutcome: 'applied', altDate: '2026-12-02',
      parts: [{ kind: 'list', value: plan.historyRows }, ...plan.rows.map((row) => ({ kind: 'row', row }))],
    });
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
    const baseSnap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [e0, c1, c2, endLater]), rows: [e0, c1, c2, endLater] });
    const s0 = loadStore(baseSnap, V2);
    const j0 = s0.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(s0, j0, { now: '2026-12-03T10:00:00Z' });
    const plan = planHistoryAnswer(s0, j0, { outcome: 'applied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
    verifySubsetMatrix({
      name: '3:competing-still-open', baseSnap, targetId, siblingId, plan, mark,
      outcome: 'applied', date: '', altOutcome: 'rejected', altDate: '2026-12-02',
      parts: [{ kind: 'list', value: plan.historyRows }, ...plan.rows.map((row) => ({ kind: 'row', row }))],
    });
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
    let sPre = editJobCell(applyV2Parts(snap, targetId, { listValue: formatHistoryRows(oldBefore, [e1]), rows: [e1] }), targetId, 'history', oldAfter);
    const copy = planOldCellCopy(loadStore(sPre, V2), loadStore(sPre, V2).jobs.find((j) => j.jobId === targetId), { now: '2026-12-03T09:50:00Z' });
    assert.equal(copy.ok, true);
    const baseSnap = applyV2Parts(sPre, targetId, { listValue: copy.historyRows, rows: copy.rows });
    const s0 = loadStore(baseSnap, V2);
    const j0 = s0.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(s0, j0, { now: '2026-12-03T10:00:00Z' });
    const plan = planHistoryAnswer(s0, j0, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
    verifySubsetMatrix({
      name: '4:repair-after-old-cell-copy', baseSnap, targetId, siblingId, plan, mark,
      outcome: 'notApplied', date: '', altOutcome: 'rejected', altDate: '2026-12-02',
      parts: [{ kind: 'list', value: plan.historyRows }, ...plan.rows.map((row) => ({ kind: 'row', row }))],
    });
  }

  // 5. "Did not apply" with a site warning (plus an unsettled history row)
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
    verifySubsetMatrix({
      name: '5:did-not-apply-with-warning', baseSnap, targetId, siblingId, plan, mark,
      outcome: 'notApplied', date: '', altOutcome: 'applied', altDate: '2026-12-02',
      parts: [
        { kind: 'list', value: plan.historyRows },
        ...plan.rows.map((row) => ({ kind: 'row', row })),
        { kind: 'warning', denials: plan.warningDenials },
      ],
    });
  }

  // 6. `notKept` repair (lost replacement of a migrated `notKept` row)
  {
    const { snap, targetId, siblingId } = cleanJobPair('M6 Corp', 'm6-corp', 920);
    const sInit = loadStore(snap, V2);
    const jInit = sInit.jobs.find((j) => j.jobId === targetId);
    const oldNk = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'applied', confidence: NOT_KEPT, source: 'mail' });
    const lostRepl = makeEventRow(jInit, { position: 1, date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', source: 'mail', replaces: [oldNk.eventId] });
    const baseSnap = applyV2Parts(snap, targetId, { listValue: formatHistoryRows('', [oldNk, lostRepl]), rows: [oldNk] });
    const s0 = loadStore(baseSnap, V2);
    const j0 = s0.jobs.find((j) => j.jobId === targetId);
    const mark = buildHistoryMark(s0, j0, { now: '2026-12-03T10:00:00Z' });
    const plan = planHistoryAnswer(s0, j0, { outcome: 'notApplied', date: '', mark }, { now: '2026-12-03T10:01:00Z' });
    verifySubsetMatrix({
      name: '6:notKept-repair', baseSnap, targetId, siblingId, plan, mark,
      outcome: 'notApplied', date: '', altOutcome: 'applied', altDate: '2026-12-02',
      parts: [{ kind: 'list', value: plan.historyRows }, ...plan.rows.map((row) => ({ kind: 'row', row }))],
    });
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

test('seeded generator: no sequence of saves, partial losses, corruptions and answers frees an employer without a valid complete ending', () => {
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
  const answers = ['applied', 'notApplied', 'rejected', 'withdrawn', 'closed'];
  const { snap: templateSnap, targetId, siblingId } = cleanJobPair('Gen Corp', 'gen-corp', 940);

  const TRIALS = 200;
  for (let trial = 0; trial < TRIALS; trial += 1) {
    let snap = cloneV2(templateSnap);
    let presentCertainApps = new Map();
    let missingListedApps = new Set();
    let pendingEndedByAnswer = new Set();
    let pendingEndingEvidenceDates = [];
    let oldCellCertainApps = [];
    let hasUnparseableOld = false;
    let savedMark = null;
    let savedEvPlan = null;
    let clockMin = 0;
    const nextNow = () => new Date(Date.parse('2026-12-03T08:00:00Z') + (clockMin += 5) * 60000).toISOString().replace(/\.\d+Z$/, 'Z');

    const releaseByDate = (endDate) => {
      const tEnd = Date.parse(endDate);
      if (Number.isNaN(tEnd)) return;
      for (const [id, d] of presentCertainApps) if (d && Date.parse(d) <= tEnd) presentCertainApps.delete(id);
      oldCellCertainApps = oldCellCertainApps.filter((d) => !d || Date.parse(d) > tEnd);
    };
    const applyPendingEndingsOnComplete = () => {
      for (const id of pendingEndedByAnswer) presentCertainApps.delete(id);
      for (const d of pendingEndingEvidenceDates) releaseByDate(d);
    };

    const checkInvariants = (stepLabel) => {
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
      const op = Math.floor(rand() * 10);
      const st = loadStore(snap, V2);
      const job = st.jobs.find((j) => j.jobId === targetId);
      const info = st.historyIntegrity.get(targetId);

      if (op === 0) {
        const e1 = { source: `s${step}a`, date: pick(dates), outcome: pick(outcomes), confidence: pick(confs) };
        const e2 = { source: `s${step}b`, date: pick(dates), outcome: pick(outcomes), confidence: pick(confs) };
        const batch = rand() < 0.5 ? [e1] : [e1, e2];
        const plan = planHistoryEvidence(st, job, batch, { now: nextNow() });
        if (plan.ok) {
          savedEvPlan = { plan, batch };
          const listLands = rand() < 0.7;
          const landedRows = plan.rows.filter(() => rand() < 0.7);
          const allLanded = listLands && landedRows.length === plan.rows.length;
          snap = applyV2Parts(snap, targetId, {
            ...(listLands && plan.jobUpdate && { listValue: plan.jobUpdate.historyRows }),
            rows: landedRows,
          });
          for (const r of plan.rows) {
            if (r.outcome === 'applied' && r.confidence !== 'ambiguous' && r.confidence !== NOT_KEPT) {
              if (landedRows.includes(r)) presentCertainApps.set(r.eventId, r.date);
              else if (listLands && plan.jobUpdate) missingListedApps.add(r.eventId);
            }
          }
          for (const r of landedRows) {
            if (['rejected', 'withdrawn', 'closed'].includes(r.outcome) && r.confidence !== 'ambiguous' && r.date) {
              pendingEndingEvidenceDates.push(r.date);
            }
          }
          if (allLanded && info.whole) {
            for (const r of landedRows) {
              if (['rejected', 'withdrawn', 'closed'].includes(r.outcome) && r.confidence !== 'ambiguous' && r.date) releaseByDate(r.date);
            }
          }
        }
      } else if (op === 1 && savedEvPlan) {
        const sameRun = rand() < 0.5;
        const plan = planHistoryEvidence(st, job, savedEvPlan.batch, { now: nextNow(), ...(sameRun && { repeating: savedEvPlan.plan }) });
        if (plan.ok) {
          snap = applyV2Parts(snap, targetId, {
            ...(plan.jobUpdate && { listValue: plan.jobUpdate.historyRows }),
            rows: plan.rows,
          });
          const afterSt = loadStore(snap, V2);
          const nowWhole = afterSt.historyIntegrity.get(targetId).whole;
          for (const r of plan.rows) {
            if (r.outcome === 'applied' && r.confidence !== 'ambiguous' && r.confidence !== NOT_KEPT) {
              presentCertainApps.set(r.eventId, r.date);
              missingListedApps.delete(r.eventId);
            }
            if (['rejected', 'withdrawn', 'closed'].includes(r.outcome) && r.confidence !== 'ambiguous' && r.date) {
              pendingEndingEvidenceDates.push(r.date);
            }
          }
          if (nowWhole) {
            missingListedApps.clear();
            applyPendingEndingsOnComplete();
          }
        }
      } else if (op === 2) {
        const mark = buildHistoryMark(st, job, { now: nextNow() });
        const outcome = pick(answers);
        const date = pick(['', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']);
        savedMark = { mark, outcome, date };
        const plan = planHistoryAnswer(st, job, { outcome, date, mark }, { now: nextNow() });
        if (plan.ok) {
          const listLands = rand() < 0.75;
          const landedRows = plan.rows.filter(() => rand() < 0.75);
          const allLanded = listLands && landedRows.length === plan.rows.length;
          snap = applyV2Parts(snap, targetId, {
            ...(listLands && plan.jobUpdate && { listValue: plan.jobUpdate.historyRows }),
            rows: landedRows,
          });
          if (['rejected', 'withdrawn', 'closed'].includes(outcome)) {
            for (const r of landedRows) {
              for (const repId of r.replaces) pendingEndedByAnswer.add(repId);
              if (r.date) pendingEndingEvidenceDates.push(r.date);
            }
          }
          if (allLanded) {
            const afterSt = loadStore(snap, V2);
            if (afterSt.historyIntegrity.get(targetId).whole) {
              missingListedApps.clear();
              if (['rejected', 'withdrawn', 'closed'].includes(outcome)) {
                presentCertainApps.clear();
                oldCellCertainApps = [];
              } else if (outcome === 'applied') {
                const eff = date || parseHistoryMark(mark).day;
                const own = plan.rows.at(-1);
                if (own) presentCertainApps.set(own.eventId, eff);
              } else if (outcome === 'notApplied') {
                applyPendingEndingsOnComplete();
              }
            }
          }
        }
      } else if (op === 3 && savedMark) {
        const same = rand() < 0.6;
        const outcome = same ? savedMark.outcome : pick(answers);
        const date = same ? savedMark.date : pick(['', '2026-11-29', '2026-12-04']);
        const plan = planHistoryAnswer(st, job, { outcome, date, mark: savedMark.mark }, { now: nextNow() });
        if (plan.ok) {
          snap = applyV2Parts(snap, targetId, {
            ...(plan.jobUpdate && { listValue: plan.jobUpdate.historyRows }),
            rows: plan.rows,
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
            } else if (outcome === 'notApplied') {
              applyPendingEndingsOnComplete();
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
        if (rand() < 0.2) {
          snap = editJobCell(snap, targetId, 'history', '{corrupt');
          hasUnparseableOld = true;
          oldCellCertainApps = [];
        } else {
          const d = pick(dates);
          const lateEntry = { source: `v1-${step}`, date: d, outcome: 'applied', confidence: 'confirmed' };
          snap = editJobCell(snap, targetId, 'history', JSON.stringify([lateEntry]));
          hasUnparseableOld = false;
          oldCellCertainApps = [d];
        }
      } else if (op === 6) {
        snap = editJobCell(snap, targetId, 'historyRows', rand() < 0.5 ? '' : 'malformed-list');
      } else if (op === 7 && info.rows.length > 0) {
        const vals = snap.tabs.ApplicationHistory.pages[0].values;
        const jCol = vals[0].indexOf('jobId');
        const idCol = vals[0].indexOf('eventId');
        const idxs = [];
        for (let i = 1; i < vals.length; i += 1) if (vals[i][jCol] === targetId) idxs.push(i);
        if (idxs.length) {
          const idx = pick(idxs);
          const targetEvId = vals[idx][idCol];
          const parsedL = parseHistoryRows(job.historyRows);
          const wasListed = parsedL.ok && parsedL.tokens.some((tok) => tok.startsWith(targetEvId.replace(/-/g, '').slice(0, 12)));
          if (rand() < 0.5) {
            vals.splice(idx, 1);
            if (presentCertainApps.has(targetEvId)) {
              presentCertainApps.delete(targetEvId);
              if (wasListed) missingListedApps.add(targetEvId);
            }
          } else {
            const alt = targetEvId.at(-1) === '0' ? '1' : '0';
            const newId = `${targetEvId.slice(0, -1)}${alt}`;
            vals[idx][idCol] = newId;
            if (presentCertainApps.has(targetEvId)) {
              const d = presentCertainApps.get(targetEvId);
              presentCertainApps.delete(targetEvId);
              presentCertainApps.set(newId, d);
            }
          }
        }
      } else if (op === 8 && info.currentRows.length > 0) {
        const baseRow = pick(info.currentRows);
        const f1 = makeEventRow(job, { position: baseRow.position, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed', source: `f1-${step}`, replaces: [baseRow.eventId] });
        const f2 = makeEventRow(job, { position: baseRow.position, date: '2026-12-03', outcome: 'applied', confidence: 'confirmed', source: `f2-${step}`, replaces: [baseRow.eventId] });
        snap = applyV2Parts(snap, targetId, { rows: [f1, f2] });
        presentCertainApps.set(f2.eventId, '2026-12-03');
      } else if (op === 9 && info.rows.length > 0) {
        const fake = makeEventRow(job, { position: 99 + step, date: '2026-12-04', outcome: 'rejected', confidence: 'confirmed', source: `dang-${step}`, replaces: [ids.make(999)] });
        snap = applyV2Parts(snap, targetId, { rows: [fake] });
      }

      checkInvariants(`step=${step} op=${op}`);
    }
  }
});
