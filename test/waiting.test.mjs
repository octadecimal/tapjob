// Waiting for the person: a form handed to them, a late reply, a short stop
// and what the next run hands out first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ids, jobRecord } from '../skills/shared/fixtures/records.mjs';
import { createWorld, startRun, stopRun, reconcileRun, pageOf } from '../skills/tapjob-apply/submit/practice/world.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import * as track from '../skills/tapjob-track/lib/reconcile.mjs';

const manifest = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
const app = manifest.applicationId;
const SENT = { kind: 'nativeSuccess', acknowledgement: 'We received your application.' };

async function inWorld(change, body) {
  const world = createWorld({ steps: { ...batch, ...track }, change });
  try {
    await startRun(world, ids.run);
    const call = async (name, extra) => {
      const result = await world.step(name, extra);
      await world.save(result);
      return result;
    };
    await body(world, call);
  } finally {
    world.cleanup();
  }
}
const minutes = (world, n) => world.later(n / 60);
async function handOver(world, call) {
  const common = { manifest, transport: world.transport };
  await call('begin', common);
  await call('record', common);
  assert.equal((await call('dispatch', { ...common, action: 'handoff', page: pageOf(manifest, { captcha: true }) })).act, 'handoff');
  return common;
}
const takeOver = (world) => startRun(world, ids.otherRun, { takeover: { runId: ids.run, personConfirmedStopped: true } });

test('a reply to a handed over form is recorded however late it comes', async () => {
  for (const wait of [1, 10, 14, 16, 40]) {
    await inWorld(undefined, async (world, call) => {
      const common = await handOver(world, call);
      minutes(world, wait);
      const late = wait > 15;
      if (late) {
        // Only the result: this run may not go on or look alive again.
        for (const [name, extra] of [['heartbeat', {}], ['begin', common], ['record', common], ['next', { mode: 'here' }]]) assert.equal((await world.step(name, extra)).ok, false, `${wait}: ${name}`);
      }
      const { profile: { lock: before } } = await world.store();
      const done = await call('finish', { applicationId: app, outcome: SENT });
      assert.deepEqual([done.ok, done.state, done.late], [true, 'submitted', late || undefined], `${wait}: ${done.reason}`);
      const { profile: { lock } } = await world.store();
      assert.equal(lock.heartbeat === before.heartbeat, late, `${wait}: a late result does not refresh the lock`);
      const closed = await call('close', { applicationId: app });
      assert.equal(closed.ok, true, `${wait}: ${closed.reason}`);
      assert.equal((await world.step('next', { mode: 'here' })).ok, !late, `${wait}`);
      assert.equal((await stopRun(world)).ok, true, `${wait}: it can end itself`);
      assert.equal((await startRun(world, ids.otherRun)).ok, true, `${wait}: nobody has to clear a lock`);
      assert.equal((await world.row(app)).state, 'submitted');
    });
  }
});

test('after a take-over the old run records nothing, and the attempt is uncertain', () => inWorld(undefined, async (world, call) => {
  await handOver(world, call);
  minutes(world, 40);
  assert.equal((await takeOver(world)).ok, true);
  world.runId = ids.run;
  for (const [name, extra] of [['finish', { applicationId: app, outcome: SENT }], ['stop', {}]]) {
    const refused = await world.step(name, extra);
    assert.deepEqual([refused.ok, refused.updates], [false, undefined], name);
    assert.match(refused.reason, /does not hold the lock/);
  }
}));

test('a handed over form nobody answered about is uncertain, never repeated', () => inWorld(undefined, async (world, call) => {
  await handOver(world, call);
  minutes(world, 40);
  await takeOver(world);
  assert.equal((await reconcileRun(world)).ok, true);
  assert.equal((await world.row(app)).state, 'uncertain');
  assert.equal((await world.step('planRetry', { applicationId: app, manifest })).ok, false);
}));

test('a quiet run whose Sheet lock another run holds cannot finish', () => inWorld(undefined, async (world, call) => {
  await handOver(world, call);
  minutes(world, 40);
  const { services } = world;
  const store = await world.store();
  const lock = store.profileRows.find((row) => row.key === 'lock');
  await services.sheet.updateCells([{ tab: 'Profile', row: lock._row, column: 1, value: JSON.stringify({ ...store.profile.lock, run: ids.otherRun }) }]);
  assert.equal((await world.step('finish', { applicationId: app, outcome: SENT })).ok, false);
}));

// Three approved jobs on three sites.
const open = (more) => (r) => {
  r.Applications = [];
  r.Answers = [];
  r.Profile = r.Profile.filter((p) => !p.key.startsWith('batch/'));
  r.Jobs = ['A', 'B', 'C'].map((l) => jobRecord(l, { url: `https://${l.toLowerCase()}.example.test/job` }));
  more?.(r);
};
const rowFor = async (world, letter) => (await world.store()).applications.find((r) => r.jobId === ids.job[letter]);
async function approved(world, call) {
  await call('offer', { listId: ids.list });
  const { batchId } = await call('approve', { listId: ids.list, mode: 'here' });
  assert.equal((await call('ready', { batchId })).ready, true);
}
async function parkAll(world, call, blocker, letters = ['A', 'B', 'C']) {
  for (const letter of letters) assert.equal((await call('park', { applicationIds: [(await rowFor(world, letter)).applicationId], blocker, nextAction: 'Needs you' })).ok, true);
}
let run = 5000;
async function another(world, wait = 1) {
  assert.equal((await stopRun(world)).ok, true);
  minutes(world, wait);
  run += 1;
  const last = world.runId;
  assert.equal((await startRun(world, ids.make(run))).ok, true);
  return last;
}

