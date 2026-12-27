// What the agent forgot to read is its own to add: every script names it in
// `missing`, alike, and prints no screen. What is wrong with the Sheet or the
// account is for the person. And the inputs the skills show as examples are
// ones the scripts accept.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempFolder } from '../practice/temp.mjs';
import { changedRead } from '../practice/agent/world.mjs';
import { snapshot, ids, NOW } from '../skills/shared/fixtures/records.mjs';
import { TABS } from '../skills/shared/lib/schema.mjs';
import { fileLacks, trashStatus } from '../skills/shared/lib/sheet-file.mjs';
import { assemblePages } from '../skills/shared/lib/table.mjs';

const skills = fileURLToPath(new URL('../skills/', import.meta.url));
const ME = 'person@example.test';
const binding = { profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true };
const TITLE = 'Tapjob - Someone';
const hit = { id: ids.sheet, title: TITLE };
const search = (trashed, files) => ({ query: `name = '${TITLE}' and trashed = ${trashed}`, pages: [{ pageToken: null, files, nextPageToken: null }] });
const searches = { active: search(false, [hit]), trashed: search(true, []) };
const file = { ...hit, shared: false, permissions: [{ type: 'user', role: 'owner', emailAddress: ME }], searches };

const base = tempFolder('tapjob-missing-');
const root = join(base, 'project');
mkdirSync(join(root, '.tapjob'), { recursive: true });
writeFileSync(join(root, '.tapjob', 'binding.json'), JSON.stringify(binding));

// Its own home, so that no lock is left among the person's.
const run = (script, args, input) => {
  const { stdout, stderr } = spawnSync(process.execPath, [join(skills, script), ...args], { cwd: root, env: { ...process.env, HOME: base, USERPROFILE: base }, input: JSON.stringify(input), encoding: 'utf8' });
  assert.ok(stdout, stderr);
  try {
    return JSON.parse(stdout);
  } catch {
    return { ok: false, screen: stdout };
  }
};
const steps = { root, runId: ids.run, mode: 'here', search: { complete: false } };
const SKILLS = {
  find: (reads) => run('tapjob-find/scripts/find.mjs', ['check'], { root, ...reads }),
  status: (reads) => run('tapjob-status/scripts/status.mjs', [], { root, ...reads }),
  track: (reads) => run('tapjob-track/scripts/track.mjs', [], { ...reads, ...steps, step: 'searches' }),
  batch: (reads) => run('tapjob-apply/scripts/apply.mjs', [], { ...reads, ...steps, step: 'next' }),
  submit: (reads) => run('tapjob-apply/submit/scripts/submit.mjs', [], { ...reads, ...steps, step: 'stop' }),
  prepare: (reads) => {
    const { status, reasons, missing } = run('tapjob-apply/prepare/cli.mjs', [], { ...reads, project: root, runId: ids.run, applicationId: ids.app.F, posting: { url: 'x', title: 'x' }, round: 1 });
    return { ok: status !== 'refused', reason: reasons[0], missing };
  },
};
const { tabs } = snapshot();
const reads = { now: NOW, binding, accounts: [ME], file, tabs };
const jobs = (change) => ({ tabs: { ...tabs, Jobs: { pages: tabs.Jobs.pages.map(change) } } });

