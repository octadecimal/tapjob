import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TABS, TAB_NAMES, SCHEMA_VERSION } from '../skills/shared/lib/schema.mjs';
import { parseTable, assemblePages, encodeCell, encodeRecord } from '../skills/shared/lib/table.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { snapshot, ids, sheetValues } from '../skills/shared/fixtures/records.mjs';

const answer = {
  answerId: ids.answerStart, question: 'When can you start?', choices: [],
  scope: { field: 'startDate', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' },
  value: '', source: '', ownWording: false, answeredAt: null,
};
const code = (c) => (e) => e.code === c;

test('the seven tabs carry the planned headers', () => {
  assert.deepEqual(TAB_NAMES, ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies', 'Outreach', 'Certifications']);
  assert.equal(Object.keys(TABS.Jobs.columns).join(', '), 'jobId, employer, employerKey, title, location, postingId, url, aliases, source, checkedAt, verification, payMin, payMax, currency, period, basis, fit, reason, history, listId, number, selected, dismissed');
  assert.equal(Object.keys(TABS.Applications.columns).join(', '), 'applicationId, jobId, batchId, runId, attemptId, channel, destination, state, blockers, answerIds, nextAction, referencesUsed, proofDevice, proofPath, letterPath, attemptedAt, mailDay, evidence, replyState, updatedAt');
  assert.equal(Object.keys(TABS.Replies.columns).join(', '), 'replyId, applicationId, messageId, kind, receivedAt, match, evidence');
  assert.equal(SCHEMA_VERSION, 1);
});

test('reads by header when columns are reordered and ignores extra columns', () => {
  const values = sheetValues('Answers', [answer]);
  const reversed = values.map((row, i) => [...row].reverse().concat(i === 0 ? 'myNotes' : 'x'));
  const [record] = parseTable('Answers', reversed).records;
  assert.equal(record.answerId, answer.answerId);
  assert.deepEqual(record.scope, answer.scope);
  assert.equal(record.ownWording, false);
});

test('stops on a missing or duplicate header', () => {
  const values = sheetValues('Answers', [answer]);
  assert.throws(() => parseTable('Answers', values.map((r) => r.slice(1))), code('HEADERS'));
  assert.throws(() => parseTable('Answers', values.map((r) => [...r, r[0]])), code('HEADERS'));
  assert.throws(() => parseTable('Answers', []), code('HEADERS'));
});

test('a heading that was emptied or changed says which cell to put right', () => {
  const says = (column, cell) => {
    const values = sheetValues('Answers', [answer]);
    values[0][values[0].indexOf(column)] = cell;
    try { return parseTable('Answers', values); } catch (error) { return error.message; }
  };
  assert.match(says('answerId', ''), /missing the "answerId" column, so nothing was changed\. Cell A1 is empty\. Let the person type answerId there/);
  // Something stands there, or another heading is not where it belongs: typing could
  // go over a column of theirs or over the first record.
  const undo = /so nothing was changed\. Do not type over anything in row 1\. Undo the last change to row 1 in the Sheet, or restore that row/;
  for (const cell of ['question', 'Scope\nnote', ' ']) assert.match(says('scope', cell), undo);
  for (const row of [
    ['schemaVersion', '1', '', 'setup', '2026-12-23T00:00:00Z'], ['Notes', '', 'value', 'scope', 'source', 'updatedAt'], ['key', 'value', 'scope', 'source', 'Notes', ''],
    ['', 'value', 'scope', 'source', ''], ['', 'value', 'scope', 'source', 'updatedAt', 'source'], ['', 'value', 'source', 'scope', 'updatedAt'], [],
  ]) assert.throws(() => parseTable('Profile', [row]), (error) => undo.test(error.message), row.join());
  assert.throws(() => parseTable('Profile', [['key', '', 'scope', 'source', 'updatedAt', 'Notes']]), /Cell B1 is empty\. Let the person type value there/);
  assert.throws(() => parseTable('Answers', sheetValues('Answers', [answer]).map((row) => row.toSpliced(3, 1))), (error) => /"scope"/.test(error.message) && undo.test(error.message));
});

test('stops on duplicate IDs and malformed values', () => {
  assert.throws(() => parseTable('Answers', sheetValues('Answers', [answer, answer])), code('DUPLICATE_ID'));
  const bad = (column, cell) => {
    const values = sheetValues('Answers', [answer]);
    values[1][values[0].indexOf(column)] = cell;
    return () => parseTable('Answers', values);
  };
  for (const [column, cell] of [['answerId', '7'], ['answerId', ''], ['ownWording', 'maybe'], ['choices', 'a,b'], ['scope', '{'], ['answeredAt', '12/23/2026']]) {
    assert.throws(bad(column, cell), code('MALFORMED'), `${column}=${cell}`);
  }
});

test('assembles pages past a read limit and refuses an incomplete read', () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({ ...answer, answerId: ids.make(1000 + i) }));
  const values = sheetValues('Answers', rows);
  const pages = [0, 100, 200].map((start) => ({ startRow: start + 1, count: start < 200 ? 100 : 51, values: values.slice(start, start + 100), more: start < 200, grid: { before: 251, after: 251 } }));
  assert.equal(parseTable('Answers', assemblePages('Answers', pages)).records.length, 250);
  assert.throws(() => assemblePages('Answers', pages.slice(0, 2)), code('INCOMPLETE_READ'));
  assert.throws(() => assemblePages('Answers', [pages[0], pages[2]]), code('INCOMPLETE_READ'));
  assert.throws(() => assemblePages('Answers', []), code('INCOMPLETE_READ'));
});

