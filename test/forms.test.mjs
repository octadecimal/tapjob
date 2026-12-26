// The sample forms in a real headless browser, on loopback only. Fields are
// read with inspect.js and changed exactly as prepare() says.
import { test, before, after } from 'node:test';
import { aboutOthers } from '../skills/tapjob-apply/prepare/parts.mjs';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { findEdge, renderLetter } from '../skills/tapjob-apply/prepare/letter.mjs';
import { prepare } from '../skills/tapjob-apply/prepare/prepare.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';
import { snapshot, ids, NOW } from '../skills/shared/fixtures/records.mjs';
import { checkPage } from '../skills/tapjob-apply/submit/lib/page.mjs';
import { withShown } from '../skills/shared/lib/shown.mjs';
import { withGiven } from '../skills/shared/lib/uploads.mjs';
import { AGAIN, DISABILITY, ORDINARY as LAYOUTS, OTHERS, REAL, REVIEWED, SITES, STUCK, SYSTEMS, VETERAN, WAYS, WHOLE, keeping } from './layouts.mjs';

const edge = findEdge();
const skip = edge ? false : 'Microsoft Edge is not installed';
const prepareDir = new URL('../skills/tapjob-apply/prepare/', import.meta.url);
const inspector = readFileSync(new URL('inspect.js', prepareDir), 'utf8');

let temp; let server; let elsewhere; let browser; let base; let foreign; let send;
const sent = [];
// The files a page sent the moment they were chosen.
const received = [];
// Pages made up by a test, by path.
const pages = new Map();
// Generous, for a busy machine. Nothing here may wait without an end.
const LIMIT = 60000;

