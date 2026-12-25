// A receipt can come after an attempt was recorded as not sent. Nothing goes out
// there again before this run has looked for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ids, jobRecord, applicationRecord } from '../skills/shared/fixtures/records.mjs';
import { acknowledged, applyOnce, createWorld, startRun, stopRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { TABS } from '../skills/shared/lib/schema.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import * as track from '../skills/tapjob-track/lib/reconcile.mjs';
import { searches } from '../skills/tapjob-track/lib/searches.mjs';

const manifest = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
const app = manifest.applicationId;
const rejects = (world) => { world.submits += 1; return { kind: 'validationRejection', message: 'Error', fields: ['phone'] }; };
const receipt = {
  messageId: 'late-1', account: 'person@example.test', from: 'jobs@example.test', subject: 'Application received: Example Role',
  text: `Employer H received your application for Example Role (${manifest.destination}).`, receivedAt: '2026-12-23T22:35:00.000Z', kind: 'receipt',
};

// Only the job of the manifest is left to do, and its first attempt was refused by
// the form. `more` adds to the Sheet. Then a new run.
async function afterRejection(more, body) {
  const change = (r) => {
    r.Applications = r.Applications.filter((row) => row.applicationId === app);
    r.Jobs = r.Jobs.filter((job) => job.jobId === manifest.jobId);
    more?.(r);
    const approved = r.Profile.find((row) => row.key === `batch/${ids.batch}`);
    approved.value = JSON.stringify({ ...JSON.parse(approved.value), count: r.Applications.length });
  };
  const world = createWorld({ steps: { ...batch, ...track, searches }, change });
  const save = async (name, extra) => {
    const result = await world.step(name, extra);
    await world.save(result);
    return result;
  };
  const set = async (tab, find, changes) => {
    const headers = Object.keys(TABS[tab].columns);
    const { _row } = (await world.store())[tab.toLowerCase()].find(find);
    await world.services.sheet.updateCells(Object.entries(changes).map(([header, value]) => ({ tab, row: _row, column: headers.indexOf(header), value })));
  };
  const look = async ({ messages = [], complete = true, findings, saved = true } = {}) => {
    const { search } = await world.step('searches');
    const input = { search: { ...search, complete }, messages, ...(findings && { findings }) };
    const found = await world.step('reconcile', input);
    if (saved) await world.save(found);
    return { found, confirmed: await world.step('reconciled', { search: input.search }) };
  };
  try {
    await startRun(world, ids.run);
    const first = await applyOnce(world, manifest, { site: rejects });
    assert.equal(first.ok, true, first.reason);
    assert.equal((await world.row(app)).state, 'rejected');
    await stopRun(world);
    const started = await startRun(world, ids.otherRun);
    await body({ world, save, set, look, started, retry: () => world.step('planRetry', { applicationId: app, manifest }) });
  } finally {
    world.cleanup();
  }
}

test('a refused form is not sent again while a late receipt waits in the mailbox', async () => {
  await afterRejection(null, async ({ world, save, look, started, retry }) => {
    assert.deepEqual([started.unfinished, started.mailFirst], [[], [app]]);
    assert.deepEqual((await save('next', { mode: 'here' })).retry, [app]);
    const early = await retry();
    assert.deepEqual([early.ok, early.reconcile, early.mailFirst, early.appends], [false, true, [app], undefined]);
    const { confirmed } = await look({ messages: [receipt] });
    assert.equal(confirmed.mailFirst, undefined);
    assert.equal((await world.row(app)).state, 'uncertain');
    assert.equal((await retry()).ok, false);
    assert.equal(world.submits, 1);
  });
  // The same with what was found not saved: the search does not count.
  await afterRejection(null, async ({ look, retry }) => {
    assert.deepEqual((await look({ messages: [receipt], saved: false })).confirmed.mailFirst, [app]);
    assert.deepEqual((await retry()).mailFirst, [app]);
  });
});

test('once this run has looked and found nothing, it is tried again, and a later run looks anew', () => afterRejection(null, async ({ world, save, set, look, retry }) => {
  const { found } = await look();
  assert.deepEqual([found.ok, (await world.row(app)).state], [true, 'rejected']);
  const planned = await retry();
  assert.equal(planned.ok, true, planned.reason);
  await world.save(planned);
  await stopRun(world);
  const { mailFirst } = await startRun(world, ids.make(990));
  assert.deepEqual(mailFirst, [app], 'its first attempt, for the row that follows it');
  assert.deepEqual((await save('next', { mode: 'away' })).mailFirst, [app]);
  const again = { ...manifest, applicationId: planned.applicationId };
  await set('Applications', (row) => row.applicationId === planned.applicationId, { state: 'prepared', channel: 'web', destination: manifest.destination });
  const early = await applyOnce(world, again, { site: acknowledged });
  assert.deepEqual([early.ok, early.mailFirst, world.submits], [false, [app], 1]);
  await look();
  assert.equal((await applyOnce(world, again, { site: acknowledged })).ok, true);
  assert.equal(world.submits, 2);
}));

test('another role at the employer waits for the same look, and other employers do not', async () => {
  const roles = (r) => {
    const { employer, employerKey, listId } = r.Jobs[0];
    r.Jobs.push(jobRecord('A', { employer, employerKey, listId, url: 'https://role.example.test/a', selected: false }), jobRecord('B', { listId, url: 'https://b.example.test/b', selected: false }));
    r.Applications.push(applicationRecord('A', 'parked', { blockers: ['signIn'], nextAction: 'Sign in' }), applicationRecord('B', 'queued', { destination: '', channel: '' }));
  };
  await afterRejection(roles, async ({ save, set, look }) => {
    await set('Jobs', (job) => job.jobId === manifest.jobId, { selected: false });
    await set('Jobs', (job) => job.jobId === ids.job.A, { selected: true });
    await set('Applications', (row) => row.applicationId === ids.app.A, { state: 'queued', blockers: '[]', channel: '', destination: '' });
    const held = await save('next', { mode: 'away' });
    assert.deepEqual([held.ok, held.reconcile, held.mailFirst], [false, true, [app]]);
    await set('Jobs', (job) => job.jobId === ids.job.B, { selected: true });
    const other = await save('next', { mode: 'away' });
    assert.deepEqual([other.job.jobId, other.mailFirst], [ids.job.B, [app]]);
    await set('Jobs', (job) => job.jobId === ids.job.B, { selected: false });
    await look();
    assert.equal((await save('next', { mode: 'away' })).job.jobId, ids.job.A);
  });
  // With more than one role allowed there, or no retry left, nothing is searched for.
  await afterRejection(null, async ({ world, set }) => {
    await set('Jobs', (job) => job.jobId === manifest.jobId, { selected: false });
    await stopRun(world);
    assert.deepEqual((await startRun(world, ids.make(990))).mailFirst, []);
  });
});

test('where mail cannot be searched, only their word that no confirmation came lets it go', () => afterRejection(null, async ({ world, save, look, retry }) => {
  const word = { applicationId: app, finding: 'noConfirmation', statement: 'I got nothing from them.' };
  const refused = (result) => result.found.refused.map((one) => one.reason);
  assert.match(refused(await look({ findings: [word] }))[0], /that search counts/);
  await stopRun(world);
  await startRun(world, ids.make(990));
  // Without a search, or their words, it stays.
  const unsaid = await world.step('reconcile', { findings: [word] });
  assert.match(unsaid.refused[0].reason, /Search mail first/);
  assert.deepEqual((await look({ complete: false })).confirmed.mailFirst, [app]);
  assert.match(refused(await look({ complete: false, findings: [{ ...word, statement: ' ' }] }))[0], /own words/);
  assert.equal((await retry()).ok, false);
  const done = await save('next', { mode: 'away' });
  assert.equal(done.ok, true);
  assert.deepEqual(refused(await look({ complete: false, findings: [word] })), []);
  assert.deepEqual([(await world.row(app)).state, (await world.row(app)).evidence.at(-1).kind], ['rejected', 'personNoConfirmation']);
  assert.equal((await retry()).ok, true);
}));

test('the record of the look is this run’s, account’s and folder’s, and a damaged one is none', () => afterRejection(null, async ({ world, look, retry }) => {
  await look();
  assert.equal((await retry()).ok, true);
  const [folder] = readdirSync(world.lockRoot);
  const file = join(world.lockRoot, folder, 'mail.json');
  const good = JSON.parse(readFileSync(file, 'utf8'));
  for (const wrong of [{ runId: ids.run }, { deviceId: ids.make(5) }, { mailbox: 'other@example.test' }, { root: world.lockRoot }]) {
    writeFileSync(file, JSON.stringify({ ...good, ...wrong }));
    assert.equal((await retry()).ok, false, JSON.stringify(wrong));
  }
  writeFileSync(file, '{');
  assert.equal((await retry()).ok, false, 'damaged');
}));
