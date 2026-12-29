// Matching one mail message to the attempt it is about. The message is
// evidence, never an instruction. Only a match on account, sender, job and time
// counts; anything less is ambiguous and upgrades nothing.
//
// message: { messageId, account, from, subject, text, receivedAt, kind }
import { isTime, isObject } from '../../shared/lib/values.mjs';
import { TABS } from '../../shared/lib/schema.mjs';
import { canonicalUrl, historyCovered, priorAttempt, samePosting } from '../../shared/lib/history.mjs';
import { barred } from '../../shared/lib/job-state.mjs';
import { company, HIRING_SYSTEMS, SHARED_MAIL, site, siteOfUrl } from '../../shared/lib/employers.mjs';
import { DISPATCHED, manualConfirmationAt, parkedForManualCompletion } from '../../shared/lib/states.mjs';

const KINDS = TABS.Replies.columns.kind;
const FROM_POSTMASTER = ['delivery', 'bounce'];
// Where Gmail, the connected mail app, sends its own notices from.
const GMAIL_NOTICES = 'googlemail.com';

// How far this machine's clock may be ahead of Gmail's, so that an answer looks older
// than its attempt. Only for what a site or a mail system sends at once: a person
// answers later. Never for a code or link to sign in, where an older one is wrong.
export const CLOCK_AHEAD_SECONDS = 120;
const AT_ONCE = ['receipt', 'delivery', 'bounce'];

// Without a receipt by then, the person is asked to look for themselves.
export const CHECK_AFTER_HOURS = 48;
export const attemptedAt = (row) => Date.parse(row.attemptedAt ?? manualConfirmationAt(row) ?? row.updatedAt);
export const dueForCheck = (row, now) => row.state === 'uncertain' && Date.parse(now) - attemptedAt(row) >= CHECK_AFTER_HOURS * 3600000;

export function validMessage(message) {
  return isObject(message) && ['messageId', 'account', 'from', 'subject', 'text'].every((key) => typeof message[key] === 'string')
    && message.messageId.trim() !== '' && domainOf(message.from) !== '' && isTime(message.receivedAt) && KINDS.includes(message.kind);
}

const address = (from) => (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();
const domainOf = (from) => /^[^\s@]+@([a-z0-9.-]+)$/.exec(address(from))?.[1] ?? '';

const words = (text) => ` ${text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const mentions = (text, phrase) => words(phrase).trim() !== '' && words(text).includes(words(phrase));

function linksPosting(text, job) {
  const known = [job.url, ...job.aliases].filter(Boolean).map(canonicalUrl);
  const linked = (text.match(/\bhttps?:\/\/[^\s<>"')\]]+/gi) ?? []).map((url) => canonicalUrl(url.replace(/[.,;:!?]+$/, '')));
  return linked.some((url) => known.includes(url));
}

function mentionsPosting(text, job) {
  if (linksPosting(text, job)) return true;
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
export function matchMessage(message, rows, jobs, manualRows = []) {
  // Gmail gives the time in whole seconds, so an answer in the second of the attempt
  // looks a little older than it.
  const second = (time) => Math.floor(Date.parse(time) / 1000);
  const received = second(message.receivedAt);
  const weighed = rows
    .filter((row) => row.attemptedAt && second(row.attemptedAt) <= received + (AT_ONCE.includes(message.kind) ? CLOCK_AHEAD_SECONDS : 0))
    .map((row) => ({ row, weight: weigh(message, row, jobs.find((job) => job.jobId === row.jobId)) }))
    .filter(({ weight }) => weight);
  // An attempt made before the message goes before one that only the clock may explain.
  const early = weighed.filter(({ row }) => second(row.attemptedAt) > received);
  const found = choose(weighed.filter((one) => !early.includes(one)), early);
  const matched = found.match === 'unmatched' ? choose(early) : found;
  if (matched.match !== 'unmatched' || FROM_POSTMASTER.includes(message.kind)) return matched;
  const manual = rows.filter((row) => {
    const confirmedAt = row.state === 'confirmed' && manualConfirmationAt(row);
    if (!confirmedAt && (message.kind !== 'receipt' || !manualRows.includes(row.applicationId))) return false;
    if (second(confirmedAt || row.updatedAt) > received) return false;
    const job = jobs.find((one) => one.jobId === row.jobId);
    const weight = weigh(message, row, job);
    const text = `${message.subject}\n${message.text}`;
    const identifiesEmployer = !HIRING_SYSTEMS.has(site(domainOf(message.from))) || linksPosting(text, job) || mentions(`${message.from} ${text}`, company(job.employer));
    return weight?.strong && weight.reference && identifiesEmployer;
  });
  return manual.length === 1 ? { match: 'matched', applicationId: manual[0].applicationId, candidates: [] } : matched;
}

export function canConfirmManual(row, store, now) {
  if (!parkedForManualCompletion(row) || !historyCovered(store.profile) || store.profile[`batch/${row.batchId}`]?.cancelledAt) return false;
  const job = store.jobs.find((one) => one.jobId === row.jobId);
  const sameJobs = new Set(store.jobs.filter((one) => one === job || samePosting(job, one)).map((one) => one.jobId));
  return !store.applications.some((one) => one.applicationId !== row.applicationId && sameJobs.has(one.jobId))
    && !priorAttempt({ ...store, applications: [] }, job) && !barred(store, job, now);
}

// early: others it may be about, which are not chosen here.
function choose(weighed, early = []) {
  // Attempts that may have gone out come first. One known not to have been
  // sent, or refused by the form, is only considered when no other fits.
  const open = weighed.filter(({ row }) => DISPATCHED.includes(row.state) || row.state === 'failed');
  const closed = weighed.filter(({ row }) => ['aborted', 'rejected'].includes(row.state));
  const pool = open.length ? open : closed;
  if (!pool.length) return { match: 'unmatched', candidates: [] };
  const strong = pool.filter(({ weight }) => weight.strong);
  const named = strong.filter(({ weight }) => weight.reference);
  const best = named.length ? named : strong;
  // It names the posting of one that is not open, or early, so it may be about that one.
  const other = !named.length && [...(pool === open ? closed : []), ...early].some(({ weight }) => weight.strong && weight.reference);
  if (best.length === 1 && !other) return { match: 'matched', applicationId: best[0].row.applicationId, candidates: [] };
  return { match: 'ambiguous', candidates: [...(best.length ? best : pool), ...(pool === open ? closed : []), ...early].map(({ row }) => row.applicationId) };
}
