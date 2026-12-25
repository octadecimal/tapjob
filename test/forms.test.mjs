// The sample forms in a real headless browser, on loopback only. Fields are
// read with inspect.js and changed exactly as prepare() says.
import { test, before, after } from 'node:test';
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

const edge = findEdge();
const skip = edge ? false : 'Microsoft Edge is not installed';
const prepareDir = new URL('../skills/tapjob-apply/prepare/', import.meta.url);
const inspector = readFileSync(new URL('inspect.js', prepareDir), 'utf8');

let temp; let server; let elsewhere; let browser; let base; let foreign; let send;
const sent = [];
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

const withPart = async (markup) => {
  pages.set('/part.html', `<!doctype html><title>Part</title><label for="name">Full name</label><input id="name">${markup}`);
  await open('part');
  return evaluate('tapjobForm.inspect()');
};
const custom = (name, body) => `<script>customElements.define('${name}', class extends HTMLElement { ${body} });</script><${name}>`;
const draws = (mode) => `connectedCallback() { this.style.display = 'block'; this.attachShadow({ mode: '${mode}' }).innerHTML = '<label>Résumé <input type="file" id="cv"></label>'; }`;

test('a part of the page that cannot be read is reported', { skip }, async () => {
  const cases = {
    'a frame from another site': [`<iframe src="${'FOREIGN'}/standard.html" width="600" height="400"></iframe>`, /^a frame from 127\.0\.0\.1:\d+$/],
    'the same, hidden': [`<iframe src="${'FOREIGN'}/standard.html" style="display:none"></iframe>`, /frame/],
    'the same, no height yet': [`<iframe src="${'FOREIGN'}/standard.html" width="100%" height="0"></iframe>`, /frame/],
    'the same, inside a frame': [`<iframe srcdoc="${escaped(`<iframe src='${'FOREIGN'}/standard.html'></iframe>`)}"></iframe>`, /frame/],
    'the same, inside a shadow root': [shadow('host', `<iframe src="${'FOREIGN'}/standard.html"></iframe>`), /frame/],
    'a sandboxed frame': ['<iframe src="/standard.html" sandbox="allow-scripts"></iframe>', /frame/],
    'a frame that has not loaded': ['<div style="height:20000px"></div><iframe src="/standard.html" loading="lazy"></iframe>', /not loaded/],
    'an embedded page': [`<object data="${'FOREIGN'}/standard.html" type="text/html" width="600" height="400"></object>`, /frame/],
    'a closed component': [custom('closed-upload', draws('closed')) + '</closed-upload>', /closed-upload/],
    'a closed form control': [custom('closed-field', "static formAssociated = true; connectedCallback() { this.attachShadow({ mode: 'closed' }).innerHTML = '<slot></slot>'; }") + 'Attach a file</closed-field>', /closed-field/],
  };
  for (const [name, [markup, said]] of Object.entries(cases)) {
    const page = await withPart(markup.replaceAll('FOREIGN', foreign));
    assert.equal(page.unreadable.length, 1, name);
    assert.match(page.unreadable[0], said, name);
    // Such a form is never prepared, with or without a résumé upload.
    const store = loadStore(snapshot((r) => {
      Object.assign(r.Applications.find((a) => a.applicationId === ids.app.H), { state: 'queued', answerIds: [], destination: page.url });
    }));
    const result = prepare({
      store, applicationId: ids.app.H, now: NOW, accounts: ['person@example.test'], jurisdiction: 'US', channel: 'web', round: 1,
      posting: { url: 'https://jobs.example.test/H', title: 'Example Role' }, facts: [{ meaning: 'fullName', value: 'Sam Example', source: 'resume' }],
      files: { resume: { path: 'resume.pdf', digest: sha256('synthetic resume bytes') } },
      form: { ...page, allSectionsChecked: true, fields: page.fields.map((f) => ({ ...f, ...meanings[f.key], value: 'Sam Example' })) },
    });
    assert.equal(result.status, 'parked', name);
    assert.match(result.reasons.join(), /could not be read/, name);
  }
});

test('parts that hold no form do not count as unread', { skip }, async () => {
  const cases = {
    'an open component': [custom('open-upload', draws('open')) + '</open-upload>', 'cv'],
    'a component around ordinary controls': [custom('plain-group', "connectedCallback() { this.style.display = 'block'; }") + '<input id="inside"></plain-group>', 'inside'],
    'an empty component': [custom('empty-part', '') + '</empty-part>'],
    'a tag frame': ['<iframe src="https://tags.example.test/ns.html" height="0" width="0" style="display:none;visibility:hidden"></iframe>'],
    'a pixel': ['<iframe src="https://ads.example.test/p" width="1" height="1" frameborder="0"></iframe>'],
    'a video': ['<iframe src="https://www.youtube.com/embed/x" width="560" height="315"></iframe>'],
    'a map': ['<iframe src="https://www.google.com/maps/embed?pb=x" width="400" height="300"></iframe>'],
    'an invisible challenge': ['<div class="grecaptcha-badge"><iframe src="https://www.google.com/recaptcha/api2/anchor?k=k&size=invisible" width="256" height="60"></iframe></div>'],
    'an empty frame': ['<iframe></iframe><iframe src="about:blank"></iframe>'],
    'a picture': ['<object data="data:image/svg+xml,%3Csvg/%3E" type="image/svg+xml"></object>'],
  };
  for (const [name, [markup, key]] of Object.entries(cases)) {
    const page = await withPart(markup);
    assert.deepEqual(page.unreadable, [], name);
    assert.deepEqual(page.fields.map((f) => f.key), ['name', ...(key ? [key] : [])], name);
    assert.equal(page.captcha, false, name);
  }
  // A known address elsewhere in the link does not make a frame harmless.
  for (const src of ['https://forms.example.test/www.youtube.com/embed/x', 'https://www.youtube.com.example.test/embed/x', 'https://docs.google.com/forms/x']) {
    assert.equal((await withPart(`<iframe src="${src}" width="560" height="315"></iframe>`)).unreadable.length, 1, src);
  }
});

test('controls that look alike in different parts stay apart, and take their label from the component', { skip }, async () => {
  const group = '<fieldset><legend>Choice</legend><label><input type="radio" name="pick" value="1"> One</label><label><input type="radio" name="pick" value="2" CHECKED> Two</label></fieldset>';
  const page = await withPart(`${group.replace('CHECKED', '')}<input id="same" aria-label="First">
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
  const hidden = await withPart('<iframe srcdoc="<input type=file id=cv>" style="visibility:hidden"></iframe>');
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
