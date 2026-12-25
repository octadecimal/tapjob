// Every repository, remote and project here is a temporary fixture.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { install, rollback, update, verify } from './tapjob-install.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tapjob-install-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

function write(base, files) {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(base, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

const skill = (name, note = 'v1') => `---\nname: ${name}\ndescription: Use when testing.\n---\n${note} [shared](../shared/output.md)\n`;

function commit(source, files, message = 'change') {
  write(source, files);
  git(source, 'add', '-A');
  git(source, 'commit', '-qm', message);
  git(source, 'push', '-q', 'origin', 'main');
  return git(source, 'rev-parse', 'HEAD');
}

let count = 0;
function fixture() {
  const base = path.join(root, `case-${++count}`);
  const remote = path.join(base, 'remote.git');
  const source = path.join(base, 'source');
  const clone = path.join(base, 'clone');
  const data = path.join(base, 'project');
  fs.mkdirSync(data, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['init', '-q', '-b', 'main', source], { stdio: 'ignore' });
  git(source, 'remote', 'add', 'origin', remote);
  const first = commit(source, {
    'install/tapjob-install.mjs': '// stands in for the installer\n',
    'install/schema-compat.json': '{"schemaVersions":[1]}\n',
    'skills/tapjob-status/SKILL.md': skill('tapjob-status'),
    'skills/tapjob-find/SKILL.md': skill('tapjob-find'),
    'skills/tapjob-apply/prepare/notes.md': 'not yet a skill\n',
    'skills/shared/output.md': 'shared v1\n',
    'owner/tapjob-keys/SKILL.md': skill('tapjob-keys'),
  });
  execFileSync('git', ['clone', '-q', remote, clone], { stdio: 'ignore' });
  write(data, { 'proof/app-1/confirmation.txt': 'keep me', 'binding.json': '{"sheet":"fixture"}' });
  return { base, remote, source, clone, data, first, options: { clone, data, origin: remote, sheetSchema: 1 } };
}

const skillsDir = (data) => path.join(data, '.agents', 'skills');
// Git may check fixtures out with CRLF on Windows.
const text = (file) => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const read = (data, name) => text(path.join(skillsDir(data), name));
const discovered = (data) =>
  fs.readdirSync(skillsDir(data)).filter((name) => fs.existsSync(path.join(skillsDir(data), name, 'SKILL.md'))).sort();
const personal = (data) =>
  ['proof/app-1/confirmation.txt', 'binding.json'].map((name) => text(path.join(data, name))).join('|');
const intact = 'keep me|{"sheet":"fixture"}';
const noLinks = () => {
  throw Object.assign(new Error('linking is unavailable'), { code: 'EPERM' });
};

for (const mode of ['link', 'copy']) {
  const extra = mode === 'copy' ? { link: noLinks } : {};

  test(`${mode}: two fresh projects discover only member skills and reach shared references`, () => {
    const f = fixture();
    const second = path.join(f.base, 'second');
    fs.mkdirSync(second);
    for (const data of [f.data, second]) {
      const result = install({ ...f.options, data, ...extra });
      assert.equal(result.mode, mode);
      assert.equal(result.revision, f.first);
      assert.deepEqual(discovered(data), ['tapjob-find', 'tapjob-status']);
      assert.deepEqual(fs.readdirSync(skillsDir(data)).sort(), ['shared', 'tapjob-find', 'tapjob-status']);
      assert.equal(read(data, 'tapjob-status/../shared/output.md'), 'shared v1\n');
      assert.deepEqual(result.skipped, ['tapjob-apply']);
    }
    assert.equal(personal(f.data), intact);
  });

  test(`${mode}: update refreshes the whole set and rollback restores it`, () => {
    const f = fixture();
    install({ ...f.options, ...extra });
    const next = commit(f.source, {
      'skills/tapjob-status/SKILL.md': skill('tapjob-status', 'v2'),
      'skills/shared/output.md': 'shared v2\n',
      'skills/tapjob-track/SKILL.md': skill('tapjob-track'),
    });
    const updated = update({ clone: f.clone, data: f.data, sheetSchema: 1, idle: true, ...extra });
    assert.equal(updated.revision, next);
    assert.equal(updated.previous, f.first);
    assert.match(read(f.data, 'tapjob-status/SKILL.md'), /v2/);
    assert.deepEqual(discovered(f.data), ['tapjob-find', 'tapjob-status', 'tapjob-track']);

    const restored = rollback({ clone: f.clone, data: f.data, to: f.first, sheetSchema: 1, idle: true, ...extra });
    assert.equal(restored.revision, f.first);
    assert.equal(git(f.clone, 'rev-parse', 'HEAD'), f.first);
    assert.equal(read(f.data, 'shared/output.md'), 'shared v1\n');
    assert.deepEqual(discovered(f.data), ['tapjob-find', 'tapjob-status']);
    assert.equal(personal(f.data), intact);
    assert.equal(verify({ clone: f.clone, data: f.data }).revision, f.first);
    assert.equal(git(f.clone, 'status', '--porcelain'), '');
  });

  test(`${mode}: a switch that fails restores the previous revision and skills`, () => {
    const f = fixture();
    install({ ...f.options, ...extra });
    commit(f.source, { 'skills/tapjob-status/SKILL.md': skill('tapjob-status', 'v2') });
    let renames = 0;
    const rename = (from, to) => {
      if (++renames === 4) throw new Error('fixture: file in use');
      fs.renameSync(from, to);
    };
    assert.throws(
      () => update({ clone: f.clone, data: f.data, sheetSchema: 1, idle: true, rename, ...extra }),
      /file in use/,
    );
    assert.equal(git(f.clone, 'rev-parse', 'HEAD'), f.first);
    assert.match(read(f.data, 'tapjob-status/SKILL.md'), /v1/);
    assert.equal(verify({ clone: f.clone, data: f.data }).revision, f.first);
    assert.equal(personal(f.data), intact);
  });
}

test('an incompatible schema is refused before anything changes', () => {
  const f = fixture();
  install(f.options);
  commit(f.source, { 'install/schema-compat.json': '{"schemaVersions":[2]}\n' });
  assert.throws(() => update({ clone: f.clone, data: f.data, sheetSchema: 1, idle: true }), /schema 1/);
  assert.equal(git(f.clone, 'rev-parse', 'HEAD'), f.first);
  assert.equal(verify({ clone: f.clone, data: f.data }).revision, f.first);
  assert.equal(personal(f.data), intact);
  assert.throws(() => install({ ...fixture().options, sheetSchema: 9 }), /schema 9/);
});

test('a second project catches up with install after another one updated the checkout', () => {
  const f = fixture();
  const second = path.join(f.base, 'second');
  fs.mkdirSync(second);
  install({ ...f.options, link: noLinks });
  install({ ...f.options, data: second, link: noLinks });
  const next = commit(f.source, { 'skills/shared/output.md': 'shared v2\n' });
  update({ clone: f.clone, data: f.data, sheetSchema: 1, idle: true, link: noLinks });
  assert.throws(() => verify({ clone: f.clone, data: second }), /installed revision/);
  assert.equal(install({ ...f.options, data: second, idle: true, link: noLinks }).revision, next);
  assert.equal(read(second, 'shared/output.md'), 'shared v2\n');
});

test('rollback never lands on a revision that has no installer', () => {
  const f = fixture();
  git(f.source, 'rm', '-q', 'install/tapjob-install.mjs');
  const bare = commit(f.source, {});
  const next = commit(f.source, { 'install/tapjob-install.mjs': '// back\n' });
  git(f.clone, 'pull', '-q', '--ff-only');
  install(f.options);
  assert.throws(() => rollback({ ...f.options, to: bare, idle: true }), /installer/);
  assert.equal(verify(f.options).revision, next);
});

test('update needs an idle attestation and a stated schema', () => {
  const f = fixture();
  install(f.options);
  assert.throws(() => update({ clone: f.clone, data: f.data, sheetSchema: 1 }), /idle/);
  assert.throws(() => update({ clone: f.clone, data: f.data, idle: true }), /schema/);
  assert.throws(() => install({ ...f.options }), /idle/);
});

test('a failed fetch leaves the installed set alone', () => {
  const f = fixture();
  install(f.options);
  fs.renameSync(f.remote, `${f.remote}.gone`);
  assert.throws(() => update({ clone: f.clone, data: f.data, sheetSchema: 1, idle: true }));
  assert.equal(verify({ clone: f.clone, data: f.data }).revision, f.first);
  assert.equal(personal(f.data), intact);
});

test('a dirty checkout, another origin and diverged history are refused', () => {
  const dirty = fixture();
  write(dirty.clone, { 'stray.txt': 'x' });
  assert.throws(() => install(dirty.options), /clean/);

  const other = fixture();
  assert.throws(() => install({ ...other.options, origin: 'https://example.invalid/other.git' }), /origin/);
  install(other.options);
  git(other.clone, 'remote', 'set-url', 'origin', other.source);
  assert.throws(() => update({ clone: other.clone, data: other.data, sheetSchema: 1, idle: true }), /origin/);

  const diverged = fixture();
  install(diverged.options);
  write(diverged.clone, { 'local.txt': 'x' });
  git(diverged.clone, 'add', '-A');
  git(diverged.clone, 'commit', '-qm', 'local');
  assert.throws(() => update({ clone: diverged.clone, data: diverged.data, sheetSchema: 1, idle: true }), /installed revision/);
});

test('a read-only remote is only ever read', () => {
  const f = fixture();
  write(f.remote, { 'hooks/pre-receive': '#!/bin/sh\nexit 1\n' });
  fs.chmodSync(path.join(f.remote, 'hooks', 'pre-receive'), 0o755);
  install(f.options);
  const before = git(f.remote, 'rev-parse', 'main');
  update({ clone: f.clone, data: f.data, sheetSchema: 1, idle: true });
  assert.equal(git(f.remote, 'rev-parse', 'main'), before);
  git(f.clone, 'commit', '-q', '--allow-empty', '-m', 'probe');
  assert.throws(() => git(f.clone, 'push', 'origin', 'main'));
});

test('the data folder must be outside Git and apart from the code', () => {
  const f = fixture();
  assert.throws(() => install({ ...f.options, data: path.join(f.clone, 'nested') }), /separate/);
  const repo = path.join(f.base, 'repo');
  execFileSync('git', ['init', '-q', repo], { stdio: 'ignore' });
  assert.throws(() => install({ ...f.options, data: repo }), /Git/);
});

test('skills that Tapjob did not install are never replaced', () => {
  const f = fixture();
  write(f.data, { '.agents/skills/tapjob-find/SKILL.md': 'mine', '.agents/skills/other/SKILL.md': 'also mine' });
  assert.throws(() => install(f.options), /tapjob-find/);
  assert.equal(read(f.data, 'tapjob-find/SKILL.md'), 'mine');
  fs.rmSync(path.join(skillsDir(f.data), 'tapjob-find'), { recursive: true });
  install(f.options);
  assert.equal(read(f.data, 'other/SKILL.md'), 'also mine');
});

test('an edited copy stops verify and update instead of being discarded', () => {
  const f = fixture();
  install({ ...f.options, link: noLinks });
  write(skillsDir(f.data), { 'tapjob-find/notes.txt': 'personal note' });
  assert.throws(() => verify({ clone: f.clone, data: f.data }), /tapjob-find/);
  assert.throws(() => update({ clone: f.clone, data: f.data, sheetSchema: 1, idle: true, link: noLinks }), /tapjob-find/);
  assert.equal(read(f.data, 'tapjob-find/notes.txt'), 'personal note');
});

test('removing linked skills never deletes the clone', () => {
  const f = fixture();
  install(f.options);
  install({ ...f.options, idle: true });
  assert.equal(text(path.join(f.clone, 'skills/shared/output.md')), 'shared v1\n');
  assert.equal(git(f.clone, 'status', '--porcelain'), '');
});

test('a switch cut off by a crash is recovered by the next install', () => {
  const f = fixture();
  install({ ...f.options, link: noLinks });
  // The state left by a process that died after moving one old copy aside.
  const state = path.join(f.data, '.tapjob');
  fs.mkdirSync(path.join(state, 'previous'), { recursive: true });
  fs.renameSync(path.join(skillsDir(f.data), 'tapjob-find'), path.join(state, 'previous', 'tapjob-find'));
  fs.writeFileSync(path.join(state, 'switch.json'), JSON.stringify({ added: [] }));
  assert.throws(() => verify({ clone: f.clone, data: f.data }), /interrupted/);
  install({ ...f.options, idle: true, link: noLinks });
  assert.deepEqual(discovered(f.data), ['tapjob-find', 'tapjob-status']);
  assert.equal(fs.existsSync(path.join(state, 'switch.json')), false);
});

test('the command line installs and reports failures without a stack trace', () => {
  const f = fixture();
  const script = fileURLToPath(new URL('./tapjob-install.mjs', import.meta.url));
  const cli = (...args) => execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: 'pipe' });
  const out = JSON.parse(cli('install', '--clone', f.clone, '--data', f.data, '--origin', f.remote, '--no-sheet'));
  assert.equal(out.revision, f.first);
  assert.throws(
    () => cli('update', '--clone', f.clone, '--data', f.data, '--sheet-schema', '1'),
    (error) => /idle/.test(error.stderr) && !/\n\s+at /.test(error.stderr),
  );
});

