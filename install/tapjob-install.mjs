#!/usr/bin/env node
// Installs, updates and rolls back the Tapjob member skills in a personal project.
// The only places it writes in that project are .agents/skills/, .tapjob/ and, for
// Claude Code, the link .claude/skills.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const COMPAT = 'install/schema-compat.json';
const INSTALLER = 'install/tapjob-install.mjs';
const OWNER_SKILLS = ['tapjob-keys'];
// Windows ignores case in names, so these are matched without it.
const isOwnerSkill = (name) => OWNER_SKILLS.includes(name.toLowerCase());

const fail = (message) => {
  throw new Error(message);
};

function git(cwd, ...args) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    return fail(`git ${args[0]} failed: ${String(error.stderr ?? error.message).trim()}`);
  }
}

const succeeds = (cwd, ...args) => {
  try {
    git(cwd, ...args);
    return true;
  } catch {
    return false;
  }
};

const lstat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const real = (file) => (fs.existsSync(file) ? fs.realpathSync.native(file) : path.resolve(file));
const inside = (parent, child) => {
  const relative = path.relative(parent, child);
  return !relative.startsWith('..') && !path.isAbsolute(relative);
};

function paths(clone, data) {
  const state = path.join(data, '.tapjob');
  return {
    clone,
    data,
    state,
    skills: path.join(data, '.agents', 'skills'),
    claude: path.join(data, '.claude', 'skills'),
    manifest: path.join(state, 'install.json'),
    journal: path.join(state, 'switch.json'),
    previous: path.join(state, 'previous'),
    staging: path.join(state, 'staging'),
  };
}

const insideRepository = (folder) =>
  fs.existsSync(path.join(folder, '.git')) ||
  (path.dirname(folder) !== folder && insideRepository(path.dirname(folder)));

function open({ clone, data }) {
  if (!clone || !data) fail('Give both --clone and --data.');
  const code = real(clone);
  const project = real(data);
  if (inside(code, project) || inside(project, code)) fail('Keep the code folder and the data folder separate.');
  if (!fs.existsSync(project)) fail(`The data folder does not exist: ${project}`);
  // Looked up on disk: Git refuses to answer for a folder another account owns.
  if (insideRepository(project)) fail('The data folder is inside a Git repository. Use a non-Git folder.');
  if (real(git(code, 'rev-parse', '--show-toplevel')) !== code) fail('--clone must be the top of the Tapjob checkout.');
  return paths(code, project);
}

function requireClean(clone) {
  if (git(clone, 'status', '--porcelain', '--untracked-files=all')) fail('The checkout is not clean. Nothing changed.');
}

const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameWhenFree(`${file}.tmp`, file);
}

function checkSchema(clone, revision, { sheetSchema, noSheet }) {
  if (noSheet && sheetSchema === undefined) return;
  const schema = Number(sheetSchema);
  if (!Number.isInteger(schema) || noSheet) {
    fail('State the schema: the Sheet Profile schemaVersion, or no Sheet yet (--sheet-schema N or --no-sheet).');
  }
  const { schemaVersions } = JSON.parse(git(clone, 'show', `${revision}:${COMPAT}`));
  if (!schemaVersions.includes(schema)) {
    fail(`Revision ${revision.slice(0, 12)} does not support Sheet schema ${schema}. It was not installed.`);
  }
}

// Tracked files under skills/, grouped by the folders a member project receives.
function memberSet(clone, revision = 'HEAD') {
  const folders = new Map();
  for (const line of git(clone, 'ls-tree', '-r', '-z', revision, '--', 'skills').split('\0').filter(Boolean)) {
    const [meta, file] = line.split('\t');
    const [, folder, ...rest] = file.split('/');
    if (!rest.length || !(folder === 'shared' || folder.startsWith('tapjob-'))) continue;
    if (meta.startsWith('120000')) fail(`Symbolic links are not allowed in skills: ${file}`);
    if (!folders.has(folder)) folders.set(folder, []);
    folders.get(folder).push(rest.join('/'));
  }
  const skipped = [];
  for (const [folder, files] of folders) {
    if (isOwnerSkill(folder)) fail(`${folder} is an owner skill and cannot be in skills/.`);
    if (folder !== 'shared' && !files.includes('SKILL.md')) {
      folders.delete(folder);
      skipped.push(folder);
    }
  }
  if (![...folders.keys()].some((folder) => folder !== 'shared')) fail('There are no member skills at that revision.');
  return { folders, skipped };
}

