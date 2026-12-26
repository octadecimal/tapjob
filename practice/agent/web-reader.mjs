// The one process of a live search with a way to the internet of its own. For each page
// the agent wants it asks the site's robots rules, waits its turn, reads the page once
// itself, without cookies, and gives it to the guard (web.mjs) to be kept. It only ever
// sends GET, and says who it is. One line of JSON in, one out.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIPv4 } from 'node:net';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';
import { addressFault, isList, robotsOf, robotsSay, siteOf, turnedAway } from './web-rules.mjs';

// Claude Code's own reader, whose rules hold as well, and this one.
export const AGENTS = ['Claude-User', 'TapjobPractice'];
const NAME = 'Mozilla/5.0 (compatible; TapjobPractice/1.0; reads public pages one at a time)';
const GAP = 5000;
// A list made for programs.
const LIST_GAP = 2000;
const LONGEST = 60000;
const KEPT = 15 * 60000;
const HOPS = 5;
// So many lists of a site in a row that cannot be read, and the site itself is closed.
const MOST_FAILED = 3;

// get(url) → { status, headers, body }. Everything else is decided here.
export function createReader({ get, gap = GAP, now = Date.now, sleep = (ms) => new Promise((done) => setTimeout(done, ms)) }) {
  const robots = new Map();
  const closed = new Map();
  const failing = new Map();
  const kept = new Map();
  const queues = new Map();
  const last = new Map();
  const no = (refused, why) => ({ refused, why });

  // A site without the file has no rules. One that will not say is left alone. For a list
  // that its maker's documentation offers without a key (`isList`), any answer in the 400s
  // but 429 means that there is no file, as RFC 9309 has it.
  function rulesOf(origin, list = false) {
    const key = `${origin}${list ? ' list' : ''}`;
    if (!robots.has(key)) {
      robots.set(key, (async () => {
        let url = `${origin}/robots.txt`;
        for (let i = 0; i < HOPS; i += 1) {
          const { status, headers, body } = await get(url);
          if (status >= 300 && status < 400 && headers.location) {
            url = new URL(headers.location, url).href;
            // A redirect to a page is no such file.
            if (addressFault(url)) return [];
          } else if (status === 200) return /^\s*<(!doctype|html)/i.test(body) ? [] : robotsOf(body);
          else return status >= 500 || (list ? [429] : [401, 403, 429]).includes(status) ? null : [];
        }
        return null;
      })().catch(() => null));
    }
    return robots.get(key);
  }

  async function take(address) {
    let url = new URL(address);
    url.protocol = 'https:';
    url.hash = '';
    for (let i = 0; i < HOPS; i += 1) {
      const fault = addressFault(url.href);
      if (fault) return no('address', i ? `the page leads to another where ${fault}` : fault);
      if (closed.has(url.host)) return { ...no('site', `the site turned a reader away: ${closed.get(url.host)}`), again: true };
      const rules = await rulesOf(url.origin);
      if (!rules) return no('robots', 'the site does not say what a reader may have');
      const said = AGENTS.map((agent) => robotsSay(rules, agent, url.pathname + url.search));
      if (said.some(({ allowed }) => !allowed)) return no('robots', 'the site’s robots rules keep readers out of that address');
      const wait = Math.max(gap, ...said.map(({ delay }) => delay * 1000));
      if (wait > LONGEST) return no('robots', 'the site asks for longer waits than this search can make');
      const site = siteOf(url.host);
      await sleep(Math.max(0, (last.get(site) ?? -Infinity) + wait - now()));
      const { status, headers, body } = await get(url.href);
      last.set(site, now());
      const away = turnedAway(status, body);
      if (away) {
        closed.set(url.host, away);
        return no('site', `the site turned a reader away: ${away}`);
      }
      if (status < 300 || status >= 400 || !headers.location) return { status, url: url.href, type: String(headers['content-type'] ?? ''), body };
      const next = new URL(headers.location, url);
      next.protocol = 'https:';
      // Claude Code does not follow a page to another host by itself.
      if (next.host.replace(/^www\./, '') !== url.host.replace(/^www\./, '')) return { status, url: url.href, movedTo: next.href, type: '', body: '' };
      url = next;
    }
    return no('address', 'the page leads on without end');
  }

  // One list, or a site's robots rules, for a script of the skills. It gets what the site
  // said, a redirect too, and asks again for where that leads.
  async function takeList(address) {
    if (!isList(address)) return no('address', 'that is not one of the documented lists');
    const url = new URL(address);
    if (closed.has(url.host)) return { ...no('site', `the site turned a reader away: ${closed.get(url.host)}`), again: true };
    const robotsFile = url.pathname === '/robots.txt';
    let wait = LIST_GAP;
    if (!robotsFile) {
      const rules = await rulesOf(url.origin, true);
      if (!rules) return no('robots', 'the site does not say what a reader may have');
      const { allowed, delay } = robotsSay(rules, AGENTS[1], url.pathname + url.search);
      if (!allowed) return no('robots', 'the site’s robots rules keep readers out of that address');
      wait = Math.max(wait, delay * 1000);
      if (wait > LONGEST) return no('robots', 'the site asks for longer waits than this search can make');
    }
    const site = siteOf(url.host);
    await sleep(Math.max(0, (last.get(site) ?? -Infinity) + wait - now()));
    // One employer whose list is shut or slow says nothing of the others there. A site that
    // asks for a rest, or that failed for several in a row, is left alone.
    const failed = (why, atOnce) => {
      failing.set(url.host, (failing.get(url.host) ?? 0) + 1);
      if (atOnce || failing.get(url.host) >= MOST_FAILED) closed.set(url.host, why);
    };
    const answer = await get(url.href).catch((error) => {
      failed('it could not be reached');
      throw error;
    }).finally(() => last.set(site, now()));
    const { status, headers, body } = answer;
    if (!robotsFile && ([401, 403, 407, 429, 451].includes(status) || status >= 500)) failed(`it answered ${status}`, status === 429);
    else if (!robotsFile) failing.delete(url.host);
    return { status, url: url.href, type: String(headers['content-type'] ?? ''), body, ...(headers.location && { location: headers.location }) };
  }

  // One page of a site at a time, in the order they were asked for.
  return function read(address, { list = false } = {}) {
    const key = address.replace(/#.*$/, '');
    const before = !list && kept.get(key);
    if (before && now() - before.at < KEPT) return before.page;
    let site;
    try { site = siteOf(new URL(address).host); } catch { return Promise.resolve(no('address', 'that is not an address')); }
    const page = (queues.get(site) ?? Promise.resolve()).then(() => (list ? takeList(address) : take(address))).catch((error) => {
      if (!list) kept.delete(key);
      return no('failed', `the page could not be read (${error.code ?? error.message})`);
    });
    queues.set(site, page);
    if (!list) kept.set(key, { at: now(), page });
    return page;
  };
}

// ---- The network ----

const PRIVATE = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) PRIVATE.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]]) PRIVATE.addSubnet(net, bits, 'ipv6');
export const isPublic = (address) => {
  const [, mapped] = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address) ?? [];
  const one = mapped ?? address;
  return !/^::ffff:/i.test(one) && !PRIVATE.check(one, isIPv4(one) ? 'ipv4' : 'ipv6');
};
// A name that leads to this machine or its network is as good as no name.
export const lookupPublic = (look) => (host, options, done) => look(host, { ...options, all: true }, (error, found = []) => {
  if (error) return done(error);
  if (!found.length || !found.every(({ address }) => isPublic(address))) return done(Object.assign(new Error('That is no public website.'), { code: 'NOT_PUBLIC' }));
  return options?.all ? done(null, found) : done(null, found[0].address, found[0].family);
});
const BIGGEST = 12_000_000;
const open = { gzip: gunzipSync, 'x-gzip': gunzipSync, br: brotliDecompressSync, deflate: inflateSync };
const get = (address) => new Promise((done, failed) => {
  const url = new URL(address);
  const request = (url.protocol === 'http:' ? http : https).get(url, {
    lookup: lookupPublic(dns.lookup), timeout: 25000, agent: false,
    headers: { 'user-agent': NAME, accept: 'text/html,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5', 'accept-language': 'en-US,en;q=0.8', 'accept-encoding': 'gzip, br' },
  }, (response) => {
    const parts = [];
    let size = 0;
    response.on('data', (part) => {
      size += part.length;
      if (size > BIGGEST) request.destroy(new Error('the page is too large'));
      else parts.push(part);
    });
    response.on('error', failed);
    response.on('end', () => {
      try {
        const raw = Buffer.concat(parts);
        const body = (open[response.headers['content-encoding']]?.(raw, { maxOutputLength: BIGGEST * 4 }) ?? raw).toString('utf8');
        done({ status: response.statusCode, headers: response.headers, body });
      } catch (error) { failed(error); }
    });
  });
  request.on('timeout', () => request.destroy(new Error('it took too long')));
  request.on('error', failed);
});

// One message on one line. A page may hold a character that ends a line for whoever reads
// line by line, though not in JSON.
export const oneLine = (message) => JSON.stringify(message).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const read = createReader({ get });
  createInterface({ input: process.stdin }).on('line', async (line) => {
    const { id, url, list } = JSON.parse(line);
    process.stdout.write(`${oneLine({ id, page: await read(url, { list }) })}\n`);
  }).on('close', () => process.exit());
}
