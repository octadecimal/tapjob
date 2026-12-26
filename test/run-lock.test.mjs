// The lock on this machine during a run, and taking over from a dead one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ids } from '../skills/shared/fixtures/records.mjs';
import { acquireLocalLock, localLockHolder, localLockState, standingLock } from '../skills/shared/lib/local-lock.mjs';
import { stopped } from '../skills/shared/lib/run.mjs';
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

test('a run gives itself an ID, also when an empty one was sent', async (t) => {
  for (const runId of [undefined, null, '']) {
    const world = createWorld();
    t.after(() => world.cleanup());
    const begun = await world.step('start', { runId });
    assert.equal(begun.ok, true, begun.reason);
    assert.match(begun.runId, /^[0-9a-f]{8}-/);
  }
});

test('a run whose last save was lost is not taken for a dead one', async (t) => {
  const world = await started(t);
  minutes(world, 10);
  assert.equal((await world.step('heartbeat')).ok, true, 'and never saved');
  minutes(world, 6);
  const refused = await world.step('start', { runId: ids.otherRun, takeover });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /6 minutes ago\. .*Start again in 9 minutes/);
  assert.equal(refused.staleRun, undefined, 'a fresh lock is not offered for takeover');
  minutes(world, 10);
  assert.equal((await startRun(world, ids.otherRun, { takeover })).ok, true);
});

test('a run that cannot read lets go by itself, and the next one starts at once', async (t) => {
  const world = await started(t);
  const next = () => world.step('start', { runId: ids.otherRun });
  assert.match((await next()).reason, /Another run holds the lock/);
  const giveUp = (over) => stopped({ root: world.root, runId: ids.run, unread: true, ...over }, { now: world.now(), lockRoot: world.lockRoot });
  assert.equal(giveUp({ runId: ids.make(9) }).ok, false, 'only its own lock');
  assert.match((await next()).reason, /Another run holds the lock/);
  assert.equal(giveUp().ok, true);
  assert.equal(giveUp().ok, false, 'once');
  // It is over for good.
  assert.equal((await world.step('heartbeat')).ok, false);
  assert.equal((await world.step('stop')).lost, true);
  assert.equal((await world.store()).profile.lock.run, ids.run);
  const begun = await next();
  assert.equal(begun.ok, true, begun.reason);
  // Its save was lost, and it died. That one has to be waited for.
  assert.match((await world.step('start', { runId: ids.make(903) })).reason, /Another run holds the lock/);
  await world.save(begun);
  world.runId = ids.otherRun;
  assert.equal((await world.step('heartbeat')).ok, true);
  assert.match((await world.step('start', { runId: ids.run })).reason, /Another run holds the lock/);
});

test('a run lets go unread only of a lock on this machine and with no attempt of its own open', async (t) => {
  const world = await started(t);
  const giveUp = () => stopped({ root: world.root, runId: ids.run, unread: true }, { now: world.now(), lockRoot: world.lockRoot });
  const folder = join(world.root, 'proof', ids.make(41), 'claim');
  mkdirSync(folder, { recursive: true });
  for (const begun of [JSON.stringify({ runId: ids.run }), 'x']) {
    writeFileSync(join(folder, 'begun.json'), begun);
    const refused = giveUp();
    assert.equal(refused.ok, false, begun);
    assert.match(refused.reason, /attempt of this run is still open/);
  }
  writeFileSync(join(folder, 'begun.json'), JSON.stringify({ runId: ids.make(8) }));
  assert.equal(giveUp().ok, true);
  // The word of this machine counts for no other machine's lock and no other writer.
  const lock = (await world.store()).profile.lock;
  const options = { root: world.lockRoot };
  const profile = { writerEpoch: 1, lock };
  assert.equal(standingLock(profile, ids.sheet, options), undefined);
  for (const other of [{ device: ids.make(7) }, { run: ids.make(7) }, { epoch: 2 }]) assert.ok(standingLock({ ...profile, lock: { ...lock, ...other } }, ids.sheet, options), JSON.stringify(other));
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

test('a lock left only on this machine says how old it is and is offered only once it is old', async (t) => {
  const world = await started(t);
  await world.save(await world.step('stop'));
  // The run died before its last step, 'stopped'.
  minutes(world, 5);
  const start = (over) => world.step('start', { runId: ids.otherRun, ...over });
  for (const over of [{}, { takeover }]) {
    const fresh = await start(over);
    assert.equal(fresh.ok, false);
    assert.match(fresh.reason, /last active .*, 5 minutes ago\. .*Start again in 10 minutes/);
    assert.equal(fresh.staleRun, undefined);
  }
  minutes(world, 15);
  const old = await start();
  assert.match(old.reason, /needs a person to check it.*, 20 minutes ago/);
  assert.equal(old.staleRun, ids.run);
  assert.equal((await start({ takeover: { ...takeover, runId: ids.make(77) } })).ok, false);
  assert.equal((await start({ takeover })).ok, true);
});

test('a lock that cannot be read, or is another machine’s, says what to do and is not offered', async (t) => {
  const world = await started(t);
  minutes(world, 60);
  const { dir } = localLockState(ids.sheet, locks(world));
  for (const text of ['not json', '{}', 'null', JSON.stringify({ deviceId: ids.device })]) {
    writeFileSync(join(dir, 'owner.json'), text);
    const refused = await world.step('start', { runId: ids.otherRun, takeover });
    assert.equal(refused.ok, false, text);
    assert.ok(refused.reason.includes(dir), text);
    assert.match(refused.reason, /delete/);
    assert.equal(refused.staleRun, undefined);
  }
  rmSync(dir, { recursive: true });
  const store = await world.store();
  const row = store.profileRows.find((r) => r.key === 'lock');
  await world.services.sheet.updateCells([{ tab: 'Profile', row: row._row, column: 1, value: JSON.stringify({ ...store.profile.lock, device: ids.otherDevice }) }]);
  const refused = await world.step('start', { runId: ids.otherRun, takeover });
  assert.match(refused.reason, /another machine/);
  assert.match(refused.reason, /recover the writer/);
  assert.equal(refused.staleRun, undefined);
});
