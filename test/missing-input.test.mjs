// A step that lacks an input refuses and names it. It never guesses, parks the
// job or records a result. The guides name the same inputs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ids } from '../skills/shared/fixtures/records.mjs';
import { PARKED_BY_AGENT, TABS } from '../skills/shared/lib/schema.mjs';
import { createWorld, startRun, acknowledged, pageOf } from '../skills/tapjob-apply/submit/practice/world.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { step as prepare } from '../skills/tapjob-apply/prepare/cli.mjs';
import * as track from '../skills/tapjob-track/lib/reconcile.mjs';

const read = (path) => readFileSync(new URL(`../skills/${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('shared/fixtures/manifest.valid.json'));
const app = manifest.applicationId;
const guide = read('tapjob-apply/submit/guide.md');
const skill = read('tapjob-apply/SKILL.md');

async function inWorld(body, options = {}) {
  const world = createWorld({ steps: { ...batch, ...track }, ...options });
  // A manifest left out must stay out.
  world.prepares = false;
  world.leaveManifest(manifest);
  try {
    await startRun(world, ids.run);
    await body(world);
  } finally {
    world.cleanup();
  }
}

// Refused for exactly these inputs, with nothing to save.
function names(result, ...missing) {
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, missing, result.reason);
  for (const name of missing) assert.ok(result.reason.includes(`\`${name}\``), result.reason);
  assert.deepEqual([result.parked, result.updates, result.appends], [undefined, undefined, undefined]);
}

const PARTS = ['transport.name', 'transport.singleAction', 'transport.automaticRetries'];

test('begin without the transport or manifest is refused by name and never parks the job', () => inWorld(async (world) => {
  const { transport } = world;
  names(await world.step('begin', { manifest }), 'transport');
  names(await world.step('begin', { manifest, transport: {} }), ...PARTS);
  names(await world.step('begin', { manifest, transport: { name: 'x', singleAction: true } }), 'transport.automaticRetries');
  names(await world.step('begin', { transport }), 'applicationId');
  names(await world.step('begin', {}), 'applicationId', 'transport');
  assert.equal(existsSync(join(world.root, 'proof', app, 'claim')), false);

  // A tool that says it may press twice is still no way to act.
  const unsafe = await world.step('begin', { manifest, transport: { ...transport, automaticRetries: true } });
  assert.deepEqual([unsafe.ok, unsafe.parked, unsafe.missing], [false, true, undefined]);
}));

test('every later step names what it lacks and leaves the attempt as it was', () => inWorld(async (world) => {
  const common = { manifest, transport: world.transport };
  const decided = () => existsSync(join(world.root, 'proof', app, 'claim', 'decision.json'));
  await world.save(await world.step('begin', common));
  names(await world.step('record', {}), 'applicationId', 'transport');
  await world.save(await world.step('record', common));

  names(await world.step('dispatch', { page: pageOf(manifest) }), 'applicationId', 'transport', 'action');
  names(await world.step('dispatch', { ...common, action: 'submit' }), 'page');
  const { captcha, ...page } = pageOf(manifest);
  assert.equal(captcha, false);
  names(await world.step('dispatch', { ...common, action: 'submit', page }), 'page.captcha');
  names(await world.step('abort', { reason: 'no ID' }), 'applicationId');
  assert.equal(decided(), false);
  assert.equal((await world.step('dispatch', { ...common, action: 'submit', page: pageOf(manifest) })).ok, true);

  // Without what was seen, no result is recorded, so the right one still can be.
  names(await world.step('finish', { applicationId: app }), 'outcome');
  names(await world.step('finish', { applicationId: app, outcome: { detail: 'seen' } }), 'outcome.kind');
  names(await world.step('finish', { outcome: { kind: 'unknown' } }), 'applicationId');
  const finished = await world.step('finish', { applicationId: app, outcome: acknowledged(world) });
  assert.equal(finished.state, 'submitted');
  await world.save(finished);
  names(await world.step('close', {}), 'applicationId');
  names(await world.step('planRetry', {}), 'applicationId');
  assert.equal((await world.step('close', { applicationId: app })).ok, true);
}));

