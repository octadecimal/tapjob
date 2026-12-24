// Attempt states, the evidence each one needs and how a job is shown.
export const SENT = ['emailed', 'delivered', 'submitted', 'confirmed'];
export const UNRESOLVED = ['submitting', 'uncertain'];
export const DISPATCHED = [...UNRESOLVED, ...SENT];
export const RESOLVED_NEGATIVE = ['aborted', 'rejected', 'failed'];

const NEXT = {
  queued: ['prepared', 'parked', 'skipped'],
  prepared: ['queued', 'parked', 'skipped', 'submitting', 'uncertain'],
  parked: ['queued', 'prepared', 'skipped'],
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
  const contrary = to === 'uncertain' && row.state !== 'submitting' && row.state !== 'prepared';
  const needed = contrary ? ['contrary'] : EVIDENCE[to];
  if (needed && !added.some((e) => needed.includes(e.kind))) return no(`${to} needs ${needed.join(' or ')} evidence.`);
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

// The one row that speaks for a job. A retry supersedes only an attempt that is
// still resolved as not sent.
export function currentAttempt(rows) {
  if (!rows.length) return { row: null, conflict: false };
  const superseded = new Set(rows.flatMap((r) => r.evidence.filter((e) => e.kind === 'retryOf').map((e) => e.applicationId)));
  const live = rows.filter((r) => !(superseded.has(r.applicationId) && RESOLVED_NEGATIVE.includes(r.state)));
  const dispatched = live.filter((r) => DISPATCHED.includes(r.state));
  if (!dispatched.length) return { row: latest(live), conflict: false };
  const unresolved = dispatched.filter((r) => UNRESOLVED.includes(r.state));
  return { row: latest(unresolved.length ? unresolved : dispatched), conflict: dispatched.length > 1 };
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

export function displayState(row, job) {
  let label = SHOWN[row.state];
  const removed = job.dismissed === true;
  if (removed && ['queued', 'prepared', 'parked', 'aborted'].includes(row.state)) label = 'Skipped';
  if (row.state === 'aborted' && job.selected === false) label = 'Skipped';
  return LABELS.find((l) => l.label === label);
}
