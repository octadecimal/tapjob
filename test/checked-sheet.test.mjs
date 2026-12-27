// Asking Drive about the Sheet in full, and what stands for that in between.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ids } from '../skills/shared/fixtures/records.mjs';
import { lastChecked, localLockState } from '../skills/shared/lib/local-lock.mjs';
import { readSnapshot } from '../skills/shared/practice/services.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { acknowledged, applyOnce, createWorld, Interrupted, pageOf, reconcileRun, startRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import * as track from '../skills/tapjob-track/lib/reconcile.mjs';

const manifest = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
const app = manifest.applicationId;
// A step between full checks: the ID the tabs were read from, and nothing of Drive.
const LIGHT = { bare: true, sheetId: ids.sheet };
const minutes = (world, n) => world.later(n / 60);
const trash = (world) => { const read = world.services.sheet.fileMetadata; world.services.sheet.fileMetadata = async () => ({ ...await read(), trashed: true }); };

async function running(t, { change } = {}) {
  const world = createWorld({ steps: { ...batch, ...track }, change });
  t.after(() => world.cleanup());
  assert.equal((await startRun(world, ids.run)).ok, true);
  const save = async (name, extra) => {
    const result = await world.step(name, extra);
    if (result.updates || result.appends) await world.save(result);
    return result;
  };
  return { world, save };
}

test('between full checks a step names the Sheet it read, and nothing more', async (t) => {
  const { world, save } = await running(t);
  assert.equal((await save('heartbeat', LIGHT)).ok, true);
  assert.equal((await save('next', { ...LIGHT, mode: 'away' })).ok, true);
  assert.deepEqual((await world.step('heartbeat', { bare: true })).missing, ['sheetId']);
  assert.match((await world.step('heartbeat', { ...LIGHT, sheetId: 'another' })).reason, /not the bound Sheet/);
  // Also beside Drive's word on the right one.
  assert.match((await world.step('heartbeat', { sheetId: 'another' })).reason, /not the bound Sheet/);
  // Half of the full check is none.
  assert.deepEqual((await world.step('heartbeat', { file: null })).missing, ['file']);
  // Who gives an account has it checked, as ever.
  assert.match((await world.step('heartbeat', { accounts: ['other@example.test'] })).reason, /not the one set up/);
});

test('a run starts, and each application begins, with a full check', async (t) => {
  const { world, save } = await running(t);
  const common = { manifest, transport: world.transport };
  assert.deepEqual((await world.step('begin', { ...common, ...LIGHT })).missing, ['accounts', 'file']);
  assert.equal((await save('begin', common)).ok, true);
  assert.equal((await save('record', { ...common, ...LIGHT })).ok, true);
  assert.equal((await world.step('dispatch', { ...common, ...LIGHT, action: 'submit', page: pageOf(manifest) })).ok, true);

  const other = createWorld();
  t.after(() => other.cleanup());
  assert.deepEqual((await other.step('start', { ...LIGHT, runId: ids.run })).missing, ['accounts', 'file']);
});

test('a Sheet that went to the trash in the middle of a run stops the next application', async (t) => {
  const { world, save } = await running(t);
  trash(world);
  assert.equal((await save('heartbeat', LIGHT)).ok, true, 'not seen yet: nothing is sent on this');
  const begun = await world.step('begin', { manifest, transport: world.transport });
  assert.match(begun.reason, /in the trash/);
  assert.equal(world.submits, 0);
  assert.notEqual((await world.row(app)).state, 'submitting');
});

test('a full check stands for 15 minutes by this machine’s clock, and never without its run', async (t) => {
  const { world, save } = await running(t);
  minutes(world, 9);
  assert.equal((await save('heartbeat', LIGHT)).ok, true);
  minutes(world, 7);
  assert.deepEqual((await world.step('heartbeat', LIGHT)).missing, ['accounts', 'file'], 'a heartbeat does not renew it');
  assert.equal((await save('heartbeat')).ok, true, 'a full one does');
  assert.equal((await save('heartbeat', LIGHT)).ok, true);
  assert.deepEqual((await world.step('heartbeat', { ...LIGHT, runId: ids.otherRun })).missing, ['accounts', 'file'], 'another run');
  minutes(world, -60);
  assert.deepEqual((await world.step('heartbeat', LIGHT)).missing, ['accounts', 'file'], 'a check in the future is none');
});

