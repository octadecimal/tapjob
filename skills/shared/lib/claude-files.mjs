// Where the hook of the Tapjob skills and the scripts leave things for each other in
// Claude Code: plain files in .tapjob/reads/ of the data project, never through a link.
// See claude-reads.mjs, claude-saves.mjs and claude-order.mjs.
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from './digest.mjs';
import { isObject } from './values.mjs';

export const folderOf = (project) => join(project, '.tapjob', 'reads');
export const mark = (session) => sha256(session).slice(0, 12);
export const text = (v) => typeof v === 'string' && v !== '';

// What is there itself, never what a link leads to.
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });
// A file with this one name and no other, so that deleting it deletes nothing else.
// Looked at once: another process may delete it at any moment.
export const plain = (path) => {
  const found = entry(path);
  return found?.isFile() && found.nlink <= 1 ? found : null;
};
export const isPlain = (path) => plain(path) !== null;
// A real folder at `parts` below `root`, with no link on the way.
export const isWithin = (root, parts) => {
  const real = realpathSync(root);
  return parts.every((_, i) => {
    const below = parts.slice(0, i + 1);
    return Boolean(entry(join(root, ...below))?.isDirectory()) && realpathSync(join(root, ...below)) === join(real, ...below);
  });
};
// Whether everything here stays in the project. Checked before anything in it is
// read, written or deleted. What is not there yet is no link.
export function staysInside(project) {
  try {
    if (!existsSync(project)) return true;
    if (!entry(join(project, '.tapjob'))) return true;
    if (!isWithin(project, ['.tapjob'])) return false;
    if (entry(folderOf(project)) && !isWithin(project, ['.tapjob', 'reads'])) return false;
    return ['binding.json', 'setup.json'].every((name) => entry(join(project, '.tapjob', name))?.isFile() ?? true);
  } catch {
    return false;
  }
}
export const LINKED = 'the folder .tapjob of this project is a link or holds one, so nothing in it was read, written or deleted. Ask whoever set up Tapjob to put a real folder there';

export const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Windows refuses a file for a moment while another process replaces or scans it.
export function whileHeld(run) {
  for (let tries = 1; ; tries += 1) {
    try {
      return run();
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || tries >= 10) throw error;
      pause(25);
    }
  }
}

// undefined: there is none. null: it cannot be read.
export function local(project, name) {
  try {
    const value = JSON.parse(whileHeld(() => readFileSync(join(project, '.tapjob', name), 'utf8')).replace(/^\uFEFF/, ''));
    return isObject(value) ? value : null;
  } catch (error) {
    return error.code === 'ENOENT' ? undefined : null;
  }
}
// The Sheet this project uses, or the one its unfinished setup is looking at. null
// when that cannot be told.
export const sheetsOf = (project) => {
  const binding = local(project, 'binding.json');
  if (binding !== undefined) return text(binding?.sheetId) ? [binding.sheetId] : null;
  const pending = local(project, 'setup.json');
  if (pending === null) return null;
  if (pending?.reading === undefined) return [];
  return text(pending.reading) ? [pending.reading] : null;
};

// Makes a file that only one process can make. Whether it was this one.
export function claim(path, words = '') {
  try {
    whileHeld(() => writeFileSync(path, words, { flag: 'wx', mode: 0o600 }));
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
}
// Whether it is gone. One that is still held goes with a later step.
export function discard(path) {
  try {
    rmSync(path, { force: true, maxRetries: 10, retryDelay: 25 });
    return true;
  } catch {
    return false;
  }
}

// What the agent was told of a call, or null while that is not written, or half.
function wordsOf(path) {
  try {
    const { said } = isPlain(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
    return text(said) ? said : null;
  } catch {
    return null;
  }
}
export function awaitWords(path, wait = 0) {
  for (const end = Date.now() + wait; ; pause(25)) {
    const said = wordsOf(path);
    if (said || Date.now() >= end) return said;
  }
}
