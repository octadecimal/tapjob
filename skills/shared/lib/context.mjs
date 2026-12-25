// What every step checks first: this machine, account, Sheet and run may write.
//
// input: { root, runId, accounts, file, tabs, interpretsInput? }, with `tabs`
// read from the Sheet after the previous step's updates were saved.
// env: { now, lockRoot? }
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { missingInput, TAB_NAMES, TapjobError } from './schema.mjs';
import { assemblePages, encodeRecord, parseTable } from './table.mjs';
import { loadStore } from './store.mjs';
import { cellUpdates } from './writes.mjs';
import { checkWriter, checkAccount, checkSheet, sheetFault, holdsLock, heartbeat, describeLock } from './writer.mjs';
import { acquireLocalLock, localLockHolder, renewLocalLock } from './local-lock.mjs';
import { isUuid } from './values.mjs';

export const refuse = (reason, more = {}) => ({ ok: false, reason, ...more });

// The refusal that names every input left out, or null. `a.b` is a part of `a`,
// named only when `a` itself is there. A missing input is never guessed.
export function lacks(input, names) {
  const at = (name) => name.split('.').reduce((value, key) => value?.[key], input);
  const gone = (name) => at(name) === undefined || at(name) === null || (typeof at(name) === 'string' && !at(name).trim());
  const missing = names.filter((name) => gone(name) && !(name.includes('.') && gone(name.slice(0, name.lastIndexOf('.')))));
  return missing.length ? missingInput(missing) : null;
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

// The first problem already proven by what a step was given, however much else
// it lacks: { about, refusal }, or null. Whoever is about to answer `missing`
// asks here first, because a real problem is for the person and never waits for
// the agent to add something. `about` is account, sheet, writer, setup or tabs.
//
// What needs a tab that is not there, such as which account is the right one, is
// not proven. mailbox: for a setup that knows it without the Sheet. A skill that
// does not need this machine to be the writer, or setup to be finished, says so.
export function proven(input, binding, { writer = true, setup = true, tabs = TAB_NAMES, mailbox } = {}) {
  const wrong = (about, check) => (check && !check.ok && !check.missing ? { about, refusal: check } : null);
  // Loads these tabs, or says what is wrong in them. Not read whole, or changed
  // meanwhile, is nothing wrong.
  const load = (names) => {
    try {
      return { store: loadStore(input, { tabs: names }) };
    } catch (error) {
      if (!(error instanceof TapjobError)) throw error;
      return error.missing || error.code === 'CHANGED_READ' ? { unread: true } : { fault: wrong('tabs', refuse(error.message, { code: error.code })) };
    }
  };
  const { store, fault } = load(['Profile']);
  if (fault) return fault;
  const profile = store?.profile;
  const right = mailbox ?? profile?.mailbox;
  const accounts = Array.isArray(input?.accounts) ? input.accounts : [];
  const found = (right || accounts.length > 1 ? wrong('account', checkAccount(right, accounts)) : null) ?? wrong('sheet', sheetFault(binding, input?.file, right));
  if (found || !profile) return found;
  if (binding && writer && !checkWriter(binding, profile).ok) return wrong('writer', checkWriter(binding, profile));
  if (binding && profile.profileId && binding.profileId !== profile.profileId) return wrong('sheet', refuse('This machine is bound to another profile.'));
  if (!profile.setupComplete) return setup ? wrong('setup', refuse('Setup is not finished.')) : null;
  const read = {};
  for (const tab of tabs) {
    try {
      parseTable(tab, assemblePages(tab, input.tabs[tab]?.pages));
      read[tab] = true;
    } catch (error) {
      if (!(error instanceof TapjobError)) throw error;
      if (!error.missing && error.code !== 'CHANGED_READ') return wrong('tabs', refuse(error.message, { code: error.code }));
    }
  }
  return tabs.every((tab) => read[tab]) ? load(tabs).fault ?? null : null;
}

// The same for a step that finds its binding in the data project.
export function problem(input) {
  if (typeof input?.root !== 'string' || !input.root.trim()) return proven(input)?.refusal ?? null;
  const found = readBinding(input.root);
  return found.ok ? proven(input, found.binding)?.refusal ?? null : found;
}
// A result as it is, unless it names something missing beside a real problem.
const provenFirst = (input, result) => (result.missing ? problem(input) ?? result : result);

// Everything except the locks.
export const openSheet = (input, env) => provenFirst(input, readSheet(input, env));

function readSheet(input, env) {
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
    return refuse(error.message, { code: error.code, ...(error.missing && { missing: error.missing }) });
  }
  const { profile } = store;
  if (!profile.setupComplete) return refuse('Setup is not finished.');
  for (const check of [checkWriter(binding, profile), checkAccount(profile.mailbox, input.accounts ?? []), checkSheet(binding, input.file, profile.mailbox)]) {
    if (!check.ok) return check;
  }
  const options = { interpretsInput: input.interpretsInput === true };
  return {
    ok: true, root: input.root, lockRoot: env.lockRoot, binding, store, profile, now: env.now, owner: { deviceId: binding.deviceId, runId: input.runId },
    update: (tab, id, changes) => cellUpdates(tab, tables[tab], id, changes, options),
    append: (tab, record) => ({ tab, record, values: encodeRecord(tab, record, values[tab][0], options) }),
  };
}

