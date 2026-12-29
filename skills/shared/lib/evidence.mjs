// What the evidence on the Sheet and the proof on this machine say together.
// Every answer here can only stop or reopen an attempt, never permit one.
import { ACCEPTED, currentAttempt, manualConfirmation, RESOLVED_NEGATIVE, SENT } from './states.mjs';
import { digestOf } from './digest.mjs';
import { DAMAGED, scanProof } from './proof.mjs';

const RESOLVED_BY = { aborted: 'preDispatchAbort', rejected: 'validationRejection', failed: 'personNotSubmitted' };

export const usable = (marker) => (marker && marker !== DAMAGED ? marker : null);
export const attemptOf = (proof) => usable(proof.pending)?.attemptId ?? usable(proof.begun)?.attemptId ?? null;

// Proof of an application the Sheet lost, or skipped although it may have gone out.
export const unexplained = (row, proof) => !row || (row.state === 'skipped' && proof.mayHaveActed);

// Attempts to reconcile before anything else is applied to.
export const MANUAL_CONFIRMATION_PENDING = 'A manual confirmation is not fully saved. Settle it with tapjob-track first.';
export const pendingManualConfirmations = (store) => store.applications.filter((row) => ['queued', 'prepared', 'parked'].includes(row.state)
  && (manualConfirmation(row) || (!row.attemptId && !row.attemptedAt
    && store.replies?.some((reply) => reply.applicationId === row.applicationId && reply.match === 'matched' && reply.kind === 'receipt'))))
  .map((row) => row.applicationId);

export const unfinished = ({ root, store }) => [...new Set([
  ...scanProof(root).filter((proof) => {
    const row = store.applications.find((a) => a.applicationId === proof.applicationId);
    return proof.open || unexplained(row, proof) || disputed(row, proof);
  }).map((proof) => proof.applicationId),
  ...store.applications.filter((row) => row.state === 'submitting').map((row) => row.applicationId),
  ...pendingManualConfirmations(store),
])];

// Jobs with two attempts that may both have gone out, and that the person has
// not accepted.
export function conflicts(applications) {
  const byJob = Map.groupBy(applications, (row) => row.jobId);
  return [...byJob].filter(([, rows]) => currentAttempt(rows).conflict).map(([jobId]) => jobId);
}

// What the person was shown of those attempts. Any change is shown first.
export const conflictDigest = (rows) => digestOf(rows.map(({ applicationId, attemptId, state, evidence }) => [applicationId, attemptId, state, evidence])
  .sort(([a], [b]) => a.localeCompare(b)));

// Evidence that a row recorded as not sent did go through after all. The state
// may still say otherwise when a save was cut short.
export function reopened(row) {
  const resolved = row.evidence.findLastIndex((e) => e.kind === RESOLVED_BY[row.state]);
  return row.evidence.some((e, i) => e.kind === 'portalRecord' || (e.kind === 'contrary' && i > resolved));
}

// Doubt that came from this machine's proof, not from mail.
export const notedAt = (row) => row.evidence.findLastIndex((e) => e.kind === 'contrary' && !e.messageId);

// Whether this machine's proof, open or closed, says something else than the row,
// and the person has not settled it since it was noted.
export function disputed(row, proof) {
  if (!proof?.exists || !['uncertain', ...RESOLVED_NEGATIVE, 'emailed', 'delivered', 'submitted'].includes(row.state)) return false;
  const noted = notedAt(row);
  // Accepting two attempts, or doubt from mail, says nothing about this proof.
  const aside = (e) => e.kind === ACCEPTED || (e.kind === 'contrary' && e.messageId);
  if (row.state === 'uncertain' && noted >= 0 && noted === row.evidence.findLastIndex((e) => !aside(e))) return true;
  if (row.state === 'failed' && noted >= 0 && row.evidence.findLastIndex((e) => e.kind === 'personNotSubmitted') > noted) return false;
  const outcome = usable(proof.outcome);
  const attemptId = attemptOf(proof);
  const mismatch = attemptId !== null && row.attemptId !== null && attemptId !== row.attemptId;
  if (SENT.includes(row.state)) {
    // A later notice may have made it delivered. Nothing else changes a result.
    const recorded = row.state === 'delivered' ? outcome?.state !== 'rejected' : outcome?.state === row.state;
    return mismatch || !proof.mayHaveActed || !recorded;
  }
  const cameBack = outcome?.state === 'emailed' && row.evidence.some((e) => e.kind === 'contrary' && e.messageId);
  return mismatch
    || (SENT.includes(outcome?.state) && !cameBack)
    || (row.state === 'rejected' && outcome?.state !== 'rejected')
    || (row.state === 'aborted' && proof.mayHaveActed);
}

// Whether the current dispute was printed for the person. Their answer settles
// it only after that, also when a save was cut short in between.
export const shownDispute = (row, proof) => notedAt(row) >= 0 && usable(proof.shown)?.at === row.evidence[notedAt(row)].at;

// Where an attempt was made: 'here' only when its row and its own claim on this
// machine both name this machine. Files copied from another one say 'elsewhere',
// and a missing, damaged or foreign claim 'unknown'. Only 'here' can be repeated.
export function madeAt(row, proof, deviceId) {
  const begun = usable(proof?.begun);
  const devices = [row.proofDevice, begun?.deviceId];
  if ([...devices, usable(proof?.pending)?.deviceId].some((device) => device && device !== deviceId)) return 'elsewhere';
  const own = begun?.applicationId === row.applicationId && begun.attemptId === row.attemptId;
  return own && devices.every((device) => device === deviceId) ? 'here' : 'unknown';
}

// Whether mail says an attempt went through. A mail system's delivery notice
// does not, unless it is later than the notice that the message came back.
export function answered(replies, applicationId) {
  const mine = replies.filter((reply) => reply.match === 'matched' && reply.applicationId === applicationId);
  const cameBack = Math.max(...mine.filter((reply) => reply.kind === 'bounce').map((reply) => Date.parse(reply.receivedAt)));
  return mine.some((reply) => reply.kind !== 'bounce' && !(reply.kind === 'delivery' && Date.parse(reply.receivedAt) <= cameBack));
}
