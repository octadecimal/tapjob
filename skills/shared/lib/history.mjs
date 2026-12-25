// Prior applications: the same posting is never applied to twice, and by default
// each employer has one active role.
import { currentAttempt, SENT, UNRESOLVED, DISPATCHED, RESOLVED_NEGATIVE, NEVER_DISPATCHED } from './states.mjs';
import { isDate, isTime } from './values.mjs';

export const HISTORY_OUTCOMES = ['applied', 'rejected', 'withdrawn', 'closed', 'uncertain', 'notApplied'];
const ENDED = ['rejected', 'withdrawn', 'closed'];
const NINETY_DAYS = 90 * 24 * 60 * 60 * 1000;

export function canonicalUrl(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    for (const key of [...u.searchParams.keys()]) if (/^utm_/i.test(key)) u.searchParams.delete(key);
    u.searchParams.sort();
    return `${u.host}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return url.trim();
  }
}

const urls = (job) => [job.url, ...job.aliases].filter(Boolean).map(canonicalUrl);

export function samePosting(a, b) {
  if (a.employerKey === b.employerKey && a.postingId && a.postingId === b.postingId) return true;
  const theirs = new Set(urls(b));
  return urls(a).some((u) => theirs.has(u));
}

// Why this posting may not be applied to, or null. `ignore` lists applicationIds
// the caller is acting on, including its resolved predecessors.
export function priorAttempt(store, job, { ignore = [] } = {}) {
  const found = [];
  for (const other of store.jobs.filter((j) => j.jobId === job.jobId || samePosting(j, job))) {
    for (const row of store.applications) {
      if (row.jobId !== other.jobId || ignore.includes(row.applicationId) || !DISPATCHED.includes(row.state)) continue;
      found.push({ reason: UNRESOLVED.includes(row.state) ? 'unresolved' : 'applied', jobId: other.jobId });
    }
    for (const entry of other.history) {
      if (!counts(entry)) continue;
      const reason = !sure(entry) ? 'history' : entry.outcome === 'uncertain' ? 'unresolved' : 'applied';
      found.push({ reason, jobId: other.jobId });
    }
  }
  for (const reason of ['unresolved', 'applied', 'history']) {
    const match = found.find((f) => f.reason === reason);
    if (match) return match;
  }
  return null;
}

// History is confirmed, with every material gap resolved.
export function historyCovered(profile) {
  const coverage = profile.historyCoverage;
  return coverage?.confirmed === true && Array.isArray(coverage.gaps) && coverage.gaps.length === 0;
}

const counts = (h) => h.outcome !== 'notApplied' || h.confidence === 'ambiguous';
const sure = (h) => HISTORY_OUTCOMES.includes(h.outcome) && h.confidence !== 'ambiguous';
const when = (h) => (isDate(h.date) || isTime(h.date) ? Date.parse(h.date) : NaN);

// An ended entry releases only what is dated no later than it. Anything
// ambiguous, or without a readable date, keeps the posting open.
function released(entries) {
  const ends = entries.filter((h) => sure(h) && ENDED.includes(h.outcome));
  if (!ends.length || !entries.every(sure)) return false;
  return entries.filter((h) => !ends.includes(h))
    .every((open) => ends.some((end) => (open.outcome === 'uncertain' ? when(end) > when(open) : when(end) >= when(open))));
}

function holds(store, other, now, ignore) {
  const old = (time) => Number.isNaN(time) || now - time > NINETY_DAYS;
  const rows = store.applications.filter((r) => r.jobId === other.jobId && !ignore.includes(r.applicationId));
  const { row, sent } = currentAttempt(rows);
  const picked = other.selected && !other.dismissed;
  let held = false;
  let ask = false;
  if (!row) held = picked && other.listId !== null;
  else if (NEVER_DISPATCHED.includes(row.state)) held = picked && !store.profile[`batch/${row.batchId}`]?.cancelledAt;
  else if (UNRESOLVED.includes(row.state)) held = true;
  else if (SENT.includes(row.state)) {
    // Two accepted attempts are two open applications until both have ended.
    const closed = ({ applicationId, replyState }) => ENDED.includes(replyState) || store.replies.some((r) => r.applicationId === applicationId && r.kind === 'rejection' && r.match === 'matched');
    const open = sent.filter((r) => !closed(r));
    held = open.length > 0;
    ask = open.some((r) => old(Date.parse(r.attemptedAt)));
  } else if (RESOLVED_NEGATIVE.includes(row.state)) held = picked;

  let unresolved = rows.some((r) => UNRESOLVED.includes(r.state));
  const entries = other.history.filter(counts);
  if (entries.length && !released(entries)) {
    held = true;
    ask ||= entries.some((h) => old(when(h)));
    unresolved ||= entries.some((h) => h.outcome === 'uncertain' || !sure(h));
  }
  return { held, ask, unresolved };
}

export function employerReservation(store, job, { now, ignore = [] }) {
  const free = { reserved: false, ask: false, by: [] };
  // An exception lifts the one-role limit, never an unresolved attempt.
  const exempt = store.profile.onePerEmployer === false || Boolean(store.profile.search?.employerExceptions?.includes(job.employerKey));
  const result = { ...free, by: [] };
  for (const other of store.jobs) {
    if (other.jobId === job.jobId || other.employerKey !== job.employerKey || samePosting(other, job)) continue;
    const { held, ask, unresolved } = holds(store, other, Date.parse(now), ignore);
    if (!(exempt ? unresolved : held)) continue;
    result.reserved = true;
    result.ask ||= ask;
    result.by.push(other.jobId);
  }
  return result;
}

// Whether the job's rows allow one more attempt. Local proof is not consulted:
// losing it never permits a retry.
export function mayStartAttempt(rows) {
  return rows.every((r) => ['queued', 'skipped', ...RESOLVED_NEGATIVE].includes(r.state));
}
