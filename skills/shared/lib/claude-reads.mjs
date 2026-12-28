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
// are refused. What goes the other way is in claude-saves.mjs. Codex uses none of
// this: see ../connected-tools.md.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { awaitWords, claim, discard, folderOf, isPlain, isWithin, LINKED, local, mark, plain, sheetsOf, staysInside, text } from './claude-files.mjs';
import { callName, readBegins } from './claude-order.mjs';
import { lookFor, stepBegins, takeFile } from './claude-saves.mjs';
import { isFullPath, localLockHolder, whileHeld } from './local-lock.mjs';
import { ALL_TAB_NAMES, APPLICATION_HISTORY_TAB, missingInput, TAB_NAMES, tabNamesForVersion } from './schema.mjs';
import { parseSchemaVersion } from './profile.mjs';
import { access, fileLacks } from './sheet-file.mjs';
import { isObject } from './values.mjs';

export const SHEETS_READ = 'mcp__claude_ai_Google_Sheets__get_spreadsheet';
// `effectiveValue` is the unformatted value with its type. The row sizes are there
// to be counted: one for every row that was read, also the blank ones at the end.
export const READ_FIELDS = [
  'sheets.properties.sheetId', 'sheets.properties.title', 'sheets.properties.gridProperties.rowCount', 'sheets.properties.gridProperties.columnCount',
  'sheets.data.startRow', 'sheets.data.startColumn', 'sheets.data.rowMetadata.pixelSize', 'sheets.data.rowData.values.effectiveValue',
];
export const READ_MINUTES = 10;
// How long a run of the hook waits for the one that does the work, and how long that
// one may be writing. Claude Code gives a hook a minute at the least.
const WAIT_MS = 20000;
const WRITING_MS = 60000;
// `.call` and `.used` stay longer than any late run could take.
const MARK_MINUTES = 24 * 60;
// Setup's own tab, read beside the known Tapjob tabs for a Sheet's schema version.
const V1_KEPT = [...TAB_NAMES, 'Setup check'];
const V2_KEPT = [...ALL_TAB_NAMES, 'Setup check'];

// Which tabs a Sheet must have depends on its schemaVersion in Profile:
// version 1 never had ApplicationHistory, so nobody is told to restore it.
function profileSchemaVersion(values) {
  const [header, ...rows] = values ?? [];
  if (!Array.isArray(header)) return undefined;
  const keyAt = header.indexOf('key');
  const valAt = header.indexOf('value');
  if (keyAt < 0 || valAt < 0) return undefined;
  const matches = rows.filter((line) => line?.[keyAt] === 'schemaVersion');
  const raw = matches.length === 1 ? matches[0]?.[valAt] : undefined;
  return parseSchemaVersion(raw);
}

function isVersion2ProfileValues(values) {
  return profileSchemaVersion(values) === 2;
}

function requiredTabs(tabs) {
  const profile = tabs.find((tab) => tab.title === 'Profile');
  return isVersion2ProfileValues(profile?.values) ? tabNamesForVersion(2) : TAB_NAMES;
}
const HOW = `Read the Sheet again: ${SHEETS_READ} with the \`spreadsheetId\` alone, then send \`"read": "latest"\`, once.`;
const NO_HOOK = 'If that tool answered with tabs or rows and not with “Kept”, the Tapjob hook is not running here: send nothing of them, tell the person to open a new Claude Code session in this project, and stop.';

export const claudeSession = (variables = process.env) => (variables.CLAUDECODE === '1' ? variables.CLAUDE_CODE_SESSION_ID || 'unknown' : undefined);

// What nobody will take any more: the reads of this session, and all that is old,
// but no read that may still be in the middle of being written. Only plain files with a
// name the hook or a script gives. Whatever else is there stays. A save is looked for as
// long as anybody may go on with it.
const NAME = /^[0-9a-f]{12}-[\w-]{1,100}$/;
const OURS = /\.(json|call|used|asked|file|save|sent|began|writing|wrote)$/;
const SHORT = ['json', 'asked', 'file'];
const isBeingWritten = (call) => Date.now() - (plain(call)?.mtimeMs ?? 0) < WRITING_MS && !awaitWords(call);
function sweep(project, { session, now }) {
  const folder = folderOf(project);
  if (!existsSync(folder)) return;
  for (const file of readdirSync(folder)) {
    const path = join(folder, file);
    const [ending, kind] = OURS.exec(file) ?? [''];
    const found = ending && NAME.test(file.slice(0, -ending.length)) ? plain(path) : null;
    if (!found) continue;
    const minutes = Math.abs(Date.parse(now) - found.mtimeMs) / 60000;
    if (!SHORT.includes(kind)) {
      if (minutes > MARK_MINUTES) discard(path);
    } else if (((session && kind === 'json' && file.startsWith(mark(session))) || minutes > READ_MINUTES) && !(kind === 'json' && isBeingWritten(path.replace(OURS, '.call')))) discard(path);
  }
}

