// Prior applications: the same posting is never applied to twice, and by default
// each employer has one active role.
import { currentAttempt, SENT, UNRESOLVED, DISPATCHED, RESOLVED_NEGATIVE } from './states.mjs';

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
      if (entry.outcome === 'notApplied') continue;
      const known = HISTORY_OUTCOMES.includes(entry.outcome) && entry.confidence !== 'ambiguous';
      const reason = !known ? 'history' : entry.outcome === 'uncertain' ? 'unresolved' : 'applied';
      found.push({ reason, jobId: other.jobId });
    }
  }
  for (const reason of ['unresolved', 'applied', 'history']) {
    const match = found.find((f) => f.reason === reason);
    if (match) return match;
  }
  return null;
}

function holds(store, other, now, ignore) {
  const old = (date) => !date || now - Date.parse(date) > NINETY_DAYS;
  const rows = store.applications.filter((r) => r.jobId === other.jobId && !ignore.includes(r.applicationId));
  const { row } = currentAttempt(rows);
  const picked = other.selected && !other.dismissed;
  let held = false;
  let ask = false;
  if (!row) held = picked && other.listId !== null;
  else if (['queued', 'prepared', 'parked'].includes(row.state)) held = picked && !store.profile[`batch/${row.batchId}`]?.cancelledAt;
  else if (UNRESOLVED.includes(row.state)) held = true;
  else if (SENT.includes(row.state)) {
    const closed = ENDED.includes(row.replyState) || store.replies.some((r) => r.applicationId === row.applicationId && r.kind === 'rejection' && r.match === 'matched');
    held = !closed;
    ask = held && old(row.attemptedAt);
  } else if (RESOLVED_NEGATIVE.includes(row.state)) held = picked;

  const outcomes = other.history.filter((h) => h.outcome !== 'notApplied');
  if (outcomes.length && !outcomes.some((h) => ENDED.includes(h.outcome))) {
    held = true;
    ask ||= outcomes.some((h) => old(h.date));
  }
  return { held, ask };
}

export function employerReservation(store, job, { now, ignore = [] }) {
  const free = { reserved: false, ask: false, by: [] };
  if (store.profile.onePerEmployer === false) return free;
  if (store.profile.search?.employerExceptions?.includes(job.employerKey)) return free;
  const result = { ...free, by: [] };
  for (const other of store.jobs) {
    if (other.jobId === job.jobId || other.employerKey !== job.employerKey || samePosting(other, job)) continue;
    const { held, ask } = holds(store, other, Date.parse(now), ignore);
    if (!held) continue;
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
