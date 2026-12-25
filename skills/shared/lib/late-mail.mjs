// Mail that an attempt went through can come after it was recorded as not sent. So a
// job goes out again, or another role at its employer in its place, only once this
// run has looked for that mail. What it looked for is kept beside the lock on this
// machine and goes with it. The time is the script's own.
import { realpathSync } from 'node:fs';
import { madeAt } from './evidence.mjs';
import { samePosting } from './history.mjs';
import { keepWithLock, keptWithLock } from './local-lock.mjs';
import { readProof } from './proof.mjs';
import { currentAttempt, NEVER_DISPATCHED, RESOLVED_NEGATIVE } from './states.mjs';

const FILE = 'mail.json';
export const CHECK_MAIL = 'Mail has not been checked in this run for a late answer to an earlier attempt at this employer, so nothing goes out there yet.';

const holder = ({ owner, root, profile }) => ({ deviceId: owner.deviceId, runId: owner.runId, root: realpathSync(root), mailbox: profile.mailbox });
function kept(context) {
  const found = keptWithLock(context.binding.sheetId, FILE, { root: context.lockRoot });
  const own = found && Object.entries(holder(context)).every(([key, value]) => found[key] === value);
  return own ? found : { ...holder(context), looked: {}, tried: false, pending: null };
}
const keep = (context, value) => keepWithLock(context.binding.sheetId, FILE, value, { root: context.lockRoot });

export const mayHaveAnswer = (row) => RESOLVED_NEGATIVE.includes(row.state) && Boolean(row.attemptedAt);
// Whether this run could not search all the mail it had to.
export const mailTried = (context) => kept(context).tried;

// Jobs that may still go out: not sent, picked, and possible to repeat here.
function goingOn({ store, root, owner }) {
  return store.jobs.filter((job) => {
    if (!job.selected || job.dismissed || job.listId === null || job.verification !== 'verified') return false;
    const { row } = currentAttempt(store.applications.filter((one) => one.jobId === job.jobId));
    if (!row) return true;
    if (store.profile[`batch/${row.batchId}`]?.cancelledAt) return false;
    return NEVER_DISPATCHED.includes(row.state) && row.state !== 'aborted'
      || (RESOLVED_NEGATIVE.includes(row.state) && madeAt(row, readProof(root, row.applicationId), owner.deviceId) === 'here');
  });
}

// The attempts to look for mail about before any of these jobs goes out.
export function mailFirst(context, jobs = goingOn(context)) {
  const { store } = context;
  const rows = store.applications.filter(mayHaveAnswer);
  if (!rows.length || !jobs.length) return [];
  const { looked } = kept(context);
  const exempt = (key) => store.profile.onePerEmployer === false || store.profile.search?.employerExceptions?.includes(key);
  return rows.filter((row) => !looked[row.applicationId] && jobs.some((job) => {
    const other = store.jobs.find((one) => one.jobId === row.jobId);
    return other.jobId === job.jobId || samePosting(other, job) || (other.employerKey === job.employerKey && !exempt(job.employerKey));
  })).map((row) => row.applicationId);
}

// What `reconcile` found out. It counts once the Sheet shows what it asked to save.
export function noteLook(context, { ids, failed, states, replies }) {
  const found = kept(context);
  const { pending } = found;
  keep(context, {
    ...found, tried: found.tried || failed,
    pending: { ids: { ...pending?.ids, ...ids }, states: { ...pending?.states, ...states }, replies: [...new Set([...pending?.replies ?? [], ...replies])], at: context.now },
  });
}
export function confirmLook(context) {
  const { pending, ...found } = kept(context);
  if (!pending) return;
  const { applications, replies } = context.store;
  const saved = Object.entries(pending.states).every(([id, state]) => applications.some((row) => row.applicationId === id && row.state === state))
    && pending.replies.every((id) => replies.some((reply) => reply.replyId === id));
  const looked = saved ? Object.fromEntries(Object.entries(pending.ids).map(([id, by]) => [id, { by, at: pending.at }])) : {};
  keep(context, { ...found, looked: { ...found.looked, ...looked }, pending: null });
}
