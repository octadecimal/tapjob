// Attempt states, the evidence each one needs and how a job is shown.
import { digestOf } from './digest.mjs';
import { isTime } from './values.mjs';
import { HISTORY_STOPS } from './schema.mjs';

export const SENT = ['emailed', 'delivered', 'submitted', 'confirmed'];
export const UNRESOLVED = ['submitting', 'uncertain'];
export const DISPATCHED = [...UNRESOLVED, ...SENT];
export const RESOLVED_NEGATIVE = ['aborted', 'rejected', 'failed'];
// Nothing was ever dispatched, so removal or cancellation ends these.
export const NEVER_DISPATCHED = ['queued', 'prepared', 'parked', 'aborted'];
const unclaimedPark = (row) => row.state === 'parked' && !row.attemptId && !row.attemptedAt && row.channel !== 'email';
export const parkedForManualCompletion = (row) => unclaimedPark(row) && !row.blockers.some((blocker) => HISTORY_STOPS.includes(blocker))
  && row.blockers.some((blocker) => ['captcha', 'capability'].includes(blocker));
const manualEvidence = (e) => e.manual === true && ['receipt', 'portalRecord'].includes(e.kind) && isTime(e.receivedAt ?? e.at);
export const manualConfirmation = (row) => row.evidence?.findLast(manualEvidence);
export const manualConfirmationAt = (row) => {
  const evidence = manualConfirmation(row);
  return evidence?.receivedAt ?? evidence?.at;
};
// The next action of a prepared row whose form has a challenge: it is ready, and
// the person has to send it.
export const HANDOFF_WAITS = 'Solve the challenge and send it';

// What a job waits for, as every screen says it.
export const BLOCKER_NAMES = {
  question: 'Question', signIn: 'Sign in', registration: 'Create an account', captcha: 'CAPTCHA', terms: 'Account terms',
  history: 'Confirm earlier applications', consent: 'New consent', siteBlock: 'Site blocked', mailLimit: 'Email limit reached',
  capability: 'Finish by hand', historyRule: 'Confirm earlier applications', historyCoverage: 'Confirm earlier applications',
};

const NEXT = {
  queued: ['prepared', 'parked', 'skipped'],
  prepared: ['queued', 'parked', 'skipped', 'submitting', 'uncertain'],
  parked: ['queued', 'prepared', 'skipped', 'confirmed'],
  skipped: [],
  submitting: ['emailed', 'submitted', 'confirmed', 'uncertain', 'aborted', 'rejected'],
  uncertain: ['emailed', 'delivered', 'submitted', 'confirmed', 'failed'],
  emailed: ['delivered', 'confirmed', 'uncertain'],
  delivered: ['confirmed', 'uncertain'],
  submitted: ['confirmed', 'uncertain'],
  confirmed: [],
  aborted: ['uncertain'],
  rejected: ['uncertain'],
  failed: ['uncertain'],
};

const EVIDENCE = {
  skipped: ['skipReason'], emailed: ['sentMessage'], delivered: ['delivery'], submitted: ['nativeSuccess'],
  confirmed: ['receipt', 'portalRecord'], aborted: ['preDispatchAbort'], rejected: ['validationRejection'],
  failed: ['personNotSubmitted'],
};
const CHANNEL = { emailed: 'email', delivered: 'email', submitted: 'web' };
const CLAIM = ['attemptId', 'runId', 'proofDevice', 'destination', 'channel', 'attemptedAt'];

