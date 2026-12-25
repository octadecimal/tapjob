// Waiting for the person: a form handed to them, a late reply, a short stop
// and what the next run hands out first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ids, jobRecord } from '../skills/shared/fixtures/records.mjs';
import { localLockHolder, localLockState, releaseLocalLock, renewLocalLock, takeOverLocalLock } from '../skills/shared/lib/local-lock.mjs';
import { readSnapshot } from '../skills/shared/practice/services.mjs';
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

// One step until its answer is saved. A quiet run first saves that it is back.
async function untilDone(world, name, extra) {
  const first = await world.step(name, extra);
  if (!first.again) return { ...first, first };
  assert.deepEqual([first.ok, first.updates.every((u) => u.tab === 'Profile')], [false, true], `${name}: only the lock is saved first`);
  await world.save(first);
  return { ...(await world.step(name, extra)), first };
}
const claimFiles = (world) => ['begun', 'decision', 'outcome', 'closed'].filter((name) => existsSync(join(world.root, 'proof', app, 'claim', `${name}.json`)));
const confirmation = (world) => existsSync(join(world.root, 'proof', app, 'confirmation.txt'));
const cells = async (world) => JSON.stringify((await readSnapshot(world.services)).tabs);

test('a reply to a handed over form is recorded however late it comes', async () => {
  for (const wait of [1, 10, 14, 16, 40]) {
    await inWorld(undefined, async (world, call) => {
      const common = await handOver(world, call);
      minutes(world, wait);
      const late = wait > 15;
      const others = [['heartbeat', {}], ['begin', common], ['record', common], ['dispatch', { ...common, action: 'handoff', page: pageOf(manifest, { captcha: true }) }], ['next', { mode: 'here' }]];
      const refusesOthers = async () => {
        for (const [name, extra] of others) assert.equal((await world.step(name, extra)).ok, false, `${wait}: ${name}`);
      };
      if (late) await refusesOthers();
      const done = await untilDone(world, 'finish', { applicationId: app, outcome: SENT });
      assert.deepEqual([done.ok, done.state, done.late, Boolean(done.first.again)], [true, 'submitted', late || undefined, late], `${wait}: ${done.reason}`);
      await world.save(done);
      const closed = await call('close', { applicationId: app });
      assert.equal(closed.ok, true, `${wait}: ${closed.reason}`);
      // Being back is only for ending: this run applies to nothing more.
      if (late) await refusesOthers();
      assert.equal((await world.step('next', { mode: 'here' })).ok, !late, `${wait}`);
      assert.equal((await stopRun(world)).ok, true, `${wait}: it can end itself`);
      assert.equal((await startRun(world, ids.otherRun)).ok, true, `${wait}: nobody has to clear a lock`);
      assert.equal((await world.row(app)).state, 'submitted');
    });
  }
});

test('after a take-over the old run writes nothing anywhere, before and after the new one reconciled', async () => {
  for (const reconciledFirst of [false, true]) {
    for (const [name, extra, granted] of [['finish', { applicationId: app, outcome: SENT }, true], ['abort', { applicationId: app, reason: 'gave up' }, false], ['close', { applicationId: app }, true], ['stop', {}, true]]) {
      await inWorld(undefined, async (world, call) => {
        const said = `${name}, reconciled ${reconciledFirst}`;
        if (granted) await handOver(world, call);
        else {
          await call('begin', { manifest, transport: world.transport });
          await call('record', { manifest, transport: world.transport });
        }
        minutes(world, 40);
        assert.equal((await takeOver(world)).ok, true);
        if (reconciledFirst) assert.equal((await reconcileRun(world)).confirmed.ok, true, said);
        const [files, sheet] = [claimFiles(world), await cells(world)];
        world.runId = ids.run;
        const refused = await world.step(name, extra);
        assert.deepEqual([refused.ok, refused.updates, refused.again], [false, undefined, undefined], said);
        if (name !== 'close') assert.match(refused.reason, /does not hold the lock/, said);
        if (name === 'finish') assert.match(refused.reason, /Tell the person what you saw/, said);
        // Nor when the Sheet cannot be checked at all.
        assert.equal((await world.step(name, { ...extra, accounts: ['other@example.test'] })).ok, false, said);
        assert.equal((await world.step(name, { ...extra, tabs: { Profile: {} } })).ok, false, said);
        assert.deepEqual([claimFiles(world), confirmation(world), await cells(world)], [files, false, sheet], said);
        // The new run settles it as uncertain, and can go on doing so.
        world.runId = ids.otherRun;
        assert.equal((await reconcileRun(world)).confirmed.ok, true, said);
        assert.equal((await world.row(app)).state, 'uncertain', said);
      });
    }
  }
});

