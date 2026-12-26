// What this project folder keeps of the search it is in, so that no step needs anything
// typed twice. The Sheet stays the state: lost, these files cost only another reading.
//
//   .tapjob/search.json   { run, started, known, width?, sources?, enough?, plan?, summary?, leftOut?, stop?, over? }
//   .tapjob/lists.json    { run, next, lists }: what lists.mjs read for that run
//
// `lock` begins both anew, so nothing of one run counts in another.
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FOLDER = '.tapjob';
const [SEARCH, LISTS] = ['search.json', 'lists.json'];
const at = (path) => lstatSync(path, { throwIfNoEntry: false });
// A link would lead out of the project, so it counts as nothing.
export const isProject = (root) => typeof root === 'string' && at(join(root, FOLDER))?.isDirectory() === true;

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
function readOne(root, name) {
  try {
    const file = join(root, FOLDER, name);
    const value = at(file)?.isFile() ? JSON.parse(readFileSync(file, 'utf8')) : null;
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
}
// Two calls may run side by side: each changes what the file holds at that moment.
// `by` gets it, changes it in place, and its answer comes back.
function change(root, name, by) {
  const file = join(root, FOLDER, name);
  const lock = `${file}.lock`;
  for (let tries = 0; ; tries += 1) {
    try { mkdirSync(lock); break; } catch (error) {
      if (error.code !== 'EEXIST' && error.code !== 'EPERM') throw error;
      if (tries >= 200) throw error;
      // One that a stopped call left behind.
      try { if (Date.now() - statSync(lock).mtimeMs > 10000) rmSync(lock, { recursive: true, force: true }); } catch { /* gone by now */ }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    const value = readOne(root, name);
    const result = by(value);
    writeFileSync(`${file}.new`, JSON.stringify(value));
    renameSync(`${file}.new`, file);
    return result;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

// known: the addresses of the postings that the Sheet has settled.
export function startSearch(root, { run, started, known }) {
  if (!isProject(root)) return;
  change(root, SEARCH, (search) => {
    for (const key of Object.keys(search)) delete search[key];
    Object.assign(search, { run, started, known });
  });
  rmSync(join(root, FOLDER, LISTS), { force: true });
}
// The search of `run`, or of the newest one, also when it is over. null: none is kept.
export function searchOf(root, run) {
  const search = isProject(root) ? readOne(root, SEARCH) : {};
  return search.run && (run === undefined || search.run === run) ? search : null;
}
export function changeSearch(root, run, by) {
  if (searchOf(root, run)) change(root, SEARCH, (search) => { if (search.run === run) by(search); });
}

const own = (kept, run) => (kept.run === run && isObject(kept.lists) ? kept : { run, next: 1, lists: {} });
export const listsOf = (root, run) => own(isProject(root) ? readOne(root, LISTS) : {}, run).lists;
export const changeLists = (root, run, by) => change(root, LISTS, (kept) => {
  const mine = { ...own(kept, run) };
  for (const key of Object.keys(kept)) delete kept[key];
  Object.assign(kept, mine);
  return by(kept);
});