test('every skill names a forgotten read alike and shows the person nothing', () => {
  const cases = {
    'no search for the trash': [{ file: { ...file, searches: undefined } }, ['file.searches']],
    'only the first search': [{ file: { ...file, searches: { active: searches.active } } }, ['file.searches.trashed']],
    'an unread next page': [{ file: { ...file, searches: { ...searches, active: { ...searches.active, pages: [{ files: [hit], nextPageToken: 'p2' }] } } } }, ['file.searches.active']],
    'no list of permissions': [{ file: { ...file, permissions: undefined } }, ['file.permissions']],
    'no file': [{ file: undefined }, ['file']],
    'no accounts': [{ accounts: undefined }, ['accounts']],
    'no grid count': [jobs(({ grid, ...page }) => page), ['tabs.Jobs.pages.grid']],
    'a tab not read': [{ tabs: { ...tabs, Jobs: undefined } }, ['tabs.Jobs']],
    'no tabs': [{ tabs: undefined }, ['tabs']],
  };
  for (const [name, [over, missing]] of Object.entries(cases)) {
    for (const [skill, call] of Object.entries(SKILLS)) {
      const result = call({ ...reads, ...over });
      assert.deepEqual([result.ok, result.missing, result.screen], [false, missing, undefined], `${skill}: ${name}: ${result.reason ?? result.screen}`);
    }
  }
});

test('what is really wrong with the Sheet or the account is for the person', () => {
  const cases = {
    'in the trash': [{ file: { ...file, searches: { active: search(false, []), trashed: search(true, [hit]) } } }, /in the trash/],
    'in both searches': [{ file: { ...file, searches: { active: search(false, [hit]), trashed: search(true, [hit]) } } }, /trash is unknown/],
    'shared': [{ file: { ...file, permissions: [...file.permissions, { type: 'anyone', role: 'reader' }] } }, /shared/],
    'another Sheet': [{ file: { ...file, id: 'another' } }, /not the bound Sheet/],
    'the wrong account': [{ accounts: ['other@example.test'] }, /not the one set up/],
    'two accounts': [{ accounts: [ME, 'other@example.test'] }, /More than one account/],
  };
  for (const [name, [over, reason]] of Object.entries(cases)) {
    for (const [skill, call] of Object.entries(SKILLS)) {
      const result = call({ ...reads, ...over });
      assert.deepEqual([result.ok, result.missing], [false, undefined], `${skill}: ${name}`);
      assert.match(result.screen ?? result.reason, reason, `${skill}: ${name}`);
      if (['find', 'status', 'track'].includes(skill)) assert.match(result.screen, /What you can do next/, `${skill}: ${name}`);
    }
  }
});

test('the rehearsal knows a tab that changed during the read by what each script prints', () => {
  const changed = jobs((page) => ({ ...page, ...(page.grid && { grid: { before: page.grid.before, after: page.grid.after + 1 } }) }));
  for (const [skill, call] of Object.entries(SKILLS)) {
    const result = call({ ...reads, ...changed });
    // Status prints its screen as plain text, the others answer in JSON.
    const known = (one) => changedRead(skill === 'status' ? { name: 'tapjob-status/scripts/status.mjs', answer: null, out: one.screen } : { name: `tapjob-${skill}/scripts/${skill}.mjs`, answer: one, out: JSON.stringify(one) });
    assert.deepEqual([result.ok, result.missing, known(result)], [false, undefined, true], `${skill}: ${result.reason ?? result.screen}`);
    const cut = call({ ...reads, ...jobs(({ grid, ...page }) => page) });
    assert.equal(known(cut), false, skill);
    const wrong = call({ ...reads, accounts: ['other@example.test'] });
    assert.equal(known(wrong), false, skill);
  }
  // The same words inside another refusal are no changed read: a name in it, such
  // as a source's, may hold any.
  const said = 'The Jobs tab changed during the read. Read all step inputs again, then retry.';
  for (const reason of [`Pass 2 of the source "${said}" names no search.`, `${said} is not a planned source.`, `Unknown source: ${said}`, `- Unknown source: ${said}`, `- ${said} · 0 new`, `The Other tab changed during the read. Read all step inputs again, then retry.`, `Two sources:\n${said}\nand another`, `- ${said}`, `Unknown source:\n- ${said}`]) {
    assert.equal(changedRead({ name: 'tapjob-find/scripts/find.mjs', answer: { reason }, out: '' }), false, reason);
  }
});

// ---- The examples in the skills ----

