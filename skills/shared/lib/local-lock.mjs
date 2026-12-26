// Exclusive per-Sheet lock on this machine, shared by every project folder.
// Creating the directory is the claim. Nothing here expires it: the folder's
// time is when its holder was last active, and the caller judges the age.
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sha256 } from './digest.mjs';

export const LOCK_ROOT = join(homedir(), '.tapjob', 'locks');
const place = (sheetId, root = LOCK_ROOT) => ({ root, dir: join(root, sha256(sheetId).slice(0, 32)) });

// Windows refuses a file for a moment while another process replaces or scans it.
export const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export function whileHeld(run) {
  for (let tries = 1; ; tries += 1) {
    try {
      return run();
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || tries >= 10) throw error;
      pause(25);
    }
  }
}

const named = (value) => typeof value === 'string' && value !== '';

const same = (a, b) => Boolean(a && b) && a.deviceId === b.deviceId && a.runId === b.runId;

// owner.json names the first holder. A later file takes over from the one before
// it and carries that holder's name, so each step is followed at most once: by
// another run, by the same one renewing its claim, or by the mark that it let go.
const successor = (dir, step, holder) => join(dir, `${step}-${sha256(`${holder.deviceId}\u0000${holder.runId}`).slice(0, 32)}.json`);

function lastOwner(dir) {
  const read = (path) => {
    const owner = JSON.parse(readFileSync(path, 'utf8'));
    if (!named(owner?.deviceId) || !named(owner.runId)) throw new Error('No owner');
    return owner;
  };
  try {
    let holder = read(join(dir, 'owner.json'));
    let step = 1;
    for (let next = successor(dir, step, holder); existsSync(next); next = successor(dir, step, holder)) {
      holder = read(next);
      step += 1;
    }
    return { holder, step };
  } catch {
    return { holder: null };
  }
}
const holderOf = (dir) => lastOwner(dir).holder;

function touch(dir, now) {
  const at = now === undefined ? new Date() : new Date(now);
  utimesSync(dir, at, at);
}

// Asking again as the holder counts as activity.
export function acquireLocalLock(sheetId, { deviceId, runId }, options = {}) {
  const { root, dir } = place(sheetId, options.root);
  mkdirSync(root, { recursive: true });
  try {
    mkdirSync(dir);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const holder = holderOf(dir);
    if (same(holder, { deviceId, runId })) touch(dir, options.now);
    return { ok: false, holder, dir };
  }
  writeFileSync(join(dir, 'owner.json'), JSON.stringify({ deviceId, runId }), { flag: 'wx' });
  touch(dir, options.now);
  // From here on its lock counts, so a crash before its word is gone lets nobody in.
  if (!takeBackWord(dir, { deviceId, runId })) {
    rmSync(dir, REMOVE);
    return { ok: false, holder: null, dir: overFile(dir) };
  }
  return { ok: true, dir };
}

// Who holds the lock now, without claiming it. null when it is free or its owner
// cannot be read.
export const localLockHolder = (sheetId, options = {}) => holderOf(place(sheetId, options.root).dir);

// The same with its last activity: { holder, step, at, minutes, dir }, or null
// when it is free. No holder means its owner cannot be read. The step is read
// before the time, so a takeover that passes it never acts on an outdated time.
export function localLockState(sheetId, { root, now } = {}) {
  const { dir } = place(sheetId, root);
  const { holder, step } = lastOwner(dir);
  const found = statSync(dir, { throwIfNoEntry: false });
  if (!found) return null;
  const minutes = Math.floor(((now === undefined ? Date.now() : Date.parse(now)) - found.mtimeMs) / 60000);
  return { holder, step, at: found.mtime.toISOString(), minutes: Math.max(0, minutes), dir };
}

