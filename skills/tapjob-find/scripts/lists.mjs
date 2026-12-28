// Reads the public lists of open jobs that hiring systems publish for programs
// (systems.mjs), and prints only the jobs that fit. The one script of these skills that
// opens a connection: GET only, without cookies, a key or a word about the person, to
// those systems alone, one address of a site at a time. It keeps the postings that fit
// in `.tapjob/lists.json` for the run (kept.mjs), each as a row of its own under a short
// `ref`, which names that one posting for good. With it, `find.mjs plan` takes a job's facts
// from there. Postings of one job in several places are put together only where they are shown.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { claudeSession } from '../../shared/lib/claude-reads.mjs';
import { canonicalUrl } from '../../shared/lib/history.mjs';
import { copyFolderFault } from '../../shared/lib/context.mjs';
import { resolveLockRoot } from '../../shared/lib/local-lock.mjs';
import { changeLists, listsOf, searchOf } from './kept.mjs';
import { PAY_PERIODS, aPeriod } from './leads.mjs';
import { robotsOf, robotsSay } from './robots.mjs';
import { SYSTEMS, listOf, nameIn, ownWords, rowsOf } from './systems.mjs';

export const READER = 'JobListReader';
const HEADERS = { 'user-agent': `${READER}/1.0 (reads public job lists, one at a time)`, accept: 'application/json' };
const GAP = 2000;
const LONGEST = 30000;
const LIMIT = 30000;
const BIGGEST = 60_000_000;
const HOPS = 4;
const ROBOTS_HOPS = 5;
// So many employers in a row that cannot be read, and the site itself is closed.
const MOST_FAILED = 3;
// The app that runs a script may stop it after two minutes.
const BUDGET = 75000;
const MOST_LISTS = 60;
const MOST_POSTINGS = 15;
const MOST_TEXT = 15000;
// A longer answer would be cut by the app that runs the script.
const ROOM = 27000;
// Of one list in one answer.
const MOST_JOBS = 25;
// Older than this, a list is read again, and no longer shows that a job is open.
export const FRESH = 3 * 60 * 60 * 1000;

const strings = (v) => Array.isArray(v) && v.every((one) => typeof one === 'string' && one.trim());
const refuse = (reason) => ({ ok: false, reason });

// ---- What was read ----

// A list that is too old stays, so that a `ref` never comes to name another posting. It
// only no longer counts until it is read again.
const isFresh = (list, now) => Date.parse(now) - Date.parse(list.readAt) < FRESH && Date.parse(list.readAt) <= Date.parse(now) + 60000;
export const freshOf = (file, now) => ({ ...file, lists: Object.fromEntries(Object.entries(file.lists).filter(([, one]) => isFresh(one, now))) });
export const readSaved = (root, run, now) => freshOf(listsOf(root, run), now);

// A number and a letter that depends on the posting, so that a slip of the pen names no
// other posting.
const LETTERS = 'bcdfghjkmnpqrstvwxyz';
const letterOf = (id) => LETTERS[[...id].reduce((sum, char) => (sum * 31 + char.codePointAt(0)) % 9973, 7) % LETTERS.length];
export const isRef = (v) => typeof v === 'string' && /^\d+[a-z]$/i.test(v.trim());
export function byRef({ lists }, ref) {
  if (isRef(ref)) for (const [key, from] of Object.entries(lists)) for (const row of from.rows) if (row.ref === ref.trim().toLowerCase()) return { key, from, row };
  return undefined;
}

const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 20);
const flat = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();
const whereOf = ({ place, way }) => [place, way && !place.toLowerCase().includes(way) ? way : ''].filter(Boolean).join(', ');

// What was shown, read or left out of a posting is kept as `self`, the digest of
// what the posting said then. Once it says something else, none of it holds any more.
const still = (row, mark) => row[mark] !== undefined && row[mark] === row.self;
export const isShown = (row) => still(row, 'shown');
export const isRead = (row) => still(row, 'shown') && still(row, 'read');

