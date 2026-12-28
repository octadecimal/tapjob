// What every step checks first: this machine, account, Sheet and run may write.
//
// input: { root, runId, accounts, file, tabs, interpretsInput? }, with `tabs`
// read from the Sheet after the previous step's updates were saved. Between full
// checks, a run gives `sheetId`, the ID it read the tabs from, instead of
// `accounts` and `file` (see readsFor).
// env: { now, lockRoot?, session? }, with the session of Claude Code when that is what
// runs this (claude-reads.mjs).
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { APPLICATION_HISTORY_TAB, missingInput, SCHEMA_VERSION, SCHEMA_VERSIONS, workTabsForVersion, TapjobError } from './schema.mjs';
import { assemblePages, encodeRecord, parseTable } from './table.mjs';
import { loadStore, peekSchemaVersion, simulateStore } from './store.mjs';
import { cellUpdates } from './writes.mjs';
import { checkWriter, checkAccount, checkSheet, sheetFault, holdsLock, heartbeat, describeLock, STALE_AFTER_MINUTES } from './writer.mjs';
import { acquireLocalLock, forgetChecked, isFullPath, lastChecked, localLockHolder, noteChecked, renewLocalLock, verifiedProject } from './local-lock.mjs';
import { local, mark } from './claude-files.mjs';
import { forgetMailbox } from './mailbox.mjs';
import { isUuid } from './values.mjs';

export const refuse = (reason, more = {}) => ({ ok: false, reason, ...more });
// One about how the step was called or in which order. Only the caller can put that
// right, so no screen for the person goes with it.
export const misused = (reason, more = {}) => refuse(reason, { misused: true, ...more });

// The refusal that names every input left out, or null. `a.b` is a part of `a`,
// named only when `a` itself is there. A missing input is never guessed.
export function lacks(input, names) {
  const at = (name) => name.split('.').reduce((value, key) => value?.[key], input);
  const gone = (name) => at(name) === undefined || at(name) === null || (typeof at(name) === 'string' && !at(name).trim());
  const missing = names.filter((name) => gone(name) && !(name.includes('.') && gone(name.slice(0, name.lastIndexOf('.')))));
  return missing.length ? missingInput(missing) : null;
}

const FULL = ['accounts', 'file', 'tabs'];

const insideGit = (folder) => existsSync(join(folder, '.git')) || (dirname(folder) !== folder && insideGit(dirname(folder)));

export const COPY_FOLDER_REASON = 'This folder is bound to a copy of a Sheet, so only the Sheet update command may run here.';

export function copyBindingFault(binding, { allowCopy = false } = {}) {
  if (!binding || typeof binding !== 'object') return null;
  if (binding.copy === undefined || binding.copy === false) return null;
  if (binding.copy === true) return allowCopy ? null : COPY_FOLDER_REASON;
  return 'The binding copy mark is malformed.';
}

// One shared guard for every non-migration entry point: checks the given binding,
// every folder named in the input (`root` and `project`), and the resolved current
// working directory fallback (`verifiedProject(process.cwd())`, where `retirePendingSave`
// would otherwise write for `{}`, empty, or broken JSON input). On an unmarked folder
// this returns null so nothing changes.
export function copyFolderFault(input, { allowCopy = false } = {}) {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const fromInput = copyBindingFault(input.binding, { allowCopy });
    if (fromInput) return fromInput;
    for (const folder of [input.root, input.project]) {
      if (typeof folder !== 'string' || !folder.trim() || !isFullPath(folder)) continue;
      const fault = copyBindingFault(local(folder, 'binding.json'), { allowCopy });
      if (fault) return fault;
    }
  }
  const cwdProject = verifiedProject(process.cwd());
  if (cwdProject) {
    const cwdFault = copyBindingFault(local(cwdProject, 'binding.json'), { allowCopy });
    if (cwdFault) return cwdFault;
  }
  return null;
}

