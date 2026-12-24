// What every step checks first: this machine, account, Sheet and run may write.
//
// input: { root, runId, accounts, file, tabs, interpretsInput? }, with `tabs`
// read from the Sheet after the previous step's updates were saved.
// env: { now, lockRoot? }
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { TapjobError } from '../../shared/lib/schema.mjs';
import { assemblePages, encodeRecord, parseTable } from '../../shared/lib/table.mjs';
import { loadStore } from '../../shared/lib/store.mjs';
import { cellUpdates } from '../../shared/lib/writes.mjs';
import { checkWriter, checkAccount, checkSheet, holdsLock, heartbeat, describeLock } from '../../shared/lib/writer.mjs';
import { localLockHolder } from '../../shared/lib/local-lock.mjs';
import { isUuid } from '../../shared/lib/values.mjs';

export const refuse = (reason, more = {}) => ({ ok: false, reason, ...more });

function readBinding(root) {
  if (typeof root !== 'string' || !isAbsolute(root)) return refuse('The data project folder is not known.');
  if (existsSync(join(root, '.git'))) return refuse('The data project is inside a Git checkout. Proof must stay out of Git.');
  try {
    return { ok: true, binding: JSON.parse(readFileSync(join(root, '.tapjob', 'binding.json'), 'utf8').replace(/^\uFEFF/, '')) };
  } catch {
    return refuse('This machine is not set up as the writer.');
  }
}

// Everything except the locks.
export function openSheet(input, env) {
  const found = readBinding(input?.root);
  if (!found.ok) return found;
  const { binding } = found;
  let store;
  const tables = {};
  const values = {};
  try {
    store = loadStore({ tabs: input.tabs });
    for (const tab of Object.keys(input.tabs)) {
      const entry = input.tabs[tab];
      values[tab] = entry.pages ? assemblePages(tab, entry.pages) : entry.values;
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

// The locks too. `after` is the time an earlier step gave the lock refresh it
// asked for: a Sheet that does not show it was read too early, or not saved.
export function openRun(input, env, { after } = {}) {
  if (!isUuid(input?.runId)) return refuse('No run has been started.');
  const context = openSheet(input, env);
  if (!context.ok) return context;
  const { profile, owner, binding } = context;
  const local = localLockHolder(binding.sheetId, { root: env.lockRoot });
  if (local?.deviceId !== owner.deviceId || local?.runId !== owner.runId) return refuse('This run does not hold the lock on this machine.');
  if (!holdsLock(profile, owner)) return refuse('This run does not hold the lock on the Sheet.');
  if (Date.parse(profile.lock.heartbeat) > Date.parse(env.now)) return refuse('The lock was refreshed in the future. Check this machine’s clock.');
  if (describeLock(profile.lock, { now: env.now }).state !== 'active') return refuse('This run was quiet for too long. A person needs to check it before it continues.');
  if (after && !(Date.parse(profile.lock.heartbeat) >= Date.parse(after))) return refuse('The last save is not in the Sheet yet. Read it again.');
  return context;
}

// The lock refresh that goes with every save.
export function beat(context) {
  const { value } = heartbeat(context.profile, context.owner, context.now);
  return context.update('Profile', 'lock', { value: JSON.stringify(value), updatedAt: context.now });
}
