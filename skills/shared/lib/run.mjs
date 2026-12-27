// Starting, refreshing and ending a run. Each answers with the cells to save.
import { randomUUID } from 'node:crypto';
import { acquireLocalLock, localLockState, noteClearing, releaseLocalLock, standingLock, takeOverLocalLock } from './local-lock.mjs';
import { claimLock, describeLock, releaseLock, STALE_AFTER_MINUTES } from './writer.mjs';
import { isUuid } from './values.mjs';
import { openSheet, openRun, beat, hasPendingLedger, lacks, lastActivity, misused, problem, readBinding, readsFor, refuse, remember } from './context.mjs';
import { unfinished, usable } from './evidence.mjs';
import { scanProof } from './proof.mjs';
import { mailFirst } from './late-mail.mjs';
import { planReadableUpdates } from './readable-status.mjs';

const withBefore = (before) => (before.length ? { before } : {});

// takeover: { runId, personConfirmedStopped: true } continues after a run that
// died on this machine. A person has checked that it really stopped. Its
// attempts still block every new one until they are reconciled. `staleRun` names
// the run to ask about, and is given only when it can be taken over.
export function start(input, env) {
  const context = openSheet(input, env, { full: true });
  if (!context.ok) return context;
  const { profile, binding } = context;
  const lock = standingLock(profile, binding.sheetId, { root: env.lockRoot });
  // An empty one is none: the run names itself.
  const runId = input.runId || randomUUID();
  if (!isUuid(runId)) return misused('A run needs a UUID.');
  const takeover = input.takeover?.personConfirmedStopped === true && isUuid(input.takeover.runId) ? input.takeover : null;

  const options = { root: env.lockRoot, now: env.now };
  const owner = { deviceId: binding.deviceId, runId };
  const held = localLockState(binding.sheetId, options);
  if (held && !held.holder) return refuse(`A lock on this machine cannot be read. Ask whoever set up Tapjob to delete ${held.dir} after checking nothing is running.`);
  if (lock || held) {
    // The Sheet and this machine may each show a later activity than the other.
    const latest = { heartbeat: [lock?.heartbeat, held?.at].filter(Boolean).reduce((a, b) => (Date.parse(a) > Date.parse(b) ? a : b)) };
    const active = lastActivity(latest, { now: env.now, timeZone: profile.timeZone });
    if (lock && (lock.device !== binding.deviceId || lock.epoch !== profile.writerEpoch)) {
      return refuse(`The lock belongs to another machine or an earlier writer. ${active} Finish or stop that run there. If that machine is gone, ask whoever set up Tapjob to recover the writer.`);
    }
    const { state, minutes } = describeLock(latest, { now: env.now });
    if (state !== 'stale') return refuse(`Another run holds the lock. ${active} Let it finish, or close it. Start again in ${STALE_AFTER_MINUTES - minutes} minutes.`);
    // The local lock may be from an earlier try at taking over from that run.
    const staleRun = lock?.run ?? held.holder.runId;
    if (takeover?.runId !== staleRun) return refuse(`A stale lock needs a person to check it. ${active}`, { staleRun });
  }
  if (profile.lock?.run === runId || held?.holder.runId === runId) return misused('A new run needs its own ID.');
  const local = held ? takeOverLocalLock(binding.sheetId, held.holder, owner, { ...options, step: held.step }) : acquireLocalLock(binding.sheetId, owner, options);
  if (!local.ok) return refuse('Another run has just taken the lock on this machine. Let it finish.');
  if (!lock && standingLock(profile, binding.sheetId, options)) {
    releaseLocalLock(binding.sheetId, owner, options);
    return refuse('The run that was over has just taken its lock again to clear it. Wait a minute, then read the Sheet again.');
  }
  remember(context, runId, env);

  const claimed = claimLock({ binding, profile: { ...profile, lock: undefined }, runId, now: env.now });
  const cells = { value: JSON.stringify(claimed.value), updatedAt: env.now };
  const known = context.store.profileRows.some((row) => row.key === 'lock');
  return {
    ok: true, runId,
    updates: known ? context.update('Profile', 'lock', cells) : [],
    appends: known ? [] : [context.append('Profile', { key: 'lock', scope: '', source: 'tapjob', ...cells })],
    unfinished: unfinished(context),
    // Attempts to look for mail about before their job, or their employer, goes on.
    mailFirst: mailFirst({ ...context, owner }),
  };
}

export function heartbeat(input, env) {
  const context = openRun(input, env, { tabs: ['Profile'], allowPendingLedger: true });
  return context.ok ? { ok: true, updates: beat(context) } : context;
}

// A run may always end itself, also after it was quiet for too long.
export function stop(input, env) {
  const context = openRun(input, env, { late: true, allowPendingLedger: true });
  if (!context.ok) return context;
  const { value } = releaseLock(context.profile, context.owner);
  noteClearing(context.binding.sheetId, context.owner, { root: env.lockRoot });
  const readable = context.version === 2 && hasPendingLedger(input.root, context.owner.runId, env.session)
    ? { before: [], after: [] }
    : planReadableUpdates(context.store, context.store, context.update);
  return {
    ok: true,
    ...withBefore(readable.before),
    updates: [...readable.after, ...context.update('Profile', 'lock', { value, updatedAt: env.now })],
    unfinished: unfinished(context),
  };
}

// A run that cannot read the Sheet ends itself here alone. It stays blocked by what it
// left open, and the Sheet shows its lock until the next run replaces it.
function stoppedUnread(input, env) {
  const gap = lacks(input, ['root', 'runId']);
  if (gap) return gap;
  const found = readBinding(input.root);
  if (!found.ok) return found;
  const { sheetId, deviceId } = found.binding;
  const isOwn = ({ begun }) => (usable(begun)?.runId ?? input.runId) === input.runId;
  if (scanProof(input.root).some((proof) => proof.open && isOwn(proof))) return refuse('An attempt of this run is still open, so it keeps its lock. Read the Sheet again and record what came of it first.');
  return releaseLocalLock(sheetId, { deviceId, runId: input.runId }, { root: env.lockRoot, unread: true }).ok ? { ok: true } : refuse('This run does not hold the lock on this machine.');
}

// The local lock goes last, once the Sheet no longer shows this run.
export function stopped(input, env) {
  if (input?.unread === true) return stoppedUnread(input, env);
  const gap = lacks(input, ['root', 'runId', ...readsFor(input, env)]);
  if (gap) return problem(input, { versions: env?.versions }) ?? gap;
  const context = openSheet(input, env, { released: true, tabs: ['Profile'] });
  if (!context.ok) return context;
  if (!isUuid(input.runId)) return misused('No run has been started.');
  if (context.profile.lock?.run === input.runId) return misused('The Sheet still shows this run. Save the released lock first.');
  const released = releaseLocalLock(context.binding.sheetId, context.owner, { root: env.lockRoot });
  return released.ok ? { ok: true } : refuse('This run does not hold the lock on this machine.');
}
