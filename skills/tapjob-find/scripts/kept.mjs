// What this project folder keeps of the search it is in, so that no step needs anything
// typed twice. The Sheet stays the state: lost, these files cost only another reading.
//
//   .tapjob/search.json   { run, session, started, known, width?, sources?, enough?, plan?, sent?, summary?, told?, leftOut?, stop?, over? }
//                         known: the addresses of the postings that the Sheet has settled, as
//                         of the last read of it. plan: what a refused `plan` was handed, until
//                         it is put right. sent: what the last `plan` settled, until the Sheet
//                         shows its save (handin.mjs)
//   .tapjob/lists.json    { run, next, asks, lists }: what lists.mjs read for that run. Each
//                         posting is a row of its own, for good, and what was shown or decided of
//                         it holds only while it says the same
//
// The rules are those of claude-files.mjs: plain files, never through a link, and in Claude
// Code for the session that began the search alone. `lock` begins both anew, `unlock` ends
// them down to what the report says, and after a day nothing of them counts.
import { chmodSync, lstatSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { discard, isPlain, local, mark, plain, staysInside } from '../../shared/lib/claude-files.mjs';
import { isFullPath, pause, whileHeld } from '../../shared/lib/local-lock.mjs';
import { isObject } from '../../shared/lib/values.mjs';

const FOLDER = '.tapjob';
const [SEARCH, LISTS] = ['search.json', 'lists.json'];
const DAY = 24 * 60 * 60 * 1000;
const at = (root, name) => join(root, FOLDER, name);
export const isProject = (root) => isFullPath(root) && lstatSync(join(root, FOLDER), { throwIfNoEntry: false })?.isDirectory() === true && staysInside(root);
const whose = (session) => (session ? mark(session) : null);

function readOne(root, name) {
  const found = plain(at(root, name));
  if (!found) return {};
  if (Date.now() - found.mtimeMs <= DAY) return local(root, name) ?? {};
  discard(at(root, name));
  return {};
}
// Two calls may run side by side: each changes what the file holds at that moment.
// `by` gets it, changes it in place, and its answer comes back.
function change(root, name, by) {
  const file = at(root, name);
  const lock = `${file}.lock`;
  for (let tries = 0; ; tries += 1) {
    try { mkdirSync(lock); break; } catch (error) {
      if (!['EEXIST', 'EPERM'].includes(error.code) || tries >= 200) throw error;
      // One that a stopped call left behind.
      try { if (Date.now() - statSync(lock).mtimeMs > 10000) rmSync(lock, { recursive: true, force: true }); } catch { /* gone by now */ }
      pause(50);
    }
  }
  try {
    const value = readOne(root, name);
    const result = by(value);
    // Made anew, so that nothing is written through a link.
    discard(`${file}.new`);
    writeFileSync(`${file}.new`, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    chmodSync(`${file}.new`, 0o600);
    whileHeld(() => renameSync(`${file}.new`, file));
    return result;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

export function startSearch(root, session, { run, started, known }) {
  if (!isProject(root)) return;
  change(root, SEARCH, (search) => {
    for (const key of Object.keys(search)) delete search[key];
    Object.assign(search, { run, session: whose(session), started, known });
  });
  dropLists(root);
}
export const dropLists = (root) => { if (isProject(root) && isPlain(at(root, LISTS))) discard(at(root, LISTS)); };
// The search of `run`, or of the newest one, also when it is over. null: none is kept.
export function searchOf(root, session, run) {
  const search = isProject(root) ? readOne(root, SEARCH) : {};
  return search.run && search.session === whose(session) && (run === undefined || search.run === run) ? search : null;
}
export function changeSearch(root, session, run, by) {
  if (searchOf(root, session, run)) change(root, SEARCH, (search) => { if (search.run === run) by(search); });
}
export function setSearchLedger(root, session, run, ledger) {
  if (!isProject(root) || !run) return;
  change(root, SEARCH, (search) => {
    if (search.run !== run || search.session !== whose(session)) {
      for (const key of Object.keys(search)) delete search[key];
      Object.assign(search, { run, session: whose(session) });
    }
    search.ledger = ledger;
  });
}

// Whoever asks for the lists has the run from `searchOf`, so they are of its session too.
const own = (kept, run) => (kept.run === run && isObject(kept.lists) ? kept : { run, next: 1, asks: [], lists: {} });
export const listsOf = (root, run) => own(isProject(root) ? readOne(root, LISTS) : {}, run);
export const changeLists = (root, run, by) => change(root, LISTS, (kept) => {
  const mine = { ...own(kept, run) };
  for (const key of Object.keys(kept)) delete kept[key];
  Object.assign(kept, mine);
  return by(kept);
});