function digest(folder) {
  const hash = createHash('sha256');
  const walk = (relative) => {
    const entries = fs.readdirSync(path.join(folder, relative), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const name = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) walk(name);
      else {
        const body = entry.isFile() ? fs.readFileSync(path.join(folder, name)) : Buffer.alloc(0);
        hash.update(`${name}\0${body.length}\0`).update(body);
      }
    }
  };
  walk('');
  return hash.digest('hex');
}

const linksTo = (entry, target) => {
  try {
    return path.relative(fs.realpathSync.native(entry), fs.realpathSync.native(target)) === '';
  } catch {
    return false;
  }
};

// Compares what the link says: a skill removed upstream leaves a dangling link that is still ours.
const pointsAt = (entry, target) =>
  path.relative(path.resolve(path.dirname(entry), fs.readlinkSync(entry)), target) === '';

// True only for an entry this installer made and nobody has changed since.
function managed(at, name, manifest) {
  const entry = path.join(at.skills, name);
  const stat = lstat(entry);
  const recorded = manifest?.entries[name];
  if (stat.isSymbolicLink()) return pointsAt(entry, path.join(at.clone, 'skills', name));
  return manifest?.mode === 'copy' && recorded !== undefined && stat.isDirectory() && digest(entry) === recorded;
}

// A junction or symlink is unlinked, never followed into the checkout.
function remove(entry) {
  const stat = lstat(entry);
  if (stat?.isSymbolicLink()) fs.unlinkSync(entry);
  else if (stat) fs.rmSync(entry, { recursive: true });
}

function emptyFolder(folder) {
  if (!fs.existsSync(folder)) return;
  for (const name of fs.readdirSync(folder)) remove(path.join(folder, name));
  fs.rmdirSync(folder);
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Windows can refuse a rename for a moment while a scanner holds a new file.
function renameWhenFree(from, to, rename = fs.renameSync) {
  for (let attempt = 1; ; attempt++) {
    try {
      return rename(from, to);
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt === 10) throw error;
      pause(20 * attempt);
    }
  }
}

// Finishes or undoes a switch. The manifest write is the point of no return.
function recover(at) {
  const journal = readJson(at.journal);
  if (journal && (journal.id === undefined || readJson(at.manifest)?.switchId !== journal.id)) {
    for (const name of journal.added) remove(path.join(at.skills, name));
    for (const name of fs.existsSync(at.previous) ? fs.readdirSync(at.previous) : []) {
      remove(path.join(at.skills, name));
      renameWhenFree(path.join(at.previous, name), path.join(at.skills, name));
    }
  }
  fs.rmSync(at.journal, { force: true });
  emptyFolder(at.previous);
  emptyFolder(at.staging);
}

function stage(at, folders, forceCopy, link) {
  const names = [...folders.keys()];
  emptyFolder(at.staging);
  fs.mkdirSync(at.staging, { recursive: true });
  if (!forceCopy) {
    try {
      for (const name of names) link(path.join(at.clone, 'skills', name), path.join(at.staging, name));
      return 'link';
    } catch {
      emptyFolder(at.staging);
      fs.mkdirSync(at.staging, { recursive: true });
    }
  }
  for (const [name, files] of folders) {
    for (const file of files) {
      const target = path.join(at.staging, name, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(at.clone, 'skills', name, file), target);
    }
  }
  return 'copy';
}

const junction = (target, at) => fs.symlinkSync(target, at, 'junction');

// Claude Code looks for skills in .claude/skills: one link to the installed set, so
// that every switch counts for both.
const offeredToClaude = (at) => Boolean(lstat(at.claude)?.isSymbolicLink()) && pointsAt(at.claude, at.skills);

// Asked before anything is installed, so that a refusal leaves nothing behind.
function mayOfferToClaude(at) {
  const folder = path.dirname(at.claude);
  if (lstat(folder) && !lstat(folder).isDirectory()) fail(`${folder} is not a folder of this project. Move it, then retry.`);
  if (lstat(at.claude) && !offeredToClaude(at)) fail(`${at.claude} was not made by Tapjob. Move it, then retry.`);
}