// When the run that holds the lock last did something, in the person's own time.
export function lastActivity(lock, { now, timeZone }) {
  const at = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(new Date(lock.heartbeat));
  return `It was last active ${at}, ${describeLock(lock, { now }).minutes} minutes ago.`;
}

// Whether this run holds both locks and may go on. `lost: true` when it does not
// hold one of them: then it writes nothing any more, here or in the Sheet.
//
// A run that was quiet for too long, or that is `ending` because it was, only
// takes a `late` step, one that records what it already did or ends it. Such a
// step first claims the lock on this machine anew and answers with the `revival`
// to save in the Sheet. Nobody can take over from then on.
export function holdLocks({ profile, owner, sheetId }, env, { late = false } = {}) {
  const options = { root: env.lockRoot, now: env.now };
  const lost = () => refuse('This run does not hold the lock on this machine.', { lost: true });
  const mine = () => {
    const local = localLockHolder(sheetId, options);
    return local?.deviceId === owner.deviceId && local?.runId === owner.runId;
  };
  if (!mine()) return lost();
  if (!holdsLock(profile, owner)) return refuse('This run does not hold the lock on the Sheet.', { lost: true });
  const { lock } = profile;
  if (Date.parse(lock.heartbeat) > Date.parse(env.now)) return refuse('The lock was refreshed in the future. Check this machine’s clock.');
  const quiet = describeLock(lock, { now: env.now }).state !== 'active';
  if ((quiet || lock.ending) && !late) {
    return refuse(`This run was quiet for too long. It can only record what it already did and stop. Then start another. ${lastActivity(lock, { now: env.now, timeZone: profile.timeZone })}`);
  }
  if (quiet) return renewLocalLock(sheetId, owner, options).ok ? { ok: true, revival: { ...lock, heartbeat: env.now, ending: true } } : lost();
  // Every step counts as activity, so another run never takes this for a dead one.
  acquireLocalLock(sheetId, owner, options);
  return mine() ? { ok: true } : lost();
}

export const COME_BACK = 'This run was quiet for too long and first has to show that it is back.';

// The locks too. `after` is the time an earlier step gave the lock refresh it
// asked for: a Sheet that does not show it was read too early, or not saved.
// `needs` names the inputs this step adds. `late`: see holdLocks. Such a step is
// refused with `again: true` once: it is run again when its `updates` are saved.
// `held: true` on a refusal says that both locks are this run's all the same.
export function openRun(input, env, { after, needs = [], late = false } = {}) {
  const gap = lacks(input, ['root', 'runId', ...READS, ...needs]);
  if (gap) return provenFirst(input, gap);
  if (!isUuid(input?.runId)) return refuse('No run has been started.');
  const context = openSheet(input, env);
  if (!context.ok) return context;
  const { profile, owner, binding } = context;
  const holds = holdLocks({ profile, owner, sheetId: binding.sheetId }, env, { late });
  if (!holds.ok) return holds;
  if (holds.revival) {
    return refuse(`${COME_BACK} Save \`updates\`, read everything again and run this same step again.`, {
      again: true, held: true, updates: context.update('Profile', 'lock', { value: JSON.stringify(holds.revival), updatedAt: env.now }),
    });
  }
  if (after && !(Date.parse(profile.lock.heartbeat) >= Date.parse(after))) return refuse('The last save is not in the Sheet yet. Read it again.', { held: true });
  return { ...context, late: profile.lock.ending };
}

// Whether proof may still be added on this machine when `openRun` could not open
// the Sheet: the lock here is this run's, claimed anew, and the Sheet, if it can
// be read at all, shows no other holder.
export function holdsHere(input, env) {
  const { binding } = readBinding(input.root);
  if (!binding) return false;
  const owner = { deviceId: binding.deviceId, runId: input.runId };
  try {
    if (!holdsLock(loadStore({ tabs: input.tabs }, { tabs: ['Profile'] }).profile, owner)) return false;
  } catch (error) {
    if (!(error instanceof TapjobError)) throw error;
  }
  return renewLocalLock(binding.sheetId, owner, { root: env.lockRoot, now: env.now }).ok;
}

// The lock refresh that goes with every save.
export function beat(context) {
  const { value } = heartbeat(context.profile, context.owner, context.now);
  return context.update('Profile', 'lock', { value: JSON.stringify(value), updatedAt: context.now });
}
