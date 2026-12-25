// Polite reading of public pages: a site's robots rules first, and time between
// visits to one site. One program at a time uses a folder.
//
//   node practice/forms/web.mjs <state file> <seconds between visits> <address> [raw]
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The rules for every robot, by the longest match. No file means no rules, and
// one that cannot be read means keep out. Empty lines mean nothing.
export function robotsAllow(text, path) {
  const rules = [];
  let ours = false;
  let naming = false;
  for (const line of text.split(/\r\n|\n|\r/)) {
    const [, field, value] = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line) ?? [];
    if (!field) continue;
    if (/^user-agent$/i.test(field)) {
      ours = (naming && ours) || value.trim() === '*';
      naming = true;
      continue;
    }
    naming = false;
    if (ours && /^(dis)?allow$/i.test(field) && value.trim()) rules.push({ allow: /^allow$/i.test(field), path: value.trim() });
  }
  const fits = (rule) => new RegExp(`^${rule.path.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replace(/\$$/, '\0').replaceAll('$', '\\$').replace('\0', '$')}`).test(path);
  const [best] = rules.filter(fits).sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow));
  return best?.allow ?? true;
}

// Everything under one registered name counts as one site.
export const siteOf = (url) => new URL(url).hostname.split('.').slice(-2).join('.');

// Holds a folder until the answer is called or this program is gone. The system
// lets only one program listen under a name, and forgets it when that one ends.
export async function holdFolder(folder, seconds = 0) {
  const name = `tapjob-forms-${createHash('sha256').update(realpathSync.native(folder).toLowerCase()).digest('hex').slice(0, 24)}`;
  for (const began = Date.now(); ;) {
    const server = createServer((socket) => socket.destroy());
    const error = await new Promise((done) => {
      server.once('error', done);
      server.listen(process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : process.platform === 'linux' ? `\0${name}` : join(tmpdir(), name), () => done(null));
    });
    if (!error) {
      server.unref();
      return () => new Promise((done) => { server.close(done); });
    }
    if (Date.now() - began >= seconds * 1000) throw new Error('Another session is using this folder.');
    await new Promise((done) => setTimeout(done, 250));
  }
}

// A page is the same whatever part of it an address points to, and however the
// site's name is written.
const pageOf = (url) => new URL(url).href.split('#')[0].replace(/\/$/, '');

// The seconds the rules for every robot ask for between visits.
function crawlDelay(text) {
  let [ours, naming, delay] = [false, false, 0];
  for (const line of text.split(/\r\n|\n|\r/)) {
    const [, field, value] = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line) ?? [];
    if (!field) continue;
    const names = /^user-agent$/i.test(field);
    if (names) ours = (naming && ours) || value.trim() === '*';
    else if (ours && /^crawl-delay$/i.test(field)) delay = Math.max(delay, Number(value) || 0);
    naming = names;
  }
  return delay;
}

export function createManners(file, { fetch = globalThis.fetch } = {}) {
  const state = { visits: {}, robots: {}, pages: {}, ...(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}) };
  const save = () => writeFileSync(file, JSON.stringify(state));
  // A site that asks for longer between visits gets it.
  const pause = (url, seconds) => Math.max(seconds, ...Object.entries(state.robots).filter(([origin]) => siteOf(origin) === siteOf(url)).map(([, text]) => crawlDelay(text)));
  const left = (url, seconds) => Math.max(0, (state.visits[siteOf(url)] ?? 0) + pause(url, seconds) * 1000 - Date.now());
  // A page of this site is being loaded now, in the visit of this name.
  const note = (url, visit) => {
    state.visits[siteOf(url)] = Date.now();
    if (visit !== undefined) state.pages[pageOf(url)] ??= visit;
    save();
  };
  return {
    async allowed(url) {
      const { origin, pathname, search } = new URL(url);
      if (state.robots[origin] === undefined) {
        const answer = await fetch(`${origin}/robots.txt`, { signal: AbortSignal.timeout(20000) }).catch(() => null);
        const missing = answer && answer.status >= 400 && answer.status < 500 && ![401, 403, 429].includes(answer.status);
        state.robots[origin] = answer?.ok ? await answer.text() : missing ? '' : 'User-agent: *\nDisallow: /';
        save();
      }
      return robotsAllow(state.robots[origin], pathname + search);
    },
    left, note,
    // Whether another visit has loaded this page.
    visited: (url, visit) => state.pages[pageOf(url)] !== undefined && state.pages[pageOf(url)] !== visit,
    // Waits for this site's turn and takes it.
    async turn(url, seconds) {
      const ms = left(url, seconds);
      if (ms > 0) await new Promise((done) => setTimeout(done, ms));
      note(url);
      return Math.round(ms / 1000);
    },
  };
}

// Reads one page. Each address it is led to is asked about first, like the first.
export async function read(manners, address, seconds) {
  let url = address;
  for (let i = 0; i < 6; i += 1) {
    if (!await manners.allowed(url)) return { url, robots: 'refused' };
    // A redirect within the site is still the same visit.
    if (i === 0 || manners.left(url, seconds) === 0 || siteOf(url) !== siteOf(address)) await manners.turn(url, seconds);
    const answer = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30000) });
    const next = [301, 302, 303, 307, 308].includes(answer.status) && answer.headers.get('location');
    if (!next) return { url, status: answer.status, body: await answer.text() };
    url = new URL(next, url).href;
  }
  return { url, problem: 'It led from page to page.' };
}

const plain = (html) => html.replace(/<(script|style|svg|noscript)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, ' ').trim();

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , state, seconds, url, raw] = process.argv;
  await holdFolder(dirname(resolve(state)), 900);
  const { body, ...answer } = await read(createManners(state), url, Number(seconds));
  if (body === undefined) console.log(JSON.stringify(answer));
  else {
    const facts = [...body.matchAll(/<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1].trim());
    console.log(raw ? body : JSON.stringify({ ...answer, facts: facts.map((f) => plain(f).slice(0, 3000)), text: plain(body).slice(0, 6000) }, null, 1));
  }
}