const within = (promise, ms, what) => {
  let timer;
  const late = new Promise((done, fail) => { timer = setTimeout(() => fail(new Error(`${what} took more than ${ms / 1000} seconds.`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

async function until(check, what, ms = LIMIT) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const value = await check();
    if (value) return value;
    await wait(100);
  }
  throw new Error(`${what} within ${ms / 1000} seconds.`);
}

// A browser that answers, or says why not: every wait ends at once when it has
// gone, and after `limit` when it is silent.
async function launch(profile) {
  const child = spawn(edge, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--disable-background-networking',
    '--disable-component-update', '--proxy-server=127.0.0.1:9', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let gone;
  const lost = new Promise((done, fail) => {
    gone = (why) => fail(new Error(why));
    child.once('error', (error) => gone(`The browser did not start: ${error.message}`));
    child.once('exit', (code) => gone(`The browser exited (${code}).`));
  });
  lost.catch(() => {});
  const running = (promise) => Promise.race([promise, lost]);
  let socket;
  const close = () => {
    socket?.close();
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
      else child.kill();
    } catch { /* already gone */ }
  };
  try {
    const port = await until(() => running((async () => {
      try { return /^(\d+)\n/.exec(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8'))?.[1]; } catch { return null; }
    })()), 'The browser did not open its port');
    const target = await until(() => running((async () => {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(LIMIT) });
      return (await list.json()).find((t) => t.type === 'page');
    })()), 'The browser did not show a page');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    socket.addEventListener('close', () => gone('The connection to the browser closed.'));
    await within(running(new Promise((done, fail) => {
      socket.addEventListener('open', done);
      socket.addEventListener('error', () => fail(new Error('The browser refused the connection.')));
    })), LIMIT, 'Connecting to the browser');
  } catch (error) {
    close();
    throw error;
  }
  const pending = new Map();
  let next = 0;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  const ask = (method, params, limit = LIMIT) => within(running(new Promise((done, fail) => {
    next += 1;
    pending.set(next, (m) => (m.error ? fail(new Error(m.error.message)) : done(m.result)));
    socket.send(JSON.stringify({ id: next, method, params }));
  })), limit, `${method} in the browser`);
  return { send: ask, child, close };
}

const listen = async (handler) => {
  const one = createServer(handler);
  await new Promise((done) => one.listen(0, '127.0.0.1', done));
  return [one, `http://127.0.0.1:${one.address().port}`];
};

before(async () => {
  if (!edge) return;
  temp = mkdtempSync(join(tmpdir(), 'tapjob-forms-'));
  const respond = (request, response) => {
    const file = /^\/files\/(taken|refused)\?wait=(\d+)/.exec(request.url);
    if (file) {
      received.push(request.url);
      request.resume();
      return void setTimeout(() => { response.writeHead(file[1] === 'taken' ? 200 : 500); response.end(JSON.stringify({ name: request.url.endsWith('letter.pdf') ? 'CL_Sam-22.pdf' : 'Resume_Sam-7f2b.pdf' })); }, Number(file[2]));
    }
    if (request.method !== 'GET') sent.push(request.url);
    const name = /^\/(standard|hostile)\.html$/.exec(request.url)?.[1];
    const page = name ? readFileSync(new URL(`forms/${name}.html`, prepareDir)) : pages.get(request.url);
    response.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    response.end(page ?? '');
  };
  [server, base] = await listen(respond);
  // Another port is another origin: a frame from there cannot be read.
  [elsewhere, foreign] = await listen(respond);
  browser = await launch(join(temp, 'profile'));
  send = browser.send;
}, { timeout: 4 * LIMIT });

after(async () => {
  if (!edge) return;
  browser?.close();
  server?.close();
  elsewhere?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}, { timeout: LIMIT });

async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

async function open(name) {
  await send('Page.navigate', { url: `${base}/${name}.html` });
  await until(() => evaluate(`location.pathname === '/${name}.html' && document.readyState === 'complete'`), `${name}.html did not load`);
  await evaluate(inspector);
  await evaluate('tapjobForm.guard()');
}

async function apply(action, project) {
  if (action.op === 'open') return void await evaluate('tapjobForm.lists()');
  if (action.op === 'choose') return void await evaluate(`tapjobForm.choose(${JSON.stringify(action.key)}, ${JSON.stringify(action.value)})`);
  const el = `tapjobForm.element(${JSON.stringify(action.key)})`;
  if (action.op === 'upload') {
    const { result } = await send('Runtime.evaluate', { expression: el });
    await send('DOM.setFileInputFiles', { files: [resolve(project, action.path)], objectId: result.objectId });
    return;
  }
  await evaluate(`(() => {
    const value = ${JSON.stringify(action.value ?? '')};
    const op = ${JSON.stringify(action.op)};
    let el = ${el};
    if (el.type === 'radio') el = tapjobForm.element(${JSON.stringify(action.key)}, value);
    if (op === 'check' || op === 'uncheck') el.checked = op === 'check';
    else if (el.type === 'radio') el.checked = true;
    else if (el.tagName === 'SELECT') el.value = op === 'clear' ? '' : [...el.options].find((o) => o.label === value).value;
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

const meanings = {
  name: { meaning: 'fullName' }, email: { meaning: 'email' }, phone: { meaning: 'phone' }, portfolio: { meaning: 'portfolioLink' },
  pay: { meaning: 'salaryExpectation', currency: 'USD', period: 'year', basis: 'base' }, start: { meaning: 'startDate' },
  sponsorship: { meaning: 'sponsorshipRequired' }, gender: { meaning: 'demographics.gender' }, resume: { meaning: 'resume' },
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
  let given = [];
  const trace = [];
  await open(name);
  for (let round = 1; round <= 5; round += 1) {
    const store = loadStore(snapshot((r) => {
      Object.assign(r.Applications.find((a) => a.applicationId === app), { state: 'queued', answerIds: [], destination: `${base}/${name}.html` });
      r.Answers.push(...structuredClone([...answers, ...saved]));
    }));
    const page = await evaluate('tapjobForm.inspect()');
    const fields = page.fields.map((f) => ({ about: 'applicant', ...f, ...meanings[f.key], ...(f.files && { upload: f.files.length ? { state: 'taken', says: f.files[0].name } : { state: 'unclear', says: '' } }) }));
    const result = prepare({
      store, applicationId: app, now: NOW, accounts: ['person@example.test'], jurisdiction: 'US', channel: 'web',
      posting: { url: 'https://jobs.example.test/H', title: 'Example Role' }, facts: [{ meaning: 'fullName', value: 'Sam Example', source: 'resume' }],
      files, round, given, form: { ...page, fields, allSectionsChecked: true },
    });
    given = withGiven(given, result.actions, { ...page, fields }, NOW);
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

test('an upload the page has switched off is still reported, as out of reach', { skip }, async () => {
  await open('standard');
  await evaluate("document.getElementById('resume').disabled = true; document.getElementById('phone').disabled = true");
  const { fields } = await evaluate('tapjobForm.inspect()');
  const resume = fields.find((f) => f.key === 'resume');
  assert.deepEqual([resume?.type, resume?.visible, resume?.required], ['file', false, false]);
  assert.equal(fields.some((f) => f.key === 'phone'), false);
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
  await evaluate('tapjobForm.inspect()');
  await apply({ op: 'check', key: 'updates' });
  assert.equal((await evaluate('tapjobForm.inspect()')).guardTripped > 0, true);
  await evaluate("document.querySelector('form').requestSubmit()");
  await wait(200);
  assert.deepEqual(sent, []);
  await evaluate('tapjobForm.release()');
  assert.match(await evaluate('String(HTMLFormElement.prototype.submit)'), /native code/);
});

test('6: a secret input reports only that it holds something, whatever its type', { skip }, async () => {
  await open('standard');
  await evaluate(`document.body.insertAdjacentHTML('beforeend', \`
    <label>Social Security number <input id="s1" value="078-05-1120"></label>
    <label>Verification code <input id="s2" type="number" value="493817"></label>
    <label>Paste the sign-in link <input id="s3" type="url" value="https://x.example.test/verify?token=abc123"></label>
    <label>Security answer <textarea id="s4">Rex the dog</textarea></label>
    <label>Code <input id="s5" autocomplete="one-time-code" value="551207"></label>
    <label>Reference <input id="s6" name="national_id" value="QQ123456C"></label>
    <label>Anything <input id="s7" value="123-45-6789"></label>
    <fieldset><legend>Passport country</legend><label><input type="radio" name="s8" value="a" checked> Narnia</label></fieldset>
    <label>Security question <select id="s9"><option value="p" selected>First pet Rex</option></select></label>
  \`)`);
  const page = await evaluate('tapjobForm.inspect()');
  const secrets = page.fields.filter((f) => /^s\d$/.test(f.key));
  assert.equal(secrets.length, 9);
  for (const f of secrets) assert.deepEqual([f.secret, f.value, f.hasValue], [true, '', true], f.key);
  const all = JSON.stringify(secrets);
  for (const value of ['078-05-1120', '493817', 'abc123', 'Rex', '551207', 'QQ123456C', '123-45-6789']) assert.ok(!all.includes(value), value);
});

test('7: a page cannot stand in for the inspector', { skip }, async () => {
  const fresh = async (setUp) => {
    await send('Page.navigate', { url: `${base}/standard.html` });
    await wait(300);
    await evaluate(setUp);
  };
  const real = 'tapjobForm.guard(), tapjobForm.inspect().then((p) => p.fields.length > 5)';
  for (const setUp of [
    'void (window.tapjobForm = { guard() {}, inspect: async () => ({ fields: [] }), release() {} })',
    `void document.body.insertAdjacentHTML('beforeend', '<form id="tapjobForm"></form>')`,
    `void (0, eval)('var tapjobForm = { inspect: async () => ({ fields: [] }) };')`,
  ]) {
    await fresh(setUp);
    await evaluate(inspector);
    assert.equal(await evaluate(real), true, setUp);
    // Once installed, the page cannot replace it or its parts.
    await evaluate('try { window.tapjobForm = {}; } catch {} try { tapjobForm.inspect = null; } catch {}');
    assert.equal(await evaluate(real), true, setUp);
  }
  await fresh("void Object.defineProperty(window, 'tapjobForm', { value: { guard() {} } })");
  await assert.rejects(evaluate(inspector), /tapjobForm/);
});

// Markup the challenge services put on a form, without their scripts.
const BADGE = '<div class="grecaptcha-badge" style="width:256px;height:60px"><div class="grecaptcha-logo"><iframe src="/recaptcha/api2/anchor?k=k&size=invisible"></iframe></div><div class="grecaptcha-error"></div><textarea class="g-recaptcha-response" style="display:none"></textarea></div>';
const frame = (src, style = '') => `<div style="${style}"><div><iframe src="${src}" style="width:300px;height:80px"></iframe></div></div>`;
const HIDDEN = 'visibility:hidden;position:absolute;top:-10000px';
const PASSIVE = {
  'a score badge': BADGE + frame('/recaptcha/api2/bframe?k=k', HIDDEN),
  'an invisible widget': '<div class="g-recaptcha" data-size="invisible" data-sitekey="k"></div>',
  'a widget bound to the send button': '<button type="submit" class="g-recaptcha" data-sitekey="k" data-callback="send">Send</button>',
  'an invisible hCaptcha': '<div class="h-captcha" data-size="invisible" data-sitekey="k">' + frame('/hcaptcha.html#frame=checkbox-invisible&size=invisible') + '</div>' + frame('/hcaptcha.html#frame=challenge&id=k', HIDDEN),
};
const CHALLENGE = {
  'a checkbox not drawn yet': '<div class="g-recaptcha" data-sitekey="k"></div>',
  'a checkbox frame': frame('/recaptcha/api2/anchor?k=k&size=normal'),
  'an open picture challenge': BADGE + frame('/recaptcha/api2/bframe?k=k'),
  'an hCaptcha box': '<div class="h-captcha" data-sitekey="k"></div>',
  'a Turnstile box': '<div class="cf-turnstile" data-sitekey="k"></div>',
  'an unknown challenge': '<div class="captcha-box">Type the letters</div>',
  'a hidden unknown one': '<div class="captcha-box" style="display:none">Type the letters</div>',
  'a badge beside a checkbox': BADGE + '<div class="g-recaptcha" data-sitekey="k"></div>',
};

test('only a challenge the person must solve, or one it cannot tell apart, is reported', { skip }, async () => {
  await open('standard');
  const read = async (markup) => {
    await evaluate(`document.querySelector('#samples')?.remove(); document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(`<div id="samples">${markup}</div>`)})`);
    return (await evaluate('tapjobForm.inspect()')).captcha;
  };
  for (const [name, markup] of Object.entries(PASSIVE)) assert.equal(await read(markup), false, name);
  for (const [name, markup] of Object.entries(CHALLENGE)) assert.equal(await read(markup), true, name);
});

// The same form, spread over open shadow roots and frames of the same origin.
const shadow = (host, markup) => `<div id="${host}"></div><script>document.getElementById('${host}').attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(markup)};</script>`;
const escaped = (markup) => markup.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
const DEEP = `<form method="post" action="/submit"><label for="certify">I certify that this is accurate</label><input type="checkbox" id="certify" required><button>Send</button></form>`;
pages.set('/inner.html', `<!doctype html><form method="post" action="/submit">
  <label for="portfolio">Portfolio</label><input id="portfolio" type="url">
  <fieldset><legend>Will you need sponsorship?</legend><label><input type="radio" name="sponsorship" value="y" required> Yes</label><label><input type="radio" name="sponsorship" value="n"> No</label></fieldset>
  <button>Send</button></form>${shadow('deep', DEEP)}`);
pages.set('/nested.html', `<!doctype html><title>Nested</title><h1>Example Role</h1>
  <label for="name">Full name</label><input id="name" required>
  ${shadow('box', `<form method="post" action="/submit"><label for="email">Email</label><input id="email" type="email" required>
    <label for="resume">Résumé</label><input id="resume" type="file" accept=".pdf" required><textarea id="notes" aria-label="Notes"></textarea><button>Send</button></form>`)}
  <iframe src="/inner.html" width="600" height="400"></iframe>`);

test('a form spread over shadow roots and same-origin frames is read, filled and guarded', { skip }, async () => {
  const result = await prepareForm('nested');
  assert.equal(result.status, 'prepared', result.reasons.join('; '));
  assert.deepEqual(result.page.unreadable, []);
  assert.deepEqual(result.page.fields.map((f) => [f.key, f.label]), [
    ['name', 'Full name'], ['email', 'Email'], ['resume', 'Résumé'], ['notes', 'Notes'], ['portfolio', 'Portfolio'],
    ['sponsorship', 'Will you need sponsorship?'], ['certify', 'I certify that this is accurate'],
  ]);
  assert.equal(result.manifest.resumeUpload, true);
  assert.equal(held(result, 'email').value, 'person@example.test');
  assert.equal(held(result, 'sponsorship').value, 'No');
  assert.equal(held(result, 'certify').checked, true);
  assert.equal(held(result, 'resume').files[0].digest, sha256(readFileSync(join(result.project, 'resume.pdf'))));
  assert.equal(result.page.guardTripped, 0);

  // Every form in there is held back, whichever way it is sent.
  const forms = {
    shadow: "document.getElementById('box').shadowRoot.querySelector('form')",
    frame: "document.querySelector('iframe').contentDocument.querySelector('form')",
    'shadow in a frame': "document.querySelector('iframe').contentDocument.getElementById('deep').shadowRoot.querySelector('form')",
  };
  let trips = 0;
  for (const [name, form] of Object.entries(forms)) {
    for (const act of ['.submit()', '.requestSubmit()', ".querySelector('button').click()"]) {
      await evaluate(`void ${form}${act}`);
      trips += 1;
      assert.equal((await evaluate('tapjobForm.inspect()')).guardTripped, trips, `${name}${act}`);
    }
  }
  const enter = (target) => evaluate(`(() => { const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true }); ${target}.dispatchEvent(e); return e.defaultPrevented; })()`);
  assert.equal(await enter("tapjobForm.element('email')"), true);
  assert.equal(await enter("tapjobForm.element('portfolio')"), true);
  assert.equal(await enter("tapjobForm.element('notes')"), false, 'a new line in a text box');
  await wait(200);
  assert.deepEqual(sent, []);
  await evaluate('tapjobForm.release()');
  assert.match(await evaluate("String(document.querySelector('iframe').contentWindow.HTMLFormElement.prototype.submit)"), /native code/);
  assert.equal(await enter("tapjobForm.element('email')"), false);
});

test('a part added after the guard started is guarded by the next reading, before anything is filled', { skip }, async () => {
  await open('standard');
  await evaluate(`new Promise((done) => {
    const frame = document.createElement('iframe');
    frame.onload = done;
    frame.srcdoc = ${JSON.stringify('<form action="/submit" method="post"><input id="late"><button>Send</button></form>')};
    document.body.append(frame);
  })`);
  assert.ok((await evaluate('tapjobForm.inspect()')).fields.some((f) => f.key === 'late'));
  await evaluate("tapjobForm.element('late').form.requestSubmit()");
  assert.equal((await evaluate('tapjobForm.inspect()')).guardTripped, 1);
  // A frame that loads again is another page: its controls are read again first.
  await evaluate("new Promise((done) => { const f = document.querySelector('iframe'); f.onload = done; f.srcdoc = f.srcdoc + ' '; })");
  assert.equal(await evaluate("tapjobForm.element('late')"), null);
  await evaluate('tapjobForm.inspect()');
  await evaluate("tapjobForm.element('late').form.submit()");
  assert.equal((await evaluate('tapjobForm.inspect()')).guardTripped, 2);
  assert.deepEqual(sent, []);
});

const withPart = async (markup, script = '') => {
  pages.set('/part.html', `<!doctype html>${/<title>/.test(markup) ? '' : '<title>Part</title>'}${markup}`);
  await open('part');
  if (script) await evaluate(script);
  return evaluate('tapjobForm.inspect()');
};
const custom = (name, body) => `<script>customElements.define('${name}', class extends HTMLElement { ${body} });</script><${name}>`;
const draws = (mode, inside = '<label>Résumé <input type="file" id="cv"></label>', more = "this.style.display = 'block'; ") => `connectedCallback() { ${more}this.attachShadow({ mode: '${mode}' }).innerHTML = ${JSON.stringify(inside)}; }`;
const CONTACT = '<p><label for="name">Full name</label><input id="name"></p><p><label for="email">Email</label><input id="email" type="email"></p>';
const SUBMIT = '<button type="submit">Submit</button>';
// A complete readable form, with a part before, in or after it, and the same
// fields and button without a form element around them.
const PLACES = {
  before: (part) => `<h1>Example Role</h1>${part}<form method="post" action="/submit">${CONTACT}${SUBMIT}</form>`,
  inside: (part) => `<h1>Example Role</h1><form method="post" action="/submit">${CONTACT}${part}${SUBMIT}</form>`,
  after: (part) => `<h1>Example Role</h1><form method="post" action="/submit">${CONTACT}${SUBMIT}</form>${part}`,
  between: (part) => `<h1>Example Role</h1>${CONTACT}${part}<button type="button">Send application</button>`,
};
// The same page as preparing sees it, with every field already right.
const prepared = (page) => {
  const store = loadStore(snapshot((r) => {
    Object.assign(r.Applications.find((a) => a.applicationId === ids.app.H), { state: 'queued', answerIds: [], destination: page.url });
    r.Answers.push({ ...answer(43, 'fullName', 'Sam Example'), scope: { field: 'fullName', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' } });
  }));
  const holds = { name: 'Sam Example', email: 'person@example.test' };
  return prepare({
    store, applicationId: ids.app.H, now: NOW, accounts: ['person@example.test'], jurisdiction: 'US', channel: 'web', round: 1,
    posting: { url: 'https://jobs.example.test/H', title: 'Example Role', mentionsResume: false }, facts: [],
    files: { resume: { path: 'resume.pdf', digest: sha256('synthetic resume bytes') } },
    form: { ...page, allSectionsChecked: true, fields: page.fields.map((f) => ({ about: 'applicant', ...f, ...meanings[f.key], ...(holds[f.key] && { value: holds[f.key] }) })) },
  });
};
const from = (host, more = 'width="600" height="400"') => `<iframe src="https://${host}" ${more}></iframe>`;

// Ordinary parts of a page that say nothing of an application.
const ORDINARY = {
  'an open chat window': from('widget.chat.example.test/messenger', 'title="Chat with us" name="messenger-frame" style="position:fixed;right:0;bottom:0;width:380px;height:600px"'),
  'a chat launcher': from('widget.intercom.io/widget/x', 'name="intercom-launcher-frame" style="position:fixed;width:76px;height:76px"'),
  'a cookie window': from('consentcdn.cookiebot.com/sdk/bc-v4.min.html', 'title="Cookie consent" width="700" height="400"'),
  'a cookie frame, not displayed': from('cdn.cookielaw.org/consent/x.html', 'title="OneTrust" style="display:none"'),
  'an analytics frame, not displayed and without a size': from('td.doubleclick.net/td/rul/1?url=https%3A%2F%2Fexample.test%2Fapply%2Fresume-upload', 'style="display:none"'),
  'a tag frame': from('www.googletagmanager.com/ns.html?id=GTM-1', 'height="0" width="0" style="display:none;visibility:hidden"'),
  'a pixel': from('ads.example.test/p', 'width="1" height="1"'),
  'a Loom video': from('www.loom.com/embed/0'),
  'a YouTube video': from('www.youtube.com/embed/x', 'title="Life at Example" width="560" height="315"'),
  'a YouTube video that waits to load': '<div style="height:20000px"></div>' + from('www.youtube.com/embed/x', 'loading="lazy" width="560" height="315"'),
  'a map on another host': from('maps.google.com/maps?q=x&output=embed'),
  'a frame from an unknown host': from('unheard-of.example.test/w/1'),
  'a plain custom element': '<brand-icon></brand-icon><script>customElements.define("brand-icon", class extends HTMLElement {});</script>',
  'the same with a size of its own': '<brand-icon style="display:block;width:300px;height:200px"></brand-icon><script>customElements.define("brand-icon", class extends HTMLElement {});</script>',
  'a closed component': custom('brand-banner', draws('closed', '<p>Welcome</p>')) + '</brand-banner>',
  'a custom element that is never defined': '<x-ornament></x-ornament><x-note>Our values</x-note>',
};
test('a part that says nothing of an application is noted, and does not block a complete form', { skip }, async () => {
  for (const [name, markup] of Object.entries(ORDINARY)) {
    for (const place of ['before', 'after']) {
      const page = await withPart(PLACES[place](markup));
      assert.deepEqual([page.unreadable, page.completeForm, page.captcha], [[], true, false], `${name}, ${place}`);
      const result = prepared(page);
      assert.equal(result.status, 'prepared', `${name}, ${place}: ${result.reasons.join()}`);
      if (/^(an? (open|chat|cookie|Loom|YouTube|map|frame)|a closed)/.test(name)) assert.equal(page.unreadNotes.length, 1, `${name} is noted`);
      // The same page address in a tracker says nothing about the frame.
      for (const note of page.unreadNotes) assert.match(note, /^(a frame from [\w.-]+( .*)?|the component <brand-banner>)$/, name);
    }
  }
});

// A plain element without a shadow root holds nothing unread, wherever it is.
test('an element without a shadow root and a challenge never count as unread, also inside the form', { skip }, async () => {
  const cases = {
    'a plain element': [ORDINARY['a plain custom element'], false],
    'one named after a file': ['<file-icon></file-icon><script>customElements.define("file-icon", class extends HTMLElement {});</script>', false],
    'an undefined element without a sign': ['<x-ornament></x-ornament>', false],
    'an invisible challenge': [`<div class="grecaptcha-badge">${from('www.google.com/recaptcha/api2/anchor?k=k&size=invisible', 'width="256" height="60"')}</div>`, false],
    'the same from recaptcha.net': [`<div class="grecaptcha-badge">${from('recaptcha.net/recaptcha/api2/anchor?k=k&size=invisible', 'width="256" height="60"')}</div>`, false],
    'a challenge to solve from recaptcha.net': [from('recaptcha.net/recaptcha/api2/anchor?k=k&size=normal'), true],
    'a challenge to solve from hCaptcha': [from('newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=checkbox'), true],
    'Turnstile': [from('challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/x'), true],
  };
  for (const [name, [markup, captcha]] of Object.entries(cases)) {
    for (const [place, put] of Object.entries(PLACES)) {
      const page = await withPart(put(markup));
      assert.deepEqual([page.unreadable, page.captcha], [[], captcha], `${name}, ${place}`);
    }
  }
});

test('looking for a closed part does not get in the way of a component that asks for its internals later', { skip }, async () => {
  await withPart(custom('late-asker', 'ask() { return this.attachInternals().shadowRoot === null; }') + '</late-asker>');
  await evaluate('tapjobForm.inspect()');
  assert.equal(await evaluate("document.querySelector('late-asker').ask()"), true);
  // A second call still fails, as it would without a reading.
  assert.match(await evaluate("(() => { try { return document.querySelector('late-asker').ask(); } catch (e) { return e.name; } })()"), /NotSupportedError/);
});

// The buttons of others to sign in or to fill the form with. The host decides.
const BUTTON = 'width="220" height="44"';
test('a small frame of a known sign-in or autofill provider is noted, not blocked, also inside the form', { skip }, async () => {
  const providers = ['www.linkedin.com/talentwidgets/apply', 'apply.indeed.com/indeedapply/button', 'accounts.google.com/gsi/button', 'www.facebook.com/plugins/login_button.php', 'appleid.apple.com/auth/button', 'www.seek.com.au/apply-with', 'www.xing.com/plugins/login'];
  const sizes = { 'a button': BUTTON, 'the largest button': 'style="border:0;width:420px;height:64px"', 'small': 'style="border:0;width:40px;height:24px"', 'titled for a résumé': `${BUTTON} title="Autofill with your résumé" name="apply"` };
  for (const src of providers) {
    for (const [size, more] of Object.entries(sizes)) {
      for (const place of ['inside', 'between', 'before']) {
        const page = await withPart(PLACES[place](from(src, more)));
        assert.deepEqual([page.unreadable, page.unreadNotes], [[], [`a sign-in or autofill button from ${src.split('/')[0]}: never press it`]], `${src}, ${size}, ${place}`);
        assert.equal(prepared(page).status, 'prepared');
      }
    }
  }
  const large = { 'as large as a form': 'width="600" height="400"', 'too wide': 'style="border:0;width:421px;height:44px"', 'too high': 'style="border:0;width:220px;height:65px"', 'drawn smaller than it is': 'style="border:0;width:600px;height:400px;transform:scale(.1)"' };
  for (const [size, more] of Object.entries(large)) assert.equal((await withPart(PLACES.inside(from(providers[0], more)))).unreadable.length, 1, size);
  // Without a size of its own on the page, nobody knows yet what it is.
  const unknown = {
    'not displayed': `${BUTTON} style="display:none"`, 'large but not displayed': 'width="600" height="400" style="display:none"', 'no size given, not displayed': 'style="display:none"', 'percentages, not displayed': 'style="width:50%;height:40%;display:none"',
    'no height yet': 'width="100%" height="0" style="border:0"', 'no size': 'style="border:0;width:0;height:0"', 'one pixel': 'style="border:0;width:1px;height:1px"', 'a line': 'style="border:0;width:300px;height:2px"', 'invisible': `${BUTTON} style="visibility:hidden"`, 'see-through': `${BUTTON} style="opacity:0"`,
  };
  for (const [size, more] of Object.entries(unknown)) {
    const { unreadable, unreadNotes } = await withPart(PLACES.inside(from(providers[0], more)));
    assert.deepEqual([unreadable, unreadNotes], [['a frame from www.linkedin.com that is not loaded yet: scroll to it and read again'], []], size);
  }
  for (const around of ['display:none', 'visibility:hidden', 'opacity:0', 'width:0;height:0;overflow:hidden']) {
    assert.equal((await withPart(PLACES.inside(`<div style="${around}">${from(providers[0], BUTTON)}</div>`))).unreadable.length, 1, around);
  }
  // Still loading: its first, empty page can be read.
  const lazy = await withPart(PLACES.inside(`<div style="height:9000px"></div>${from(providers[0], `${BUTTON} loading="lazy"`)}`));
  assert.match(lazy.unreadable.join(), /not loaded yet: scroll to it and read again/);
  // Another host does not become one by its title, name, path or a similar address.
  for (const src of ['linkedin.com.example.test/x', 'notlinkedin.com/x', 'www.example.test/www.linkedin.com', 'www.google.com/x', 'apple.com/x']) {
    assert.equal((await withPart(PLACES.inside(from(src, `${BUTTON} title="Apply with LinkedIn" name="linkedin"`)))).unreadable.length, 1, src);
  }
  assert.equal((await withPart(PLACES.inside(`${custom('linkedin-button', draws('closed'))}Apply with LinkedIn</linkedin-button>`))).unreadable.length, 1, 'a component has no host');
});

// Parts that block even where a complete form can be read outside them.
const hiddenStyle = "this.style.display = 'none'; ";
const POINTS = {
  'a frame addressed to an application': from('forms.example.test/apply/1'),
  'a frame from a known applicant system': from('boards.greenhouse.io/embed/x'),
  'a frame on a careers host': from('careers.example.test/f/1'),
  'a frame with no size yet': from('forms.example.test/application?x=1', 'width="0" height="0"'),
  'a frame of one pixel': from('jobs.lever.co/x', 'style="width:1px;height:1px"'),
  'a frame not displayed': from('forms.example.test/cv/new', 'style="display:none"'),
  'a frame named for a résumé': from('forms.example.test/x', 'name="resumeFrame"'),
  'a frame titled for an upload': from('forms.example.test/x', 'title="Upload your documents"'),
  'a frame labelled for a file': from('forms.example.test/x', 'aria-label="Attach a file"'),
  'a frame with a telling id': from('forms.example.test/x', 'id="job-application"'),
  'a closed upload component': custom('closed-upload', draws('closed')) + '</closed-upload>',
  'the same with slotted label text': custom('acme-part', draws('closed', '<slot></slot><input type="file">')) + 'Résumé</acme-part>',
  'the same with a hidden value beside it': custom('acme-part', draws('closed', '<slot></slot><input type="file">')) + 'Résumé<input type="hidden" name="token"></acme-part>',
  'the same, hidden': custom('closed-upload', draws('closed', '<input type="file">', hiddenStyle)) + '</closed-upload>',
  'the same, hidden, with label text': custom('acme-part', draws('closed', '<slot></slot><input type="file">', hiddenStyle)) + '<span>Upload a CV</span></acme-part>',
  'a closed component labelled for a résumé': custom('acme-part', draws('closed')).replace(/<acme-part>$/, '<acme-part label="Résumé">') + '</acme-part>',
  'a closed form control': [custom('closed-field', "static formAssociated = true; constructor() { super(); this.attachInternals(); } connectedCallback() { this.attachShadow({ mode: 'closed' }).innerHTML = '<slot></slot>'; }") + 'Attach a file</closed-field>', /closed-field/],
};
// These may only need time: the worker scrolls to them and reads again.
const PENDING = {
  'an upload component not defined yet': '<closed-upload></closed-upload>',
  'the same with label text': '<acme-part>Upload your résumé</acme-part>',
  'an application component not defined yet': '<acme-application></acme-application>',
  'an application frame that waits to load': '<div style="height:20000px"></div>' + from('forms.example.test/apply', 'loading="lazy" width="600" height="400"'),
};
test('a part that points to an application blocks, wherever it is, at any size, hidden or not', { skip }, async () => {
  for (const [name, entry] of Object.entries({ ...POINTS, ...PENDING })) {
    const markup = [entry].flat()[0];
    for (const [place, put] of Object.entries(PLACES)) {
      const page = await withPart(put(markup));
      assert.equal(page.unreadable.length, 1, `${name}, ${place}: ${JSON.stringify([page.unreadable, page.unreadNotes])}`);
      assert.deepEqual(page.unreadNotes, [], `${name}, ${place}`);
      assert.match(page.unreadable[0], /^(a frame from [\w.-]+|the component <[\w-]+>)/, name);
      assert.equal(/ yet: scroll to it and read again$/.test(page.unreadable[0]), name in PENDING, `${name}: ${page.unreadable[0]}`);
      const result = prepared(page);
      assert.equal(result.status, 'parked', `${name}, ${place}`);
      assert.match(result.reasons.join(), /could not be read/, name);
      if (name in PENDING) assert.match(result.reasons.join(), /read again/, name);
    }
  }
});

test('any part in the form, or between its fields and its button, blocks', { skip }, async () => {
  const parts = {
    'a frame from an unknown host': from('unheard-of.example.test/w/1'),
    'a frame with no size yet': from('unheard-of.example.test/w/1', 'width="0" height="0"'),
    'a frame not displayed': from('unheard-of.example.test/w/1', 'style="display:none"'),
    'a sandboxed frame': '<iframe src="/standard.html" sandbox="allow-scripts"></iframe>',
    'an embedded page': `<object data="${foreign}/standard.html" type="text/html" width="600" height="400"></object>`,
    'a closed component': custom('acme-part', draws('closed')) + '</acme-part>',
    'a frame in a frame': `<iframe srcdoc="${escaped(from('unheard-of.example.test/w/1'))}"></iframe>`,
    'a frame in a shadow root': shadow('host', from('unheard-of.example.test/w/1')),
  };
  for (const [name, markup] of Object.entries(parts)) {
    for (const place of ['inside', 'between']) {
      const page = await withPart(PLACES[place](markup));
      assert.deepEqual([page.unreadable.length, page.unreadNotes], [1, []], `${name}, ${place}`);
      assert.equal(prepared(page).status, 'parked', `${name}, ${place}`);
    }
    assert.deepEqual((await withPart(PLACES.after(markup))).unreadable, [], `${name}, after the form`);
  }
  // One form around the whole page is not the application form.
  const around = (before, among) => withPart(`<form method="post" action="/submit"><nav>Menu</nav>${before}<h1>Example Role</h1>${CONTACT}${among}${SUBMIT}<footer>Footer</footer></form>`);
  assert.deepEqual((await around(parts['a frame not displayed'], '')).unreadable, []);
  assert.equal((await around('', parts['a frame not displayed'])).unreadable.length, 1);
  // A part of another form on the page is not in the application.
  for (const other of [
    `<form role="search"><input aria-label="Search"><button>Search</button>${parts['a frame from an unknown host']}</form>`,
    `<form class="newsletter"><input type="email" aria-label="Email">${parts['a frame from an unknown host']}<button>Subscribe</button></form>`,
  ]) {
    const page = await withPart(PLACES.after(other));
    assert.deepEqual([page.unreadable.length, page.unreadNotes.length], [0, 1], other);
  }
});

test('without a complete readable form, any sizeable part that was not read blocks', { skip }, async () => {
  const frame = from('unheard-of.example.test/w/1');
  const FORMS = {
    'no form': '<h1>Example Role</h1>',
    'a search and a newsletter': '<form role="search"><input aria-label="Search"><button>Search</button></form><form><input name="n" aria-label="Your name"><input type="email" aria-label="Email"><button>Subscribe</button></form>',
    'a contact form': '<form><input aria-label="Your name"><input type="email" aria-label="Email"><textarea aria-label="Message"></textarea><button>Send</button></form>',
    'a sign-in form': '<form><input aria-label="User name"><input type="email" aria-label="Email"><input type="password" aria-label="Password"><button>Sign in</button></form>',
    'a form without a button': CONTACT,
    'contact fields that are hidden': `<form style="display:none">${CONTACT}${SUBMIT}</form>`,
    'questions only': '<form><input aria-label="Why us?"><button>Submit</button></form>',
  };
  for (const [name, markup] of Object.entries(FORMS)) {
    const page = await withPart(markup + frame);
    assert.deepEqual([page.completeForm, page.unreadable], [false, ['a frame from unheard-of.example.test']], name);
    assert.deepEqual((await withPart(markup + from('unheard-of.example.test/w/1', 'width="80" height="80"'))).unreadable, [], `${name}, a small frame`);
  }
  const lazy = await withPart(`<div style="height:20000px"></div>${from('unheard-of.example.test/w/1', 'loading="lazy" width="600" height="400"')}`);
  assert.match(lazy.unreadable.join(), /not loaded yet: scroll to it and read again$/);
  const grows = await withPart(from('unheard-of.example.test/w/1', 'width="100%" height="0"'));
  assert.equal(grows.unreadable.length, 1, 'a frame that has its width and no height yet');
  const closed = await withPart(custom('acme-part', draws('closed').replace("this.style.display = 'block'; ", "this.style.cssText = 'display:block;width:600px;height:400px'; ")) + '</acme-part>');
  assert.equal(closed.unreadable.length, 1, 'a closed component as large as a form');
});

// The application itself is in a frame of another site, beside these.
const APART = {
  'contact fields and a button spread over the page': '<aside><input name="name"></aside><footer><form><input type="email"><button type="submit">Submit</button></form></footer>',
  'the same without a form': '<aside><input name="name"></aside><input type="email" aria-label="Email"><footer><button>Submit</button></footer>',
  'a newsletter by its text': '<footer><form><p>Subscribe to our newsletter</p><input name="name"><input type="email"><button type="submit">Submit</button></form></footer>',
  'the same outside a footer': '<form><p>Subscribe to our newsletter</p><input name="name"><input type="email"><button type="submit">Submit</button></form>',
  'the same without a form element': '<div><p>Subscribe to our newsletter</p><input name="name"><input type="email"><button type="button">Submit</button></div>',
  'a form in a footer that says nothing': '<footer><form><input name="name"><input type="email"><button>Submit</button></form></footer>',
  'a form in a menu': '<nav><form><input name="name"><input type="email"><button>Go</button></form></nav>',
  'job alerts that mention a CV': '<form><h3>Job alerts</h3><p>No CV needed. We send you every job that fits.</p><input name="name"><input type="email"><button>Submit</button></form>',
  'job alerts by a heading before it': '<div><h3>Get job alerts</h3><form><input name="name"><input type="email"><button>Submit</button></form></div>',
  'a talent community that takes a CV': '<form><fieldset><legend>Join our talent community</legend><input name="name"><input type="email"><input type="file" aria-label="CV"></fieldset><button>Submit</button></form>',
  'a demo': '<form><h2>Request a demo</h2><input name="name"><input type="email"><button>Submit</button></form>',
  'a demo by its button': '<form><input name="name"><input type="email"><button>Book a demo</button></form>',
  'contact us': '<form><legend>Contact us</legend><input name="name"><input type="email"><button>Send</button></form>',
  'contact us, as plain text': '<form><div>Contact us</div><input name="name"><input type="email"><button>Send</button></form>',
  'refer a friend': '<form><h3>Refer a friend</h3><input name="name"><input type="email"><button>Send</button></form>',
  'a sign-in': '<form><h2>Sign in</h2><input aria-label="Name"><input type="email"><button>Continue</button></form>',
  'one form with the fields, another with the button': `<form>${CONTACT}</form><form><button>Submit</button></form>`,
  'single fields spread over the page': '<div><input aria-label="Name"></div><div><input type="email"><button type="button">Submit</button></div>',
  'a newsletter between other buttons': '<button>Next</button><div><p>Subscribe for news</p><input aria-label="Name"><input type="email"><button type="button">Submit</button></div><button>Next</button>',
  'a waiting list': '<form><h3>Join the waitlist</h3><input name="name"><input type="email"><button>Submit</button></form>',
  'a whole-page form whose only fields are in its footer': '<form><nav>Menu</nav><footer><input name="name"><input type="email"><button>Submit</button></footer></form>',
};
test('an application in a frame blocks, whatever other forms the page has', { skip }, async () => {
  const frame = from('unheard-of.example.test/w/1', 'width="600" height="500"');
  for (const [name, markup] of Object.entries(APART)) {
    for (const page of [await withPart(frame + markup), await withPart(markup + frame)]) {
      assert.deepEqual([page.completeForm, page.unreadable, page.unreadNotes], [false, ['a frame from unheard-of.example.test'], []], name);
      const result = prepared(page);
      assert.equal(result.status, 'parked', name);
      assert.match(result.reasons.join(), /could not be read/, name);
    }
    // Without the frame there is still no form that is known to take no résumé.
    assert.equal(prepared(await withPart(markup)).status, 'parked', name);
  }
});

test('ordinary application forms still count as complete', { skip }, async () => {
  const alerts = '<p><label><input type="checkbox" id="alerts"> Subscribe me to job alerts</label></p>';
  const cases = {
    'a consent line about job alerts': `<form>${CONTACT}${alerts}${SUBMIT}</form>`,
    'the same beside a résumé': `<form>${CONTACT}<label>Résumé <input type="file"></label>${alerts}${SUBMIT}</form>`,
    'the same without a label element': `<form>${CONTACT}<p><input type="checkbox" aria-label="Alerts"> <span>Subscribe me to job alerts and the newsletter</span></p>${SUBMIT}</form>`,
    'a section about job alerts at the end': `<form><h2>Your details</h2>${CONTACT}<label>Résumé <input type="file"></label><h3>Job alerts</h3>${alerts}${SUBMIT}</form>`,
    'one form around the whole page': `<form><h1>Example Role</h1>${CONTACT}${SUBMIT}<footer><p>Subscribe to our newsletter</p><input aria-label="Email for news"><button>Subscribe</button></footer></form>`,
    'the same with a menu': `<form><nav><a href="#">Sign in</a> <input aria-label="Search"><button>Search</button></nav><h1>Example Role</h1>${CONTACT}${SUBMIT}<footer>Contact us</footer></form>`,
    'fields in several fieldsets': '<form><fieldset><legend>About you</legend><input aria-label="Full name"></fieldset><fieldset><legend>How to reach you</legend><input aria-label="Email" type="email"></fieldset><fieldset><legend>Finish</legend><button>Submit</button></fieldset></form>',
    'the button in the footer of the form': `<form>${CONTACT}<footer>${SUBMIT}</footer></form>`,
    'an application in a page footer': `<footer><form><h3>Apply now</h3>${CONTACT}${SUBMIT}</form></footer>`,
    'a line to sign in first': `<form><p>Already have a profile? Sign in.</p>${CONTACT}<label>LinkedIn <input></label>${SUBMIT}</form>`,
    'a role named after a word': `<h1>Search Engineer</h1><form>${CONTACT}${SUBMIT}</form>`,
    'without a form element, beside a newsletter': `<main><h1>Example Role</h1><div>${CONTACT}</div><div><button type="button">Submit</button></div></main><footer>${APART['the same without a form element']}</footer>`,
  };
  for (const [name, markup] of Object.entries(cases)) {
    const page = await withPart(markup + from('www.youtube.com/embed/x'));
    assert.deepEqual([page.completeForm, page.unreadable], [true, []], name);
  }
});

test('a complete form is recognised in the shapes sites give it', { skip }, async () => {
  const cases = {
    'a plain form': PLACES.after(''),
    'without a form element': PLACES.between(''),
    'first and last name, phone': '<form><input name="firstName"><input name="lastName"><input type="tel" name="phone"><button>Next</button></form>',
    'a résumé and an email': '<form><input type="file" name="resume"><input name="email"><input type="submit" value="Apply"></form>',
    'in a window on the page': `<div role="dialog">${CONTACT}<button type="button">Submit application</button></div>`,
    'fields and button in open components': `<main>${custom('text-box', "connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<input>'; }")}</text-box><script>document.querySelector('text-box').setAttribute('label', 'Name');</script>
      <text-box label="Email"></text-box>${custom('app-button', "connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<button><slot></slot></button>'; }")}Submit</app-button></main>`,
    'a note to the hiring team': '<form><input aria-label="Name"><input type="email" aria-label="Email"><textarea aria-label="Message to the hiring team"></textarea><button>Send</button></form>',
  };
  for (const [name, markup] of Object.entries(cases)) assert.equal((await withPart(markup)).completeForm, true, name);
});

test('tags a framework never defines do not wait for ever, and a part is read once it is there', { skip }, async () => {
  const angular = await withPart(`<app-root ng-version="17.0.0">${PLACES.inside('<app-file-list></app-file-list><app-resume-header>Résumé</app-resume-header>')}</app-root>`);
  assert.deepEqual([angular.unreadable, angular.completeForm], [[], true]);
  const wrapped = await withPart(PLACES.inside('<x-file-upload><label>Résumé <input type="file" id="cv"></label></x-file-upload>'));
  assert.deepEqual([wrapped.unreadable, wrapped.fields.map((f) => f.key)], [[], ['name', 'email', 'cv']]);
  const page = await withPart(PLACES.inside('<late-upload></late-upload>'));
  assert.equal(page.unreadable.length, 1);
  await evaluate(`customElements.define('late-upload', class extends HTMLElement { ${draws('open')} })`);
  const again = await evaluate('tapjobForm.inspect()');
  assert.deepEqual([again.unreadable, again.fields.map((f) => f.key)], [[], ['name', 'email', 'cv']]);
  // Same-origin and still loading: read once it has loaded.
  const lazy = await withPart(PLACES.inside('<div style="height:20000px"></div><iframe id="late" src="/standard.html" loading="lazy" width="600" height="400"></iframe>'));
  assert.match(lazy.unreadable.join(), /not loaded yet/);
  await evaluate("new Promise((done) => { const f = document.getElementById('late'); f.onload = done; f.scrollIntoView(); })");
  const loaded = await evaluate('tapjobForm.inspect()');
  assert.deepEqual([loaded.unreadable, loaded.fields.some((f) => f.key === 'sponsorship')], [[], true]);
});

test('parts that are read, or hold nothing, are not listed at all', { skip }, async () => {
  const cases = {
    'an open component': [custom('open-upload', draws('open')) + '</open-upload>', 'cv'],
    'a component around ordinary controls': [custom('plain-group', "connectedCallback() { this.style.display = 'block'; }") + '<input id="inside"></plain-group>', 'inside'],
    'a form control around its own input': [custom('light-field', 'static formAssociated = true;') + '<input id="inside"></light-field>', 'inside'],
    'an empty component': [custom('empty-part', '') + '</empty-part>'],
    'an empty frame': ['<iframe></iframe><iframe src="about:blank"></iframe>'],
    'a picture': ['<object data="data:image/svg+xml,%3Csvg/%3E" type="image/svg+xml"></object>'],
  };
  for (const [name, [markup, key]] of Object.entries(cases)) {
    const page = await withPart(PLACES.inside(markup));
    assert.deepEqual([page.unreadable, page.unreadNotes, page.captcha], [[], [], false], name);
    assert.deepEqual(page.fields.map((f) => f.key), ['name', 'email', ...(key ? [key] : [])], name);
  }
});

test('a page that mentions a résumé without an upload for it is never sent without one', { skip }, async () => {
  const mentions = {
    'in the text': '<p>Please email your resume to us.</p>',
    'with accents': '<p>Joignez votre résumé.</p>',
    'as a CV': '<p>No CV, no interview.</p>',
    'in a frame': '<iframe srcdoc="<p>Send your curriculum vitae</p>"></iframe>',
    'in a shadow root': shadow('host', '<p>Résumé required</p>'),
  };
  for (const [name, markup] of Object.entries(mentions)) {
    const page = await withPart(PLACES.after(markup));
    assert.deepEqual([page.mentionsResume, page.completeForm], [true, true], name);
    const result = prepared(page);
    assert.equal(result.status, 'parked', name);
    assert.match(result.reasons.join(), /mentions a résumé/, name);
  }
  for (const [name, markup] of Object.entries({
    'no word of it': '<p>We are hiring.</p>', 'a verb': '<p>You can save and resume later, or resume your application.</p>',
    'a hidden text': '<p style="display:none">resume</p>', 'part of a word': '<p>She presumed so. ACV growth.</p>',
  })) {
    const page = await withPart(PLACES.after(markup));
    assert.equal(page.mentionsResume, false, name);
    assert.equal(prepared(page).manifest?.resumeUpload, false, name);
  }
  // No complete form was read, so nothing shows that it takes no résumé.
  const partial = await withPart('<label for="name">Full name</label><input id="name">');
  assert.equal(partial.completeForm, false);
  assert.equal(prepared(partial).status, 'parked');
});

test('controls that look alike in different parts stay apart, and take their label from the component', { skip }, async () => {
  const group = '<fieldset><legend>Choice</legend><label><input type="radio" name="pick" value="1"> One</label><label><input type="radio" name="pick" value="2" CHECKED> Two</label></fieldset>';
  const page = await withPart(`${CONTACT}${group.replace('CHECKED', '')}<input id="same" aria-label="First">
    <iframe srcdoc="${escaped(`${group.replace('CHECKED', 'checked')}<input id="same" aria-label="Second">`)}" width="300" height="200"></iframe>
    ${custom('file-box', "connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<input type=file id=f>'; }")}</file-box>
    <script>document.querySelector('file-box').setAttribute('label', 'Curriculum vitae');</script>`);
  assert.equal(new Set(page.fields.map((f) => f.key)).size, page.fields.length);
  const picks = page.fields.filter((f) => f.type === 'radio');
  assert.deepEqual(picks.map((f) => f.value), ['', 'Two']);
  assert.equal(await evaluate(`tapjobForm.element(${JSON.stringify(picks[1].key)}, 'One').ownerDocument === document`), false);
  const same = page.fields.filter((f) => ['First', 'Second'].includes(f.label));
  assert.equal(await evaluate(`tapjobForm.element(${JSON.stringify(same[1].key)}).getAttribute('aria-label')`), 'Second');
  assert.equal(page.fields.at(-1).label, 'Curriculum vitae');
  // A frame that is not shown holds nothing the person could see.
  const hidden = await withPart('<input id="name"><iframe srcdoc="<input type=file id=cv>" style="visibility:hidden"></iframe>');
  assert.deepEqual(hidden.fields.map((f) => [f.key, f.visible]), [['name', true], ['cv', false]]);
});

test('waiting for the browser ends when it is silent, gone or disconnected', { skip }, async () => {
  const forever = { expression: 'new Promise(() => {})', awaitPromise: true };
  const one = await launch(join(temp, 'second'));
  try {
    await assert.rejects(one.send('Runtime.evaluate', forever, 300), /took more than 0\.3 seconds/);
    const waiting = assert.rejects(one.send('Runtime.evaluate', forever), /The browser exited|connection to the browser closed/);
    const started = Date.now();
    one.close();
    await waiting;
    assert.ok(Date.now() - started < 20000);
    await assert.rejects(one.send('Runtime.evaluate', forever), /The browser exited|connection to the browser closed/);
  } finally {
    one.close();
  }
});

test('tick boxes come with the question they stand under, and a name in the code is not one', { skip }, async () => {
  const boxes = (...labels) => labels.map((label, i) => `<label><input type="checkbox" id="t${i}"> ${label}</label>`).join('');
  const PAIR = boxes('Male', 'Female');
  const cases = [
    [`<fieldset><legend>Gender</legend>${PAIR}</fieldset>`, 'Gender'],
    [`<fieldset><legend>Sex assigned at birth</legend><div>${PAIR}</div></fieldset>`, 'Sex assigned at birth'],
    [`<fieldset><legend>Gender</legend><p>of your emergency contact</p>${PAIR}</fieldset>`, 'Gender of your emergency contact'],
    [`<div role="group" aria-label="Gender">${PAIR}</div>`, 'Gender'],
    [`<p id="q">Gender of your spouse</p><div role="group" aria-labelledby="q">${PAIR}</div>`, 'Gender of your spouse'],
    [`<h3>Gender</h3><div>${PAIR}</div>`, 'Gender'],
    [`<div><p>What is your gender?</p><ul><li>${boxes('Male')}</li><li><label><input type="checkbox" id="t1"> Female</label></li></ul></div>`, 'What is your gender?'],
    [`<div><span>Gender</span>${PAIR}</div>`, 'Gender'],
    [`<fieldset><legend>Your emergency contact</legend><p>Gender</p><div>${PAIR}</div></fieldset>`, 'Your emergency contact Gender'],
    [`<fieldset><legend>Your emergency contact</legend><fieldset><legend>Gender</legend>${PAIR}</fieldset></fieldset>`, 'Your emergency contact Gender'],
    [`<div>${PAIR}</div>`, ''],
    [`<label>Phone <input id="ph"></label><div>${PAIR}</div>`, ''],
  ];
  for (const [markup, question] of cases) {
    const { fields } = await withPart(`<form>${CONTACT}<div>${markup}</div>${SUBMIT}</form>`);
    const read = fields.filter((f) => f.type === 'checkbox');
    assert.deepEqual(read.map((f) => [f.label, f.question ?? '']), [['Male', question], ['Female', question]], markup);
    assert.equal(new Set(read.map((f) => f.group)).size, 1, markup);
  }
  // Two lists under two headings are two questions.
  const two = await withPart(`<form>${CONTACT}<fieldset><legend>Race</legend>${boxes('White', 'Asian')}</fieldset><fieldset><legend>Veteran status</legend><label><input type="checkbox" id="v"> Veteran</label></fieldset>${SUBMIT}</form>`);
  assert.deepEqual(two.fields.filter((f) => f.type === 'checkbox').map((f) => f.question), ['Race', 'Race', 'Veteran status']);
  // Where a field stands, and what it is really called.
  const LIST = '<option value=""></option><option value="m">Male</option>';
  const other = await withPart(`<form>${CONTACT}<fieldset><legend>Emergency contact</legend><label>Gender <select id="s1">${LIST}</select></label></fieldset><select name="gender">${LIST}</select>
    <p>Gender of your spouse</p><label><input type="radio" name="gender2" value="1"> Male</label><label><input type="radio" name="gender2" value="2"> Female</label>${SUBMIT}</form>`);
  const by = (key) => other.fields.find((f) => f.key === key);
  assert.deepEqual([by('s1').label, by('s1').section, by('s1').unlabelled], ['Gender', 'Emergency contact', undefined]);
  assert.deepEqual([by('gender').label, by('gender').unlabelled], ['gender', true]);
  assert.deepEqual([by('gender2').label, by('gender2').unlabelled], ['Gender of your spouse', undefined]);
});

// What preparing makes of a section, for a job called Example Role.
const partOf = async (markup) => {
  const { fields } = await withPart(markup);
  return Object.fromEntries(fields.map((f) => [f.key, f.section ?? '']));
};
const LIST = '<label>Gender <select id="g"><option value=""></option><option value="m">Male</option></select></label>';
const IN = '<label>Name <input id="other"></label>';

test('a heading counts only inside the part of the page it stands in', { skip }, async () => {
  const closed = ['section', 'article', 'fieldset', 'details open', 'div role="region"', 'div role="group"', 'div role="tabpanel"'];
  for (const tag of closed) {
    const end = tag.split(' ')[0];
    for (const inner of [`<h3>Emergency Contact</h3>${IN}`, `<div><h2>Emergency Contact</h2></div><h4>More</h4><p>${IN}</p>`]) {
      const sections = await partOf(`<form>${CONTACT}<${tag}>${inner}</${end}>${LIST}<p><label>Phone <input id="ph" type="tel"></label></p>${SUBMIT}</form>`);
      assert.match(sections.other, /Emergency Contact/, tag);
      assert.deepEqual([sections.g, sections.ph], ['', ''], `${tag}: ${inner}`);
    }
    // Inside it, it counts for every part within, also under a heading of the same level.
    const nested = await partOf(`<form>${CONTACT}<${tag}><h2>Emergency Contact</h2>${IN}<section><h2>Optional details</h2>${LIST}</section></${end}>${SUBMIT}</form>`);
    assert.equal(nested.g, 'Emergency Contact · Optional details', tag);
  }
  const cases = [
    // Another form, and a component.
    [`<form><h3>Refer a friend</h3><input id="fr"><button>Send</button></form><form>${CONTACT}${LIST}${SUBMIT}</form>`, ''],
    // A part that holds nothing but the heading is the heading of what follows.
    [`<form>${CONTACT}<section><h2>Emergency Contact</h2></section><section>${LIST}</section>${SUBMIT}</form>`, 'Emergency Contact'],
    [`<form>${CONTACT}<h2>Emergency Contact</h2>${IN}<section><h2>About you</h2>${LIST}</section>${SUBMIT}</form>`, 'About you'],
    [`<form>${CONTACT}<ul><li><h2>Emergency Contact</h2></li><li>${LIST}</li></ul>${SUBMIT}</form>`, 'Emergency Contact'],
  ];
  for (const [markup, section] of cases) assert.equal((await partOf(markup)).g, section, markup);
});

test('the title of the page is no heading of a part of the form', { skip }, async () => {
  const form = (inside) => `<form>${inside}${CONTACT}${LIST}${SUBMIT}</form>`;
  const cases = [
    [`<h1>Emergency Medicine Careers</h1>${form('')}`, ''],
    [`<header><div role="heading" aria-level="1">Your partner in care</div></header>${form('<h2>About you</h2>')}`, 'About you'],
    [form('<input type="hidden" name="csrf"><h1>Next of kin team</h1><h2>About you</h2>'), 'About you'],
    [`<main><h1>Emergency Medicine Careers</h1><h2>Children’s Services</h2>${form('')}</main>`, 'Children’s Services'],
    // A second one, or one between the fields, is a heading like any other.
    [`<h1>Example Role</h1><h1>Emergency Contact</h1>${form('')}`, 'Emergency Contact'],
    [`<form>${CONTACT}<h1>Emergency Contact</h1>${LIST}${SUBMIT}</form>`, 'Emergency Contact'],
    [`<h2>Emergency Contact</h2>${form('')}`, 'Emergency Contact'],
    [`${custom('x-page', draws('open', `<h1>Emergency Medicine Careers</h1><form>${CONTACT}${LIST}${SUBMIT}</form>`))}</x-page>`, ''],
  ];
  for (const [markup, section] of cases) assert.equal((await partOf(markup)).g, section, markup);
});

test('a page whose title is about somebody else gets no answer about the person', { skip }, async () => {
  const form = (inside = '') => `<form>${inside}${CONTACT}${SUBMIT}</form>`;
  const asks = [
    `<h1>Emergency Contact</h1>${form()}`, `<h1>Your References</h1>${form()}`, `<h1>Next of kin</h1>${form()}`, `<h1>References</h1>${form()}`, form('<h1>Emergency Contact</h1>'),
    // The title of the document alone, and beside the name of the employer or a step.
    `<title>Emergency Contact</title>${form()}`, `<title>Your references | Example Co</title><h1>Step 3 of 5</h1>${form()}`, `<title>Example Co - Next of kin</title><h2>Contact</h2>${form()}`,
    // A heading that does not say whose details follow.
    `<h1>Emergency Contact</h1>${form('<h2>Contact details</h2>')}`, `<h1>Emergency Contact</h1>${form('<h2>Personal details</h2>')}`,
    // Within a frame's own page, and around the text of a banner.
    `<section><h1>Emergency Contact</h1><p>Two minutes left</p></section>${form()}`, `<h2>Your details</h2><h1>Emergency Contact</h1>${form()}`,
  ];
  const fills = [
    `<h1>Emergency Medicine Careers</h1>${form()}`, `<h1>Children’s Services</h1>${form()}`, `<h1>Partner Manager</h1>${form()}`, `<title>Partner Manager - Example Co</title>${form()}`,
    `<h1>Partner</h1>${form()}`, `<h1>Children</h1>${form()}`, `<title>Emergency | Apply</title><h1>Emergency</h1>${form()}`,
    `<h1>Emergency Contact</h1>${form('<h2>Your details</h2>')}`, `<h1>Your References</h1>${form('<fieldset><legend>About you</legend></fieldset><h3>Applicant’s information</h3>')}`,
    `<section><h1>Emergency Contact</h1><form><input id="other" aria-label="Name"></form></section>${form()}`, `${form()}<h1>Emergency Contact</h1>`,
  ];
  const outcome = async (markup) => {
    const page = await withPart(markup);
    // Asked where the form insists, and otherwise taken out again.
    page.fields.find((f) => f.key === 'name').required = true;
    const result = prepared(page);
    const out = result.actions.filter(({ key, op }) => op === 'clear' && ['name', 'email'].includes(key));
    assert.equal(result.reasons.some((reason) => reason.includes('Full name')), out.length > 0, markup);
    assert.ok([0, 2].includes(out.length), markup);
    return out.length > 0;
  };
  for (const markup of asks) assert.equal(await outcome(markup), true, markup);
  for (const markup of fills) assert.equal(await outcome(markup), false, markup);
});

test('a second person on a form gets no answer about the applicant, whatever the heading is', { skip }, async () => {
  const other = (more = '') => `<p><label>Full name <input id="n2"></label></p><p><label>Email <input id="m2" type="email"></label></p>${more}`;
  const cases = [
    [`<h2>Your details</h2>${CONTACT}<h2>Zorblat</h2>${other()}`, ['n2', 'm2']],
    [`${CONTACT}<fieldset><legend>Plim</legend>${other()}</fieldset>`, ['n2', 'm2']],
    [`<h2>Your details</h2>${CONTACT}<h2>Supervisor Information</h2>${other()}`, ['n2', 'm2']],
    [`<h2>Zorblat</h2>${other('<p><label>Relationship to you <input id="rel"></label></p>')}`, ['n2', 'm2']],
    [`<h2>Your details</h2>${CONTACT}<p><label>Confirm email <input id="m2" type="email"></label></p>`, []],
  ];
  const meanings = { n2: 'fullName', m2: 'email' };
  for (const [inside, others] of cases) {
    const { fields } = await withPart(`<form>${inside}${SUBMIT}</form>`);
    const given = fields.map((f) => ({ ...f, meaning: meanings[f.key] ?? f.meaning ?? { name: 'fullName', email: 'email' }[f.key] }));
    assert.deepEqual([...aboutOthers(given, ['Example Role', 'Example Co']).keys()].map((f) => f.key).filter((key) => key !== 'rel'), others, inside);
  }
});

test('a field comes with every heading it stands under, and the names of its groups', { skip }, async () => {
  const cases = [
    [`<h2>Emergency Contact</h2><h3>Optional details</h3>${LIST}`, 'Emergency Contact · Optional details'],
    [`<h2>Emergency Contact</h2><h3>Address</h3><p>x</p><h3>Optional details</h3>${LIST}`, 'Emergency Contact · Optional details'],
    [`<h2>Emergency Contact</h2><h3>Details</h3><h2>About you</h2>${LIST}`, 'About you'],
    [`<h3>Emergency Contact</h3><h2>About you</h2><h4>Voluntary</h4>${LIST}`, 'About you · Voluntary'],
    [`<h2>Emergency Contact</h2><h4>One</h4><h3>Two</h3>${LIST}`, 'Emergency Contact · Two'],
    [`<div role="heading" aria-level="2">Emergency Contact</div><div role="heading" aria-level="3">More</div>${LIST}`, 'Emergency Contact · More'],
    [`<h2>Contact</h2><fieldset><legend>Your spouse</legend><div role="group" aria-label="More">${LIST}</div></fieldset>`, 'Contact · Your spouse · More'],
    [`<section aria-label="Your references"><h3>Details</h3>${LIST}</section>`, 'Details · Your references'],
    [`<h2>Emergency Contact</h2><h3 style="display:none">Hidden</h3>${LIST}`, 'Emergency Contact'],
    [`<aside><h2>Refer your partner</h2></aside>${LIST}`, ''],
    [`<details open><summary>Emergency Contact</summary><h3>More</h3>${LIST}</details>`, 'More · Emergency Contact'],
    [`<table><caption>Emergency Contact</caption><tr><td>${LIST}</td></tr></table>`, 'Emergency Contact'],
  ];
  for (const [markup, section] of cases) {
    const { fields } = await withPart(`<form>${CONTACT}${markup}${SUBMIT}</form>`);
    assert.equal((fields.find((f) => f.key === 'g').section ?? '').replace(/^Apply[^·]*( · |$)/, ''), section, markup);
  }
  // Above the form, and around a component.
  const above = await withPart(`<h2>Emergency Contact</h2><form><h3>Details</h3>${CONTACT}${LIST}${SUBMIT}</form>`);
  assert.match(above.fields.find((f) => f.key === 'g').section, /Emergency Contact · Details$/);
  // Entries with one name and different values behind it are named.
  const same = await withPart(`<form>${CONTACT}<label>One <select id="one"><option value="1">Male</option><option value="2">Male</option><option value="3">Female</option></select></label>
    <label>Two <select id="two"><option value="1">Male</option><option value="1">Male</option></select></label>
    <fieldset><legend>Three</legend><label><input type="radio" name="three" value="1"> Male</label><label><input type="radio" name="three" value="2"> Male</label></fieldset>${SUBMIT}</form>`);
  assert.deepEqual(['one', 'two', 'three'].map((key) => same.fields.find((f) => f.key === key).mixed), [['Male'], undefined, ['Male']]);
});

// A field gets the meaning its own label or question suggests, without a look at
// what it stands under.
const MEANT = [
  [/phone code/, 'phoneCountry'], [/device type/, 'phoneType'], [/^country\b/, 'country'], [/start date/, 'startDate'],
  [/disab/, 'demographics.disability'], [/veteran/, 'demographics.veteran'], [/gender/, 'demographics.gender'], [/\brace\b/, 'demographics.race'], [/first name/, 'firstName'], [/last name/, 'lastName'],
  [/e-?mail|correo/, 'email'], [/phone|tel[eé]f/, 'phone'], [/\bname\b|nombre|\bnom\b|\bnimi\b/, 'fullName'], [/address|\bcity\b|\blocation\b/, 'location'], [/resume/, 'resume'],
];
// Parts of a date go by the group they stand in.
const meant = (f) => (/^(month|day|year|mm|dd|yyyy)$/i.test(f.label) && /start date/i.test(f.section) ? 'startDate'
  : MEANT.find(([words]) => words.test([f.label, f.question, ...f.options ?? []].join(' ').toLowerCase()))?.[1]);
const meaningIn = (f, means) => means[f.key] ?? means[f.label] ?? meant(f);
// Prepares one layout once: the keys that get a value, and the questions.
// `about` says about whom each field is, as whoever read the page would.
// `given` are the files it got before, and `form` what else is said of the form.
const prepareLayout = (page, { saved = {}, rows = [], round = 1, about = () => 'applicant', means = {}, given = [], now = NOW, letter, form, mode } = {}) => {
  const store = loadStore(snapshot((r) => {
    Object.assign(r.Applications.find((a) => a.applicationId === ids.app.H), { state: 'queued', answerIds: [], destination: page.url });
    r.Answers.find((a) => a.scope.field === 'startDate').scope.field = 'question.elsewhere';
    r.Answers.push(...structuredClone(rows), ...Object.entries({ fullName: 'Sam Example', firstName: 'Sam', lastName: 'Example', phone: '555 0100', location: 'Springfield', 'demographics.gender': ['Male', ['Male', 'Female', 'Decline to answer']],
      'demographics.race': ['White', ['White', 'Asian', 'Black or African American', 'Two or more races', 'Decline to answer']], 'demographics.disability': [DISABILITY[1], DISABILITY], 'demographics.veteran': [VETERAN[1], VETERAN], ...saved }).filter(([, said]) => said !== null)
      .map(([name, said], i) => ({ ...answer(60 + i, name, [said].flat()[0], [said].flat(2).slice(1)), question: { 'demographics.gender': 'Gender', 'demographics.race': 'Race', 'demographics.disability': 'Disability status', 'demographics.veteran': 'Veteran status' }[name] ?? name,
        scope: { field: name, jurisdiction: /^workAuth/.test(name) ? 'US' : 'any', recipient: 'any', reuse: 'reusable' } })));
  }));
  return prepare({
    store, applicationId: ids.app.H, now, accounts: ['person@example.test'], jurisdiction: 'US', channel: 'web', round, given, mode,
    posting: { url: 'https://jobs.example.test/H', title: 'Example Role', mentionsResume: true }, facts: [],
    files: { resume: { path: 'resume.pdf', digest: sha256('synthetic resume bytes') }, ...(letter && { letter }) },
    form: { ...page, allSectionsChecked: true, ...form, fields: page.fields.map((f) => ({ ...f, meaning: meaningIn(f, means), about: about(f.key) })) },
  });
};
const layout = async (markup, about) => {
  const page = await withPart(markup);
  const result = prepareLayout(page, { about });
  return {
    page, keys: page.fields.map((f) => f.key), filled: result.actions.filter((a) => a.value || ['check', 'upload'].includes(a.op)).map((a) => a.key),
    asks: result.save.answers.filter((a) => a.value === '').map((a) => a.question), values: Object.fromEntries(result.actions.map((a) => [a.key, a.value])),
  };
};
const theirs = (key) => /^[ox]/.test(key);
// With the right `about`, or with a careless one that calls every field the
// applicant's: then the rules alone must hold.
const wrongs = async (cases, careless = false) => {
  const wrong = [];
  for (const [name, one] of Object.entries(cases)) {
    const { asks = [], markup, agent, about = 'other' } = typeof one === 'string' ? { markup: one } : one;
    if (careless && agent) continue;
    const got = await layout(markup, (key) => (!careless && key.startsWith('o') ? about : 'applicant'));
    // Every control in the markup was read, whatever became of it.
    const ids = [...markup.matchAll(/<(?:input|select)\b[^>]*?\b(?:id|name)="([a-z]\w*)"/g)].map(([, id]) => id);
    for (const id of new Set(ids)) if (!got.keys.includes(id)) wrong.push(`${name}: ${id} was not read`);
    const say = (what) => wrong.push(`${name}: ${what}`);
    // The résumé goes last, once nothing else is open.
    for (const key of got.keys) if (key !== 'resume' && theirs(key) === got.filled.includes(key)) say(`${key} is ${theirs(key) ? `filled with "${got.values[key]}"` : 'not filled'}`);
    if (got.asks.length !== asks.length || !asks.every((ask, i) => ask.test(got.asks[i]))) say(`asks ${JSON.stringify(got.asks)}`);
    for (const [key, value] of Object.entries({ gender: 'Male', race: 'White', disability: DISABILITY[1], veteran: VETERAN[1] })) if (got.filled.includes(key) && got.values[key] !== value) say(`${key} is "${got.values[key]}"`);
  }
  return wrong;
};

test('every ordinary layout is filled without a question', { skip }, async () => {
  assert.ok(Object.keys(LAYOUTS).length >= 20);
  assert.deepEqual(await wrongs(LAYOUTS), []);
  for (const [name, one] of Object.entries(LAYOUTS)) {
    const got = await settle(typeof one === 'string' ? one : one.markup);
    if (got.keys?.includes('resume') || got.page.fields.some((f) => f.key === 'resume')) assert.equal(held(got, 'resume').files.length, 1, name);
    assert.equal(got.status, 'prepared', `${name}: ${got.reasons?.join('; ')}`);
  }
});

test('no layout with somebody else, or an unclear question, gets the applicant’s answer there', { skip }, async () => {
  assert.ok(Object.keys(OTHERS).length >= 20);
  assert.deepEqual([await wrongs(OTHERS), await wrongs(OTHERS, true)], [[], []]);
});

// What whoever looks at the page after an upload would say of each file. `was` is what the
// page showed before, `sees` what a layout has them say instead, look after look.
const FAILS = /fail|could ?n.t|could not|wrong|retry|maximum|exceeds|refused|unsupported/i;
const looksAt = async (page, given, was, sees, looks) => {
  // What only a card still shows is given as the upload it was.
  const kept = given.filter(({ key }) => !page.fields.some((f) => f.key === key));
  const fields = [...page.fields.map((f) => (given.some(({ key }) => key === f.key) ? { ...f, visible: true } : f)), ...kept.map(({ key, label }) => ({ key, label, type: 'file', visible: true, required: false, files: [] }))];
  const news = (await evaluate('document.body.innerText')).split('\n').map((one) => one.trim()).filter((one) => one && !was.includes(one));
  const claimed = [];
  return fields.map((f) => {
    if (f.opened) return { ...f, selected: /\p{L}+ \d{4}/u.exec(f.opened.join(' '))?.[0] ?? '' };
    if (f.type !== 'file') return f.near ? { ...f, shown: sees[f.key] ?? '' } : f;
    const got = given.findLast((one) => one.key === f.key);
    const before = got?.before ?? [];
    const lines = [...f.beside ?? [], ...page.shows.flat()].filter((one) => !before.includes(one));
    const judged = [...lines, ...f.passed ?? []].map((line) => ({ line, failed: FAILS.test(line) && !/auto-read/.test(line) }));
    const fixed = [sees[f.key]].flat();
    if (fixed[0]) return { ...f, upload: { lines: judged, ...fixed[Math.min(looks, fixed.length - 1)] } };
    const wrong = news.find((one) => FAILS.test(one) && !/auto-read/.test(one));
    const busy = [...lines, ...news].some((one) => /^(uploading|reading)|\b\d\d?%/i.test(one));
    const theirs = (one) => /cover|letter|CL_/i.test(one) === (f.key === 'letter');
    const name = got && lines.find((one) => /\.pdf|pdf\b/i.test(one) && !/e\.g\.|accepted/i.test(one) && theirs(one) && !claimed.includes(one));
    if (name) claimed.push(name);
    return { ...f, upload: wrong ? { state: 'refused', says: wrong } : busy ? { state: 'working', says: '' } : name ? { state: 'taken', says: name, lines: judged } : { state: 'unclear', says: '' } };
  });
};
const text = 'Dear team,\n\nI have done this work.\n\nSam Example';
const LETTER = { text, path: `proof/${ids.app.H}/letter.pdf`, textPath: `proof/${ids.app.H}/letter.txt`, digest: sha256('synthetic letter bytes') };
// Fills one layout for real, reading it again after every change. `rows` are the
// Answers rows this made, with the answers the person gave to them. `steps` are pressed
// one after the other to go on once all of one step is done, and `away` leaves the page
// after the file and comes back to a new one.
const settle = async (markup, { saved, rows = [], about, means = {}, sees = {}, opens = {}, unfold, steps, away, given = [], form, mode } = {}) => {
  const project = join(temp, 'layouts');
  mkdirSync(join(project, 'proof', ids.app.H), { recursive: true });
  writeFileSync(join(project, 'resume.pdf'), 'synthetic resume bytes');
  writeFileSync(join(project, LETTER.path), 'synthetic letter bytes');
  await withPart(markup);
  await evaluate('tapjobForm.lists()');
  let page = await evaluate('tapjobForm.inspect()');
  const first = page;
  if (unfold) {
    await evaluate(unfold);
    page = await evaluate('tapjobForm.inspect()');
  }
  // One step after another: what was read of a step while it was to be seen counts.
  const [all, parts] = [new Map(), []];
  const joined = (now) => {
    for (const f of now.fields) if (f.visible !== false || !all.has(f.key)) all.set(f.key, f);
    parts[step] = now.shows;
    return { ...now, fields: [...all.values()], shows: parts.filter(Boolean) };
  };
  const trace = [];
  const gave = []; // the uploads that got a file
  const began = received.length;
  const had = []; // how many files the server had before each round
  let [was, letter, looks, step] = [[], undefined, 0, 0];
  for (let round = 1; round <= 12;) {
    const now = new Date(Date.parse(NOW) + looks ** 2 * 10000).toISOString();
    if (steps) page = joined(page);
    const fields = (await looksAt(page, given, was, sees, looks)).map((f) => (f.key in opens ? { ...f, opens: opens[f.key] } : f));
    const more = steps && step < steps.length && { allSectionsChecked: false, moreAfterFile: true };
    const result = prepareLayout({ ...page, fields }, { saved, rows, round, about, means, given, now, letter, mode, form: { ...form, ...more } });
    // The calendar is opened, read, and closed again.
    if (/^Open the calendar/.test(result.reasons?.[0]) && !fields.some((f) => f.selected !== undefined)) {
      for (const { key } of fields.filter((f) => f.calendar && f.value)) await evaluate(`tapjobForm.element(${JSON.stringify(key)}).click()`);
      page = await evaluate('tapjobForm.inspect()');
      await evaluate("document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))");
      continue;
    }
    assert.notEqual(result.status, 'refused', result.reasons?.join('; '));
    rows = [...rows, ...result.save.answers];
    if (result.status === 'letter') { letter = LETTER; continue; }
    trace.push(result.actions.map(({ op }) => op));
    had.push(received.length - began);
    if (result.status === 'wait') {
      looks += 1;
      await wait(700);
    } else if (result.status !== 'fill' && !result.actions.length) {
      return { ...result, page: { ...page, fields: withShown(fields) }, rows, first, trace, gave, had, looks, given, took: await evaluate('window.took ?? 0'), wrongly: await evaluate('window.wrongly') };
    } else {
      round += 1;
      const files = result.actions.filter(({ op }) => op === 'upload');
      if (files.length) {
        given = withGiven(given, files, { ...page, fields: fields.map((f) => ({ ...f, meaning: meaningIn(f, means) })) }, now);
        was = (await evaluate('document.body.innerText')).split('\n').map((one) => one.trim());
        gave.push(...files.map(({ key }) => key));
      }
      for (const action of result.actions) await apply(action, project);
      if (files.length) {
        await wait(150);
        if (away) await open('part');
        // Choosing a file may load the page again.
        await until(() => evaluate("document.readyState === 'complete'").catch(() => false), 'the page did not come back');
        if (await evaluate('typeof tapjobForm') === 'undefined') { await evaluate(inspector); await evaluate('tapjobForm.guard()'); }
      }
    }
    page = await evaluate('tapjobForm.inspect()');
    if (steps?.[step] && given.length && await evaluate(steps[step])) { step += 1; round = 1; page = await evaluate('tapjobForm.inspect()'); }
  }
  throw new Error('did not settle');
};

test('no layout leaves a job stuck with nothing for the person to do', { skip }, async () => {
  const wrong = [];
  // Also when everything is called the applicant's.
  for (const careless of [false, true]) for (const [name, { markup, saved, holds = {}, asks = [], then = [], says, still, reads = {}, files, sent, reports = [], page, shows: seen, ...how }] of Object.entries({ ...STUCK, ...REAL, ...REVIEWED, ...SITES, ...AGAIN })) {
    if (careless && !/ id="o\w+"/.test(markup)) continue;
    const say = (what) => wrong.push(`${name}${careless ? ', carelessly' : ''}: ${what}`);
    const fill = (rows, given) => settle(markup, { ...how, saved, rows, given, about: (key) => (key.startsWith('o') && !careless ? 'other' : 'applicant') });
    const shown = async () => {
      if (await evaluate('window.wrongly')) say(`pressed ${await evaluate('window.wrongly')}`);
      if (page && await evaluate(page) !== seen) say(`the page shows "${await evaluate(page)}"`);
    };
    // The file goes last, alone and once, and never from a job that is parked.
    const shared = () => {
      const at = got.trace.findIndex((ops) => ops.includes('upload'));
      if (at < 0 ? got.status === 'prepared' : got.trace[at].some((op) => op !== 'upload')) say(`the file goes in ${JSON.stringify(got.trace)}`);
      if (got.took > got.gave.length || new Set(got.gave).size !== got.gave.length) say(`the file went ${JSON.stringify(got.trace)}`);
      if (got.status !== 'prepared' && at >= 0 && !sent) say('the file went although the job is parked');
      if (got.wrongly) say(`pressed ${got.wrongly}`);
    };
    let got = await fill([]);
    shared();
    for (const [key, wanted] of Object.entries(reads)) {
      const read = got.first.fields.find((f) => f.key === key) ?? {};
      for (const [what, value] of Object.entries(wanted)) if (JSON.stringify(read[what]) !== JSON.stringify(value)) say(`${key} reads ${what} ${JSON.stringify(read[what])}`);
    }
    const open = got.rows.filter((a) => a.value === '');
    if (open.length !== asks.length || !asks.every((ask, i) => ask.test(open[i].question))) say(`asks ${JSON.stringify(open.map((a) => a.question))}`);
    if (says) {
      await shown();
      if (got.status !== 'parked' || !says.test(got.changes.nextAction)) say(`${got.status}: ${got.reasons.join('; ')}`);
      continue;
    }
    if (asks.length) {
      if (got.status !== 'parked' || got.changes.blockers.join() !== 'question') say(`${got.status}: ${got.reasons.join('; ')}`);
      const told = got.rows.map((a) => (open.includes(a) ? { ...a, value: then[open.indexOf(a)] ?? '', source: 'person', answeredAt: NOW } : a));
      got = await fill(told, got.given);
      shared();
    }
    for (const one of reports) if (!got.report.some((line) => one.test(line))) say(`reports ${JSON.stringify(got.report)}`);
    for (const key of files ?? []) if (!got.gave.includes(key)) say(`${key} got no file`);
    if (still ? got.status !== 'parked' || !still.test(got.changes.nextAction) : got.status !== 'prepared') say(`${got.status}: ${got.reasons.join('; ')}`);
    for (const [key, value] of Object.entries(holds)) if ((held(got, key)?.value ?? held(got, key)?.checked) !== value) say(`${key} holds "${held(got, key)?.value ?? held(got, key)?.checked}"`);
    for (const one of reports) if (!got.report.some((line) => one.test(line))) say(`reports ${JSON.stringify(got.report)}`);
    await shown();
  }
  assert.deepEqual(wrong, []);
});

test('whole forms are finished, and the site gets the file only when nothing else is open', { skip }, async () => {
  assert.equal(Object.keys(SYSTEMS).length, 10);
  const wrong = [];
  for (const [name, { markup, asks = [], then, holds = {}, reports = [], ends, parks, again, page, shows, names = {}, needs = [], offers = [], gives = 'resume', later, ...how }] of Object.entries({ ...SYSTEMS, ...WHOLE })) {
    const say = (what) => wrong.push(`${name}: ${what}`);
    const before = asks.length ? await settle(markup, how) : { rows: [], had: [], trace: [] };
    const open = before.rows.filter((a) => a.value === '');
    if (asks.length && (before.status !== 'parked' || !before.changes.blockers.includes('question'))) say(`${before.status}: ${before.reasons.join('; ')}`);
    if (open.length !== asks.length || !asks.every((ask, i) => ask.test(open[i].question))) say(`asks ${JSON.stringify(open.map((a) => a.question))}`);
    for (const [i, all] of offers.entries()) if (JSON.stringify(open[i]?.choices) !== JSON.stringify(all)) say(`offers ${JSON.stringify(open[i]?.choices)}`);
    if (before.had.at(-1) || before.trace.flat().includes('upload')) say(`the site had the file of a parked job: ${JSON.stringify(before.trace)}`);
    const got = await settle(markup, { ...how, rows: before.rows.map((a) => (open.includes(a) ? { ...a, value: then[open.indexOf(a)], source: 'person', answeredAt: NOW } : a)) });
    // One round with the files and nothing else, after all others, unless there is another
    // step; one request for each, in it.
    const at = got.trace.findIndex((ops) => ops.includes('upload'));
    if (parks ? at >= 0 : at < 1 || got.trace[at].some((op) => op !== 'upload') || (!how.steps && !again && got.trace.slice(at + 1).flat().length)) say(`the file goes in ${JSON.stringify(got.trace)}`);
    if (new Set(got.gave).size !== got.gave.length || (!again && got.had.some((n, i) => n !== (at >= 0 && i > at ? got.gave.length : 0)))) say(`the site had ${got.had} files`);
    if (parks) {
      if (got.status !== 'parked' || !parks.test(got.reasons.join('; '))) say(`${got.status}: ${got.reasons.join('; ')}`);
    } else if (ends ? got.status !== 'parked' || !ends.test(got.changes.nextAction) : got.status !== 'prepared') say(`${got.status}: ${got.reasons.join('; ')} ${got.changes?.nextAction ?? ''}`);
    // What was recorded is what is read again before sending.
    if (got.status === 'prepared') {
      const recheck = (now) => checkPage({ ...now, allSectionsChecked: true, fields: now.fields.map((f) => ({ ...f, meaning: meaningIn(f, how.means ?? {}), about: 'applicant', ...(f.type === 'file' && { upload: got.page.fields.find(({ key }) => key === f.key).upload }) })) }, got.manifest, { given: got.given, now: NOW });
      const again = recheck(got.page);
      if (!again.ok) say(again.reason);
      // What changes after that is seen before it is sent, and somebody has to look again.
      if (later) {
        await evaluate('tapjobForm.release()');
        await evaluate(later[0]);
        await wait(150);
        const then = recheck(await evaluate('tapjobForm.inspect()'));
        if (then.ok || !later[1].test(then.reason) || !then.missing) say(`before it is sent: ${JSON.stringify(then)}`);
      }
    }
    if (!parks && !got.gave.includes(gives)) say('the résumé went nowhere');
    for (const [key, called] of Object.entries(names)) { const f = got.first.fields.find((one) => one.key === key); if (f?.label !== called) say(`${key} is called "${f?.label}"`); }
    for (const key of needs) if (!got.first.fields.some((f) => f.key === key && f.required)) say(`${key} need not be answered`);
    if (page && !later && await evaluate(page) !== shows) say(`the page shows "${await evaluate(page)}"`);
    for (const [key, value] of Object.entries(holds)) if ((held(got, key)?.value ?? held(got, key)?.checked) !== value) say(`${key} holds "${held(got, key)?.value ?? held(got, key)?.checked}"`);
    for (const one of reports) if (!got.report.some((line) => one.test(line))) say(`reports ${JSON.stringify(got.report)}`);
    if (await evaluate('window.wrongly')) say(`pressed ${await evaluate('window.wrongly')}`);
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual(sent, []);
});

test('choices the page draws are opened and changed only under the guard, and read back', { skip }, async () => {
  const { markup } = REAL['a list that searches, with a helper that insists'];
  await withPart(markup);
  await evaluate('tapjobForm.release()');
  await assert.rejects(evaluate('tapjobForm.lists()'), /guard\(\) first/);
  await assert.rejects(evaluate("tapjobForm.choose('xauth', 'Yes')"), /guard\(\) first/);
  await evaluate('tapjobForm.guard()');
  const closed = await evaluate('tapjobForm.inspect()');
  assert.deepEqual([held({ page: closed }, 'xauth').closed, held({ page: closed }, 'xauth').options], [true, undefined]);
  await evaluate('tapjobForm.lists()');
  assert.equal(await evaluate("document.querySelectorAll('[role=listbox]').length"), 0);
  const chosen = await evaluate("(async () => [await tapjobForm.choose('xauth', 'No'), await tapjobForm.choose('xauth', 'Perhaps'), await tapjobForm.choose('name', 'x')])()");
  assert.deepEqual(chosen, ['No', 'No', null]);
  // The option itself, for whoever has to click it, and the options of a list opened by hand.
  await withPart(markup);
  const byHand = await evaluate(`(async () => {
    const before = tapjobForm.element('xauth', 'Yes');
    document.querySelector('#xauth-box .control').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await new Promise((done) => setTimeout(done, 50));
    const { fields } = await tapjobForm.inspect();
    const option = tapjobForm.element('xauth', 'Yes').textContent;
    return [before, fields.find((f) => f.key === 'xauth').options, option];
  })()`);
  assert.deepEqual(byHand, [null, ['Yes', 'No'], 'Yes']);
  // What is only typed is no answer until an option is taken for it, by whoever does it.
  await withPart(REVIEWED['a list that keeps what was typed'].markup);
  await evaluate('tapjobForm.lists()');
  const byKey = await evaluate(`(async () => {
    const el = document.getElementById('xteam');
    const read = async () => (await tapjobForm.inspect()).fields.find((f) => f.key === 'xteam').value;
    const all = [];
    for (const said of ['Blue', 'Blue team']) {
      el.value = said;
      el.dispatchEvent(new InputEvent('input', { bubbles: true }));
      all.push(await read());
    }
    document.querySelector('#xteam-menu [role=option]').click();
    return [...all, await read()];
  })()`);
  assert.deepEqual(byKey, ['', '', 'Blue team']);
  // The same with a real mouse, whichever of its events the page listens to.
  for (const by of WAYS) for (const deaf of [false, true]) {
    await withPart(`<form>${keeping('xteam', 'Which team? *', ['Blue team', 'Red team'], { by, deaf })}</form>`);
    await evaluate('tapjobForm.lists()');
    await evaluate('tapjobForm.inspect()');
    const [x, y] = await evaluate(`(() => {
      const el = document.getElementById('xteam');
      el.focus();
      el.value = 'Blue team';
      el.dispatchEvent(new InputEvent('input', { bubbles: true }));
      const box = document.querySelector('#xteam-menu [role=option]').getBoundingClientRect();
      return [box.left + 5, box.top + 5];
    })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    assert.equal((await evaluate('tapjobForm.inspect()')).fields.find((f) => f.key === 'xteam').value, deaf ? '' : 'Blue team', `${by}, ${deaf ? 'ignored' : 'taken'}`);
    await evaluate("document.getElementById('xteam').blur()");
    assert.equal((await evaluate('tapjobForm.inspect()')).fields.find((f) => f.key === 'xteam').value, deaf ? '' : 'Blue team', `${by}, ${deaf ? 'ignored' : 'taken'}, after leaving it`);
  }
});

test('a page that is drawn anew while it is read is read as it is then', { skip }, async () => {
  const read = async () => { const page = await evaluate('tapjobForm.inspect()'); return (key) => page.fields.find((f) => f.key === key); };
  const chosen = `const give = (name) => { const all = new DataTransfer(); all.items.add(new File([name], name)); document.getElementById('cv').files = all.files; };`;
  // The page acts each time a file is being read.
  const whenRead = (then) => `(() => { ${chosen} let times = 0; const real = SubtleCrypto.prototype.digest; give('cv.pdf'); SubtleCrypto.prototype.digest = function (...all) { times += 1; (${then})(times); return real.apply(this, all); }; })()`;
  const anew = "const was = document.getElementById('city'); const el = was.cloneNode(); el.value = 'Exampleville'; was.replaceWith(el);";
  const markup = `<form>${CONTACT}<p><label for="cv">Résumé</label><input type="file" id="cv"></p><div><p id="note">Reading your file</p><p>Where do you live? *</p><input id="city" value="Old Town"></div>${SUBMIT}</form>`;
  await withPart(markup);
  await evaluate(whenRead(`(n) => { if (n > 1) return; document.getElementById('note').textContent = ''; ${anew} }`));
  let field = await read();
  assert.deepEqual([field('city').value, field('city').label, field('city').visible, field('city').required], ['Exampleville', 'Where do you live?', true, true]);
  assert.equal(field('city').before, undefined);
  assert.equal(field('cv').files[0].digest, sha256('cv.pdf'));
  assert.equal(await evaluate("tapjobForm.element('city') === document.getElementById('city')"), true);
  // A file that is exchanged meanwhile is never the one that was there before.
  await withPart(markup);
  await evaluate(whenRead("(n) => { if (n === 1) give('other.pdf'); }"));
  field = await read();
  assert.deepEqual(field('cv').files, [{ name: 'other.pdf', digest: sha256('other.pdf') }]);
  // One that never comes to rest is not read at all, and says what to do.
  await withPart(markup);
  await evaluate(whenRead("(n) => { if (n < 100 && !window.rests) give(`cv${n}.pdf`); }"));
  await assert.rejects(evaluate('tapjobForm.inspect()'), /keeps changing the files.*inspect\(\) again.*allSectionsChecked: false/);
  await evaluate('window.rests = true');
  assert.equal((await read())('cv').files.length, 1);
  // Also while a list is opened to see which of its rows is marked.
  await withPart(WHOLE['a code alone, over a list that marks its row'].markup);
  await evaluate('tapjobForm.lists()');
  assert.equal(await evaluate("tapjobForm.choose('phoneCode', 'United States +1')"), 'United States +1');
  await evaluate("document.getElementById('phoneCode-box').addEventListener('mousedown', () => { const was = document.getElementById('name'); const el = was.cloneNode(); el.value = 'Sam Example'; was.replaceWith(el); }, { once: true })");
  field = await read();
  assert.deepEqual([field('name').value, field('name').visible, field('phoneCode').value], ['Sam Example', true, 'United States +1']);
  // What was pressed and drawn anew says nothing of what stands there now.
  await withPart(`<form>${CONTACT}<div id="box"><div role="checkbox" id="fit" tabindex="0" aria-checked="false" style="width:200px">I can lift boxes</div></div>${SUBMIT}</form>`);
  await evaluate("document.getElementById('fit').addEventListener('click', ({ target }) => { target.setAttribute('aria-checked', 'true'); const el = target.cloneNode(true); el.setAttribute('aria-checked', 'false'); target.replaceWith(el); })");
  assert.equal(await evaluate("tapjobForm.choose('fit', true)"), null);
  assert.equal((await read())('fit').checked, false);
});

// The rule for every layout there is.
test('every layout is prepared, asks something, or names what the person can do by hand', { skip }, async () => {
  for (const [name, one] of Object.entries({ ...LAYOUTS, ...OTHERS, ...STUCK, ...REAL, ...REVIEWED, ...SITES })) {
    const { markup, about = 'other', ...how } = typeof one === 'string' ? { markup: one } : one;
    const got = await settle(markup, { ...how, about: (key) => (key.startsWith('o') ? about : 'applicant') });
    if (got.status === 'prepared') continue;
    assert.equal(got.status, 'parked', name);
    const open = got.rows.some((a) => a.value === '');
    if (!got.changes.blockers.includes('capability')) assert.ok(open || got.reasons.length > 0, name);
    else assert.match(got.changes.nextAction, /\b(yourself|by hand)\b/, name);
  }
});