test('a link the person pointed somewhere else is left alone', () => {
  const f = fixture();
  install(f.options);
  const entry = path.join(skillsDir(f.data), 'tapjob-find');
  const elsewhere = path.join(f.base, 'elsewhere');
  write(elsewhere, { 'SKILL.md': 'mine' });
  fs.unlinkSync(entry);
  fs.symlinkSync(elsewhere, entry, 'junction');
  assert.throws(() => install({ ...f.options, idle: true }), /tapjob-find/);
  assert.equal(read(f.data, 'tapjob-find/SKILL.md'), 'mine');
});

test('a skill removed upstream is unlinked even though its target is gone', () => {
  const f = fixture();
  install(f.options);
  git(f.source, 'rm', '-qr', 'skills/tapjob-find');
  commit(f.source, {});
  update({ clone: f.clone, data: f.data, sheetSchema: 1, idle: true });
  assert.deepEqual(fs.readdirSync(skillsDir(f.data)).sort(), ['shared', 'tapjob-status']);
});

test('update follows only a branch that tracks origin', () => {
  const f = fixture();
  install(f.options);
  const other = path.join(f.base, 'other.git');
  execFileSync('git', ['clone', '-q', '--bare', f.remote, other], { stdio: 'ignore' });
  git(f.source, 'remote', 'add', 'other', other);
  write(f.source, { 'skills/shared/output.md': 'from another remote\n' });
  git(f.source, 'commit', '-qam', 'elsewhere');
  git(f.source, 'push', '-q', 'other', 'main');
  git(f.clone, 'remote', 'add', 'other', other);
  git(f.clone, 'fetch', '-q', 'other');
  git(f.clone, 'branch', '--set-upstream-to=other/main');
  assert.throws(() => update({ clone: f.clone, data: f.data, sheetSchema: 1, idle: true }), /track origin/);
  assert.equal(git(f.clone, 'rev-parse', 'HEAD'), f.first);
  assert.equal(read(f.data, 'shared/output.md'), 'shared v1\n');
});

