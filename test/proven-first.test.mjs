// A problem already proven by what a step was given comes before anything it was
// not given: it is for the person, however much is missing. Every real problem is
// crossed here with every missing input, through each command line and setup.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempFolder } from '../practice/temp.mjs';
import { snapshot, ids, NOW } from '../skills/shared/fixtures/records.mjs';
import { planSetup, CAPABILITIES } from '../skills/tapjob-setup/scripts/setup.mjs';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { acquireLocalLock } from '../skills/shared/lib/local-lock.mjs';

const skills = fileURLToPath(new URL('../skills/', import.meta.url));
const ME = 'person@example.test';
const OTHER = 'other@example.test';
const binding = { bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true };
const TITLE = 'Tapjob - Someone';
const hit = { id: ids.sheet, title: TITLE };
const owner = { type: 'user', role: 'owner', emailAddress: ME };
const search = (trashed, files) => ({ query: `name = '${TITLE}' and trashed = ${trashed}`, pages: [{ pageToken: null, files, nextPageToken: null }] });
const file = { ...hit, shared: false, permissions: [owner], searches: { active: search(false, [hit]), trashed: search(true, []) } };
const { tabs } = snapshot();
// Another Drive app gives these plain values instead.
const plain = { id: ids.sheet, owner: ME, sharedWith: [], trashed: false };

// [what is wrong, what proves it, why it stops, whom it does not stop]
const of = (over) => (i) => { Object.assign(i.file, over); };
const cell = (i, tab, change) => { i.tabs[tab].pages[0].values = structuredClone(i.tabs[tab].pages[0].values); change(i.tabs[tab].pages[0].values); };
const profile = (key, value) => (i) => cell(i, 'Profile', (rows) => { rows.find((r) => r[rows[0].indexOf('key')] === key)[rows[0].indexOf('value')] = value; });
const PROBLEMS = {
  'two accounts': [(i) => { i.accounts = [ME, OTHER]; }, ['accounts'], /More than one account/, ['setup']],
  'another account and one not read': [(i) => { i.accounts = [OTHER, '']; }, ['accounts'], /More than one account|accounts connected/],
  'the wrong account': [(i) => { i.accounts = [OTHER]; }, ['accounts', 'mailbox'], /not the one set up|not connected to both/],
  'another Sheet': [of({ id: 'another' }), ['file.id'], /not the bound Sheet/],
  'shared, and nobody listed': [of({ shared: true, permissions: undefined }), ['file.shared'], /shared/],
  'shared, with an empty list': [of({ shared: true, permissions: [] }), ['file.shared'], /shared/],
  'shared, and only the owner listed': [of({ shared: true }), ['file.shared'], /shared/],
  'shared by link': [of({ permissions: [owner, { type: 'anyone', role: 'reader' }] }), ['file.permissions'], /shared/],
  'shared, by its own list': [of({ sharedWith: [OTHER] }), ['file.sharedWith'], /shared/],
  'only a writer listed': [of({ permissions: [{ ...owner, role: 'writer' }] }), ['file.permissions'], /shared/],
  'another owner': [of({ permissions: [{ ...owner, emailAddress: OTHER }] }), ['file.permissions', 'mailbox'], /owned by another/],
  'a deleted owner': [of({ permissions: [{ ...owner, deleted: true }] }), ['file.permissions'], /owned by another/],
  'a group as owner': [of({ permissions: [{ ...owner, type: 'group' }] }), ['file.permissions'], /owned by another/],
  'two owners': [of({ permissions: [owner, { ...owner, emailAddress: OTHER }] }), ['file.permissions'], /owned by another/],
  'in the trash, by search': [(i) => { i.file.searches = { active: search(false, []), trashed: search(true, [hit]) }; }, ['file.searches.trashed'], /in the trash/],
  'in the trash, by its own word': [(i) => { Object.assign(i.file, { trashed: true, searches: undefined }); }, ['file.trashed'], /in the trash/],
  'in both searches': [(i) => { i.file.searches.trashed = search(true, [hit]); }, ['file.searches.trashed'], /trash/],
  'in neither search': [(i) => { i.file.searches.active = search(false, []); }, ['file.title', 'file.searches.active', 'file.searches.trashed'], /trash is unknown/],
  'found under another name': [(i) => { i.file.searches.active = search(false, [{ ...hit, title: 'Renamed' }]); }, ['file.title', 'file.searches.active'], /trash is unknown/],
  'plain: another owner': [(i) => { i.file = { ...plain, owner: OTHER }; }, ['file.owner', 'mailbox'], /owned by another/],
  'plain: shared': [(i) => { i.file = { ...plain, sharedWith: [OTHER] }; }, ['file.sharedWith'], /shared/],
  'plain: in the trash': [(i) => { i.file = { ...plain, trashed: true }; }, ['file.trashed'], /in the trash/],
  'another machine writes': [profile('writerDevice', ids.otherDevice), ['tabs.Profile'], /Another machine|another machine/, ['status']],
  'another profile': [profile('profileId', ids.make(900)), ['tabs.Profile'], /another profile/],
  'a newer Sheet': [profile('schemaVersion', '9'), ['tabs.Profile'], /schema 9/],
  'a lost column': [(i) => cell(i, 'Jobs', (rows) => { rows[0][rows[0].indexOf('title')] = 'x'; }), ['tabs.Profile', 'tabs.Jobs'], /"title" column|its headers/],
};