// The name of the newest read kept for this session. Two of the same moment are both from
// after the last write, or neither counts.
export function newestRead(project, session) {
  const folder = folderOf(project);
  if (!existsSync(folder)) return null;
  const [newest] = readdirSync(folder).filter((file) => file.startsWith(`${mark(session)}-`) && file.endsWith('.json'))
    .map((file) => ({ name: file.slice(0, -5), at: plain(join(folder, file))?.mtimeMs ?? 0 })).sort((a, b) => b.at - a.at || (a.name < b.name ? 1 : -1));
  return newest?.name ?? null;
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
  const profileSheet = sheets.find((sheet) => sheet?.properties?.title === 'Profile');
  const profileLines = profileSheet?.data?.[0]?.rowData;
  const profileValues = Array.isArray(profileLines)
    ? profileLines.map((line) => (Array.isArray(line?.values) ? line.values.map(cellOf) : []))
    : [];
  const profileVer = profileSchemaVersion(profileValues);
  const tabsKept = profileVer === 2 || profileVer === '2-to-1' ? V2_KEPT : V1_KEPT;
  const tabs = [];
  const allSheets = [];
  for (const sheet of sheets) {
    const { properties, data } = sheet ?? {};
    const { title, sheetId, gridProperties } = properties ?? {};
    const explicitSheetId = Number.isInteger(sheetId);
    if (!text(title) || (sheetId !== undefined && !explicitSheetId)) return null;
    const resolvedSheetId = explicitSheetId ? sheetId : 0;
    const rows = gridProperties?.rowCount;
    const columns = Number.isInteger(gridProperties?.columnCount) ? gridProperties.columnCount : undefined;
    allSheets.push({ title, sheetId: resolvedSheetId, explicitSheetId, isChart: rows === undefined, ...(columns !== undefined && { columns }) });
    // A chart has a sheet of its own, without rows. Version 1 ignores ApplicationHistory completely.
    if (rows === undefined && !tabsKept.includes(title)) continue;
    const [block, ...more] = Array.isArray(data) ? data : [];
    const lines = block?.rowData ?? [];
    if (!Number.isInteger(rows) || rows < 1 || !isObject(block) || more.length || (block.startRow ?? 0) !== 0 || (block.startColumn ?? 0) !== 0
      || !Array.isArray(block.rowMetadata) || block.rowMetadata.length !== rows || !Array.isArray(lines) || lines.length > rows
      || !lines.every((line) => (line === null || isObject(line)) && (line?.values === undefined || Array.isArray(line.values)))) return null;
    const values = lines.map((line) => (line?.values ?? []).map(cellOf));
    if (values.flat().some((v) => v === undefined)) return null;
    tabs.push({ title, sheetId: resolvedSheetId, explicitSheetId, rows, ...(columns !== undefined && { columns }), values });
  }
  if (!tabs.length) return null;
  Object.defineProperty(tabs, 'allSheets', { value: allSheets });
  return tabs;
}

// ---- The hook ----------------------------------------------------------------

// Before a read of this project's Sheet that says nothing but which one: the rest of
// the request, always the same. Without the hook such a read shows no rows. Before any
// read of it: which writes were over by then.
export function fillRead(event, { project, now = new Date().toISOString() }) {
  const { tool_input: input } = event;
  if (!staysInside(project)) return null;
  const name = callName(event.session_id, event.tool_use_id);
  if (name && sheetsOf(project)?.includes(input?.spreadsheetId)) readBegins(project, name, { sheetId: input.spreadsheetId, now });
  if (Object.keys(input ?? {}).join() !== 'spreadsheetId' || !sheetsOf(project)?.includes(input.spreadsheetId)) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { spreadsheetId: input.spreadsheetId, includeGridData: true, fields: READ_FIELDS } } };
}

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
  const name = callName(session, id);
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
    return `Kept for the Tapjob script. Send "read": "latest" with the next step. Its name is "${name}".`;
  } catch (error) {
    return failed(error);
  } finally {
    if (saved) discard(saved);
  }
}

// ---- The scripts -------------------------------------------------------------

const again = (why) => ({ ok: false, reason: `${why} ${HOW}`, missing: ['read'] });

