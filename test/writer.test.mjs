import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkWriter, describeLock, claimLock, heartbeat, releaseLock, holdsLock, planTransfer, planLostWriterRecovery, checkAccount, checkSheet } from '../skills/shared/lib/writer.mjs';
import { acquireLocalLock, localLockHolder, localLockState, releaseLocalLock, takeOverLocalLock } from '../skills/shared/lib/local-lock.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { snapshot, ids, NOW } from '../skills/shared/fixtures/records.mjs';

const store = () => loadStore(snapshot());
const binding = (over = {}) => ({ profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true, ...over });
const later = (minutes) => new Date(Date.parse(NOW) + minutes * 60000).toISOString();

test('only the designated writer at the current epoch may write', () => {
  const { profile } = store();
  assert.equal(checkWriter(binding(), profile).ok, true);
  for (const bad of [null, binding({ deviceId: ids.otherDevice }), binding({ writerEpoch: 0 }), binding({ active: false }), binding({ profileId: ids.make(9) })]) {
    assert.equal(checkWriter(bad, profile).ok, false);
  }
});

test('a competing run is refused and a stale lock is never taken over', () => {
  const { profile } = store();
  const mine = claimLock({ binding: binding(), profile, runId: ids.run, now: NOW });
  assert.equal(mine.ok, true);
  const held = { ...profile, lock: mine.value };
  assert.equal(claimLock({ binding: binding(), profile: held, runId: ids.otherRun, now: later(1) }).ok, false);
  assert.equal(claimLock({ binding: binding(), profile: held, runId: ids.otherRun, now: later(600) }).ok, false);
  assert.deepEqual(describeLock(mine.value, { now: later(10) }), { state: 'active', minutes: 10 });
  assert.deepEqual(describeLock(mine.value, { now: later(40) }), { state: 'stale', minutes: 40 });
  assert.deepEqual(describeLock(undefined, { now: NOW }), { state: 'free' });
  // Two claims both saw a free lock: the read-back decides.
  const theirs = claimLock({ binding: binding(), profile, runId: ids.otherRun, now: NOW });
  const readBack = { ...profile, lock: theirs.value };
  assert.equal(holdsLock(readBack, { deviceId: ids.device, runId: ids.run }), false);
  assert.equal(holdsLock(readBack, { deviceId: ids.device, runId: ids.otherRun }), true);
});

test('heartbeat and release act on a matching lock only', () => {
  const { profile } = store();
  const held = { ...profile, lock: claimLock({ binding: binding(), profile, runId: ids.run, now: NOW }).value };
  const me = { deviceId: ids.device, runId: ids.run };
  assert.equal(heartbeat(held, me, later(5)).value.heartbeat, later(5));
  assert.equal(releaseLock(held, me).ok, true);
  assert.equal(releaseLock(held, { ...me, runId: ids.otherRun }).ok, false);
  assert.equal(heartbeat(held, { ...me, deviceId: ids.otherDevice }, later(5)).ok, false);
});

test('a transfer needs an idle Sheet and a stopped old writer, and fences the old device', () => {
  const s = store();
  const idle = s.applications.filter((a) => a.state !== 'submitting');
  const ask = { profile: s.profile, applications: idle, oldBinding: binding({ active: false }), newDeviceId: ids.otherDevice };
  const moved = planTransfer(ask);
  assert.deepEqual(moved.changes, { writerDevice: ids.otherDevice, writerEpoch: 2 });
  assert.equal(planTransfer({ ...ask, oldBinding: binding() }).ok, false);
  assert.equal(planTransfer({ ...ask, newDeviceId: ids.device }).ok, false);
  assert.equal(planTransfer({ ...ask, profile: { ...s.profile, lock: { device: ids.device, run: ids.run, epoch: 1, start: NOW, heartbeat: NOW } } }).ok, false);
  assert.equal(planTransfer({ ...ask, applications: [{ state: 'submitting', applicationId: ids.app.A }] }).ok, false);
  const after = { ...s.profile, ...moved.changes };
  assert.equal(checkWriter(binding(), after).ok, false);
  assert.equal(checkWriter(binding({ deviceId: ids.otherDevice, writerEpoch: 2 }), after).ok, true);
});

test('an unreachable writer keeps others read-only until isolation is verified', () => {
  const s = store();
  const verified = { oldRunsCannotResume: true, queuedActionsCannotResume: true, outstandingWritesChecked: true, mailAndPortalChecked: true, ownerSupervising: true, personAgrees: true };
  const ask = { profile: s.profile, applications: [{ state: 'submitting', applicationId: ids.app.A }], newDeviceId: ids.otherDevice };
  for (const key of Object.keys(verified)) {
    assert.equal(planLostWriterRecovery({ ...ask, verified: { ...verified, [key]: false } }).ok, false, key);
  }
  assert.equal(planLostWriterRecovery({ ...ask, verified: {} }).ok, false);
  const plan = planLostWriterRecovery({ ...ask, verified });
  assert.deepEqual(plan.quarantine, [ids.app.A]);
  assert.equal(plan.changes.writerEpoch, 2);
});

