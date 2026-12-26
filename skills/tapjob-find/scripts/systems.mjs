// The hiring systems whose documentation offers every employer's open jobs as a
// public list for programs, without a key. Pure: an address in, rows out.
// Checked on December 25, 2026, with their documentation and robots rules:
// - Greenhouse: https://docs.greenhouse.io/job-board.html
// - Lever: https://github.com/lever/postings-api
// - Ashby: https://developers.ashbyhq.com/docs/public-job-posting-api
// - Workable: https://workable.readme.io/reference/jobs-1
// - Recruitee: https://docs.recruitee.com/reference/offers
// Left out: SmartRecruiters (its robots rules keep readers out of the list, and it asks
// for a key), and Rippling, Workday, BambooHR and others without such a list.
import { isCurrency } from './leads.mjs';

const string = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const list = (v) => (Array.isArray(v) ? v : []);
const joined = (...parts) => [...new Set(parts.flat().map(string).filter(Boolean))].join(', ');
const day = (v) => { const at = typeof v === 'number' ? v : Date.parse(string(v)); return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : ''; };
const number = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) || Number(v) <= 0 ? undefined : Number(v));
// What a system calls the time that its figures are for: number and unit, such as `1 YEAR`,
// `2 WEEKS` or `per-hour-wage`. '' when that is not known, since a guess may double the pay,
// and null when the figures are no regular pay.
const TIMES = { '1 year': 'year', '12 month': 'year', '6 month': '6 months', '3 month': '3 months', '1 month': 'month', '0.5 month': 'half month', '2 week': '2 weeks', '1 week': 'week', '1 day': 'day', '1 hour': 'hour' };
function periodOf(given) {
  const text = string(given).toLowerCase().replace(/[-_\s]+/g, ' ').replace(/^per /, '').replace(/ (salary|wage)$/, '');
  if (['one time', 'none'].includes(text)) return null;
  if (/^(bi ?week|fortnight)(ly)?$/.test(text)) return '2 weeks';
  if (/^semi ?month(ly)?$/.test(text)) return 'half month';
  const [, number = '1', unit] = /^(\d+(?:\.\d+)?)?\s*(year|month|week|day|hour|annum|annual)(?:s|ly)?$/.exec(text.replace('daily', 'day')) ?? [];
  return TIMES[`${Number(number)} ${unit?.replace(/annu.*/, 'year')}`] ?? '';
}
function payOf({ min, max, currency, period }) {
  const [low, high] = [number(min), number(max)];
  const [per, code] = [periodOf(period), string(currency).toUpperCase()];
  if ((low === undefined && high === undefined) || per === null) return null;
  return { ...(low !== undefined && { min: low }), ...(high !== undefined && { max: high }), currency: isCurrency(code) ? code : '', period: per };
}
const WAYS = [[/hybrid/i, 'hybrid'], [/remote/i, 'remote'], [/on.?site|office/i, 'on-site']];
const wayOf = (v) => WAYS.find(([pattern]) => pattern.test(string(v)))?.[1] ?? '';

// ---- Text ----

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', bull: '•', hellip: '…', pound: '£', euro: '€' };
const decode = (text) => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
  if (name[0] !== '#') return NAMED[name.toLowerCase()] ?? whole;
  const code = name[1].toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
});
// A posting's words, one line for each paragraph or point.
export function wordsOf(html) {
  const raw = String(html ?? '');
  const markup = /<\w/.test(raw) ? raw : decode(raw);
  return decode(markup.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '').replace(/<li\b[^>]*>/gi, '\n- ').replace(/<\/?(p|div|h[1-6]|ul|ol|li|br|tr|table|section|blockquote)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, ''))
    .split('\n').map((line) => line.replace(/[\s\u00a0\u200b]+/g, ' ').trim()).filter((line) => line && line !== '-').join('\n');
}

// ---- The systems ----

