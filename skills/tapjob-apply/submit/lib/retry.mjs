// A fresh, linked row for a job whose last attempt is resolved as not sent.
// The old row and its proof stay as they are. The new row still goes through
// preparing, every check and its own claim.
import { currentAttempt, RESOLVED_NEGATIVE } from '../../../shared/lib/states.mjs';
import { employerReservation, historyCovered, mayStartAttempt, priorAttempt } from '../../../shared/lib/history.mjs';
import { retryOf } from '../../../shared/lib/store.mjs';
import { uuidFrom } from '../../../tapjob-track/lib/ids.mjs';
import { openRun, beat, refuse } from '../../../tapjob-track/lib/context.mjs';
import { unfinished } from '../../../tapjob-track/lib/run.mjs';
import { readProof } from '../../../tapjob-track/lib/proof.mjs';

export function planRetry(input, env) {
  const context = openRun(input, env);
  if (!context.ok) return context;
  const { store, profile, root, now } = context;
  if (unfinished(context).length) return refuse('An earlier attempt is not finished. Check its result first.', { reconcile: true });
  const last = store.applications.find((row) => row.applicationId === input.applicationId);
  if (!last) return refuse('There is no such application.');
  if (!RESOLVED_NEGATIVE.includes(last.state)) return refuse('Only an attempt that is known not to have gone through can be tried again.');
  const rows = store.applications.filter((row) => row.jobId === last.jobId);
  if (currentAttempt(rows).row !== last || rows.some((row) => retryOf(row) === last.applicationId) || !mayStartAttempt(rows)) return refuse('Another attempt already follows this one.');
  if (store.replies.some((reply) => reply.match === 'matched' && reply.kind !== 'bounce' && rows.some((row) => row.applicationId === reply.applicationId))) {
    return refuse('The employer answered an earlier attempt, so it did go through.');
  }
  if (last.state === 'aborted' && readProof(root, last.applicationId).mayHaveActed) return refuse('Proof on this machine says the earlier attempt may have been sent.', { reconcile: true });

  const job = store.jobs.find((j) => j.jobId === last.jobId);
  const batch = profile[`batch/${last.batchId}`];
  if (!batch.ready || batch.cancelledAt || !job.selected || job.dismissed) return refuse('This job is no longer approved.');
  const ignore = rows.map((row) => row.applicationId);
  if (!historyCovered(profile) || priorAttempt(store, job, { ignore }) || employerReservation(store, job, { now, ignore }).reserved) {
    return refuse('Prior history or another application rules this job out.');
  }
  const record = {
    // Derived from the old ID, so a lost answer cannot create two retries.
    applicationId: uuidFrom(`retry of ${last.applicationId}`), jobId: last.jobId, batchId: last.batchId, runId: null, attemptId: null,
    channel: last.channel, destination: last.destination, state: 'queued', blockers: [], answerIds: last.answerIds, nextAction: '',
    referencesUsed: [], proofDevice: null, proofPath: '', letterPath: '', attemptedAt: null, mailDay: null,
    evidence: [{ at: now, kind: 'retryOf', applicationId: last.applicationId, detail: `Follows an attempt recorded as ${last.state}` }],
    replyState: '', updatedAt: now,
  };
  return { ok: true, applicationId: record.applicationId, appends: [context.append('Applications', record)], updates: beat(context) };
}
