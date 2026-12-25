// The rules for one lead and for one search. Everything here is pure, and
// anything missing or unclear is treated as unknown, never as a pass.
import { isTime } from '../../shared/lib/values.mjs';

const SUFFIXES = ['inc', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'gmbh', 'plc'];
const ALERT_DOMAINS = ['linkedin.com', 'indeed.com'];
// Boards and aggregators are leads, never the employer's own destination.
const BOARD_HOSTS = ['linkedin.com', 'indeed.com', 'glassdoor.com', 'ziprecruiter.com', 'monster.com', 'simplyhired.com', 'news.ycombinator.com'];
const THREAD_AGE = 35 * 24 * 60 * 60 * 1000;
const PERIODS = ['year', 'month', 'week', 'day', 'hour'];
export const FITS = ['strong', 'fair', 'stretch'];
export const WIDTHS = ['everything', 'mustHaves', 'best'];
export const SOURCE_KINDS = ['alert', 'thread', 'careers', 'board'];

export function employerKey(name) {
  const words = String(name ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/&/g, ' and ').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.length > 1 && words[0] === 'the') words.shift();
  while (words.length > 1 && SUFFIXES.includes(words.at(-1))) words.pop();
  if (!words.length) throw new Error('An employer needs a name.');
  return words.join('-');
}

const under = (host, domain) => host === domain || host.endsWith(`.${domain}`);

// Exactly one address: a second one, even in the display name, refuses it.
export function alertSender(from) {
  const text = String(from ?? '').trim();
  const address = /[<>]/.test(text) ? /^[^<>@]*<([^<>]*)>$/.exec(text)?.[1] : text;
  const domain = /^[^\s@<>",;]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i.exec(address ?? '')?.[1]?.toLowerCase();
  return Boolean(domain) && ALERT_DOMAINS.some((d) => under(domain, d));
}

export const webUrl = (url) => (typeof url === 'string' && /^https?:\/\/[^\s]+$/i.test(url) ? url : '');

// The offline rehearsal serves its postings from this machine. Nothing else may.
const practiceHost = (protocol, hostname) => process.env.TAPJOB_PRACTICE === '1' && protocol === 'http:' && hostname === '127.0.0.1';

export function employerUrl(url) {
  try {
    const { protocol, hostname } = new URL(webUrl(url));
    return (protocol === 'https:' || practiceHost(protocol, hostname)) && !BOARD_HOSTS.some((d) => under(hostname.toLowerCase(), d));
  } catch {
    return false;
  }
}

export function currentThread(thread, now) {
  if (thread?.verified !== true || !thread.author || !isTime(thread.postedAt)) return false;
  const age = Date.parse(now) - Date.parse(thread.postedAt);
  return age >= 0 && age <= THREAD_AGE;
}

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a !== '' && a.toLowerCase() === b.toLowerCase();

// Only comparable pay can rule a job out: same currency and period, and a
// posted top figure under the floor on the same basis. A posted total also
// counts against any basis, since base pay is no higher. Unknown pay is kept.
export function belowFloor(pay, floor) {
  if (!floor || !Number.isFinite(pay?.max)) return false;
  return same(pay.currency, floor.currency) && same(pay.period, floor.period)
    && (same(pay.basis, 'total') || same(pay.basis, floor.basis) || (!pay.basis && !floor.basis)) && pay.max < floor.amount;
}

const texts = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && /[\p{L}\p{N}]/u.test(x));

// The search settings setup wrote to Profile. See ../../shared/records.md.
export function readCriteria(search) {
  const { titles, locations, payFloor, skipEmployers } = search ?? {};
  const floor = payFloor === null || (Number.isFinite(payFloor?.amount) && payFloor.amount > 0
    && typeof payFloor.currency === 'string' && payFloor.currency !== '' && PERIODS.includes(payFloor.period));
  if (!texts(titles) || !titles.length || !texts(locations) || !locations.length || !floor || !texts(skipEmployers)) {
    return { ok: false, reason: 'Your search settings are incomplete. They need titles, locations, a pay floor or none, and employers to skip or none.' };
  }
  return { ok: true, criteria: { titles, locations, payFloor, skipEmployers } };
}

// The latest pass over a source, before a given one.
export const lastOf = (entries, source, before = Infinity) => entries.filter((e) => e.source === source && e.pass < before)
  .reduce((last, e) => (last && last.pass > e.pass ? last : e), undefined);

