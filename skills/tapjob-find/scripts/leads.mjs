// The rules for one lead and for one search. Everything here is pure, and
// anything missing or unclear is treated as unknown, never as a pass.
import { employerKey } from '../../shared/lib/employers.mjs';
import { isTime } from '../../shared/lib/values.mjs';

const ALERT_DOMAINS = ['linkedin.com', 'indeed.com'];
// Boards and aggregators are leads, never the employer's own destination.
const BOARD_HOSTS = ['linkedin.com', 'indeed.com', 'glassdoor.com', 'ziprecruiter.com', 'monster.com', 'simplyhired.com', 'news.ycombinator.com'];
const THREAD_AGE = 35 * 24 * 60 * 60 * 1000;
const PERIODS = ['year', 'month', 'week', 'day', 'hour'];
const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));
export const isCurrency = (v) => typeof v === 'string' && CURRENCIES.has(v);
export const FITS = ['strong', 'fair', 'stretch'];
export const WIDTHS = ['everything', 'mustHaves', 'best'];
export const SOURCE_KINDS = ['alert', 'thread', 'careers', 'board'];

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

// Pay by another period than the floor is compared as this many of it in a year: 40 hours
// and five days a week, for 52 weeks.
const A_YEAR = { year: 1, '6 months': 2, '3 months': 4, month: 12, 'half month': 24, '2 weeks': 26, week: 52, day: 260, hour: 2080 };
// A posting may pay by more periods than a floor is given in.
export const PAY_PERIODS = Object.keys(A_YEAR);
// What a week of work is counted in, by how the pay is given, and how many make a full one.
const WEEK_OF = { hour: ['hours', 40], day: ['days', 5] };
const amount = (n) => Math.round(n).toLocaleString('en-US');
export const aPeriod = (period) => (!period ? '' : period === 'hour' ? 'an hour' : /^\d/.test(period) ? `every ${period}` : `a ${period}`);
export const HOURS = ['full', 'part'];
export const BASES = ['base', 'total'];

// What the posted pay means for the floor: `below`, `unclear`, for the person to say, or
// neither. Only comparable pay can rule a job out: the same currency, and a posted top
// figure under the floor on the same basis. A posted total also counts against any basis,
// since base pay is no higher, and so does pay on an unsaid basis against a floor for base
// pay: it is base pay, or a total that is under the floor too. No pay at all is kept, and
// noted. Pay that is there and cannot be held against the floor is `unclear`, and so is a
// lowest figure under the floor without a highest, a highest without a lowest, and a total
// against a floor for base pay. Pay by the hour needs to know how many hours a week: `hours`
// is `full`, `part` or their number. Pay by the day needs `days`, unless one or seven a week
// come to the same.
export function payAgainst(pay, floor) {
  const [min, max] = [pay?.min, pay?.max].map((n) => (Number.isFinite(n) ? n : undefined));
  if (!floor || (min === undefined && max === undefined)) return {};
  const [per, by] = [pay.period, floor.period].map((v) => String(v ?? '').toLowerCase());
  const figures = max === undefined ? `from ${min}` : min === undefined ? `up to ${max}` : min === max ? `${max}` : `${min}-${max}`;
  const posted = [figures, pay.currency, aPeriod(per)].filter(Boolean).join(' ');
  const unclear = (why) => ({ unclear: true, said: `${posted}, ${why}` });
  if (!same(pay.currency, floor.currency)) return unclear(pay.currency ? `and your floor is in ${floor.currency}` : 'in no named currency');
  if (!Object.hasOwn(A_YEAR, per) || !Object.hasOwn(A_YEAR, by)) return unclear('for no known period');
  const [unit, full] = WEEK_OF[per] ?? [];
  const worked = pay[unit];
  const week = Number.isFinite(worked) ? worked : full;
  const inYear = (n) => n * (per === by ? 1 : (A_YEAR[per] / A_YEAR[by]) * (unit ? week / full : 1));
  const [low, high] = [min, max].map((n) => (n === undefined ? undefined : inYear(n)));
  const yearly = (n) => amount(n * A_YEAR[by]);
  const about = high === undefined ? `from ${yearly(low)}` : low === undefined || low === high ? yearly(high) : `${yearly(low)}-${yearly(high)}`;
  const said = per === by && !unit ? posted : `${posted}, about ${about} a year${unit ? ` at ${week} ${unit} for 52 weeks` : ''}`;
  // By the same hour or day it does not matter how many there are.
  const known = !unit || per === by || Number.isFinite(worked) || (per === 'hour' && worked === 'full');
  const [fewest, most] = known || per === 'hour' ? [1, 1] : [1 / full, 7 / full];
  if (high !== undefined && high * most < floor.amount) return known || per === 'day' ? comparable({ below: true, said }) : { unclear: true, said };
  if (!known && (per === 'hour' || !(low * fewest >= floor.amount))) return { unclear: true, said: `${said}, and ${worked === 'part' ? 'it is part-time' : `it does not say how many ${unit}${per === 'day' ? ' a week' : ''}`}` };
  if (low === undefined) return { unclear: true, said: `${said}, with no lowest figure` };
  if (high === undefined && low < floor.amount) return { unclear: true, said: `${said}, with no highest figure` };
  if (same(pay.basis, 'total') && same(floor.basis, 'base')) return { unclear: true, said: `${said}, total pay, and your floor is for base pay` };
  return { starts: low < floor.amount, said };
  // Base pay under a floor for everything together may still reach it.
  function comparable(out) {
    return same(pay.basis, 'total') || same(pay.basis, floor.basis) || (!pay.basis && (!floor.basis || same(floor.basis, 'base'))) ? out : { unclear: true, said: `${said}, ${pay.basis ? `${pay.basis} pay` : 'not saying what it covers'}, and your floor ${floor.basis ? `is for ${floor.basis} pay` : 'does not say what it covers'}` };
  }
}
export const belowFloor = (pay, floor) => payAgainst(pay, floor).below === true;

