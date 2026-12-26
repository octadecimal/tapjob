// The lock on this machine during a run, and taking over from a dead one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ids } from '../skills/shared/fixtures/records.mjs';
import { acquireLocalLock, localLockHolder, localLockState, releaseLocalLock, renewLocalLock, standingLock } from '../skills/shared/lib/local-lock.mjs';
import { start, stopped } from '../skills/shared/lib/run.mjs';
import { readProof } from '../skills/shared/lib/proof.mjs';
import { readSnapshot } from '../skills/shared/practice/services.mjs';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { createWorld, pageOf, startRun, stopRun } from '../skills/tapjob-apply/submit/practice/world.mjs';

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

// A search that could not read the Sheet at `unlock`, in the same Sheet and on the
// same machine as the applications.
async function searched(t) {
  const world = createWorld({
    change(all) {
      all.Profile.find((p) => p.key === 'search').value = JSON.stringify({ titles: ['Example Role'], locations: ['Remote, US'], skipEmployers: [], employerExceptions: [], payFloor: { amount: 100000, currency: 'USD', period: 'year', basis: 'base' } });
    },
  });
  t.after(() => world.cleanup());
  const binding = { profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true };
  const search = {
    async input(extra = {}) {
      return { now: world.now(), binding, runId: ids.run, accounts: await world.services.mail.accounts(), file: await world.services.sheet.fileMetadata(), ...await readSnapshot(world.services, ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies']), ...extra };
    },
    step(command, input) { return find(command, input, { lockRoot: world.lockRoot, newId: () => ids.run }); },
    async write({ writes }) {
      for (const { tab, records } of writes.appends) await world.services.sheet.appendRecords(tab, records);
      if (writes.updates.length) await world.services.sheet.updateCells(writes.updates);
    },
  };
  await search.write(search.step('lock', await search.input()));
  const { tabs, ...unread } = await search.input();
  assert.deepEqual(search.step('unlock', unread).missing, ['tabs']);
  return { world, search };
}
const clears = ({ writes }) => writes.updates.some((u) => u.header === 'value' && u.value === '');
const words = (world) => readdirSync(world.lockRoot).filter((name) => name.endsWith('.over.json'));

test('a search that unlocks again is in the way until the Sheet is cleared, so no result is lost', async (t) => {
  const { world, search } = await searched(t);
  const old = await search.input();
  const cleared = search.step('unlock', old);
  assert.ok(clears(cleared));
  assert.deepEqual(words(world), []);
  const early = await world.step('start', { runId: ids.otherRun });
  assert.equal(early.ok, false);
  assert.match(early.reason, /Another run holds the lock/);
  await search.write(cleared);
  assert.equal(search.step('verify', await search.input({ writes: cleared.writes })).ok, true);

  assert.equal((await startRun(world, ids.otherRun)).ok, true);
  const manifest = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
  for (const step of ['begin', 'record']) await world.save(await world.step(step, { manifest, transport: world.transport }));
  assert.equal((await world.step('dispatch', { manifest, transport: world.transport, action: 'submit', page: pageOf(manifest) })).ok, true);
  // With whatever read, the search clears nothing now.
  for (const input of [old, await search.input()]) assert.equal(clears(search.step('unlock', input)), false);
  const finished = await world.step('finish', { applicationId: manifest.applicationId, outcome: { kind: 'nativeSuccess', acknowledgement: 'Application received #42' } });
  assert.equal(finished.ok, true, finished.reason);
  assert.ok(readProof(world.root, manifest.applicationId).outcome);
});

test('a second `unlock` clears nothing once another run started, also with an old read', async (t) => {
  const { world, search } = await searched(t);
  const old = await search.input();
  const begun = await world.step('start', { runId: ids.otherRun });
  assert.equal(begun.ok, true, begun.reason);
  // Its lock is not in the Sheet yet, and then it is.
  assert.equal(clears(search.step('unlock', await search.input())), false);
  await world.save(begun);
  for (const input of [old, await search.input()]) assert.equal(clears(search.step('unlock', input)), false);
  world.runId = ids.otherRun;
  assert.equal((await world.step('heartbeat')).ok, true);
});

test('a run that starts while the one before it takes its lock again waits', async (t) => {
  const { world, search } = await searched(t);
  const old = await search.input();
  let cleared;
  const input = {
    ...old, root: world.root, runId: ids.otherRun,
    // Between its look at the locks and its claim.
    get takeover() {
      cleared ??= search.step('unlock', old);
      return undefined;
    },
  };
  const refused = start(input, { now: world.now(), lockRoot: world.lockRoot });
  assert.ok(clears(cleared));
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /read the Sheet again/);
  assert.equal(localLockHolder(ids.sheet, locks(world)), null);
});

test('what a run says about being over goes when it holds its lock again, and at a crash the lock counts', (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const owner = { deviceId: ids.device, runId: ids.run };
  const options = locks(world);
  const lock = { device: ids.device, run: ids.run, epoch: 1 };
  const counts = () => standingLock({ lock, writerEpoch: 1 }, ids.sheet, options) !== undefined;
  const over = () => {
    acquireLocalLock(ids.sheet, owner, options);
    assert.equal(releaseLocalLock(ids.sheet, owner, { ...options, unread: true }).ok, true);
    assert.equal(counts(), false);
  };
  over();
  assert.equal(acquireLocalLock(ids.sheet, owner, options).ok, true);
  assert.deepEqual([counts(), words(world)], [true, []]);
  assert.equal(renewLocalLock(ids.sheet, owner, options).ok, true);
  assert.equal(releaseLocalLock(ids.sheet, owner, options).ok, true);
  assert.deepEqual([counts(), words(world)], [true, []]);
  // It died between its claim and taking back its word, and then came back.
  for (const renews of [false, true]) {
    over();
    const { dir } = acquireLocalLock(ids.sheet, { ...owner, runId: ids.otherRun }, options);
    writeFileSync(join(dir, 'owner.json'), JSON.stringify(owner));
    assert.equal(counts(), true);
    if (renews) assert.equal(renewLocalLock(ids.sheet, owner, options).ok, true);
    else assert.equal(releaseLocalLock(ids.sheet, owner, options).ok, true);
    assert.deepEqual([counts(), words(world)], [true, []]);
  }
  releaseLocalLock(ids.sheet, owner, options);
  // That of another run stays: its lock may still be the one in the Sheet.
  over();
  acquireLocalLock(ids.sheet, { ...owner, runId: ids.otherRun }, options);
  releaseLocalLock(ids.sheet, { ...owner, runId: ids.otherRun }, options);
  assert.equal(counts(), false);
});

test('a word that cannot be written or taken back never keeps the lock, nor lets another run in', (t) => {
  const world = createWorld();
  t.after(() => world.cleanup());
  const owner = { deviceId: ids.device, runId: ids.run };
  const options = locks(world);
  const { dir } = acquireLocalLock(ids.sheet, owner, options);
  // A folder in its place stands for a file that stays held.
  mkdirSync(`${dir}.over.json`);
  assert.equal(releaseLocalLock(ids.sheet, owner, { ...options, unread: true }).ok, true);
  assert.equal(localLockState(ids.sheet, options), null);
  assert.ok(standingLock({ lock: { device: ids.device, run: ids.run, epoch: 1 }, writerEpoch: 1 }, ids.sheet, options));
  assert.equal(acquireLocalLock(ids.sheet, owner, options).ok, false);
  assert.equal(localLockState(ids.sheet, options), null);
});

test('a run that was about to clear the Sheet leaves its lock there counting', async (t) => {
  const world = await started(t);
  const ending = await world.step('stop');
  assert.equal(ending.ok, true, ending.reason);
  assert.equal(stopped({ root: world.root, runId: ids.run, unread: true }, { now: world.now(), lockRoot: world.lockRoot }).ok, true);
  assert.equal(localLockHolder(ids.sheet, locks(world)), null);
  // Its save may still land, on top of whatever is there then.
  assert.match((await world.step('start', { runId: ids.otherRun })).reason, /Another run holds the lock/);
  await world.save(ending);
  assert.equal((await world.step('start', { runId: ids.otherRun })).ok, true);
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
