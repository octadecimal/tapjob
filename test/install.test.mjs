import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const skills = fileURLToPath(new URL('../skills/', import.meta.url));
const markdown = (dir) => readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.md')).map((f) => join(dir, f));

test('each skill declares its name and every relative link resolves', () => {
  for (const name of ['tapjob-status', 'tapjob-track']) {
    assert.match(readFileSync(join(skills, name, 'SKILL.md'), 'utf8'), new RegExp(`^---\\r?\\nname: ${name}\\r?\\ndescription: Use when `));
  }
  for (const file of markdown(skills)) {
    for (const [, target] of readFileSync(file, 'utf8').matchAll(/\]\(([^)#:]+)(?:#[^)]*)?\)/g)) {
      assert.ok(existsSync(resolve(dirname(file), target)), `${file} -> ${target}`);
    }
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
      assert.match(JSON.parse(track.stdout).screen, /Receipts could not be checked/, how);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