const rowsUpTo = (n, from = 1) => Array.from({ length: n - from + 1 }, (_, i) => [`row ${from + i}`]);
const page = (startRow, count, values, over = {}) => ({ startRow, count, values, more: false, ...over });
const grid = (before, after = before) => ({ grid: { before, after } });
const refused = (pages, name) => assert.throws(() => assemblePages('Jobs', pages), (e) => ['INCOMPLETE_READ', 'CHANGED_READ'].includes(e.code), name);

test('a read is complete only at the last row of the grid', () => {
  const complete = {
    'one range to the last grid row': [page(1, 1001, rowsUpTo(1001), grid(1001))],
    'several ranges to the last grid row': [page(1, 600, rowsUpTo(600), { more: true }), page(601, 401, rowsUpTo(1001, 601), grid(1001))],
    'blank rows left out before the last grid row': [page(1, 1000, rowsUpTo(51), grid(1000))],
    'blank rows left out in the middle': [page(1, 100, rowsUpTo(51), { more: true }), page(101, 900, rowsUpTo(140, 101), grid(1000))],
    'a new tab': [page(1, 1000, [], grid(1000))],
  };
  for (const [name, pages] of Object.entries(complete)) {
    const rows = assemblePages('Jobs', pages);
    const last = pages.at(-1);
    assert.equal(rows.length, last.startRow + last.count - 1, name);
    assert.equal(rows.filter((r) => r.length).length, pages.reduce((n, p) => n + p.values.length, 0), name);
  }
});

test('a cut, stale or failed read is refused', () => {
  const cases = {
    'an empty range and no grid': [page(1, 100, rowsUpTo(51), { more: true }), page(101, 100, [])],
    'an empty range before the end of the grid': [page(1, 100, rowsUpTo(51), { more: true }), page(101, 100, [], grid(1000))],
    'one blank row of a larger grid': [page(1, 1, [], grid(1000))],
    'records up to the end of the range, and no proof': [page(1, 1001, rowsUpTo(1001))],
    'a short range and no proof': [page(1, 1001, rowsUpTo(51))],
    'stopped before the last grid row': [page(1, 1000, rowsUpTo(1000), grid(1001))],
    'rows appended after the count was read': [page(1, 1001, rowsUpTo(1001), grid(1001, 1002))],
    'rows removed after the count was read': [page(1, 1001, rowsUpTo(1001), grid(1001, 1000))],
    'a count read only once': [page(1, 1001, rowsUpTo(1001), { grid: { before: 1001 } })],
    'only a number': [page(1, 1001, rowsUpTo(1001), { grid: 1001 })],
    'a count as text': [page(1, 1001, rowsUpTo(1001), grid('1001'))],
    'a count that is not a row count': [page(1, 1001, rowsUpTo(1001), grid(1001.5))],
    'a range past the last grid row': [page(1, 1500, rowsUpTo(1001), grid(1001))],
    'an empty range past the last grid row': [page(1, 1001, rowsUpTo(1001), { more: true }), page(1002, 1, [], grid(1001))],
    'counts that disagree': [page(1, 1001, rowsUpTo(1001), { more: true, ...grid(1001) }), page(1002, 1, rowsUpTo(1002, 1002), grid(1002))],
    'an error in place of rows': [page(1, 1001, rowsUpTo(1001), { more: true }), { startRow: 1002, count: 1, error: 'exceeds grid limits', more: false }],
    'an error passed off with no rows': [page(1, 1001, rowsUpTo(1001), { more: true }), page(1002, 1, [], { error: 'HTTP 429' })],
    'an empty range of unknown size': [page(1, 100, rowsUpTo(100), { more: true }), { startRow: 101, values: [], more: false }],
    'a gap': [page(1, 100, rowsUpTo(100), { more: true }), page(102, 900, rowsUpTo(1001, 102), grid(1001))],
    'a gap before an empty range': [page(1, 100, rowsUpTo(100), { more: true }), page(201, 100, [])],
    'an overlap': [page(1, 100, rowsUpTo(100), { more: true }), page(100, 100, [])],
    'an empty range with unread counts': [page(1, 100, rowsUpTo(100), { more: true }), page(101, 100, [], { grid: {} })],
    'an answer marked as cut short': [page(1, 1001, rowsUpTo(600), { truncated: true, ...grid(1001) })],
    'a missing page': [undefined],
    'not a list': 'all rows',
  };
  for (const [name, pages] of Object.entries(cases)) refused(pages, name);
});

