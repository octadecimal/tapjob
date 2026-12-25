import { isUuid } from './values.mjs';
import { missingInput } from './schema.mjs';
import { access, fileFault, fileLacks, trashStatus, UNKNOWN_TRASH } from './sheet-file.mjs';

// One designated writer. These functions decide; the caller writes the result
// to the Sheet, then reads it back before relying on it.
export const STALE_AFTER_MINUTES = 15;
const LOST_WRITER_CHECKS = ['oldRunsCannotResume', 'queuedActionsCannotResume', 'outstandingWritesChecked', 'mailAndPortalChecked', 'ownerSupervising', 'personAgrees'];

const no = (reason) => ({ ok: false, reason });

export function checkWriter(binding, profile) {
  if (!binding) return no('This machine is not set up as the writer.');
  if (binding.active !== true) return no('This machine has been turned off as a writer.');
  const known = [binding.profileId, binding.deviceId, profile.profileId, profile.writerDevice].every(isUuid)
    && Number.isInteger(binding.writerEpoch) && Number.isInteger(profile.writerEpoch);
  if (!known) return no('The writer identity is incomplete.');
  if (binding.profileId !== profile.profileId) return no('This machine is bound to another profile.');
  if (binding.deviceId !== profile.writerDevice) return no('Another machine is the writer.');
  if (binding.writerEpoch !== profile.writerEpoch) return no('The writer has changed since this machine was bound.');
  return { ok: true };
}

export function describeLock(lock, { now }) {
  if (!lock) return { state: 'free' };
  const minutes = Math.max(0, Math.floor((Date.parse(now) - Date.parse(lock.heartbeat)) / 60000));
  return { state: minutes >= STALE_AFTER_MINUTES ? 'stale' : 'active', minutes };
}

// Any existing lock refuses a claim, however old. A person clears a stale lock
// after checking that the old run has stopped.
export function claimLock({ binding, profile, runId, now }) {
  const writer = checkWriter(binding, profile);
  if (!writer.ok) return writer;
  if (profile.lock) return no(describeLock(profile.lock, { now }).state === 'stale' ? 'A stale lock needs a person to check it.' : 'Another run holds the lock.');
  return { ok: true, value: { device: binding.deviceId, run: runId, epoch: binding.writerEpoch, start: now, heartbeat: now } };
}

export function holdsLock(profile, { deviceId, runId }) {
  const { lock } = profile;
  return Boolean(lock && lock.device === deviceId && lock.run === runId && lock.epoch === profile.writerEpoch && profile.writerDevice === deviceId);
}

export function heartbeat(profile, owner, now) {
  return holdsLock(profile, owner) ? { ok: true, value: { ...profile.lock, heartbeat: now } } : no('This run does not hold the lock.');
}

export function releaseLock(profile, owner) {
  return holdsLock(profile, owner) ? { ok: true, value: '' } : no('This run does not hold the lock.');
}

const newDevice = (profile, id) => isUuid(id) && isUuid(profile.writerDevice) && id !== profile.writerDevice;
const moved = (profile, newDeviceId) => ({ writerDevice: newDeviceId, writerEpoch: profile.writerEpoch + 1 });

export function planTransfer({ profile, applications, oldBinding, newDeviceId }) {
  if (profile.lock) return no('A run holds the lock. Transfer only when idle.');
  if (applications.some((a) => a.state === 'submitting')) return no('An attempt is still open. Reconcile it first.');
  if (oldBinding?.active !== false || oldBinding.deviceId !== profile.writerDevice) return no('Stop and turn off the old writer first.');
  if (!newDevice(profile, newDeviceId)) return no('The new machine needs its own device ID.');
  return { ok: true, changes: moved(profile, newDeviceId) };
}

// verified holds what the owner and the person established about the lost
// machine. A timeout establishes nothing.
export function planLostWriterRecovery({ profile, applications, newDeviceId, verified }) {
  const missing = LOST_WRITER_CHECKS.filter((check) => verified?.[check] !== true);
  if (missing.length) return no(`Stay read-only. Not established: ${missing.join(', ')}.`);
  if (!newDevice(profile, newDeviceId)) return no('The new machine needs its own device ID.');
  return {
    ok: true,
    changes: { ...moved(profile, newDeviceId), lock: '' },
    quarantine: applications.filter((a) => a.state === 'submitting').map((a) => a.applicationId),
  };
}

// accounts: the address read, for this step, from the profile of the very link
// the step's operations use. More than one is a refusal, also when one of them
// could not be read. None is a missing input.
export function checkAccount(mailbox, accounts) {
  if (!Array.isArray(accounts) || !accounts.length || (accounts.length === 1 && (typeof accounts[0] !== 'string' || !accounts[0]))) return missingInput(['accounts']);
  if (accounts.length > 1) return no('More than one account is connected. Confirm which one Tapjob should use.');
  if (mailbox && accounts[0] === mailbox) return { ok: true };
  return no('The connected account is not the one set up for Tapjob.');
}

const SEARCHES = '`file.searches` holds two searches of Drive for the Sheet’s exact title, `active` with `trashed = false` and `trashed` with `trashed = true`, each with every page.';

// file: what Drive said about the Sheet (sheet-file.mjs).
// What it proves already comes first. Only then is something missing.
export function sheetFault(binding, file, mailbox) {
  if (binding && (typeof binding.sheetId !== 'string' || !binding.sheetId || (file?.id && file.id !== binding.sheetId))) return no('This is not the bound Sheet.');
  const fault = fileFault(file, { sheetId: binding?.sheetId, mailbox });
  return fault ? no(fault) : null;
}

// Without a mailbox: for a setup that has not recorded one yet.
export function checkSheetFile(binding, file, mailbox) {
  const fault = sheetFault(binding, file, mailbox);
  if (fault) return fault;
  const lacking = fileLacks(file);
  if (lacking.length) return missingInput(lacking, lacking.some((name) => name === 'file' || name.startsWith('file.searches')) ? SEARCHES : '');
  if (trashStatus(file) !== false) return no(UNKNOWN_TRASH);
  const { sharedWith } = access(file);
  if (!sharedWith || sharedWith.length) return no('The Sheet is shared, or its sharing could not be checked.');
  return { ok: true };
}

export function checkSheet(binding, file, mailbox) {
  const found = checkSheetFile(binding, file, mailbox);
  if (!found.ok) return found;
  if (!mailbox || access(file).owner !== mailbox) return no('The Sheet is owned by another account, or its owner could not be checked.');
  return { ok: true };
}