test('the local lock admits one holder per Sheet across projects', () => {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-lock-'));
  try {
    const first = acquireLocalLock(ids.sheet, { deviceId: ids.device, runId: ids.run }, { root });
    assert.equal(first.ok, true);
    assert.equal(acquireLocalLock(ids.sheet, { deviceId: ids.device, runId: ids.otherRun }, { root }).ok, false);
    assert.equal(releaseLocalLock(ids.sheet, { deviceId: ids.device, runId: ids.otherRun }, { root }).ok, false);
    assert.deepEqual(localLockHolder(ids.sheet, { root }), { deviceId: ids.device, runId: ids.run });
    assert.equal(releaseLocalLock(ids.sheet, { deviceId: ids.device, runId: ids.run }, { root }).ok, true);
    assert.equal(localLockHolder(ids.sheet, { root }), null);
    assert.equal(existsSync(first.dir), false, 'looking does not claim');
    assert.equal(acquireLocalLock(ids.sheet, { deviceId: ids.device, runId: ids.otherRun }, { root }).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('of two runs taking over the same dead run, one wins at every point', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-lock-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (n) => ({ deviceId: ids.device, runId: ids.make(n) });
  const [dead, a, b, c] = [1, 2, 3, 4].map(run);
  const take = (from, owner, options) => takeOverLocalLock(ids.sheet, from, owner, { root, ...options }).ok;
  acquireLocalLock(ids.sheet, dead, { root });
  // B takes it between A's look at the holder and A's claim.
  let rival;
  assert.equal(take(dead, a, { beforeClaim: () => { rival = take(dead, b); } }), false);
  assert.equal(rival, true);
  assert.deepEqual(localLockHolder(ids.sheet, { root }), b);
  // A still believes the dead run holds it.
  assert.equal(take(dead, a), false);
  for (const loser of [a, dead]) {
    assert.equal(releaseLocalLock(ids.sheet, loser, { root }).ok, false);
    assert.equal(acquireLocalLock(ids.sheet, loser, { root }).ok, false);
  }
  // Released and claimed anew by a run with the dead one's place in the folder.
  assert.equal(take(b, a, { beforeClaim: () => { releaseLocalLock(ids.sheet, b, { root }); rival = acquireLocalLock(ids.sheet, c, { root }).ok; } }), false);
  assert.equal(rival, true);
  assert.deepEqual(localLockHolder(ids.sheet, { root }), c);
  // Released and left free.
  assert.equal(take(c, a, { beforeClaim: () => releaseLocalLock(ids.sheet, c, { root }) }), false);
  assert.equal(localLockState(ids.sheet, { root }), null);
  // A second dead run later on, and one that already had it once.
  acquireLocalLock(ids.sheet, dead, { root });
  assert.deepEqual([take(dead, a), take(a, b), take(b, a), take(a, dead)], [true, true, true, true]);
  assert.deepEqual(localLockHolder(ids.sheet, { root }), dead);
  for (const nobody of [{}, { deviceId: ids.device }, undefined]) assert.equal(take(dead, { ...nobody, runId: '' }), false);
  assert.equal(releaseLocalLock(ids.sheet, dead, { root }).ok, true);
  assert.deepEqual(readdirSync(root), []);
});

test('the local lock tells when its holder was last active', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-lock-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = (minute) => ({ root, now: new Date(Date.parse(NOW) + minute * 60000).toISOString() });
  const mine = { deviceId: ids.device, runId: ids.run };
  assert.equal(localLockState(ids.sheet, at(0)), null);
  const { dir } = acquireLocalLock(ids.sheet, mine, at(0));
  assert.deepEqual(localLockState(ids.sheet, at(20)), { holder: mine, at: at(0).now, step: 1, minutes: 20, dir });
  acquireLocalLock(ids.sheet, { ...mine, runId: ids.otherRun }, at(20));
  assert.equal(localLockState(ids.sheet, at(20)).minutes, 20, 'another run asking is not activity');
  acquireLocalLock(ids.sheet, mine, at(20));
  assert.equal(localLockState(ids.sheet, at(21)).minutes, 1);
  assert.equal(localLockState(ids.sheet, at(-9)).minutes, 0, 'a clock set back');
});

test('a lock release without identifiers or a readable holder is refused', () => {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-lock-'));
  try {
    const held = acquireLocalLock(ids.sheet, { deviceId: ids.device, runId: ids.run }, { root });
    for (const who of [undefined, null, {}, { deviceId: ids.device }, { runId: ids.run }, { deviceId: '', runId: '' }, { deviceId: ids.device, runId: '' }]) {
      assert.equal(releaseLocalLock(ids.sheet, who, { root }).ok, false, JSON.stringify(who));
      assert.equal(existsSync(held.dir), true);
    }
    // An unreadable owner file is never cleared, with or without identifiers.
    writeFileSync(join(held.dir, 'owner.json'), 'not json');
    for (const who of [undefined, {}, { deviceId: ids.device, runId: ids.run }]) {
      assert.equal(releaseLocalLock(ids.sheet, who, { root }).ok, false);
      assert.equal(existsSync(held.dir), true);
    }
    rmSync(join(held.dir, 'owner.json'));
    assert.equal(releaseLocalLock(ids.sheet, {}, { root }).ok, false, 'no owner file, no identifiers');
    assert.equal(releaseLocalLock(ids.sheet, undefined, { root }).ok, false);
    assert.equal(existsSync(held.dir), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a wrong or ambiguous account or Sheet is refused', () => {
  const me = 'person@example.test';
  assert.equal(checkAccount(me, [me]).ok, true);
  for (const accounts of [[], ['other@example.test'], ['Person@example.test'], ['per.son@example.test'], ['person+jobs@example.test'], [me, me]]) {
    assert.equal(checkAccount(me, accounts).ok, false, accounts.join());
  }
  const file = { id: ids.sheet, owner: me, sharedWith: [], trashed: false };
  assert.equal(checkSheet(binding(), file, me).ok, true);
  for (const bad of [{ ...file, id: 'sheet-2' }, { ...file, owner: 'other@example.test' }, { ...file, sharedWith: ['x@example.test'] }, { ...file, sharedWith: undefined }, { ...file, trashed: true }]) {
    assert.equal(checkSheet(binding(), bad, me).ok, false);
  }
});