// `host` is where the list is, `at` its address, `rows` what it holds. `link` finds the
// name of the employer's list, and the posting, in an address a search gave.
const path = (url) => url.pathname.split('/').filter(Boolean).map((part) => { try { return decodeURIComponent(part); } catch { return part; } });
const lever = (region) => ({
  host: () => `api${region}.lever.co`, at: (name) => `https://api${region}.lever.co/v0/postings/${encodeURIComponent(name)}?mode=json`,
  page: (name, id) => `https://jobs${region}.lever.co/${encodeURIComponent(name)}/${id}`,
  link: (url) => (url.hostname === `jobs${region}.lever.co` ? path(url) : null),
  jobs: (body) => (Array.isArray(body) ? body : null),
  row: (job) => ({
    id: string(job.id), title: string(job.text), place: joined(job.categories?.location, list(job.categories?.allLocations), job.country), way: wayOf(job.workplaceType), type: string(job.categories?.commitment),
    pay: payOf({ ...job.salaryRange, period: job.salaryRange?.interval }), posted: day(job.createdAt), url: string(job.hostedUrl),
    text: () => [string(job.descriptionPlain) || wordsOf(job.description), ...list(job.lists).map((one) => `${string(one?.text)}\n${wordsOf(one?.content)}`), string(job.additionalPlain) || wordsOf(job.additional), string(job.salaryDescriptionPlain) || wordsOf(job.salaryDescription)].filter(Boolean).join('\n'),
  }),
});
export const SYSTEMS = {
  greenhouse: {
    host: () => 'boards-api.greenhouse.io', at: (name) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(name)}/jobs?content=true`,
    page: (name, id) => `https://job-boards.greenhouse.io/${encodeURIComponent(name)}/jobs/${id}`,
    link: (url) => {
      if (!/^(job-)?boards(\.eu)?\.greenhouse\.io$/.test(url.hostname)) return null;
      const [name, , id] = path(url);
      return name === 'embed' ? [url.searchParams.get('for') ?? '', url.searchParams.get('token') ?? ''] : [name, id];
    },
    jobs: (body) => (Array.isArray(body?.jobs) ? body.jobs : null),
    row: (job) => ({
      id: string(job.id), title: string(job.title), place: joined(job.location?.name), way: wayOf(job.location?.name), type: '', pay: null, posted: day(job.first_published), url: string(job.absolute_url), employer: string(job.company_name), text: () => wordsOf(job.content),
    }),
  },
  lever: lever(''),
  'lever-eu': lever('.eu'),
  ashby: {
    host: () => 'api.ashbyhq.com', at: (name) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(name)}?includeCompensation=true`,
    page: (name, id) => `https://jobs.ashbyhq.com/${encodeURIComponent(name)}/${id}`,
    link: (url) => (url.hostname === 'jobs.ashbyhq.com' ? path(url) : null),
    jobs: (body) => (Array.isArray(body?.jobs) ? body.jobs.filter((job) => job?.isListed !== false) : null),
    row: (job) => {
      const paid = list(job.compensation?.summaryComponents).filter((one) => /^salary$/i.test(string(one?.compensationType)));
      return {
        id: string(job.id), title: string(job.title), place: joined(job.location, list(job.secondaryLocations).map((one) => one?.location), job.address?.postalAddress?.addressCountry), way: wayOf(job.workplaceType) || (job.isRemote === true ? 'remote' : ''), type: string(job.employmentType),
        pay: paid.length === 1 ? payOf({ min: paid[0].minValue, max: paid[0].maxValue, currency: paid[0].currencyCode, period: paid[0].interval }) : null, posted: day(job.publishedAt), url: string(job.jobUrl),
        text: () => [string(job.descriptionPlain) || wordsOf(job.descriptionHtml), string(job.compensation?.compensationTierSummary) && `Pay: ${string(job.compensation.compensationTierSummary)}`].filter(Boolean).join('\n'),
      };
    },
  },
  workable: {
    host: () => 'www.workable.com', at: (name) => `https://www.workable.com/api/accounts/${encodeURIComponent(name)}?details=true`,
    // Where the documented address leads to.
    also: ['apply.workable.com'],
    page: (name, id) => `https://apply.workable.com/${encodeURIComponent(name)}/j/${id}/`,
    link: (url) => {
      const own = /^([a-z0-9-]+)\.workable\.com$/.exec(url.hostname)?.[1];
      const parts = path(url);
      const code = parts.findLast((part) => /^[A-Z0-9]{8,12}(\.md)?$/.test(part))?.replace(/\.md$/, '');
      if (own === 'apply') return parts[0] === 'j' || parts[0] === 'api' ? ['', code] : [parts[0], code];
      return own && !['www', 'jobs', 'help', 'resources', 'careers'].includes(own) ? [own, code] : null;
    },
    jobs: (body) => (Array.isArray(body?.jobs) ? body.jobs : null), employer: (body) => string(body?.name),
    row: (job) => ({
      id: string(job.shortcode), title: string(job.title), place: joined(job.city, job.state, job.country), way: wayOf(job.workplace_type) || (job.telecommuting === true ? 'remote' : ''), type: string(job.employment_type), pay: null, posted: day(job.published_on), url: string(job.shortlink) || string(job.url), text: () => wordsOf(job.description),
    }),
  },
  recruitee: {
    host: (name) => `${name}.recruitee.com`, at: (name) => `https://${name}.recruitee.com/api/offers/`,
    page: (name, id, job) => string(job?.careers_url) || `https://${name}.recruitee.com/`,
    link: (url) => {
      const own = /^([a-z0-9-]+)\.recruitee\.com$/.exec(url.hostname)?.[1];
      return own && !['www', 'api', 'docs', 'app', 'support'].includes(own) ? [own, path(url)[1]] : null;
    },
    jobs: (body) => (Array.isArray(body?.offers) ? body.offers.filter((job) => !job?.status || job.status === 'published') : null),
    row: (job) => ({
      id: string(job.id), slug: string(job.slug), title: string(job.title), place: joined(job.location, list(job.locations).map((one) => joined(one?.city, one?.state, one?.country))), way: job.remote === true ? 'remote' : job.hybrid === true ? 'hybrid' : job.on_site === true ? 'on-site' : '', type: string(job.employment_type_code).replace(/_/g, ' '),
      pay: payOf(job.salary ?? {}), posted: day(job.published_at ?? job.created_at), url: string(job.careers_url), employer: string(job.company_name), text: () => [wordsOf(job.description), wordsOf(job.requirements)].filter(Boolean).join('\n'),
    }),
  },
};
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._&'-]{0,99}$/u;
const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{0,62}$/;