function offerToClaude(at) {
  if (offeredToClaude(at)) return;
  fs.mkdirSync(path.dirname(at.claude), { recursive: true });
  junction(at.skills, at.claude);
}

// Replaces the installed set as a whole, or leaves the earlier one in place.
function switchSet(at, origin, { copy = false, link = junction, rename, sheetSchema }) {
  recover(at);
  const manifest = readJson(at.manifest);
  const { folders, skipped } = memberSet(at.clone);
  const names = [...new Set([...folders.keys(), ...Object.keys(manifest?.entries ?? {})])];
  const present = names.filter((name) => lstat(path.join(at.skills, name)));
  for (const name of present) {
    if (!managed(at, name, manifest)) {
      fail(`${path.join(at.skills, name)} was not installed by Tapjob or has been edited. Move it, then retry.`);
    }
  }
  const mode = stage(at, folders, copy || manifest?.mode === 'copy', link);
  const next = {
    switchId: randomUUID(),
    revision: git(at.clone, 'rev-parse', 'HEAD'),
    origin,
    mode,
    sheetSchema: sheetSchema === undefined ? manifest?.sheetSchema : Number(sheetSchema),
    entries: Object.fromEntries(
      [...folders.keys()].map((name) => [name, mode === 'copy' ? digest(path.join(at.staging, name)) : true]),
    ),
  };
  fs.mkdirSync(at.skills, { recursive: true });
  fs.mkdirSync(at.previous, { recursive: true });
  writeJson(at.journal, { id: next.switchId, added: [...folders.keys()].filter((name) => !present.includes(name)) });
  try {
    for (const name of present) renameWhenFree(path.join(at.skills, name), path.join(at.previous, name), rename);
    for (const name of folders.keys()) renameWhenFree(path.join(at.staging, name), path.join(at.skills, name), rename);
    writeJson(at.manifest, next);
  } finally {
    recover(at);
  }
  return { revision: next.revision, mode, skills: [...folders.keys()].filter((name) => name !== 'shared'), skipped };
}

function refuseOwnerSkills(at) {
  const found = fs.existsSync(at.skills) ? fs.readdirSync(at.skills).find(isOwnerSkill) : undefined;
  if (found) fail(`Remove the owner skill ${found} from this member project.`);
}

// Once a project has stated a Sheet schema, a later run cannot skip the check.
function requireStatedSchema(at, { noSheet }) {
  if (noSheet && readJson(at.manifest)?.sheetSchema !== undefined) {
    fail('This project has a Sheet. State its schema with --sheet-schema.');
  }
}

function check(at) {
  if (fs.existsSync(at.journal)) fail('A switch was interrupted. Run install again while Tapjob is idle.');
  const manifest = readJson(at.manifest);
  if (!manifest) fail('Tapjob is not installed in this data folder.');
  const head = git(at.clone, 'rev-parse', 'HEAD');
  if (head !== manifest.revision) fail(`The checkout is at ${head}, not the installed revision ${manifest.revision}.`);
  for (const name of Object.keys(manifest.entries)) {
    const entry = path.join(at.skills, name);
    const good =
      manifest.mode === 'link'
        ? linksTo(entry, path.join(at.clone, 'skills', name))
        : lstat(entry)?.isDirectory() && digest(entry) === manifest.entries[name];
    if (!good) fail(`The installed ${name} does not match revision ${head}.`);
  }
  refuseOwnerSkills(at);
  return manifest;
}

function requireOrigin(clone, expected) {
  const actual = git(clone, 'remote', 'get-url', 'origin');
  if (actual !== expected) fail(`The checkout origin is ${actual}, not the expected origin ${expected ?? '(none given)'}.`);
  return actual;
}

export function install(options) {
  const at = open(options);
  requireClean(at.clone);
  if (fs.existsSync(at.manifest) && !options.idle) fail('Tapjob is already installed. Stop its runs, then pass --idle.');
  const origin = requireOrigin(at.clone, options.origin);
  refuseOwnerSkills(at);
  requireStatedSchema(at, options);
  checkSchema(at.clone, 'HEAD', options);
  if (options.claudeCode) mayOfferToClaude(at);
  const result = switchSet(at, origin, options);
  check(at);
  if (options.claudeCode) offerToClaude(at);
  return { ...result, claudeCode: offeredToClaude(at) };
}