const texts = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && /[\p{L}\p{N}]/u.test(x));

// The search settings setup wrote to Profile. See ../../shared/records.md.
export function readCriteria(search) {
  const { titles, locations, payFloor, skipEmployers, skipKinds } = search ?? {};
  const floor = payFloor === null || (Number.isFinite(payFloor?.amount) && payFloor.amount > 0
    && typeof payFloor.currency === 'string' && payFloor.currency !== '' && PERIODS.includes(payFloor.period));
  if (!texts(titles) || !titles.length || !texts(locations) || !locations.length || !floor || !texts(skipEmployers)) {
    return { ok: false, reason: 'Your search settings are incomplete. They need titles, locations, a pay floor or none, and employers to skip or none.' };
  }
  if (skipKinds != null && (!Array.isArray(skipKinds) || skipKinds.some((kind) => typeof kind !== 'string' || !kind.trim()))) {
    return { ok: false, reason: 'Your kinds of work to skip need to be a list of names.' };
  }
  return { ok: true, criteria: { titles, locations, payFloor, skipEmployers, ...(skipKinds?.length && { skipKinds }) } };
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
      found: entries.filter((e) => e.pass === pass).reduce((n, e) => n + e.yield + (e.held ?? 0), 0),
      blocked: sources.filter((_, i) => rows[i] && !rows[i].complete),
    };
  });
  const result = (status) => ({ status, blocked: passes.at(-1)?.blocked ?? [] });
  if (sources.length && sources.every((source) => ended(source))) return result('done');
  const lastTwo = passes.slice(-2);
  if (lastTwo.length === 2 && lastTwo.every((p) => p.completed && !p.found)) return result('done');
  const last = passes.at(-1);
  // One that still found jobs is not stuck.
  if (last?.recorded && last.blocked.length === sources.length && !last.found) return result('partial');
  if (lastTwo.length === 2 && lastTwo.every((p) => p.recorded && !p.found && p.blocked.length)) return result('partial');
  return result('continue');
}

// entries: {pass, source, yield, held?, complete, exhausted?}. `held` are the jobs
// a pass found first and that are still to be looked up. A pass counts only when
// every planned source finished it, so a blocked or unrecorded source is never
// empty. A source that ended and could not be read later is open again: when all
// others are finished, the search is partial.
export function progress(entries, sources) {
  const reopened = sources.filter((source) => entries.some((e) => e.source === source && e.exhausted) && lastOf(entries, source).complete !== true);
  const without = entries.filter((e) => e.complete || !reopened.includes(e.source));
  if (reopened.length && judge(without, sources).status === 'done') return { status: 'partial', blocked: reopened };
  return judge(entries, sources);
}