// A small record that lasts as long as the lock. Its writer says in it whose it is,
// since a takeover keeps the folder. One that cannot be read is none.
export function keepWithLock(sheetId, name, value, options = {}) {
  const { dir } = place(sheetId, options.root);
  const { mtime } = statSync(dir);
  writeFileSync(join(dir, name), JSON.stringify(value));
  // The folder's time is the holder's last activity and nothing else.
  utimesSync(dir, mtime, mtime);
}
export function keptWithLock(sheetId, name, options = {}) {
  try {
    const value = JSON.parse(readFileSync(join(place(sheetId, options.root).dir, name), 'utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

// Whether this run holds any lock here, whatever it is for.
export const holdsLocalLock = (runId, { root = LOCK_ROOT } = {}) => existsSync(root) && readdirSync(root).some((name) => holderOf(join(root, name))?.runId === runId);

// What this run last found out about the Sheet's file, kept in its lock: it goes
// with the lock, and another run never sees it. A full check notes it, and it is
// emptied in place, so that forgetting does not count as activity.
const noted = (dir) => join(dir, 'checked.json');
export function noteChecked(sheetId, owner, found, options = {}) {
  const { dir } = place(sheetId, options.root);
  if (!same(holderOf(dir), owner)) return;
  writeFileSync(noted(dir), JSON.stringify({ deviceId: owner.deviceId, runId: owner.runId, ...found }));
  touch(dir, options.now);
}
export function lastChecked(sheetId, owner, options = {}) {
  const { dir } = place(sheetId, options.root);
  if (!same(holderOf(dir), owner)) return null;
  try {
    const found = JSON.parse(readFileSync(noted(dir), 'utf8'));
    return same(found, owner) ? found : null;
  } catch {
    return null;
  }
}
export function forgetChecked(sheetId, owner, options = {}) {
  const { dir } = place(sheetId, options.root);
  if (same(holderOf(dir), owner) && existsSync(noted(dir))) writeFileSync(noted(dir), '{}');
}

// Replaces a dead run's claim in one step, so that of two runs that both saw
// it only one gets it. The caller has established that the run stopped, and
// passes the `step` it saw, so a run that came back since keeps its lock.
export function takeOverLocalLock(sheetId, from, { deviceId, runId }, options = {}) {
  const { root, dir } = place(sheetId, options.root);
  const owner = { deviceId, runId };
  const lost = () => ({ ok: false, holder: holderOf(dir), dir });
  const { holder, step } = lastOwner(dir);
  if (![deviceId, runId].every(named) || !holder || !same(holder, from) || (options.step ?? step) !== step) return lost();
  const draft = join(root, `${randomUUID()}.tmp`);
  writeFileSync(draft, JSON.stringify(owner), { flag: 'wx' });
  try {
    options.beforeClaim?.();
    // Fails when the file exists, and is never seen half written.
    linkSync(draft, successor(dir, step, holder));
  } catch (error) {
    if (!['EEXIST', 'ENOENT'].includes(error.code)) throw error;
    return lost();
  } finally {
    rmSync(draft, { force: true });
  }
  // The folder may have been released and claimed anew in between.
  if (!same(holderOf(dir), owner)) return lost();
  touch(dir, options.now);
  return { ok: true, dir };
}

// A run that was quiet long enough to be taken over claims its own lock anew, in
// competition with whoever takes it over. The time goes first: from then on
// nobody finds the lock old.
export function renewLocalLock(sheetId, owner, options = {}) {
  const { dir } = place(sheetId, options.root);
  const { holder, step } = lastOwner(dir);
  if (!same(holder, owner) || !takeBackWord(dir, owner)) return { ok: false, holder, dir };
  touch(dir, options.now);
  return takeOverLocalLock(sheetId, holder, owner, { ...options, step });
}

const REMOVE = { recursive: true, maxRetries: 10, retryDelay: 25 };
// A run's own word that it is over, see `releaseLocalLock`. It ends when that run takes
// its lock again. False when one may still stand. That of another run is left.
const overFile = (dir) => `${dir}.over.json`;
const overRun = (dir) => JSON.parse(whileHeld(() => readFileSync(overFile(dir), 'utf8')));
function takeBackWord(dir, owner) {
  try {
    if (!same(overRun(dir), owner)) return true;
  } catch (error) {
    if (error.code === 'ENOENT') return true;
  }
  try {
    whileHeld(() => rmSync(overFile(dir), { force: true }));
    return true;
  } catch {
    return false;
  }
}

// The lock in the Sheet as it still counts. That of a run that let go on this machine
// itself, and has not taken its lock here again, is only a cell nobody could clear.
// Whoever goes on over it asks again once it holds the lock here: until then that run
// may have come back, planned to clear the cell and let go.
export function standingLock({ lock, writerEpoch }, sheetId, options = {}) {
  if (!lock || lock.epoch !== writerEpoch) return lock;
  const run = { deviceId: lock.device, runId: lock.run };
  const { dir } = place(sheetId, options.root);
  try {
    return same(overRun(dir), run) && !same(holderOf(dir), run) ? undefined : lock;
  } catch {
    return lock;
  }
}

// Only a named owner releases, and only a lock whose holder can be read and
// matches. A folder with no readable owner is never cleared here. `unread`: the Sheet
// may still show this run, which it could not clear there. Its word that it is over
// is kept, so that the next run need not wait for it (standingLock). Not when it was
// about to clear the lock there: that save could still land on the next run's.
export function releaseLocalLock(sheetId, owner, options = {}) {
  const { dir } = place(sheetId, options.root);
  const holder = holderOf(dir);
  const { deviceId, runId } = owner ?? {};
  if (!named(deviceId) || !named(runId) || !same(holder, { deviceId, runId })) return { ok: false, holder, dir };
  // Before the lock goes, so that at no time it is free and the word still stands.
  if (!options.unread && !takeBackWord(dir, holder)) return { ok: false, holder, dir };
  // One that cannot be read may be its own.
  const clearing = existsSync(join(dir, CLEARING)) && same(keptWithLock(sheetId, CLEARING, options) ?? holder, holder);
  // Marked as let go first. A run that has just taken over keeps its lock.
  const gone = takeOverLocalLock(sheetId, holder, { deviceId, runId: randomUUID() }, options);
  if (!gone.ok) return gone;
  if (options.unread && !clearing) {
    try {
      whileHeld(() => writeFileSync(overFile(dir), JSON.stringify({ deviceId, runId })));
    } catch {
      // Without it the next run waits, as after any run that just stopped.
    }
  }
  rmSync(dir, REMOVE);
  return { ok: true, dir };
}
const CLEARING = 'clearing.json';
// This run is about to clear its lock in the Sheet, and still holds the one here.
export const noteClearing = (sheetId, { deviceId, runId }, options = {}) => keepWithLock(sheetId, CLEARING, { deviceId, runId }, options);