test('a take-over at any point of a late step leaves the new run its lock and its rows', async () => {
  // The points: before the step, after its first answer, after that was saved.
  // From then on this run is active again, so nobody can take over.
  const lost = async (world, name, extra) => {
    world.runId = ids.run;
    const before = await cells(world);
    const refused = await world.step(name, extra);
    assert.deepEqual([refused.ok, refused.updates], [false, undefined], name);
    assert.match(refused.reason, /does not hold the lock/);
    assert.equal(await cells(world), before);
  };
  for (const [name, extra] of [['finish', { applicationId: app, outcome: SENT }], ['stop', {}]]) {
    for (const point of ['answered', 'saved']) {
      await inWorld(undefined, async (world, call) => {
        await handOver(world, call);
        minutes(world, 40);
        const first = await world.step(name, extra);
        assert.equal(first.again, true);
        if (point === 'saved') await world.save(first);
        // It counts as active from its first answer, also when nothing was saved.
        const soon = await world.step('start', { runId: ids.otherRun, takeover: { runId: ids.run, personConfirmedStopped: true } });
        assert.deepEqual([soon.ok, soon.staleRun], [false, undefined], `${name} ${point}`);
        // Quiet once more, it can be taken over like any other.
        minutes(world, 20);
        assert.equal((await takeOver(world)).ok, true, `${name} ${point}`);
        await lost(world, name, extra);
        if (point === 'answered') {
          // Its forgotten save lands now. That is the race the Sheet leaves open:
          // nobody then holds both locks, so neither run writes on.
          await world.save(first);
          assert.equal((await world.step(name, extra)).ok, false);
          world.runId = ids.otherRun;
          assert.equal((await world.step('heartbeat')).ok, false);
        }
      });
    }
  }
});

test('of a late step and a take-over at the same moment only one gets the lock', async () => {
  const owner = { deviceId: ids.device, runId: ids.run };
  const other = { deviceId: ids.device, runId: ids.otherRun };
  await inWorld(undefined, async (world) => {
    minutes(world, 40);
    const locks = () => ({ root: world.lockRoot, now: world.now() });
    // Both saw the old lock. The run it belongs to comes back first.
    const seen = localLockState(ids.sheet, locks());
    assert.equal(renewLocalLock(ids.sheet, owner, locks()).ok, true);
    assert.equal(takeOverLocalLock(ids.sheet, seen.holder, other, { ...locks(), step: seen.step }).ok, false);
    assert.equal(localLockState(ids.sheet, locks()).minutes, 0);
    // The other way round, also when the take-over lands inside the renewal.
    const beforeClaim = () => takeOverLocalLock(ids.sheet, owner, other, locks());
    assert.equal(renewLocalLock(ids.sheet, owner, { ...locks(), beforeClaim }).ok, false);
    assert.equal(localLockHolder(ids.sheet, locks()).runId, ids.otherRun);
    // Nor does letting go remove a lock that was just taken over.
    const back = () => takeOverLocalLock(ids.sheet, other, owner, locks());
    assert.equal(releaseLocalLock(ids.sheet, other, { ...locks(), beforeClaim: back }).ok, false);
    assert.equal(localLockHolder(ids.sheet, locks()).runId, ids.run);
  });
});

test('a late abort before anything was granted is recorded as one', () => inWorld(undefined, async (world, call) => {
  await call('begin', { manifest, transport: world.transport });
  await call('record', { manifest, transport: world.transport });
  minutes(world, 40);
  const done = await untilDone(world, 'abort', { applicationId: app, reason: 'they left' });
  assert.equal(done.ok, true, done.reason);
  await world.save(done);
  assert.equal((await call('close', { applicationId: app })).ok, true);
  assert.equal((await world.row(app)).state, 'aborted');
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
  for (const continues of [ids.make(998), 'the last run', '', 7, world.runId]) {
    const refused = await call('next', { ...asked, continues });
    assert.deepEqual([refused.ok, refused.updates], [false, undefined], String(continues));
    assert.match(refused.reason, /`continues`/, String(continues));
  }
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

test('a job parked for a blocked site rests a day from then, whatever was lifted before', () => inWorld(open(), async (world, call) => {
  await approved(world, call);
  const parkA = async () => call('park', { applicationIds: [(await rowFor(world, 'A')).applicationId], blocker: 'siteBlock', nextAction: 'Later' });
  const rests = async (wanted, said) => {
    await call('next', { mode: 'away' });
    assert.equal((await rowFor(world, 'A')).blockers.includes('siteBlock'), wanted, said);
  };
  await call('block', { site: 'a.example.test' });
  minutes(world, 1);
  await call('next', { mode: 'away', retrySite: 'a.example.test' });
  minutes(world, 1);
  // Blocked again, and the worker only parked the job.
  await parkA();
  minutes(world, 1);
  await rests(true, 'a minute later');
  await another(world, 23 * 60);
  await rests(true, 'after 23 hours');
  await another(world, 60);
  await rests(false, 'after a day');
  // Without any block on record as well.
  await parkA();
  await another(world, 23 * 60);
  await rests(true, 'no block, 23 hours');
  await another(world, 60);
  await rests(false, 'no block, a day');
}));
