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

const named = (value) => typeof value === 'string' && value !== '';

const same = (a, b) => Boolean(a && b) && a.deviceId === b.deviceId && a.runId === b.runId;

// owner.json names the first holder. A later file takes over from the one before
// it and carries that holder's name, so each holder is followed at most once.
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
  return { ok: true, dir };
}

// Who holds the lock now, without claiming it. null when it is free or its owner
// cannot be read.
export const localLockHolder = (sheetId, options = {}) => holderOf(place(sheetId, options.root).dir);

// The same with its last activity: { holder, at, minutes, dir }, or null when it
// is free. No holder means its owner cannot be read.
export function localLockState(sheetId, { root, now } = {}) {
  const { dir } = place(sheetId, root);
  const found = statSync(dir, { throwIfNoEntry: false });
  if (!found) return null;
  const minutes = Math.floor(((now === undefined ? Date.now() : Date.parse(now)) - found.mtimeMs) / 60000);
  return { holder: holderOf(dir), at: found.mtime.toISOString(), minutes: Math.max(0, minutes), dir };
}

// Whether this run holds any lock here, whatever it is for.
export const holdsLocalLock = (runId, { root = LOCK_ROOT } = {}) => existsSync(root) && readdirSync(root).some((name) => holderOf(join(root, name))?.runId === runId);

// Replaces a dead run's claim in one step, so that of two runs that both saw
// it only one gets it. The caller has established that the run stopped.
export function takeOverLocalLock(sheetId, from, { deviceId, runId }, options = {}) {
  const { root, dir } = place(sheetId, options.root);
  const owner = { deviceId, runId };
  const lost = () => ({ ok: false, holder: holderOf(dir), dir });
  const { holder, step } = lastOwner(dir);
  if (![deviceId, runId].every(named) || !holder || !same(holder, from)) return lost();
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

// Only a named owner releases, and only a lock whose holder can be read and
// matches. A folder with no readable owner is never cleared here.
export function releaseLocalLock(sheetId, owner, options = {}) {
  const { dir } = place(sheetId, options.root);
  const holder = holderOf(dir);
  const { deviceId, runId } = owner ?? {};
  if (!named(deviceId) || !named(runId) || !same(holder, { deviceId, runId })) return { ok: false, holder, dir };
  rmSync(dir, { recursive: true, maxRetries: 10, retryDelay: 25 });
  return { ok: true, dir };
}