export function verify(options) {
  const at = open(options);
  requireClean(at.clone);
  const { revision, mode, entries, origin } = check(at);
  requireOrigin(at.clone, origin);
  return { revision, mode, skills: Object.keys(entries).filter((name) => name !== 'shared'), claudeCode: offeredToClaude(at) };
}

// Shared by update and rollback: move the checkout, then switch the set, or undo both.
function move(options, pick) {
  const at = open(options);
  if (!options.idle) fail('Stop every Tapjob run first, then pass --idle.');
  recover(at);
  requireClean(at.clone);
  const { revision: previous, origin } = check(at);
  requireOrigin(at.clone, origin);
  requireStatedSchema(at, options);
  const target = pick(at.clone, previous);
  if (!succeeds(at.clone, 'cat-file', '-e', `${target.revision}:${INSTALLER}`)) {
    fail('That revision has no installer, so it could not be updated again. Nothing changed.');
  }
  checkSchema(at.clone, target.revision, options);
  memberSet(at.clone, target.revision);
  try {
    target.apply();
    const result = switchSet(at, origin, options);
    check(at);
    return { ...result, previous };
  } catch (error) {
    try {
      git(at.clone, 'reset', '--keep', previous);
      switchSet(at, origin, options);
      check(at);
    } catch (restoreError) {
      fail(`${error.message} Restoring ${previous} also failed: ${restoreError.message} Stop and get the owner's help.`);
    }
    return fail(`${error.message} Restored ${previous}.`);
  }
}

function requireOriginUpstream(clone) {
  const branch = git(clone, 'rev-parse', '--abbrev-ref', 'HEAD');
  const tracks =
    succeeds(clone, 'config', '--get', `branch.${branch}.remote`) &&
    git(clone, 'config', '--get', `branch.${branch}.remote`) === 'origin' &&
    git(clone, 'rev-parse', '--symbolic-full-name', '@{upstream}').startsWith('refs/remotes/origin/');
  if (!tracks) fail('The checked out branch does not track origin. Nothing changed.');
}

export function update(options) {
  return move(options, (clone, previous) => {
    requireOriginUpstream(clone);
    git(clone, 'fetch', '--tags', 'origin');
    const revision = git(clone, 'rev-parse', '@{upstream}');
    if (!succeeds(clone, 'merge-base', '--is-ancestor', previous, revision)) {
      fail('The installed revision is not behind origin. Nothing changed.');
    }
    return { revision, apply: () => git(clone, 'merge', '--ff-only', revision) };
  });
}

export function rollback(options) {
  return move(options, (clone, previous) => {
    if (!options.to) fail('Give the known commit or tag with --to.');
    const revision = git(clone, 'rev-parse', '--verify', '--end-of-options', `${options.to}^{commit}`);
    if (!succeeds(clone, 'merge-base', '--is-ancestor', revision, previous)) fail('--to must be an earlier revision.');
    return { revision, apply: () => git(clone, 'reset', '--keep', revision) };
  });
}

function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      clone: { type: 'string', default: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..') },
      data: { type: 'string' },
      origin: { type: 'string' },
      to: { type: 'string' },
      'sheet-schema': { type: 'string' },
      'no-sheet': { type: 'boolean' },
      idle: { type: 'boolean' },
      copy: { type: 'boolean' },
      'claude-code': { type: 'boolean' },
    },
  });
  const command = { install, verify, update, rollback }[positionals[0]];
  if (!command || positionals.length !== 1) fail('Use install, verify, update or rollback. See docs/installation.md.');
  const { 'sheet-schema': sheetSchema, 'no-sheet': noSheet, 'claude-code': claudeCode, ...rest } = values;
  if (claudeCode && command !== install) fail('--claude-code belongs to install. Later updates keep it.');
  console.log(JSON.stringify(command({ ...rest, sheetSchema, noSheet, claudeCode }), null, 2));
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`tapjob-install: ${error.message}`);
    process.exitCode = 1;
  }
}