test('finish and abort write nothing until every input is there', () => inWorld(async (world) => {
  const folder = join(world.root, 'proof', app);
  const files = () => readdirSync(folder, { recursive: true }).sort();
  const raw = (name, extra) => world.steps[name]({ root: world.root, runId: world.runId, applicationId: app, ...extra }, { now: world.now(), lockRoot: world.lockRoot });
  const common = { manifest, transport: world.transport };
  await world.save(await world.step('begin', common));
  await world.save(await world.step('record', common));
  let before = files();
  names(raw('abort', { reason: 'x' }), 'sheetId', 'tabs');
  assert.deepEqual(files(), before);
  assert.equal((await world.step('dispatch', { ...common, action: 'submit', page: pageOf(manifest) })).ok, true);

  before = files();
  names(raw('finish', { outcome: acknowledged(world) }), 'sheetId', 'tabs');
  for (const [outcome, ...missing] of [
    [{ kind: 'nativeSuccess' }, 'outcome.acknowledgement'], [{ kind: 'nativeSuccess', acknowledgement: ' ' }, 'outcome.acknowledgement'],
    [{ kind: 'validationRejection', message: 'Enter a phone number', fields: [] }, 'outcome.fields'],
    [{ kind: 'sentMessage', messageId: 'm-1' }, 'outcome.from', 'outcome.to', 'outcome.sentAt'],
  ]) names(await world.step('finish', { applicationId: app, outcome }), ...missing);
  const odd = await world.step('finish', { applicationId: app, outcome: { kind: 'success', acknowledgement: 'Thanks' } });
  assert.equal(odd.ok, false);
  for (const kind of ['nativeSuccess', 'validationRejection', 'sentMessage', 'unknown']) assert.ok(odd.reason.includes(kind), odd.reason);
  assert.deepEqual(files(), before, 'nothing was written');

  names(await world.step('finish', { applicationId: app, outcome: acknowledged(world), file: '' }), 'file');
  assert.deepEqual(files(), before);

  // Both locks are this run's: what was seen is kept, also when the row is not as expected.
  const { _row } = await world.row(app);
  await world.services.sheet.updateCells([{ tab: 'Applications', row: _row, column: Object.keys(TABS.Applications.columns).indexOf('destination'), value: 'https://jobs.example.test/other' }]);
  const lost = await world.step('finish', { applicationId: app, outcome: acknowledged(world) });
  assert.deepEqual([lost.ok, JSON.parse(readFileSync(join(folder, 'claim', 'outcome.json'), 'utf8')).state], [false, 'submitted']);
}));

test('what was seen is kept over a real problem too, also when something is missing beside it', () => inWorld(async (world) => {
  const common = { manifest, transport: world.transport };
  await world.save(await world.step('begin', common));
  await world.save(await world.step('record', common));
  assert.equal((await world.step('dispatch', { ...common, action: 'submit', page: pageOf(manifest) })).ok, true);
  const finished = await world.step('finish', { applicationId: app, outcome: acknowledged(world), accounts: ['other@example.test'], file: null });
  assert.deepEqual([finished.ok, finished.missing, finished.reconcile], [false, undefined, true], finished.reason);
  assert.match(finished.reason, /not the one set up/);
  assert.equal(JSON.parse(readFileSync(join(world.root, 'proof', app, 'claim', 'outcome.json'), 'utf8')).state, 'submitted');
}));

