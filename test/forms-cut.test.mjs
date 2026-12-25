// The browser that fills real forms: once it is cut off, nothing leaves it. The
// proof runs in a real browser against practice pages on this machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { practiceEnv } from '../practice/apply/env.mjs';
import { findChromium, openBrowser, proofPassed } from '../practice/forms/browser.mjs';
import { PRESS, answering, createForms, mayPress } from '../practice/forms/forms.mjs';
import { CALLED, LEFT, LOADING, NOT_DEVTOOLS, TYPED, prove } from '../practice/forms/leaks.mjs';
import { isPrivate } from '../practice/forms/uplink.mjs';
import { createManners, read, robotsAllow, siteOf } from '../practice/forms/web.mjs';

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
  // An empty line ends nothing, wherever it stands and whatever ends the lines.
  for (const end of ['\n', '\r\n', '\r']) {
    assert.equal(robotsAllow(['User-agent: *', '', 'Disallow: /x'].join(end), '/x'), false);
    assert.equal(robotsAllow(['User-agent: *', ' ', 'User-agent: other', '', '', 'Disallow: /x'].join(end), '/x'), false);
    assert.equal(robotsAllow(['User-agent: *', 'Disallow: /y', '', 'User-agent: other', 'Disallow: /x'].join(end), '/x'), true);
  }
  assert.equal(robotsAllow('User-agent: *\nDisallow: /', '/x'), false);
  assert.equal(siteOf('https://boards.jobs.example.test/a'), 'example.test');
});

