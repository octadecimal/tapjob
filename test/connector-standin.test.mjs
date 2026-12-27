import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createConnector, createClaudeConnector, ConnectorFault } from '../skills/shared/practice/connector.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { parseTable, encodeRecord } from '../skills/shared/lib/table.mjs';
import { tabNamesForVersion, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { openHistory } from '../skills/shared/lib/history.mjs';
import { planHistoryEvidence, formatHistoryRows, oldHistoryDigest, eventIdFor, postingMatchFor } from '../skills/shared/lib/history-events.mjs';
import { ids, recordsV2, sheetValues, pairedHistorySnapshots, NOW } from '../skills/shared/fixtures/records.mjs';

const ME = 'person@example.test';
const V2 = { versions: [1, 2] };

const typed = (v) => ({ userEnteredValue: v === '' || v === null || v === undefined ? {} : { [{ string: 'stringValue', boolean: 'boolValue', number: 'numberValue' }[typeof v]]: v } });
const rowsIn = (list) => list.map((row) => ({ values: row.map(typed) }));

function colLetter(n) {
  let s = '';
  let x = n;
  while (x > 0) {
    const r = (x - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

function seedV2Tabs(all = recordsV2({ includeOldHistory: true }), { extraCols = {} } = {}) {
  return tabNamesForVersion(2).map((title, i) => {
    const rows = sheetValues(title, all[title] ?? [], { version: 2, includeOldHistory: true });
    const extra = extraCols[title] ?? 0;
    if (extra > 0) {
      for (let e = 1; e <= extra; e += 1) rows[0].push(`myCol${e}`);
    }
    const width = Math.max(26, rows[0].length);
    return { sheetId: i + 1, title, rowCount: Math.max(1000, rows.length), columnCount: width, rows };
  });
}

function readCodexV2(connector, sheetId, { jobsEndCol } = {}) {
  const meta = connector.call('google_drive_get_spreadsheet_metadata', { link_id: 'd-me', spreadsheetId: sheetId });
  const before = new Map(meta.sheets.map(({ properties: p }) => [p.title, p.gridProperties]));
  const names = tabNamesForVersion(2);
  const ranges = names.map((name) => {
    const { rowCount, columnCount } = before.get(name);
    const end = name === 'Jobs' && jobsEndCol ? jobsEndCol : colLetter(columnCount);
    return `'${name}'!A1:${end}${rowCount}`;
  });
  const { valueRanges } = connector.call('google_drive_get_spreadsheet_ranges', {
    link_id: 'd-me', spreadsheetId: sheetId, ranges, valueRenderOption: 'UNFORMATTED_VALUE',
  });
  const afterMeta = connector.call('google_drive_get_spreadsheet_metadata', { link_id: 'd-me', spreadsheetId: sheetId });
  const after = new Map(afterMeta.sheets.map(({ properties: p }) => [p.title, p.gridProperties]));
  return {
    tabs: Object.fromEntries(names.map((name, i) => [name, {
      pages: [{
        startRow: 1,
        count: before.get(name).rowCount,
        values: valueRanges[i].values,
        more: false,
        grid: { before: before.get(name).rowCount, after: after.get(name).rowCount },
      }],
    }])),
  };
}

function readClaudeV2(connector, sheetId, { ranges } = {}) {
  const fields = [
    'sheets.properties.sheetId', 'sheets.properties.title', 'sheets.properties.gridProperties.rowCount',
    'sheets.properties.gridProperties.columnCount', 'sheets.data.startRow', 'sheets.data.startColumn',
    'sheets.data.rowMetadata.pixelSize', 'sheets.data.rowData.values.effectiveValue',
  ];
  const raw = JSON.parse(connector.call('get_spreadsheet', { spreadsheetId: sheetId, includeGridData: true, fields, ...(ranges && { ranges }) }));
  const tabs = {};
  for (const sheet of raw.content.sheets) {
    const { title, gridProperties } = sheet.properties;
    const lines = (sheet.data[0].rowData ?? []).map((line) => (line?.values ?? []).map((c) => {
      const ev = c?.effectiveValue ?? {};
      const [[, v] = ['', '']] = Object.entries(ev);
      return v;
    }));
    tabs[title] = {
      pages: [{
        startRow: 1,
        count: gridProperties.rowCount,
        values: lines,
        more: false,
        grid: { before: gridProperties.rowCount, after: gridProperties.rowCount },
      }],
    };
  }
  return { tabs };
}

test('Codex stand-in enforces asked width, real grid size, and reports real columnCount', () => {
  const connector = createConnector({
    gmail: [{ link_id: 'g-me', address: ME }],
    drive: [{ link_id: 'd-me', address: ME }],
  });
  const tabs = seedV2Tabs(recordsV2(), { extraCols: { Jobs: 2 } }); // Jobs has 28 columns (A..AB)
  // Put a custom narrow grid on Replies (columnCount: 10)
  tabs.find((t) => t.title === 'Replies').columnCount = 10;
  const file = connector.add(ME, 'Tapjob - v2', { tabs });

  // 1. Metadata reports real columnCount (28 for Jobs, 10 for Replies, 26 for others)
  const meta = connector.call('google_drive_get_spreadsheet_metadata', { link_id: 'd-me', spreadsheetId: file.id });
  const colsByTab = Object.fromEntries(meta.sheets.map(({ properties: p }) => [p.title, p.gridProperties.columnCount]));
  assert.equal(colsByTab.Jobs, 28);
  assert.equal(colsByTab.Replies, 10);
  assert.equal(colsByTab.ApplicationHistory, 26);

  // 2. Reading with full grid width (A1:AB1000) loads cleanly
  const fullSnap = readCodexV2(connector, file.id);
  const store = loadStore(fullSnap, V2);
  assert.equal(store.jobs.length, 8);

  // 3. Narrow range (A1:W1000) cuts off columns X, Y, Z (applicationStatus, employerHistory, historyRows) and fails HEADERS!
  const narrowSnap = readCodexV2(connector, file.id, { jobsEndCol: 'W' });
  assert.equal(narrowSnap.tabs.Jobs.pages[0].values[0].length, 23);
  assert.throws(() => loadStore(narrowSnap, V2), (e) => e.code === 'HEADERS');

  // 4. Range wider than real grid columnCount fails HTTP 400
  assert.throws(() => connector.call('google_drive_get_spreadsheet_range', {
    link_id: 'd-me', spreadsheetId: file.id, range: "'Replies'!A1:Z1000", valueRenderOption: 'UNFORMATTED_VALUE',
  }), /exceeds grid limits.*columns: 10/);

  // 5. Range taller than real grid rowCount fails HTTP 400
  assert.throws(() => connector.call('google_drive_get_spreadsheet_range', {
    link_id: 'd-me', spreadsheetId: file.id, range: "'Jobs'!A1:Z1001", valueRenderOption: 'UNFORMATTED_VALUE',
  }), /exceeds grid limits.*rows: 1000/);

  // 6. Writing past real columnCount fails HTTP 400 and rolls back atomically
  const repliesId = tabs.find((t) => t.title === 'Replies').sheetId;
  assert.throws(() => connector.call('google_drive_batch_update_spreadsheet', {
    link_id: 'd-me', spreadsheetId: file.id,
    requests: [
      { updateCells: { start: { sheetId: repliesId, rowIndex: 1, columnIndex: 0 }, rows: rowsIn([['keep-not']]), fields: 'userEnteredValue' } },
      { updateCells: { start: { sheetId: repliesId, rowIndex: 1, columnIndex: 10 }, rows: rowsIn([['too-wide']]), fields: 'userEnteredValue' } },
    ],
  }), /exceeds grid limits/);
  assert.equal(file.tabs.find((t) => t.title === 'Replies').rows.length, 1, 'batch rolled back on grid error');
});

test('Claude stand-in enforces asked width, real grid size, reports real columnCount, and keeps every write call all or nothing', () => {
  const connector = createClaudeConnector({ address: ME });
  const tabs = seedV2Tabs(recordsV2(), { extraCols: { Jobs: 2 } }); // Jobs has 28 columns
  const narrowJobs = tabs.find((t) => t.title === 'Replies');
  narrowJobs.columnCount = 10;
  const file = connector.add(ME, 'Tapjob - Claude v2', { tabs });

  // 1. Metadata reports real columnCount
  const raw = JSON.parse(connector.call('get_spreadsheet', { spreadsheetId: file.id, includeGridData: false }));
  const colsByTab = Object.fromEntries(raw.content.sheets.map(({ properties: p }) => [p.title, p.gridProperties.columnCount]));
  assert.equal(colsByTab.Jobs, 28);
  assert.equal(colsByTab.Replies, 10);

  // 2. Full read loads cleanly and preserves the exact last column (column 28 = myCol2)
  const fullSnap = readClaudeV2(connector, file.id);
  assert.equal(loadStore(fullSnap, V2).jobs.length, 8);
  assert.equal(fullSnap.tabs.Jobs.pages[0].values[0].length, 28);
  assert.equal(fullSnap.tabs.Jobs.pages[0].values[0][27], 'myCol2');

  // 2b. On an exact 26-column v2 Jobs tab (column 26 = Z = historyRows), neither full read nor A1:Z1000 drops the last column
  const exact26 = connector.add(ME, 'Tapjob - Claude Exact 26', { tabs: seedV2Tabs(recordsV2()) });
  for (const ranges of [undefined, ["'Jobs'!A1:Z1000"]]) {
    const snap26 = readClaudeV2(connector, exact26.id, { ranges });
    const jVals = snap26.tabs.Jobs.pages[0].values;
    assert.equal(jVals[0].length, 26, `last column must not be dropped (ranges=${JSON.stringify(ranges)})`);
    assert.equal(jVals[0][25], 'historyRows');
    assert.ok(jVals[1][25].length >= 12, 'historyRows cell value in last column must be present');
  }

  // 3. Narrow range A1:W1000 drops v2 columns X..Z -> fails HEADERS!
  const narrowSnap = readClaudeV2(connector, file.id, { ranges: ["'Jobs'!A1:W1000"] });
  assert.equal(narrowSnap.tabs.Jobs.pages[0].values[0].length, 23);
  assert.throws(() => parseTable('Jobs', narrowSnap.tabs.Jobs.pages[0].values, { version: 2 }), (e) => e.code === 'HEADERS');

  // 4. Range starting past columnCount fails
  assert.throws(() => connector.call('get_spreadsheet', {
    spreadsheetId: file.id, includeGridData: true, ranges: ["'Replies'!K1:L10"],
  }), /exceeds grid limits.*columns: 10/);

  // 5. Cut before update_spreadsheet: ZERO requests land
  const jobsTab = file.tabs.find((t) => t.title === 'Jobs');
  const histTab = file.tabs.find((t) => t.title === 'ApplicationHistory');
  const jobF = recordsV2().Jobs.find((j) => j.jobId === ids.job.F);
  const newEv = {
    jobId: jobF.jobId, position: 1, date: '2026-12-01', outcome: 'applied', confidence: 'confirmed',
    source: 'mail', postingMatch: postingMatchFor(jobF, { confidence: 'confirmed' }), role: '',
    recordedAt: NOW, replaces: [], answerTo: '',
  };
  newEv.eventId = eventIdFor(newEv);
  const newList = formatHistoryRows('', [newEv]);
  const listCol = jobsTab.rows[0].indexOf('historyRows');
  const jobFRowIdx = jobsTab.rows.findIndex((r, i) => i > 0 && r[0] === jobF.jobId);
  const encodedEv = encodeRecord('ApplicationHistory', newEv, histTab.rows[0], { version: 2 });
  const atomicRequests = [
    { updateCells: { start: { sheetId: jobsTab.sheetId, rowIndex: jobFRowIdx, columnIndex: listCol }, rows: rowsIn([[newList]]), fields: 'userEnteredValue' } },
    { appendCells: { sheetId: histTab.sheetId, rows: rowsIn([encodedEv]), fields: 'userEnteredValue' } },
  ];

  connector.cut({ tool: 'update_spreadsheet' });
  assert.throws(() => connector.call('update_spreadsheet', { spreadsheetId: file.id, requests: atomicRequests }), (e) => e instanceof ConnectorFault && e.code === 'CUT');
  assert.equal(jobsTab.rows[jobFRowIdx][listCol], oldHistoryDigest(''), 'nothing changed on cut');
  assert.equal(histTab.rows.length, 1, 'no row appended on cut');

  // 6. Lose answer on update_spreadsheet: ALL requests land atomically, then error is thrown
  connector.loseAnswer({ tool: 'update_spreadsheet' });
  assert.throws(() => connector.call('update_spreadsheet', { spreadsheetId: file.id, requests: atomicRequests }), (e) => e instanceof ConnectorFault && e.code === 'LOST_ANSWER');
  assert.equal(jobsTab.rows[jobFRowIdx][listCol], newList, 'list landed atomically');
  assert.equal(histTab.rows.length, 2, 'event row landed atomically');
  const afterLost = loadStore(readClaudeV2(connector, file.id), V2);
  assert.equal(afterLost.historyIntegrity.get(jobF.jobId).whole, true, 'atomic Claude write stayed whole');

  // 7. Failing second request in one update_spreadsheet rolls back the first request (all or nothing)
  assert.throws(() => connector.call('update_spreadsheet', {
    spreadsheetId: file.id,
    requests: [
      { updateCells: { start: { sheetId: jobsTab.sheetId, rowIndex: jobFRowIdx, columnIndex: listCol }, rows: rowsIn([['broken']]), fields: 'userEnteredValue' } },
      { updateCells: { start: { sheetId: narrowJobs.sheetId, rowIndex: 1, columnIndex: 10 }, rows: rowsIn([['past-width']]), fields: 'userEnteredValue' } },
    ],
  }), /exceeds grid limits/);
  assert.equal(file.tabs.find((t) => t.title === 'Jobs').rows[jobFRowIdx][listCol], newList, 'first update rolled back');
});

test('Codex stand-in can cut between calls and lose answers, holding the job until retried', () => {
  const connector = createConnector({
    gmail: [{ link_id: 'g-me', address: ME }],
    drive: [{ link_id: 'd-me', address: ME }],
  });
  const file = connector.add(ME, 'Tapjob - Codex cut', { tabs: seedV2Tabs(recordsV2()) });
  const jobsTab = file.tabs.find((t) => t.title === 'Jobs');
  const histTab = file.tabs.find((t) => t.title === 'ApplicationHistory');
  const s0 = loadStore(readCodexV2(connector, file.id), V2);
  const jobF = s0.jobs.find((j) => j.jobId === ids.job.F);
  const entries = [{ source: 'mail', date: '2026-12-01', outcome: 'rejected', confidence: 'confirmed', role: 'Example Role' }];
  const plan = planHistoryEvidence(s0, jobF, entries, { now: '2026-12-23T10:00:00Z' });
  assert.equal(plan.ok, true);

  const listCol = jobsTab.rows[0].indexOf('historyRows');
  const jobFRowIdx = jobsTab.rows.findIndex((r, i) => i > 0 && r[0] === jobF.jobId);
  const writeList = (value) => connector.call('google_drive_batch_update_spreadsheet', {
    link_id: 'd-me', spreadsheetId: file.id,
    requests: [{ updateCells: { start: { sheetId: jobsTab.sheetId, rowIndex: jobFRowIdx, columnIndex: listCol }, rows: rowsIn([[value]]), fields: 'userEnteredValue' } }],
  });
  const appendEvents = (rows) => connector.call('google_drive_batch_update_spreadsheet', {
    link_id: 'd-me', spreadsheetId: file.id,
    requests: [{ appendCells: { sheetId: histTab.sheetId, rows: rowsIn(rows.map((r) => encodeRecord('ApplicationHistory', r, histTab.rows[0], { version: 2 }))), fields: 'userEnteredValue' } }],
  });

  // Step 1: list call loses its answer (so list lands, caller gets error), and step 2 (append) is cut!
  connector.loseAnswer({ tool: 'google_drive_batch_update_spreadsheet', at: 1 });
  connector.cut({ tool: 'google_drive_batch_update_spreadsheet', at: 1 });
  assert.throws(() => writeList(plan.historyRows), (e) => e instanceof ConnectorFault && e.code === 'LOST_ANSWER');
  assert.throws(() => appendEvents(plan.rows), (e) => e instanceof ConnectorFault && e.code === 'CUT');

  // Job is now HELD because list landed without the event row!
  const sMid = loadStore(readCodexV2(connector, file.id), V2);
  const jMid = sMid.jobs.find((j) => j.jobId === jobF.jobId);
  assert.equal(sMid.historyIntegrity.get(jobF.jobId).whole, false);
  assert.equal(openHistory(jMid), true);

  // Retry with DIFFERENT recordedAt fills the missing row and restores wholeness!
  const retry = planHistoryEvidence(sMid, jMid, entries, { now: '2026-12-24T12:00:00Z' });
  assert.equal(retry.ok, true);
  assert.equal(retry.jobUpdate, null);
  assert.equal(retry.rows.length, 1);
  appendEvents(retry.rows);

  const sDone = loadStore(readCodexV2(connector, file.id), V2);
  assert.equal(sDone.historyIntegrity.get(jobF.jobId).whole, true);
  assert.equal(openHistory(sDone.jobs.find((j) => j.jobId === jobF.jobId)), false);
});

test('planted faults (missing event, wrong value, narrow range) are each caught cleanly', () => {
  const { v1, v2 } = pairedHistorySnapshots();
  const s1 = loadStore(v1);
  const s2 = loadStore(v2, V2);
  const checkParity = (storeV2) => {
    for (let i = 0; i < s1.jobs.length; i += 1) {
      assert.equal(storeV2.historyIntegrity.get(s1.jobs[i].jobId).whole, true);
      assert.deepEqual(storeV2.jobs[i].history, s1.jobs[i].history);
    }
  };
  checkParity(s2);

  // Fault 1: missing event
  const missingEvent = structuredClone(v2);
  missingEvent.tabs.ApplicationHistory.pages[0].values.splice(1, 1);
  assert.throws(() => checkParity(loadStore(missingEvent, V2)));

  // Fault 2: wrong value in an event row
  const wrongValue = structuredClone(v2);
  const h = wrongValue.tabs.ApplicationHistory.pages[0].values[0];
  wrongValue.tabs.ApplicationHistory.pages[0].values[1][h.indexOf('outcome')] = 'withdrawn';
  assert.throws(() => checkParity(loadStore(wrongValue, V2)));

  // Fault 3: range too narrow through Codex stand-in
  const connector = createConnector({
    gmail: [{ link_id: 'g-me', address: ME }],
    drive: [{ link_id: 'd-me', address: ME }],
  });
  const file = connector.add(ME, 'Tapjob - Narrow', { tabs: seedV2Tabs(recordsV2()) });
  assert.throws(() => loadStore(readCodexV2(connector, file.id, { jobsEndCol: 'W' }), V2), (e) => e.code === 'HEADERS');
});
