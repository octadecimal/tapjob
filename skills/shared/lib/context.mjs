// What every step checks first: this machine, account, Sheet and run may write.
//
// input: { root, runId, accounts, file, tabs, interpretsInput? }, with `tabs`
// read from the Sheet after the previous step's updates were saved.
// env: { now, lockRoot? }
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { TAB_NAMES, TapjobError } from './schema.mjs';
import { assemblePages, encodeRecord, parseTable } from './table.mjs';
import { loadStore } from './store.mjs';
import { cellUpdates } from './writes.mjs';
import { checkWriter, checkAccount, checkSheet, holdsLock, heartbeat, describeLock } from './writer.mjs';
import { acquireLocalLock, localLockHolder } from './local-lock.mjs';
import { isUuid } from './values.mjs';

export const refuse = (reason, more = {}) => ({ ok: false, reason, ...more });

// The refusal that names every input left out, or null. `a.b` is a part of `a`,
// named only when `a` itself is there. A missing input is never guessed.
export function lacks(input, names) {
  const at = (name) => name.split('.').reduce((value, key) => value?.[key], input);
  const gone = (name) => at(name) === undefined || at(name) === null || (typeof at(name) === 'string' && !at(name).trim());
  const missing = names.filter((name) => gone(name) && !(name.includes('.') && gone(name.slice(0, name.lastIndexOf('.')))));
  if (!missing.length) return null;
  return refuse(`Missing input: ${missing.map((name) => `\`${name}\``).join(', ')}. Add it and run this step again.`, { missing });
}

export const READS = ['accounts', 'file', 'tabs'];

const insideGit = (folder) => existsSync(join(folder, '.git')) || (dirname(folder) !== folder && insideGit(dirname(folder)));

function readBinding(root) {
  if (typeof root !== 'string' || !isAbsolute(root)) return refuse('The data project folder is not known.');
  if (!existsSync(root)) return refuse('The data project folder is not there.');
  if (insideGit(resolve(root)) || insideGit(realpathSync(root))) return refuse('The data project is inside a Git checkout. Proof must stay out of Git.');
  try {
    return { ok: true, binding: JSON.parse(readFileSync(join(root, '.tapjob', 'binding.json'), 'utf8').replace(/^\uFEFF/, '')) };
  } catch {
    return refuse('This machine is not set up as the writer.');
  }
}

// Everything except the locks.
export function openSheet(input, env) {
  const gap = lacks(input, ['root', ...READS]);
  if (gap) return gap;
  const found = readBinding(input.root);
  if (!found.ok) return found;
  const { binding } = found;
  let store;
  const tables = {};
  const values = {};
  try {
    store = loadStore({ tabs: input.tabs });
    for (const tab of TAB_NAMES) {
      values[tab] = assemblePages(tab, input.tabs[tab].pages);
      tables[tab] = parseTable(tab, values[tab]);
    }
  } catch (error) {
    if (!(error instanceof TapjobError)) throw error;
    return refuse(error.message, { code: error.code });
  }
  const { profile } = store;
  if (!profile.setupComplete) return refuse('Setup is not finished.');
  for (const check of [checkWriter(binding, profile), checkAccount(profile.mailbox, input.accounts ?? []), checkSheet(binding, input.file, profile.mailbox)]) {
    if (!check.ok) return check;
  }
  const options = { interpretsInput: input.interpretsInput === true };
  return {
    ok: true, root: input.root, binding, store, profile, now: env.now, owner: { deviceId: binding.deviceId, runId: input.runId },
    update: (tab, id, changes) => cellUpdates(tab, tables[tab], id, changes, options),
    append: (tab, record) => ({ tab, record, values: encodeRecord(tab, record, values[tab][0], options) }),
  };
}

// When the run that holds the lock last did something, in the person's own time.
export function lastActivity(lock, { now, timeZone }) {
  const at = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(new Date(lock.heartbeat));
  return `It was last active ${at}, ${describeLock(lock, { now }).minutes} minutes ago.`;
}

// The locks too. `after` is the time an earlier step gave the lock refresh it
// asked for: a Sheet that does not show it was read too early, or not saved.
// `needs` names the inputs this step adds. `late`: this step only records what
// this run already did, so a run that was quiet for too long may still take it
// while both locks are its own. It does not make the run active again.
export function openRun(input, env, { after, needs = [], late = false } = {}) {
  const gap = lacks(input, ['root', 'runId', ...READS, ...needs]);
  if (gap) return gap;
  if (!isUuid(input?.runId)) return refuse('No run has been started.');
  const context = openSheet(input, env);
  if (!context.ok) return context;
  const { profile, owner, binding } = context;
  const local = localLockHolder(binding.sheetId, { root: env.lockRoot });
  if (local?.deviceId !== owner.deviceId || local?.runId !== owner.runId) return refuse('This run does not hold the lock on this machine.');
  if (!holdsLock(profile, owner)) return refuse('This run does not hold the lock on the Sheet.');
  if (Date.parse(profile.lock.heartbeat) > Date.parse(env.now)) return refuse('The lock was refreshed in the future. Check this machine’s clock.');
  const quiet = describeLock(profile.lock, { now: env.now }).state !== 'active';
  if (quiet && !late) {
    return refuse(`This run was quiet for too long. It can only record what it already did and stop. Then start another. ${lastActivity(profile.lock, { now: env.now, timeZone: profile.timeZone })}`);
  }
  if (quiet) return { ...context, late: true };
  // Every step counts as activity, so another run never takes this for a dead one.
  acquireLocalLock(binding.sheetId, owner, { root: env.lockRoot, now: env.now });
  if (after && !(Date.parse(profile.lock.heartbeat) >= Date.parse(after))) return refuse('The last save is not in the Sheet yet. Read it again.');
  return context;
}

// The lock refresh that goes with every save, except in a run that is over.
export function beat(context) {
  if (context.late) return [];
  const { value } = heartbeat(context.profile, context.owner, context.now);
  return context.update('Profile', 'lock', { value: JSON.stringify(value), updatedAt: context.now });
}