const guides = readdirSync(skills, { recursive: true }).map((name) => name.replaceAll('\\', '/')).filter((name) => name.endsWith('.md'));
const examples = guides.flatMap((guide) => [...readFileSync(join(skills, guide), 'utf8').replaceAll('\r', '').matchAll(/^( *)```json\n([\s\S]*?)^\1```$/gm)].map(([, , text]) => {
  // "…" stands for one value. A block may also show a single field.
  const whole = text.trimStart().startsWith('{') ? text : `{${text}}`;
  return { guide, value: JSON.parse(whole.replaceAll('…', 'x')) };
}));
const every = (value, name, found = []) => {
  if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      if (key === name) found.push(inner);
      every(inner, name, found);
    }
  }
  return found;
};

test('each example of `file` is what Drive reports, and passes the check', () => {
  const files = examples.flatMap(({ guide, value }) => [...every(value, 'file'), ...(value.permissions ? [value] : [])].map((one) => [guide, one]));
  assert.deepEqual([...new Set(files.map(([guide]) => guide))].sort(), ['shared/connected-tools.md', 'tapjob-find/SKILL.md', 'tapjob-status/SKILL.md']);
  for (const [guide, one] of files) {
    assert.deepEqual([fileLacks(one), trashStatus(one)], [[], false], guide);
    for (const name of ['owner', 'sharedWith', 'trashed']) assert.equal(name in one, false, `${guide}: Drive reports no ${name}`);
  }
});

test('each example of a tab is a whole read', () => {
  let seen = 0;
  for (const { guide, value } of examples) {
    for (const pages of every(value, 'pages').filter((list) => list.some((page) => 'startRow' in page))) {
      seen += 1;
      assert.ok(assemblePages('Jobs', pages).length > 0, guide);
    }
  }
  assert.equal(seen, 4);
});

test('each example of an input holds what its script asks for', () => {
  const shown = (guide, key) => examples.find((one) => one.guide === guide && key in one.value).value;
  const own = (guide, key) => {
    const { root: _, binding: __, accounts, sheetId, file: seen, tabs: read, ...rest } = shown(guide, key);
    return rest;
  };
  const find = shown('tapjob-find/SKILL.md', 'accounts');
  assert.deepEqual(Object.keys(find), ['root', 'binding', 'accounts', 'file', 'tabs']);
  assert.ok('root' in shown('tapjob-status/SKILL.md', 'accounts'));
  assert.deepEqual(Object.keys(find.tabs), ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies']);
  for (const [guide, key] of [['shared/steps.md', 'sheetId'], ['tapjob-status/SKILL.md', 'accounts'], ['tapjob-find/SKILL.md', 'accounts']]) for (const tab of Object.keys(shown(guide, key).tabs)) assert.ok(Object.hasOwn(TABS, tab), guide);
  // Each is refused for something other than an input it lacks: its values are no real ones.
  const refused = (result, name) => assert.deepEqual([result.missing, /not JSON|Unknown step/.test(result.reason)], [undefined, false], `${name}: ${result.reason}`);
  refused(run('tapjob-find/scripts/find.mjs', ['plan'], { ...reads, ...own('tapjob-find/SKILL.md', 'candidates'), root }), 'plan');
  refused(run('tapjob-find/scripts/find.mjs', ['plan'], { ...reads, ...own('tapjob-find/SKILL.md', 'candidates'), history: shown('tapjob-find/SKILL.md', 'history').history, root }), 'plan with history');
  const beaten = run('tapjob-track/scripts/track.mjs', [], { ...reads, ...own('shared/steps.md', 'step'), root });
  refused(beaten, 'heartbeat');
  refused({ ...run('tapjob-apply/prepare/cli.mjs', [], { ...reads, ...own('tapjob-apply/prepare/prepare.md', 'posting'), project: root }), reason: 'x' }, 'prepare');
  assert.equal(run('tapjob-status/scripts/status.mjs', [], { ...reads, ...own('tapjob-status/SKILL.md', 'view'), root }).missing, undefined);
});
