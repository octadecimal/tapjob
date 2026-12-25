// A test that fails, or a test file that breaks off, leaves no folder behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { tempFolder } from '../practice/temp.mjs';

test('a temporary folder goes with its process, however that ends', () => {
  const temp = tempFolder('tapjob-temp-');
  const helper = new URL('../practice/temp.mjs', import.meta.url).href;
  const start = `import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'; import { tempFolder } from ${JSON.stringify(helper)};
    for (const name of ['a', 'b']) { const folder = tempFolder('tapjob-' + name + '-'); mkdirSync(folder + '/in'); writeFileSync(folder + '/in/x.txt', 'x'); }
    console.log(readdirSync(process.env.TEMP).length);`;
  const env = { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp };
  for (const [name, end, status] of [
    ['a normal end', '', 0],
    ['an uncaught error', "throw new Error('broken');", 1],
    ['a failed test', "import { test } from 'node:test'; test('fails', () => { throw new Error('failed'); });", 1],
    ['an early exit', 'process.exit(3);', 3],
  ]) {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', `${start}\n${end}`], { env, encoding: 'utf8' });
    assert.equal(run.status, status, `${name}: ${run.stderr}`);
    assert.match(run.stdout, /^2\n/, name);
    assert.deepEqual(readdirSync(temp), [], name);
  }
});
