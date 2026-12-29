import './plain-env.mjs';
import assert from 'node:assert/strict';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { applicationRecord, ids, jobRecord, NOW } from '../skills/shared/fixtures/records.mjs';
import { priorAttempt } from '../skills/shared/lib/history.mjs';
import { readSnapshot } from '../skills/shared/practice/services.mjs';
import { createWorld, startRun, stopRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { adaptV2Records, forEachSchemaVersion, wrapV2Sheet } from './helpers/schema-versions.mjs';

const NONE = { languages: 'none', licences: 'none', degree: 'none', level: 'none', years: 'none', travel: 'none', staffing: 'none' };
const day = '2026-12-01';
const url = (employer, postingId) => `https://${employer.toLowerCase()}.example.test/jobs/${postingId}`;
const lead = (employer, { title = 'Example Role', postingId = 'new', eligibility = [] } = {}) => ({
  employer, title, postingId, url: url(employer, postingId), location: 'Remote, US', aliases: [],
  source: 'careers', sourceKind: 'careers', pass: 1, destination: { trusted: true, open: true },
  titleMatch: 'yes', locationMatch: 'yes', eligibility, requirements: NONE, mustHaves: [],
  pay: { min: 120000, max: 150000, currency: 'USD', period: 'year', basis: 'base' },
  fit: 'strong', reason: 'Matches the listed duties',
});
const earlier = (employer, role, more = {}) => ({
  employer, role, date: day, disposition: 'applied', evidence: 'old notes', ...more,
});
const oldAlpha = earlier('Alpha', 'Some role', { postingId: 'old', url: url('Alpha', 'old') });
const inventory = (history) => ({
  answered: true, sources: [{ name: 'old notes', read: true, from: '2026-01-01', to: '2026-12-22' }],
  mail: { checked: true, complete: true }, ...history,
});

forEachSchemaVersion('history-evidence-first', ({ version, test }) => {
  function setup(t, employerExceptions = [], seed) {
    const world = createWorld({ version, steps: batch, change(records) {
      records.Jobs = [];
      records.Applications = [];
      records.Answers = [];
      records.Profile = records.Profile.filter((p) => !p.key.startsWith('batch/') && !['search', 'historyCoverage'].includes(p.key));
      records.Profile.find((p) => p.key === 'onePerEmployer').value = 'true';
      records.Profile.push({ key: 'search', scope: '', source: 'person', updatedAt: null, value: JSON.stringify({
        titles: ['Example Role'], locations: ['Remote, US'], skipEmployers: [], employerExceptions,
        payFloor: { amount: 100000, currency: 'USD', period: 'year', basis: 'base' },
      }) });
      seed?.(records);
      if (version === 2) adaptV2Records(records);
    } });
    t.after(world.cleanup);
    wrapV2Sheet(world.services, version);
    const binding = { profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true };
    let next = 5000;
    async function call(command, extra = {}) {
      const { tabs } = await readSnapshot(world.services);
      const result = find(command, {
        now: world.now(), binding, tabs, accounts: await world.services.mail.accounts(),
        file: await world.services.sheet.fileMetadata(), ...extra,
      }, { project: world.root, lockRoot: world.lockRoot, newId: () => ids.make(next++), canApply: true, versions: world.versions });
      assert.equal(result.ok, true, `${command}: ${result.reason}`);
      if (result.writes?.before?.length) await world.services.sheet.updateCells(result.writes.before);
      for (const { tab, records } of result.writes?.appends ?? []) await world.services.sheet.appendRecords(tab, records);
      await world.services.sheet.updateCells(result.writes?.updates ?? []);
      world.time += 1000;
      return result;
    }
    async function plan(candidates, history = {}) {
      const { runId } = await call('lock');
      const checkedAt = world.now();
      const { summary } = await call('plan', {
        runId, width: 'everything', sources: ['careers'], candidates: candidates.map((job) => ({ ...job, checkedAt })),
        history: { mail: { checked: true, complete: true }, ...history },
        passes: [{ source: 'careers', pass: 1, query: 'example role', searchedAt: checkedAt, cursor: '', complete: true, gaps: [] }],
      });
      await call('unlock', { runId, stop: 'you asked' });
      return summary;
    }
    return { world, call, plan };
  }

  test('covered history shows saved evidence and holds while an unrelated job can be offered', async (t) => {
    const { world, call, plan } = setup(t);
    const { listId } = await plan(['Alpha', 'Bravo', 'Charlie', 'Delta'].map((name) => lead(name)), inventory({ entries: [
      oldAlpha, earlier('Alpha', ''), earlier('Alpha', 'Another role'),
      earlier('Bravo', ''), earlier('Bravo', 'Some role'), earlier('Charlie', ''),
    ] }));
    const checked = await call('check');
    assert.equal(checked.approval.ok, true);
    assert.deepEqual(checked.approval.jobs.map((job) => job.employer), ['Delta']);
    const { jobs } = await world.store();
    assert.deepEqual(jobs.filter((job) => job.selected).map((job) => job.employer), ['Delta']);
    const question = checked.historyQuestion;
    assert.equal(question.ask, 'unsettled');
    assert.equal(question.unsettled.length, 6);
    assert.match(question.how, /saved records and receipts/);
    const alpha = question.unsettled.find((job) => job.role === 'Some role' && job.employer === 'Alpha');
    assert.equal(alpha.postingId, 'old');
    assert.equal(alpha.url, url('Alpha', 'old'));
    for (const item of question.unsettled) {
      assert.deepEqual(item.entries, [{
        source: 'old notes', date: day, outcome: 'applied', confidence: 'ambiguous',
        ...(version === 2 && item.role && { role: item.role }),
      }]);
      const { number } = jobs.find((job) => job.listId && job.employer === item.employer);
      assert.deepEqual(item.holds, [{ listId, number, employer: item.employer, title: 'Example Role', url: url(item.employer, 'new') }]);
    }
    assert.equal((await startRun(world, ids.make(9001))).ok, true);
    const offered = await world.step('offer', { listId });
    assert.equal(offered.ok, true, offered.reason);
    assert.equal(offered.count, 1);
    assert.match(offered.screen, /\| Delta · Example Role \|/);
    assert.equal((await stopRun(world)).ok, true);
  });

  test('the report keeps history-only holds out of the waiting table', async (t) => {
    const { call, plan } = setup(t);
    await plan([lead('Alpha')], inventory({ entries: [oldAlpha] }));
    const before = (await call('report')).screen;
    assert.doesNotMatch(before, /Waiting on you|What is needed|Answer what is waiting|Confirm your earlier application/);
    assert.match(before, /Kept out by an uncertain earlier application · 1/);
    assert.match(before, /Not ticked[\s\S]*Alpha · Example Role \| kept out: an earlier application at Alpha · Some role · 2026-12-01 is not certain/);
    assert.match(before, /Kept out by an uncertain earlier application · 1 · say “check 1” to look into one/);

    await plan([lead('Bravo', { eligibility: [{ question: 'Licensed?', status: 'unknown' }] })], { entries: [earlier('Bravo', '')] });
    const { historyQuestion } = await call('check');
    const bravo = historyQuestion.unsettled.find((job) => job.employer === 'Bravo');
    assert.deepEqual(bravo.holds.map((job) => job.employer), ['Bravo']);
    const after = (await call('report')).screen;
    assert.match(after, /Waiting on you · 1/);
    assert.match(after, /What is needed[\s\S]*Bravo · Example Role \| Licensed\?/);
    assert.match(after, /Answer what is waiting, by number/);
    assert.match(after, /Kept out by an uncertain earlier application · 1/);
  });

  test('the report groups earlier applications that may still be open', async (t) => {
    const { call, plan } = setup(t);
    await plan([lead('Alpha'), lead('Bravo')], inventory({ entries: ['Alpha', 'Bravo'].map((employer) => earlier(employer, 'Some role', {
      postingId: 'old', date: '2026-08-01', confidence: 'confirmed',
    })) }));
    const { screen } = await call('report');
    assert.match(screen, /Earlier applications that may still be open · Alpha, Bravo/);
    assert.doesNotMatch(screen, /Is your earlier application/);
  });

  test('the report keeps a numbered history hint beside ticked jobs and posting questions', async (t) => {
    const { call, plan } = setup(t);
    const employer = 'Bravo | Lab';
    await plan([lead('Alpha'), { ...lead('Bravo'), employer, requirements: { ...NONE, staffing: 'an agency post' } },
      lead('Charlie', { eligibility: [{ question: 'Licensed?', status: 'unknown' }] })],
    inventory({ entries: [earlier(employer, '*Some | role*'), earlier(employer, 'Other role'), earlier(employer, 'Third role')] }));
    const { screen } = await call('report');
    assert.match(screen, /Ticked · 1/);
    assert.match(screen, /Waiting on you · 1/);
    assert.match(screen, /Kept out by an uncertain earlier application · 1 · say “check 2” to look into one/);
    assert.ok(screen.includes('Bravo \\| Lab · \\*Some \\| role\\* · 2026-12-01 is not certain (and 2 more) · an agency post'));
    const { runId } = await call('lock');
    assert.doesNotMatch((await call('report')).screen, /say “check 2”/);
    await call('unlock', { runId, stop: 'you asked' });
  });

  test('an exact receipt and its resolution free a different role but exclude the same posting', async (t) => {
    const { world, call, plan } = setup(t, ['alpha']);
    const fresh = lead('Alpha');
    const same = lead('Alpha', { title: oldAlpha.role, postingId: oldAlpha.postingId });
    await plan([fresh, same], inventory({ entries: [oldAlpha] }));
    const before = await call('check');
    assert.deepEqual(before.approval.jobs, []);
    const original = before.historyQuestion.unsettled.find((job) => job.postingId === 'old');
    assert.ok(original);
    const receipt = 'mail receipt alpha-001';
    await plan([], { entries: [{ ...oldAlpha, evidence: receipt, confidence: 'confirmed' }] });
    const saved = (await call('check')).historyQuestion.unsettled.find((job) => job.jobId === original.jobId);
    assert.ok(saved.entries.some((entry) => entry.source === receipt && entry.confidence === 'confirmed'));

    await plan([fresh, same], { resolutions: [{ jobId: saved.jobId, outcome: 'applied', ...(saved.mark && { mark: saved.mark }) }] });
    const after = await call('check');
    assert.equal(after.historyQuestion, null);
    assert.deepEqual(after.approval.jobs.map((job) => job.url), [fresh.url]);
    const store = await world.store();
    const applied = store.jobs.find((job) => job.jobId === saved.jobId);
    assert.equal(priorAttempt(store, applied).reason, 'applied');
    assert.ok(applied.history.some((entry) => entry.source === receipt));
    assert.ok(applied.history.every((entry) => entry.source !== 'your answer'));
  });

  test('a confirmed application to another role and no answer leave uncertain records holding the wanted job', async (t) => {
    const { call, plan } = setup(t, ['alpha']);
    const fresh = lead('Alpha');
    await plan([fresh], inventory({ entries: [oldAlpha, earlier('Alpha', '')] }));
    const before = (await call('check')).historyQuestion;
    assert.equal(before.unsettled.length, 2);
    await plan([fresh], { entries: [earlier('Alpha', 'Other role', { postingId: 'other', confidence: 'confirmed' })] });
    const afterReceipt = await call('check');
    assert.deepEqual(afterReceipt.approval.jobs, []);
    assert.deepEqual(afterReceipt.historyQuestion, before);
    await plan([fresh]);
    const afterNoAnswer = await call('check');
    assert.deepEqual(afterNoAnswer.approval.jobs, []);
    assert.deepEqual(afterNoAnswer.historyQuestion, before);
  });

  test('an exact rejection followed by an applied resolution ticks the next role with one-per-employer enabled', async (t) => {
    const { world, call, plan } = setup(t);
    const fresh = lead('Alpha');
    const same = lead('Alpha', { title: oldAlpha.role, postingId: oldAlpha.postingId });
    const { listId } = await plan([fresh, same], inventory({ entries: [oldAlpha] }));
    const { runId } = await call('lock');
    const before = await call('check', { runId });
    const receipt = 'mail receipt alpha-002';
    const mail = { checked: true, complete: true };
    const saved = await call('plan', { runId, width: 'everything', sources: [], candidates: [],
      history: { mail, entries: [{ ...oldAlpha, evidence: receipt, confidence: 'confirmed', disposition: 'rejected', date: '2026-12-10' }] } });
    await call('verify', { writes: saved.writes });
    const checked = await call('check', { runId });
    assert.deepEqual(checked.approval.jobs, []);
    const old = checked.historyQuestion.unsettled.find((job) => job.postingId === oldAlpha.postingId);
    assert.ok(old.entries.some((entry) => entry.source === receipt && entry.outcome === 'rejected'));
    if (version === 2) assert.notEqual(old.mark, before.historyQuestion.unsettled.find((job) => job.jobId === old.jobId).mark);
    const at = world.now();
    const settled = await call('plan', { runId, width: 'everything', sources: ['careers'],
      candidates: [fresh, same].map((job) => ({ ...job, checkedAt: at })),
      passes: [{ source: 'careers', pass: 1, query: 'example role', searchedAt: at, cursor: '', complete: true, gaps: [] }],
      history: { mail, resolutions: [{ jobId: old.jobId, outcome: 'applied', ...(old.mark && { mark: old.mark }) }] } });
    await call('verify', { writes: settled.writes });
    await call('unlock', { runId, stop: 'you asked' });
    const after = await call('check');
    assert.deepEqual(after.approval.jobs.map((job) => job.url), [fresh.url]);
    const store = await world.store();
    assert.equal(store.jobs.find((job) => job.url === fresh.url).selected, true);
    const applied = store.jobs.find((job) => job.jobId === old.jobId);
    assert.ok(applied.history.some((entry) => entry.source === receipt && entry.outcome === 'rejected'));
    assert.ok(applied.history.every((entry) => entry.source !== 'your answer'));
    assert.equal((await startRun(world, ids.make(9002))).ok, true);
    const offered = await world.step('offer', { listId });
    assert.equal(offered.count, 1);
    assert.match(offered.screen, /\| Alpha · Example Role \|/);
    assert.doesNotMatch(offered.screen, /\| Alpha · Some role \|/);
    assert.equal((await stopRun(world)).ok, true);
  });

  test('unsettled history under gaps can hold no jobs', async (t) => {
    const { call, plan } = setup(t);
    await plan([lead('Bravo')], inventory({ sources: [{ name: 'old notes', read: false }], entries: [oldAlpha] }));
    const checked = await call('check');
    assert.equal(checked.approval.ok, false);
    assert.match(checked.approval.first, /Work through `historyQuestion` as step 3/);
    assert.equal(checked.historyQuestion.ask, 'gaps');
    assert.deepEqual(checked.historyQuestion.gaps, ['Not read: old notes']);
    const [record] = checked.historyQuestion.unsettled;
    assert.equal(record.employer, 'Alpha');
    assert.deepEqual(record.holds, []);
    assert.match(checked.historyQuestion.how, /saved records and receipts/);
  });

  test('a job named by number can be checked at its employer and kept after an answer', async (t) => {
    const { world, call, plan } = setup(t);
    await plan([lead('Alpha'), lead('Bravo')], inventory({ entries: [earlier('Bravo', '')] }));
    const checked = await call('check');
    assert.deepEqual(checked.historyEmployers, []);
    const { employer, url, listId, number } = checked.historyQuestion.unsettled[0].holds[0];
    assert.equal(number, 2);
    const queries = await call('searches', { employers: [{ employer, url }], from: checked.historyFrom, known: checked.historyKnown, first: checked.historyFirst });
    assert.ok(queries.history.some((query) => /Bravo/i.test(query)));
    assert.ok(queries.history.every((query) => !/Alpha/i.test(query)));
    const { runId } = await call('lock');
    const { historyQuestion } = await call('check', { runId });
    const { jobId, mark } = historyQuestion.unsettled[0];
    const saved = await call('plan', { runId, width: 'everything', sources: [], candidates: [],
      history: { mail: { checked: true, complete: true }, resolutions: [{ jobId, outcome: 'notApplied', ...(mark && { mark }) }] } });
    await call('verify', { writes: saved.writes });
    const trimmed = await call('trim', { runId, listId, keep: [number] });
    await call('verify', { writes: trimmed.writes });
    assert.equal((await world.store()).jobs.find((job) => job.url === url).selected, true);
    await call('unlock', { runId, stop: 'you asked' });
  });

  test('a closed or dispatched job is absent from holds', async (t) => {
    const { call } = setup(t, [], (records) => {
      const alpha = { employer: 'Alpha', employerKey: 'alpha' };
      records.Jobs = [
        jobRecord('A', { ...alpha, listId: null, number: null, selected: false,
          history: [{ source: 'old notes', date: day, outcome: 'applied', confidence: 'ambiguous' }] }),
        jobRecord('B', { ...alpha, verification: 'closed' }),
        jobRecord('C', { ...alpha, selected: version === 2, reason: 'Waiting on history: confirm the earlier application' }),
      ];
      records.Applications = [applicationRecord('C', 'submitted')];
      records.Profile.push({ key: `batch/${ids.batch}`, scope: '', source: 'person', updatedAt: null, value: JSON.stringify({
        listId: ids.list, mode: 'away', approvedAt: NOW, scope: { jobs: [[ids.job.C, 'Example Role']] }, count: 1, ready: true,
      }) });
      records.Profile.push({ key: 'historyCoverage', scope: '', source: 'person', updatedAt: null, value: JSON.stringify({
        confirmed: true, confirmedNoPriorHistory: false, sources: ['old notes'], from: day, to: day, gaps: [], undated: [],
      }) });
    });
    const check = await call('check');
    assert.equal(check.historyQuestion, null);
  });
});