// The input of a step with the rows its `read` names, as { input, taken, drive }, or { refusal }.
// taken: { sheetId, tabs, runId, left, look }, the Sheet with its rows and the saves they miss, and drive, what was kept of Drive, are
// for claude-saves.mjs. No step but one that
// only looks (`look`) goes on without the last save of its own run.
// env: { session, now?, lockRoot? }; without a session, nothing is done. project:
// the data project. partial: tabs may still be missing, as during setup. bound: the
// step takes the `binding` itself. `"latest"` as `read` or `file` is the newest that was kept for this session.
// `unsaved` beside a refusal: the rows were read, and only the last save is not in them.
//
// Neither an account, a tab’s name nor rows count when the agent gives them. The
// account is the one person who can open the file: a tool that reads it works for
// them. The binding is the one in the project.
export function takeRead(input, { session, now = new Date().toISOString(), lockRoot } = {}, { project, partial = false, bound = false, look = false, skipLanding = false, includeApplicationHistory = false } = {}) {
  if (!session) return { input };
  if (!isFullPath(project)) return { input };
  // Checked before anything there is touched.
  if (!staysInside(project)) return { refusal: { ok: false, reason: `Nothing was changed: ${LINKED}.` } };
  stepBegins(project, session);
  if (!isObject(input)) return { input };
  const { read: asked, accounts, sheetId, tabNames, ...rest } = input;
  const read = asked === 'latest' ? newestRead(project, session) ?? asked : asked;
  const { file, records: drive = [] } = takeFile(project, { session, now, lockRoot });
  if (rest.file === 'latest') rest.file = file;
  if (rest.binding !== undefined || bound) rest.binding = local(project, 'binding.json') || undefined;
  if (isObject(rest.tabs) && Object.keys(rest.tabs).length) {
    return { refusal: { ok: false, reason: 'The rows of the Sheet did not come from the Tapjob hook, so nothing was used or changed. Open a new Claude Code session in this project and try again. If it repeats, ask whoever set up Tapjob to check the installation.' } };
  }
  const { owner } = isObject(rest.file) ? access(rest.file) : {};
  const given = { ...rest, ...(owner && { accounts: [owner] }) };
  if (read === undefined || read === null) {
    sweep(project, { now });
    return { input: given, drive };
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
  const required = requiredTabs(tabs);
  const gone = required.filter((name) => !tabs.some((tab) => tab.title === name));
  if (gone.length && !partial) return { refusal: { ok: false, reason: `The Sheet has no tab named ${gone.join(' or ')}, so nothing was changed. Restore it from the Sheet’s version history.` } };
  const { why, left } = lookFor(project, { session, runId: input.runId, sheetId: kept.sheetId, tabs, read, now, lockRoot, look, skipLanding });
  if (why) return { refusal: again(why), unsaved: true };
  const profile = tabs.find((tab) => tab.title === 'Profile');
  const profileVer = profileSchemaVersion(profile?.values);
  const keptTabs = includeApplicationHistory || (partial && profileVer !== 1)
    ? [...new Set([...required, APPLICATION_HISTORY_TAB, 'Setup check'])]
    : [...required, 'Setup check'];
  let extraMeta = {};
  if (includeApplicationHistory) {
    const allSheets = tabs.allSheets ?? tabs;
    const missingExplicit = allSheets.filter((s) => !s.explicitSheetId);
    const allowSingleZero = missingExplicit.length === 1
      && allSheets.length > 1
      && !allSheets.some((s) => s.explicitSheetId && s.sheetId === 0)
      && missingExplicit[0].title !== APPLICATION_HISTORY_TAB;
    const tabIds = {};
    for (const sheet of allSheets) {
      if (sheet.explicitSheetId) tabIds[sheet.title] = sheet.sheetId;
      else if (allowSingleZero) tabIds[sheet.title] = 0;
    }
    const tabColumns = Object.fromEntries(tabs.filter((t) => Number.isInteger(t.columns)).map((t) => [t.title, t.columns]));
    extraMeta = { allTabNames: allSheets.map((s) => s.title), tabIds, tabColumns };
  }
  return {
    drive,
    taken: { sheetId: kept.sheetId, tabs, runId: input.runId, left, look },
    input: {
      ...given, sheetId: kept.sheetId, tabNames: tabs.map((tab) => tab.title), ...extraMeta,
      tabs: Object.fromEntries(tabs.filter((tab) => keptTabs.includes(tab.title)).map(({ title, rows, values }) => (
        [title, { pages: [{ startRow: 1, count: rows, values, more: false, grid: { before: rows, after: rows } }] }]
      ))),
    },
  };
}

const FILE = 'Call get_file_metadata with `includeRichMetadata`, and get_file_permissions, both for this step, and send `"file": "latest"`.';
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
      names.some((name) => name.startsWith('file')) && FILE,
      names.includes('read') && `${HOW} ${NO_HOOK}`,
    ].filter(Boolean).join(' ')),
  };
}
// The same for a step between two full checks, after a refusal: the next one is a full
// check, so it takes the file too.
export function alsoFile(result) {
  if (!result.missing || result.missing.some((name) => name.startsWith('file'))) return result;
  return { ...result, reason: `${result.reason} After a refusal the file is looked at again too: ${FILE}`, missing: [...result.missing, 'file'] };
}