test('after a short stop the job they helped with comes first, and earlier ones do not come back', () => inWorld(open(), async (world, call) => {
  await approved(world, call);
  await parkAll(world, call, 'signIn');
  await another(world);
  // A was tried and is still stuck. B needs a sign-in, which means a wait.
  const a = await call('next', { mode: 'here' });
  assert.equal(a.job.jobId, ids.job.A);
  await parkAll(world, call, 'signIn', ['A']);
  minutes(world, 2);
  const b = await call('next', { mode: 'here' });
  assert.equal(b.job.jobId, ids.job.B);
  const last = await another(world);
  const asked = { mode: 'here', continues: last, applicationId: b.job.applicationId };
  assert.ok((await call('next', asked)).waitSeconds > 0, 'its site was just visited, and no other job takes its place');
  minutes(world, 1);
  const back = await call('next', asked);
  assert.equal(back.job.jobId, ids.job.B, 'the one just answered');
  minutes(world, 2);
  assert.equal((await call('next', { mode: 'here' })).job.jobId, ids.job.C, 'not A again');
  minutes(world, 2);
  assert.equal((await call('next', { mode: 'here' })).done, true);
  // A new sitting looks at everything again.
  await another(world);
  assert.equal((await call('next', { mode: 'here' })).job.jobId, ids.job.A);
}));

test('a question just answered brings its job first, and an unknown job changes nothing', () => inWorld(open((r) => {
  r.Answers = [{ answerId: ids.answerStart, question: 'When can you start?', choices: [], scope: { field: 'startDate', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' }, value: '', source: '', ownWording: false, answeredAt: null }];
}), async (world, call) => {
  await approved(world, call);
  await parkAll(world, call, 'signIn', ['A', 'B']);
  assert.equal((await call('park', { applicationIds: [(await rowFor(world, 'C')).applicationId], blocker: 'question', nextAction: 'Answer', answerIds: [ids.answerStart] })).ok, true);
  await another(world);
  assert.equal((await call('answer', { answerId: ids.answerStart, value: 'In two weeks' })).ok, true);
  assert.equal((await call('next', { mode: 'here', answerId: ids.answerStart })).job.jobId, ids.job.C);
  minutes(world, 2);
  const other = await call('next', { mode: 'here', applicationId: ids.make(999) });
  assert.deepEqual([other.job.jobId, other.notDue], [ids.job.A, ids.make(999)]);
}));

test('a blocked site stays blocked for a day in every run, or until they ask to try it', () => inWorld(open(), async (world, call) => {
  await approved(world, call);
  await call('block', { site: 'https://a.example.test/job' });
  const handed = async (extra) => {
    const seen = [];
    for (let i = 0; i < 4; i += 1) {
      const due = await call('next', { mode: 'away', ...extra });
      if (due.done) break;
      seen.push(due.job.jobId);
      await call('park', { applicationIds: [due.job.applicationId], blocker: 'signIn', nextAction: 'Needs you' });
      minutes(world, 2);
    }
    return seen;
  };
  assert.deepEqual(await handed(), [ids.job.B, ids.job.C]);
  await another(world, 60);
  assert.deepEqual(await handed(), []);
  assert.deepEqual((await rowFor(world, 'A')).blockers, ['siteBlock']);
  assert.deepEqual(await handed({ retrySite: 'a.example.test' }), [ids.job.A], 'the person asked');

  await call('block', { site: 'c.example.test' });
  await call('park', { applicationIds: [(await rowFor(world, 'C')).applicationId], blocker: 'siteBlock', nextAction: 'Later' });
  await another(world, 23 * 60);
  await call('next', { mode: 'away' });
  assert.ok((await rowFor(world, 'C')).blockers.includes('siteBlock'), 'after 23 hours');
  await another(world, 2 * 60);
  await call('next', { mode: 'away' });
  assert.ok(!(await rowFor(world, 'C')).blockers.includes('siteBlock'), 'after a day');
}));

test('an email limit lifts on the next day where the person is, not with the next run', () => inWorld(open(), async (world, call) => {
  await approved(world, call);
  await parkAll(world, call, 'mailLimit');
  await another(world, 60);
  assert.equal((await call('next', { mode: 'away' })).done, true);
  assert.deepEqual((await rowFor(world, 'A')).blockers, ['mailLimit']);
  // 22:30 UTC is the afternoon. Midnight there comes within ten hours.
  await another(world, 10 * 60);
  assert.equal((await call('next', { mode: 'away' })).job.jobId, ids.job.A);
}));

test('begin keeps off a site another run was blocked on', () => inWorld(undefined, async (world, call) => {
  await call('block', { site: 'jobs.example.test' });
  await another(world, 30);
  const refused = await call('begin', { manifest, transport: world.transport });
  assert.deepEqual([refused.ok, refused.parked], [false, true]);
  assert.deepEqual((await world.row(app)).blockers, ['siteBlock']);
}));

test('a prepared form that waits for its challenge is listed under what needs the person', () => inWorld((r) => {
  Object.assign(r.Applications.find((a) => a.applicationId === app), { nextAction: 'Solve the challenge and send it' });
}, async (world, call) => {
  const shown = await call('report', { mode: 'here' });
  assert.match(shown.screen, /CAPTCHA.*Employer H/);
  assert.ok(shown.handoffs.some((h) => h.applicationId === app && h.steps.includes('captcha')));
  assert.match(shown.screen, /finish the rest/);
  // Once it is claimed, the note is gone.
  await handOver(world, call);
  assert.equal((await world.row(app)).nextAction, '');
  assert.equal(existsSync(join(world.root, 'proof', app, 'claim')), true);
}));