test('an owner skill in skills/ under any letter case is refused before anything is written', () => {
  const f = fixture();
  commit(f.source, { 'skills/tapjob-Keys/SKILL.md': skill('tapjob-keys') });
  git(f.clone, 'pull', '-q', '--ff-only');
  assert.throws(() => install(f.options), /owner skill/);
  assert.equal(fs.existsSync(path.join(f.data, '.agents')), false);
  assert.equal(fs.existsSync(path.join(f.data, '.tapjob')), false);
});

test('an owner skill already in the member project stops install before it writes', () => {
  const f = fixture();
  write(f.data, { '.agents/skills/Tapjob-Keys/SKILL.md': 'registered by mistake' });
  assert.throws(() => install(f.options), /owner skill/);
  assert.deepEqual(fs.readdirSync(skillsDir(f.data)), ['Tapjob-Keys']);
  assert.equal(fs.existsSync(path.join(f.data, '.tapjob')), false);
});

test('a project that has stated a Sheet schema cannot be refreshed as having no Sheet', () => {
  const f = fixture();
  const { sheetSchema, ...noSchema } = f.options;
  install(f.options);
  assert.throws(() => install({ ...noSchema, noSheet: true, idle: true }), /has a Sheet/);
  assert.throws(() => update({ ...noSchema, noSheet: true, idle: true }), /has a Sheet/);
});

