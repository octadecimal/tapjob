// Reads the public lists of open jobs that hiring systems publish for programs
// (systems.mjs), and prints only the jobs that fit. The one script of these skills that
// opens a connection: GET only, without cookies, a key or a word about the person, to
// those systems alone, one address of a site at a time. It keeps the postings that fit
// in `.tapjob/lists.json`, so that `find.mjs plan` takes a job's facts from there.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { robotsOf, robotsSay } from './robots.mjs';
import { SYSTEMS, listOf, ownWords, rowsOf } from './systems.mjs';

export const READER = 'JobListReader';
const HEADERS = { 'user-agent': `${READER}/1.0 (reads public job lists, one at a time)`, accept: 'application/json' };
const GAP = 2000;
const LONGEST = 30000;
const LIMIT = 30000;
const BIGGEST = 60_000_000;
const HOPS = 4;
// The app that runs a script may stop it after two minutes.
const BUDGET = 75000;
const MOST_LISTS = 60;
const MOST_POSTINGS = 15;
const MOST_TEXT = 6000;
// A longer answer would be cut by the app that runs the script.
const ROOM = 27000;
// Of one list in one answer.
const MOST_JOBS = 25;
// Older than this, a list is read again, and no longer shows that a job is open.
export const FRESH = 3 * 60 * 60 * 1000;
const FILE = ['.tapjob', 'lists.json'];

const strings = (v) => Array.isArray(v) && v.every((one) => typeof one === 'string' && one.trim());
const refuse = (reason) => ({ ok: false, reason });

// ---- What was read ----

