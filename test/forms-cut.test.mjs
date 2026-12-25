// The browser that fills real forms: once it is cut off, nothing leaves it. The
// proof runs in a real browser against practice pages on this machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { practiceEnv } from '../practice/apply/env.mjs';
import { findChromium, openBrowser } from '../practice/forms/browser.mjs';
import { createForms, mayPress } from '../practice/forms/forms.mjs';
import { CALLED, LEFT, NOT_DEVTOOLS, TYPED, prove } from '../practice/forms/leaks.mjs';
import { isPrivate } from '../practice/forms/uplink.mjs';
import { robotsAllow, siteOf } from '../practice/forms/web.mjs';

const program = findChromium();
const skip = (!program || process.platform !== 'win32') && 'needs Windows and a plain Chromium';

test('only a control that plainly opens a form is pressed', () => {
  for (const text of ['Apply', ' Apply now ', 'Apply for this job', 'Application', 'I’m interested', 'APPLY →']) assert.equal(mayPress(text), true, text);
  for (const text of ['Submit', 'Submit application', 'Apply with LinkedIn', 'Apply with Indeed', 'Easy Apply', 'Send application', 'Sign in', 'Sign in to apply', 'Create account', 'Next', 'Continue', 'Autofill with résumé', '']) assert.equal(mayPress(text), false, text);
});

test('robots rules are read for every robot, by the longest match', () => {
  const rules = 'User-agent: other\nDisallow: /\n\nUser-agent: a\nUser-agent: *\nDisallow: /private\nAllow: /private/jobs\nDisallow: /*?token=\nDisallow: /end$\n';
  for (const [path, allowed] of [['/', true], ['/private', false], ['/private/jobs/1', true], ['/x?token=1', false], ['/end', false], ['/end/more', true]]) assert.equal(robotsAllow(rules, path), allowed, path);
  assert.equal(robotsAllow('', '/x'), true);
  assert.equal(robotsAllow('User-agent: *\nDisallow: /', '/x'), false);
  assert.equal(siteOf('https://boards.jobs.example.test/a'), 'example.test');
});

test('private addresses are told from public ones', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '100.100.1.1', '169.254.1.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:192.168.1.1', '::ffff:127.0.0.1']) assert.equal(isPrivate(address), true, address);
  for (const address of ['8.8.8.8', '104.18.37.130', '2606:4700:4403::6812:2582', '::ffff:8.8.8.8']) assert.equal(isPrivate(address), false, address);
});

test('no public page before the proof, and nothing filled before a cut', { skip }, async () => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-gate-'));
  const env = practiceEnv(process.env, join(base, 'home'));
  try {
    // This process has proved nothing yet.
    await assert.rejects(openBrowser({ program, profile: join(base, 'early'), env, open: true }), /before the proof/);
    const forms = createForms({ program, folder: join(base, 'forms') });
    for (const act of ['cut', 'read', 'fill', 'shot', 'press']) await assert.rejects(forms[act]({ actions: [], name: 'x', text: 'Apply' }), /No page is being loaded|before the browser is cut off/, act);
    assert.ok(!readdirSync(base).includes('early'));
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  }
});

test('a browser that is cut off sends nothing by any route its pages try', { skip, timeout: 900000 }, async () => {
  const proof = await prove({ program });
  // Without a cut every route arrives, or its absence would mean nothing.
  assert.deepEqual(proof.missing, []);
  assert.ok(proof.open.secret && TYPED.length + CALLED.length + LEFT.length > 30);
  // The whole cut stops everything, and so do the door and the uplink, each alone.
  for (const name of ['cut', 'door', 'uplink']) assert.deepEqual([name, proof[name].reached, proof[name].secret], [name, [], false]);
  // The devtools part alone: what it leaves to the others is known.
  assert.deepEqual(proof.devtools.reached.filter((route) => !NOT_DEVTOOLS.includes(route)), []);
  // No browser process was ever connected to another machine.
  for (const name of ['open', 'cut', 'door', 'uplink', 'devtools']) assert.deepEqual([name, proof[name].unsafe], [name, []]);
  assert.ok(proof.cut.blocked > 20 && proof.cut.refused > 0, 'both ends had something to stop');
  assert.equal(proof.ok, true);

  // A public browser may open now, but it still reaches nothing on this machine.
  const base = mkdtempSync(join(tmpdir(), 'tapjob-gate-'));
  const hits = [];
  const server = createServer((request, response) => { hits.push(request.url); response.end('x'); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const browser = await openBrowser({ program, profile: join(base, 'profile'), env: practiceEnv(process.env, join(base, 'home')), open: true });
  try {
    const { port } = server.address();
    for (const host of ['127.0.0.1', 'localhost']) await browser.page.goto(`http://${host}:${port}/`);
    await browser.cut();
    assert.deepEqual(await browser.leaks(), []);
    await assert.rejects(browser.cut());
  } finally {
    await browser.close();
    await new Promise((done) => { server.close(done); server.closeAllConnections(); });
    await rm(base, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  }
  assert.deepEqual(hits, []);
});
