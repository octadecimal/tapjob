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
  const pages = [0, 100, 200].map((start) => ({ startRow: start + 1, values: values.slice(start, start + 100), more: start < 200 }));
  assert.equal(parseTable('Answers', assemblePages('Answers', pages)).records.length, 250);
  assert.throws(() => assemblePages('Answers', pages.slice(0, 2)), code('INCOMPLETE_READ'));
  assert.throws(() => assemblePages('Answers', [pages[0], pages[2]]), code('INCOMPLETE_READ'));
  assert.throws(() => assemblePages('Answers', []), code('INCOMPLETE_READ'));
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
  const setProfile = (key, value) => (tabs) => { tabs.Profile.values.find((r) => r[0] === key)[1] = value; };
  assert.throws(change(setProfile('schemaVersion', '2')), code('SCHEMA_VERSION'));
  assert.throws(change((tabs) => tabs.Profile.values.push(['mystery', 'x', '', '', ''])), code('MALFORMED'));
  assert.throws(change((tabs) => tabs.Profile.values.push([...tabs.Profile.values[1]])), code('DUPLICATE_ID'));
  assert.throws(change((tabs) => tabs.Jobs.values.splice(1, 1)), code('REFERENCE'));
  assert.throws(change((tabs) => { tabs.Jobs.complete = false; }), code('INCOMPLETE_READ'));
});

test('a setup that is not finished may lack values, a finished one may not', () => {
  const s = snapshot();
  s.tabs.Profile.values = s.tabs.Profile.values.filter((r) => !['mailbox', 'setupComplete'].includes(r[0]));
  assert.equal(loadStore(s).profile.setupComplete, false);
  const t = snapshot();
  t.tabs.Profile.values = t.tabs.Profile.values.filter((r) => r[0] !== 'mailbox');
  assert.throws(() => loadStore(t), code('MALFORMED'));
});