// What can be read to its very end: the alert mail, one hiring thread, one
// employer's own list, or a small board that is one page, whose postings may be read at
// the employers. A web search and a job site are not among them: they can always be asked
// something else. The names of the first two sources are fixed, so that no other source
// passes for them.
const ENDS = { alertMail: ['alert'], thread: ['thread'], list: ['careers', 'board'], page: ['careers', 'board'] };
const NAMED = { alertMail: 'alerts', thread: 'thread' };
const ENGINES = /(^|\.)(google|bing|yahoo|duckduckgo|ecosia|kagi|startpage|brave|baidu|yandex)\.[a-z.]+$/;
const JOB_SITES = /(^|\.)(linkedin|indeed|glassdoor|ziprecruiter|monster|simplyhired|careerbuilder|dice|wellfound|builtin|jooble|adzuna|stepstone|seek|reed|talent|jobs)\.(?:[a-z]+|(?:com?|ac|org)\.[a-z]{2})$/;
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
  // A page with a search in its address shows what was asked for, not all there is.
  if (exhausted === 'page') return page.search || /search/i.test(page.pathname) ? 'needs the address of the whole board as its `query`, without a search in it' : null;
  const key = /[\p{L}\p{N}]/u.test(String(employer ?? '')) ? employerKey(employer) : null;
  return key && leads.every((lead) => lead.employer && employerKey(lead.employer) === key) ? null : 'needs the one `employer` whose list it is, and only leads of that employer';
}

// When a search stops with more left to search: enough jobs are ready to
// approve, or it ran long enough. Both are for one run. The widest search has no number of
// its own: it goes on for as long as it finds something.
export const ENOUGH = 25;
export const MINUTES = 30;
export const enoughFor = (width) => (width === 'everything' ? Infinity : ENOUGH);

// entries also hold `ready`, the jobs each pass made ready, `gaps` and `cursor`.
// left: what was not searched to an end, and why.
export function ending(entries, sources, { enough = ENOUGH, started, now }) {
  const base = progress(entries, sources);
  const ready = entries.reduce((n, e) => n + (e.ready ?? 0), 0);
  const long = Date.parse(now) - Date.parse(started) >= MINUTES * 60000;
  const status = base.status !== 'continue' ? base.status : ready >= enough ? 'enough' : long ? 'time' : 'continue';
  const left = sources.flatMap((source) => {
    // A pass that left the source out says nothing about it.
    const last = lastOf(entries.filter((e) => !e.skipped), source);
    const early = ['enough', 'time'].includes(status) || lastOf(entries, source)?.skipped;
    const why = !last ? 'not searched yet' : !last.complete ? (last.gaps ?? []).join('; ') || 'not finished'
      : last.exhausted || !early ? '' : last.cursor ? 'has more pages' : 'can be searched more broadly';
    return why ? [{ source, why }] : [];
  });
  return { ...base, status, ready, left };
}

// What every posting is read for by name. `ask` is the question for the person,
// `general` whether their answer is about them and not about the job.
export const REQUIREMENTS = {
  languages: { ask: (what) => `Do you speak ${what}?`, general: true },
  licences: { ask: (what) => `Do you hold ${what}?`, general: true },
  degree: { ask: (what) => `Do you have ${what}?`, general: true },
  level: { ask: (what) => `Does this level suit you: ${what}?`, general: false },
  years: { ask: (what) => `Do you have ${what}?`, general: true },
  travel: { ask: (what) => `Does this travel suit you: ${what}?`, general: false },
};
export const STATUSES = ['met', 'unmet', 'unknown'];
const MET = ['yes', 'no', 'unknown'];
export const TOPICS = ['workAuthorization', 'noSponsorship'];
const words = (allowed) => allowed.map((word) => `\`${word}\``).join(', ');
const has = (v) => typeof v === 'string' && /[\p{L}\p{N}]/u.test(v);

// What is wrong in the pay as it was given. What cannot be compared would pass the floor.
export function payFaults(pay) {
  if ([undefined, null, 'none'].includes(pay)) return [];
  if (typeof pay !== 'object' || Array.isArray(pay)) return ['`pay` is `none`, or `{"min", "max", "currency", "period", "hours", "days", "basis"}`'];
  const faults = [];
  const { min, max, currency, period, basis, hours, days } = pay;
  const given = [min, max].filter((n) => ![undefined, null].includes(n));
  if (given.some((n) => !Number.isFinite(n) || n <= 0)) faults.push('`min` and `max` are plain numbers, such as `52000`');
  else if (given.length === 2 && min > max) faults.push('`min` is above `max`');
  if ((given.length || ![undefined, null, ''].includes(currency)) && !isCurrency(currency)) faults.push(`\`currency\` is a code of three letters such as \`USD\`, not \`${currency ?? ''}\``);
  if ((given.length || ![undefined, null, ''].includes(period)) && !PAY_PERIODS.includes(period)) faults.push(`\`period\` takes only ${words(PAY_PERIODS)}, not \`${period ?? ''}\``);
  if (![undefined, null, '', ...BASES].includes(basis)) faults.push(`\`basis\` takes only ${words(BASES)}, not \`${basis}\`. Leave it out when the posting does not say`);
  if (hours !== undefined && !HOURS.includes(hours) && !(Number.isFinite(hours) && hours > 0 && hours <= 80)) faults.push(`\`hours\` takes ${words(HOURS)} or the number of hours a week. Leave it out when the posting does not say`);
  if (days !== undefined && !(Number.isFinite(days) && days > 0 && days <= 7)) faults.push('`days` is the number of days a week, for pay by the day. Leave it out when the posting does not say');
  return faults.map((fault) => `\`pay\`: ${fault}`);
}