test('an application ID that is none is refused by name', () => inWorld(async (world) => {
  const { transport } = world;
  for (const name of ['begin', 'record', 'dispatch']) names(await world.step(name, { manifest: {}, transport, action: 'submit' }), 'manifest.applicationId');
  for (const name of ['begin', 'record', 'dispatch']) {
    const refused = await world.step(name, { manifest: { applicationId: '../x' }, transport, action: 'submit' });
    assert.deepEqual([refused.ok, refused.reason.includes('`manifest.applicationId`')], [false, true], `${name}: ${refused.reason}`);
  }
  for (const name of ['finish', 'close', 'abort']) {
    const refused = await world.step(name, { applicationId: 'x', outcome: { kind: 'unknown' } });
    assert.deepEqual([refused.ok, refused.reason.includes('`applicationId`')], [false, true], `${name}: ${refused.reason}`);
  }
}));

test('a retry takes the manifest from where it was left, and refuses without one', () => inWorld(async (world) => {
  const common = { manifest, transport: world.transport };
  await world.save(await world.step('begin', common));
  await world.save(await world.step('abort', { applicationId: app, reason: 'changed' }));
  assert.equal((await world.step('close', { applicationId: app })).ok, true);
  const { reason, mailFirst } = await world.step('planRetry', { applicationId: app });
  assert.deepEqual([/Mail has not been checked/.test(reason), mailFirst], [true, [app]], 'nothing about the manifest');
  rmSync(join(world.root, 'proof', app, 'manifest.json'));
  const gone = await world.step('planRetry', { applicationId: app });
  assert.deepEqual([gone.ok, gone.missing], [false, undefined]);
  assert.match(gone.reason, /not on this computer any more/);
}));

test('every step names a missing run or read', () => inWorld(async (world) => {
  const env = { now: world.now(), lockRoot: world.lockRoot };
  for (const name of ['heartbeat', 'stop']) names(world.steps[name]({ root: world.root }, env), 'runId', 'accounts', 'file', 'tabs');
  names(world.steps.reconciled({ root: world.root }, env), 'runId', 'accounts', 'file', 'tabs', 'search');
  names(world.steps.stopped({}, { now: world.now(), lockRoot: world.lockRoot }), 'root', 'runId', 'accounts', 'file', 'tabs');
}));

test('the last check of the receipts asks for its mail search instead of calling it unfinished', () => inWorld(async (world) => {
  names(await world.step('reconciled'), 'search');
  names(await world.step('reconciled', { search: {} }), 'search.complete');
  for (const complete of ['true', 'false', 1, 0, {}, []]) names(await world.step('reconciled', { search: { complete } }), 'search.complete');
  assert.equal((await world.step('reconciled', { search: { complete: true } })).ok, true);
  const cut = await world.step('reconciled', { search: { complete: false } });
  assert.deepEqual([cut.ok, cut.screen.includes('Mail was not checked completely')], [true, true]);
}));

test('the batch steps name what they lack', () => inWorld(async (world) => {
  const cases = {
    offer: ['listId'], approve: ['listId', 'mode'], ready: ['batchId'], cancel: ['batchId'], next: ['mode'], block: ['site'],
    park: ['applicationIds', 'blocker', 'nextAction'], answer: ['answerId', 'value'], verify: ['applicationId', 'pageUrl', 'requestedAt'],
  };
  for (const [name, missing] of Object.entries(cases)) names(await world.step(name), ...missing);
  names(await world.step('park', { applicationIds: [ids.app.F], blocker: 'captcha' }), 'nextAction');
}));

test('preparing names what it lacks', async () => {
  const { reasons, status } = await prepare({ project: 'x', runId: ids.run });
  assert.equal(status, 'refused');
  for (const name of ['tabs', 'accounts', 'file', 'applicationId', 'posting', 'round']) assert.ok(reasons[0].includes(`\`${name}\``), reasons[0]);
  assert.match((await prepare({ posting: {} })).reasons[0], /`posting.url`, `posting.title`/);
});

test('a complete mail search without its messages is not taken as no answers', () => inWorld(async (world) => {
  const search = { complete: true, from: '2026-12-20T00:00:00Z', through: world.now() };
  names(await world.step('reconcile', { search }), 'messages');
  assert.equal((await world.step('reconcile', { search, messages: [] })).ok, true);
}));

