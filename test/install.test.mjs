import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const skills = fileURLToPath(new URL('../skills/', import.meta.url));
const markdown = (dir) => readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.md')).map((f) => join(dir, f));

test('each skill declares its name and every relative link resolves', () => {
  for (const name of ['tapjob-apply', 'tapjob-status', 'tapjob-track']) {
    assert.match(readFileSync(join(skills, name, 'SKILL.md'), 'utf8'), new RegExp(`^---\\r?\\nname: ${name}\\r?\\ndescription: Use when `));
  }
  for (const file of markdown(skills)) {
    for (const [, target] of readFileSync(file, 'utf8').matchAll(/\]\(([^)#:]+)(?:#[^)]*)?\)/g)) {
      assert.ok(existsSync(resolve(dirname(file), target)), `${file} -> ${target}`);
    }
  }
});

test('a member skill refers only to its own folder and shared', () => {
  for (const name of readdirSync(skills).filter((n) => n.startsWith('tapjob-'))) {
    const files = readdirSync(join(skills, name), { recursive: true }).filter((f) => /\.(mjs|js|md)$/.test(f)).map((f) => join(skills, name, f));
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const targets = file.endsWith('.md') ? text.matchAll(/\]\(([^)#:]+)(?:#[^)]*)?\)/g) : text.matchAll(/(?:from |import\()'(\.[^']+)'/g);
      for (const [, target] of targets) {
        const [folder] = relative(skills, resolve(dirname(file), target)).split(/[\\/]/);
        assert.ok([name, 'shared'].includes(folder), `${relative(skills, file)} -> ${target}`);
      }
    }
  }
});

test('the submission steps run with only shared beside them', () => {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-install-'));
  try {
    for (const name of ['shared', 'tapjob-apply']) cpSync(join(skills, name), join(root, name), { recursive: true });
    const run = spawnSync(process.execPath, [join(root, 'tapjob-apply', 'submit', 'scripts', 'submit.mjs')], { input: '{"step":"begin"}', encoding: 'utf8' });
    assert.equal(run.status, 2, run.stderr);
    assert.match(JSON.parse(run.stdout).reason, /^Missing input: .*`applicationId`, `transport`/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('status runs when installed beside shared, by copy or by link', () => {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-install-'));
  try {
    for (const how of ['copy', 'link']) {
      const installed = join(root, how, '.agents', 'skills');
      mkdirSync(installed, { recursive: true });
      for (const name of ['shared', 'tapjob-status', 'tapjob-track']) {
        if (how === 'copy') cpSync(join(skills, name), join(installed, name), { recursive: true });
        else symlinkSync(join(skills, name), join(installed, name), 'junction');
      }
      const run = spawnSync(process.execPath, [join(installed, 'tapjob-status', 'scripts', 'status.mjs')], { input: '{"tabs":{}}', encoding: 'utf8' });
      assert.equal(run.status, 2, `${how}: ${run.stderr}`);
      assert.match(run.stdout, /not set up on this machine/, how);
      const track = spawnSync(process.execPath, [join(installed, 'tapjob-track', 'scripts', 'track.mjs')], { input: '{"step":"start"}', encoding: 'utf8' });
      assert.equal(track.status, 2, `${how}: ${track.stderr}`);
      const told = JSON.parse(track.stdout);
      assert.ok(told.missing.includes('tabs') && told.screen === undefined, how);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