// Whether a posting fits what was asked of its list, by its title and place as they are now.
const holds = (words) => {
  const plain = words.map((word) => word.trim().toLowerCase());
  return (text) => plain.some((word) => text.toLowerCase().includes(word));
};
// A place of two or three letters only by itself: "US" is not in "Campus".
const holdsPlace = (place) => {
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${place.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu');
  return (text) => pattern.test(text);
};
function askOf({ words, without, places }) {
  const [title, not, near] = [holds(words), holds(without), places.map(holdsPlace)];
  // Which of the places asked for it is, the first one first. One that is not given is for
  // whoever judges it.
  const rank = (where) => (!where || !near.length ? 0 : near.findIndex((fits) => fits(where)));
  return {
    title, isRight: (text) => title(text) && !not(text), rank, isNear: (where) => rank(where) >= 0,
    hides: (text) => without.find((word) => text.toLowerCase().includes(word.trim().toLowerCase()))?.trim(),
  };
}
const asksOf = (file, from) => (from.asks ?? []).map((i) => file.asks[i]).filter(Boolean).map(askOf);
// The places of a posting that fit one of the questions, the best first. null: it fits none.
function fitting(row, asks) {
  const right = asks.filter((ask) => ask.isRight(row.title));
  const best = (place) => Math.min(...right.map((ask) => ask.rank(whereOf({ place, way: row.way }))).map((n) => (n < 0 ? Infinity : n)));
  const places = (row.places.length ? row.places : ['']).map((place) => ({ place, rank: best(place) })).filter(({ rank }) => rank < Infinity).sort((a, b) => a.rank - b.rank);
  return places.length ? { places: places.map(({ place }) => place).filter(Boolean), rank: places[0].rank } : null;
}

// The Sheet's own word on a posting: its address, when that was last checked, and whether it
// speaks for the same job in other places too. A posting that changed since is open again.
const wordOn = (row, known) => {
  const found = known.get(canonicalUrl(row.url));
  return found && !(row.changed && Date.parse(row.changed) > Date.parse(found.at)) ? found : undefined;
};
export const isOut = (row) => row.out?.of === row.self;

// What is shown as one job: the postings of a list that say the same and fit what was asked,
// whatever place each is for. `open`: those of which nobody said yet what becomes of them.
export function linesOf(file, known, only) {
  return Object.entries(file.lists).flatMap(([key, from]) => {
    const asks = only ? [askOf(only)] : asksOf(file, from);
    const lines = new Map();
    const listed = new Set();
    for (const row of from.rows) {
      if (wordOn(row, known)?.whole) listed.add(row.same);
      const fits = row.gone ? null : fitting(row, asks);
      if (!fits) continue;
      const line = lines.get(row.same) ?? { key, from, posts: [] };
      line.posts.push({ row, ...fits });
      lines.set(row.same, line);
    }
    return [...lines].map(([same, line]) => {
      const posts = line.posts.sort((a, b) => a.rank - b.rank);
      const isListed = listed.has(same);
      return { ...line, posts, isListed, open: isListed ? [] : posts.map(({ row }) => row).filter((row) => !isOut(row) && !wordOn(row, known)) };
    });
  });
}
export const lineOf = (lines, row) => lines.find(({ posts }) => posts.some((post) => post.row === row));
// What was shown and not decided yet, and what fits and was not shown as it is now.
export const undecided = (lines) => lines.filter(({ open }) => open.some((row) => still(row, 'shown')));
export const notShown = (lines) => lines.filter(({ open }) => open.length && !open.some((row) => still(row, 'shown')));
export const firstOf = ({ posts, open }) => (posts.find(({ row }) => open.includes(row) && row.ref) ?? posts[0]).row;

// How many jobs a word of `without` kept from being shown.
export function hiddenIn(file) {
  return Object.fromEntries(Object.entries(file.lists).map(([key, from]) => {
    const asks = asksOf(file, from);
    const hidden = new Map();
    for (const [id, title, where] of from.titles) {
      if (asks.some((ask) => ask.isRight(title) && ask.isNear(where))) continue;
      const word = asks.filter((ask) => ask.title(title) && ask.isNear(where)).map((ask) => ask.hides(title)).find(Boolean);
      if (word) hidden.set(word, (hidden.get(word) ?? new Map()).set(id, title));
    }
    return [key, [...hidden].map(([word, titles]) => ({ word, jobs: titles.size, such: [...titles.values()][0].slice(0, 80) }))];
  }));
}

// The posting behind a `ref`, as its employer's own list has it today, or why not.
export function listedPosting(file, ref, now) {
  const found = byRef(file, ref);
  if (!found) return { fault: 'is no `ref` that `lists.mjs` showed in this run. `lists.mjs open` says which there are' };
  const { row, from } = found;
  if (row.gone) return { ...found, fault: 'is closed: its employer’s list no longer has it' };
  if (!isFresh(from, now)) return { ...found, fault: 'was read more than three hours ago. Read its list with `lists.mjs read` again first' };
  if (!still(row, 'shown')) return { ...found, fault: `${row.shown ? 'says something else than when it was shown' : 'was not shown yet'}. Read it with \`lists.mjs postings\` first, then judge it` };
  if (!still(row, 'read')) return { ...found, fault: 'was not read yet. Read it with `lists.mjs postings` first' };
  const fits = fitting(row, asksOf(file, from));
  return { ...found, where: placesOf(fits?.places ?? row.places, row.way).slice(0, 200) };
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
  const failed = new Map();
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
  const DEAF = no('the site did not say what a reader may have');
  // RFC 9309: a site that has no such file for a reader (4xx) has no rules, and one whose
  // file is elsewhere has those. One that is busy or broken, or leads to another site, has
  // not said, and is left alone.
  async function rulesOf(origin) {
    if (!robots.has(origin)) {
      let url = `${origin}/robots.txt`;
      let rules = null;
      for (let i = 0; i <= ROBOTS_HOPS; i += 1) {
        const { status, location, body } = await ask(url);
        if (status >= 300 && status < 400) {
          if (!location || !URL.canParse(location, url)) break;
          const next = new URL(location, url);
          if (next.protocol !== 'https:' || next.port || siteOf(next.host) !== siteOf(new URL(origin).host)) break;
          url = next.href;
          continue;
        }
        if (status === 200) rules = /^\s*</.test(body ?? '') ? [] : body === null ? null : robotsOf(body);
        else if (status >= 400 && status < 500 && status !== 429) rules = [];
        break;
      }
      robots.set(origin, rules);
    }
    return robots.get(origin);
  }
  // One employer that is slow or shut says nothing of the others. A site that asks for a rest,
  // or that failed for several in a row, is left alone.
  function fail(site, out, atOnce) {
    failed.set(site, (failed.get(site) ?? 0) + 1);
    if (atOnce || failed.get(site) >= MOST_FAILED) closed.set(site, out);
    return out;
  }
  // One list, or why it could not be read.
  return async function readList({ system, name }) {
    const { host, at, also = [] } = SYSTEMS[system];
    const hosts = [host(name), ...also];
    let url = at(name);
    const site = siteOf(new URL(url).host);
    if (closed.has(site)) return closed.get(site);
    try {
      for (let i = 0; i < HOPS; i += 1) {
        const { origin, pathname, search } = new URL(url);
        const rules = await rulesOf(origin);
        if (!rules) return DEAF;
        const { allowed, delay } = robotsSay(rules, READER, pathname + search);
        if (!allowed) return no('the site’s robots rules keep readers out');
        if (delay * 1000 > LONGEST) return no('the site asks for longer waits than a search can make');
        const { status, location, body } = await ask(url, Math.max(gap, delay * 1000));
        if (status >= 300 && status < 400 && location) {
          url = new URL(location, url).href;
          if (!url.startsWith('https://') || !hosts.includes(new URL(url).host)) return no('there is no such list', { unknown: true });
          continue;
        }
        if ([401, 403, 429, 451].includes(status) || status >= 500) return fail(site, no(`the site turned the reader away (${status})`), status === 429);
        failed.delete(site);
        if (status === 404 || status === 410) return no('there is no such list', { unknown: true });
        if (status !== 200) return no(`the site answered ${status}`);
        if (body === null) return no('the list is too long to read');
        let found = null;
        try { found = rowsOf(system, name, JSON.parse(body)); } catch { /* said below */ }
        return found ?? no('the site gave no list');
      }
      return no('the list leads on without end');
    } catch {
      return fail(site, no('the site could not be reached', { unreachable: true }));
    }
  };
}

// ---- The steps ----

function payText(pay) {
  if (!pay) return undefined;
  const { min, max, currency, period } = pay;
  const figures = max === undefined ? `from ${min}` : min === undefined ? `up to ${max}` : min === max ? min : `${min}-${max}`;
  return `${figures} ${currency || '(currency not said)'} ${PAY_PERIODS.includes(period) ? aPeriod(period) : '(for what time is not said)'}`;
}
// Several places of one posting in one line, without the country they share: "3 places:
// Austin, Texas; Reno, Nevada; Erie, Pennsylvania (United States), remote".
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
// The other postings of a job, each with its own `ref` and place.
function alsoIn(posts) {
  let text = '';
  let left = posts.length;
  for (const { row, places } of posts) {
    const one = `${row.ref} ${placesOf(places, row.way) || 'no place given'}`.slice(0, 120);
    if (text && text.length + one.length > 240) break;
    text += `${text ? '; ' : ''}${one}`;
    left -= 1;
  }
  return text ? `${text}${left ? `; ${left} more` : ''}` : undefined;
}

// The postings of a list, each once: one that is listed for several places has them all.
const textOf = (row) => row.text().split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
const kindOf = (row) => row.way || /remote|hybrid|on.?site/i.exec(row.places.join(' '))?.[0].toLowerCase().replace(/[^a-z]/g, '') || '';
function postingsOf(rows) {
  const numbers = new Map();
  for (const { employer: _, place, ...row } of rows) {
    const known = numbers.get(row.id);
    if (known) known.places.push(place);
    else numbers.set(row.id, { ...row, text: textOf(row), places: [place] });
  }
  return [...numbers.values()].map((row) => ({ ...row, places: [...new Set(row.places.filter(Boolean))] })).map((row) => ({
    ...row, self: digest(row.title, row.places, row.way, row.type, row.pay, row.url, row.text),
    // The same job in another place says the same. One without a text cannot be told.
    same: row.text ? digest(flat(row.title), flat(row.text), row.pay, row.type, kindOf(row)) : digest(row.id),
  })).sort((a, b) => (a.posted < b.posted ? 1 : a.posted > b.posted ? -1 : a.id < b.id ? -1 : 1));
}

// What is kept of a list: every title, and each posting whose title was asked for, or that
// was kept before, with its own words. What is known of a posting stays with its number.
function kept({ rows, employer }, { name }, asks, before, readAt) {
  const old = new Map((before?.rows ?? []).map((row) => [row.id, row]));
  const all = postingsOf(rows);
  const wanted = all.filter((row) => old.has(row.id) || asks.some((ask) => ask.isRight(row.title)));
  const lines = wanted.length && all.length > 3 ? all.map((row) => ({ id: row.id, set: new Set(row.text.split('\n')) })) : [];
  const called = employer || nameIn(name, wanted.map((row) => row.text));
  const inherited = !called && before && !before.unnamed ? before.employer : '';
  const there = new Set(all.map(({ id }) => id));
  return {
    readAt, employer: called || inherited || name, ...(!called && !inherited && { unnamed: true }), titles: [...new Map(rows.map((row) => [`${row.id} ${row.place}`, [row.id, row.title, whereOf(row), row.slug]])).values()],
    rows: [
      ...wanted.map((row) => {
        const { ref, shown, read, out, self, changed } = old.get(row.id) ?? {};
        return {
          ...row, ...ownWords(row.text, lines.filter(({ id }) => id !== row.id).map(({ set }) => set)), ref, shown, read, out, changed: self && self !== row.self ? readAt : changed,
        };
      }),
      ...[...old.values()].filter((row) => row.ref && !there.has(row.id)).map((row) => ({ ...row, gone: true })),
    ],
  };
}

async function read(input, { root, run, known, now, ...options }) {
  const { links, words, without = [], places = [], again = false } = input;
  if (!strings(links) || !links.length || links.length > 200) return refuse('`links` is a list of up to 200 addresses of postings or careers lists, or names such as `greenhouse/acme`.');
  if (!strings(words) || !words.length) return refuse('`words` is a list of words, one of which stands in the title of every job that may fit, such as `support`.');
  if (!strings(without) || !strings(places)) return refuse('`without` and `places` are lists of words, or left out.');
  const before = readSaved(root, run, now).lists;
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
  const question = { words, without, places };
  const ask = askOf(question);
  const { clock = Date.now } = options;
  const reader = createReader({ ...options, now: clock });
  const start = clock();
  const [unknown, later, addresses] = [[], [], []];
  // Only the postings asked for have their text here. Other words may want more of them.
  const lacks = ({ titles, rows }) => titles.some(([id, title, where]) => ask.isRight(title) && ask.isNear(where) && !rows.some((row) => row.id === id));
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
      else got.set(one.key, { found, one, readAt: new Date(clock()).toISOString() });
      if (found.unreachable) addresses.push(SYSTEMS[one.system].at(one.name));
    }
  }));
  return changeLists(root, run, (file) => {
    const { lists: saved } = file;
    const same = (one) => JSON.stringify(one) === JSON.stringify(question);
    if (!file.asks.some(same)) file.asks.push(question);
    const asked = file.asks.findIndex(same);
    for (const [key, { found, one, readAt }] of got) {
      const { asks = [], told } = saved[key] ?? {};
      // The other call that read it meanwhile may have been the later one.
      if (saved[key] && Date.parse(saved[key].readAt) > Date.parse(readAt)) continue;
      saved[key] = { ...kept(found, one, [ask, ...asksOf(file, { asks })], saved[key], readAt), asks, told };
    }
    const fresh = freshOf(file, now);
    for (const key of wanted.keys()) if (fresh.lists[key] && !fresh.lists[key].asks.includes(asked)) fresh.lists[key].asks.push(asked);
    const lists = [];
    let [nothingNew, toShow, onYourList] = [0, 0, 0];
    let room = ROOM;
    const hidden = hiddenIn(fresh);
    for (const { key } of wanted.values()) {
      const from = fresh.lists[key];
      if (!from) continue;
      const here = { ...fresh, lists: { [key]: from } };
      const lines = linesOf(here, known, question);
      const elsewhere = from.rows.filter((row) => !row.gone && ask.isRight(row.title) && !lines.some(({ posts }) => posts.some((post) => post.row === row))).length;
      onYourList += lines.filter(({ isListed }) => isListed).length;
      const unseen = again ? lines : notShown(lines);
      const left = hidden[key].map(({ word, jobs: count, such }) => `${count} with “${word}”, such as ${such}`);
      if (!unseen.length && (!left.length || from.told === left.join())) {
        nothingNew += 1;
        continue;
      }
      const jobs = [];
      for (const { posts } of unseen.slice(0, MOST_JOBS)) {
        let next = file.next;
        const refs = posts.map(({ row }) => row.ref ?? `${next++}${letterOf(`${key}/${row.id}`)}`);
        const [{ row, places: near }, ...others] = posts;
        const job = {
          ref: refs[0], title: row.title.slice(0, 150), place: placesOf(near, row.way).slice(0, 200) || undefined, also: alsoIn(others.map((post, i) => ({ ...post, row: { ...post.row, ref: refs[i + 1] } }))),
          pay: payText(row.pay), posted: row.posted || undefined, ...(posts.some((post) => post.row.shown && !still(post.row, 'shown')) && { changed: true }),
        };
        room -= JSON.stringify(job).length + 1;
        if (room < 0) break;
        file.next = next;
        posts.forEach((post, i) => Object.assign(post.row, { ref: refs[i], shown: post.row.self }));
        jobs.push(job);
      }
      toShow += unseen.length - jobs.length;
      if (unseen.length && !jobs.length) continue;
      from.told = left.join();
      room -= JSON.stringify(left).length;
      lists.push({ list: key, employer: from.employer, open: new Set(from.titles.map(([id]) => id)).size, ...(elsewhere && { elsewhere }), ...(left.length && { hidden: left }), ...(jobs.length && { jobs }) });
    }
    const gone = postings.filter(({ key, id }) => fresh.lists[key] && !fresh.lists[key].titles.some(([one, , , slug]) => one === id || slug === id)).length;
    const offline = tried > 0 && addresses.length === tried;
    return {
      ok: true, lists, ...(toShow && { toShow }), ...(onYourList && { onYourList }), ...(nothingNew && { nothingNew }), ...(gone && { closed: gone }), ...(unknown.length && { unknown }), ...(unread.length && { unread }), ...(later.length && { later }),
      ...(offline && { offline: true, addresses }),
    };
  });
}

