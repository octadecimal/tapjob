// Fills one real application form at a time with the invented person, and sends
// nothing. The posting and its form are loaded with nothing typed. Then the
// browser is cut off for good (browser.mjs), and only after that may anything be
// filled or attached. See README.md.
//
//   node practice/forms/forms.mjs <folder>
//
// It proves the cut first (leaks.mjs) and does not go on without. Then it takes
// commands, one JSON object to each POST on the local port it prints:
//   visit {url} · open {url} · press {text} · look      while online
//   cut · read · fill {actions} · shot {name} · end     after that
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { practiceEnv } from '../apply/env.mjs';
import { findChromium, openBrowser } from './browser.mjs';
import { prove } from './leaks.mjs';
import { createManners } from './web.mjs';

const INSPECT = readFileSync(new URL('../../skills/tapjob-apply/prepare/inspect.js', import.meta.url), 'utf8');
const BETWEEN = 90;
const TYPED = /testperson|555.{0,3}0143|exampleville/i;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const plain = (text) => text.replace(/\s+/g, ' ').trim();

// The words of a control that only opens a form. Anything else is not pressed.
const OPENS = /^(apply|apply now|apply here|apply today|apply online|apply manually|apply (for|to) this (job|position|role|opening)|application|i.?m interested|start (your )?application)$/i;
export const mayPress = (text) => OPENS.test(plain(text).replace(/[^\p{L}\p{N}’' ]/gu, '').trim());

const PAGE = `(() => {
  const seen = (el) => el.getClientRects().length > 0;
  const said = (el) => (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
  const frames = [...document.querySelectorAll('iframe')].filter(seen).map((f) => f.src.split('?')[0]).filter(Boolean);
  return { url: location.href, title: document.title, heading: [...document.querySelectorAll('h1')].map(said).join(' | '), text: document.body.innerText.slice(0, 9000), frames,
    links: [...document.links].filter((a) => seen(a) && /apply|application|interested/i.test(said(a) + a.href)).map((a) => ({ text: said(a), url: a.href })).slice(0, 20),
    buttons: [...document.querySelectorAll('button, [role="button"], [role="tab"], input[type="submit"]')].filter(seen).map(said).filter(Boolean).slice(0, 60),
    fields: document.querySelectorAll('input:not([type=hidden]), select, textarea').length };
})()`;

export function createForms({ program, folder }) {
  mkdirSync(folder, { recursive: true });
  const manners = createManners(join(folder, 'visits.json'));
  let browser = null;
  let count = 0;
  let trusted = false;
  let stopped = '';
  let log = null;
  const online = () => { if (!browser || browser.isCut()) throw new Error('No page is being loaded.'); };
  const offline = () => { if (!browser || !trusted) throw new Error('Nothing is read or filled before the browser is cut off and that has been checked.'); };
  // Any sign that something could have left ends the whole trial.
  const check = async (when, first = []) => {
    let found = first.length ? first : await browser.leaks();
    // Windows shows a dropped connection for a moment.
    for (let i = 0; i < 5 && found.length && !first.length && when === 'at the cut'; i += 1) { await wait(1000); found = await browser.leaks(); }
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
    if (!await manners.allowed(url)) throw new Error('The site’s robots rules keep this page out.');
    const problem = await browser.page.goto(url);
    return { ...await settle(), ...(problem ? { problem } : {}) };
  };
  const control = (key, option) => `tapjobForm.element(${JSON.stringify(key)}${option === undefined ? '' : `, ${JSON.stringify(option)}`})`;
  // Puts one value in as a careful person would. No key is pressed and nothing
  // is clicked but the box, the choice or an entry of the field's own list.
  const act = async ({ op, key, value, path }) => {
    const { page } = browser;
    const kind = await page.run(`(() => { const el = ${control(key)}; return el && { tag: el.tagName, type: el.type, list: el.getAttribute('role') === 'combobox' || el.getAttribute('aria-haspopup') === 'listbox' || Boolean(el.getAttribute('aria-autocomplete')) }; })()`);
    if (!kind) return 'the control is gone';
    if (op === 'upload') {
      await page.upload(control(key), isAbsolute(path) ? path : resolve(folder, path));
      return 'done';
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
    const spot = await page.run(`(() => { const el = ${control(key)}; el.scrollIntoView({ block: 'center' }); el.focus(); el.select?.();
      const r = el.getBoundingClientRect(); const x = r.left + r.width / 2; const y = r.top + r.height / 2; const top = document.elementFromPoint(x, y);
      return top && (top === el || top.contains(el) || el.parentElement.parentElement.contains(top)) && !top.closest('a, button') ? { x, y } : null; })()`);
    let result = 'done';
    if (kind.list && op === 'set') {
      // Many lists open only on a press of the box itself, not on typing.
      const choose = () => page.run(`(() => { const norm = (s) => s.replace(/\\s+/g, ' ').trim().toLowerCase(); const shown = [...document.querySelectorAll('[role="option"]')].filter((o) => o.getClientRects().length);
        const one = shown.find((o) => norm(o.innerText) === norm(${JSON.stringify(value)})); if (!one) return 'its list offered ' + (shown.length ? shown.length + ' others: ' + shown.slice(0, 6).map((o) => o.innerText.trim()).join(' / ') : 'nothing');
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
    } else if (op === 'clear') await page.run('void document.execCommand("delete")');
    else {
      // Some sites rewrite a phone number when its box is entered.
      await page.run('void document.activeElement?.select?.()');
      await page.type(value);
    }
    await page.run('void document.activeElement?.blur()');
    return result;
  };

  // What the page tried to send after the cut, and whether it held anything of the
  // invented person: a site that sends before anyone presses Submit.
  const tried = () => [...new Set(browser.blocked.map(({ to, body }) => `${to}${TYPED.test(body) ? ' WITH TYPED TEXT' : ''}`))];

  return {
    get stopped() { return stopped; },
    async visit({ url }) {
      if (stopped) throw new Error(`The trial is over. ${stopped}`);
      if (browser) throw new Error('One browser at a time: end the last visit first.');
      if (!await manners.allowed(url)) throw new Error('The site’s robots rules keep this page out.');
      const waited = await manners.turn(url, BETWEEN);
      count += 1;
      trusted = false;
      log = { visit: count, url, waited, began: Date.now(), pressed: [] };
      browser = await openBrowser({ program, profile: join(folder, `profile-${count}`), env: practiceEnv(process.env, join(folder, 'home')), open: true });
      // A page behind another gets no focus events, and lists open on those.
      await browser.page.front();
      return { waited, ...await go(url) };
    },
    // The form's own page, by a link the posting shows.
    async open({ url }) {
      online();
      const linked = await browser.page.run(`[...document.links].some((a) => a.href === ${JSON.stringify(url)}) || new URL(${JSON.stringify(url)}).host === location.host`);
      if (!linked) throw new Error('The page does not link to that.');
      return go(url);
    },
    async press({ text }) {
      online();
      if (!mayPress(text)) throw new Error('That control is not known to only open a form.');
      const found = await browser.page.run(`(() => { const said = (el) => (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
        const el = [...document.querySelectorAll('a, button, [role="button"], [role="tab"]')].find((e) => e.getClientRects().length && said(e) === ${JSON.stringify(plain(text))});
        if (!el) return 'none'; const own = 'input[type=email], input[type=file], input[type=password]'; if (el.closest('form')?.querySelector(own) || [...document.querySelectorAll(own)].some((e) => e.getClientRects().length)) return 'form'; setTimeout(() => el.click(), 0); return ''; })()`);
      if (found) throw new Error(found === 'none' ? 'There is no such control.' : 'That control belongs to an application form.');
      log.pressed.push(plain(text));
      await wait(4000);
      return settle();
    },
    look: async () => { online(); return settle(); },
    async cut() {
      online();
      await browser.cut().catch((error) => check('at the cut', [error.message]));
      await check('at the cut');
      // The page itself must find nothing: not even the address it came from.
      const answer = await browser.page.run('Promise.race([fetch(location.href, { cache: "no-store", mode: "no-cors" }).then(() => "answered", () => "nothing"), new Promise((d) => setTimeout(() => d("nothing"), 5000))])');
      await check('after the page asked');
      trusted = true;
      await browser.page.run(INSPECT);
      await browser.page.run('tapjobForm.guard()');
      log.cut = Date.now();
      return { cut: true, page: answer, targets: browser.targets() };
    },
    read: async () => { offline(); return browser.page.run('tapjobForm.inspect()'); },
    async fill({ actions }) {
      offline();
      const done = [];
      for (const action of actions) done.push({ key: action.key, op: action.op, result: await act(action).catch((error) => error.message.slice(0, 200)) });
      await wait(800);
      await check('while filling');
      return { done, blocked: browser.blocked.length, refused: browser.refused(), tried: tried() };
    },
    async shot({ name }) {
      offline();
      const path = join(folder, `${basename(name)}.png`);
      writeFileSync(path, await browser.page.screenshot());
      return { path };
    },
    async end() {
      if (!browser) return { ended: true };
      const wasCut = browser.isCut();
      const sent = wasCut ? { blocked: browser.blocked.length, refused: browser.refused(), tried: tried() } : {};
      if (wasCut) await check('at the end');
      await browser.close();
      browser = null;
      trusted = false;
      Object.assign(log, { ended: Date.now(), wasCut, ...sent });
      return { ended: true, ...log };
    },
  };
}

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
  const forms = createForms({ program, folder: resolve(process.argv[2]) });
  let queue = Promise.resolve();
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (data) => { body += data; });
    request.on('end', () => {
      const name = request.url.slice(1);
      queue = queue.then(async () => {
        let answer;
        try {
          // A page cannot reach this port, and a script on one could not send this.
          if (request.method !== 'POST' || request.headers.origin || !['visit', 'open', 'press', 'look', 'cut', 'read', 'fill', 'shot', 'end', 'quit'].includes(name)) throw new Error('No such command.');
          if (name === 'quit') { answer = await forms.end(); setTimeout(() => process.exit(), 200); } else answer = await forms[name](JSON.parse(body || '{}'));
        } catch (error) {
          answer = { error: error.message };
        }
        response.end(JSON.stringify(answer));
      });
    });
  });
  server.listen(0, '127.0.0.1', () => console.log(`Ready on port ${server.address().port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => forms.end().catch(() => {}).finally(() => process.exit(1)));
}