test('park says which blockers it knows, and the skill lists them all', () => inWorld(async (world) => {
  for (const blocker of ['email', [], ['captcha', 'email'], 'historyRule', 'historyCoverage']) {
    const refused = await world.step('park', { applicationIds: [ids.app.F], blocker, nextAction: 'Later' });
    assert.equal(refused.ok, false);
    for (const name of PARKED_BY_AGENT) assert.ok(refused.reason.includes(name), refused.reason);
  }
  const paragraph = skill.split(/\r?\n\r?\n/).find((text) => text.startsWith('`park` is for'));
  for (const name of PARKED_BY_AGENT) assert.ok(paragraph.includes(`\`${name}\``), name);
}));

test('every skill links to the one rule on showing a screen', () => {
  assert.match(read('shared/output.md'), /^## Showing a `screen`$/m);
  // The check for receipts prints one of its own, wherever a run asks for it.
  for (const part of ['## Finish the rest', '## Ending a run']) {
    assert.match(skill.split(part)[1].split('\n## ')[0].replace(/\s+/g, ' '), /`tapjob-track`[^.]*`screen`/, part);
  }
  for (const name of ['setup', 'find', 'apply', 'track', 'status']) assert.ok(read(`tapjob-${name}/SKILL.md`).includes('](../shared/output.md'), name);
});

test('every step that searches mail links to the one rule on it', () => {
  const rule = read('shared/operations.md').split('## Searching mail')[1].split('\n## ')[0];
  assert.match(rule, /Never list the mailbox/);
  for (const [path, part] of [['tapjob-find/SKILL.md', '## Sources'], ['tapjob-find/SKILL.md', '## Earlier applications'], ['tapjob-track/SKILL.md', '## Steps'], ['tapjob-apply/SKILL.md', '## Email verification']]) {
    assert.ok(read(path).split(part)[1].split('\n## ')[0].includes('operations.md#searching-mail'), `${path} ${part}`);
  }
});

test('the skills say which alerts are read, that there may be none, and where the receipt check is shown', () => {
  const part = (path, from) => read(path).split(from)[1].split('\n## ')[0].replace(/\s+/g, ' ');
  for (const [path, from] of [['tapjob-find/SKILL.md', '## Sources'], ['tapjob-setup/SKILL.md', '`alerts`: `']]) assert.match(part(path, from), /[Oo]nly LinkedIn and Indeed alerts are read/, path);
  assert.match(part('tapjob-find/SKILL.md', '## Sources'), /[Ll]eave `alerts` out when/);
  assert.match(part('tapjob-apply/SKILL.md', '## Apply to all'), /1\. `start` a run\. Only if it lists `unfinished` or `mailFirst`, settle those with `tapjob-track` and show its `screen`/);
});

test('the submit guide names each step’s own inputs in its table', () => {
  const row = (name) => guide.split(/\r?\n/).find((line) => line.startsWith(`| \`${name}\` |`));
  for (const name of ['begin', 'record', 'dispatch']) for (const input of ['applicationId', 'transport', 'posting']) assert.ok(row(name).includes(`\`${input}\``), `${name}: ${input}`);
  for (const input of ['action', 'page', 'message']) assert.ok(row('dispatch').includes(`\`${input}\``), input);
});

test('every skill that hands rows over links to the one rule, which allows no file', () => {
  const text = (path) => readFileSync(new URL(`../skills/${path}`, import.meta.url), 'utf8');
  for (const path of ['tapjob-setup/SKILL.md', 'tapjob-status/SKILL.md', 'tapjob-find/SKILL.md', 'tapjob-apply/prepare/prepare.md']) {
    assert.match(text(path), /shared\/steps\.md#passing-the-rows/, path);
  }
  const rule = text('shared/steps.md').split('## Passing the rows')[1];
  assert.match(rule, /Never put them in a file, not even a temporary one/);
});
