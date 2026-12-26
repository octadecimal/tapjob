// Reads the public lists of open jobs that hiring systems publish for programs
// (systems.mjs), and prints only the jobs that fit. The one script of these skills that
// opens a connection: GET only, without cookies, a key or a word about the person, to
// those systems alone, one address of a site at a time. It keeps the postings that fit
// in `.tapjob/lists.json` for the run (kept.mjs) and shows each under a short `ref`. With
// that, `find.mjs plan` takes a job's facts from there.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { claudeSession } from '../../shared/lib/claude-reads.mjs';
import { canonicalUrl } from '../../shared/lib/history.mjs';
import { changeLists, isProject, listsOf, searchOf } from './kept.mjs';
import { robotsOf, robotsSay } from './robots.mjs';
import { SYSTEMS, listOf, nameIn, ownWords, rowsOf } from './systems.mjs';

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

const strings = (v) => Array.isArray(v) && v.every((one) => typeof one === 'string' && one.trim());
const refuse = (reason) => ({ ok: false, reason });

// ---- What was read ----

const isFresh = (list, now) => Date.parse(now) - Date.parse(list.readAt) < FRESH && Date.parse(list.readAt) <= Date.parse(now) + 60000;
export const readSaved = (root, run, now) => Object.fromEntries(Object.entries(listsOf(root, run)).filter(([, one]) => isFresh(one, now)));
const forget = (lists, now) => { for (const [key, one] of Object.entries(lists)) if (!isFresh(one, now)) delete lists[key]; };

// A number and a letter that depends on the posting, so that a slip of the pen names no
// other posting.
const LETTERS = 'bcdfghjkmnpqrstvwxyz';
const letterOf = (id) => LETTERS[[...id].reduce((sum, char) => (sum * 31 + char.codePointAt(0)) % 9973, 7) % LETTERS.length];
export const isRef = (v) => typeof v === 'string' && /^\d+[a-z]$/i.test(v.trim());
export const rowsIn = (lists) => Object.entries(lists).flatMap(([key, from]) => from.rows.map((row) => ({ key, from, row })));
export const byRef = (lists, ref) => (isRef(ref) ? rowsIn(lists).find(({ row }) => row.ref === ref.trim().toLowerCase()) : undefined);
// Nobody said yet what becomes of it.
export const isOpen = (row) => !row.handed && !row.out && !row.known;

