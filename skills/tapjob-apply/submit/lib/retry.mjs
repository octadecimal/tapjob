// A fresh, linked row for a job whose last attempt is resolved as not sent.
// The old row and its proof stay as they are. The new row still goes through
// preparing, every check and its own claim.
import { currentAttempt, RESOLVED_NEGATIVE } from '../../../shared/lib/states.mjs';
import { mayStartAttempt, stopsRetry } from '../../../shared/lib/history.mjs';
import { retryOf } from '../../../shared/lib/store.mjs';
import { checkPermission } from '../../../shared/lib/answers.mjs';
import { digestOf, uuidFrom } from '../../../shared/lib/digest.mjs';
import { openRun, beat, refuse } from '../../../shared/lib/context.mjs';
import { answered, conflicts, disputed, madeAt, reopened, unfinished } from '../../../shared/lib/evidence.mjs';
import { mailFirst, refuseForMail } from '../../../shared/lib/late-mail.mjs';
import { readProof, savedManifest, scanProof } from '../../../shared/lib/proof.mjs';
import { DAILY_MAIL_LIMIT, localDay, mailUsed, nextDay } from './mail.mjs';
import { planReadableUpdates } from '../../../shared/lib/readable-status.mjs';

const withBefore = (before) => (before.length ? { before } : {});

const BY_HAND = 'Tapjob cannot send this application again. The person can apply by hand on the employer’s site and tell Tapjob, which records it.';

// input adds { applicationId, manifest }: the attempt to follow and the manifest
// it was claimed with.
export function planRetry(input, env) {
  const context = openRun(input, env, { needs: ['applicationId'] });
  if (!context.ok) return context;
  const { store, profile, root, now } = context;
  if (unfinished(context).length) return refuse('An earlier attempt is not finished. Check its result first.', { reconcile: true });
  if (conflicts(store.applications).length) return refuse('Two attempts for one job may both have gone out. Check that job first.', { reconcile: true });
  const last = store.applications.find((row) => row.applicationId === input.applicationId);
  if (!last) return refuse('There is no such application.');
  if (!RESOLVED_NEGATIVE.includes(last.state)) return refuse('Only an attempt that is known not to have gone through can be tried again.');
  const rows = store.applications.filter((row) => row.jobId === last.jobId);
  if (currentAttempt(rows).row !== last || rows.some((row) => retryOf(row) === last.applicationId) || !mayStartAttempt(rows)) return refuse('Another attempt already follows this one.');
  if (rows.some((row) => reopened(row) || disputed(row, readProof(root, row.applicationId)))) return refuse('Other evidence says an earlier attempt may have gone through.', { reconcile: true });
  if (rows.some((row) => answered(store.replies, row.applicationId))) {
    return refuse('The employer answered an earlier attempt, so it did go through.');
  }

  const job = store.jobs.find((j) => j.jobId === last.jobId);
  const batch = profile[`batch/${last.batchId}`];
  if (!batch.ready || batch.cancelledAt || !job.selected || job.dismissed) return refuse('This job is no longer approved.');
  if (job.verification !== 'verified') return refuse('This posting is not recorded as open.');
  if (stopsRetry(store, last, now)) return refuse('Prior history or another application rules this job out.');

  const proof = readProof(root, last.applicationId);
  const made = madeAt(last, proof, context.owner.deviceId);
  if (made === 'elsewhere') return refuse(`That attempt was made on another computer, so it is never repeated on this one. ${BY_HAND}`, { otherComputer: true });
  if (made !== 'here') return refuse(`The record of that attempt on this computer is missing or cannot be trusted. ${BY_HAND}`);

  // The claim names its manifest, which was checked to list every permission used.
  const manifest = input.manifest === undefined ? savedManifest(root, last.applicationId) : input.manifest;
  if (!manifest) return refuse(`The preparation of that attempt is not on this computer any more. ${BY_HAND}`);
  if (proof.begun?.manifest !== digestOf(manifest)) return refuse('The manifest of the earlier attempt is needed, unchanged.');
  const allowed = ({ kind }) => checkPermission(profile, kind, { now, jurisdiction: manifest.jurisdiction, recipient: job.employerKey }).allowed;
  if (!manifest.permissions.every(allowed)) return refuse('A permission this application needs is turned off or does not cover it.');
  if (last.channel === 'email') {
    const day = localDay(now, profile.timeZone);
    if (mailUsed({ store, proofs: scanProof(root), day }) >= DAILY_MAIL_LIMIT) return refuse(`${DAILY_MAIL_LIMIT} application emails are already counted today. Try again on ${nextDay(day)} or later.`);
  }

  const late = mailFirst(context, [job]);
  if (late.length) return refuseForMail(context, late);

  const record = {
    // Derived from the old ID, so a lost answer cannot create two retries.
    applicationId: uuidFrom(`retry of ${last.applicationId}`), jobId: last.jobId, batchId: last.batchId, runId: null, attemptId: null,
    channel: last.channel, destination: last.destination, state: 'queued', blockers: [], answerIds: last.answerIds, nextAction: '',
    referencesUsed: [], proofDevice: null, proofPath: '', letterPath: '', attemptedAt: null, mailDay: null,
    evidence: [{ at: now, kind: 'retryOf', applicationId: last.applicationId, detail: `Follows an attempt recorded as ${last.state}` }],
    replyState: '', updatedAt: now,
  };
  const afterStore = { ...store, applications: [...store.applications, record] };
  const readable = planReadableUpdates(store, afterStore, context.update);
  return { ok: true, applicationId: record.applicationId, ...withBefore(readable.before), appends: [context.append('Applications', record)], updates: [...readable.after, ...beat(context)] };
}