test('another Sheet’s rows, or another run’s lock in them, are refused at every step', async (t) => {
  const { world } = await running(t);
  const read = async (change) => {
    const { tabs } = await readSnapshot(world.services);
    const [header, ...rows] = tabs.Profile.pages[0].values;
    const set = (key, value) => { rows.find((row) => row[0] === key)[header.indexOf('value')] = value; };
    change(set, rows);
    return tabs;
  };
  const lock = JSON.parse((await world.services.sheet.readRows('Profile', 1, 999)).values.find((row) => row[0] === 'lock')[1]);
  for (const [name, change, reason] of [
    ['another profile', (set) => set('profileId', ids.make(900)), /another profile/],
    ['another writer', (set) => set('writerDevice', ids.otherDevice), /Another machine/],
    ['another run’s lock', (set) => set('lock', JSON.stringify({ ...lock, run: ids.otherRun })), /does not hold the lock on the Sheet/],
    ['no lock', (set) => set('lock', ''), /does not hold the lock on the Sheet/],
  ]) {
    for (const [step, own] of [['heartbeat', {}], ['next', { mode: 'away' }], ['reconcile', { search: { complete: false } }], ['stop', {}]]) {
      const result = await world.step(step, { ...LIGHT, ...own, tabs: await read(change) });
      assert.equal(result.ok, false, `${step}: ${name}`);
      assert.match(result.reason, reason, `${step}: ${name}`);
      assert.equal(result.updates, undefined, `${step}: ${name}`);
    }
  }
});