function postings({ refs }, { root, run, known, now }) {
  if (!strings(refs) || !refs.length || refs.length > MOST_POSTINGS) return refuse(`\`refs\` is a list of up to ${MOST_POSTINGS} of the \`ref\` that \`read\` gave.`);
  return changeLists(root, run, (file) => {
    const fresh = freshOf(file, now);
    const lines = linesOf(fresh, known);
    const jobs = [];
    const missing = [];
    const next = [];
    const seen = new Set();
    let room = ROOM;
    for (const ref of refs) {
      const { row, from, key } = byRef(fresh, ref) ?? {};
      if (!row || row.gone) {
        missing.push(row ? `${row.ref} (closed)` : ref);
        continue;
      }
      if (seen.has(row)) continue;
      // Read once for all its places.
      const posts = (lineOf(lines, row)?.posts ?? [{ row, places: row.places }]).filter((post) => post.row.ref);
      const job = {
        ref: row.ref, ...(from.unnamed ? { listName: key.slice(key.indexOf('/') + 1) } : { employer: from.employer }), title: row.title,
        place: placesOf([...new Set([...posts.find((post) => post.row === row)?.places ?? [], ...row.places])], row.way) || undefined, also: alsoIn(posts.filter((post) => post.row !== row)),
        type: row.type || undefined, pay: payText(row.pay), posted: row.posted || undefined, text: row.text.slice(0, MOST_TEXT),
        ...(row.text.length > MOST_TEXT && { cut: `the rest is at ${row.url}` }), ...(!row.text && { cut: `the list has no text: read ${row.url}` }), ...(row.left && { left: `${row.left} lines that most of its postings share` }),
      };
      room -= JSON.stringify(job).length;
      if (room < 0 && jobs.length) {
        next.push(row.ref);
        continue;
      }
      for (const post of [{ row }, ...posts]) {
        seen.add(post.row);
        Object.assign(post.row, { shown: post.row.self, read: post.row.self });
      }
      jobs.push(job);
    }
    return { ok: true, jobs, ...(next.length && { next }), ...(missing.length && { missing, reason: 'The missing ones are closed, or were not shown in this run in the last hours. `open` says which there are.' }) };
  });
}

