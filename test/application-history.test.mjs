import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as schema from '../skills/shared/lib/schema.mjs';
import { parseTable, headerColumns, encodeCell, encodeRecord } from '../skills/shared/lib/table.mjs';
import { parseProfile } from '../skills/shared/lib/profile.mjs';
import { cellUpdates, reconcileAppend } from '../skills/shared/lib/writes.mjs';
import { landed, partsOf } from '../skills/shared/lib/landed.mjs';
import { keepRead, READ_FIELDS, SHEETS_READ, takeRead } from '../skills/shared/lib/claude-reads.mjs';
import { openSheet, proven } from '../skills/shared/lib/context.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { ids, records, sheetValues, snapshot, wholeTab, NOW } from '../skills/shared/fixtures/records.mjs';

const code = (c) => (e) => e.code === c;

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
  assert.equal(parseProfile(setVersion(2), { versions: [1, 2] }).schemaVersion, 2);
  assert.throws(() => parseProfile(setVersion('2-to-1'), { versions: [1, 2] }), code('SCHEMA_VERSION'));
});

test('version 2 Jobs parses with or without the frozen history column and stops if v2 columns are missing', () => {
  const v2JobHeaders = Object.keys(schema.tabsForVersion(2).Jobs.columns);
  const migratedHeaders = [...Object.keys(schema.TABS.Jobs.columns), 'applicationStatus', 'employerHistory', 'historyRows'];
  const job = {
    ...records().Jobs[0],
    applicationStatus: 'No application recorded',
    employerHistory: 'None recorded under this employer name',
    historyRows: 'e3b0c44298fc',
  };

  // New v2 Sheet (no history column)
  const newRow = encodeRecord('Jobs', job, v2JobHeaders, { version: 2 });
  const parsedNew = parseTable('Jobs', [v2JobHeaders, newRow], { version: 2 });
  assert.equal(parsedNew.records.length, 1);
  assert.equal(parsedNew.records[0].historyRows, 'e3b0c44298fc');
  assert.equal(parsedNew.records[0]._hasOldHistory, false);
  assert.equal(parsedNew.records[0]._oldHistory, '');

  // Migrated v2 Sheet (with frozen history column)
  const oldJson = '[{"source":"mail","date":"2026-12-01","outcome":"applied","confidence":"confirmed"}]';
  const migratedRow = encodeRecord('Jobs', { ...job, oldHistory: oldJson }, migratedHeaders, { version: 2 });
  const parsedMigrated = parseTable('Jobs', [migratedHeaders, migratedRow], { version: 2 });
  assert.equal(parsedMigrated.records[0]._hasOldHistory, true);
  assert.equal(parsedMigrated.records[0]._oldHistory, oldJson);

  // Missing v2 column is refused
  const v1Values = sheetValues('Jobs', [records().Jobs[0]]);
  assert.throws(() => parseTable('Jobs', v1Values, { version: 2 }), code('HEADERS'));

  // Duplicate optional history column is refused
  assert.throws(() => headerColumns('Jobs', [...migratedHeaders, 'history'], { version: 2 }), code('HEADERS'));

  // cellUpdates allows v2 columns and refuses writing to frozen history column
  const updates = cellUpdates('Jobs', parsedMigrated, job.jobId, { historyRows: 'e3b0c44298fc' }, { version: 2 });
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

  // Conflicting content with same eventId stops
  const e1Conflict = { ...e1, outcome: 'rejected' };
  const rConflict = encodeRecord('ApplicationHistory', e1Conflict, headers, { version: 2 });
  assert.throws(() => parseTable('ApplicationHistory', [headers, r1, rConflict], { version: 2 }), code('DUPLICATE_ID'));

  // Position must be a non-negative integer
  assert.throws(() => encodeCell('int', -1), code('MALFORMED'));
  assert.throws(() => encodeCell('int', ''), code('MALFORMED'));

  // reconcileAppend ignores recordedAt, postingMatch, and replaces order
  const rec = reconcileAppend('ApplicationHistory', [e1], [e1Twice], { version: 2 });
  assert.deepEqual(rec, { landed: [e1.eventId], missing: [], conflicting: [] });
  const recBad = reconcileAppend('ApplicationHistory', [e1], [e1Conflict], { version: 2 });
  assert.deepEqual(recBad, { landed: [], missing: [], conflicting: [e1.eventId] });

  // landed.mjs recognizes ApplicationHistory by eventId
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
    const all = records();
    if (version === 2) {
      all.Profile.find((r) => r.key === 'schemaVersion').value = '2';
      all.ApplicationHistory = [];
    }
    const tabList = schema.tabNamesForVersion(version).filter((name) => !omitTabs.includes(name));
    const tabs = tabList.map((title, i) => {
      let rows;
      if (version === 2 && title === 'Jobs') {
        const h = Object.keys(schema.tabsForVersion(2).Jobs.columns);
        rows = [h, ...all.Jobs.map((j) => encodeRecord('Jobs', { ...j, applicationStatus: '', employerHistory: '', historyRows: 'e3b0c44298fc' }, h, { version: 2 }))];
      } else if (title === 'ApplicationHistory') {
        rows = [Object.keys(schema.tabsForVersion(2).ApplicationHistory.columns)];
      } else {
        rows = sheetValues(title, all[title] ?? []);
      }
      return { sheetId: i + 1, title, rowCount: 1000, rows };
    });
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

  // Version 1 without ApplicationHistory succeeds and never mentions ApplicationHistory
  const v1Sheet = makeSheet(1);
  const v1Taken = readViaHook(v1Sheet);
  assert.equal(v1Taken.refusal, undefined);
  assert.equal(v1Taken.input.tabs.ApplicationHistory, undefined);

  // Version 1 missing Replies still refuses naming Replies (and NOT ApplicationHistory)
  const v1MissingReplies = makeSheet(1, ['Replies']);
  const v1Refused = readViaHook(v1MissingReplies);
  assert.match(v1Refused.refusal.reason, /no tab named Replies/);
  assert.doesNotMatch(v1Refused.refusal.reason, /ApplicationHistory/);

  // Version 2 missing ApplicationHistory refuses naming ApplicationHistory
  const v2MissingHistory = makeSheet(2, ['ApplicationHistory']);
  const v2Refused = readViaHook(v2MissingHistory);
  assert.match(v2Refused.refusal.reason, /no tab named ApplicationHistory/);

  // Version 2 with ApplicationHistory keeps ApplicationHistory in input.tabs
  const v2Full = makeSheet(2);
  const v2Taken = readViaHook(v2Full);
  assert.equal(v2Taken.refusal, undefined);
  assert.ok(v2Taken.input.tabs.ApplicationHistory);
});

test('context proven and openSheet respect version and refuse v2 by default', () => {
  const s = snapshot();
  s.tabs.Profile.pages[0].values.find((r) => r[0] === 'schemaVersion')[1] = '2';
  const binding = { profileId: ids.profile, deviceId: ids.device, mailbox: 'person@example.test', sheetId: ids.sheet, writerEpoch: 1, active: true };
  const input = { tabs: s.tabs, accounts: ['person@example.test'], file: { id: ids.sheet, owner: 'person@example.test', sharedWith: [], trashed: false } };
  const fault = proven(input, binding);
  assert.equal(fault?.refusal.code, 'SCHEMA_VERSION');
  assert.equal(typeof openSheet, 'function');
});
