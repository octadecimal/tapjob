// What the evidence on the Sheet and the proof on this machine say together.
// Every answer here can only stop or reopen an attempt, never permit one.
import { currentAttempt, RESOLVED_NEGATIVE, SENT } from './states.mjs';
import { DAMAGED, scanProof } from './proof.mjs';

const RESOLVED_BY = { aborted: 'preDispatchAbort', rejected: 'validationRejection', failed: 'personNotSubmitted' };

export const usable = (marker) => (marker && marker !== DAMAGED ? marker : null);
export const attemptOf = (proof) => usable(proof.pending)?.attemptId ?? usable(proof.begun)?.attemptId ?? null;

// Attempts to reconcile before anything else is applied to.
export const unfinished = ({ root, store }) => [...new Set([
  ...scanProof(root).filter((proof) => proof.open).map((proof) => proof.applicationId),
  ...store.applications.filter((row) => row.state === 'submitting').map((row) => row.applicationId),
])];

// Jobs with two attempts that may both have gone out.
export function conflicts(applications) {
  const byJob = Map.groupBy(applications, (row) => row.jobId);
  return [...byJob].filter(([, rows]) => currentAttempt(rows).conflict).map(([jobId]) => jobId);
}

// Evidence that a row recorded as not sent did go through after all. The state
// may still say otherwise when a save was cut short.
export function reopened(row) {
  const resolved = row.evidence.findLastIndex((e) => e.kind === RESOLVED_BY[row.state]);
  return row.evidence.some((e, i) => e.kind === 'portalRecord' || (e.kind === 'contrary' && i > resolved));
}

// Doubt that came from this machine's proof, not from mail.
export const notedAt = (row) => row.evidence.findLastIndex((e) => e.kind === 'contrary' && !e.messageId);

// Whether this machine's proof says something else than the row, and the person
// has not settled it since it was noted.
export function disputed(row, proof) {
  if (!proof?.exists || !['uncertain', ...RESOLVED_NEGATIVE].includes(row.state)) return false;
  const noted = notedAt(row);
  if (row.state === 'uncertain' && noted >= 0 && noted === row.evidence.length - 1) return true;
  if (row.state === 'failed' && noted >= 0 && row.evidence.findLastIndex((e) => e.kind === 'personNotSubmitted') > noted) return false;
  const outcome = usable(proof.outcome);
  const attemptId = attemptOf(proof);
  const cameBack = outcome?.state === 'emailed' && row.evidence.some((e) => e.kind === 'contrary' && e.messageId);
  return (attemptId !== null && row.attemptId !== null && attemptId !== row.attemptId)
    || (SENT.includes(outcome?.state) && !cameBack)
    || (row.state === 'rejected' && outcome?.state !== 'rejected')
    || (row.state === 'aborted' && proof.mayHaveActed);
}

// Whether mail says an attempt went through. A mail system's delivery notice
// does not, once a later one says the message came back.
export function answered(replies, applicationId) {
  const mine = replies.filter((reply) => reply.match === 'matched' && reply.applicationId === applicationId);
  const cameBack = Math.max(...mine.filter((reply) => reply.kind === 'bounce').map((reply) => Date.parse(reply.receivedAt)));
  return mine.some((reply) => reply.kind !== 'bounce' && !(reply.kind === 'delivery' && Date.parse(reply.receivedAt) < cameBack));
}