// The list and the posting an address, or a name such as `greenhouse/acme/123`, stands
// for. null: it leads to none of these systems.
export function listOf(given) {
  const text = string(given);
  const fits = (system, name, id) => (Object.hasOwn(SYSTEMS, system) && NAME.test(name ?? '') && (system !== 'recruitee' || SUBDOMAIN.test(name)) ? { system, name, key: `${system}/${name}`, ...(id && { id: string(id) }) } : null);
  if (!/^https?:/i.test(text)) {
    const [system, name, ...id] = text.split('/');
    return fits(system, name, id.join('/'));
  }
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  for (const [system, { link }] of Object.entries(SYSTEMS)) {
    const found = link(url);
    if (found) return fits(system, found[0], found[1]);
  }
  return null;
}

// The rows of an answer, or null when it is no such list.
export function rowsOf(system, name, body) {
  const { jobs, row, page, employer } = SYSTEMS[system];
  const found = jobs(body);
  if (!found) return null;
  const rows = found.filter((job) => job && typeof job === 'object').map((job) => { const one = row(job); return { ...one, title: one.title.replace(/\s+/g, ' '), url: /^https:\/\//.test(one.url) ? one.url : page(name, one.id, job) }; }).filter((one) => one.id && one.title);
  return { employer: employer?.(body) || rows.find((one) => one.employer)?.employer || '', rows };
}

// What an employer calls itself, when its list has only a short name such as `acme-labs`:
// the way its postings write that same name most often, or nothing.
const letters = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
export function nameIn(short, texts) {
  const wanted = letters(short);
  const found = new Map();
  for (const text of texts.slice(0, 20)) {
    const words = text.slice(0, 6000).split(/\s+/).map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').replace(/['’]s$/, ''));
    for (let i = 0; i < words.length; i += 1) {
      for (let n = 1; n <= 4 && i + n <= words.length; n += 1) {
        const name = words.slice(i, i + n).join(' ');
        if (words[i] && words[i + n - 1] && letters(name) === wanted && name !== name.toLowerCase()) found.set(name, (found.get(name) ?? 0) + 1);
      }
    }
  }
  return [...found].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

// ---- What a posting says of its own ----

const KEPT = /authori[sz]|sponsor|visa|citizen|\breside|\blive\b|\bbased\b|\bmust\b|\brequire|\bstates?\b|locat|travel|shift|weekend|evening|overnight|night|holiday|on.?call|\bhours?\b|hourly|schedule|degree|diploma|\byears?\b|languag|fluen|bilingual|salary|\bpay\b|compensation|[$€£]\s?\d|background|clearance|licen[sc]e|certif|time ?zone|contract|temporary|part.?time|full.?time|agency|equipment|internet/i;
const LEGAL = /equal.{0,20}opportunity|discriminat|protected veteran|reasonable accommodation|privacy (policy|notice)/i;
// Without the lines that most of the employer's other postings have too, such as who
// they are. A line that may hold a condition stays.
export function ownWords(text, others) {
  const lines = text.split('\n');
  if (others.length < 3) return { text, left: 0 };
  const shared = (line) => others.filter((other) => other.has(line)).length > others.length / 2;
  const kept = lines.filter((line) => !shared(line) || (KEPT.test(line) && (!LEGAL.test(line) || /sponsor|authori[sz]ed to work/i.test(line))));
  return { text: kept.join('\n'), left: lines.length - kept.length };
}
