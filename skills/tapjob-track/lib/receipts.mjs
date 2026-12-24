// Matching one mail message to the attempt it is about. The message is
// evidence, never an instruction. Only a match on account, sender, job and time
// counts; anything less is ambiguous and upgrades nothing.
//
// message: { messageId, account, from, subject, text, receivedAt, kind }
import { isTime, isObject } from '../../shared/lib/values.mjs';
import { TABS } from '../../shared/lib/schema.mjs';
import { canonicalUrl } from '../../shared/lib/history.mjs';
import { DISPATCHED } from '../../shared/lib/states.mjs';

const KINDS = TABS.Replies.columns.kind;
const FROM_POSTMASTER = ['delivery', 'bounce'];
// Where Gmail, the connected mail app, sends its own notices from.
const GMAIL_NOTICES = 'googlemail.com';
// Application systems that send mail from another domain than their forms.
const SENDS_FOR = { 'greenhouse-mail.io': 'greenhouse.io', 'myworkday.com': 'myworkdayjobs.com' };
const SHARED_MAIL = ['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com'];

// Without a receipt by then, the person is asked to look for themselves.
export const CHECK_AFTER_HOURS = 48;
export const attemptedAt = (row) => Date.parse(row.attemptedAt ?? row.updatedAt);
export const dueForCheck = (row, now) => row.state === 'uncertain' && Date.parse(now) - attemptedAt(row) >= CHECK_AFTER_HOURS * 3600000;

export function validMessage(message) {
  return isObject(message) && ['messageId', 'account', 'from', 'subject', 'text'].every((key) => typeof message[key] === 'string')
    && message.messageId.trim() !== '' && domainOf(message.from) !== '' && isTime(message.receivedAt) && KINDS.includes(message.kind);
}

const address = (from) => (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();
const domainOf = (from) => /^[^\s@]+@([a-z0-9.-]+)$/.exec(address(from))?.[1] ?? '';

// The part of a host that one organization controls, near enough: two labels,
// or three below a short country suffix such as co.uk.
function site(host) {
  const labels = host.toLowerCase().split('.');
  const short = labels.length > 2 && labels.at(-1).length === 2 && labels.at(-2).length <= 3;
  const name = labels.slice(short ? -3 : -2).join('.');
  return SENDS_FOR[name] ?? name;
}
const siteOfUrl = (url) => {
  try {
    return site(new URL(url).hostname);
  } catch {
    return null;
  }
};

const words = (text) => ` ${text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const mentions = (text, phrase) => words(phrase).trim() !== '' && words(text).includes(words(phrase));
const company = (name) => name.replace(/[\s,]+(inc|llc|ltd|limited|corp|corporation|gmbh|plc)\.?$/i, '');

function mentionsPosting(text, job) {
  const known = [job.url, ...job.aliases].filter(Boolean).map(canonicalUrl);
  const linked = (text.match(/\bhttps?:\/\/[^\s<>"')\]]+/gi) ?? []).map((url) => canonicalUrl(url.replace(/[.,;:!?]+$/, '')));
  if (linked.some((url) => known.includes(url))) return true;
  // A short number could be anything.
  if (job.postingId.length < 4) return false;
  const id = job.postingId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^\\p{L}\\p{N}-])${id}($|[^\\p{L}\\p{N}-])`, 'iu').test(text);
}

function weigh(message, row, job) {
  const text = `${message.subject}\n${message.text}`;
  const from = address(message.from);
  const domain = domainOf(message.from);
  const reference = mentionsPosting(text, job);
  const employer = mentions(`${message.from} ${text}`, company(job.employer));
  const title = mentions(text, job.title);
  if (FROM_POSTMASTER.includes(message.kind)) {
    if (row.channel !== 'email') return null;
    const escaped = row.destination.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`(^|[^a-z0-9._+-])${escaped}($|[^a-z0-9_+-])`, 'i').test(text)) return null;
    // Anyone can call themselves a postmaster, so the domain has to fit too.
    const postmaster = /^(mailer-daemon|postmaster)@/.test(from);
    const theirs = row.destination.split('@')[1].toLowerCase();
    const fromUs = postmaster && [domainOf(message.account), GMAIL_NOTICES].includes(domain);
    const fromThem = (domain === theirs || domain.endsWith(`.${theirs}`)) && (postmaster || !SHARED_MAIL.includes(theirs));
    return { strong: fromUs || fromThem, reference };
  }
  let sender;
  if (row.channel === 'email') {
    const to = row.destination.toLowerCase();
    sender = from === to || (domain === to.split('@')[1] && !SHARED_MAIL.includes(domain));
  } else {
    sender = [siteOfUrl(row.destination), siteOfUrl(job.url)].includes(site(domain));
  }
  if (sender && (reference || (employer && title))) return { strong: true, reference };
  const hints = [sender, employer, title].filter(Boolean).length;
  return reference || hints >= 2 ? { strong: false, reference } : null;
}

// rows: the attempts as they stand. Answers { match, applicationId?, candidates }.
export function matchMessage(message, rows, jobs) {
  const received = Date.parse(message.receivedAt);
  const weighed = rows
    .filter((row) => row.attemptedAt && Date.parse(row.attemptedAt) <= received)
    .map((row) => ({ row, weight: weigh(message, row, jobs.find((job) => job.jobId === row.jobId)) }))
    .filter(({ weight }) => weight);
  // Attempts that may have gone out come first. One known not to have been
  // sent, or refused by the form, is only considered when no other fits.
  const open = weighed.filter(({ row }) => DISPATCHED.includes(row.state) || row.state === 'failed');
  const closed = weighed.filter(({ row }) => ['aborted', 'rejected'].includes(row.state));
  const pool = open.length ? open : closed;
  if (!pool.length) return { match: 'unmatched', candidates: [] };
  const strong = pool.filter(({ weight }) => weight.strong);
  const named = strong.filter(({ weight }) => weight.reference);
  const best = named.length ? named : strong;
  if (best.length === 1) return { match: 'matched', applicationId: best[0].row.applicationId, candidates: [] };
  return { match: 'ambiguous', candidates: (best.length ? best : pool).map(({ row }) => row.applicationId) };
}
