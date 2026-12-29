// "Apply to all": the approved batch, what to do next, answers, blocked sites,
// verification mail and the closing screen. All synthetic and offline.
import { test as _unusedTest } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDemographic } from '../skills/shared/lib/demographics.mjs';
import { ids, jobRecord, applicationRecord, NOW } from '../skills/shared/fixtures/records.mjs';
import { createWorld, startRun, stopRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { prepare } from '../skills/tapjob-apply/prepare/prepare.mjs';
import { jobState as stateOf } from '../skills/shared/lib/job-state.mjs';
import { claim } from '../skills/shared/lib/proof.mjs';
import { TABS, TAB_NAMES } from '../skills/shared/lib/schema.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import { readSnapshot } from '../skills/shared/practice/services.mjs';
import { adaptV2Records, applyV2HistoryCell, forEachSchemaVersion, wrapV2Sheet } from './helpers/schema-versions.mjs';

// A trimmed, unapproved list: A, B and C on three sites, D removed.
const open = (more) => (r) => {
  r.Applications = [];
  r.Answers = [];
  r.Profile = r.Profile.filter((p) => !p.key.startsWith('batch/'));
  const site = (l) => ({ url: `https://${l.toLowerCase()}.example.test/job` });
  r.Jobs = ['A', 'B', 'C'].map((l) => jobRecord(l, site(l))).concat(jobRecord('D', { ...site('D'), selected: false, dismissed: true }));
  more?.(r);
};

forEachSchemaVersion('apply-batch', ({ version, test }) => {
async function inWorld(change, body, runId = ids.run) {
  const wrappedChange = version === 2 ? (all) => { change?.(all); adaptV2Records(all); } : change;
  const world = createWorld({ version, steps: batch, change: wrappedChange });
  wrapV2Sheet(world.services, version);
  try {
    await startRun(world, runId);
    const shownMarks = new Map();
    const recordAsk = (items) => {
      for (const item of items ?? []) {
        if (!item?.jobId) continue;
        assert.ok(typeof item.mark === 'string' && item.mark.length > 0, `question shown for ${item.jobId} is missing its mark`);
        shownMarks.set(item.jobId, item.mark);
      }
    };
    const call = async (name, extra) => {
      let args = extra;
      const hadShown = new Set();
      if (version === 2 && name === 'history' && Array.isArray(extra?.resolutions)) {
        args = {
          ...extra,
          resolutions: extra.resolutions.map((res) => {
            if (!res || typeof res !== 'object' || res.mark !== undefined) return res;
            if (shownMarks.has(res.jobId)) {
              hadShown.add(res.jobId);
              return { ...res, mark: shownMarks.get(res.jobId) };
            }
            return res;
          }),
        };
      }
      let result = await world.step(name, args);
      if (
        version === 2
        && name === 'history'
        && !result.ok
        && result.code === 'STALE_MARK'
        && Array.isArray(result.ask)
        && Array.isArray(extra?.resolutions)
        && extra.resolutions.every((r) => r?.mark === undefined && !hadShown.has(r?.jobId))
      ) {
        // Unasked answer about a settled job: the script wrote nothing and returned current records + mark in `ask`.
        assert.equal(result.writes, undefined);
        assert.equal(result.updates, undefined);
        assert.equal(result.appends, undefined);
        for (const item of result.ask) {
          assert.ok(typeof item.mark === 'string' && item.mark.length > 0, `STALE_MARK ask for ${item.jobId} is missing its mark`);
          assert.ok(Array.isArray(item.entries), `STALE_MARK ask for ${item.jobId} is missing its entries`);
          shownMarks.set(item.jobId, item.mark);
        }
        args = {
          ...extra,
          resolutions: extra.resolutions.map((res) => (res && typeof res === 'object' && shownMarks.has(res.jobId) ? { ...res, mark: shownMarks.get(res.jobId) } : res)),
        };
        result = await world.step(name, args);
      }
      if (version === 2) {
        if (name === 'history' && result.ok) {
          for (const res of extra?.resolutions ?? []) shownMarks.delete(res?.jobId);
        }
        if (name === 'park' && result.ok) {
          const st = await world.store();
          for (const appId of extra?.applicationIds ?? []) {
            const row = st.applications.find((a) => a.applicationId === appId);
            if (row) shownMarks.delete(row.jobId);
          }
        }
        for (const one of result.left ?? []) recordAsk(one.ask);
        for (const one of result.jobs ?? []) recordAsk(one.ask);
        for (const one of result.earlier ?? []) recordAsk(one.ask);
      }
      await world.save(result);
      return result;
    };
    await body(world, call);
  } finally {
    world.cleanup();
  }
}

const offer = (call) => call('offer', { listId: ids.list });
async function approve(call, extra = {}) {
  await offer(call);
  return call('approve', { listId: ids.list, mode: 'away', ...extra });
}
async function approved(call, extra) {
  const made = await approve(call, extra);
  assert.equal(made.ok, true, made.reason);
  const ready = await call('ready', { batchId: made.batchId });
  assert.equal(ready.ready, true, ready.reason);
  return made.batchId;
}
const rowsOf = async (world) => (await world.store()).applications;
const rowFor = async (world, letter) => (await rowsOf(world)).find((r) => r.jobId === ids.job[letter]);

test('the offer says that a file goes as late as the form allows, and that a job may still wait after it', () => inWorld(open(), async (world, call) => {
  const { screen } = await offer(call);
  assert.match(screen.replace(/\s+/g, ' '), /Files go as late as the form allows\. Some forms ask more only once they have the file, so a job may still wait for you after that\./);
}));

test('the offer shows posted location and pay and the report identifies the active batch', () => inWorld(open((all) => {
  Object.assign(all.Jobs[0], { location: 'Remote, Eastern hours', payMin: 90000, payMax: 110000, currency: 'USD', period: 'year', basis: 'base', reason: 'Uses the applicant’s support experience' });
  const search = all.Profile.find(({ key }) => key === 'search');
  search.value = JSON.stringify({ ...JSON.parse(search.value), titles: ['Support'], locations: ['Remote'], skipEmployers: [], payFloor: { amount: 100000, currency: 'USD', period: 'year', basis: 'base' } });
}), async (world, call) => {
  assert.deepEqual((await call('report')).activeBatches, []);
  const { screen } = await offer(call);
  assert.match(screen, /Employer A · Example Role \| Remote, Eastern hours \| 90000–110000 USD per year base/);
  assert.match(screen, /strong · Uses the applicant’s support experience/);
  assert.match(screen, /America\/Los\\_Angeles/);
  assert.match(screen, /100000 USD per year base/);
  const { batchId } = await call('approve', { listId: ids.list, mode: 'away' });
  assert.deepEqual((await call('report')).activeBatches, [{ batchId, listId: ids.list, mode: 'away', ready: false }]);
  assert.equal((await call('ready', { batchId })).ready, true);
  assert.deepEqual((await call('report')).activeBatches, [{ batchId, listId: ids.list, mode: 'away', ready: true }]);
  assert.equal((await call('cancel', { batchId })).ok, true);
  assert.deepEqual((await call('report')).activeBatches, []);
}));

test('“apply to all” approves exactly the trimmed list, with the role each job had', () => inWorld(open(), async (world, call) => {
  const batchId = await approved(call);
  const store = await world.store();
  const record = store.profile[`batch/${batchId}`];
  assert.deepEqual([record.listId, record.mode, record.count, record.ready], [ids.list, 'away', 3, true]);
  assert.deepEqual(store.applications.map((r) => r.jobId).sort(), [ids.job.A, ids.job.B, ids.job.C]);
  for (const row of store.applications) {
    const job = store.jobs.find((j) => j.jobId === row.jobId);
    assert.equal(row.state, 'queued');
    assert.deepEqual([row.evidence[0].kind, row.evidence[0].title, row.evidence[0].url], ['approved', job.title, job.url]);
  }
  const again = await approve(call);
  assert.equal(again.ok, false);
  assert.equal((await rowsOf(world)).length, 3);
}));

const tick = async (world, letter, value) => {
  const job = (await world.store()).jobs.find((j) => j.jobId === ids.job[letter]);
  await world.services.sheet.updateCells([{ tab: 'Jobs', row: job._row, column: 21, value }]);
};

test('a job ticked after the list was offered waits for the next batch', () => inWorld(open((r) => {
  r.Jobs[2].selected = false;
}), async (world, call) => {
  await offer(call);
  await tick(world, 'C', true);
  const made = await call('approve', { listId: ids.list, mode: 'away' });
  assert.equal(made.count, 2, made.reason);
  assert.deepEqual(made.left.map((j) => j.number), [3]);
}));

test('the offer lists the whole queue, not the first ten, and is what gets approved', () => inWorld(open((r) => {
  r.Jobs = Array.from({ length: 12 }, (_, i) => jobRecord('A', { jobId: ids.make(5000 + i), number: i + 1, employer: `Firm ${i + 1}`, employerKey: `e-${i}`, postingId: `P${i}`, url: `https://s${i}.example.test/j` }));
}), async (world, call) => {
  const offered = await offer(call);
  assert.equal(offered.count, 12, offered.reason);
  assert.match(offered.screen, /\| 12 \| Firm 12 /);
  // Said before anything is approved, as a site may get it all at once.
  assert.match(offered.screen, /Many sites get your details as they are filled in and your résumé as it is attached/);
  assert.equal((await call('approve', { listId: ids.list, mode: 'here' })).count, 12);
}));

test('nothing is approved that was never offered', () => inWorld(open(), async (world, call) => {
  const made = await call('approve', { listId: ids.list, mode: 'away', shown: [1, 2, 3] });
  assert.equal(made.ok, false);
  assert.equal((await rowsOf(world)).length, 0);
}));

test('a list too long for one record is refused, not cut', () => inWorld(open((r) => {
  r.Jobs = Array.from({ length: 900 }, (_, i) => jobRecord('A', { jobId: ids.make(5000 + i), number: i + 1, employerKey: `e-${i}`, postingId: `P${i}`, url: `https://s${i}.example.test/j` }));
}), async (world, call) => {
  const made = await offer(call);
  assert.equal(made.ok, false);
  assert.match(made.reason, /too long/);
}));

test('nothing is approved while earlier applications are unconfirmed', () => inWorld(open((r) => {
  r.Profile.find((p) => p.key === 'historyCoverage').value = JSON.stringify({ confirmed: false, gaps: ['2025'] });
}), async (world, call) => {
  const made = await approve(call);
  assert.equal(made.ok, false);
  assert.match(made.reason, /earlier applications/i);
  assert.equal((await rowsOf(world)).length, 0);
}));

test('a posting already applied to is left out', () => inWorld(open((r) => {
  r.Jobs[0].history = [{ source: 'table', date: '2026-10-01', outcome: 'applied', confidence: 'confirmed' }];
}), async (world, call) => {
  const made = await approve(call);
  assert.equal(made.count, 2);
  assert.match(made.left[0].why, /applied/i);
}));

test('a save cut short after the batch record is finished, never doubled or widened', () => inWorld(open(), async (world, call) => {
  await offer(call);
  const made = await world.step('approve', { listId: ids.list, mode: 'away' });
  await world.save({ appends: made.appends.slice(0, 2) });
  const repair = await call('ready', { batchId: made.batchId });
  assert.equal(repair.ready, false);
  assert.equal(repair.appends.length, 2);
  const done = await call('ready', { batchId: made.batchId });
  assert.equal(done.ready, true);
  assert.equal((await rowsOf(world)).length, 3);
}));

test('a role that changed before its row was saved leaves the batch', () => inWorld(open(), async (world, call) => {
  await offer(call);
  const made = await world.step('approve', { listId: ids.list, mode: 'away' });
  await world.save({ appends: made.appends.slice(0, 1) });
  const jobs = (await world.store()).jobs;
  const row = jobs.find((j) => j.jobId === ids.job.A)._row;
  await world.services.sheet.updateCells([{ tab: 'Jobs', row, column: 3, value: 'Another Role' }]);
  const repair = await call('ready', { batchId: made.batchId });
  assert.deepEqual(repair.dropped, [ids.job.A]);
  assert.equal((await call('ready', { batchId: made.batchId })).ready, true);
  assert.equal((await world.store()).profile[`batch/${made.batchId}`].count, 2);
}));

test('sites are taken in turn and one remaining site is spaced out', () => inWorld(open((r) => {
  r.Jobs[1].url = 'https://a.example.test/other';
}), async (world, call) => {
  await approved(call);
  const seen = [];
  const prepared = async (applicationId) => {
    const row = (await rowsOf(world)).find((a) => a.applicationId === applicationId);
    const header = 7; // state
    await world.services.sheet.updateCells([{ tab: 'Applications', row: row._row, column: header, value: 'skipped' }]);
  };
  for (let i = 0; i < 2; i += 1) {
    const next = await call('next', { mode: 'away' });
    seen.push(new URL(next.job.url).host);
    await prepared(next.job.applicationId);
  }
  assert.deepEqual(seen, ['a.example.test', 'c.example.test']);
  const third = await call('next', { mode: 'away' });
  assert.equal(new URL(third.job.url).host, 'a.example.test');
  await prepared(third.job.applicationId);
  assert.equal((await call('next', { mode: 'away' })).done, true);
}));

test('a second visit to the same site waits', () => inWorld(open((r) => {
  r.Jobs = r.Jobs.slice(0, 2);
  r.Jobs[1].url = 'https://a.example.test/other';
}), async (world, call) => {
  await approved(call);
  const first = await call('next', { mode: 'away' });
  const parked = await call('park', { applicationIds: [first.job.applicationId], blocker: 'capability', nextAction: 'By hand' });
  assert.equal(parked.ok, true, parked.reason);
  const soon = await call('next', { mode: 'away' });
  assert.equal(soon.job, undefined);
  assert.ok(soon.waitSeconds > 0);
  world.later(0.1);
  assert.equal(new URL((await call('next', { mode: 'away' })).job.url).pathname, '/other');
}));

test('a blocked site rests for a day and the others go on', () => inWorld(open(), async (world, call) => {
  await approved(call);
  assert.equal((await call('block', { site: 'a.example.test' })).ok, true);
  const next = await call('next', { mode: 'away' });
  assert.equal(new URL(next.job.url).host, 'b.example.test');
  assert.deepEqual((await rowFor(world, 'A')).blockers, ['siteBlock']);
  await stopRun(world);
  world.later(24);
  await startRun(world, ids.otherRun);
  await call('next', { mode: 'away' });
  const row = await rowFor(world, 'A');
  assert.deepEqual([row.state, row.blockers], ['queued', []]);
}));

test('removed, unticked and cancelled jobs are never handed out', () => inWorld(open(), async (world, call) => {
  const batchId = await approved(call);
  const { jobs } = await world.store();
  await world.services.sheet.updateCells([{ tab: 'Jobs', row: jobs.find((j) => j.jobId === ids.job.A)._row, column: 21, value: false }]);
  const next = await call('next', { mode: 'away' });
  assert.equal(next.job.jobId, ids.job.B);
  assert.equal((await call('cancel', { batchId })).ok, true);
  assert.equal((await call('next', { mode: 'away' })).done, true);
}));

test('nothing is handed out while an earlier attempt is unfinished', () => inWorld((r) => {
  Object.assign(r.Applications.find((a) => a.applicationId === ids.app.E), { state: 'submitting' });
}, async (world, call) => {
  const next = await call('next', { mode: 'away' });
  assert.equal(next.ok, false);
  assert.equal(next.reconcile, true);
}));

const question = (field, value = '') => ({ answerId: ids.answerStart, question: 'When can you start?', choices: [], scope: { field, jurisdiction: 'any', recipient: 'any', reuse: 'reusable' }, value, source: '', ownWording: false, answeredAt: null });

test('a question over boxes takes several of its choices, and only that one', () => inWorld(open((r) => {
  r.Answers = [{ ...question('question.plans/any'), question: 'Which plans?', choices: ['Travel', 'Dental', 'None'] }, { ...question('question.shift'), answerId: ids.make(901), question: 'Which shift?', choices: ['Day', 'Night'] }];
}), async (world, call) => {
  await approved(call);
  assert.match((await call('answer', { answerId: ids.answerStart, value: 'Travel; Sailing' })).reason, /one or more of the choices/);
  assert.equal((await call('answer', { answerId: ids.make(901), value: 'Day; Night' })).ok, false);
  assert.equal((await call('answer', { answerId: ids.answerStart, value: 'dental, travel' })).ok, true);
  assert.equal((await world.store()).answers[0].value, 'Travel; Dental');
}));

test('one answer is saved once and every linked job is looked at again, other blockers kept', () => inWorld(open((r) => {
  r.Answers = [question('startDate')];
}), async (world, call) => {
  await approved(call);
  for (const [letter, blockers] of [['A', ['question']], ['B', ['question', 'signIn']]]) {
    const { applicationId } = await rowFor(world, letter);
    await call('park', { applicationIds: [applicationId], blocker: blockers, nextAction: 'Needs you', answerIds: [ids.answerStart] });
  }
  const saved = await call('answer', { answerId: ids.answerStart, value: '+1 week, after an offer' });
  assert.equal(saved.ok, true, saved.reason);
  assert.deepEqual(saved.jobs.map((j) => j.jobId).sort(), [ids.job.A, ids.job.B]);
  assert.equal((await world.store()).answers[0].value, '+1 week, after an offer');
  assert.equal((await call('answer', { answerId: ids.answerStart, value: 'Never' })).ok, false);

  // Finishing: the two linked jobs are due again, B still needing its sign-in.
  const seen = [];
  for (let i = 0; i < 3; i += 1) {
    const due = await call('next', { mode: 'here' });
    seen.push(due.job.jobId);
    if (due.job.state === 'queued') await call('park', { applicationIds: [due.job.applicationId], blocker: 'capability', nextAction: 'By hand' });
  }
  assert.deepEqual(seen.sort(), [ids.job.A, ids.job.B, ids.job.C]);
  assert.equal((await call('next', { mode: 'here' })).done, true);
}));

test('one demographic answer releases every job it clearly settles, also in other words', () => inWorld(open((r) => {
  const row = (n, asks, choices) => ({ ...question('demographics.gender'), answerId: ids.make(n), question: asks, choices });
  r.Answers = [row(890, 'Gender', ['Male', 'Female']), row(891, 'What is your gender?', ['Man', 'Woman', 'Non-binary']), row(892, 'Gender', ['Man', 'Woman', 'Transgender man'])];
}), async (world, call) => {
  await approved(call);
  const [plain, wider, unclear] = [890, 891, 892].map(ids.make);
  for (const [letter, answerIds] of [['A', [plain]], ['B', [wider]], ['C', [plain, unclear]]]) {
    await call('park', { applicationIds: [(await rowFor(world, letter)).applicationId], blocker: 'question', nextAction: 'Answer', answerIds });
  }
  const saved = await call('answer', { answerId: plain, value: 'Male' });
  assert.deepEqual(saved.jobs.map((j) => [j.jobId, j.stillWaiting]).sort(), [[ids.job.A, []], [ids.job.B, []], [ids.job.C, [unclear]]].sort());
  assert.deepEqual(saved.settled, [wider]);
  // The others are never copied: they are worked out from the one answer.
  const values = async () => (await world.store()).answers.map((a) => a.value);
  assert.deepEqual(await values(), ['Male', '', '']);
  const open = async () => (await call('report', {})).questions.map((q) => q.answerId);
  assert.deepEqual(await open(), [unclear]);
  const seen = [];
  for (let i = 0; i < 2; i += 1) {
    const due = await call('next', { mode: 'here' });
    seen.push(due.job.jobId);
  }
  assert.deepEqual(seen.sort(), [ids.job.A, ids.job.B]);
  // So a changed answer is the only one there is, however its save ends.
  const { updates } = await world.step('answer', { answerId: plain, value: 'Female', replace: true });
  assert.equal(new Set(updates.filter((one) => one.tab === 'Answers').map((one) => one.row)).size, 1);
  await call('answer', { answerId: plain, value: 'Female', replace: true });
  assert.deepEqual(await values(), ['Female', '', '']);
  const blank = await call('answer', { answerId: plain, value: '(leave blank)', replace: true });
  assert.deepEqual([blank.settled, await open()], [[unclear], []], 'the other one was settled before');
  // Answers that disagree are a new question, which preparing the job asks.
  await call('answer', { answerId: plain, value: 'Male', replace: true });
  await call('answer', { answerId: unclear, value: 'Woman' });
  assert.deepEqual(await open(), []);
  assert.match((await call('report', {})).screen, /Answered, ready to continue · .*Employer B/);
}));

let disputed;
test('correcting one of two answers that disagree releases the jobs that waited on both', () => inWorld(open((r) => {
  const row = (n, asks, choices, value, field = 'demographics.gender') => ({ ...question(field), answerId: ids.make(n), question: asks, choices, value, answeredAt: value ? NOW : null });
  const given = [row(890, 'Gender', ['Male', 'Female'], 'Male'), row(891, 'Gender in your passport', ['Male', 'Female'], 'Female')];
  const need = { field: 'demographics.gender', question: 'Gender', choices: ['Man', 'Woman'], jurisdiction: 'US', employerKey: '', applicationId: '' };
  disputed = resolveDemographic(given, need).answerId;
  r.Answers = [...given, { ...row(892, 'Gender', ['Man', 'Woman'], '', 'demographics.gender/asked'), answerId: disputed }, row(893, 'Gender', ['Male', 'MALE'], '')];
}), async (world, call) => {
  await approved(call);
  const [main, passport, spelled] = [890, 891, 893].map(ids.make);
  const asked = disputed;
  await call('park', { applicationIds: [(await rowFor(world, 'A')).applicationId], blocker: 'question', nextAction: 'Answer', answerIds: [main, passport, asked] });
  const { questions } = await call('report', {});
  assert.deepEqual(questions.map((q) => [q.answerId, q.differs.map((one) => one.value)]), [[asked, ['Male', 'Female']]]);
  const fixed = await call('answer', { answerId: passport, value: 'male', replace: true });
  assert.deepEqual([fixed.jobs.map((j) => [j.jobId, j.stillWaiting]), fixed.settled.includes(asked)], [[[ids.job.A, []]], true]);
  assert.deepEqual((await world.store()).answers.map((a) => a.value), ['Male', 'Male', '', '']);
  assert.deepEqual((await call('report', {})).questions, []);
  assert.equal((await call('answer', { answerId: spelled, value: 'male' })).ok, false, 'two choices differ only in capitals');
  assert.equal((await call('answer', { answerId: spelled, value: 'MALE' })).ok, true);
}));

test('Away never goes back to a parked job in the same run', () => inWorld(open(), async (world, call) => {
  await approved(call);
  for (const letter of ['A', 'B', 'C']) {
    await call('park', { applicationIds: [(await rowFor(world, letter)).applicationId], blocker: 'registration', nextAction: 'A new account' });
  }
  assert.equal((await call('next', { mode: 'away' })).done, true);
  assert.equal((await call('next', { mode: 'here' })).done, true);
  await stopRun(world);
  await startRun(world, ids.otherRun);
  assert.equal((await call('next', { mode: 'away' })).done, true);
  assert.ok((await call('next', { mode: 'here' })).job);
}));

test('an attempt that may have gone out cannot be parked or handed out again', () => inWorld((r) => {}, async (world, call) => {
  const parked = await call('park', { applicationIds: [ids.app.E], blocker: 'captcha', nextAction: 'Solve it' });
  assert.equal(parked.ok, false);
  assert.equal((await world.row(ids.app.E)).state, 'uncertain');
}));

const message = (over = {}) => ({ account: 'person@example.test', from: 'noreply@jobs.example.test', receivedAt: '2026-12-23T22:31:00Z', links: ['https://jobs.example.test/verify?t=abc'], ...over });
const asked = { applicationId: ids.app.F, pageUrl: 'https://jobs.example.test/F', requestedAt: '2026-12-23T22:30:00Z' };

test('a blocker has one name on every screen', async () => {
  const { BLOCKER_NAMES } = await import('../skills/shared/lib/states.mjs');
  const { statusScreen } = await import('../skills/tapjob-status/scripts/status.mjs');
  const { BLOCKERS, PARKED_BY_AGENT } = await import('../skills/shared/lib/schema.mjs');
  assert.deepEqual(Object.keys(BLOCKER_NAMES).toSorted(), BLOCKERS.toSorted());
  for (const blocker of PARKED_BY_AGENT.filter((b) => b !== 'question')) {
    await inWorld(open(), async (world, call) => {
      await approved(call);
      const { job } = await call('next', { mode: 'away' });
      await call('park', { applicationIds: [job.applicationId], blocker, nextAction: 'Later' });
      const shown = [(await call('report')).screen, statusScreen({ now: world.now(), binding: JSON.parse(readFileSync(join(world.root, '.tapjob', 'binding.json'), 'utf8')), accounts: await world.services.mail.accounts(), file: await world.services.sheet.fileMetadata(), ...await readSnapshot(world.services, world.services.tabNames) }, { lockRoot: world.lockRoot, versions: world.versions })];
      for (const screen of shown) assert.ok((screen.text ?? screen).includes(`| ${BLOCKER_NAMES[blocker]} · `), `${blocker}: ${screen.text ?? screen}`);
    });
  }
});

test('only a fresh verification link for this site and account is opened', () => inWorld(undefined, async (world, call) => {
  world.later(2 / 60);
  const good = await call('verify', { ...asked, message: message() });
  assert.deepEqual([good.ok, good.open], [true, 0]);
  const mixed = await call('verify', { ...asked, message: message({ links: ['https://evil.example/verify', 'https://jobs.example.test/verify?t=abc'] }) });
  assert.equal(mixed.open, 1);
  for (const [name, over] of [
    ['another site', { links: ['https://jobs.example.test.evil.example/verify'] }],
    ['a user in the address', { links: ['https://jobs.example.test@evil.example/v'] }],
    ['plain http', { links: ['http://jobs.example.test/verify'] }],
    ['two candidates', { links: ['https://jobs.example.test/a', 'https://jobs.example.test/b'] }],
    ['another sender', { from: 'noreply@evil.example' }],
    ['another account', { account: 'other@example.test' }],
    ['older than the request', { receivedAt: '2026-12-23T22:00:00Z' }],
    // No allowance for the clock, as for receipts: it may be the code before this one.
    ['a second older than the request', { receivedAt: new Date(Date.parse(asked.requestedAt) - 1000).toISOString() }],
    ['no time', { receivedAt: undefined }],
  ]) {
    const refused = await call('verify', { ...asked, message: message(over) });
    assert.equal(refused.ok, false, name);
    assert.ok(!JSON.stringify(refused).includes('t=abc'), name);
  }
  world.later(1);
  assert.equal((await call('verify', { ...asked, message: message() })).ok, false, 'expired');
}));

test('an emailed code is used only when its sender and time fit', () => inWorld(undefined, async (world, call) => {
  world.later(2 / 60);
  assert.equal((await call('verify', { ...asked, message: message({ links: [], hasCode: true }) })).enterCode, true);
  assert.equal((await call('verify', { ...asked, message: message({ links: [] }) })).ok, false);
  assert.equal((await call('verify', { ...asked, pageUrl: 'https://elsewhere.example.test/x', message: message() })).ok, false);
}));

test('a verification needs the standing permission', () => inWorld((r) => {
  const row = r.Profile.find((p) => p.key === 'permission/emailVerification');
  row.value = JSON.stringify({ ...JSON.parse(row.value), enabled: false });
}, async (world, call) => {
  world.later(2 / 60);
  assert.equal((await call('verify', { ...asked, message: message() })).ok, false);
}));

test('the closing screen counts each job once, groups what is needed and estimates the time', () => inWorld(undefined, async (world, call) => {
  const shown = await call('report', { mode: 'away' });
  assert.equal(shown.ok, true, shown.reason);
  assert.match(shown.screen, /^\*\*Tapjob · Apply · Away · \d\d:\d\d\*\*/);
  for (const line of [/✓✓ Confirmed · 1/, /✉ Emailed · 1/, /! Needs you · 2/, /\? Uncertain · 1/, /about \d+ minutes?/]) assert.match(shown.screen, line);
  assert.match(shown.screen, /When can you start\?.*Employer C/);
  assert.match(shown.screen, /Sign in.*Employer D/);
  assert.match(shown.screen, /finish the rest/);
  assert.equal(shown.questions.length, 1);
}));

test('an attempt known not to have gone through is offered again only with its record here', async () => {
  await inWorld((r) => {
    r.Applications.find((a) => a.applicationId === ids.app.E).state = 'rejected';
  }, async (world, call) => {
    assert.match((await call('report', { mode: 'here' })).screen, /Apply by hand, then say so · Employer E/);
    // A claim made on another computer, or one that does not say, is no record of it.
    const { attemptId } = await rowFor(world, 'E');
    const begun = { applicationId: ids.app.E, attemptId, runId: ids.run };
    claim(world.root, ids.app.E, { ...begun, deviceId: ids.otherDevice });
    const path = join(world.root, 'proof', ids.app.E, 'claim', 'begun.json');
    for (const other of [undefined, begun, {}]) {
      if (other) writeFileSync(path, JSON.stringify(other));
      assert.match((await call('report', { mode: 'here' })).screen, /Apply by hand, then say so · Employer E/);
    }
    writeFileSync(path, JSON.stringify({ ...begun, deviceId: ids.device }));
    assert.match((await call('report', { mode: 'here' })).screen, /Ready to try again · Employer E/);
  });
});

test('every leftover from an earlier run is looked at again, not only the first released', () => inWorld(open((r) => {
  r.Answers = [question('startDate')];
}), async (world, call) => {
  await approved(call);
  for (const [letter, blocker, answerIds] of [['A', ['signIn']], ['B', ['siteBlock', 'signIn']], ['C', ['siteBlock', 'question'], [ids.answerStart]]]) {
    await call('park', { applicationIds: [(await rowFor(world, letter)).applicationId], blocker, nextAction: 'Needs you', answerIds });
  }
  await stopRun(world);
  world.later(24);
  await startRun(world, ids.otherRun);
  const seen = [];
  for (let i = 0; i < 6; i += 1) {
    const due = await call('next', { mode: 'here' });
    if (due.done) break;
    seen.push(due.job.jobId);
    world.later(0.1);
  }
  assert.deepEqual(seen.sort(), [ids.job.A, ids.job.B, ids.job.C]);
}));

test('the questions asked cover only live approved jobs in the batch asked about', () => inWorld(open((r) => {
  r.Answers = [question('startDate')];
}), async (world, call) => {
  const batchId = await approved(call);
  for (const letter of ['A', 'B', 'C']) {
    await call('park', { applicationIds: [(await rowFor(world, letter)).applicationId], blocker: 'question', nextAction: 'Answer', answerIds: [ids.answerStart] });
  }
  const asked = async (extra) => (await world.step('report', { mode: 'here', ...extra })).questions.flatMap((q) => q.jobIds).sort();
  await tick(world, 'B', false);
  const job = (await world.store()).jobs.find((j) => j.jobId === ids.job.C);
  const dismissed = (await readSnapshot(world.services, ['Jobs'])).tabs.Jobs.pages[0].values[0].indexOf('dismissed');
  await world.services.sheet.updateCells([{ tab: 'Jobs', row: job._row, column: dismissed, value: true }]);
  assert.deepEqual(await asked(), [ids.job.A]);
  assert.deepEqual(await asked({ batchId: ids.make(9) }), []);
  await call('cancel', { batchId });
  assert.deepEqual(await asked(), []);
}));

test('a sender must be exactly one address and the page the same origin', () => inWorld(undefined, async (world, call) => {
  world.later(2 / 60);
  assert.equal((await call('verify', { ...asked, message: message({ from: 'Jobs <noreply@jobs.example.test>' }) })).ok, true);
  for (const from of [
    'mallory@evil.example, noreply@jobs.example.test',
    'noreply@jobs.example.test <mallory@evil.example> x@jobs.example.test',
    '"noreply@jobs.example.test" <a@evil.example> <b@jobs.example.test>',
    'evil.example@@jobs.example.test',
    'jobs.example.test',
  ]) assert.equal((await call('verify', { ...asked, message: message({ from }) })).ok, false, from);
  assert.equal((await call('verify', { ...asked, pageUrl: 'http://jobs.example.test/F', message: message() })).ok, false, 'another scheme');
}));

test('a message with a code is never answered by opening its other link', () => inWorld(undefined, async (world, call) => {
  world.later(2 / 60);
  const answer = await call('verify', { ...asked, message: message({ hasCode: true, links: ['https://jobs.example.test/privacy'] }) });
  assert.deepEqual([answer.enterCode, answer.open], [true, undefined]);
}));

// ---- Earlier applications and one role at each employer ----

const past = (over = {}) => ({ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'ambiguous', ...over });
// An application at one of these employers, known only from its history.
const known = (letter, over = {}) => jobRecord(letter, {
  jobId: ids.make(7700), title: 'Older Role', postingId: 'OLD', url: `https://${letter.toLowerCase()}.example.test/old`,
  selected: false, listId: null, number: null, history: [past()], ...over,
});
const numbers = (jobs) => jobs.map((job) => job.number);

test('a doubtful match is named without a prompt, and the rest is approved', async () => {
  for (const [name, change, jobId] of [
    ['this posting', (r) => { r.Jobs[0].history = [past()]; }, ids.job.A],
    ['another role there', (r) => { r.Jobs.push(known('A')); }, ids.make(7700)],
  ]) {
    await inWorld(open(change), async (world, call) => {
      const offered = await offer(call);
      assert.deepEqual([offered.count, numbers(offered.left)], [2, [1]], name);
      assert.deepEqual(offered.left[0].ask.map((one) => [one.jobId, one.date]), [[jobId, '2026-12-01']], name);
      assert.match(offered.screen, /Not included · 1 Employer A · You may have applied .*2026-12-01/, name);
      assert.doesNotMatch(offered.screen, /Say whether you did/, name);
      const made = await approve(call);
      assert.deepEqual([made.count, numbers(made.left)], [2, [1]], name);
      assert.equal(await rowFor(world, 'A'), undefined, name);
    });
  }
});

test('a yes to a doubtful match is asked once, and the job goes ahead', async () => {
  const change = open((r) => { r.Jobs.push(known('A')); });
  const yes = { resolutions: [{ jobId: ids.make(7700), outcome: 'notApplied' }] };
  // Before "Away" or "Here", and after the others were approved without it.
  for (const late of [false, true]) {
    await inWorld(change, async (world, call) => {
      if (late) await approved(call);
      else await offer(call);
      const said = await call('history', yes);
      assert.equal(said.ok, true, said.reason);
      assert.deepEqual(said.jobs, [{ jobId: ids.job.A, number: 1, employer: 'Employer A', listId: ids.list, ready: true }]);
      assert.deepEqual((await call('history', yes)).jobs, [], 'said again, it changes nothing');
      const offered = await offer(call);
      assert.deepEqual([offered.count, offered.left], [late ? 1 : 3, []]);
      const batchId = await approved(call);
      assert.equal((await rowFor(world, 'A')).batchId, batchId);
      assert.equal((await rowsOf(world)).length, 3);
      const again = await offer(call);
      assert.deepEqual([again.ok, again.batchId], [false, batchId]);
      assert.match(again.reason, /already approved/);
    });
  }
});

test('a second save of the same list never starts before the first is finished', () => inWorld(open((r) => {
  r.Jobs[2].selected = false;
}), async (world, call) => {
  const first = await approve(call);
  await tick(world, 'C', true);
  const early = await offer(call);
  assert.deepEqual([early.ok, early.batchId], [false, first.batchId]);
  assert.equal((await call('ready', { batchId: first.batchId })).ready, true);
  assert.equal((await offer(call)).count, 1);
  // The first list shown covers nothing new.
  const second = await approved(call);
  assert.notEqual(second, first.batchId);
  assert.deepEqual([(await rowFor(world, 'A')).batchId, (await rowFor(world, 'C')).batchId], [first.batchId, second]);
}));

test('two ticked roles at one employer wait for a choice, and an open application there for its end', async () => {
  const twin = (letter, over) => jobRecord(letter, { employer: 'Employer A', employerKey: 'employer-a', url: `https://a.example.test/${letter}`, ...over });
  await inWorld(open((r) => { r.Jobs[1] = twin('B'); }), async (world, call) => {
    const made = await approve(call);
    assert.deepEqual([made.count, numbers(made.left)], [1, [1, 2]]);
    assert.match(made.left[0].why, /number 2.*Say which/i);
    assert.match(made.left[1].why, /number 1.*Say which/i);
    assert.equal((await call('ready', { batchId: made.batchId })).ready, true);
    await tick(world, 'B', false);
    assert.equal((await approve(call)).count, 1);
  });
  await inWorld(open((r) => { r.Jobs.push(known('A', { history: [past({ confidence: 'confirmed' })] })); }), async (world, call) => {
    const { left } = await offer(call);
    assert.deepEqual(numbers(left), [1]);
    assert.match(left[0].why, /Older Role.*Tapjob’s standard setting: say “allow more than one application per employer” to change it/);
    assert.doesNotMatch(left[0].why, /Say if it has ended/);
    const no = await call('history', { resolutions: [{ jobId: left[0].ask[0].jobId, outcome: 'rejected' }] });
    assert.deepEqual(no.jobs.map((job) => job.ready), [true]);
    assert.equal((await offer(call)).count, 3);
  });
  await inWorld(open((r) => {
    r.Jobs.push(known('A', { history: [] }));
    r.Applications = [applicationRecord('A', 'submitted', { jobId: ids.make(7700) })];
    r.Profile.push({ key: `batch/${ids.batch}`, value: JSON.stringify({ listId: ids.make(7800), mode: 'away', approvedAt: NOW, count: 1, ready: true, scope: { jobs: [] } }), scope: '', source: 'tapjob', updatedAt: NOW });
  }), async (world, call) => {
    const { left } = await offer(call);
    assert.deepEqual([numbers(left), left[0].ask], [[1], undefined]);
    assert.match(left[0].why, /Older Role.*Tapjob’s standard setting/);
  });
  // Their own setting is called theirs, and one that is lifted is no reason at all.
  for (const [value, reason] of [['true', /You set one application per employer/], ['false', /^((?!per employer).)*$/]]) {
    await inWorld(open((r) => {
      r.Jobs.push(known('A', { history: [] }));
      r.Applications = [applicationRecord('A', 'uncertain', { jobId: ids.make(7700) })];
      r.Profile.push({ key: `batch/${ids.batch}`, value: JSON.stringify({ listId: ids.make(7800), mode: 'away', approvedAt: NOW, count: 1, ready: true, scope: { jobs: [] } }), scope: '', source: 'tapjob', updatedAt: NOW });
      Object.assign(r.Profile.find((p) => p.key === 'onePerEmployer'), { value, source: 'person' });
    }), async (world, call) => {
      const { left } = await offer(call);
      assert.match(left[0].why, /^Open at this employer/);
      assert.match(left[0].why, reason);
    });
  }
  await inWorld(open((r) => {
    r.Jobs[1] = twin('B');
    r.Profile.find((p) => p.key === 'onePerEmployer').value = 'false';
  }), async (world, call) => assert.equal((await offer(call)).count, 3));
});

test('the closing screen lists the saved answers that went on forms, from what this machine keeps', () => inWorld(open(), async (world, call) => {
  const batchId = await approved(call);
  const store = await world.store();
  const rows = ['A', 'B', 'C'].map((letter) => store.applications.find((r) => r.jobId === ids.job[letter]));
  const column = Object.keys(TABS.Applications.columns).indexOf('state');
  const be = (row, state) => world.services.sheet.updateCells([{ tab: 'Applications', row: row._row, column, value: state }]);
  const keep = (row, used, report = 'x') => {
    const dir = join(world.root, 'proof', row.applicationId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'used.json'), typeof used === 'string' ? used : JSON.stringify(used));
    if (report) writeFileSync(join(dir, 'report.txt'), report);
  };
  const move = { question: 'Are you willing to relocate?', answer: 'No', same: false };
  const nasty = { question: `Pick one | [here](https://bad.example.test) ${'long '.repeat(60)}`, answer: '<b>Yes</b>', same: false };
  keep(rows[0], [{ question: 'Email', answer: 'person@example.test', same: true }, move]);
  keep(rows[1], [{ ...move, question: 'Are you willing to  relocate? *' }, nasty]);
  const read = async (extra) => (await call('report', { mode: 'away', ...extra })).screen;
  assert.doesNotMatch(await read(), /relocate|Every answer/, 'nothing was sent yet');
  await be(rows[0], 'prepared');
  await be(rows[1], 'prepared');
  for (const screen of [await read(), await read({ batchId }), await read({ mode: undefined })]) {
    assert.match(screen, /\| Are you willing to relocate\? → No \| Employer A, Employer B \|/);
    assert.match(screen, /very same question · 1\n/);
    assert.doesNotMatch(screen, /person@example|person\\@example/, 'only counted');
    assert.equal((screen.match(/\]\(file:\/\/\/[^\s()]+report\.txt\)/g) ?? []).length, 2);
    const line = screen.split('\n').find((one) => one.includes('Pick one'));
    assert.ok(line.length < 400 && line.includes('…') && !/[^\\]\[here|[^\\]<b>|:\/\/bad/.test(line), line);
    assert.equal(line.replace(/\\\|/g, '').split('|').length, 4, 'the cell holds');
    assert.doesNotMatch(screen, /without a record/);
  }
  // Damaged, or of another computer: said, never guessed.
  for (const bad of ['{', '{"a":1}', '[{"question":1}]']) {
    keep(rows[1], bad);
    assert.match(await read(), /without a record of their answers on this machine · 1/);
  }
}));

test('only an earlier application on record is answered about', () => inWorld(open((r) => {
  r.Jobs[0].history = [past()];
}), async (world, call) => {
  for (const resolutions of [[], 'yes', [{ jobId: ids.make(9), outcome: 'applied' }], [{ jobId: ids.job.B, outcome: 'notApplied' }], [{ jobId: ids.job.A, outcome: 'perhaps' }]]) {
    assert.equal((await call('history', { resolutions })).ok, false);
  }
  const did = await call('history', { resolutions: [{ jobId: ids.job.A, outcome: 'applied' }] });
  assert.deepEqual(did.jobs.map((job) => [job.number, job.ready]), [[1, false]]);
  assert.match(did.jobs[0].why, /Already applied/);
  assert.equal((await offer(call)).count, 2);
}));

test('a job stopped for its history waits for an answer, not for another try', () => inWorld(open((r) => {
  r.Jobs.push(known('A', { history: [] }));
}), async (world, call) => {
  await approved(call);
  const row = await rowFor(world, 'A');
  const cells = async (tab, id, changes) => {
    const store = await world.store();
    const record = store[tab === 'Jobs' ? 'jobs' : 'applications'].find((r) => r[tab === 'Jobs' ? 'jobId' : 'applicationId'] === id);
    const { tabs: snapTabs } = await readSnapshot(world.services, [tab]);
    const headers = snapTabs[tab].pages[0].values[0];
    const rest = { ...changes };
    if (version === 2 && tab === 'Jobs' && Object.hasOwn(rest, 'history')) {
      await applyV2HistoryCell(world, record, rest.history);
      delete rest.history;
    }
    if (Object.keys(rest).length) {
      await world.services.sheet.updateCells(Object.entries(rest).map(([header, value]) => ({ tab, row: record._row, column: headers.indexOf(header), header, value })));
    }
  };
  await cells('Applications', row.applicationId, { state: 'aborted', evidence: JSON.stringify([...row.evidence, { at: NOW, kind: 'preDispatchAbort', detail: 'Prior history stops this' }]) });
  assert.deepEqual((await call('next', { mode: 'here' })).retry, [row.applicationId]);
  await cells('Jobs', ids.make(7700), { history: JSON.stringify([past()]) });

  const stopped = await call('report', { mode: 'here' });
  assert.match(stopped.screen, /Confirm earlier applications · Employer A \| 1/);
  assert.doesNotMatch(stopped.screen, /Ready to try again|Apply by hand/);
  assert.deepEqual(stopped.earlier.map((one) => [one.applicationId, one.ask[0].jobId]), [[row.applicationId, ids.make(7700)]]);
  assert.deepEqual((await call('next', { mode: 'here' })).retry, []);
  const { tabs } = await readSnapshot(world.services);
  assert.match(statusScreen({ now: world.now(), binding: { profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true }, accounts: await world.services.mail.accounts(), file: await world.services.sheet.fileMetadata(), tabs }, { lockRoot: world.lockRoot, versions: world.versions }).text, /Confirm earlier applications · Employer A/);

  const said = await call('history', { resolutions: [{ jobId: ids.make(7700), outcome: 'notApplied' }] });
  assert.deepEqual(said.jobs, [{ jobId: ids.job.A, number: 1, employer: 'Employer A', listId: ids.list, applicationId: row.applicationId, ready: true }]);
  assert.deepEqual((await call('next', { mode: 'here' })).retry, [row.applicationId]);
  assert.doesNotMatch((await call('report', { mode: 'here' })).screen, /Confirm earlier/);
}));

test('jobs left out of an approved list for their history are still asked about at the end', () => inWorld(open((r) => {
  r.Jobs[0].history = [past()];
}), async (world, call) => {
  assert.deepEqual((await call('report', {})).earlier, [], 'nothing is approved yet');
  await approved(call);
  const { screen, earlier } = await call('report', { mode: 'away' });
  assert.match(screen, /Confirm earlier applications · Employer A \| 1/);
  assert.deepEqual(earlier.map((one) => [one.number, one.listId, one.ask.length]), [[1, ids.list, 1]]);
  await tick(world, 'A', false);
  assert.deepEqual((await call('report', {})).earlier, []);
}));

test('a closed posting says so on every screen, asks nothing, takes no time and frees its employer', () => inWorld(open((r) => {
  r.Answers = [question('startDate')];
  r.Jobs[1] = jobRecord('B', { url: 'https://b.example.test/job', selected: false, employer: 'Employer A', employerKey: 'employer-a' });
}), async (world, call) => {
  await approved(call);
  const { applicationId } = await rowFor(world, 'A');
  // It waited for an answer first, and closed meanwhile.
  await call('park', { applicationIds: [applicationId], blocker: 'question', nextAction: 'Answer', answerIds: [ids.answerStart] });
  const parked = await call('park', { applicationIds: [applicationId], blocker: 'closed', nextAction: 'Closed' });
  assert.equal(parked.ok, true, parked.reason);
  const statusOf = async (extra) => {
    const { tabs } = await readSnapshot(world.services);
    return statusScreen({ now: world.now(), binding: { profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true }, accounts: await world.services.mail.accounts(), file: await world.services.sheet.fileMetadata(), tabs, ...extra }, { lockRoot: world.lockRoot, versions: world.versions }).text;
  };
  const report = await call('report', { mode: 'here' });
  for (const text of [report.screen, await statusOf(), await statusOf({ view: 'needs' })]) {
    assert.match(text, /Posting closed before applying · Employer A\n/);
    assert.doesNotMatch(text, /Finish by hand|! Needs you|Estimated time|flagged|unanswered questions|finish the rest/i);
  }
  // With the one they removed.
  assert.match(report.screen, /– Skipped · 2/);
  assert.deepEqual([report.questions, report.handoffs, report.earlier], [[], [], []]);
  const next = await call('next', { mode: 'here', applicationId });
  assert.equal(next.job.jobId, ids.job.C);
  await tick(world, 'B', true);
  assert.deepEqual((await offer(call)).left, []);
}));

// Changes cells by hand, as the person or another skill would.
async function cells(world, tab, id, changes) {
  const store = await world.store();
  const record = tab === 'Profile' ? store.profileRows.find((r) => r.key === id) : tab === 'Jobs' ? store.jobs.find((r) => r.jobId === id) : store.applications.find((r) => r.applicationId === id);
  const { tabs: snapTabs } = await readSnapshot(world.services, [tab]);
  const headers = snapTabs[tab].pages[0].values[0];
  const rest = { ...changes };
  if (version === 2 && tab === 'Jobs' && Object.hasOwn(rest, 'history')) {
    await applyV2HistoryCell(world, record, rest.history);
    delete rest.history;
  }
  if (Object.keys(rest).length) {
    await world.services.sheet.updateCells(Object.entries(rest).map(([header, value]) => ({ tab, row: record._row, column: headers.indexOf(header), header, value })));
  }
}
const jobFor = async (world, letter) => (await world.store()).jobs.find((j) => j.jobId === ids.job[letter]);
// The status screen as it is once no run is going on.
async function statusOf(world, view = 'summary') {
  const { tabs } = await readSnapshot(world.services);
  for (const page of tabs.Profile.pages) page.values = page.values.map((v) => (v[0] === 'lock' ? [v[0], '', ...v.slice(2)] : v));
  return statusScreen({ view, now: world.now(), binding: { profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true }, accounts: await world.services.mail.accounts(), file: await world.services.sheet.fileMetadata(), tabs }, { lockRoot: world.lockRoot, versions: world.versions }).text;
}
// What a screen says: its lines of counts, what needs the person, and what to say next.
const linesOf = (screen) => screen.split('\n').filter((line) => /^- (✓✓|✓|→|✉|!|\?|◇|○|–|Saved, not queued|Posting closed|Already applied|Same posting)/.test(line));
const needsOf = (screen) => /\| What needs you \|.*\n.*\n((?:\|.*\n)+)/.exec(screen)?.[1].trim().split('\n') ?? [];
const saysOf = (screen) => [...screen.split('What you can do next')[1].matchAll(/Say “([^”]+)”/g)].map((m) => m[1]).filter((say) => say !== 'what’s my status?');
async function agree(world, call, name) {
  const report = await call('report', { mode: 'here' });
  const status = await statusOf(world);
  const needs = await statusOf(world, 'needs');
  assert.deepEqual(linesOf(report.screen), linesOf(status), name);
  assert.deepEqual(needsOf(report.screen), needsOf(status), name);
  assert.deepEqual(saysOf(report.screen), saysOf(status), name);
  const waiting = needsOf(status).length > 0;
  assert.equal(needs.includes('Nothing needs you right now'), !waiting && !status.includes('Uncertain'), name);
  assert.equal(needs.includes('| Job | What is needed |'), waiting, name);
  assert.equal(/Estimated time/.test(report.screen), waiting, name);
  assert.equal(saysOf(status).includes('finish the rest'), waiting, name);
  for (const what of ['Posting closed', 'Already applied', 'Same posting']) assert.deepEqual(linesOf(needs).filter((line) => line.includes(what)), linesOf(status).filter((line) => line.includes(what)), name);
  return { report, status, needs, needed: needsOf(status) };
}
const count = (screen, label) => Number(new RegExp(`^- \\S+ ${label} · (\\d+)$`, 'm').exec(screen)?.[1] ?? 0);

test('a list is approved only from an offer made since its last batch and its last cancel', async () => {
  const approveAgain = async (world, call) => {
    const before = (await rowsOf(world)).length;
    const again = await call('approve', { listId: ids.list, mode: 'away' });
    assert.equal(again.ok, false);
    assert.match(again.reason, /not shown since.*`offer`/i);
    assert.equal((await rowsOf(world)).length, before);
    const { count: shown } = await offer(call);
    assert.equal(shown, 1);
    assert.equal((await call('approve', { listId: ids.list, mode: 'away' })).count, 1);
  };
  // Unticked after the offer, and ticked again after the batch.
  await inWorld(open(), async (world, call) => {
    await offer(call);
    await tick(world, 'C', false);
    const made = await call('approve', { listId: ids.list, mode: 'away' });
    assert.equal(made.count, 2, made.reason);
    await call('ready', { batchId: made.batchId });
    await tick(world, 'C', true);
    await approveAgain(world, call);
  });
  // Cancelled before the save was finished, so C has no row.
  await inWorld(open(), async (world, call) => {
    await offer(call);
    const made = await world.step('approve', { listId: ids.list, mode: 'away' });
    await world.save({ ...made, appends: made.appends.slice(0, -1) });
    await call('cancel', { batchId: made.batchId });
    await approveAgain(world, call);
  });
  // An offer older than the cancel, but newer than the batch.
  await inWorld(open((r) => { r.Jobs[2].selected = false; }), async (world, call) => {
    const batchId = await approved(call);
    await tick(world, 'C', true);
    await offer(call);
    await call('cancel', { batchId });
    await approveAgain(world, call);
  });
});

test('a job left out of an approved list needs the person on every screen', async () => {
  const twin = (letter) => jobRecord(letter, { employer: 'Employer A', employerKey: 'employer-a', url: `https://a.example.test/${letter}` });
  for (const [name, change, words, left] of [
    ['an earlier application', (r) => { r.Jobs[0].history = [past()]; }, 'Confirm earlier applications', 1],
    ['two roles picked', (r) => { r.Jobs[1] = twin('B'); }, 'Choose one role', 2],
    ['an open application', (r) => {
      r.Jobs.push(known('A', { history: [] }));
      r.Applications = [applicationRecord('A', 'submitted', { jobId: ids.make(7700) })];
      r.Profile.push({ key: `batch/${ids.batch}`, value: JSON.stringify({ listId: ids.make(7800), mode: 'away', approvedAt: NOW, count: 1, ready: true, scope: { jobs: [] } }), scope: '', source: 'tapjob', updatedAt: NOW });
    }, 'Already open at this employer', 1],
  ]) {
    await inWorld(open(change), async (world, call) => {
      await approved(call);
      const { report, status, needs, needed } = await agree(world, call, name);
      assert.deepEqual(needed, [`| ${words} · Employer A | ${left} |`], name);
      assert.equal(count(report.screen, 'Needs you'), left, name);
      assert.equal(count(status, 'Queued'), 3 - left, name);
      assert.ok(status.includes(`“apply to all” to continue with the ${3 - left} job`), name);
      assert.match(needs, new RegExp(`\\| Employer A · Example Role \\| ${words} · .*Say `), name);
      assert.equal(report.earlier.length, left, name);
    });
  }
});

test('an answer about an earlier application ends the question on every screen', async () => {
  const did = (jobId) => ({ resolutions: [{ jobId, outcome: 'applied' }] });
  const nothingLeft = async (world, call, name, line) => {
    const { report, status, needed } = await agree(world, call, name);
    assert.deepEqual([needed, report.earlier, report.questions], [[], [], []], name);
    assert.doesNotMatch(report.screen + status, /Needs you ·|flagged/, name);
    if (line) assert.match(status, line, name);
  };
  // Left out of the batch.
  await inWorld(open((r) => { r.Jobs[0].history = [past()]; }), async (world, call) => {
    await approved(call);
    const said = await call('history', did(ids.job.A));
    assert.deepEqual([said.jobs[0].ready, said.jobs[0].ask], [false, undefined]);
    const job = await jobFor(world, 'A');
    assert.deepEqual([job.selected, job.dismissed], [false, false]);
    assert.match(job.reason, /Not ticked: you said you applied to it before/);
    await nothingLeft(world, call, 'left out', /^- Already applied before · Employer A$/m);
    assert.deepEqual((await call('history', did(ids.job.A))).jobs, [], 'said again, it changes nothing');
  });
  // In the batch: stopped, or tried and known not to have gone through.
  for (const state of ['parked', 'rejected', 'failed', 'aborted']) {
    await inWorld(open(), async (world, call) => {
      await approved(call);
      const row = await rowFor(world, 'A');
      await cells(world, 'Jobs', ids.job.A, { history: JSON.stringify([past()]) });
      await cells(world, 'Applications', row.applicationId, { state, ...(state === 'parked' && { blockers: '["history"]', nextAction: 'Say whether you applied' }) });
      assert.deepEqual((await agree(world, call, state)).needed, ['| Confirm earlier applications · Employer A | 1 |'], state);
      await call('history', did(ids.job.A));
      await nothingLeft(world, call, state, /^- Already applied before · Employer A$/m);
      assert.deepEqual((await call('next', { mode: 'here' })).retry, [], state);
    });
    // Removed instead of answered.
    await inWorld(open(), async (world, call) => {
      await approved(call);
      const row = await rowFor(world, 'A');
      await cells(world, 'Jobs', ids.job.A, { history: JSON.stringify([past()]), selected: false, dismissed: true });
      await cells(world, 'Applications', row.applicationId, { state, ...(state === 'parked' && { blockers: '["history"]' }) });
      await nothingLeft(world, call, `removed, ${state}`, /^- – Skipped · 2$/m);
    });
  }
  // Another role there, still open. Once it ended, the job is back.
  await inWorld(open((r) => { r.Jobs.push(known('A')); }), async (world, call) => {
    await approved(call);
    const said = await call('history', did(ids.make(7700)));
    assert.deepEqual([said.jobs[0].ready, said.jobs[0].ask], [false, undefined]);
    assert.match(said.jobs[0].why, /Open at this employer/);
    await nothingLeft(world, call, 'another role');
    const ended = await call('history', { resolutions: [{ jobId: ids.make(7700), outcome: 'rejected' }] });
    assert.deepEqual(ended.jobs.map((job) => [job.number, job.ready]), [[1, true]]);
    assert.deepEqual([(await jobFor(world, 'A')).selected, (await offer(call)).count], [true, 1]);
  });
});

test('an answer about an earlier application clears a stopped job at once', () => inWorld(open(), async (world, call) => {
  await approved(call);
  const [a, b] = [await rowFor(world, 'A'), await rowFor(world, 'B')];
  for (const [letter, row, blockers] of [['A', a, '["history"]'], ['B', b, '["signIn","history"]']]) {
    await cells(world, 'Jobs', ids.job[letter], { history: JSON.stringify([past()]) });
    await cells(world, 'Applications', row.applicationId, { state: 'parked', blockers, nextAction: letter === 'A' ? 'Say whether you applied' : 'Sign in on their site' });
  }
  await call('history', { resolutions: ['A', 'B'].map((l) => ({ jobId: ids.job[l], outcome: 'notApplied' })) });
  assert.deepEqual([(await rowFor(world, 'A')).state, (await rowFor(world, 'A')).blockers, (await rowFor(world, 'A')).nextAction], ['queued', [], '']);
  assert.deepEqual([(await rowFor(world, 'B')).state, (await rowFor(world, 'B')).blockers, (await rowFor(world, 'B')).nextAction], ['parked', ['signIn'], 'Sign in on their site']);
  assert.deepEqual((await agree(world, call, 'cleared')).needed, ['| Sign in · Employer B | 1 |']);
  assert.equal((await call('next', { mode: 'away' })).job.jobId, ids.job.A);
}));

test('a job stopped for another role at its employer is ready once that role is unticked', () => inWorld(open((r) => {
  r.Jobs[1] = jobRecord('B', { employer: 'Employer A', employerKey: 'employer-a', url: 'https://a.example.test/B', selected: false });
}), async (world, call) => {
  await approved(call);
  const { applicationId } = await rowFor(world, 'A');
  for (const [blockers, after] of [[['historyRule'], 'Answered, ready to continue'], [['signIn', 'historyRule'], 'Sign in']]) {
    await cells(world, 'Applications', applicationId, { state: 'parked', blockers: JSON.stringify(blockers), nextAction: 'Prior history or another application rules this one out.' });
    await tick(world, 'B', true);
    assert.ok((await agree(world, call, 'picked')).needed.includes('| Choose one role · Employer A | 2 |'));
    await tick(world, 'B', false);
    const { needed, report, needs } = await agree(world, call, 'unticked');
    assert.deepEqual([needed, report.earlier], [[`| ${after} · Employer A | 1 |`], []]);
    if (blockers.length === 1) assert.match(needs, /\| Answered, ready to continue \|/);
    assert.doesNotMatch(needs, /rules this one out/);
  }
  // Stopped by what its site says, which no record here can settle.
  await cells(world, 'Applications', applicationId, { blockers: '["history"]', nextAction: 'The site says you applied before' });
  await cells(world, 'Jobs', ids.job.C, { history: JSON.stringify([past()]) });
  await call('history', { resolutions: [{ jobId: ids.job.C, outcome: 'notApplied' }] });
  assert.equal((await rowFor(world, 'A')).state, 'parked');
  const { needed, needs } = await agree(world, call, 'the site');
  assert.deepEqual(needed, ['| Confirm earlier applications · Employer A | 1 |']);
  assert.match(needs, /The site says you applied before/);
}));

const jobState = async (world, letter) => {
  const store = await world.store();
  return stateOf(store, store.jobs.find((j) => j.jobId === ids.job[letter]), { now: world.now(), here: () => true });
};
// Two roles at Employer A, the second not picked, and the first approved.
const twoRoles = open((r) => {
  r.Jobs[1] = jobRecord('B', { employer: 'Employer A', employerKey: 'employer-a', url: 'https://a.example.test/B', selected: false });
});
const said = (call, letter, outcome = 'notApplied') => call('history', { resolutions: [{ jobId: ids.job[letter], outcome }] });
const nextJobs = async (call, modes = ['away', 'here']) => {
  const seen = [];
  for (const mode of modes) seen.push((await call('next', { mode })).job?.jobId);
  return seen;
};

test('a job whose own site says they applied goes out only after they say that they did not, about that job', async () => {
  for (const blocker of ['history', ['signIn', 'history']]) {
    await inWorld(twoRoles, async (world, call) => {
      await approved(call);
      const { applicationId } = await rowFor(world, 'A');
      await tick(world, 'C', false);
      await call('park', { applicationIds: [applicationId], blocker, nextAction: 'The site says you applied before' });
      await cells(world, 'Jobs', ids.job.B, { history: JSON.stringify([past()]) });
      const stays = async (name) => {
        const row = await rowFor(world, 'A');
        assert.deepEqual([row.state, row.blockers.includes('history')], ['parked', true], name);
        assert.deepEqual(await nextJobs(call), [undefined, undefined], name);
        const { report } = await agree(world, call, name);
        assert.ok(report.earlier[0].ask.some((one) => one.jobId === ids.job.A), `${name}: asked about the job itself`);
      };
      await stays('stopped');
      assert.ok(!(await said(call, 'B')).jobs.some((job) => job.ready), 'about another role');
      await stays('another role settled');
      // Another step writes over the words, and the reason stays.
      await call('park', { applicationIds: [applicationId], blocker: 'signIn', nextAction: 'Sign in on their site' });
      await stays('parked again');
      const answered = await said(call, 'A');
      assert.deepEqual(answered.jobs.map((job) => [job.jobId, job.ready]), [[ids.job.A, true]]);
      assert.deepEqual([(await rowFor(world, 'A')).state, (await rowFor(world, 'A')).blockers], ['parked', ['signIn']]);
      assert.deepEqual((await agree(world, call, 'answered')).needed, ['| Sign in · Employer A | 1 |']);
    });
  }
  // With nothing else to wait for, it goes out at once.
  await inWorld(twoRoles, async (world, call) => {
    await approved(call);
    await tick(world, 'C', false);
    await call('park', { applicationIds: [(await rowFor(world, 'A')).applicationId], blocker: 'history', nextAction: 'The site says you applied before' });
    assert.match((await agree(world, call, 'the site')).needs, /The site says you applied before\. You may have applied to this before/);
    await said(call, 'A');
    assert.deepEqual(await nextJobs(call, ['away']), [ids.job.A]);
  });
  // They did apply: it is over, and on record.
  await inWorld(twoRoles, async (world, call) => {
    await approved(call);
    await tick(world, 'C', false);
    await call('park', { applicationIds: [(await rowFor(world, 'A')).applicationId], blocker: 'history', nextAction: 'The site says you applied before' });
    await said(call, 'A', 'applied');
    assert.deepEqual((await jobFor(world, 'A')).history.map((h) => [h.outcome, h.confidence]), [['applied', 'confirmed']]);
    assert.deepEqual((await agree(world, call, 'they did')).needed, []);
    assert.deepEqual(await nextJobs(call), [undefined, undefined]);
  });
});

test('what they said about a job counts once nobody goes on with it, and what still stops it is on record', () => inWorld(twoRoles, async (world, call) => {
  await approved(call);
  await tick(world, 'C', false);
  const { applicationId } = await rowFor(world, 'A');
  await call('park', { applicationIds: [applicationId], blocker: 'history', nextAction: 'The site says you applied before' });
  await tick(world, 'B', true);
  await said(call, 'A');
  assert.deepEqual((await rowFor(world, 'A')).blockers, ['historyRule'], 'another role is picked');
  assert.deepEqual(await nextJobs(call), [undefined, undefined]);
  await tick(world, 'B', false);
  assert.deepEqual(await nextJobs(call, ['away']), [ids.job.A]);
  await call('park', { applicationIds: [applicationId], blocker: 'history', nextAction: 'The site says you applied before' });
  await tick(world, 'A', false);
  await said(call, 'A');
  assert.deepEqual([(await rowFor(world, 'A')).state, (await rowFor(world, 'A')).blockers], ['queued', []]);
}));

test('a stop by our own rules stays while either of them holds', () => inWorld(twoRoles, async (world, call) => {
  await approved(call);
  await tick(world, 'C', false);
  const { applicationId } = await rowFor(world, 'A');
  const { value } = (await world.store()).profileRows.find((row) => row.key === 'historyCoverage');
  const covered = (is) => cells(world, 'Profile', 'historyCoverage', { value: is ? value : JSON.stringify({ confirmed: false, gaps: ['mail'] }) });
  const stop = (blockers, more) => cells(world, 'Applications', applicationId, { state: 'parked', blockers: JSON.stringify(blockers), nextAction: 'Stopped', ...more });
  const stays = async (name) => {
    assert.deepEqual(await nextJobs(call), [undefined, undefined], name);
    assert.equal((await rowFor(world, 'A')).state, 'parked', name);
    const report = await call('report');
    assert.equal(new Set((await jobState(world, 'A')).needs).size, (await jobState(world, 'A')).needs.length, name);
    assert.ok(report.earlier.some((job) => job.applicationId === applicationId), name);
    return report;
  };
  for (const blockers of [['historyRule'], ['historyCoverage'], ['historyRule', 'historyCoverage']]) {
    await stop(blockers);
    // Another role is picked, then only the coverage is open, then only the role.
    await tick(world, 'B', true);
    const { screen } = await stays(`${blockers}: another role`);
    assert.match(screen, /\| Choose one role · Employer A \| 2 \|/);
    assert.deepEqual((await jobState(world, 'A')).needs, ['Choose one role']);
    await covered(false);
    await tick(world, 'B', false);
    await stays(`${blockers}: coverage open`);
    await tick(world, 'B', true);
    await covered(true);
    await stays(`${blockers}: another role again`);
    await tick(world, 'B', false);
    await call('next', { mode: 'away' });
    assert.deepEqual([(await rowFor(world, 'A')).state, (await rowFor(world, 'A')).blockers], ['queued', []], `${blockers}: over`);
  }
  // Their answer does not make it ready while the coverage is open.
  await stop(['history'], { nextAction: 'The site says you applied before' });
  await covered(false);
  const [answered] = (await said(call, 'A')).jobs;
  assert.deepEqual([answered.ready, answered.why], [false, 'Confirm your earlier applications first']);
  assert.deepEqual([(await rowFor(world, 'A')).blockers, (await rowFor(world, 'A')).nextAction], [['historyCoverage'], 'Confirm your earlier applications first']);
  await covered(true);
  await call('next', { mode: 'away' });
  assert.equal((await rowFor(world, 'A')).state, 'queued');
}));

test('the same posting on another record waits for the same answer', () => inWorld(open((r) => {
  r.Jobs[1] = jobRecord('B', { url: 'https://b.example.test/job', aliases: [r.Jobs[0].url], employer: 'Agency', selected: false });
}), async (world, call) => {
  await approved(call);
  await call('park', { applicationIds: [(await rowFor(world, 'A')).applicationId], blocker: 'history', nextAction: 'The site says you applied before' });
  await tick(world, 'A', false);
  await tick(world, 'B', true);
  const { left } = await offer(call);
  assert.deepEqual(left.map((job) => [job.number, job.ask.map((one) => one.jobId)]), [[2, [ids.job.A]]]);
  await said(call, 'A');
  assert.deepEqual((await offer(call)).count, 1);
}));

test('our own stop goes as soon as it no longer applies, whatever happened since', () => inWorld(twoRoles, async (world, call) => {
  await approved(call);
  await tick(world, 'C', false);
  const { applicationId } = await rowFor(world, 'A');
  const stop = (blockers) => cells(world, 'Applications', applicationId, { state: 'parked', blockers: JSON.stringify(blockers), nextAction: 'Prior history or another application rules this one out.', updatedAt: '2026-12-20T09:00:00Z' });
  await tick(world, 'B', true);
  await stop(['historyRule']);
  assert.deepEqual(await nextJobs(call), [undefined, undefined], 'while it applies');
  await call('park', { applicationIds: [applicationId], blocker: 'signIn', nextAction: 'Sign in on their site' });
  assert.deepEqual((await rowFor(world, 'A')).blockers, ['signIn', 'historyRule']);
  await tick(world, 'B', false);
  const { needed, report } = await agree(world, call, 'over');
  assert.deepEqual([needed, report.earlier], [['| Sign in · Employer A | 1 |'], []]);
  await call('next', { mode: 'away' });
  assert.deepEqual([(await rowFor(world, 'A')).blockers, (await rowFor(world, 'A')).nextAction], [['signIn'], 'Sign in on their site']);
  // Alone, it goes on in either mode.
  await stop(['historyRule']);
  assert.deepEqual(await nextJobs(call, ['away']), [ids.job.A]);
  await call('park', { applicationIds: [applicationId], blocker: 'signIn', nextAction: 'Sign in on their site' });
  assert.deepEqual((await agree(world, call, 'after')).report.earlier, []);
}));

test('a job stopped for unconfirmed history goes on once it is confirmed, and one its site knows never does by that', () => inWorld(twoRoles, async (world, call) => {
  await approved(call);
  await tick(world, 'C', false);
  const { applicationId } = await rowFor(world, 'A');
  const { value } = (await world.store()).profileRows.find((row) => row.key === 'historyCoverage');
  const covered = (is) => cells(world, 'Profile', 'historyCoverage', { value: is ? value : JSON.stringify({ confirmed: false, gaps: ['mail'] }) });
  const prepared = async () => {
    const store = await world.store();
    const { file, tabs } = await readSnapshot(world.services, TAB_NAMES);
    const { changes } = prepare({
      store, now: world.now(), binding: world.binding, runId: ids.run, accounts: [store.profile.mailbox], file, tabs, applicationId, channel: 'web', mode: 'away', jurisdiction: 'US', round: 1,
      posting: { title: 'Example Role', url: 'https://a.example.test/job', open: true },
      form: { url: 'https://a.example.test/job', fields: [], allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false },
      files: { resume: { path: '/tmp/resume.pdf', digest: store.profile.resumeDigest } },
    });
    await cells(world, 'Applications', applicationId, { state: changes.state, blockers: JSON.stringify(changes.blockers), nextAction: changes.nextAction });
    return changes.blockers;
  };
  await covered(false);
  assert.deepEqual(await prepared(), ['historyCoverage']);
  assert.match((await call('report')).screen, /\| Confirm earlier applications · Employer A \| 1 \|/);
  await covered(true);
  const { needed, report } = await agree(world, call, 'confirmed');
  assert.deepEqual([needed, report.earlier], [['| Answered, ready to continue · Employer A | 1 |'], []]);
  assert.deepEqual(await nextJobs(call, ['away']), [ids.job.A]);
  await tick(world, 'B', true);
  assert.deepEqual(await prepared(), ['historyRule']);
  await tick(world, 'B', false);
  // Preparing it anew does not forget what its site said.
  await call('park', { applicationIds: [applicationId], blocker: 'history', nextAction: 'The site says you applied before' });
  assert.deepEqual(await prepared(), ['history']);
  assert.equal((await jobState(world, 'A')).next.match(/You may have applied/g).length, 1, 'said once');
  await covered(false);
  await covered(true);
  assert.deepEqual(await nextJobs(call), [undefined, undefined]);
}));

test('only the current attempt is parked as closed, for that alone, and it waits as it was', () => inWorld(open(), async (world, call) => {
  await approved(call);
  const row = await rowFor(world, 'A');
  const shut = (extra) => call('park', { applicationIds: [row.applicationId], blocker: 'closed', nextAction: 'Closed', ...extra });
  for (const blocker of [['closed', 'signIn'], ['closed', 'closed']]) assert.match((await shut({ blocker })).reason, /`closed` goes alone/);
  // A retry followed it.
  await world.services.sheet.appendRecords('Applications', [applicationRecord('A', 'queued', { applicationId: ids.make(7900), batchId: row.batchId, evidence: [{ at: NOW, kind: 'retryOf', applicationId: row.applicationId, detail: 'Follows it' }], updatedAt: world.now() })]);
  assert.match((await shut()).reason, /not the current attempt/);
  assert.equal((await jobFor(world, 'A')).verification, 'verified');
  const before = await world.row(ids.make(7900));
  assert.equal((await shut({ applicationIds: [ids.make(7900)] })).ok, true);
  assert.deepEqual([(await jobFor(world, 'A')).verification, await world.row(ids.make(7900))], ['closed', before]);
  assert.equal((await call('next', { mode: 'away' })).job.jobId, ids.job.B);
}));

test('one posting listed twice is offered once', () => inWorld(open((r) => {
  r.Jobs[1] = jobRecord('B', { url: 'https://b.example.test/job', aliases: [r.Jobs[0].url], employer: 'Agency' });
}), async (world, call) => {
  const { count: shown, left } = await offer(call);
  assert.deepEqual([shown, numbers(left)], [2, [2]]);
  assert.match(left[0].why, /same posting as number 1/i);
  await approved(call);
  const { needed, status } = await agree(world, call, 'twice');
  assert.deepEqual(needed, []);
  assert.match(status, /^- Same posting listed twice · Agency$/m);
  assert.equal((await offer(call)).ok, false, 'also while the other one waits');
  // Without the first one, the second is the one.
  await tick(world, 'A', false);
  assert.equal((await offer(call)).count, 1);
}));

test('report, status and what needs the person agree through every state of a list', () => inWorld((r) => {
  open()(r);
  const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  r.Answers = [question('startDate')];
  r.Jobs = letters.map((l) => jobRecord(l, { url: `https://${l.toLowerCase()}.example.test/job` }));
  r.Jobs[6].history = [past()];
  r.Jobs[7].selected = false;
}, async (world, call) => {
  const row = async (letter) => (await rowFor(world, letter)).applicationId;
  const set = async (letter, changes) => cells(world, 'Applications', await row(letter), changes);
  const labels = async (name, expected, needed) => {
    const seen = await agree(world, call, name);
    assert.deepEqual(Object.fromEntries(Object.keys(expected).map((label) => [label, count(seen.status, label)])), expected, name);
    assert.deepEqual(seen.needed, needed, name);
    return seen;
  };
  const history = '| Confirm earlier applications · Employer G | 1 |';
  await offer(call);
  assert.equal(count(await statusOf(world), 'Queued'), 6, 'offered');
  const made = await call('approve', { listId: ids.list, mode: 'away' });
  await labels('approved', { Queued: 6, 'Needs you': 1 }, [history]);
  await call('ready', { batchId: made.batchId });
  await labels('ready', { Queued: 6, 'Needs you': 1 }, [history]);

  await set('A', { state: 'prepared' });
  await labels('prepared', { Prepared: 1, Queued: 5, 'Needs you': 1 }, [history]);
  await set('A', { nextAction: 'Solve the challenge and send it' });
  await labels('to send', { Prepared: 1, Queued: 5 }, ['| CAPTCHA · Employer A | 1 |', history]);
  const [, sent] = [await set('A', { nextAction: '' }), applicationRecord('A', 'submitted')];
  await set('A', { ...Object.fromEntries(['attemptId', 'runId', 'channel', 'destination', 'proofDevice', 'attemptedAt'].map((key) => [key, sent[key]])), state: 'submitted', evidence: JSON.stringify(sent.evidence) });
  await labels('submitted', { Submitted: 1, Queued: 5 }, [history]);

  await call('park', { applicationIds: [await row('B')], blocker: 'question', nextAction: 'Answer', answerIds: [ids.answerStart] });
  await labels('asked', { 'Needs you': 2, Queued: 4 }, ['| Question: When can you start? · Employer B | 1 |', history]);
  await call('answer', { answerId: ids.answerStart, value: 'Monday' });
  await labels('answered', { 'Needs you': 2 }, ['| Answered, ready to continue · Employer B | 1 |', history]);
  for (const blocker of ['signIn', 'registration', 'terms', 'captcha', 'consent', 'siteBlock', 'mailLimit', 'capability']) {
    await set('C', { state: 'parked', blockers: JSON.stringify([blocker]), nextAction: 'Go on' });
    await labels(blocker, { 'Needs you': 3, Queued: 3 }, needsOf(await statusOf(world)));
  }
  for (const [state, words] of [['rejected', 'Ready to try again'], ['failed', 'Ready to try again']]) {
    await set('D', { state, blockers: '[]', nextAction: '', attemptId: ids.make(7901), runId: ids.run, proofDevice: ids.device });
    claim(world.root, await row('D'), { applicationId: await row('D'), attemptId: ids.make(7901), runId: ids.run, deviceId: ids.device });
    const { needed } = await agree(world, call, state);
    assert.ok(needed.includes(`| ${words} · Employer D | 1 |`), `${state}: ${needed}`);
  }
  await set('D', { proofDevice: ids.otherDevice });
  assert.ok((await agree(world, call, 'elsewhere')).needed.includes('| Apply by hand, then say so · Employer D | 1 |'));
  await set('E', { state: 'uncertain', attemptId: ids.make(7902), runId: ids.run, proofDevice: ids.device, attemptedAt: world.now() });
  await labels('uncertain', { Uncertain: 1, Submitted: 1, Queued: 1 }, needsOf(await statusOf(world)));

  await call('park', { applicationIds: [await row('F')], blocker: 'closed', nextAction: 'Closed' });
  const { status } = await labels('closed', { Skipped: 1, Queued: 0 }, needsOf(await statusOf(world)));
  assert.match(status, /^- Posting closed before applying · Employer F$/m);
  assert.doesNotMatch(status, /apply to all/);
  await call('history', { resolutions: [{ jobId: ids.job.G, outcome: 'applied' }] });
  await labels('already applied', { Skipped: 2, 'Needs you': 3 }, needsOf(await statusOf(world)));
  await cells(world, 'Jobs', ids.job.H, { selected: true });
  await labels('ticked later', { Queued: 1 }, needsOf(await statusOf(world)));
  await cells(world, 'Jobs', ids.job.D, { selected: false, dismissed: true });
  await labels('removed', { Skipped: 3, 'Needs you': 2 }, needsOf(await statusOf(world)));
  await call('cancel', { batchId: made.batchId });
  await labels('cancelled', { Skipped: 5, 'Needs you': 0, Submitted: 1, Uncertain: 1, Queued: 1 }, []);
}));
test('openList refusal names gaps and sets finish: historyCheck when only the mail gap is open', () => inWorld(open((r) => {
  const row = r.Profile.find((p) => p.key === 'historyCoverage');
  row.value = JSON.stringify({ confirmed: true, confirmedNoPriorHistory: false, sources: [], from: '', to: '', gaps: ['Sent mail and receipts not fully checked'], undated: [] });
}), async (_world, call) => {
  const refusedOffer = await offer(call);
  assert.equal(refusedOffer.ok, false);
  assert.match(refusedOffer.reason, /Your earlier applications are not confirmed yet/);
  assert.match(refusedOffer.reason, /Sent mail and receipts not fully checked/);
  assert.match(refusedOffer.reason, /tapjob-find/);
  assert.deepEqual(refusedOffer.gaps, ['Sent mail and receipts not fully checked']);
  assert.equal(refusedOffer.finish, 'historyCheck');

  const refusedApprove = await call('approve', { listId: ids.list, mode: 'away' });
  assert.equal(refusedApprove.ok, false);
  assert.deepEqual(refusedApprove.gaps, ['Sent mail and receipts not fully checked']);
  assert.equal(refusedApprove.finish, 'historyCheck');
}));

test('openList refusal names non-mail gaps without setting finish: historyCheck', () => inWorld(open((r) => {
  const row = r.Profile.find((p) => p.key === 'historyCoverage');
  row.value = JSON.stringify({ confirmed: true, confirmedNoPriorHistory: false, sources: ['old log'], from: '', to: '', gaps: ['Not read: old log'], undated: [] });
}), async (_world, call) => {
  const refusedOffer = await offer(call);
  assert.equal(refusedOffer.ok, false);
  assert.match(refusedOffer.reason, /Your earlier applications are not confirmed yet/);
  assert.match(refusedOffer.reason, /Not read: old log/);
  assert.deepEqual(refusedOffer.gaps, ['Not read: old log']);
  assert.equal(refusedOffer.finish, undefined);
}));
});