test('a tab that changed during the read says to read again, and an unproven one says what is missing', () => {
  const reason = (pages, expected = 'INCOMPLETE_READ') => {
    try {
      return assemblePages('Jobs', pages);
    } catch (error) {
      assert.equal(error.code, expected);
      return error.message;
    }
  };
  const changed = 'The Jobs tab changed during the read. Read all step inputs again, then retry.';
  assert.equal(reason([page(1, 1001, rowsUpTo(1001), grid(1001, 1002))], 'CHANGED_READ'), changed);
  assert.equal(reason([page(1, 1001, rowsUpTo(1001), { more: true, ...grid(1001) }), page(1002, 1, rowsUpTo(1002, 1002), grid(1002))], 'CHANGED_READ'), changed);
  const missing = (pages, what) => assert.match(reason(pages), new RegExp(`^The Jobs tab was not read to the end: .*${what}`));
  for (const counts of [{ before: 1001 }, { after: 1001 }, { before: 0, after: 0 }, {}, null, undefined]) {
    missing([page(1, 1001, rowsUpTo(1001), { grid: counts })], 'grid row count from before and after');
  }
  missing([page(1, 100, rowsUpTo(100), { more: true }), page(101, 100, [], grid(1000))], 'rows 201 to 1000 are missing');
  missing([page(1, 1500, rowsUpTo(1001), grid(1001))], 'asks for row 1500, but the grid ends at row 1001');
  missing([page(1, 1001, rowsUpTo(600), { truncated: true, ...grid(1001) })], 'page 1 is a failed or shortened answer');
  missing([page(1, 100, [], { more: true }), page(102, 900, [], grid(1001))], 'page 2 must start at row 101');
  missing([page(1, 100, []), page(101, 900, [], grid(1000))], 'page 1 .*more');
  missing([page(1, 1, [['a'], ['b']], grid(2))], 'page 1 needs the number of rows asked for');
  missing(undefined, 'no pages');
});

test('writes external text literally, including formula-like values', () => {
  for (const value of ['=IMPORTXML("http://x.test")', '+1', '-2', '@SUM(A1)', '\tx', '00123']) {
    assert.equal(encodeCell('text', value, { interpretsInput: false }), value);
    assert.equal(encodeCell('text', value, { interpretsInput: true }), `'${value}`);
  }
  const record = { ...answer, value: '=1+1' };
  const row = encodeRecord('Answers', record, Object.keys(TABS.Answers.columns), { interpretsInput: true });
  const headers = Object.keys(TABS.Answers.columns);
  assert.equal(row[headers.indexOf('value')], "'=1+1");
  assert.equal(row[headers.indexOf('ownWording')], false);
  assert.throws(() => encodeCell('text', { a: 1 }), code('MALFORMED'));
});

test('a complete synthetic store loads and binds its records', () => {
  const store = loadStore(snapshot());
  assert.equal(store.profile.schemaVersion, 1);
  assert.equal(store.profile.setupComplete, true);
  assert.ok(store.applications.length > 0 && store.jobs.length > 0);
});

test('refuses another schema version, unknown Profile keys and dangling references', () => {
  const change = (fn) => { const s = snapshot(); fn(s.tabs); return () => loadStore(s); };
  const setProfile = (key, value) => (tabs) => { tabs.Profile.pages[0].values.find((r) => r[0] === key)[1] = value; };
  assert.throws(change(setProfile('schemaVersion', '3')), code('SCHEMA_VERSION'));
  assert.throws(change(setProfile('schemaVersion', '2-to-1')), code('SCHEMA_VERSION'));
  assert.throws(() => { const s = snapshot(); setProfile('schemaVersion', '2')(s.tabs); loadStore(s, { versions: [1] }); }, code('SCHEMA_VERSION'));
  assert.throws(change(setProfile('schemaVersion', '2')), code('HEADERS'));
  assert.throws(change((tabs) => tabs.Profile.pages[0].values.push(['mystery', 'x', '', '', ''])), code('MALFORMED'));
  assert.throws(change((tabs) => tabs.Profile.pages[0].values.push([...tabs.Profile.pages[0].values[1]])), code('DUPLICATE_ID'));
  assert.throws(change((tabs) => tabs.Jobs.pages[0].values.splice(1, 1)), code('REFERENCE'));
  // Someone's word that a read is complete proves nothing.
  assert.throws(change((tabs) => { tabs.Jobs = { values: tabs.Jobs.pages[0].values, complete: true }; }), code('INCOMPLETE_READ'));
  assert.throws(change((tabs) => { delete tabs.Jobs; }), code('INCOMPLETE_READ'));
});

test('a setup that is not finished may lack values, a finished one may not', () => {
  const s = snapshot();
  const [page1] = s.tabs.Profile.pages;
  page1.values = page1.values.filter((r) => !['mailbox', 'setupComplete'].includes(r[0]));
  assert.equal(loadStore(s).profile.setupComplete, false);
  const t = snapshot();
  const [page2] = t.tabs.Profile.pages;
  page2.values = page2.values.filter((r) => r[0] !== 'mailbox');
  assert.throws(() => loadStore(t), code('MALFORMED'));
});