// Every word in a lead that the script does not know. Taken as unknown, it would be asked again.
export function wordFaults(lead) {
  const faults = [];
  const takes = (field, allowed, value) => { if (value !== undefined && !allowed.includes(value)) faults.push(`${field} takes only ${words(allowed)}, not \`${value}\``); };
  for (const item of Array.isArray(lead?.eligibility) ? lead.eligibility : []) {
    takes('`eligibility`: `status`', STATUSES, item?.status);
    takes('`eligibility`: `topic`', TOPICS, item?.topic);
  }
  for (const item of Array.isArray(lead?.mustHaves) ? lead.mustHaves : []) takes('`mustHaves`: `met`', MET, item?.met);
  for (const [name, value] of Object.entries(lead?.requirements ?? {})) {
    if (value === undefined || value === 'none') continue;
    if (name === 'rest') {
      if (value !== 'unread') faults.push('`requirements`: `rest` takes only `none`, when the posting asks for nothing of the kind besides what is given, or `unread`, when it could not be read to its end');
    }
    else if (name === 'staffing') {
      if (!has(value)) faults.push('`requirements`: `staffing` takes `none` or what kind of copy it is');
    } else if (!Object.hasOwn(REQUIREMENTS, name)) faults.push(`\`requirements\` takes only ${words([...Object.keys(REQUIREMENTS), 'staffing'])}, not \`${name}\``);
    else {
      for (const item of [value].flat()) {
        if (!has(item?.asks)) faults.push(`\`requirements\`: \`${name}\` takes \`none\`, or what the posting asks for in \`asks\` with a \`status\``);
        else takes(`\`requirements\`: \`${name}\`: \`status\``, STATUSES, item.status);
        // Setup answers nothing about a language or a licence.
        if (item?.topic !== undefined) faults.push(`\`requirements\`: \`${name}\` takes no \`topic\`. It belongs to \`eligibility\``);
        if (item?.hard !== undefined) {
          if (name !== 'degree') faults.push(`\`requirements\`: \`${name}\` takes no \`hard\`. Only \`degree\` does`);
          else if (typeof item.hard !== 'boolean') faults.push('`requirements`: `degree`: `hard` is `true` or `false` when given');
        }
      }
    }
  }
  const looked = lead?.lookedUp;
  if (looked !== undefined && !has(looked?.unread) && !webUrl(looked?.list)) faults.push('`lookedUp` is `{"list": "<the address of the employer’s own list that was read>"}` when the job is not on it, or `{"unread": "<why>"}` when that list could not be found or read');
  return [...new Set(faults)];
}

// Which of them a reading left out. `"rest": "none"` says that all others were looked for,
// and `"rest": "unread"` that the posting could not be read to its end.
export const isCut = (lead) => lead.requirements?.rest === 'unread';
export const unread = (lead) => [...Object.keys(REQUIREMENTS), 'staffing'].filter((name) => {
  const value = lead.requirements?.[name] ?? (['none', 'unread'].includes(lead.requirements?.rest) ? 'none' : undefined);
  return value === undefined || (Array.isArray(value) && !value.length);
});

// What the posting asks of the person, as questions with a status.
export const asked = (lead) => Object.entries(REQUIREMENTS).flatMap(([name, { ask, general }]) => {
  const value = lead.requirements?.[name];
  return value === undefined || value === 'none' ? [] : [value].flat().map(({ asks, status, hard }) => ({ name, question: ask(asks.trim()), status, general, asks: asks.trim(), ...(hard === true && { hard: true }) }));
});

// A posting this old often stays up after the job is filled.
const OLD_DAYS = 60;
export const isOld = (postedAt, now) => Date.parse(now) - Date.parse(postedAt) > OLD_DAYS * 86400000;
