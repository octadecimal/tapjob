// Whether Claude's Gmail tool searches this person's own mailbox. It never says whose
// it is, so there a search that finds nothing would prove nothing. One search for any
// mail delivered to their address settles it: only their own mailbox has some. What it
// said is kept in this run's lock and counts as long as a full check of the Sheet's
// file, for the same run, Sheet, folder and account. Codex names the account itself.
//
// run: { session, binding, root, runId, mailbox, now, lockRoot }
import { realpathSync } from 'node:fs';
import { keepWithLock, keptWithLock, localLockHolder } from './local-lock.mjs';
import { missingInput } from './schema.mjs';
import { isObject } from './values.mjs';
import { STALE_AFTER_MINUTES } from './writer.mjs';

const FILE = 'mailbox.json';
const proofSearches = (mailbox) => [`deliveredto:${mailbox} newer_than:30d`, `deliveredto:${mailbox}`];
const about = ({ binding, root, runId, mailbox }) => ({ deviceId: binding.deviceId, runId, sheetId: binding.sheetId, root: realpathSync(root), mailbox });
const holds = ({ binding, runId, lockRoot }) => {
  const holder = localLockHolder(binding.sheetId, { root: lockRoot });
  return Boolean(runId) && holder?.runId === runId && holder.deviceId === binding.deviceId;
};

function known(run) {
  const found = holds(run) ? keptWithLock(run.binding.sheetId, FILE, { root: run.lockRoot }) : null;
  if (!found || !run.mailbox || Object.entries(about(run)).some(([key, value]) => found[key] !== value)) return null;
  const minutes = (Date.parse(run.now) - Date.parse(found.at)) / 60000;
  return minutes >= 0 && minutes < STALE_AFTER_MINUTES ? found : null;
}

// The searches to make before any other, the second only when the first finds none.
export const mailboxFirst = (run) => (run.session && !known(run) ? { mailbox: proofSearches(run.mailbox) } : {});

// After a refusal it is shown again, as the Sheet's file is.
export function forgetMailbox(run) {
  if (holds(run) && keptWithLock(run.binding.sheetId, FILE, { root: run.lockRoot })) keepWithLock(run.binding.sheetId, FILE, {}, { root: run.lockRoot });
}

// Its tool names no account in a message either. One without counts as theirs once the
// mailbox was shown to be.
const unnamed = (message) => isObject(message) && (message.account === undefined || message.account === null);
export const NOT_SHOWN = 'Nothing showed that this mail is from the person’s own mailbox, so it was not used. Ask them to check it themselves.';
// The messages with their account: { messages }, with `unnamed` when that rests on the proof.
export function withAccount(run, messages) {
  if (!run.session || !messages.some(unnamed)) return { messages, unnamed: false };
  return { messages: messages.map((one) => (unnamed(one) ? { ...one, account: run.mailbox } : one)), unnamed: true };
}

// Whether an empty search counts: { own }, or what is `missing` to tell. given: what
// those searches said, { query, found }, or { query, failed: true }.
export function ownMailbox(run, given) {
  if (!run.session) return { own: true };
  const searches = proofSearches(run.mailbox);
  const missing = () => missingInput(['mailbox'], `It says whether the mail searches were made in the right mailbox. Search \`${searches[0]}\` for one thread, and \`${searches[1]}\` only if that finds none. Send \`{"query": the last one made, "found": true or false}\`, or \`"failed": true\` in place of \`found\`.`);
  if (given !== undefined && given !== null) {
    const { query, found, failed } = isObject(given) ? given : {};
    const told = searches.includes(query) && (failed === true ? found === undefined : found === true || (found === false && query === searches[1]));
    if (!told || !holds(run)) return missing();
    keepWithLock(run.binding.sheetId, FILE, { ...about(run), at: run.now, found: found === true }, { root: run.lockRoot });
  }
  const said = known(run);
  return said ? { own: said.found === true } : missing();
}
