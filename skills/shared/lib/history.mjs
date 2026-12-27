// Prior applications: the same posting is never applied to twice, and by default
// each employer has one active role.
import { currentAttempt, SENT, UNRESOLVED, DISPATCHED, RESOLVED_NEGATIVE, NEVER_DISPATCHED } from './states.mjs';
import { isDate, isTime } from './values.mjs';

export const HISTORY_OUTCOMES = ['applied', 'rejected', 'withdrawn', 'closed', 'uncertain', 'notApplied'];
const ENDED = ['rejected', 'withdrawn', 'closed'];
const NINETY_DAYS = 90 * 24 * 60 * 60 * 1000;

// Every check compares every job, so each address is read once.
const canonical = new Map();
export function canonicalUrl(url) {
  if (!canonical.has(url)) canonical.set(url, readUrl(url));
  return canonical.get(url);
}
function readUrl(url) {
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
  const theirs = urls(b);
  return urls(a).some((u) => theirs.includes(u));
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

export const MAIL_GAP = 'Sent mail and receipts not fully checked';

// History is confirmed, with every material gap resolved.
export function historyCovered(profile) {
  const coverage = profile.historyCoverage;
  return coverage?.confirmed === true && Array.isArray(coverage.gaps) && coverage.gaps.length === 0;
}

// Confirmed by the person, with nothing left but the mail, which they need not answer.
export const onlyMailGap = (profile) => profile.historyCoverage?.confirmed === true && Array.isArray(profile.historyCoverage.gaps) && profile.historyCoverage.gaps.length === 1 && profile.historyCoverage.gaps[0] === MAIL_GAP;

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

// Whether its history says an application on this record is still open.
export function openHistory(job) {
  const entries = job.history.filter(counts);
  return entries.length > 0 && !released(entries);
}

function holds(store, other, now, ignore) {
  const old = (time) => Number.isNaN(time) || now - time > NINETY_DAYS;
  const rows = store.applications.filter((r) => r.jobId === other.jobId && !ignore.includes(r.applicationId));
  const { row, sent } = currentAttempt(rows);
  // A closed posting nobody applied to holds no employer.
  const picked = other.selected && !other.dismissed && other.verification !== 'closed';
  let held = false;
  let ask = false;
  if (!row) held = picked && other.listId !== null;
  else if ([...NEVER_DISPATCHED, ...RESOLVED_NEGATIVE].includes(row.state)) held = picked && !store.profile[`batch/${row.batchId}`]?.cancelledAt;
  else if (UNRESOLVED.includes(row.state)) held = true;
  else if (SENT.includes(row.state)) {
    // Two accepted attempts are two open applications until both have ended.
    const closed = ({ applicationId, replyState }) => ENDED.includes(replyState) || store.replies.some((r) => r.applicationId === applicationId && r.kind === 'rejection' && r.match === 'matched');
    const open = sent.filter((r) => !closed(r));
    held = open.length > 0;
    ask = open.some((r) => old(Date.parse(r.attemptedAt)));
  }

  let unresolved = rows.some((r) => UNRESOLVED.includes(r.state));
  const entries = other.history.filter(counts);
  if (openHistory(other)) {
    held = true;
    ask ||= entries.some((h) => old(when(h)));
    unresolved ||= entries.some((h) => h.outcome === 'uncertain' || !sure(h));
  }
  return { held, ask, unresolved };
}

// Why only one role at each employer is applied to, as a reason for the person: it is
// Tapjob's own setting unless they set it.
export const MORE_PER_EMPLOYER = 'allow more than one application per employer';
export const oneRoleRule = ({ profileRows }) => (profileRows.find((row) => row.key === 'onePerEmployer')?.source === 'person'
  ? 'You set one application per employer at a time'
  : `One application per employer at a time is Tapjob’s standard setting: say “${MORE_PER_EMPLOYER}” to change it`);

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

export const unsettled = (h) => h.confidence === 'ambiguous' || h.outcome === 'uncertain' || !HISTORY_OUTCOMES.includes(h.outcome);

// Records whose unsettled history holds this job. Released history holds no one.
// Each record is asked about alone, without its ticks and applications.
export const holders = (store, jobs, job, now) => jobs.filter((other) => {
  if (!other.history.some(unsettled)) return false;
  const alone = { ...store, jobs: [{ ...other, selected: false }], applications: [], replies: [] };
  if (other.jobId === job.jobId || samePosting(other, job)) return ['history', 'unresolved'].includes(priorAttempt(alone, job)?.reason);
  return employerReservation(alone, job, { now }).reserved;
});

// What preparing notes on a job it stops for its history. These are words only: the
// row's blockers say why it was stopped.
export const RULED_OUT = 'Prior history or another application rules this one out.';
export const UNCONFIRMED = 'Confirm your earlier applications first';
export const TOLD = 'You may have applied to this before. Say whether you did';
export const withoutStops = (text) => [RULED_OUT.slice(0, -1), UNCONFIRMED, TOLD].reduce((left, words) => left.replace(new RegExp(`${words}[.\\s]*`), ''), text).trim();

// Open explicit site warnings (`historyWarning`) on one non-failed application row,
// walking `evidence` once from first to last so a denial only lifts warnings that
// stood before it and that it names (each once). A warning added after a denial stays
// open even with the same timestamp and words.
export function openExplicitWarnings(app, { excludeMark } = {}) {
  if (!app || app.state === 'failed') return [];
  const open = [];
  for (const e of app.evidence ?? []) {
    if (e.kind === 'historyWarning' && typeof e.at === 'string') {
      open.push(e);
    } else if (e.kind === 'historyDenied') {
      if (excludeMark && e.mark === excludeMark) continue;
      if (Array.isArray(e.warnings)) {
        for (const at of e.warnings) {
          const idx = open.findIndex((w) => w.at === at);
          if (idx >= 0) open.splice(idx, 1);
        }
      } else if (typeof e.at === 'string') {
        for (let i = open.length - 1; i >= 0; i -= 1) {
          if (open[i].at <= e.at) open.splice(i, 1);
        }
      }
    }
  }
  return open.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

// Whether a legacy site warning (a `history` blocker with no explicit `historyWarning`
// entry, dated by `updatedAt`) has already been named by a `historyDenied` entry.
export function isLegacyWarningDenied(app, legacyAt, { excludeMark } = {}) {
  const ev = excludeMark
    ? (app?.evidence ?? []).filter((e) => !(e.kind === 'historyDenied' && e.mark === excludeMark))
    : (app?.evidence ?? []);
  if (ev.some((e) => e.kind === 'historyWarning' && typeof e.at === 'string')) return false;
  return ev.some((e) => e.kind === 'historyDenied' && (legacyAt ? Array.isArray(e.warnings) && e.warnings.includes(legacyAt) : true));
}

// Append a new version 2 `historyWarning` entry to an application's evidence cell.
// When the row carries an open legacy `history` blocker (with no explicit warning entry
// and not already named by a denial), first records that legacy warning using the row's
// pre-save `updatedAt` so it is not lost. Repeating the exact same save (same `at` and
// `detail` already at the tail) adds neither again.
export function appendSiteWarning(row, { at, detail }) {
  const existing = row.evidence ?? [];
  const last = existing.at(-1);
  if (last?.kind === 'historyWarning' && last.at === at && last.detail === detail) {
    return existing;
  }
  const added = [];
  const hasAnyExplicit = existing.some((e) => e.kind === 'historyWarning' && typeof e.at === 'string');
  const oldAt = typeof row.updatedAt === 'string' ? row.updatedAt : '';
  if (row.blockers?.includes('history') && !hasAnyExplicit && !isLegacyWarningDenied(row, oldAt)) {
    const oldDetail = typeof row.nextAction === 'string' && row.nextAction.trim() ? row.nextAction.trim() : 'Earlier site warning';
    added.push({ at: oldAt, kind: 'historyWarning', detail: oldDetail });
  }
  added.push({ at, kind: 'historyWarning', detail });
  return [...existing, ...added];
}

// Single shared test of whether an application row carries an open site warning.
// A standing `history` blocker always holds the job and gives a question with a mark
// (also when a denial already names its warning); on version 2 an un-denied
// `historyWarning` in `evidence` also holds it even if parking stopped before the blocker.
export function hasOpenSiteWarning(app, { version = 1, excludeMark } = {}) {
  if (!app || app.state === 'failed') return false;
  if (app.blockers.includes('history')) return true;
  return version === 2 && openExplicitWarnings(app, { excludeMark }).length > 0;
}

// A version 2 parked application row with no blocker left and no open site warning
// whose warning denial already landed (e.g., a release save cut before `state: 'queued'`).
export const isSettledEmptyPark = (app) => Boolean(
  app && app.state === 'parked' && !app.attemptId && app.blockers.length === 0
  && !hasOpenSiteWarning(app, { version: 2 })
  && app.evidence.some((e) => e.kind === 'historyDenied'),
);

// A version 2 parked application row with no blocker left, no open site warning,
// and no recorded `historyDenied` (cannot tell from the row whether a warning was settled).
export const isUnsettledEmptyPark = (app) => Boolean(
  app && app.state === 'parked' && !app.attemptId && app.blockers.length === 0
  && !hasOpenSiteWarning(app, { version: 2 })
  && !app.evidence.some((e) => e.kind === 'historyDenied'),
);

// Records of this posting where the employer's site, or the person, said that they
// applied. Only their answer about that record lifts it. A `failed` attempt has it.
export const toldApplied = (store, job) => {
  const version = store?.profile?.schemaVersion === 2 ? 2 : 1;
  const told = new Set(store.applications.filter((row) => hasOpenSiteWarning(row, { version })).map((row) => row.jobId));
  return told.size ? store.jobs.filter((one) => told.has(one.jobId) && (one.jobId === job.jobId || samePosting(one, job))) : [];
};

// Closed postings nobody applied to hold no employer.
export function reservable(store, jobs) {
  const applied = new Set(store.applications.map((a) => a.jobId));
  return { ...store, jobs: jobs.filter((j) => j.verification !== 'closed' || applied.has(j.jobId) || j.history.length) };
}

// What earlier applications and other roles at its employer say against a job:
// `past` to ask about first, then `prior` on this posting, then `taken`.
export const standing = (store, jobs, job, { now, ignore = [] }) => ({
  past: holders(store, jobs, job, now),
  prior: priorAttempt({ ...store, jobs }, job, { ignore }),
  taken: employerReservation(reservable(store, jobs), job, { now, ignore }),
});

// Whether that, or that they are said to have applied, stops one more attempt at the
// job of this row. Its own attempts do not count, or only those in `ignore`.
export function rulesOut(store, row, now, ignore = store.applications.filter((r) => r.jobId === row.jobId).map((r) => r.applicationId)) {
  const job = store.jobs.find((j) => j.jobId === row.jobId);
  const { past, prior, taken } = standing(store, store.jobs, job, { now, ignore });
  return toldApplied(store, job).length > 0 || past.length > 0 || prior !== null || taken.reserved;
}
// The one rule on history: that, or history nobody confirmed. Every step that lets a
// job go on asks this.
export const stopsRetry = (store, row, now, ignore) => !historyCovered(store.profile) || rulesOut(store, row, now, ignore);

export const ANSWERS = ['applied', 'notApplied', ...ENDED];
// A record's history once the person said what became of it. An ending covers
// every application on the record, dated or not, so the release rule needs no
// date to compare. Otherwise only what was unsettled changes, and an application
// that was on no record is added.
export function settleHistory(history, { outcome, date }, now) {
  const ended = ENDED.includes(outcome);
  const covered = (h) => (ended ? counts(h) : unsettled(h));
  const settled = history.map((h) => (covered(h) ? { ...h, outcome, confidence: 'confirmed', was: h.was ?? h.outcome } : h));
  return ended || (outcome === 'applied' && !settled.some(counts)) ? [...settled, { source: 'your answer', date: isDate(date) ? date : now.slice(0, 10), outcome, confidence: 'confirmed' }] : settled;
}