function judge(entries, sources) {
  // Read to its very end, a source has nothing for later passes.
  const ended = (source, pass) => {
    const last = lastOf(entries, source, pass);
    return Boolean(last?.exhausted && last.complete);
  };
  const passes = [...new Set(entries.map((e) => e.pass))].sort((a, b) => a - b).map((pass) => {
    const rows = sources.map((source) => entries.find((e) => e.pass === pass && e.source === source) ?? (ended(source, pass) ? { complete: true } : undefined));
    return {
      recorded: rows.every(Boolean),
      completed: rows.length > 0 && rows.every((r) => r?.complete),
      found: entries.filter((e) => e.pass === pass).reduce((n, e) => n + e.yield, 0),
      blocked: sources.filter((_, i) => rows[i] && !rows[i].complete),
    };
  });
  const result = (status) => ({ status, blocked: passes.at(-1)?.blocked ?? [] });
  if (sources.length && sources.every((source) => ended(source))) return result('done');
  const lastTwo = passes.slice(-2);
  if (lastTwo.length === 2 && lastTwo.every((p) => p.completed && !p.found)) return result('done');
  const last = passes.at(-1);
  if (last?.recorded && last.blocked.length === sources.length) return result('partial');
  if (lastTwo.length === 2 && lastTwo.every((p) => p.recorded && !p.found && p.blocked.length)) return result('partial');
  return result('continue');
}

// entries: {pass, source, yield, complete, exhausted?}. A pass counts only when
// every planned source finished it, so a blocked or unrecorded source is never
// empty. A source that ended and could not be read later is open again: when all
// others are finished, the search is partial.
export function progress(entries, sources) {
  const reopened = sources.filter((source) => entries.some((e) => e.source === source && e.exhausted) && lastOf(entries, source).complete !== true);
  const without = entries.filter((e) => e.complete || !reopened.includes(e.source));
  if (reopened.length && judge(without, sources).status === 'done') return { status: 'partial', blocked: reopened };
  return judge(entries, sources);
}

// What can be read to its very end: the alert mail, one hiring thread, or one
// employer's own list. A web search and a job site are not among them: they can
// always be asked something else. The names of the first two sources are fixed,
// so that no other source passes for them.
const ENDS = { alertMail: ['alert'], thread: ['thread'], list: ['careers', 'board'] };
const NAMED = { alertMail: 'alerts', thread: 'thread' };
const ENGINES = /(^|\.)(google|bing|yahoo|duckduckgo|ecosia|kagi|startpage|brave|baidu|yandex)\.[a-z.]+$/;
const JOB_SITES = /(^|\.)(linkedin|indeed|glassdoor|ziprecruiter|monster|simplyhired|careerbuilder|dice|wellfound|builtin|jooble|adzuna|stepstone|seek|reed|talent|jobs)\.[a-z.]+$/;
export function endFault({ exhausted, source, query, cursor, complete, gaps, employer, thread }, leads, now) {
  if (!Object.hasOwn(ENDS, String(exhausted))) return `takes only ${Object.keys(ENDS).join(', ')}, and never a web search`;
  if (complete !== true || gaps.length) return 'needs `complete: true` and no `gaps`';
  if (cursor) return 'needs an empty `cursor`: with one, there is more to read';
  const name = Object.values(NAMED).includes(source) ? source : undefined;
  if (NAMED[exhausted] !== name) return `\`${exhausted}\` is not for the source ${source}. ${name ? 'It is only for what that name says' : 'The alert mail is named `alerts` and the hiring thread `thread`'}`;
  if (leads.some((lead) => !ENDS[exhausted].includes(lead.sourceKind))) return 'does not fit the kind of leads this source gave';
  const page = URL.canParse(query) ? new URL(query) : null;
  const web = Boolean(page) && /^https?:$/.test(page.protocol);
  if (exhausted === 'alertMail') return query && !web ? null : 'needs the mail search that was run as its `query`';
  const host = page?.hostname.toLowerCase() ?? '';
  if (!web || JOB_SITES.test(host) || (ENGINES.test(host) && /^\/$|search|^\/html/.test(page.pathname))) return 'needs the address of that one thread or of the employer’s own list as its `query`, never a search or a job site';
  if (exhausted === 'thread') {
    if (under(host, 'news.ycombinator.com') && !(page.pathname === '/item' && page.searchParams.get('id'))) return 'needs the address of the thread itself';
    return currentThread(thread, now) ? null : 'needs the `thread` it read: `author`, `postedAt` and `verified`, and not an old one';
  }
  if (!employerUrl(query)) return 'needs the employer’s own list as its `query`';
  const key = /[\p{L}\p{N}]/u.test(String(employer ?? '')) ? employerKey(employer) : null;
  return key && leads.every((lead) => lead.employer && employerKey(lead.employer) === key) ? null : 'needs the one `employer` whose list it is, and only leads of that employer';
}
