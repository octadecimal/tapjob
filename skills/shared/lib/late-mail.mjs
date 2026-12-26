// Mail that an attempt went through can come after it was recorded as not sent. So a
// job goes out again, or another role at its employer in its place, only once this
// run has looked for that mail. What it looked for is kept beside the lock on this
// machine and goes with it. The time is the script's own.
import { realpathSync } from 'node:fs';
import { readBinding, refuse } from './context.mjs';
import { madeAt } from './evidence.mjs';
import { samePosting } from './history.mjs';
import { keepWithLock, keptWithLock } from './local-lock.mjs';
import { readProof } from './proof.mjs';
import { currentAttempt, NEVER_DISPATCHED, RESOLVED_NEGATIVE } from './states.mjs';

const FILE = 'mail.json';
const ASK = 'A message may be about an earlier attempt at this employer. Ask the person whether it is.';
const CHECK_MAIL = 'Mail has not been checked in this run for a late answer to an earlier attempt at this employer, so nothing goes out there yet.';

const holder = ({ owner, root, profile }) => ({ deviceId: owner.deviceId, runId: owner.runId, root: realpathSync(root), mailbox: profile.mailbox });
function kept(context) {
  const found = keptWithLock(context.binding.sheetId, FILE, { root: context.lockRoot });
  const own = found && Object.entries(holder(context)).every(([key, value]) => found[key] === value);
  return own ? found : { ...holder(context), looked: {}, tried: false, pending: null };
}
const keep = (context, value) => keepWithLock(context.binding.sheetId, FILE, value, { root: context.lockRoot });

export const NOT_ABOUT = 'personMailNotAbout';
export const mayHaveAnswer = (row) => RESOLVED_NEGATIVE.includes(row.state) && Boolean(row.attemptedAt);

// Messages that may be about this attempt, as nobody could tell which one they are
// about. The person says it, or said it about another attempt.
export function openMail(replies, rows, row) {
  return replies.filter((reply) => reply.match === 'ambiguous' && reply.kind !== 'bounce'
    && reply.evidence.some((e) => e.applicationId === row.applicationId)
    && !row.evidence.some((e) => e.kind === NOT_ABOUT && e.replyId === reply.replyId)
    && !rows.some((one) => one.evidence.some((e) => e.messageId === reply.messageId)));
}
const openFor = ({ store }, row) => openMail(store.replies, store.applications, row);
const rowOf = ({ store }, id) => store.applications.find((row) => row.applicationId === id);

// What `mailFirst` found, with what to ask about it.
export function heldByMail(context, ids) {
  const askAbout = ids.flatMap((id) => openFor(context, rowOf(context, id)).map((reply) => {
    const job = context.store.jobs.find((one) => one.jobId === rowOf(context, id).jobId);
    return { applicationId: id, employer: job.employer, title: job.title, messageId: reply.messageId, from: reply.evidence.find((e) => e.from)?.from ?? null, receivedAt: reply.receivedAt };
  }));
  return ids.length ? { mailFirst: ids, ...(askAbout.length && { askAbout }) } : {};
}
export const refuseForMail = (context, ids) => refuse(ids.every((id) => kept(context).looked[id]) ? ASK : CHECK_MAIL, { reconcile: true, ...heldByMail(context, ids) });

// Whether another search in this run would not help: only the person can tell.
export function onlyTheyKnow(context, ids) {
  const { tried, looked } = kept(context);
  return tried || ids.every((id) => looked[id]);
}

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
  return rows.filter((row) => (!looked[row.applicationId] || openFor(context, row).length > 0) && jobs.some((job) => {
    const other = store.jobs.find((one) => one.jobId === row.jobId);
    return other.jobId === job.jobId || samePosting(other, job) || (other.employerKey === job.employerKey && !exempt(job.employerKey));
  })).map((row) => row.applicationId);
}

// The search that `reconcile` was given last, for `reconciled`. null: it had none.
export function noteSearch(context, search) {
  const { complete, from, through } = search ?? {};
  keep(context, { ...kept(context), search: typeof complete === 'boolean' ? { complete, from, through } : null });
}
// A look that begins leaves nothing of the last one's search, however it ends.
export function forgetSearch(input, env) {
  const sheetId = typeof input?.root === 'string' ? readBinding(input.root).binding?.sheetId : null;
  const found = sheetId && keptWithLock(sheetId, FILE, { root: env.lockRoot });
  if (found?.search && found.runId === input.runId) keepWithLock(sheetId, FILE, { ...found, search: null }, { root: env.lockRoot });
}
export const lastSearch = (context) => kept(context).search ?? null;

// What `reconcile` found out: { applicationId: "mail" | "person" }. It counts once the Sheet shows what it asked to save.
export function noteLook(context, { ids, failed, states, replies }) {
  const found = kept(context);
  const { pending } = found;
  keep(context, {
    ...found, tried: found.tried || failed,
    pending: { ids: { ...pending?.ids, ...Object.fromEntries(Object.entries(ids).map(([id, by]) => [id, { by, at: context.now }])) }, states: { ...pending?.states, ...states }, replies: [...new Set([...pending?.replies ?? [], ...replies])] },
  });
}
export function confirmLook(context) {
  const { pending, ...found } = kept(context);
  if (!pending) return;
  const { applications, replies } = context.store;
  const saved = Object.entries(pending.states).every(([id, state]) => applications.some((row) => row.applicationId === id && row.state === state))
    && pending.replies.every((id) => replies.some((reply) => reply.replyId === id))
    && Object.entries(pending.ids).every(([id, { by, at }]) => by !== 'person' || rowOf(context, id)?.evidence.some((e) => e.kind === 'personNoConfirmation' && e.at === at));
  const looked = saved ? pending.ids : {};
  keep(context, { ...found, looked: { ...found.looked, ...looked }, pending: null });
}
