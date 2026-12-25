// Fills one real application form at a time with the invented person, and sends
// nothing. The posting and its form are loaded with nothing typed. Then the
// browser is cut off for good (browser.mjs), and only after that may anything be
// filled or attached. See README.md.
//
//   node practice/forms/forms.mjs <folder>
//
// It proves the cut first (leaks.mjs) and does not go on without. One session at a
// time uses a folder, and each posting is visited once. Then it takes
// commands, one JSON object to each POST on the local port it prints:
//   visit {url} · open {url} · press {text} · look      while online
//   cut · read · fill {actions} · list {key} · shot {name} · end     after that
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { practiceEnv } from '../apply/env.mjs';
import { findChromium, openBrowser } from './browser.mjs';
import { prove } from './leaks.mjs';
import { createManners, holdFolder, siteOf } from './web.mjs';

const INSPECT = readFileSync(new URL('../../skills/tapjob-apply/prepare/inspect.js', import.meta.url), 'utf8');
const BETWEEN = 90;
const TYPED = /testperson|555.{0,3}0143|exampleville/i;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const plain = (text) => text.replace(/\s+/g, ' ').trim();

// The words of a control that only opens a form. Anything else is not pressed.
const OPENS = /^(apply|apply now|apply here|apply today|apply online|apply manually|apply (for|to) this (job|position|role|opening)|application|i.?m interested|start (your )?application)$/i;
export const mayPress = (text) => OPENS.test(plain(text).replace(/[^\p{L}\p{N}’' ]/gu, '').trim());

// Every part of a page: shadow roots that are open, and frames of the same site.
// chain gives a control and all it stands in, across both.
const PARTS = `
  const deep = (root, wanted) => [...root.querySelectorAll('*')].flatMap((el) => {
    let inside = null; try { inside = el.contentDocument; } catch { /* another site's */ }
    return [...(el.matches(wanted) ? [el] : []), ...(el.shadowRoot ? deep(el.shadowRoot, wanted) : []), ...(inside ? deep(inside, wanted) : [])];
  });
  const chain = (el) => { const all = []; for (let one = el; one; one = one.parentElement ?? one.getRootNode().host ?? one.ownerDocument.defaultView?.frameElement) all.push(one); return all; };
  const shown = (el) => el.getClientRects().length > 0;`;

// Presses a control, unless it could send a form. It looks again at the last
// moment. With look it only says whether it would press.
export const PRESS = (text, look = false) => `(() => {${PARTS}
  const said = (el) => (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
  const sends = (el) => ['button', 'input'].includes(el.localName) && ['submit', 'image'].includes(el.type);
  const field = 'input:not([type=hidden], [type=button], [type=reset]), select, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"]';
  const why = (el) => {
    if (chain(el).some(sends) || deep(el, 'button, input').some(sends)) return 'is a submit button';
    if (chain(el).some((one) => one.localName === 'form' || one.form || one.control)) return 'belongs to a form';
    return deep(document, field).some(shown) ? 'stands on a page with a field' : '';
  };
  const el = deep(document, 'a, button, [role="button"], [role="tab"]').find((one) => shown(one) && said(one) === ${JSON.stringify(text)});
  if (!el) return { no: 'does not exist' };
  const no = why(el);
  if (!no && !${look}) setTimeout(() => { if (!why(el)) el.click(); }, 0);
  return { no, tag: el.tagName, type: el.type ?? '' };
})()`;

const PAGE = `(() => {
  const seen = (el) => el.getClientRects().length > 0;
  const said = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
  const frames = [...document.querySelectorAll('iframe')].filter(seen).map((f) => f.src.split('?')[0]).filter(Boolean);
  return { url: location.href, title: document.title, heading: [...document.querySelectorAll('h1')].map(said).join(' | '), text: document.body.innerText.slice(0, 9000), frames,
    links: [...document.links].filter((a) => seen(a) && /apply|application|interested/i.test(said(a) + a.href)).map((a) => ({ text: said(a), url: a.href })).slice(0, 20),
    buttons: [...document.querySelectorAll('button, [role="button"], [role="tab"], input[type="submit"]')].filter(seen).map(said).filter(Boolean).slice(0, 60),
    fields: document.querySelectorAll('input:not([type=hidden]), select, textarea').length };
})()`;

// launch, fetch and between: only a test gives its own.
export async function createForms({ program, folder, launch = openBrowser, fetch, between = BETWEEN }) {
  mkdirSync(folder, { recursive: true });
  const release = await holdFolder(folder);
  const manners = createManners(join(folder, 'visits.json'), { fetch });
  let browser = null;
  let visits = 0;
  let trusted = false;
  let stopped = '';
  let log = null;
  let site = '';
  let refused = '';
  let lists = '';
  const ROBOTS = 'The site’s robots rules keep this page out.';
  const ONCE = 'That page was visited already. Each is visited once.';
  // Asked before the tab loads any page, whatever led there.
  const gate = async (url) => {
    refused = !await manners.allowed(url) ? ROBOTS : manners.visited(url, log.began) ? ONCE
      : siteOf(url) !== site && manners.left(url, between) ? 'That site was visited too short a time ago.' : '';
    if (refused) return refused;
    site = siteOf(url);
    manners.note(url, log.began);
    log.loads.push({ url, at: Date.now() });
    return '';
  };
  // Waits until the site of this address may be loaded from again.
  const turn = async (url) => {
    const waited = await manners.turn(url, between);
    site = siteOf(url);
    refused = '';
    return waited;
  };
  const online = () => { if (!browser || browser.isCut()) throw new Error('No page is being loaded.'); };
  const offline = () => { if (!browser || !trusted) throw new Error('Nothing is read or filled before the browser is cut off and that has been checked.'); };
  // Any sign that something could have left ends the whole trial.
  const check = async (when, first = []) => {
    const leaks = () => browser.leaks().catch((error) => [`It could not be checked: ${error.message}`]);
    let found = first.length ? first : await leaks();
    // Windows shows a dropped connection for a moment.
    for (let i = 0; i < 5 && found.length && !first.length && when === 'at the cut'; i += 1) { await wait(1000); found = await leaks(); }
    if (!found.length) return;
    trusted = false;
    stopped = `${when}: ${found.join(' ')}`;
    await browser.close();
    browser = null;
    throw new Error(`The trial is over. ${stopped}`);
  };
  const settle = async () => {
    await wait(2500);
    // Parts that load only when they are scrolled to.
    await browser.page.run('(async () => { for (let y = 0; y < document.documentElement.scrollHeight && y < 30000; y += 700) { scrollTo(0, y); await new Promise((d) => setTimeout(d, 120)); } scrollTo(0, 0); })()').catch(() => {});
    await wait(1500);
    return browser.page.run(PAGE);
  };
  const go = async (url) => {
    const problem = await browser.page.goto(url);
    if (refused) throw new Error(refused);
    return { ...await settle(), ...(problem ? { problem } : {}) };
  };
  const control = (key, option) => `tapjobForm.element(${JSON.stringify(key)}${option === undefined ? '' : `, ${JSON.stringify(option)}`})`;
  // Puts one value in as a careful person would. No key is pressed and nothing
  // is clicked but the box, the choice or an entry of the field's own list.
  const act = async ({ op, key, value, path }) => {
    const { page } = browser;
    if (op === 'open') return page.run('tapjobForm.lists()').then(() => 'opened and closed');
    const kind = await page.run(`(() => { const el = ${control(key)}; return el && { tag: el.tagName, type: el.type, list: el.getAttribute('role') === 'combobox' || el.getAttribute('aria-haspopup') === 'listbox' || Boolean(el.getAttribute('aria-autocomplete')) }; })()`);
    if (!kind) return 'the control is gone';
    if (op === 'upload') {
      await page.upload(control(key), isAbsolute(path) ? path : resolve(folder, path));
      return 'done';
    }
    if (op === 'choose') {
      const shows = await page.run(`tapjobForm.choose(${JSON.stringify(key)}, ${JSON.stringify(value)})`);
      const holds = async () => {
        const f = (await page.run('tapjobForm.inspect()')).fields.find((one) => one.key === key);
        return { f, chosen: [value].flat().join('\n') === (f?.several ? f.values ?? [] : [f?.value ?? '']).join('\n') };
      };
      const { f, chosen } = await holds();
      if (chosen) return 'chosen';
      if (f?.offers) return `its list offers ${f.offers.length} for that`;
      // As a person would, once the script could not.
      const pressed = typeof value === 'string' && await page.run(`(() => { const el = ${control(key, value)}; el?.click(); return Boolean(el); })()`);
      if (pressed) await wait(300);
      return pressed && (await holds()).chosen ? 'chosen by a click on the option itself' : `not chosen, it shows "${String(shows ?? '').slice(0, 80)}"`;
    }
    if (kind.type === 'file') return 'a file cannot be taken off here';
    if (op === 'check' || op === 'uncheck' || kind.type === 'radio') {
      const target = kind.type === 'radio' ? control(key, value) : control(key);
      return page.run(`(() => { const el = ${target}; if (!el) return 'no such option'; if (el.checked !== ${op !== 'uncheck'}) el.click(); return 'done'; })()`);
    }
    if (kind.tag === 'SELECT') {
      return page.run(`(() => { const el = ${control(key)}; const o = [...el.options].find((x) => ${op === 'clear' ? "x.value === ''" : `x.label === ${JSON.stringify(value)}`}); if (!o) return 'no such option';
        el.value = o.value; for (const e of ['input', 'change']) el.dispatchEvent(new Event(e, { bubbles: true })); return 'done'; })()`);
    }
    // Where to press the box itself: never on a link or a button that covers it.
    const spot = await page.run(`(() => {${PARTS} const el = ${control(key)}; el.scrollIntoView({ block: 'center' }); el.focus(); el.select?.();
      const r = el.getBoundingClientRect(); let x = r.left + r.width / 2; let y = r.top + r.height / 2;
      for (let frame = el.ownerDocument.defaultView.frameElement; frame; frame = frame.ownerDocument.defaultView.frameElement) { const f = frame.getBoundingClientRect(); x += f.left + frame.clientLeft; y += f.top + frame.clientTop; }
      let top = null; let [dx, dy] = [x, y];
      for (let root = document; root;) {
        const found = root.elementFromPoint(dx, dy);
        if (!found || found === top) break;
        top = found; root = top.shadowRoot;
        let inside = null; try { inside = top.contentDocument; } catch { /* another site's */ }
        if (inside) { const f = top.getBoundingClientRect(); dx -= f.left + top.clientLeft; dy -= f.top + top.clientTop; root = inside; }
      }
      const over = top ? chain(top) : [];
      return top && (chain(el).includes(top) || over.includes(chain(el)[Math.min(2, chain(el).length - 1)])) && !over.some((one) => one.matches('a, button, [role="button"], [type=submit], [type=image]')) ? { x, y } : null; })()`);
    let result = 'done';
    if (kind.list && op === 'set') {
      // Many lists open only on a press of the box itself, not on typing.
      const choose = () => page.run(`(() => {${PARTS} const norm = (s) => s.replace(/\\s+/g, ' ').trim().toLowerCase(); const offered = deep(document, '[role="option"]').filter(shown);
        const one = offered.find((o) => norm(o.innerText) === norm(${JSON.stringify(value)})); if (!one) return 'its list offered ' + (offered.length ? offered.length + ' others: ' + offered.slice(0, 6).map((o) => o.innerText.trim()).join(' / ') : 'nothing');
        for (const e of ['mousedown', 'mouseup', 'click']) one.dispatchEvent(new MouseEvent(e, { bubbles: true, cancelable: true })); return 'chosen from its list'; })()`);
      if (spot) await page.click(spot);
      await wait(600);
      result = await choose();
      if (result !== 'chosen from its list') {
        await page.type(value);
        await wait(900);
        result = await choose();
      }
      if (result !== 'chosen from its list') result = `typed, but ${result}`;
    } else if (op === 'clear') await page.run(`void (${control(key)}).ownerDocument.execCommand("delete")`);
    else {
      // Some sites rewrite a phone number when its box is entered.
      await page.run(`void (${control(key)})?.select?.()`);
      await page.type(value);
    }
    await page.run(`void (${control(key)})?.blur()`);
    return result;
  };

  const picture = async (name, whole) => {
    const path = join(folder, `${basename(name)}.png`);
    writeFileSync(path, await browser.page.screenshot(whole));
    return path;
  };

  // What the page tried to send after the cut, and whether it held anything of the
  // invented person: a site that sends before anyone presses Submit.
  const tried = () => [...new Set(browser.blocked.map(({ to, body }) => `${to}${TYPED.test(body) ? ' WITH TYPED TEXT' : ''}`))];

  const count = (all) => Object.entries(Object.groupBy(all, ({ kind, to, why }) => [why ?? kind, to].join(' '))).map(([what, { length }]) => (length > 1 ? `${what} (${length})` : what));

  const forms = {
    get stopped() { return stopped; },
    async visit({ url }) {
      if (stopped) throw new Error(`The trial is over. ${stopped}`);
      if (browser) throw new Error('One browser at a time: end the last visit first.');
      if (!await manners.allowed(url)) throw new Error(ROBOTS);
      if (manners.visited(url)) throw new Error(ONCE);
      const waited = await turn(url);
      visits += 1;
      trusted = false;
      log = { visit: visits, url, waited, began: Date.now(), loads: [], pressed: [] };
      browser = await launch({ program, profile: join(folder, `profile-${visits}`), env: practiceEnv(process.env, join(folder, 'home')), open: true, gate });
      // A page behind another gets no focus events, and lists open on those.
      await browser.page.front();
      return { waited, ...await go(url) };
    },
    // The form's own page, by a link the posting shows.
    async open({ url }) {
      online();
      const linked = await browser.page.run(`[...document.links].some((a) => a.href === ${JSON.stringify(url)}) || new URL(${JSON.stringify(url)}).host === location.host`);
      if (!linked) throw new Error('The page does not link to that.');
      if (!await manners.allowed(url)) throw new Error(ROBOTS);
      if (manners.visited(url, log.began)) throw new Error(ONCE);
      const waited = await turn(url);
      return { waited, ...await go(url) };
    },
    async press({ text }) {
      online();
      if (!mayPress(text)) throw new Error('That control is not known to only open a form.');
      // Refused at once, not after the wait.
      const pressable = async (look) => {
        const { no, ...pressed } = await browser.page.run(PRESS(plain(text), look));
        if (no) throw new Error(`That control ${no}.`);
        return pressed;
      };
      await pressable(true);
      // It may load a page, so it takes the site's turn as well.
      const waited = await turn(await browser.page.run('location.href'));
      log.pressed.push({ text: plain(text), ...await pressable(false) });
      await wait(4000);
      if (refused) throw new Error(refused);
      return { waited, ...await settle() };
    },
    look: async () => { online(); return settle(); },
    async cut() {
      online();
      await browser.cut().catch((error) => check('at the cut', [error.message]));
      await check('at the cut');
      // The page itself must find nothing: not even the address it came from.
      const answer = await browser.page.run('Promise.race([fetch(location.href, { cache: "no-store", mode: "no-cors" }).then(() => "answered", () => "nothing"), new Promise((d) => setTimeout(() => d("nothing"), 5000))])');
      await check('after the page asked', answer === 'nothing' ? [] : ['The page got an answer.']);
      await browser.page.run(INSPECT);
      await browser.page.run('tapjobForm.guard()');
      // A list that cannot be opened leaves the form read in part, and no more.
      lists = await browser.page.run('tapjobForm.lists()').then(() => 'read', (error) => error.message.slice(0, 200));
      await check('while its lists were opened');
      log.cut = Date.now();
      // Last, so that nothing is filled when any of this went wrong.
      trusted = true;
      return { cut: true, page: answer, lists, targets: browser.targets() };
    },
    read: async () => { offline(); return { ...await browser.page.run('tapjobForm.inspect()'), lists }; },
    async fill({ actions }) {
      offline();
      const done = [];
      for (const action of actions) done.push({ key: action.key, op: action.op, result: await act(action).catch((error) => error.message.slice(0, 200)) });
      await wait(800);
      await check('while filling');
      return { done, blocked: browser.blocked.length, refused: browser.refused(), tried: tried() };
    },
    // Opens one list or calendar with a press of the pointer, as a person would, reads the
    // form while it is open and presses again to close it. Never a link, or a submit button
    // that does not say it opens a list.
    async list({ key }) {
      offline();
      const { page } = browser;
      const spot = await page.run(`(() => {${PARTS} const el = ${control(key)}; if (!el) return null; el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect(); const [x, y] = [r.left + r.width / 2, r.top + r.height / 2]; const top = el.getRootNode().elementFromPoint(x, y);
        return el.ownerDocument === document && top && !chain(top).some((one) => !(one === el && el.matches('[aria-haspopup], [role="combobox"]')) && one.matches('a[href], button[type=submit], input[type=submit], input[type=image]')) ? { x, y } : null; })()`);
      if (!spot) throw new Error('That is not a list that can be pressed.');
      await page.click(spot);
      await wait(900);
      const { fields } = await page.run('tapjobForm.inspect()');
      const path = await picture(`list-${key.replace(/\W+/g, '-').slice(-40)}-${Date.now()}`, false);
      await page.click(spot);
      await wait(400);
      await check('while a list was open');
      return { field: fields.find((one) => one.key === key), path };
    },
    async shot({ name }) {
      offline();
      const path = await picture(name);
      // A message in a corner is only on a picture of the window.
      await picture(`${name}-window`, false);
      // What the page is made of, to find out later why it was read as it was.
      writeFileSync(path.replace(/png$/, 'html'), await browser.page.run('document.documentElement.getHTML({ serializableShadowRoots: true, shadowRoots: [...document.querySelectorAll("*")].map((el) => el.shadowRoot).filter(Boolean) })'));
      return { path };
    },
    async end() {
      if (!browser) return { ended: true };
      const wasCut = browser.isCut();
      // What left before the cut, other than plain page loads, and what was stopped.
      const before = { sent: count(browser.sent), held: count(browser.held) };
      const sent = wasCut ? { blocked: browser.blocked.length, refused: browser.refused(), tried: tried() } : {};
      if (wasCut) await check('at the end');
      await browser.close();
      browser = null;
      trusted = false;
      Object.assign(log, { ended: Date.now(), wasCut, ...before, ...sent });
      return { ended: true, ...log };
    },
    // Ends the visit and gives the folder back.
    async close() {
      try { return await forms.end(); } finally { await release(); }
    },
  };
  return forms;
}

// Answers one command. After quit the program leaves, however the last visit ends.
export const answering = (forms, leave) => async (name, input) => {
  try {
    if (!['visit', 'open', 'press', 'look', 'cut', 'read', 'fill', 'list', 'shot', 'end', 'quit'].includes(name)) throw new Error('No such command.');
    return await forms[name === 'quit' ? 'end' : name](input);
  } catch (error) {
    return { error: error.message };
  } finally {
    if (name === 'quit') leave();
  }
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const program = findChromium();
  if (!program) throw new Error('A plain Chromium is needed, such as the one Playwright installs. Name it in TAPJOB_CHROMIUM.');
  console.log('Proving the cut first.');
  const proof = await prove({ program });
  if (!proof.ok) {
    console.log(JSON.stringify(proof, null, 1));
    console.log('The proof failed, so no real page is opened.');
    process.exit(1);
  }
  console.log(`The proof passed: ${proof.open.reached.length} kinds of arrival without a cut, none with it.`);
  const forms = await createForms({ program, folder: resolve(process.argv[2]) });
  const answer = answering(forms, () => setTimeout(() => process.exit(), 200));
  let queue = Promise.resolve();
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (data) => { body += data; });
    request.on('end', () => {
      queue = queue.then(async () => {
        // A page cannot reach this port, and a script on one could not send this.
        const name = request.method === 'POST' && !request.headers.origin ? request.url.slice(1) : '';
        let input = {};
        try { input = JSON.parse(body || '{}'); } catch { /* the command says what it needs */ }
        response.end(JSON.stringify(await answer(name, input)));
      });
    });
  });
  server.listen(0, '127.0.0.1', () => console.log(`Ready on port ${server.address().port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => forms.end().catch(() => {}).finally(() => process.exit(1)));
}