export function readSaved(root, now) {
  try {
    const { lists } = JSON.parse(readFileSync(join(root, ...FILE), 'utf8'));
    return Object.fromEntries(Object.entries(lists).filter(([, one]) => Date.parse(now) - Date.parse(one.readAt) < FRESH && Date.parse(one.readAt) <= Date.parse(now) + 60000));
  } catch {
    return {};
  }
}
// Two calls may run side by side: each changes what the file holds at that moment.
function change(root, now, by) {
  const file = join(root, ...FILE);
  const lock = `${file}.lock`;
  for (let tries = 0; ; tries += 1) {
    try { mkdirSync(lock); break; } catch (error) {
      if (error.code !== 'EEXIST' && error.code !== 'EPERM') throw error;
      if (tries >= 200) throw error;
      // One that a stopped call left behind.
      try { if (Date.now() - statSync(lock).mtimeMs > 10000) rmSync(lock, { recursive: true, force: true }); } catch { /* gone by now */ }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    const lists = readSaved(root, now);
    const result = by(lists);
    writeFileSync(`${file}.new`, JSON.stringify({ lists }));
    renameSync(`${file}.new`, file);
    return result;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

// The posting a lead names in `list`, as its employer's own list has it, or why not.
export function listedPosting(saved, given) {
  const found = listOf(given);
  const from = found && saved[found.key];
  const row = from?.rows.find((one) => one.id === found.id);
  if (!row) return { fault: 'is not a job that `lists.mjs read` showed in the last hours. Read its list again' };
  return row.judged ? { row, from } : { fault: 'was not read yet. Read it with `lists.mjs postings` first' };
}

// ---- The network ----

async function request(url) {
  const answer = await fetch(url, { redirect: 'manual', headers: HEADERS, signal: AbortSignal.timeout(LIMIT) });
  const body = await answer.text();
  return { status: answer.status, location: answer.headers.get('location'), body: body.length > BIGGEST ? null : body };
}

// From a site at most one address at a time, whatever stands in front of its name.
const siteOf = (host) => host.split('.').slice(-2).join('.');
export function createReader({ get = request, gap = GAP, now = Date.now, sleep = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  const robots = new Map();
  const closed = new Map();
  const last = new Map();
  const no = (why, more = {}) => ({ why, ...more });
  async function ask(url, wait = gap) {
    const site = siteOf(new URL(url).host);
    await sleep(Math.max(0, (last.get(site) ?? -Infinity) + wait - now()));
    try {
      return await get(url);
    } finally {
      last.set(site, now());
    }
  }
  // RFC 9309: a site that has no such file for a reader (4xx) has no rules. One that
  // is busy or broken has not said, and is left alone.
  async function rulesOf(origin) {
    if (!robots.has(origin)) {
      const { status, body } = await ask(`${origin}/robots.txt`);
      robots.set(origin, status === 200 && !/^\s*</.test(body ?? '') ? robotsOf(body) : status === 429 || status >= 500 ? null : []);
    }
    return robots.get(origin);
  }
  // One list, or why it could not be read.
  return async function readList({ system, name }) {
    const { host, at, also = [] } = SYSTEMS[system];
    const hosts = [host(name), ...also];
    let url = at(name);
    try {
      for (let i = 0; i < HOPS; i += 1) {
        const { origin, host: here, pathname, search } = new URL(url);
        if (closed.has(here)) return closed.get(here);
        const rules = await rulesOf(origin);
        if (!rules) return no('the site did not say what a reader may have');
        const { allowed, delay } = robotsSay(rules, READER, pathname + search);
        if (!allowed) return no('the site’s robots rules keep readers out');
        if (delay * 1000 > LONGEST) return no('the site asks for longer waits than a search can make');
        const { status, location, body } = await ask(url, Math.max(gap, delay * 1000));
        if (status >= 300 && status < 400 && location) {
          url = new URL(location, url).href;
          if (!url.startsWith('https://') || !hosts.includes(new URL(url).host)) return no('there is no such list', { unknown: true });
          continue;
        }
        if (status === 404 || status === 410) return no('there is no such list', { unknown: true });
        if (status !== 200) {
          // It says no to every list then, so no other is asked for.
          if ([401, 403, 429, 451].includes(status) || status >= 500) closed.set(here, no(`the site turned the reader away (${status})`));
          return closed.get(here) ?? no(`the site answered ${status}`);
        }
        if (body === null) return no('the list is too long to read');
        let found = null;
        try { found = rowsOf(system, name, JSON.parse(body)); } catch { /* said below */ }
        return found ?? no('the site gave no list');
      }
      return no('the list leads on without end');
    } catch {
      const out = no('the site could not be reached', { unreachable: true });
      closed.set(new URL(url).host, out);
      return out;
    }
  };
}

// ---- The steps ----

const holds = (words) => {
  const plain = words.map((word) => word.trim().toLowerCase());
  return (text) => plain.some((word) => text.toLowerCase().includes(word));
};
// A place of two or three letters only by itself: "US" is not in "Campus".
const holdsPlace = (places) => {
  const patterns = places.map((place) => new RegExp(`(?<![\\p{L}\\p{N}])${place.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu'));
  return (text) => patterns.some((pattern) => pattern.test(text));
};
const payText = (pay) => (pay ? `${pay.min === pay.max ? pay.min : `${pay.min}-${pay.max}`} ${pay.currency} a ${pay.period}` : undefined);
export const whereOf = (row) => [row.place, row.way && !row.place.toLowerCase().includes(row.way) ? row.way : ''].filter(Boolean).join(', ');

// What is kept of a list: every title, and each posting that fits with its own words.
function kept({ rows, employer }, { name }, isWanted, readAt) {
  const wanted = rows.filter(isWanted);
  const wordsIn = (row) => row.text().split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  const lines = wanted.length && rows.length > 3 ? rows.map((row) => ({ id: row.id, set: new Set(wordsIn(row).split('\n')) })) : [];
  return {
    readAt, employer: employer || name, titles: rows.map((row) => [row.id, row.title, whereOf(row), row.slug]),
    rows: wanted.map((one) => {
      const { text: _, employer: __, ...row } = one;
      return { ...row, ...ownWords(wordsIn(one), lines.filter(({ id }) => id !== row.id).map(({ set }) => set)) };
    }),
  };
}

async function read(input, { root, now, ...options }) {
  const { links, words, without = [], places = [], again = false } = input;
  if (!strings(links) || !links.length || links.length > 200) return refuse('`links` is a list of up to 200 addresses of postings or careers lists, or names such as `greenhouse/acme`.');
  if (!strings(words) || !words.length) return refuse('`words` is a list of words, one of which stands in the title of every job that may fit, such as `support`.');
  if (!strings(without) || !strings(places)) return refuse('`without` and `places` are lists of words, or left out.');
  const before = readSaved(root, now);
  const wanted = new Map();
  const unread = [];
  const postings = [];
  for (const link of new Set(links.map((one) => one.trim()))) {
    const found = listOf(link);
    if (!found) {
      unread.push({ link, why: 'this script knows no public list of that site' });
      continue;
    }
    wanted.set(found.key, found);
    if (found.id) postings.push(found);
  }
  const fits = { title: holds(words), not: without.length ? holds(without) : () => false, place: places.length ? holdsPlace(places) : () => true };
  const { clock = Date.now } = options;
  const reader = createReader({ ...options, now: clock });
  const start = clock();
  const [unknown, later, addresses] = [[], [], []];
  const isRight = (title) => fits.title(title) && !fits.not(title);
  // A place that is not given is for whoever judges it.
  const isNear = (where) => !where || fits.place(where);
  // Only the postings asked for have their text here. Other words may want more of them.
  const lacks = ({ titles, rows }) => titles.some(([id, title, where]) => isRight(title) && isNear(where) && !rows.some((row) => row.id === id));
  const queues = Map.groupBy([...wanted.values()].filter(({ key }) => !before[key] || lacks(before[key])), ({ system, name }) => siteOf(SYSTEMS[system].host(name)));
  const got = new Map();
  let tried = 0;
  await Promise.all([...queues.values()].map(async (queue) => {
    for (const one of queue) {
      if (clock() - start > BUDGET || tried >= MOST_LISTS) {
        later.push(one.key);
        continue;
      }
      tried += 1;
      const found = await reader(one);
      if (found.unknown) unknown.push(one.key);
      else if (found.why) unread.push({ list: one.key, why: found.why });
      else got.set(one.key, kept(found, one, (row) => isRight(row.title) || before[one.key]?.rows.some(({ id }) => id === row.id), new Date(clock()).toISOString()));
      if (found.unreachable) addresses.push(SYSTEMS[one.system].at(one.name));
    }
  }));
  return change(root, now, (saved) => {
    for (const [key, list] of got) {
      const known = new Map((saved[key]?.rows ?? []).map((row) => [row.id, row]));
      for (const row of list.rows) {
        const { shown, judged } = known.get(row.id) ?? {};
        Object.assign(row, shown && { shown }, judged && { judged });
      }
      saved[key] = list;
    }
    const lists = [];
    let nothingNew = 0;
    let toShow = 0;
    let room = ROOM;
    for (const { key } of wanted.values()) {
      const from = saved[key];
      if (!from) continue;
      const right = from.rows.filter((row) => isRight(row.title));
      const near = right.filter((row) => isNear(whereOf(row)));
      const unseen = near.filter((row) => again || !row.shown);
      if (!unseen.length) {
        nothingNew += 1;
        continue;
      }
      const jobs = [];
      for (const row of unseen.slice(0, MOST_JOBS)) {
        const job = { id: `${key}/${row.id}`, title: row.title.slice(0, 150), place: whereOf(row).slice(0, 150) || undefined, pay: payText(row.pay), posted: row.posted || undefined };
        room -= JSON.stringify(job).length + 1;
        if (room < 0) break;
        row.shown = true;
        jobs.push(job);
      }
      toShow += unseen.length - jobs.length;
      if (jobs.length) lists.push({ list: key, employer: from.employer, open: from.titles.length, ...(right.length > near.length && { elsewhere: right.length - near.length }), jobs });
    }
    const gone = postings.filter(({ key, id }) => saved[key] && !saved[key].titles.some(([one, , , slug]) => one === id || slug === id)).length;
    const offline = tried > 0 && addresses.length === tried;
    return {
      ok: true, lists, ...(toShow && { toShow }), ...(nothingNew && { nothingNew }), ...(gone && { closed: gone }), ...(unknown.length && { unknown }), ...(unread.length && { unread }), ...(later.length && { later }),
      ...(offline && { offline: true, addresses }),
    };
  });
}

function postings({ ids }, { root, now }) {
  if (!strings(ids) || !ids.length || ids.length > MOST_POSTINGS) return refuse(`\`ids\` is a list of up to ${MOST_POSTINGS} of the \`id\` that \`read\` gave.`);
  return change(root, now, (saved) => {
    const jobs = [];
    const missing = [];
    const next = [];
    let room = ROOM;
    for (const id of new Set(ids)) {
      const found = listOf(id);
      const from = found && saved[found.key];
      const row = from?.rows.find((one) => one.id === found.id);
      if (!row) {
        missing.push(id);
        continue;
      }
      const job = {
        id, employer: from.employer, title: row.title, place: whereOf(row) || undefined, type: row.type || undefined, pay: payText(row.pay), posted: row.posted || undefined, text: row.text.slice(0, MOST_TEXT),
        ...(row.text.length > MOST_TEXT && { cut: `the rest is at ${row.url}` }), ...(!row.text && { cut: `the list has no text: read ${row.url}` }), ...(row.left && { left: `${row.left} lines that most of its postings share` }),
      };
      room -= JSON.stringify(job).length;
      if (room < 0 && jobs.length) {
        next.push(id);
        continue;
      }
      row.judged = true;
      jobs.push(job);
    }
    return { ok: true, jobs, ...(next.length && { next }), ...(missing.length && { missing, reason: 'The missing ones are on no list read in the last hours. Read their lists again.' }) };
  });
}

const STEPS = { read, postings };
export async function lists(step, input, { root = input?.root ?? process.cwd(), now = new Date().toISOString(), ...options } = {}) {
  if (!Object.hasOwn(STEPS, step ?? '')) return refuse(`Unknown step. Use one of: ${Object.keys(STEPS).join(', ')}.`);
  if (!input || typeof input !== 'object') return refuse('The input is not JSON.');
  if (!existsSync(join(root, FILE[0]))) return refuse('This is not a Tapjob project folder. Run it there, or give its path as `root`.');
  return STEPS[step](input, { root, now, ...options });
}

async function main() {
  let input = null;
  try { input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, '')); } catch { /* said below */ }
  let result;
  try {
    result = await lists(process.argv[2] ?? input?.step, input);
  } catch (error) {
    result = refuse(`The step stopped (${error.code ?? error.name}). Check that its input is as the guide says, then run it again.`);
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.ok ? 0 : 2;
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
