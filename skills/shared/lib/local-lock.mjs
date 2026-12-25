// Exclusive per-Sheet lock on this machine, shared by every project folder.
// Creating the directory is the claim. Nothing here expires it.
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sha256 } from './digest.mjs';

const place = (sheetId, root = join(homedir(), '.tapjob', 'locks')) => ({ root, dir: join(root, sha256(sheetId).slice(0, 32)) });

function holderOf(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'owner.json'), 'utf8'));
  } catch {
    return null;
  }
}

export function acquireLocalLock(sheetId, { deviceId, runId }, options = {}) {
  const { root, dir } = place(sheetId, options.root);
  mkdirSync(root, { recursive: true });
  try {
    mkdirSync(dir);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return { ok: false, holder: holderOf(dir), dir };
  }
  writeFileSync(join(dir, 'owner.json'), JSON.stringify({ deviceId, runId }), { flag: 'wx' });
  return { ok: true, dir };
}

// Who holds the lock now, without claiming it. null when it is free or its owner
// cannot be read.
export const localLockHolder = (sheetId, options = {}) => holderOf(place(sheetId, options.root).dir);

const named = (value) => typeof value === 'string' && value !== '';

// Only a named owner releases, and only a lock whose holder can be read and
// matches. A folder with no readable owner is never cleared here.
export function releaseLocalLock(sheetId, owner, options = {}) {
  const { dir } = place(sheetId, options.root);
  const holder = holderOf(dir);
  const { deviceId, runId } = owner ?? {};
  if (!named(deviceId) || !named(runId) || holder?.deviceId !== deviceId || holder?.runId !== runId) return { ok: false, holder, dir };
  rmSync(dir, { recursive: true });
  return { ok: true, dir };
}