// The posting behind a `ref`, as its employer's own list has it, or why not.
export function listedPosting(lists, ref) {
  const found = byRef(lists, ref);
  if (!found) return { fault: 'is no `ref` that `lists.mjs` showed in this run in the last hours. `lists.mjs open` says which there are' };
  return found.row.judged ? found : { ...found, fault: 'was not read yet. Read it with `lists.mjs postings` first' };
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
const whereOf = ({ place, way }) => [place, way && !place.toLowerCase().includes(way) ? way : ''].filter(Boolean).join(', ');
// Several places in one line, without the country they share: "3 places: Austin, Texas;
// Reno, Nevada; Erie, Pennsylvania (United States), remote".
function placesOf(places, way) {
  if (places.length < 2) return whereOf({ place: places[0] ?? '', way });
  const parts = places.map((place) => place.split(', '));
  const shared = [];
  while (parts.every((one) => one.length > 1 && one.at(-1) === parts[0].at(-1))) {
    shared.unshift(parts[0].at(-1));
    for (const one of parts) one.pop();
  }
  let text = '';
  let left = parts.length;
  for (const one of parts.map((part) => part.join(', '))) {
    if (text && text.length + one.length > 110) break;
    text += `${text ? '; ' : ''}${one}`;
    left -= 1;
  }
  return `${places.length} places: ${text}${left ? `; ${left} more` : ''}${shared.length ? ` (${shared.join(', ')})` : ''}${way ? `, ${way}` : ''}`;
}

// One job for each posting, whatever number of places it is posted for: the rows of one
// number, and those whose title, text, pay and way of working are the same.
const flat = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();
const linesOf = (row) => row.text().split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
function jobsOf(rows) {
  const numbers = new Map();
  for (const row of rows) {
    const known = numbers.get(row.id);
    if (known) known.places.push(row.place);
    else numbers.set(row.id, { ...row, text: linesOf(row), places: [row.place], ids: [row.id], links: [] });
  }
  const jobs = new Map();
  for (const row of [...numbers.values()].sort((a, b) => (a.posted < b.posted ? 1 : a.posted > b.posted ? -1 : a.id < b.id ? -1 : 1))) {
    const key = row.text ? JSON.stringify([flat(row.title), flat(row.text), row.pay, row.way]) : row.id;
    const known = jobs.get(key);
    if (!known) jobs.set(key, row);
    else {
      known.places.push(...row.places);
      known.ids.push(row.id);
      known.links.push(row.url);
    }
  }
  return [...jobs.values()].map((job) => ({ ...job, places: [...new Set(job.places.filter(Boolean))] }));
}

// What is kept of a list: every title, and each job that fits with its own words.
function kept({ rows, employer }, { name }, isWanted, readAt) {
  const jobs = jobsOf(rows);
  const wanted = jobs.filter(isWanted);
  const lines = wanted.length && jobs.length > 3 ? jobs.map((job) => ({ id: job.id, set: new Set(job.text.split('\n')) })) : [];
  const called = employer || nameIn(name, wanted.map((job) => job.text));
  return {
    readAt, employer: called || name, ...(!called && { unnamed: true }), titles: [...new Map(rows.map((row) => [`${row.id} ${row.place}`, [row.id, row.title, whereOf(row), row.slug]])).values()],
    rows: wanted.map(({ employer: _, place: __, ...job }) => ({ ...job, ...ownWords(job.text, lines.filter(({ id }) => id !== job.id).map(({ set }) => set)) })),
  };
}

async function read(input, { root, run, known, now, ...options }) {
  const { links, words, without = [], places = [], again = false } = input;
  if (!strings(links) || !links.length || links.length > 200) return refuse('`links` is a list of up to 200 addresses of postings or careers lists, or names such as `greenhouse/acme`.');
  if (!strings(words) || !words.length) return refuse('`words` is a list of words, one of which stands in the title of every job that may fit, such as `support`.');
  if (!strings(without) || !strings(places)) return refuse('`without` and `places` are lists of words, or left out.');
  const before = readSaved(root, run, now);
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
  const lacks = ({ titles, rows }) => titles.some(([id, title, where]) => isRight(title) && isNear(where) && !rows.some((row) => row.ids.includes(id)));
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
      else got.set(one.key, kept(found, one, (job) => isRight(job.title) || before[one.key]?.rows.some(({ ids }) => ids.some((id) => job.ids.includes(id))), new Date(clock()).toISOString()));
      if (found.unreachable) addresses.push(SYSTEMS[one.system].at(one.name));
    }
  }));
  return changeLists(root, run, (file) => {
    const { lists: saved } = file;
    forget(saved, now);
    for (const [key, list] of got) {
      // What was shown and decided of a job stays, also when it is put together otherwise now.
      for (const row of list.rows) {
        const same = (saved[key]?.rows ?? []).filter((old) => old.ids.some((id) => row.ids.includes(id)));
        for (const what of ['ref', 'shown', 'judged', 'handed', 'out']) {
          const [value] = same.map((old) => old[what]).filter(Boolean);
          if (value) row[what] = value;
        }
        if ([row.url, ...row.links].some((url) => known.has(canonicalUrl(url)))) row.known = true;
      }
      if (saved[key]?.unnamed === undefined && saved[key] && list.unnamed) Object.assign(list, { employer: saved[key].employer, unnamed: undefined });
      saved[key] = list;
    }
    const lists = [];
    let [nothingNew, toShow, onYourList] = [0, 0, 0];
    let room = ROOM;
    for (const { key } of wanted.values()) {
      const from = saved[key];
      if (!from) continue;
      const right = from.rows.filter((row) => isRight(row.title));
      const near = right.filter((row) => !row.places.length || row.places.some((place) => isNear(whereOf({ place, way: row.way }))));
      for (const row of from.rows) row.near = near.includes(row);
      const hidden = new Map();
      for (const [id, title, where] of from.titles) {
        const word = fits.title(title) && isNear(where) && without.find((one) => title.toLowerCase().includes(one.trim().toLowerCase()));
        if (word) hidden.set(word.trim(), (hidden.get(word.trim()) ?? new Map()).set(id, title));
      }
      from.hidden = [...hidden].map(([word, titles]) => ({ word, jobs: titles.size, such: [...titles.values()][0].slice(0, 80) }));
      onYourList += near.filter((row) => row.known && !row.handed).length;
      const unseen = near.filter((row) => again || (!row.shown && isOpen(row)));
      const left = from.hidden.map(({ word, jobs: count, such }) => `${count} with “${word}”, such as ${such}`);
      if (!unseen.length && (!left.length || from.told === left.join())) {
        nothingNew += 1;
        continue;
      }
      const jobs = [];
      for (const row of unseen.slice(0, MOST_JOBS)) {
        row.where = placesOf(row.places.filter((place) => isNear(whereOf({ place, way: row.way }))), row.way).slice(0, 200);
        const ref = row.ref ?? `${file.next}${letterOf(`${key}/${row.id}`)}`;
        const job = { ref, title: row.title.slice(0, 150), place: row.where || undefined, pay: payText(row.pay), posted: row.posted || undefined };
        room -= JSON.stringify(job).length + 1;
        if (room < 0) break;
        if (!row.ref) file.next += 1;
        Object.assign(row, { ref, shown: true });
        jobs.push(job);
      }
      toShow += unseen.length - jobs.length;
      if (unseen.length && !jobs.length) continue;
      from.told = left.join();
      room -= JSON.stringify(left).length;
      lists.push({ list: key, employer: from.employer, open: new Set(from.titles.map(([id]) => id)).size, ...(right.length > near.length && { elsewhere: right.length - near.length }), ...(left.length && { hidden: left }), ...(jobs.length && { jobs }) });
    }
    const gone = postings.filter(({ key, id }) => saved[key] && !saved[key].titles.some(([one, , , slug]) => one === id || slug === id)).length;
    const offline = tried > 0 && addresses.length === tried;
    return {
      ok: true, lists, ...(toShow && { toShow }), ...(onYourList && { onYourList }), ...(nothingNew && { nothingNew }), ...(gone && { closed: gone }), ...(unknown.length && { unknown }), ...(unread.length && { unread }), ...(later.length && { later }),
      ...(offline && { offline: true, addresses }),
    };
  });
}

