// How the rows of the Sheet reach the scripts in Claude Code. There an agent
// cannot pass what a tool answered to a script by program, so a hook keeps the
// answer of one tool, the read of the person's own Sheet, in the data project:
//
//   .tapjob/reads/<name>.json   one read: { session, run, sheetId, request, at, answer },
//                               `run` being the one that held the lock then
//
// `keepRead` is that hook (../keep-read.mjs) and `takeRead` the only reader. A read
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
const isPlain = (path) => {
  const found = entry(path);
  return Boolean(found?.isFile()) && found.nlink <= 1;
};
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
    return ['binding.json', 'setup.json'].every((name) => !entry(join(project, '.tapjob', name)) || Boolean(entry(join(project, '.tapjob', name)).isFile()));
  } catch {
    return false;
  }
}
const LINKED = 'the folder .tapjob of this project is a link or holds one, so nothing in it was read, written or deleted. Ask whoever set up Tapjob to put a real folder there';

function local(project, name) {
  try {
    const value = JSON.parse(readFileSync(join(project, '.tapjob', name), 'utf8').replace(/^\uFEFF/, ''));
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}
// The Sheet this project uses, or the one its unfinished setup is looking at.
const sheetsOf = (project) => {
  const binding = local(project, 'binding.json');
  return [binding ? binding.sheetId : local(project, 'setup.json')?.reading].filter(text);
};

// Reads nobody will take any more: those of this session, and any that are old. Only
// plain files with a name the hook gives. Whatever else is there stays.
const NAME = /^[0-9a-f]{12}-[\w-]{1,100}$/;
function sweep(project, { session, now }) {
  const folder = folderOf(project);
  if (!existsSync(folder)) return;
  for (const file of readdirSync(folder)) {
    const path = join(folder, file);
    if (!file.endsWith('.json') || !NAME.test(file.slice(0, -5)) || !isPlain(path)) continue;
    const minutes = (Date.parse(now) - (entry(path)?.mtimeMs ?? 0)) / 60000;
    if ((session && file.startsWith(mark(session))) || Math.abs(minutes) > READ_MINUTES) discard(path);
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
// leave the answer as it is: another tool, another Sheet, or no rows in it.
export function keepRead(event, { project, now = new Date().toISOString(), lockRoot } = {}) {
  const request = event?.tool_input;
  if (event?.hook_event_name !== 'PostToolUse' || event.tool_name !== SHEETS_READ || !text(project)) return null;
  // Whose Sheet it is cannot be told then.
  if (!staysInside(project)) return withheld(`${LINKED}.`);
  if (!sheetsOf(project).includes(request?.spreadsheetId)) return null;
  if (request.includeGridData !== true && Array.isArray(request.fields) && request.fields.every((field) => /^sheets\.properties(\.|$)/.test(field))) return null;
  let saved = null;
  try {
    let answer = unwrapped(textOf(event.tool_response));
    if (!/^\s*\{/.test(answer)) {
      saved = savedByClaude(answer, event);
      if (!saved) return replace(`Not kept: the answer was not one that can be read. ${HOW}`);
      answer = unwrapped(readFileSync(saved, 'utf8'));
    }
    if (!asAsked(request)) return replace(`Not kept, and its rows are not shown. ${HOW}`);
    const tabs = wholeAnswer(answer);
    if (!tabs) return replace(`Not kept: a tab was not read to its last row. ${HOW} After three such answers, stop.`);
    const { session_id: session, tool_use_id: id } = event;
    if (!text(session) || !/^[\w-]{1,100}$/.test(id ?? '')) return replace(`Not kept: Claude Code did not name the session or the call. Stop, and tell the person that this version of Claude Code cannot run Tapjob.`);
    sweep(project, { session, now });
    const name = `${mark(session)}-${id}`;
    mkdirSync(folderOf(project), { recursive: true });
    if (!staysInside(project)) return withheld(`${LINKED}.`);
    const path = join(folderOf(project), `${name}.json`);
    const kept = { session, run: localLockHolder(request.spreadsheetId, { root: lockRoot })?.runId ?? null, sheetId: request.spreadsheetId, request, at: now, answer };
    writeFileSync(path, JSON.stringify(kept), { flag: 'wx', mode: 0o600 });
    chmodSync(path, 0o600);
    return replace(`Kept for the Tapjob script. Send "read": "${name}" with the next step, once, within ${READ_MINUTES} minutes. Tabs: ${JSON.stringify(tabs.map(({ title, sheetId, rows }) => ({ title, sheetId, rows })))}`);
  } catch (error) {
    return replace(`Not kept (${error.code ?? error.name}), so nothing was read. Try once more. If it repeats, stop and tell the person.`);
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
    kept = path && isPlain(path) ? readFileSync(path, 'utf8') : null;
  } catch {
    kept = null;
  }
  if (kept === null) {
    sweep(project, { session, now });
    return { refusal: again('That read was used before, or was never kept.') };
  }
  // First of all, whatever is wrong with it.
  sweep(project, { session, now });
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
  if (!sheetsOf(project).includes(kept.sheetId) || kept.request?.spreadsheetId !== kept.sheetId || !asAsked(kept.request)) return { refusal: again('That read is not one of the bound Sheet.') };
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