test('a folder that Windows holds for a moment is retried', () => {
  const f = fixture();
  let held = 2;
  const rename = (from, to) => {
    if (held-- > 0) throw Object.assign(new Error('fixture: held by a scanner'), { code: 'EPERM' });
    fs.renameSync(from, to);
  };
  assert.equal(install({ ...f.options, link: noLinks, rename }).revision, f.first);
  assert.deepEqual(discovered(f.data), ['tapjob-find', 'tapjob-status']);
});

test('Claude Code gets one link to the installed set, and only when asked', () => {
  const f = fixture();
  assert.equal(install(f.options).claudeCode, false);
  const claude = path.join(f.data, '.claude', 'skills');
  assert.equal(fs.existsSync(path.dirname(claude)), false);

  assert.equal(install({ ...f.options, claudeCode: true, idle: true }).claudeCode, true);
  assert.equal(text(path.join(claude, 'shared', 'output.md')), 'shared v1\n');
  // Again, and through an update, it stays one link to the same place.
  assert.equal(install({ ...f.options, claudeCode: true, idle: true }).claudeCode, true);
  commit(f.source, { 'skills/shared/output.md': 'shared v2\n' });
  update({ clone: f.clone, data: f.data, sheetSchema: 1, idle: true });
  assert.equal(text(path.join(claude, 'shared', 'output.md')), 'shared v2\n');
  assert.equal(verify({ clone: f.clone, data: f.data }).claudeCode, true);
  fs.unlinkSync(claude);
  assert.equal(verify({ clone: f.clone, data: f.data }).claudeCode, false);
});

test('a skills folder of somebody else in .claude is left alone', () => {
  const f = fixture();
  write(f.data, { '.claude/skills/own/SKILL.md': 'mine' });
  assert.throws(() => install({ ...f.options, claudeCode: true }), /was not made by Tapjob/);
  assert.equal(text(path.join(f.data, '.claude', 'skills', 'own', 'SKILL.md')), 'mine');
  assert.equal(fs.existsSync(path.join(f.data, '.tapjob', 'install.json')), false);
});

test('an install that fails leaves no link for Claude Code', () => {
  const f = fixture();
  write(f.data, { '.agents/skills/tapjob-find/SKILL.md': 'mine' });
  assert.throws(() => install({ ...f.options, claudeCode: true }), /was not installed by Tapjob/);
  assert.equal(fs.existsSync(path.join(f.data, '.claude')), false);
});

test('a link in place of .claude is not followed', () => {
  const f = fixture();
  const outside = path.join(f.data, '..', 'outside-claude');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(f.data, '.claude'), 'junction');
  assert.throws(() => install({ ...f.options, claudeCode: true }), /is not a folder of this project/);
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.equal(fs.existsSync(path.join(f.data, '.tapjob', 'install.json')), false);
});