test('a page is one page however its address is written, and a longer crawl delay is kept', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-manners-'));
  try {
    const rules = 'User-agent: other\nCrawl-delay: 900\n\nUser-agent: *\nCrawl-delay: 120\nDisallow: /private\n';
    const manners = createManners(join(base, 'visits.json'), { fetch: async (url) => ({ ok: true, text: async () => (url.includes('slow') ? rules : 'User-agent: *\nCrawl-delay: 5\n') }) });
    manners.note('https://jobs.example.test/Job/1', 1);
    for (const same of ['https://JOBS.Example.test/Job/1', 'https://jobs.example.test:443/Job/1/', 'HTTPS://jobs.example.test/Job/1#apply']) assert.equal(manners.visited(same, 2), true, same);
    for (const other of ['https://jobs.example.test/job/1', 'https://jobs.example.test:8443/Job/1', 'https://jobs.example.test/Job/1?id=2']) assert.equal(manners.visited(other, 2), false, other);

    for (const [url, seconds] of [['https://slow.test/a', 120], ['https://quick.test/a', 90]]) {
      assert.equal(await manners.allowed(url), true);
      manners.note(url, 1);
      const left = manners.left(url, 90) / 1000;
      assert.ok(left > seconds - 5 && left <= seconds, `${url}: ${left}`);
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('a control that may not be pressed is refused before the site’s turn is waited for', async () => {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-press-'));
  let no = 'is a submit button';
  const page = { front: async () => {}, goto: async () => '', run: async (text) => (text === 'location.href' ? 'https://jobs.example.test/1' : text.includes('const why') ? { no, tag: 'A', type: '' } : {}) };
  const forms = await createForms({ program: 'none', folder: base, between: 2, fetch: async () => ({ ok: false, status: 404 }), launch: async () => ({ page, blocked: [], held: [], sent: [], isCut: () => false, leaks: async () => [], refused: () => 0, targets: () => [], close: async () => {} }) });
  try {
    await forms.visit({ url: 'https://jobs.example.test/1' });
    await wait(2100);
    await forms.look();
    const taken = JSON.parse(readFileSync(join(base, 'visits.json'), 'utf8')).visits;
    await assert.rejects(forms.press({ text: 'Apply' }), /is a submit button/);
    assert.deepEqual(JSON.parse(readFileSync(join(base, 'visits.json'), 'utf8')).visits, taken, 'the turn was not taken');
    no = '';
    await forms.press({ text: 'Apply' });
    assert.notDeepEqual(JSON.parse(readFileSync(join(base, 'visits.json'), 'utf8')).visits, taken);
  } finally {
    await forms.close().catch(() => {});
    await rm(base, { recursive: true, force: true });
  }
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
    // Every part is asked for by its name, however many are given.
    proofPassed(program);
    for (const layers of [['door', 'uplink'], ['door', 'door', 'door'], ['door', 'uplink', 'devtool'], []]) await assert.rejects(openBrowser({ program, profile: join(base, 'early'), env, open: true, layers }), /with every layer/, layers.join());
    await assert.rejects(openBrowser({ program, profile: join(base, 'early'), env, open: true, forms: true }), /with every layer/);
    proofPassed(null);
    const forms = await createForms({ program, folder: join(base, 'forms') });
    for (const act of ['cut', 'read', 'fill', 'shot', 'press']) await assert.rejects(forms[act]({ actions: [], name: 'x', text: 'Apply' }), /No page is being loaded|before the browser is cut off/, act);
    assert.ok(!readdirSync(base).includes('early'));
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  }
});

// The practice forms: no address of this machine is open to a real trial, so the
// browser is started for these pages only.
async function practice(pages, change = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tapjob-form-'));
  const seen = [];
  const server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    const page = pages[request.url.split('?')[0]];
    if (page?.to) response.writeHead(302, { location: page.to }).end();
    else response.writeHead(page === undefined ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' }).end(page ?? '');
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  const forms = await createForms({ program, folder: base, between: 0, launch: (options) => openBrowser({ ...options, open: false, local: [`127.0.0.1:${port}`] }), ...change });
  return {
    base, forms, seen, url: `http://127.0.0.1:${port}`,
    close: async () => {
      await forms.close().catch(() => {});
      await new Promise((done) => { server.close(done); server.closeAllConnections(); });
      await rm(base, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
    },
  };
}
const SHADOW = (html) => `<div id="host"></div><script>document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(html)};</script>`;

test('nothing is pressed that is a submit button, belongs to a form or stands beside a field', { skip, timeout: 120000 }, async () => {
  const button = '<button type="button" onclick="document.title = \'opened\'">Apply</button>';
  const pages = {
    '/robots.txt': '',
    '/text': '<form method="post" action="/sent"><input name="n"><button type="submit">Apply</button></form>',
    '/upload': '<form method="post" action="/sent"><button type="button">Upload</button><button type="submit">Apply</button></form>',
    '/tied': '<form id="f" method="post" action="/sent"></form><button form="f">Apply</button>',
    '/inside': `<form method="post" action="/sent">${button}</form>`,
    '/bare': '<button>Apply</button>',
    '/shadow-form': SHADOW('<form method="post" action="/sent"><button type="submit">Apply</button></form>'),
    '/shadow-field': button + SHADOW('<input>'),
    '/frame-field': `${button}<iframe src="/fields"></iframe>`, '/fields': '<textarea></textarea>',
    '/editable': `${button}<div contenteditable="true">text</div>`,
    '/wrapped': '<form method="post" action="/sent"><button type="submit"><span role="button">Apply</span></button></form>',
    '/fine': `${button}<input type="hidden"><input style="display:none">`,
    '/link': '<a href="/end">Apply</a>', '/end': '<input>',
  };
  const { base, forms, seen, url, close } = await practice(pages);
  const browser = await openBrowser({ program, profile: join(base, 'look'), env: practiceEnv(process.env, join(base, 'home')), local: [new URL(url).host] });
  try {
    for (const path of Object.keys(pages).filter((p) => !['/robots.txt', '/fields', '/fine', '/link', '/end'].includes(p))) {
      await browser.page.goto(url + path);
      assert.match((await browser.page.run(PRESS('Apply'))).no, /submit button|a form|a field/, path);
    }
    await new Promise((done) => setTimeout(done, 500));
    await browser.close();
    await forms.visit({ url: `${url}/text` });
    await assert.rejects(forms.press({ text: 'Apply' }), /is a submit button/);
    assert.deepEqual((await forms.end()).pressed, []);
    await forms.visit({ url: `${url}/fine` });
    assert.equal((await forms.press({ text: 'Apply' })).title, 'opened');
    // What was pressed is on record, so nobody has to guess later.
    assert.deepEqual((await forms.end()).pressed, [{ text: 'Apply', tag: 'BUTTON', type: 'button' }]);
    await forms.visit({ url: `${url}/link` });
    assert.match((await forms.press({ text: 'Apply' })).url, /\/end$/);
    assert.deepEqual((await forms.end()).pressed, [{ text: 'Apply', tag: 'A', type: '' }]);
    assert.deepEqual(seen.filter((s) => s.startsWith('POST')), []);
  } finally {
    await browser.close();
    await close();
  }
});

test('a page is trusted last, and one that gets an answer after the cut ends the trial', async () => {
  const start = async (answers) => {
    const base = mkdtempSync(join(tmpdir(), 'tapjob-trust-'));
    let cut = false;
    let closed = false;
    const page = { front: async () => {}, goto: async () => '', run: async (text) => {
      const answer = answers(text);
      if (answer instanceof Error) throw answer;
      return answer ?? {};
    } };
    const forms = await createForms({ program: 'none', folder: base, between: 0, fetch: async () => ({ ok: false, status: 404 }), launch: async () => ({ page, blocked: [], held: [], sent: [], isCut: () => cut, cut: async () => { cut = true; }, leaks: async () => [], refused: () => 0, targets: () => [], close: async () => { closed = true; } }) });
    await forms.visit({ url: 'https://jobs.example.test/1' });
    return { forms, closed: () => closed, done: async () => { await forms.close().catch(() => {}); await rm(base, { recursive: true, force: true }); } };
  };
  const probe = (text) => text.includes('location.href, {');

  const answered = await start((text) => (probe(text) ? 'answered' : undefined));
  await assert.rejects(answered.forms.cut(), /The trial is over.*got an answer/);
  assert.equal(answered.closed(), true);
  await assert.rejects(answered.forms.visit({ url: 'https://other.example.test/' }), /The trial is over/);
  await answered.done();

  // The product's reader or its guard cannot be put in: nothing is filled.
  for (const part of ['tapjobForm is already taken', 'tapjobForm.guard()']) {
    const broken = await start((text) => (probe(text) ? 'nothing' : text.includes(part) && (part.includes('taken') || text.length < 100) ? new Error('refused') : undefined));
    await assert.rejects(broken.forms.cut(), /refused/, part);
    await assert.rejects(broken.forms.fill({ actions: [] }), /Nothing is read or filled/, part);
    await broken.done();
  }

  const fine = await start((text) => (probe(text) ? 'nothing' : undefined));
  await fine.forms.cut();
  assert.deepEqual((await fine.forms.fill({ actions: [] })).done, []);
  await fine.done();
});

test('a posting is visited once, a site waits its turn on every load, and one session has the folder', { skip, timeout: 120000 }, async () => {
  const pages = { '/robots.txt': 'User-agent: *\nDisallow: /private\n', '/job': '<a href="/form">Apply</a><a href="/away">Application</a>', '/form': '<input>', '/away': { to: '/private/form' }, '/private/form': '<input>', '/other': '<a href="/away">Apply</a>' };
  const { base, forms, seen, url, close } = await practice(pages, { between: 3 });
  try {
    await assert.rejects(createForms({ program, folder: base }), /Another session/);
    await forms.visit({ url: `${url}/job` });
    const began = Date.now();
    const opened = await forms.open({ url: `${url}/form` });
    assert.ok(opened.waited >= 0 && Date.now() - began > 0);
    const { loads } = await forms.end();
    assert.equal(loads.length, 2);
    assert.ok(loads[1].at - loads[0].at >= 2900, 'the form’s own page waits like any other');
    await assert.rejects(forms.visit({ url: `${url}/job#again` }), /visited already/);
    await assert.rejects(forms.visit({ url: `${url}/form` }), /visited already/);

    // Where a page leads is asked of the robots rules too, before it is loaded.
    await forms.visit({ url: `${url}/other` });
    await assert.rejects(forms.open({ url: `${url}/away` }), /robots rules/);
    await forms.end();
    assert.ok(seen.includes('GET /away') && !seen.some((s) => s.includes('/private')));
  } finally {
    await close();
  }
  // Another program, too: the next one has the folder only once this one is gone.
  const again = await practice(pages);
  await again.close();
});

test('reading a page by itself follows no redirect past the robots rules', async () => {
  const seen = [];
  const pages = { '/robots.txt': 'User-agent: *\nDisallow: /private', '/a': { to: '/b' }, '/b': 'text', '/c': { to: '/private/x' }, '/private/x': 'secret' };
  const server = createServer((request, response) => {
    seen.push(request.url);
    const page = pages[request.url];
    if (page?.to) response.writeHead(302, { location: page.to }).end(); else response.end(page);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const base = mkdtempSync(join(tmpdir(), 'tapjob-read-'));
  try {
    const url = `http://127.0.0.1:${server.address().port}`;
    const manners = createManners(join(base, 'visits.json'));
    const answer = await read(manners, `${url}/a`, 0);
    assert.deepEqual([answer.url, answer.body], [`${url}/b`, 'text']);
    assert.deepEqual(await read(manners, `${url}/c`, 0), { url: `${url}/private/x`, robots: 'refused' });
    assert.ok(!seen.includes('/private/x'));
  } finally {
    await new Promise((done) => { server.close(done); server.closeAllConnections(); });
    await rm(base, { recursive: true, force: true });
  }
});

test('the program leaves when it is told to, also when the last visit ends badly', async () => {
  let left = 0;
  const answer = answering({ end: async () => { throw new Error('at the end: something'); }, look: async () => 'page' }, () => { left += 1; });
  assert.deepEqual(await answer('look', {}), 'page');
  assert.deepEqual(await answer('quit', {}), { error: 'at the end: something' });
  assert.equal(left, 1);
  assert.deepEqual(await answer('close', {}), { error: 'No such command.' });
});

test('fields in a shadow root or a frame are filled, and no button over one is pressed', { skip, timeout: 120000 }, async () => {
  const field = (id) => `<p><label>${id} <input id="${id}" value="old"></label></p>`;
  const pages = {
    '/robots.txt': '',
    '/': `<h1>Form</h1>${SHADOW(field('inner'))}<iframe src="/frame" style="margin:300px 0 0 200px"></iframe>
      <div style="position:relative">${field('covered')}<div role="button" style="position:absolute;inset:0" onclick="document.title = 'pressed'">x</div></div>
      <input id="list" role="combobox" onclick="this.nextElementSibling.hidden = false"><ul hidden><li role="option" onclick="document.getElementById('list').value = 'Two'">Two</li></ul>`,
    '/frame': `<div id="host"></div><script>document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(`<input id="pick" role="combobox" onclick="this.nextElementSibling.hidden = false"><ul hidden><li role="option">One</li></ul>`)};
      const root = document.getElementById('host').shadowRoot; root.querySelector('li').onclick = () => { root.querySelector('input').value = 'One'; };</script>`,
  };
  const { forms, url, close } = await practice(pages);
  try {
    await forms.visit({ url: `${url}/` });
    await forms.cut();
    const { fields } = await forms.read();
    const key = (part) => fields.find((f) => `${f.key} ${f.label}`.includes(part)).key;
    const { done } = await forms.fill({ actions: [
      { op: 'set', key: key('inner'), value: 'new' }, { op: 'set', key: key('covered'), value: 'new' }, { op: 'set', key: key('pick'), value: 'One' }, { op: 'set', key: key('list'), value: 'Two' },
    ] });
    assert.deepEqual(done.map((d) => d.result), ['done', 'done', 'chosen from its list', 'chosen from its list']);
    const after = await forms.read();
    const value = (part) => after.fields.find((f) => `${f.key} ${f.label}`.includes(part)).value;
    assert.deepEqual(['inner', 'covered', 'pick', 'list'].map(value), ['new', 'new', 'One', 'Two']);
    assert.notEqual((await forms.shot({ name: 'x' })).title, 'pressed');
  } finally {
    await close();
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
  // Nothing a form sends goes out while a page still loads, and the rest does.
  assert.deepEqual(proof.free.reached.filter((route) => LOADING.includes(route)).sort(), [...LOADING].sort());
  assert.deepEqual(proof.held.reached.filter((route) => LOADING.includes(route)), []);
  for (const route of ['load-link', 'load-fetch']) assert.ok(proof.held.reached.includes(route), route);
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