// [what was not given, how]
const drop = (path) => (i) => {
  const parts = path.split('.');
  const last = parts.pop();
  const at = parts.reduce((value, key) => value?.[key], i);
  if (at) delete at[last];
};
const MISSING = {
  ...Object.fromEntries(['accounts', 'file', 'file.id', 'file.title', 'file.shared', 'file.permissions', 'file.sharedWith', 'file.owner', 'file.trashed', 'file.searches', 'file.searches.active', 'file.searches.trashed',
    'tabs', 'tabs.Profile', 'tabs.Jobs', 'tabs.Answers'].map((path) => [path, drop(path)])),
  'tabs.Answers.grid': (i) => { for (const page of i.tabs.Answers.pages) delete page.grid; },
  'the step’s own input': (i) => { i.bare = true; },
};
// The check needs something that is not there any more. The right account is in
// the Profile; only setup knows it without.
const undone = (proof, gone, name) => proof.filter((path) => name !== 'setup' || path !== 'mailbox').map((path) => (path === 'mailbox' ? 'tabs.Profile' : path))
  .some((path) => path === gone || path.startsWith(`${gone}.`));

const sandbox = tempFolder('tapjob-proven-');
const root = join(sandbox, 'project');
mkdirSync(join(root, '.tapjob'), { recursive: true });
writeFileSync(join(root, '.tapjob', 'binding.json'), JSON.stringify(binding));
const run = (script, args, input) => new Promise((resolve, reject) => {
  // Its own home, so that no lock is left among the person's.
  const child = spawn(process.execPath, [join(skills, script), ...args], { cwd: root, env: { ...process.env, HOME: sandbox, USERPROFILE: sandbox } });
  let out = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', (text) => { out += text; });
  child.stderr.setEncoding('utf8').on('data', (text) => { errors += text; });
  child.on('error', reject).on('close', () => {
    if (!out) return reject(new Error(errors));
    try { resolve(JSON.parse(out)); } catch { resolve({ ok: false, screen: out }); }
  });
  child.stdin.end(JSON.stringify(input));
});
const step = (script, name, own) => ({ bare, ...reads }) => run(script, [], { ...reads, step: name, root, runId: ids.run, ...(!bare && own) });
const LINES = {
  find: ({ bare, ...reads }) => run('tapjob-find/scripts/find.mjs', ['trim'], { root, ...reads, runId: ids.run, ...(!bare && { listId: ids.make(901) }) }),
  status: ({ bare, ...reads }) => run('tapjob-status/scripts/status.mjs', [], { root, ...reads }),
  track: step('tapjob-track/scripts/track.mjs', 'reconciled', { search: { complete: false } }),
  batch: step('tapjob-apply/scripts/apply.mjs', 'next', { mode: 'here' }),
  submit: step('tapjob-apply/submit/scripts/submit.mjs', 'begin', { manifest: { applicationId: ids.app.F }, transport: { name: 'x', singleAction: true, automaticRetries: false } }),
  prepare: async ({ bare, ...reads }) => {
    const { status, reasons, missing } = await run('tapjob-apply/prepare/cli.mjs', [], { ...reads, project: root, runId: ids.run, applicationId: ids.app.F, ...(!bare && { posting: { url: 'x', title: 'x' }, round: 1 }) });
    return { ok: status !== 'refused', reason: reasons[0], missing };
  },
};

const project = join(root, 'setup');
mkdirSync(join(project, '.tapjob'), { recursive: true });
writeFileSync(join(project, '.tapjob', 'install.json'), JSON.stringify({ revision: 'a'.repeat(40), entries: { shared: true, 'tapjob-setup': true } }));
writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify({ ...binding, mailbox: ME }));
const setup = ({ bare, accounts, ...reads }) => {
  const input = { ...reads, project, capabilities: CAPABILITIES, interpretsInput: false, tabNames: reads.tabs && Object.keys(tabs), accounts: { gmail: accounts, drive: accounts } };
  const { step: got, screen, need } = planSetup(input, { lockRoot: join(root, 'locks'), now: NOW });
  return { ok: got !== 'blocked', screen, reason: need, missing: got === 'need' ? [need] : undefined };
};