// What was shown and not decided yet, for whoever no longer has it.
function open(_, { root, run, known, now }) {
  const lines = linesOf(readSaved(root, run, now), known);
  const jobs = undecided(lines).map((line) => {
    const row = firstOf(line);
    const { places } = line.posts.find((post) => post.row === row);
    return { ref: row.ref, employer: line.from.employer, title: row.title.slice(0, 100), place: placesOf(places, row.way).slice(0, 200) || undefined, also: alsoIn(line.posts.filter((post) => post.row !== row && post.row.ref)), pay: payText(row.pay), ...(isRead(row) && { read: true }) };
  });
  let room = ROOM;
  const shown = jobs.filter((job) => { room -= JSON.stringify(job).length + 1; return room > 0; });
  const toShow = notShown(lines).length;
  return { ok: true, jobs: shown, ...(jobs.length > shown.length && { more: jobs.length - shown.length }), ...(toShow && { toShow }) };
}

// The Sheet's word on each address, as of the last read of it (handin.mjs).
export const knownOf = (search) => new Map((search?.known ?? []).map(([url, at, whole]) => [url, { at, whole }]));

const STEPS = { read, postings, open };
export async function lists(step, input, { session, root = input?.root, now = new Date().toISOString(), ...options } = {}) {
  const copyFault = copyFolderFault({ root, project: input?.project, binding: input?.binding });
  if (copyFault) return refuse(copyFault);
  if (!Object.hasOwn(STEPS, step ?? '')) return refuse(`Unknown step. Use one of: ${Object.keys(STEPS).join(', ')}.`);
  if (!input || typeof input !== 'object') return refuse('The input is not JSON.');
  const resolved = resolveLockRoot(root);
  if (!resolved.ok) {
    if (['LOCK_LINKED', 'LOCK_UNWRITABLE'].includes(resolved.code)) return refuse(resolved.reason);
    if (resolved.code === 'PROJECT_LINKED') return refuse('This is not a Tapjob project folder: the folder .tapjob is a link or holds one, so nothing was read or written.');
    return refuse('This is not a Tapjob project folder. Give its full path as `root`.');
  }
  const project = resolved.project;
  const search = searchOf(project, session);
  if (!search || search.over) return refuse('No search is under way in this folder. Run `find.mjs` `check` and `lock` first: what is read here belongs to that run.');
  return STEPS[step](input, { root: project, run: search.run, known: knownOf(search), now, ...options });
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
