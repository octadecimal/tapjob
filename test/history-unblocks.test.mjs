// From a search whose mail check was cut short to an approved application: the next
// search finishes the check, reads no unrelated mail, and the job goes on the normal way.
import './plain-env.mjs';
import { test as _unusedTest } from 'node:test';
import assert from 'node:assert/strict';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { ids, jobRecord } from '../skills/shared/fixtures/records.mjs';
import { createWorld, startRun, stopRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { readSnapshot } from '../skills/shared/practice/services.mjs';
import { matches } from '../practice/agent/mail.mjs';
import { adaptV2Records, forEachSchemaVersion, wrapV2Sheet } from './helpers/schema-versions.mjs';

const GAP = 'Sent mail and receipts not fully checked';
const NONE = { languages: 'none', licences: 'none', degree: 'none', level: 'none', years: 'none', travel: 'none', staffing: 'none' };
const mail = (from, subject, text, day) => ({ from, to: 'person@example.test', subject, text, receivedAt: `${day}T12:00:00Z` });
const PRIVATE = [
  mail('Shop <news@shop.example>', 'Holiday offers', 'Unsubscribe. Privacy policy. All rights reserved.', '2026-12-20'),
  mail('Bank <alerts@bank.example>', 'Your statement', 'Privacy and security.', '2026-11-02'),
];
const RECEIPT = mail('Privacy <no-reply@greenhouse-mail.io>', 'Thank you for applying to Privacy', 'We received your application.', '2026-08-03');
const STREAMHOUSE_RECEIPT = mail('Streamhouse <no-reply@streamhouse.example>', 'Thank you for applying to Streamhouse', 'We received your application for posting NEW-9.', '2026-08-05');
const OLD = mail('Snapline <no-reply@greenhouse-mail.io>', 'Thank you for applying to Snapline', 'We received your application.', '2019-03-01');

const lead = (employer, url, over = {}) => ({
  employer, title: 'Example Role', location: 'Remote, US', postingId: `R-${employer.toLowerCase()}`, url, aliases: [], source: 'careers', sourceKind: 'careers', pass: 1,
  destination: { trusted: true, open: true }, titleMatch: 'yes', locationMatch: 'yes', jurisdiction: 'US', eligibility: [], requirements: NONE, mustHaves: [],
  pay: { min: 120000, max: 150000, currency: 'USD', period: 'year', basis: 'base' }, fit: 'strong', reason: 'Matches the listed duties', ...over,
});

forEachSchemaVersion('history-unblocks', ({ version, test }) => {
async function runUnfinishedMailScenario(body) {
  const applied = [{ source: 'old log', date: '2026-07-15', outcome: 'applied', confidence: 'confirmed' }];
  const world = createWorld({ version, steps: batch, change(r) {
    r.Applications = [];
    r.Answers = [];
    r.Profile = r.Profile.filter((p) => !p.key.startsWith('batch/') && !['onePerEmployer', 'historyCoverage', 'search'].includes(p.key));
    const set = (key, value) => r.Profile.push({ key, value: JSON.stringify(value), scope: '', source: 'person', updatedAt: null });
    // Another role at the same employer is still open, and the person allows more than one.
    set('onePerEmployer', false);
    set('search', { titles: ['Example Role'], locations: ['Remote, US'], skipEmployers: [], employerExceptions: [], payFloor: { amount: 100000, currency: 'USD', period: 'year', basis: 'base' } });
    set('historyCoverage', { confirmed: true, confirmedNoPriorHistory: false, sources: ['old log'], from: '', to: '', gaps: [], undated: ['old log'] });
    r.Jobs = [{ ...jobRecord('A', { employer: 'Streamhouse', employerKey: 'streamhouse', title: 'Other Role', postingId: 'OLD-7', url: 'https://jobs.streamhouse.example/old-7' }), listId: null, number: null, selected: false, history: applied }];
    if (version === 2) adaptV2Records(r);
  } });
  wrapV2Sheet(world.services, version);
  let next = 5000;
  const finding = async (command, extra = {}) => {
    const { tabs } = await readSnapshot(world.services);
    const { deviceId, profileId, sheetId, writerEpoch } = { deviceId: ids.device, profileId: ids.profile, sheetId: ids.sheet, writerEpoch: 1 };
    const result = find(command, { now: world.now(), binding: { profileId, sheetId, deviceId, writerEpoch, active: true }, accounts: await world.services.mail.accounts(), file: await world.services.sheet.fileMetadata(), tabs, ...extra },
      { lockRoot: world.lockRoot, project: world.root, newId: () => ids.make(next++), canApply: true, versions: world.versions });
    assert.equal(result.ok, true, `${command}: ${result.reason}`);
    if (result.writes?.before?.length) await world.services.sheet.updateCells(result.writes.before);
    for (const { tab, records } of result.writes?.appends ?? []) await world.services.sheet.appendRecords(tab, records);
    await world.services.sheet.updateCells(result.writes?.updates ?? []);
    world.time += 1000;
    return result;
  };
  const search = async (candidates, history) => {
    const { runId } = await finding('lock');
    const at = world.now();
    const planned = await finding('plan', { runId, width: 'everything', sources: ['careers'], candidates: candidates.map((c) => ({ ...c, checkedAt: at })), history,
      passes: [{ source: 'careers', pass: 1, query: 'example role', searchedAt: at, cursor: '', complete: true, gaps: [] }] });
    await finding('unlock', { runId, stop: 'you asked' });
    return planned.summary;
  };
  const approving = async (runId, listId) => {
    assert.equal((await startRun(world, runId)).ok, true);
    const offered = await world.step('offer', { listId });
    if (offered.ok) await world.save(offered);
    const made = await world.step('approve', { listId, mode: 'here' });
    if (made.ok) await world.save(made);
    assert.equal((await stopRun(world)).ok, true);
    return made;
  };
  const coverage = async () => (await world.store()).profile.historyCoverage;
  try {
    const wanted = lead('Streamhouse', 'https://jobs.streamhouse.example/new-9', { postingId: 'NEW-9' });
    const { listId } = await search([wanted], { answered: true, mail: { checked: true, complete: false } });
    assert.deepEqual((await coverage()).gaps, [GAP]);
    const job = (await world.store()).jobs.find((j) => j.postingId === 'NEW-9');
    assert.equal(job.selected, true, job.reason);

    const refused = await approving(ids.make(9001), listId);
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /earlier applications are not confirmed/);

    // The next search asks for the date, and its queries cover historyEmployers plus this pass without reading private or older mail.
    const checked = await finding('check');
    assert.deepEqual([checked.historyFrom, checked.historyUndated, checked.historyKnown, checked.historyQuestion.gaps], [null, ['old log'], '2026-07-15', [GAP]]);
    assert.ok(checked.historyEmployers.some((e) => e.employer === 'Streamhouse'), JSON.stringify(checked.historyEmployers));
    const history = { answered: true, firstApplied: '2026-08-01', mail: { checked: true, complete: true } };
    const passEmployers = [{ employer: 'Privacy', url: 'https://job-boards.greenhouse.io/privacy/jobs/1' }, { employer: 'Snapline', url: 'https://jobs.lever.co/snapline' }];
    const employers = [...checked.historyEmployers, ...passEmployers];
    const given = await finding('searches', { employers, from: checked.historyFrom, known: checked.historyKnown, history });
    assert.deepEqual(given.unchecked, []);
    const found = (one) => given.history.some((query) => matches(query, one));
    assert.deepEqual([...PRIVATE, RECEIPT, STREAMHOUSE_RECEIPT, OLD].map(found), [false, false, true, true, false], given.history.join('\n'));
    // The earliest known application came before the day they remembered.
    assert.ok(given.history.every((query) => query.endsWith(` after:${Date.parse('2026-07-14T00:00:00Z') / 1000}`)), given.history.join('\n'));

    await body({ world, search, approving, finding, coverage, listId, job, history, snaplineUrl: passEmployers[1].url, applied });
  } finally {
    world.cleanup();
  }
}

test('an unfinished mail check about others stops an approval, and the next search lifts it', () => runUnfinishedMailScenario(async ({ world, search, approving, finding, coverage, listId, job, history, snaplineUrl, applied }) => {
  await search([lead('Snapline', snaplineUrl, { fit: 'fair' })], history);
  assert.deepEqual((await coverage()).gaps, []);
  const later = await finding('check');
  assert.deepEqual([later.historyFrom, later.historyUndated, later.historyEmployers, later.historyQuestion], ['2026-07-15', [], [], null]);

  const made = await approving(ids.make(9002), listId);
  assert.equal(made.ok, true, made.reason);
  const rows = (await world.store()).applications;
  assert.ok(rows.some((row) => row.jobId === job.jobId && row.state === 'queued'), JSON.stringify(made.left));
  // The other role was never touched.
  assert.deepEqual((await world.store()).jobs.find((j) => j.postingId === 'OLD-7').history, applied);
}));

test('a receipt found for a listed job in historyEmployers stops it from being queued on approval', () => runUnfinishedMailScenario(async ({ world, search, approving, coverage, listId, job, history, snaplineUrl }) => {
  const withReceipt = {
    ...history,
    entries: [{ employer: 'Streamhouse', postingId: 'NEW-9', url: job.url, role: job.title, date: '2026-08-05', disposition: 'applied', evidence: 'mail receipt msg-new-9', confidence: 'confirmed' }],
  };
  await search([lead('Snapline', snaplineUrl, { fit: 'fair' })], withReceipt);
  assert.deepEqual((await coverage()).gaps, []);

  const made = await approving(ids.make(9003), listId);
  assert.equal(made.ok, true, made.reason);
  const rows = (await world.store()).applications;
  assert.equal(rows.some((row) => row.jobId === job.jobId), false);
}));

test('within one run, check with runId after an incomplete round returns historyEmployers', () => runUnfinishedMailScenario(async ({ world, finding, history, snaplineUrl }) => {
  // Within one locked run: round 1 leaves mail incomplete, fresh check with runId returns Streamhouse.
  const { runId } = await finding('lock');
  async function round(pass, candidates, hist) {
    const at = world.now();
    return finding('plan', { runId, width: 'everything', sources: ['careers'], candidates: candidates.map((c) => ({ ...c, checkedAt: at })), history: hist,
      passes: [{ source: 'careers', pass, query: `example role ${pass}`, searchedAt: at, cursor: '', complete: true, gaps: [] }] });
  }
  const new10Url = 'https://jobs.streamhouse.example/new-10';
  await round(1, [lead('Streamhouse', new10Url, { postingId: 'NEW-10' })], { answered: true, mail: { checked: true, complete: false } });
  const mid = await finding('check', { runId });
  assert.ok(mid.historyEmployers.some((e) => e.employer === 'Streamhouse' && e.url === new10Url), JSON.stringify(mid.historyEmployers));
  const midSearches = await finding('searches', { employers: [...mid.historyEmployers, { employer: 'Snapline', url: snaplineUrl }], from: mid.historyFrom, known: mid.historyKnown, first: mid.historyFirst, history });
  assert.ok(midSearches.history.some((query) => matches(query, mail('Streamhouse <no-reply@streamhouse.example>', 'Receipt', 'Applied NEW-10', '2026-08-05'))), midSearches.history.join('\n'));
  await round(2, [lead('Snapline', snaplineUrl, { fit: 'fair' })], history);
  await finding('unlock', { runId, stop: 'you asked' });
  const end = await finding('check');
  assert.deepEqual(end.historyEmployers, []);
}));
test('finish-history-check with unknown date and no passes unblocks approval via check.approval', () => runUnfinishedMailScenario(async ({ world, finding, approving, coverage, listId, job }) => {
  // Make historyFrom null (no known date) with only MAIL_GAP open.
  const { profileRows } = await world.store();
  const row = profileRows.find((p) => p.key === 'historyCoverage');
  await world.services.sheet.updateCells([{ tab: 'Profile', row: row._row, column: 1, value: JSON.stringify({ confirmed: true, confirmedNoPriorHistory: false, sources: ['old log'], from: '', to: '', gaps: [GAP], undated: ['old log'] }) }]);

  const before = await finding('check');
  assert.equal(before.historyFrom, null);
  assert.equal(before.approval.ok, false);
  assert.match(before.approval.why, new RegExp(GAP));
  assert.match(before.approval.first, /Finish the history check/i);
  assert.match(before.approval.first, /nothing to answer/i);

  // Run the finish steps with no passes and no firstApplied date.
  const { runId } = await finding('lock');
  const given = await finding('searches', { employers: before.historyEmployers, from: before.historyFrom, known: before.historyKnown, first: before.historyFirst });
  assert.deepEqual(given.unchecked, []);
  await finding('plan', { runId, width: 'everything', sources: [], candidates: [], history: { mail: { checked: true, complete: true }, entries: [] } });
  await finding('unlock', { runId, stop: 'history check finished' });

  assert.deepEqual((await coverage()).gaps, []);
  const after = await finding('check');
  assert.equal(after.approval.ok, true);
  assert.deepEqual(after.approval.jobs.map((j) => j.number), [job.number]);

  const made = await approving(ids.make(9010), listId);
  assert.equal(made.ok, true, made.reason);
  assert.ok((await world.store()).applications.some((r) => r.jobId === job.jobId && r.state === 'queued'));
}));

test('finish-history-check with unknown date and a receipt excludes the job from check.approval and queue', () => runUnfinishedMailScenario(async ({ world, finding, approving, coverage, listId, job }) => {
  const { profileRows } = await world.store();
  const row = profileRows.find((p) => p.key === 'historyCoverage');
  await world.services.sheet.updateCells([{ tab: 'Profile', row: row._row, column: 1, value: JSON.stringify({ confirmed: true, confirmedNoPriorHistory: false, sources: ['old log'], from: '', to: '', gaps: [GAP], undated: ['old log'] }) }]);

  const before = await finding('check');
  const { runId } = await finding('lock');
  await finding('plan', {
    runId, width: 'everything', sources: [], candidates: [],
    history: {
      mail: { checked: true, complete: true },
      entries: [{ employer: 'Streamhouse', postingId: 'NEW-9', url: job.url, role: job.title, date: '2026-08-05', disposition: 'applied', evidence: 'mail receipt msg-new-9', confidence: 'confirmed' }],
    },
  });
  await finding('unlock', { runId, stop: 'history check finished' });

  assert.deepEqual((await coverage()).gaps, []);
  const after = await finding('check');
  assert.equal(after.approval.ok, true);
  assert.deepEqual(after.approval.jobs, []);

  const made = await approving(ids.make(9011), listId);
  assert.equal(made.ok, false);
  assert.equal((await world.store()).applications.some((r) => r.jobId === job.jobId), false);
}));

test('unfinished finish-history-check keeps check.approval false and approval refused', () => runUnfinishedMailScenario(async ({ world, finding, approving, listId }) => {
  const { runId } = await finding('lock');
  await finding('plan', { runId, width: 'everything', sources: [], candidates: [], history: { mail: { checked: true, complete: false }, entries: [] } });
  await finding('unlock', { runId, stop: 'mail check incomplete' });

  const after = await finding('check');
  assert.equal(after.approval.ok, false);
  assert.match(after.approval.why, new RegExp(GAP));

  const refused = await approving(ids.make(9012), listId);
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /Your earlier applications are not confirmed yet/);
  assert.equal(refused.finish, 'historyCheck');
}));
});
