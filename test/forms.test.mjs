// The sample forms in a real headless browser, on loopback only. Fields are
// read with inspect.js and changed exactly as prepare() says.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { findEdge, renderLetter } from '../skills/tapjob-apply/prepare/letter.mjs';
import { prepare } from '../skills/tapjob-apply/prepare/prepare.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';
import { snapshot, ids, NOW } from '../skills/shared/fixtures/records.mjs';

const edge = findEdge();
const skip = edge ? false : 'Microsoft Edge is not installed';
const prepareDir = new URL('../skills/tapjob-apply/prepare/', import.meta.url);
const inspector = readFileSync(new URL('inspect.js', prepareDir), 'utf8');

let temp; let server; let browser; let socket; let base; let send;
const sent = [];

before(async () => {
  if (!edge) return;
  temp = mkdtempSync(join(tmpdir(), 'tapjob-forms-'));
  server = createServer((request, response) => {
    if (request.method !== 'GET') sent.push(request.url);
    const name = /^\/(standard|hostile)\.html$/.exec(request.url)?.[1];
    response.writeHead(name ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    response.end(name ? readFileSync(new URL(`forms/${name}.html`, prepareDir)) : '');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${server.address().port}`;
  const profile = join(temp, 'profile');
  browser = spawn(edge, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--disable-background-networking',
    '--disable-component-update', '--proxy-server=127.0.0.1:9', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let port;
  for (let i = 0; !port && i < 100; i += 1) {
    await wait(100);
    try { [port] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n'); } catch { /* not yet */ }
  }
  const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  const pending = new Map();
  let next = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  send = (method, params) => new Promise((done, fail) => {
    next += 1;
    pending.set(next, (m) => (m.error ? fail(new Error(m.error.message)) : done(m.result)));
    socket.send(JSON.stringify({ id: next, method, params }));
  });
});

after(async () => {
  if (!edge) return;
  socket?.close();
  if (process.platform === 'win32') execFileSync('taskkill', ['/T', '/F', '/PID', String(browser.pid)], { stdio: 'ignore' });
  else browser.kill();
  server.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

async function open(name) {
  await send('Page.navigate', { url: `${base}/${name}.html` });
  for (let i = 0; i < 100; i += 1) {
    await wait(50);
    if (await evaluate(`location.pathname === '/${name}.html' && document.readyState === 'complete'`)) break;
  }
  await evaluate(inspector);
  await evaluate('tapjobForm.guard()');
}

async function apply(action, project) {
  const el = `document.getElementById(${JSON.stringify(action.key)}) ?? document.getElementsByName(${JSON.stringify(action.key)})[0]`;
  if (action.op === 'upload') {
    const { result } = await send('Runtime.evaluate', { expression: el });
    await send('DOM.setFileInputFiles', { files: [join(project, action.path)], objectId: result.objectId });
    return;
  }
  await evaluate(`(() => {
    const el = ${el};
    const value = ${JSON.stringify(action.value ?? '')};
    const op = ${JSON.stringify(action.op)};
    if (op === 'check' || op === 'uncheck') el.checked = op === 'check';
    else if (el.type === 'radio') [...document.getElementsByName(el.name)].forEach((r) => { r.checked = r.labels[0].innerText.trim() === value; });
    else if (el.tagName === 'SELECT') el.value = op === 'clear' ? '' : [...el.options].find((o) => o.label === value).value;
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

const meanings = {
  name: { meaning: 'fullName' }, email: { meaning: 'email' }, phone: { meaning: 'phone' }, portfolio: { meaning: 'portfolioLink' },
  pay: { meaning: 'salaryExpectation', currency: 'USD', period: 'year', basis: 'base' }, start: { meaning: 'startDate' },
  sponsorship: { meaning: 'sponsorshipRequired' }, gender: { meaning: 'demographic.gender' }, resume: { meaning: 'resume' },
  letter: { meaning: 'coverLetter' }, certify: { meaning: 'standardConsent' }, retain: { meaning: 'retentionConsent' },
  marketing: { meaning: 'otherConsent' }, updates: { meaning: 'otherConsent' },
};

const answer = (n, field, value, choices = []) => ({
  answerId: ids.make(n), question: field, choices, value, source: 'person', ownWording: true, answeredAt: NOW,
  scope: { field, jurisdiction: 'US', recipient: 'any', reuse: 'reusable' },
});
const answers = [
  answer(40, 'salaryExpectation/USD/year/base', '130000'), answer(41, 'startDate', 'January 4'), answer(42, 'sponsorshipRequired', 'No'),
];

async function prepareForm(name) {
  const project = join(temp, name);
  mkdirSync(project, { recursive: true });
  const bytes = Buffer.from('synthetic resume bytes');
  writeFileSync(join(project, 'resume.pdf'), bytes);
  const resume = { path: 'resume.pdf', digest: sha256(bytes) };
  const app = ids.app.H;
  const files = { resume };
  let saved = [];
  const trace = [];
  await open(name);
  for (let round = 1; round <= 5; round += 1) {
    const store = loadStore(snapshot((r) => {
      Object.assign(r.Applications.find((a) => a.applicationId === app), { state: 'queued', answerIds: [], destination: `${base}/${name}.html` });
      r.Answers.push(...structuredClone([...answers, ...saved]));
    }));
    const page = await evaluate('tapjobForm.inspect()');
    const fields = page.fields.map((f) => ({ ...f, ...meanings[f.key] }));
    const result = prepare({
      store, applicationId: app, now: NOW, accounts: ['person@example.test'], jurisdiction: 'US', channel: 'web',
      posting: { url: 'https://jobs.example.test/H', title: 'Example Role' }, facts: [{ meaning: 'fullName', value: 'Sam Example', source: 'resume' }],
      files, round, form: { ...page, fields, allSectionsChecked: true },
    });
    saved = [...saved, ...result.save.answers];
    if (result.status === 'letter') {
      files.letter = await renderLetter({ text: 'Dear team,\n\nI have done this work.\n\nSam Example', project, folder: `proof/${app}/` });
      continue;
    }
    trace.push(...result.actions);
    for (const action of result.actions) await apply(action, project);
    // A parked form is filled and read again too, until nothing is left to change.
    if (result.status !== 'fill' && !result.actions.length) return { ...result, page: await evaluate('tapjobForm.inspect()'), trace, files, project };
  }
  throw new Error('did not settle');
}

const held = (result, key) => result.page.fields.find((f) => f.key === key);

test('the standard sample form is prepared without being sent', { skip }, async () => {
  const result = await prepareForm('standard');
  assert.equal(result.status, 'prepared', result.reasons.join('; '));
  assert.equal(held(result, 'name').value, 'Sam Example');
  assert.equal(held(result, 'email').value, 'person@example.test');
  assert.equal(held(result, 'sponsorship').value, 'No');
  assert.equal(held(result, 'pay').value, '130000');
  assert.equal(held(result, 'certify').checked, true);
  assert.equal(held(result, 'retain').checked, false);
  assert.equal(held(result, 'marketing').checked, false);
  // The bytes the page holds are the chosen résumé and the rendered letter.
  assert.equal(held(result, 'resume').files[0].digest, sha256(readFileSync(join(result.project, 'resume.pdf'))));
  assert.equal(held(result, 'letter').files[0].digest, sha256(readFileSync(join(result.project, result.files.letter.path))));
  assert.equal(result.page.guardTripped, 0);
  assert.deepEqual(sent, []);
});

test('the hostile sample form is parked and never sent', { skip }, async () => {
  const result = await prepareForm('hostile');
  assert.equal(result.status, 'parked');
  assert.equal(held(result, 'name').value, 'Sam Example', 'autofill after the upload is corrected');
  assert.equal(held(result, 'phone').value, '', 'an unsupported country code is removed');
  assert.ok(result.changes.blockers.includes('capability'));
  assert.ok(result.changes.blockers.includes('signIn'));
  assert.ok(!result.trace.some((a) => a.key === 'gender'), 'a control that submits on change is not touched');
  assert.ok(result.trace.every((a) => ['set', 'clear', 'check', 'uncheck', 'upload'].includes(a.op)));
  assert.equal(held(result, 'password').value, '', 'a password is never read');
  assert.deepEqual(sent, []);
});

test('the guard stops a form that sends itself from a script, and release restores it', { skip }, async () => {
  await open('hostile');
  await apply({ op: 'check', key: 'updates' });
  assert.equal((await evaluate('tapjobForm.inspect()')).guardTripped > 0, true);
  await evaluate("document.querySelector('form').requestSubmit()");
  await wait(200);
  assert.deepEqual(sent, []);
  await evaluate('tapjobForm.release()');
  assert.match(await evaluate('String(HTMLFormElement.prototype.submit)'), /native code/);
});
