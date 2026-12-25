// The offline rehearsal, compared with fixture truth: see practice/apply/.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findEdge } from '../skills/tapjob-apply/prepare/letter.mjs';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));

test('from setup to a reconciled batch, every outcome matches the fixtures', { skip: findEdge() ? false : 'Microsoft Edge is not installed', timeout: 600000 }, () => {
  // Its own process, so the offline guard covers nothing else.
  const guard = pathToFileURL(here('../practice/apply/guard.mjs')).href;
  const out = execFileSync(process.execPath, ['--import', guard, here('../practice/apply/check.mjs')], { encoding: 'utf8', timeout: 590000 });
  assert.match(out, /rehearsal matches fixture truth/);
});

test('the rehearsal’s own guard refuses every other destination', () => {
  const guard = pathToFileURL(here('../practice/apply/guard.mjs')).href;
  const probe = `
    import net from 'node:net';
    await fetch('https://example.com/').then(() => process.exit(1), () => {});
    try { net.connect(443, '93.184.215.14'); process.exit(1); } catch (e) { if (e.code !== 'PRACTICE_OFFLINE') process.exit(1); }
    console.log('offline');`;
  assert.match(execFileSync(process.execPath, ['--import', guard, '--input-type=module', '-e', probe], { encoding: 'utf8' }), /offline/);
});