// What a search leaves out of a pass or of a posting it read. This run holds both
// locks, so that nothing else stops it before that is noticed.
const lockRoot = join(root, 'find-locks');
acquireLocalLock(ids.sheet, { deviceId: ids.device, runId: ids.run }, { root: lockRoot, now: NOW });
const held = (rows) => {
  const value = rows[0].indexOf('value');
  rows.find((row) => row[0] === 'search')[value] = JSON.stringify({ titles: ['Role'], locations: ['Remote'], payFloor: null, skipEmployers: [] });
  rows.push(['lock', JSON.stringify({ device: ids.device, run: ids.run, epoch: 1, start: NOW, heartbeat: NOW }), ...rows[0].slice(2).map(() => '')]);
};
const searching = (own) => ({ bare, ...reads }) => {
  const input = structuredClone(reads);
  if (input.tabs?.Profile) cell(input, 'Profile', held);
  return find('plan', { ...input, runId: ids.run, width: 'everything', ...(!bare && { sources: ['careers'] }), candidates: [], ...own }, { lockRoot });
};
const FOUND = {
  source: 'careers', pass: 1, sourceKind: 'careers', employer: 'Example', title: 'Role', url: 'https://jobs.example.test/901', destination: { trusted: true, open: true }, checkedAt: NOW,
  titleMatch: 'yes', locationMatch: 'yes', eligibility: [], fit: 'strong', reason: 'x',
};
const SEARCHING = {
  'find, a pass without its time': searching({ passes: [{ source: 'careers', pass: 1, query: 'x', complete: true }] }),
  'find, a posting without what it asks for': searching({ candidates: [FOUND] }),
};

const base = () => structuredClone({ now: NOW, binding, accounts: [ME], file, tabs });
const cells = Object.entries(PROBLEMS).flatMap(([problem, [make, proof, reason, spared = []]]) => [['nothing', () => {}], ...Object.entries(MISSING)].map(([gone, take]) => {
  const input = base();
  make(input);
  take(input);
  return { problem, gone, input, reason, spared, proof };
}));

function judge(name, { problem, gone, reason, proof }, result) {
  const where = `${name}: ${problem}, without ${gone}: ${result.screen ?? result.reason}`;
  if (undone(proof, gone, name)) {
    // No list of others at all is what most Drive apps give.
    if (gone === 'file.sharedWith' && !problem.startsWith('plain')) return;
    // Nothing given proves it now. Only then does the agent hear of the gap alone.
    assert.ok(result.missing?.length && (result.screen === undefined || name === 'setup'), where);
    return;
  }
  assert.deepEqual([result.ok, result.missing], [false, undefined], where);
  assert.match(result.screen ?? result.reason, reason, where);
  if (['find', 'status', 'track', 'setup', ...Object.keys(SEARCHING)].includes(name)) assert.match(result.screen, /What you can do next/, where);
}

test('a proven problem stops every command line, whatever else is missing', async () => {
  const jobs = Object.entries(LINES).flatMap(([name, call]) => cells.filter((one) => !one.spared.includes(name)).map((one) => ({ name, call, one })));
  const faults = [];
  await Promise.all(Array.from({ length: availableParallelism() }, async () => {
    for (let job = jobs.pop(); job; job = jobs.pop()) {
      const { name, call, one } = job;
      const result = await call(one.input);
      try { judge(name, one, result); } catch (error) { faults.push(error.message.split('\n')[0]); }
    }
  }));
  assert.deepEqual(faults.sort(), []);
});

test('a heading that was emptied or changed stops every skill, with the cell to repair and nothing to write', async () => {
  const lock = JSON.stringify({ device: ids.device, run: ids.run, epoch: 1, start: NOW, heartbeat: NOW });
  for (const [tab, column, now, repair] of [['Profile', 'key', '', /Cell A1 is empty\. Let the person type key there/], ['Jobs', 'title', 'Role', /Do not type over anything in row 1\. Undo/]]) {
    for (const [name, call] of Object.entries({ ...LINES, setup })) {
      const input = base();
      cell(input, 'Profile', (rows) => { rows.push(['lock', lock, '', '', '']); });
      cell(input, tab, (rows) => { rows[0][rows[0].indexOf(column)] = now; });
      const result = await call(input);
      assert.equal(result.ok, false, `${name}: ${tab}`);
      assert.match((result.screen ?? result.reason).replace(/\\/g, ''), repair, `${name}: ${tab}`);
      for (const list of ['updates', 'update', 'appends', 'rows', 'writes', 'ops', 'missing']) assert.equal(result[list], undefined, `${name}: ${tab}: ${list}`);
    }
  }
});

test('a proven problem stops setup, whatever else is missing', () => {
  const faults = [];
  for (const one of cells.filter(({ spared, gone }) => !spared.includes('setup') && !['file', 'file.id', 'accounts'].includes(gone))) {
    try { judge('setup', one, setup(one.input)); } catch (error) { faults.push(error.message.split('\n')[0]); }
  }
  assert.deepEqual(faults, []);
});

test('a proven problem stops a search, whatever a pass or a posting lacks', () => {
  for (const [name, call] of Object.entries(SEARCHING)) {
    // Alone, the gap is for the agent.
    const { missing, screen } = call(base());
    assert.deepEqual([missing?.length > 0, screen], [true, undefined], name);
    const faults = [];
    for (const one of cells) {
      try { judge(name, one, call(one.input)); } catch (error) { faults.push(error.message.split('\n')[0]); }
    }
    assert.deepEqual(faults, []);
  }
});
