import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { samePosting, priorAttempt, employerReservation, mayStartAttempt, settleHistory } from '../skills/shared/lib/history.mjs';
import { snapshot, jobRecord, applicationRecord, ids, NOW } from '../skills/shared/fixtures/records.mjs';

const sibling = (letter, over = {}) => jobRecord(letter, { jobId: ids.make(700), postingId: 'P-other', url: 'https://jobs.example.test/other', aliases: [], selected: false, listId: null, number: null, ...over });
const withJob = (job) => loadStore(snapshot((r) => r.Jobs.push(job)));
const past = (outcome, date = '2026-12-01') => ({ source: 'inventory', date, outcome, confidence: 'confirmed' });

test('the same posting is found by posting ID, URL or alias', () => {
  const a = jobRecord('A');
  assert.equal(samePosting(a, sibling('A', { postingId: 'P-A' })), true);
  assert.equal(samePosting(a, sibling('A', { url: 'https://JOBS.example.test/A/?utm_source=x#top' })), true);
  assert.equal(samePosting(a, sibling('A', { aliases: ['https://jobs.example.test/A'] })), true);
  assert.equal(samePosting(a, sibling('A')), false);
  assert.equal(samePosting(a, sibling('B', { postingId: 'P-A' })), false);
});

test('an application to the same posting blocks another, whatever the employer setting', () => {
  const store = withJob(sibling('A', { postingId: 'P-A' }));
  store.profile.onePerEmployer = false;
  assert.equal(priorAttempt(store, store.jobs.at(-1)).reason, 'applied');
  assert.equal(priorAttempt(store, store.jobs.find((j) => j.jobId === ids.job.E)).reason, 'unresolved');
  assert.equal(priorAttempt(store, store.jobs.find((j) => j.jobId === ids.job.F)), null);
  const old = withJob(sibling('F', { postingId: 'P-F', history: [past('rejected')] }));
  assert.equal(priorAttempt(old, jobRecord('F')).reason, 'applied');
  const vague = withJob(sibling('F', { postingId: 'P-F', history: [{ ...past('applied'), confidence: 'ambiguous' }] }));
  assert.equal(priorAttempt(vague, jobRecord('F')).reason, 'history');
});

test('one role per employer is reserved until it is released', () => {
  const reserve = (letter, over) => {
    const store = withJob(sibling(letter, over));
    return employerReservation(store, store.jobs.at(-1), { now: NOW });
  };
  for (const letter of ['A', 'B', 'C', 'E', 'F', 'H']) assert.equal(reserve(letter).reserved, true, letter);
  assert.equal(reserve('G').reserved, false);
  const store = withJob(sibling('A'));
  store.profile.search = { employerExceptions: ['employer-a'] };
  assert.equal(employerReservation(store, store.jobs.at(-1), { now: NOW }).reserved, false);
  const rejected = loadStore(snapshot((r) => { r.Applications[0].replyState = 'rejected'; r.Jobs.push(sibling('A')); }));
  assert.equal(employerReservation(rejected, rejected.jobs.at(-1), { now: NOW }).reserved, false);
});

test('a job with two attempts reserves its employer until both have ended', () => {
  const reserved = (first, second) => {
    const store = loadStore(snapshot((r) => {
      Object.assign(r.Applications[0], first);
      r.Applications.push(applicationRecord('A', 'submitted', { applicationId: ids.make(720), attemptId: ids.make(721), ...second }));
      r.Jobs.push(sibling('A'));
    }));
    return employerReservation(store, store.jobs.at(-1), { now: NOW }).reserved;
  };
  assert.equal(reserved({}, { replyState: 'rejected' }), true);
  assert.equal(reserved({ replyState: 'rejected' }, {}), true);
  assert.equal(reserved({ replyState: 'rejected' }, { replyState: 'closed' }), false);
});

test('undated or old open history is asked about, never cleared by age', () => {
  const check = (history, over = {}) => {
    const store = loadStore(snapshot((r) => r.Jobs.push(
      sibling('A', { jobId: ids.make(701), employerKey: 'employer-z', history, ...over }),
      sibling('A', { employerKey: 'employer-z', postingId: 'P-new', url: 'https://jobs.example.test/new' }),
    )));
    return employerReservation(store, store.jobs.at(-1), { now: NOW });
  };
  const oldPosting = { postingId: 'P-old', url: 'https://jobs.example.test/old' };
  assert.deepEqual([check([past('applied', '2026-01-01')], oldPosting).reserved, check([past('applied', '2026-01-01')], oldPosting).ask], [true, true]);
  assert.equal(check([past('applied', '')], oldPosting).ask, true);
  assert.equal(check([past('applied')], oldPosting).ask, false);
  assert.equal(check([past('uncertain', '2025-01-01')], oldPosting).reserved, true);
  assert.equal(check([past('applied', '2026-01-01'), past('withdrawn')], oldPosting).reserved, false);
  assert.equal(check([], { ...oldPosting, verification: 'closed', history: [past('applied')] }).reserved, true);
});

test('a new attempt follows only resolved negative ones, with or without local proof', () => {
  for (const state of ['submitting', 'uncertain', 'emailed', 'delivered', 'submitted', 'confirmed']) {
    assert.equal(mayStartAttempt([applicationRecord('A', state, { proofDevice: null, proofPath: '' })]), false, state);
  }
  for (const state of ['aborted', 'rejected', 'failed', 'skipped', 'queued']) assert.equal(mayStartAttempt([applicationRecord('A', state)]), true, state);
});

test('unticking a job or cancelling its batch releases the employer, but not an attempt', () => {
  const reserved = (change) => {
    const store = loadStore(snapshot((r) => { r.Jobs.push(sibling('F')); change(r); }));
    return employerReservation(store, store.jobs.at(-1), { now: NOW }).reserved;
  };
  const cancel = (r) => { const p = r.Profile.find((x) => x.key === `batch/${ids.batch}`); p.value = p.value.replace('{', `{"cancelledAt":"${NOW}",`); };
  const untick = (r) => { r.Jobs.find((j) => j.jobId === ids.job.F).selected = false; };
  assert.equal(reserved(() => {}), true);
  assert.equal(reserved(untick), false);
  assert.equal(reserved(cancel), false);
  const unsure = loadStore(snapshot((r) => { r.Jobs.push(sibling('E')); cancel(r); }));
  assert.equal(employerReservation(unsure, unsure.jobs.at(-1), { now: NOW }).reserved, true);
});

test('settleHistory gives undated covered entries the supplied date only for applied', () => {
  const undated = { source: 'old mail', date: '', outcome: 'uncertain', confidence: 'ambiguous' };
  const dated = { source: 'log', date: '2021-01-01', outcome: 'uncertain', confidence: 'ambiguous' };
  assert.deepEqual(settleHistory([undated, dated], { outcome: 'applied', date: '2020-05-05' }, NOW).map((h) => h.date), ['2020-05-05', '2021-01-01']);
  assert.deepEqual(settleHistory([undated], { outcome: 'applied', date: '' }, NOW).map((h) => h.date), ['']);
  assert.deepEqual(settleHistory([undated], { outcome: 'notApplied', date: '2020-05-05' }, NOW).map((h) => h.date), ['']);
  assert.deepEqual(settleHistory([undated], { outcome: 'rejected', date: '2020-05-05' }, NOW).map((h) => h.date), ['', '2020-05-05']);
});
