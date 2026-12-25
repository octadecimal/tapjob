// How the rows of the Sheet reach the scripts in Claude Code. There an agent
// cannot pass what a tool answered to a script by program, so a hook keeps the
// answer of one tool, the read of the person's own Sheet, in the data project:
//
//   .tapjob/reads/<name>.json   one read: { session, run, sheetId, request, at, answer },
//                               `run` being the one that held the lock then
//   .tapjob/reads/<name>.call   what the agent was told of that call: { said }, empty
//                               until then. Never a row
//   .tapjob/reads/<name>.used   a script took that read
//
// `keepRead` is that hook (../keep-read.mjs) and `takeRead` the only reader. Every
// skill registers the hook, so with several in use it runs several times at once for
// one call, and the agent sees the answer of whichever ends last. The run that makes
// `.call` does the work and the others repeat its words. That file outlives the read,
// so a late run cannot make a used read again. A read
// is used once, by a script of the same session, and deleted before anything is
// made of it. The rows never enter the conversation, and rows the agent typed
// are refused. Codex uses none of this: see ../connected-tools.md.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { sha256 } from './digest.mjs';
import { localLockHolder } from './local-lock.mjs';
import { missingInput, TAB_NAMES } from './schema.mjs';
import { access, fileLacks } from './sheet-file.mjs';
import { isObject } from './values.mjs';

export const SHEETS_READ = 'mcp__claude_ai_Google_Sheets__get_spreadsheet';
// `effectiveValue` is the unformatted value with its type. The row sizes are there
// to be counted: one for every row that was read, also the blank ones at the end.
export const READ_FIELDS = [
  'sheets.properties.sheetId', 'sheets.properties.title', 'sheets.properties.gridProperties.rowCount',
  'sheets.data.startRow', 'sheets.data.startColumn', 'sheets.data.rowMetadata.pixelSize', 'sheets.data.rowData.values.effectiveValue',
];
export const READ_MINUTES = 10;
// How long a run of the hook waits for the one that does the work, and how long that
// one may be writing. Claude Code gives a hook a minute at the least.
const WAIT_MS = 20000;
const WRITING_MS = 60000;
// `.call` and `.used` stay longer than any late run could take.
const MARK_MINUTES = 24 * 60;
// Setup's own tab, read beside the seven.
const TABS_KEPT = [...TAB_NAMES, 'Setup check'];
const HOW = `Read the Sheet again: ${SHEETS_READ} with the \`spreadsheetId\`, \`includeGridData\` true, no \`ranges\` and \`fields\` ${JSON.stringify(READ_FIELDS)}. Its answer gives the name to send as \`read\`, once.`;
const NO_HOOK = 'If that tool answered with the rows themselves, the Tapjob hook is not running here: send nothing of them, tell the person to open a new Claude Code session in this project, and stop.';

export const claudeSession = (variables = process.env) => (variables.CLAUDECODE === '1' ? variables.CLAUDE_CODE_SESSION_ID || 'unknown' : undefined);

const folderOf = (project) => join(project, '.tapjob', 'reads');
const mark = (session) => sha256(session).slice(0, 12);
const text = (v) => typeof v === 'string' && v !== '';