// changes holds the new cell values, with only the new items in `evidence`.
export function checkTransition(row, to, changes = {}) {
  const no = (reason) => ({ ok: false, reason });
  if (!NEXT[row.state]?.includes(to)) return no(`${row.state} cannot become ${to}.`);
  const next = { ...row, ...changes };
  const added = changes.evidence ?? [];
  if (added.some((e) => !e.kind || !isTime(e.at) || typeof e.detail !== 'string' || !e.detail.trim())) return no('Evidence needs a kind, a time and a detail.');
  if (to === 'aborted' && (!row.runId || changes.runId !== row.runId)) return no('Only the run that claimed the attempt can abort it.');
  if ((to === 'queued' || to === 'prepared') && next.blockers.length) return no(`${to} needs every blocker cleared.`);
  const contrary = to === 'uncertain' && row.state !== 'submitting' && row.state !== 'prepared';
  const needed = contrary ? ['contrary'] : EVIDENCE[to];
  if (needed && !added.some((e) => needed.includes(e.kind))) return no(`${to} needs ${needed.join(' or ')} evidence.`);
  if (row.state === 'parked' && to === 'confirmed' && !(unclaimedPark(row)
    && added.some((e) => manualEvidence(e) && (parkedForManualCompletion(row) || digestOf(manualConfirmation(row) ?? null) === digestOf(e))))) {
    return no('Only an unclaimed web application parked for manual completion can be confirmed.');
  }
  if (CHANNEL[to] && next.channel !== CHANNEL[to]) return no(`${to} applies to ${CHANNEL[to]} applications only.`);
  if (to === 'parked' && !next.blockers.length && !next.nextAction) return no('parked needs a blocker or a next action.');
  if (to === 'submitting') {
    const missing = CLAIM.filter((key) => !next[key]);
    if (next.channel === 'email' && !next.mailDay) missing.push('mailDay');
    if (missing.length) return no(`submitting needs ${missing.join(', ')}.`);
    if (next.blockers.length) return no('submitting needs every blocker cleared.');
  }
  return { ok: true };
}

const latest = (rows) => rows.reduce((a, b) => (Date.parse(b.updatedAt) >= Date.parse(a.updatedAt) ? b : a));

// The person looked and accepts that a job's attempts may all have gone out. The
// entry names those attempts and how much contrary evidence each had, so another
// attempt or new doubt is not covered. It counts once every one of them has it.
export const ACCEPTED = 'acceptedTwice';
export const namedAttempts = (rows) => rows.map(({ applicationId, attemptId, evidence }) => (
  { applicationId, attemptId, contrary: evidence.filter((e) => e.kind === 'contrary').length }
)).sort((a, b) => a.applicationId.localeCompare(b.applicationId));
export const covers = (entry, rows) => entry.kind === ACCEPTED && digestOf(entry.attempts ?? null) === digestOf(namedAttempts(rows));
const accepted = (rows) => rows.every((row) => row.evidence.some((entry) => covers(entry, rows)));

// The one row that speaks for a job. A retry supersedes only an attempt that is
// still resolved as not sent. `sent` holds the attempts that may have gone out:
// more than one is a conflict until the person accepts them.
export function currentAttempt(rows) {
  if (!rows.length) return { row: null, conflict: false, sent: [] };
  const superseded = new Set(rows.flatMap((r) => r.evidence.filter((e) => e.kind === 'retryOf').map((e) => e.applicationId)));
  const kept = rows.filter((r) => !(superseded.has(r.applicationId) && RESOLVED_NEGATIVE.includes(r.state)));
  const live = kept.length ? kept : rows;
  const dispatched = live.filter((r) => DISPATCHED.includes(r.state));
  if (!dispatched.length) return { row: latest(live), conflict: false, sent: [] };
  const unresolved = dispatched.filter((r) => UNRESOLVED.includes(r.state));
  return { row: latest(unresolved.length ? unresolved : dispatched), conflict: dispatched.length > 1 && !accepted(dispatched), sent: dispatched };
}

// Primary labels, in the order they are counted.
export const LABELS = [
  ['✓✓', 'Confirmed'], ['✓', 'Submitted'], ['→', 'Delivered'], ['✉', 'Emailed'], ['!', 'Needs you'],
  ['?', 'Uncertain'], ['◇', 'Prepared'], ['○', 'Queued'], ['–', 'Skipped'],
].map(([symbol, label]) => ({ symbol, label }));

const SHOWN = {
  confirmed: 'Confirmed', submitted: 'Submitted', delivered: 'Delivered', emailed: 'Emailed', parked: 'Needs you',
  uncertain: 'Uncertain', submitting: 'Uncertain', prepared: 'Prepared', queued: 'Queued', skipped: 'Skipped',
  rejected: 'Needs you', failed: 'Needs you', aborted: 'Needs you',
};

// A posting that closed before anything reached it leaves nothing to do for anyone.
export const closedUnsent = (row, job) => job.verification === 'closed' && [...NEVER_DISPATCHED, ...RESOLVED_NEGATIVE].includes(row.state);

export function displayState(row, job) {
  let label = SHOWN[row.state];
  const removed = job.dismissed === true || job.selected === false;
  if ((removed && [...NEVER_DISPATCHED, ...RESOLVED_NEGATIVE].includes(row.state)) || closedUnsent(row, job)) label = 'Skipped';
  return LABELS.find((l) => l.label === label);
}