test('after a refusal the next step checks in full again', async (t) => {
  const { world } = await running(t);
  const script = fileURLToPath(new URL('../skills/tapjob-apply/submit/scripts/submit.mjs', import.meta.url));
  // The script takes the lock from beside the data project and the time from the machine.
  const home = join(world.base, 'home');
  const root = join(world.base, '.tapjob', 'locks');
  const run = async (step, extra) => {
    const { tabs } = await readSnapshot(world.services);
    const { stdout } = spawnSync(process.execPath, [script], { input: JSON.stringify({ step, root: world.root, runId: ids.run, tabs, ...extra, bare: undefined }), encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
    const result = JSON.parse(stdout);
    if (result.updates) await world.services.sheet.updateCells(result.updates);
    return result;
  };
  const full = { accounts: await world.services.mail.accounts(), file: await world.services.sheet.fileMetadata() };
  await world.save(await world.step('stop'));
  assert.equal((await run('start', full)).ok, true);
  assert.equal((await run('heartbeat', LIGHT)).ok, true);
  const before = localLockState(ids.sheet, { root }).at;
  // An input left out is no refusal of the Sheet. Anything else is.
  assert.deepEqual((await run('abort', LIGHT)).missing, ['applicationId']);
  assert.ok(lastChecked(ids.sheet, { deviceId: ids.device, runId: ids.run }, { root }));
  assert.equal((await run('nothing', LIGHT)).ok, false);
  assert.equal((await run('close', { ...LIGHT, applicationId: app })).ok, false);
  assert.equal(localLockState(ids.sheet, { root }).at, before, 'forgetting is no activity');
  assert.deepEqual((await run('heartbeat', LIGHT)).missing, ['accounts', 'file']);
  assert.equal((await run('heartbeat', full)).ok, true);
  assert.equal((await run('heartbeat', LIGHT)).ok, true);
});

test('the next job comes only once the last attempt is closed', async (t) => {
  const { world, save } = await running(t);
  const common = { applicationId: app, transport: world.transport };
  world.leaveManifest(manifest);
  // The manifest is read where preparation left it, when only its application is named.
  for (const [step, own] of [['begin', {}], ['record', LIGHT], ['dispatch', { ...LIGHT, action: 'submit', page: JSON.parse(JSON.stringify(pageOf(manifest))) }]]) {
    world.prepares = false;
    const result = await save(step, { ...common, ...own });
    assert.equal(result.ok, true, `${step}: ${result.reason}`);
  }
  const closing = { ...LIGHT, mode: 'away', closes: app };
  assert.equal((await world.step('next', closing)).job, undefined, 'nothing was seen of it yet');
  const finished = await world.step('finish', { ...LIGHT, applicationId: app, outcome: acknowledged(world) });
  assert.equal(finished.ok, true, finished.reason);
  const early = await world.step('next', closing);
  assert.deepEqual([early.ok, early.job], [false, undefined], 'the result is not in the Sheet');
  assert.match(early.reason, /last save|does not show the result/);
  await world.save(finished);
  // What could not hand out a job closes nothing.
  const closed = () => existsSync(join(world.root, 'proof', app, 'claim', 'closed.json'));
  assert.deepEqual((await world.step('next', { ...closing, mode: undefined })).missing, ['mode']);
  assert.match((await world.step('next', { ...closing, mode: 'soon' })).reason, /Away or Here/);
  for (const closes of [null, '']) assert.deepEqual((await world.step('next', { ...closing, closes })).missing, ['closes']);
  assert.equal(closed(), false);
  const next = await save('next', closing);
  assert.equal(closed(), true);
  assert.equal(next.ok, true, next.reason);
  assert.equal((await world.step('close', { applicationId: app })).closed, true);
  // Asked again after a lost answer, it goes on. It can never send twice.
  assert.equal((await save('next', closing)).ok, true);
  world.prepares = true;
  assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false);
  assert.equal(world.submits, 1);
  assert.equal((await world.step('next', { ...closing, closes: ids.app.F })).ok, false, 'an attempt this run never made');
});

test('a full check counts only in the folder and for the account it was made with', async (t) => {
  const { world, save } = await running(t);
  const other = mkdtempSync(join(tmpdir(), 'tapjob-other-'));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  mkdirSync(join(other, '.tapjob'));
  const own = join(world.root, '.tapjob', 'binding.json');
  const binding = JSON.parse(readFileSync(own, 'utf8'));
  const steps = async (extra) => {
    for (const [name, more] of [['heartbeat', {}], ['next', { mode: 'away' }]]) {
      assert.deepEqual((await world.step(name, { ...LIGHT, ...more, ...extra })).missing, ['accounts', 'file'], name);
    }
  };
  // Another folder on this machine, with the same account or another one.
  for (const mailbox of [binding.mailbox, 'other@example.test']) {
    writeFileSync(join(other, '.tapjob', 'binding.json'), JSON.stringify({ ...binding, mailbox, resumeFile: join(other, 'other.pdf') }));
    await steps({ root: other });
  }
  assert.equal((await save('heartbeat', LIGHT)).ok, true, 'its own folder goes on');
  for (const mailbox of ['other@example.test', undefined]) {
    writeFileSync(own, JSON.stringify({ ...binding, mailbox }));
    await steps();
  }
});

test('a run cut off anywhere between full checks never sends twice', async () => {
  let done = false;
  for (let stopAt = 1; !done; stopAt += 1) {
    const world = createWorld({ steps: { ...batch, ...track } });
    try {
      await startRun(world, ids.run);
      world.leaveManifest(manifest);
      world.prepares = false;
      const common = { applicationId: app, transport: world.transport };
      const save = async (name, extra) => {
        const result = await world.step(name, extra);
        assert.equal(result.ok, true, `${name}: ${result.reason}`);
        await world.save(result);
      };
      world.boundary = 0;
      world.stopAt = stopAt;
      try {
        await save('begin', common);
        await save('record', { ...common, ...LIGHT });
        await save('dispatch', { ...common, ...LIGHT, action: 'submit', page: JSON.parse(JSON.stringify(pageOf(manifest))) });
        world.tick('about to act');
        const outcome = acknowledged(world);
        world.tick('acted');
        await save('finish', { ...LIGHT, applicationId: app, outcome });
        await save('next', { ...LIGHT, mode: 'away', closes: app });
        done = true;
      } catch (error) {
        if (!(error instanceof Interrupted)) throw error;
      }
      // Whoever goes on, the same run or the one that takes over, sends nothing again.
      world.stopAt = Infinity;
      const sent = world.submits;
      const again = () => applyOnce(world, manifest, { site: acknowledged });
      if (sent) assert.equal((await again()).ok, false, `cut off at ${stopAt}`);
      world.later(1);
      assert.equal((await startRun(world, ids.otherRun, { takeover: { runId: ids.run, personConfirmedStopped: true } })).ok, true, `cut off at ${stopAt}`);
      await reconcileRun(world);
      await again();
      assert.ok(world.submits <= 1, `cut off at ${stopAt}: ${world.submits} sends`);
    } finally {
      world.cleanup();
    }
  }
});