// What is there itself, never what a link leads to.
const entry = (path) => lstatSync(path, { throwIfNoEntry: false });
// A file with this one name and no other, so that deleting it deletes nothing else.
// Looked at once: another process may delete it at any moment.
const plain = (path) => {
  const found = entry(path);
  return found?.isFile() && found.nlink <= 1 ? found : null;
};
const isPlain = (path) => plain(path) !== null;
// A real folder at `parts` below `root`, with no link on the way.
const isWithin = (root, parts) => {
  const real = realpathSync(root);
  return parts.every((_, i) => {
    const below = parts.slice(0, i + 1);
    return Boolean(entry(join(root, ...below))?.isDirectory()) && realpathSync(join(root, ...below)) === join(real, ...below);
  });
};
// Whether everything here stays in the project. Checked before anything in it is
// read, written or deleted. What is not there yet is no link.
function staysInside(project) {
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
const LINKED = 'the folder .tapjob of this project is a link or holds one, so nothing in it was read, written or deleted. Ask whoever set up Tapjob to put a real folder there';

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Windows refuses a file for a moment while another process replaces or scans it.
function whileHeld(run) {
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
function local(project, name) {
  try {
    const value = JSON.parse(whileHeld(() => readFileSync(join(project, '.tapjob', name), 'utf8')).replace(/^\uFEFF/, ''));
    return isObject(value) ? value : null;
  } catch (error) {
    return error.code === 'ENOENT' ? undefined : null;
  }
}
// The Sheet this project uses, or the one its unfinished setup is looking at. null
// when that cannot be told.
const sheetsOf = (project) => {
  const binding = local(project, 'binding.json');
  if (binding !== undefined) return text(binding?.sheetId) ? [binding.sheetId] : null;
  const pending = local(project, 'setup.json');
  if (pending === null) return null;
  if (pending?.reading === undefined) return [];
  return text(pending.reading) ? [pending.reading] : null;
};

// Makes an empty file that only one process can make. Whether it was this one.
function claim(path) {
  try {
    whileHeld(() => writeFileSync(path, '', { flag: 'wx', mode: 0o600 }));
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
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
function awaitWords(path, wait) {
  for (const end = Date.now() + wait; ; pause(25)) {
    const said = wordsOf(path);
    if (said || Date.now() >= end) return said;
  }
}

// Reads nobody will take any more: those of this session, and any that are old, but
// none that may still be in the middle of being written. Only plain files with a name
// the hook gives. Whatever else is there stays.
const NAME = /^[0-9a-f]{12}-[\w-]{1,100}$/;
const OURS = /\.(json|call|used)$/;
const isBeingWritten = (call) => Date.now() - (plain(call)?.mtimeMs ?? 0) < WRITING_MS && !wordsOf(call);
function sweep(project, { session, now }) {
  const folder = folderOf(project);
  if (!existsSync(folder)) return;
  for (const file of readdirSync(folder)) {
    const path = join(folder, file);
    const [ending, kind] = OURS.exec(file) ?? [''];
    const found = ending && NAME.test(file.slice(0, -ending.length)) ? plain(path) : null;
    if (!found) continue;
    const minutes = Math.abs(Date.parse(now) - found.mtimeMs) / 60000;
    if (kind !== 'json') {
      if (minutes > MARK_MINUTES) discard(path);
    } else if (((session && file.startsWith(mark(session))) || minutes > READ_MINUTES) && !isBeingWritten(path.replace(OURS, '.call'))) discard(path);
  }
}

// Whether it is gone. One that is still held goes with a later step.
function discard(path) {
  try {
    rmSync(path, { force: true, maxRetries: 10, retryDelay: 25 });
    return true;
  } catch {
    return false;
  }
}

const sameFields = (fields) => Array.isArray(fields) && fields.length === READ_FIELDS.length && READ_FIELDS.every((field) => fields.includes(field));
const asAsked = (request) => isObject(request) && request.includeGridData === true && sameFields(request.fields)
  && Object.entries(request).every(([key, value]) => ['spreadsheetId', 'includeGridData', 'fields'].includes(key) || value === false || value === null || (Array.isArray(value) && !value.length));

// ---- What the tool answered --------------------------------------------------

const cellOf = (cell) => {
  const { effectiveValue: value = {} } = isObject(cell) ? cell : { effectiveValue: null };
  if (value !== null && !isObject(value)) return undefined;
  const [[kind, v] = ['none', ''], ...more] = Object.entries(value ?? { none: 1 });
  if (more.length) return undefined;
  // As an unformatted read shows a formula that failed.
  if (kind === 'errorValue') return `#${v?.type ?? 'ERROR'}!`;
  const right = { none: v === '', stringValue: typeof v === 'string', boolValue: typeof v === 'boolean', numberValue: Number.isFinite(v) }[kind];
  return right ? v : undefined;
};

// Every tab from its first row to its last, or null. The grid's row count and the
// rows are from one answer, so no tab can have changed between them. A range
// that passes the grid is cut without a word, so the rows read are counted.
export function wholeAnswer(answer) {
  let parsed;
  try {
    parsed = JSON.parse(answer);
  } catch {
    return null;
  }
  const sheets = parsed?.content?.sheets ?? parsed?.sheets;
  if (!Array.isArray(sheets) || !sheets.length) return null;
  const tabs = [];
  for (const sheet of sheets) {
    const { properties, data } = sheet ?? {};
    const { title, sheetId = 0, gridProperties } = properties ?? {};
    if (!text(title) || !Number.isInteger(sheetId)) return null;
    const rows = gridProperties?.rowCount;
    // A chart has a sheet of its own, without rows.
    if (rows === undefined && !TABS_KEPT.includes(title)) continue;
    const [block, ...more] = Array.isArray(data) ? data : [];
    const lines = block?.rowData ?? [];
    if (!Number.isInteger(rows) || rows < 1 || !isObject(block) || more.length || (block.startRow ?? 0) !== 0 || (block.startColumn ?? 0) !== 0
      || !Array.isArray(block.rowMetadata) || block.rowMetadata.length !== rows || !Array.isArray(lines) || lines.length > rows
      || !lines.every((line) => (line === null || isObject(line)) && (line?.values === undefined || Array.isArray(line.values)))) return null;
    const values = lines.map((line) => (line?.values ?? []).map(cellOf));
    if (values.flat().some((v) => v === undefined)) return null;
    tabs.push({ title, sheetId, rows, values });
  }
  return tabs.length ? tabs : null;
}

// ---- The hook ----------------------------------------------------------------

// Claude Code writes a long answer to a file of its own and gives only the path. It is
// taken, and deleted, only as a plain file in the folder of this very session, with no
// link on the way. In any doubt it is left alone.
function savedByClaude(answer, { transcript_path: transcript, session_id: session }) {
  if (!text(transcript) || !isAbsolute(transcript) || !text(session) || !/^[\w-]+$/.test(session)) return null;
  const root = dirname(transcript);
  // A slash may come earlier in the line, so a path is looked for from each one.
  for (const [, path] of answer.slice(0, 4000).matchAll(/(?=((?:[A-Za-z]:[\\/]|\/)[^\n"<>|]*?[\\/]tool-results[\\/][\w.-]+\.(?:txt|json)))/g)) {
    const parts = path.split(/[\\/]/).slice(-3);
    if (parts[0] !== session) continue;
    try {
      const own = join(root, ...parts);
      if (isWithin(root, parts.slice(0, 2)) && isPlain(own) && realpathSync.native(own) === realpathSync.native(path)) return own;
    } catch {
      // Not a path, or none that is there.
    }
  }
  return null;
}
// The text of an answer. It may come in parts, also in a file, as [{ type, text }].
const textOf = (response) => {
  if (typeof response === 'string') return response;
  if (Array.isArray(response)) return response.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('');
  return Array.isArray(response?.content) ? textOf(response.content) : JSON.stringify(response ?? null);
};
function unwrapped(answer) {
  if (!/^\s*(?:\[|\{\s*"content"\s*:\s*\[)/.test(answer)) return answer;
  try {
    return textOf(JSON.parse(answer));
  } catch {
    return answer;
  }
}

const replace = (message) => ({ hookSpecificOutput: { hookEventName: 'PostToolUse', updatedMCPToolOutput: message } });

// For an answer that may hold rows and that nothing can be made of.
export const withheld = (why) => replace(`Not kept, and not shown: ${why} Stop, and tell the person.`);

// event: what Claude Code gives a hook. Returns what the hook prints, or null to
// leave the answer as it is: another tool, another Sheet, or no rows in it. However
// often it runs for one call, each time it says the same.
export function keepRead(event, { project, now = new Date().toISOString(), lockRoot, wait = WAIT_MS } = {}) {
  const request = event?.tool_input;
  if (event?.hook_event_name !== 'PostToolUse' || event.tool_name !== SHEETS_READ || !text(project)) return null;
  // Whose Sheet it is cannot be told then.
  if (!staysInside(project)) return withheld(`${LINKED}.`);
  const sheets = sheetsOf(project);
  if (!sheets) return withheld('the record of which Sheet this project uses cannot be read.');
  if (!sheets.includes(request?.spreadsheetId)) return null;
  if (request.includeGridData !== true && Array.isArray(request.fields) && request.fields.every((field) => /^sheets\.properties(\.|$)/.test(field))) return null;
  const { session_id: session, tool_use_id: id } = event;
  const name = text(session) && /^[\w-]{1,100}$/.test(id ?? '') ? `${mark(session)}-${id}` : null;
  const call = name && join(folderOf(project), `${name}.call`);
  try {
    if (call) {
      mkdirSync(folderOf(project), { recursive: true });
      if (!staysInside(project)) return withheld(`${LINKED}.`);
      if (!claim(call)) {
        const said = awaitWords(call, wait);
        if (said) return replace(said);
        // The run that was to do the work is gone.
        dropSaved(event);
        return replace('Not kept: another run of this hook did not finish, so nothing was read. Try once more. If it repeats, stop and tell the person.');
      }
    }
  } catch (error) {
    // Another run that has the call may be reading that file.
    if (!isPlain(call)) dropSaved(event);
    return replace(failed(error));
  }
  const said = keep(event, { project, name, now, lockRoot });
  try {
    if (call) whileHeld(() => writeFileSync(call, JSON.stringify({ said })));
    return replace(said);
  } catch (error) {
    // The others will say that it was not kept, so it is not.
    discard(join(folderOf(project), `${name}.json`));
    return replace(failed(error));
  }
}

const failed = (error) => `Not kept (${error.code ?? error.name}), so nothing was read. Try once more. If it repeats, stop and tell the person.`;
function dropSaved(event) {
  const answer = unwrapped(textOf(event.tool_response));
  const saved = /^\s*\{/.test(answer) ? null : savedByClaude(answer, event);
  if (saved) discard(saved);
}

// Keeps the answer of one call, and returns what the agent is told.
function keep(event, { project, name, now, lockRoot }) {
  const { tool_input: request, session_id: session } = event;
  let saved = null;
  try {
    let answer = unwrapped(textOf(event.tool_response));
    if (!/^\s*\{/.test(answer)) {
      saved = savedByClaude(answer, event);
      if (!saved) return `Not kept: the answer was not one that can be read. ${HOW}`;
      answer = unwrapped(whileHeld(() => readFileSync(saved, 'utf8')));
    }
    if (!asAsked(request)) return `Not kept, and its rows are not shown. ${HOW}`;
    const tabs = wholeAnswer(answer);
    if (!tabs) return `Not kept: a tab was not read to its last row. ${HOW} After three such answers, stop.`;
    if (!name) return 'Not kept: Claude Code did not name the session or the call. Stop, and tell the person that this version of Claude Code cannot run Tapjob.';
    sweep(project, { session, now });
    const path = join(folderOf(project), `${name}.json`);
    const kept = { session, run: localLockHolder(request.spreadsheetId, { root: lockRoot })?.runId ?? null, sheetId: request.spreadsheetId, request, at: now, answer };
    writeFileSync(path, JSON.stringify(kept), { flag: 'wx', mode: 0o600 });
    chmodSync(path, 0o600);
    return `Kept for the Tapjob script. Send "read": "${name}" with the next step, once, within ${READ_MINUTES} minutes. Tabs: ${JSON.stringify(tabs.map(({ title, sheetId, rows }) => ({ title, sheetId, rows })))}`;
  } catch (error) {
    return failed(error);
  } finally {
    if (saved) discard(saved);
  }
}

// ---- The scripts -------------------------------------------------------------

const again = (why) => ({ ok: false, reason: `${why} ${HOW}`, missing: ['read'] });

// The input of a step with the rows its `read` names, as { input }, or { refusal }.
// env: { session, now?, lockRoot? }; without a session, nothing is done. project:
// the data project. partial: tabs may still be missing, as during setup. bound: the
// step takes the `binding` itself.
//
// Neither an account, a tab’s name nor rows count when the agent gives them. The
// account is the one person who can open the file: a tool that reads it works for
// them. The binding is the one in the project.
export function takeRead(input, { session, now = new Date().toISOString(), lockRoot } = {}, { project = input?.root, partial = false, bound = false } = {}) {
  if (!session || !isObject(input)) return { input };
  // Checked before anything there is touched.
  if (text(project) && isAbsolute(project) && !staysInside(project)) return { refusal: { ok: false, reason: `Nothing was changed: ${LINKED}.` } };
  const { read, accounts, sheetId, tabNames, ...rest } = input;
  if (rest.binding !== undefined || bound) rest.binding = (text(project) && local(project, 'binding.json')) || undefined;
  if (isObject(rest.tabs) && Object.keys(rest.tabs).length) {
    return { refusal: { ok: false, reason: 'The rows of the Sheet did not come from the Tapjob hook, so nothing was used or changed. Open a new Claude Code session in this project and try again. If it repeats, ask whoever set up Tapjob to check the installation.' } };
  }
  const { owner } = isObject(rest.file) ? access(rest.file) : {};
  const given = { ...rest, ...(owner && { accounts: [owner] }) };
  if (!text(project) || !isAbsolute(project)) return { input: given };
  if (read === undefined || read === null) {
    sweep(project, { now });
    return { input: given };
  }
  const path = typeof read === 'string' && NAME.test(read) ? join(folderOf(project), `${read}.json`) : null;
  let kept;
  try {
    kept = path && isPlain(path) ? whileHeld(() => readFileSync(path, 'utf8')) : null;
  } catch {
    kept = null;
  }
  if (kept === null) {
    sweep(project, { session, now });
    return { refusal: again('That read was used before, or was never kept.') };
  }
  // First of all, whatever is wrong with it. Of two scripts at once, one gets it.
  let first = false;
  try {
    first = claim(join(folderOf(project), `${read}.used`));
  } catch {
    return { refusal: again('That read could not be marked as used, so it was not used.') };
  }
  sweep(project, { session, now });
  if (!first) return { refusal: again('That read was used before, or was never kept.') };
  if (!discard(path)) return { refusal: again('That read could not be deleted, so it was not used.') };
  try {
    kept = JSON.parse(kept);
  } catch {
    return { refusal: again('That read is damaged.') };
  }
  const minutes = (Date.parse(now) - Date.parse(kept.at)) / 60000;
  // Whoever holds this machine's lock, it is the same as when the Sheet was read. A run
  // that is over is taken over with such a read, so it need not be this one.
  if (kept.session !== session || kept.run !== (localLockHolder(kept.sheetId, { root: lockRoot })?.runId ?? null)) return { refusal: again('That read was made for another run.') };
  if (!(minutes >= -1 && minutes <= READ_MINUTES)) return { refusal: again(`That read is more than ${READ_MINUTES} minutes old.`) };
  if (!sheetsOf(project)?.includes(kept.sheetId) || kept.request?.spreadsheetId !== kept.sheetId || !asAsked(kept.request)) return { refusal: again('That read is not one of the bound Sheet.') };
  const tabs = wholeAnswer(kept.answer);
  if (!tabs) return { refusal: again('A tab was not read to its last row.') };
  const gone = TAB_NAMES.filter((name) => !tabs.some((tab) => tab.title === name));
  if (gone.length && !partial) return { refusal: { ok: false, reason: `The Sheet has no tab named ${gone.join(' or ')}, so nothing was changed. Restore it from the Sheet’s version history.` } };
  return {
    input: {
      ...given, sheetId: kept.sheetId, tabNames: tabs.map((tab) => tab.title),
      tabs: Object.fromEntries(tabs.filter((tab) => TABS_KEPT.includes(tab.title)).map(({ title, rows, values }) => (
        [title, { pages: [{ startRow: 1, count: rows, values, more: false, grid: { before: rows, after: rows } }] }]
      ))),
    },
  };
}

// A result that names what is missing, in the names Claude Code has for it.
const NAMES = { 'file.shared': 'file.visibility', 'file.sharedWith': 'file.permissions', 'file.owner': 'file.permissions' };
export function forClaude(result, { file } = {}) {
  if (!result?.missing) return result;
  const names = [...new Set(result.missing.flatMap((name) => {
    if (/^(tabs|sheetId)\b/.test(name)) return ['read'];
    if (name === 'accounts') return isObject(file) ? fileLacks(file) : ['file'];
    return [name];
  }).map((name) => (name.startsWith('file.searches') || name === 'file.title' ? 'file.trashed' : NAMES[name] ?? name)))];
  if (names.length && names.join() === result.missing.join()) return result;
  return {
    ...result,
    ...missingInput(names, [
      names.some((name) => name.startsWith('file')) && 'Copy `file` from get_file_metadata, asked with `includeRichMetadata`, and add its `permissions` from get_file_permissions.',
      names.includes('read') && `${HOW} ${NO_HOOK}`,
    ].filter(Boolean).join(' ')),
  };
}
