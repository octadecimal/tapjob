// The lock on this machine during a run, and taking over from a dead one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ids } from '../skills/shared/fixtures/records.mjs';
import { acquireLocalLock, localLockHolder, localLockState } from '../skills/shared/lib/local-lock.mjs';
import { createWorld, startRun, stopRun } from '../skills/tapjob-apply/submit/practice/world.mjs';

const minutes = (world, n) => world.later(n / 60);
const locks = (world) => ({ root: world.lockRoot, now: world.now() });
const takeover = { runId: ids.run, personConfirmedStopped: true };

async function started(t) {
  const world = createWorld();
  t.after(() => world.cleanup());
  await startRun(world, ids.run);
  return world;
}

test('every step of a long run keeps the lock on this machine recent', async (t) => {
  const world = await started(t);
  for (let i = 0; i < 6; i += 1) {
    minutes(world, 10);
    const beat = await world.step('heartbeat');
    assert.equal(beat.ok, true, beat.reason);
    assert.equal(localLockState(ids.sheet, locks(world)).minutes, 0);
    await world.save(beat);
  }
  // A run that lost it does not take it back.
  acquireLocalLock('another Sheet', { deviceId: ids.device, runId: ids.otherRun }, locks(world));
  assert.equal((await stopRun(world)).ok, true);
  assert.equal((await world.step('heartbeat')).ok, false);
  assert.equal(localLockState(ids.sheet, locks(world)), null);
});

test('a run whose last save was lost is not taken for a dead one', async (t) => {
  const world = await started(t);
  minutes(world, 10);
  assert.equal((await world.step('heartbeat')).ok, true, 'and never saved');
  minutes(world, 6);
  const refused = await world.step('start', { runId: ids.otherRun, takeover });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /active 6 minutes ago\. Start again in 9 minutes/);
  assert.equal(refused.staleRun, ids.run);
  minutes(world, 10);
  assert.equal((await startRun(world, ids.otherRun, { takeover })).ok, true);
});

test('of two sessions that both take over, one wins, and a lost takeover can be taken over', async (t) => {
  const world = await started(t);
  minutes(world, 20);
  // Neither has saved the Sheet lock when the second one starts.
  const [first, second] = [ids.make(901), ids.make(902)];
  assert.equal((await world.step('start', { runId: first, takeover })).ok, true);
  const late = await world.step('start', { runId: second, takeover });
  assert.equal(late.ok, false);
  assert.equal(localLockHolder(ids.sheet, locks(world)).runId, first);
  // The first one died before its save. The Sheet still names the original run.
  minutes(world, 20);
  assert.equal((await world.step('start', { runId: second, takeover: { ...takeover, personConfirmedStopped: false } })).ok, false);
  world.runId = undefined;
  assert.equal((await startRun(world, second, { takeover })).ok, true);
  assert.equal((await world.step('heartbeat')).ok, true);
  // Without a Sheet lock, only the run the person named gives way.
  await stopRun(world);
  acquireLocalLock(ids.sheet, { deviceId: ids.device, runId: first }, locks(world));
  minutes(world, 20);
  assert.equal((await world.step('start', { runId: ids.otherRun, takeover })).ok, false);
  assert.equal((await world.step('start', { runId: ids.otherRun, takeover: { ...takeover, runId: first } })).ok, true);
});
