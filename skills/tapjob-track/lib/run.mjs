// Starting, refreshing and ending a run. Each answers with the cells to save.
import { randomUUID } from 'node:crypto';
import { acquireLocalLock, localLockHolder, releaseLocalLock } from '../../shared/lib/local-lock.mjs';
import { claimLock, describeLock, releaseLock } from '../../shared/lib/writer.mjs';
import { isUuid } from '../../shared/lib/values.mjs';
import { openSheet, openRun, beat, refuse } from './context.mjs';
import { scanProof } from './proof.mjs';

// takeover: { runId, personConfirmedStopped: true } continues after a run that
// died on this machine. A person has checked that it really stopped. Its
// attempts still block every new one until they are reconciled.
export function start(input, env) {
  const context = openSheet(input, env);
  if (!context.ok) return context;
  const { profile, binding } = context;
  const { lock } = profile;
  const runId = input.runId ?? randomUUID();
  if (!isUuid(runId)) return refuse('A run needs a UUID.');
  const takeover = input.takeover?.personConfirmedStopped === true && isUuid(input.takeover.runId) ? input.takeover : null;

  if (lock) {
    if (describeLock(lock, { now: env.now }).state !== 'stale') return refuse('Another run holds the lock.');
    if (!takeover) return refuse('A stale lock needs a person to check it.', { staleRun: lock.run });
    if (lock.device !== binding.deviceId || lock.epoch !== profile.writerEpoch || lock.run !== takeover.runId) return refuse('The stale lock belongs to another machine or run.', { staleRun: lock.run });
  }
  if (lock?.run === runId || takeover?.runId === runId) return refuse('A new run needs its own ID.');

  const options = { root: env.lockRoot };
  const holder = localLockHolder(binding.sheetId, options);
  if (holder && takeover && holder.deviceId === binding.deviceId && holder.runId === takeover.runId) releaseLocalLock(binding.sheetId, holder, options);
  const local = acquireLocalLock(binding.sheetId, { deviceId: binding.deviceId, runId }, options);
  if (!local.ok) return refuse('Another run holds the lock on this machine.', { staleRun: local.holder?.runId });

  const claimed = claimLock({ binding, profile: { ...profile, lock: undefined }, runId, now: env.now });
  const cells = { value: JSON.stringify(claimed.value), updatedAt: env.now };
  const known = context.store.profileRows.some((row) => row.key === 'lock');
  return {
    ok: true, runId,
    updates: known ? context.update('Profile', 'lock', cells) : [],
    appends: known ? [] : [context.append('Profile', { key: 'lock', scope: '', source: 'tapjob', ...cells })],
    unfinished: unfinished(context),
  };
}

// Attempts to reconcile before anything else is applied to.
export const unfinished = ({ root, store }) => [...new Set([
  ...scanProof(root).filter((proof) => proof.open).map((proof) => proof.applicationId),
  ...store.applications.filter((row) => row.state === 'submitting').map((row) => row.applicationId),
])];

export function heartbeat(input, env) {
  const context = openRun(input, env);
  return context.ok ? { ok: true, updates: beat(context) } : context;
}

export function stop(input, env) {
  const context = openRun(input, env);
  if (!context.ok) return context;
  const { value } = releaseLock(context.profile, context.owner);
  return { ok: true, updates: context.update('Profile', 'lock', { value, updatedAt: env.now }), unfinished: unfinished(context) };
}

// The local lock goes last, once the Sheet no longer shows this run.
export function stopped(input, env) {
  const context = openSheet(input, env);
  if (!context.ok) return context;
  if (!isUuid(input.runId)) return refuse('No run has been started.');
  if (context.profile.lock?.run === input.runId) return refuse('The Sheet still shows this run. Save the released lock first.');
  const released = releaseLocalLock(context.binding.sheetId, context.owner, { root: env.lockRoot });
  return released.ok ? { ok: true } : refuse('This run does not hold the lock on this machine.');
}