export function readBinding(root, { allowCopy = false } = {}) {
  if (!isFullPath(root)) return misused('The data project folder is not known.');
  if (!existsSync(root)) return refuse('The data project folder is not there.');
  if (insideGit(resolve(root)) || insideGit(realpathSync(root))) return refuse('The data project is inside a Git checkout. Proof must stay out of Git.');
  let binding;
  try {
    binding = JSON.parse(readFileSync(join(root, '.tapjob', 'binding.json'), 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return refuse('This machine is not set up as the writer.');
  }
  const copyFault = copyBindingFault(binding, { allowCopy });
  if (copyFault) return refuse(copyFault);
  return { ok: true, binding };
}

// Whether the Sheet is in the trash or shared, only Drive says, so a run asks it in
// full when it starts, before every application, and whenever this machine's own
// clock says that the last full check was too long ago. In between, the ID, this
// run's lock and the writer in the rows just read show that it is the same Sheet.
// The record of a full check is in this run's lock, never in what the agent says. Sibling
// folders share that lock, so it counts only for the folder and the account it was made with.
const recently = (root, binding, runId, env) => {
  const found = lastChecked(binding.sheetId, { deviceId: binding.deviceId, runId }, { root: env.lockRoot });
  const same = found && found.sheetId === binding.sheetId && found.root === realpathSync(root) && Boolean(binding.mailbox) && found.mailbox === binding.mailbox;
  const minutes = same ? (Date.parse(env.now) - Date.parse(found.at)) / 60000 : NaN;
  return minutes >= 0 && minutes < STALE_AFTER_MINUTES ? found : null;
};
// The names of the reads this step needs. Whoever gives an account or a file has
// them checked as ever.
export const needsFull = (input, env) => readsFor(input, env) === FULL;
export function readsFor(input, env, { full = false } = {}) {
  if (full || !input || input.accounts !== undefined || input.file !== undefined || typeof input.root !== 'string' || !isUuid(input.runId)) return FULL;
  const { binding } = readBinding(input.root);
  return binding?.sheetId && binding.deviceId && recently(input.root, binding, input.runId, env) ? ['sheetId', 'tabs'] : FULL;
}
// After a refusal the next step checks in full again.
// mailbox: also whose mail was searched.
export function forget(input, env, { mailbox = true } = {}) {
  if (typeof input?.root !== 'string' || !isUuid(input.runId)) return;
  const { binding } = readBinding(input.root);
  if (!binding?.sheetId) return;
  forgetChecked(binding.sheetId, { deviceId: binding.deviceId, runId: input.runId }, { root: env.lockRoot });
  if (mailbox) forgetMailbox({ binding, runId: input.runId, lockRoot: env.lockRoot });
}
// Whose mail this run searches: see mailbox.mjs.
export const mailRun = ({ session, binding, root, owner, profile, now, lockRoot }) => ({ session, binding, root, runId: owner.runId, mailbox: profile.mailbox, now, lockRoot });
export const remember = ({ root, binding, profile, now }, runId, env) => noteChecked(binding.sheetId, { deviceId: binding.deviceId, runId }, { sheetId: binding.sheetId, root: realpathSync(root), mailbox: profile.mailbox, at: now }, { root: env.lockRoot, now: env.now });
const anotherSheet = (binding, sheetId) => (binding && sheetId !== undefined && sheetId !== null && sheetId !== '' && sheetId !== binding.sheetId ? refuse('This is not the bound Sheet.') : null);

// The account and the Sheet's file, or for a step between full checks what stands
// for them. `released`: the Sheet need not show this run's lock any more.
export function checkIdentity(input, { binding, profile }, env, { full = false, released = false } = {}) {
  const other = anotherSheet(binding, input.sheetId);
  if (other) return other;
  if (readsFor(input, env, { full }) === FULL) {
    for (const check of [checkAccount(profile.mailbox, input.accounts ?? []), checkSheet(binding, input.file, profile.mailbox)]) if (!check.ok) return check;
    return { ok: true, full: true };
  }
  if (recently(input.root, binding, input.runId, env)?.mailbox !== profile.mailbox) return missingInput(['accounts', 'file']);
  if (!released && !holdsLock(profile, { deviceId: binding.deviceId, runId: input.runId })) return refuse('This run does not hold the lock on the Sheet.', { lost: true });
  return { ok: true };
}

// The first problem already proven by what a step was given, however much else
// it lacks: { about, refusal }, or null. Whoever is about to answer `missing`
// asks here first, because a real problem is for the person and never waits for
// the agent to add something. `about` is account, sheet, writer, setup or tabs.
//
// What needs a tab that is not there, such as which account is the right one, is
// not proven. mailbox: for a setup that knows it without the Sheet. A skill that
// does not need this machine to be the writer, or setup to be finished, says so.
const tabsFor = (version, tabs) => {
  const list = tabs ? [...tabs] : workTabsForVersion(version);
  if (version === 2 && list.includes('Jobs') && !list.includes(APPLICATION_HISTORY_TAB)) list.push(APPLICATION_HISTORY_TAB);
  return list;
};

export function proven(input, binding, { writer = true, setup = true, tabs, mailbox, versions = SCHEMA_VERSIONS, allowCopy = false } = {}) {
  const copyFault = copyBindingFault(binding, { allowCopy });
  if (copyFault) return { about: 'sheet', refusal: refuse(copyFault) };
  const wrong = (about, check) => (check && !check.ok && !check.missing ? { about, refusal: check } : null);
  // Loads these tabs, or says what is wrong in them. Not read whole, or changed
  // meanwhile, is nothing wrong.
  const load = (names) => {
    try {
      return { store: loadStore(input, { tabs: names, versions }) };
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
  const found = (right || accounts.length > 1 ? wrong('account', checkAccount(right, accounts)) : null) ?? wrong('sheet', anotherSheet(binding, input?.sheetId) ?? sheetFault(binding, input?.file, right));
  if (found || !profile) return found;
  if (binding && writer && !checkWriter(binding, profile).ok) return wrong('writer', checkWriter(binding, profile));
  if (binding && profile.profileId && binding.profileId !== profile.profileId) return wrong('sheet', refuse('This machine is bound to another profile.'));
  if (!profile.setupComplete) return setup ? wrong('setup', refuse('Setup is not finished.')) : null;
  const version = profile.schemaVersion ?? SCHEMA_VERSION;
  const needed = tabsFor(version, tabs);
  const read = {};
  for (const tab of needed) {
    try {
      parseTable(tab, assemblePages(tab, input.tabs[tab]?.pages), { version });
      read[tab] = true;
    } catch (error) {
      if (!(error instanceof TapjobError)) throw error;
      if (!error.missing && error.code !== 'CHANGED_READ') return wrong('tabs', refuse(error.message, { code: error.code }));
    }
  }
  return needed.every((tab) => read[tab]) ? load(needed).fault ?? null : null;
}

// The same for a step that finds its binding in the data project.
export function problem(input, options) {
  const opts = options?.versions ? { versions: options.versions } : undefined;
  if (typeof input?.root !== 'string' || !input.root.trim()) return proven(input, undefined, opts)?.refusal ?? null;
  const found = readBinding(input.root);
  return found.ok ? proven(input, found.binding, opts)?.refusal ?? null : found;
}
// A result as it is, unless it names something missing beside a real problem.
const provenFirst = (input, result, options) => (result.missing ? problem(input, options) ?? result : result);

// Everything except the locks. `full` asks Drive's own word whenever that was,
// `tabs` are the only ones this step reads.
export const openSheet = (input, env, options) => {
  const versions = options?.versions ?? env?.versions;
  const opts = versions ? { ...options, versions } : options;
  return provenFirst(input, readSheet(input, env, opts), opts);
};

function readSheet(input, env, { full, released, tabs, versions = env?.versions ?? SCHEMA_VERSIONS } = {}) {
  const gap = lacks(input, ['root', ...readsFor(input, env, { full })]);
  if (gap) return gap;
  const found = readBinding(input.root);
  if (!found.ok) return found;
  const { binding } = found;
  let store;
  const tables = {};
  const values = {};
  let version = SCHEMA_VERSION;
  try {
    const profileValues = assemblePages('Profile', input.tabs?.Profile?.pages);
    const profileTable = parseTable('Profile', profileValues, { version: SCHEMA_VERSION });
    const peeked = peekSchemaVersion(profileTable.records);
    version = peeked === 2 && versions.includes(2) ? 2 : SCHEMA_VERSION;
    const needed = tabsFor(version, tabs);
    store = loadStore({ tabs: input.tabs }, { tabs: needed, versions });
    for (const tab of needed) {
      values[tab] = assemblePages(tab, input.tabs[tab].pages);
      tables[tab] = parseTable(tab, values[tab], { version });
    }
  } catch (error) {
    if (!(error instanceof TapjobError)) throw error;
    return refuse(error.message, { code: error.code, ...(error.missing && { missing: error.missing }) });
  }
  const { profile } = store;
  if (!profile.setupComplete) return refuse('Setup is not finished.');
  const writer = checkWriter(binding, profile);
  if (!writer.ok) return writer;
  const identity = checkIdentity(input, { binding, profile }, env, { full, released });
  if (!identity.ok) return identity;
  const options = { interpretsInput: input.interpretsInput === true, version };
  return {
    ok: true, version, session: env.session, checked: identity.full === true, root: input.root, lockRoot: env.lockRoot, binding, store, profile, now: env.now, owner: { deviceId: binding.deviceId, runId: input.runId },
    values,
    update: (tab, id, changes) => cellUpdates(tab, tables[tab], id, changes, options),
    append: (tab, record) => ({ tab, record, values: encodeRecord(tab, record, values[tab][0], options) }),
    simulate: (plan) => simulateStore(values, plan, { tabs: Object.keys(values), versions: [version], interpretsInput: options.interpretsInput }),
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
export const LEDGER_PENDING_REASON = 'An earlier search step in this run still has unfinished writes. Run `tapjob-find` `verify` first before continuing.';

export function hasPendingLedger(root, runId, session) {
  if (!runId) return false;
  const search = local(root, 'search.json');
  const sessionMatch = (search?.session ?? null) === (session ? mark(session) : null);
  return Boolean(search?.run === runId && sessionMatch && search?.ledger);
}

// The locks too. `after` is the time an earlier step gave the lock refresh it
// asked for: a Sheet that does not show it was read too early, or not saved.
// `needs` names the inputs this step adds. `late`: see holdLocks. Such a step is
// refused with `again: true` once: it is run again when its `updates` are saved.
// `held: true` on a refusal says that both locks are this run's all the same.
export function openRun(input, env, { after, needs = [], late = false, allowPendingLedger = false, full, tabs, versions = env?.versions } = {}) {
  const opts = versions ? { versions } : undefined;
  const gap = lacks(input, ['root', 'runId', ...readsFor(input, env, { full }), ...needs]);
  if (gap) return provenFirst(input, gap, opts);
  if (!isUuid(input?.runId)) return misused('No run has been started.');
  const context = openSheet(input, env, { full, tabs, ...(versions && { versions }) });
  if (!context.ok) return context;
  const { profile, owner, binding } = context;
  const holds = holdLocks({ profile, owner, sheetId: binding.sheetId }, env, { late });
  if (!holds.ok) return holds;
  if (holds.revival) {
    return refuse(`${COME_BACK} Save \`updates\`, read everything again and run this same step again.`, {
      again: true, held: true, updates: context.update('Profile', 'lock', { value: JSON.stringify(holds.revival), updatedAt: env.now }),
    });
  }
  if (after && !(Date.parse(profile.lock.heartbeat) >= Date.parse(after))) return misused('The last save is not in the Sheet yet. Read it again.', { held: true });
  if (context.version === 2 && !allowPendingLedger && hasPendingLedger(input.root, owner.runId, env.session)) {
    return refuse(LEDGER_PENDING_REASON, { code: 'LEDGER_PENDING' });
  }
  if (context.checked) remember(context, owner.runId, env);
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
    if (!holdsLock(loadStore({ tabs: input.tabs }, { tabs: ['Profile'], ...(env?.versions && { versions: env.versions }) }).profile, owner)) return false;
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