function postings({ refs }, { root, run, now }) {
  if (!strings(refs) || !refs.length || refs.length > MOST_POSTINGS) return refuse(`\`refs\` is a list of up to ${MOST_POSTINGS} of the \`ref\` that \`read\` gave.`);
  return changeLists(root, run, ({ lists: saved }) => {
    forget(saved, now);
    const jobs = [];
    const missing = [];
    const next = [];
    let room = ROOM;
    for (const ref of new Set(refs)) {
      const { row, from, key } = byRef(saved, ref) ?? {};
      if (!row) {
        missing.push(ref);
        continue;
      }
      const job = {
        ref: row.ref, ...(from.unnamed ? { listName: key.slice(key.indexOf('/') + 1) } : { employer: from.employer }), title: row.title, place: row.where || undefined, type: row.type || undefined, pay: payText(row.pay), posted: row.posted || undefined, text: row.text.slice(0, MOST_TEXT),
        ...(row.text.length > MOST_TEXT && { cut: `the rest is at ${row.url}` }), ...(!row.text && { cut: `the list has no text: read ${row.url}` }), ...(row.left && { left: `${row.left} lines that most of its postings share` }),
      };
      room -= JSON.stringify(job).length;
      if (room < 0 && jobs.length) {
        next.push(row.ref);
        continue;
      }
      row.judged = true;
      jobs.push(job);
    }
    return { ok: true, jobs, ...(next.length && { next }), ...(missing.length && { missing, reason: 'The missing ones were not shown in this run in the last hours. `open` says which there are.' }) };
  });
}

// What was shown and not decided yet, for whoever no longer has it.
export const undecided = (lists) => rowsIn(lists).filter(({ row }) => row.shown && isOpen(row));
export const notShown = (lists) => rowsIn(lists).filter(({ row }) => row.near && !row.shown && isOpen(row));
function open(_, { root, run, now }) {
  const lists = readSaved(root, run, now);
  const jobs = undecided(lists).map(({ row, from }) => ({ ref: row.ref, employer: from.employer, title: row.title.slice(0, 100), place: row.where || undefined, pay: payText(row.pay), ...(row.judged && { read: true }) }));
  let room = ROOM;
  const shown = jobs.filter((job) => { room -= JSON.stringify(job).length + 1; return room > 0; });
  const toShow = notShown(lists).length;
  return { ok: true, jobs: shown, ...(jobs.length > shown.length && { more: jobs.length - shown.length }), ...(toShow && { toShow }) };
}

const STEPS = { read, postings, open };
export async function lists(step, input, { session, root = input?.root ?? process.cwd(), now = new Date().toISOString(), ...options } = {}) {
  if (!Object.hasOwn(STEPS, step ?? '')) return refuse(`Unknown step. Use one of: ${Object.keys(STEPS).join(', ')}.`);
  if (!input || typeof input !== 'object') return refuse('The input is not JSON.');
  if (!isProject(root)) return refuse('This is not a Tapjob project folder. Run it there, or give its path as `root`.');
  const search = searchOf(root, session);
  if (!search || search.over) return refuse('No search is under way in this folder. Run `find.mjs` `check` and `lock` first: what is read here belongs to that run.');
  return STEPS[step](input, { root, run: search.run, known: new Set(search.known), now, ...options });
}

async function main() {
  let input = null;
  try { input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, '')); } catch { /* said below */ }
  let result;
  try {
    result = await lists(process.argv[2] ?? input?.step, input, { session: claudeSession() });
  } catch (error) {
    result = refuse(`The step stopped (${error.code ?? error.name}). Check that its input is as the guide says, then run it again.`);
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.ok ? 0 : 2;
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
