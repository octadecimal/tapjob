// How what a script wants saved reaches the Sheet in Claude Code, and what Drive said
// of its file reaches the script. An agent there would have to type both again, word
// for word, and everything it types or sees is sent again with every later call:
//
//   .tapjob/reads/<session>-<id>.save   what the last step wants saved:
//                                       { session, run, sheetId, tabs, at, asked }
//   .tapjob/reads/<session>-<id>.sent   the same, once a write of the Sheet took it
//   .tapjob/reads/<session>-<id>.file   one answer of Drive about the file:
//                                       { session, tool, at, answer }
//
// A script keeps at most one `.save` (`keepSave`). The agent writes SAVE in place of
// the cells, and the hook (../keep-read.mjs) puts the kept ones there before the call is
// made (`fillWrite`). They are used once: after a lost save the step is run again.
// Nothing about Google changes, and the next step still reads the Sheet to see the save.
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claim, discard, folderOf, isPlain, LINKED, mark, pause, plain, sheetsOf, staysInside, text, whileHeld } from './claude-files.mjs';
import { localLockHolder } from './local-lock.mjs';
import { isObject } from './values.mjs';

export const SHEETS_WRITE = 'mcp__claude_ai_Google_Sheets__update_spreadsheet';
export const FILE_READS = ['mcp__claude_ai_Google_Drive__get_file_metadata', 'mcp__claude_ai_Google_Drive__get_file_permissions'];
// In a request that Google refuses as it stands, so without the hook nothing is written.
export const SAVE = 'tapjob:save';
export const SAVE_REQUEST = { updateCells: { fields: SAVE } };
export const SAVE_MINUTES = 10;

const minutesOf = (at, now) => (Date.parse(now) - Date.parse(at)) / 60000;
const soon = (at, now) => minutesOf(at, now) >= -1 && minutesOf(at, now) <= SAVE_MINUTES;
const holder = (sheetId, lockRoot) => localLockHolder(sheetId, { root: lockRoot })?.runId ?? null;
// This session's files of one kind, the newest first.
const mine = (project, session, kind) => {
  const folder = folderOf(project);
  if (!text(session) || !existsSync(folder)) return [];
  return readdirSync(folder).filter((name) => name.startsWith(`${mark(session)}-`) && name.endsWith(`.${kind}`))
    .map((name) => ({ path: join(folder, name), at: plain(join(folder, name))?.mtimeMs })).filter(({ at }) => at !== undefined).sort((a, b) => b.at - a.at).map(({ path }) => path);
};
const parsed = (path) => {
  try {
    const value = isPlain(path) ? JSON.parse(whileHeld(() => readFileSync(path, 'utf8'))) : null;
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
};
export const forgetKept = (project, session, kinds) => { for (const kind of kinds) for (const path of mine(project, session, kind)) discard(path); };

// ---- What a step wants saved -------------------------------------------------

const cellsIn = ({ appends = [], updates = [], ops = [] }) => [
  ...ops.flatMap((op) => ({ appendRows: () => [{ tab: op.tab, rows: op.rows }], updateCells: () => op.cells, addTab: () => [{ addTab: op.tab }], writeHeader: () => [{ tab: op.tab, firstRow: op.header }] }[op.op]())),
  ...appends.map(({ tab, values, rows = [values] }) => ({ tab, rows })), ...updates,
];
const typed = (value) => ({ userEnteredValue: value === '' || value === null || value === undefined ? {} : { [{ string: 'stringValue', boolean: 'boolValue', number: 'numberValue' }[typeof value]]: value } });
const rowsIn = (rows) => rows.map((row) => ({ values: row.map(typed) }));

// The requests of Google Sheets for it, in the order given. tabs: of the read the step took.
export function requestsFor(asked, tabs) {
  const ids = new Map(tabs.map(({ title, sheetId }) => [title, sheetId]));
  const idOf = (tab) => {
    if (!ids.has(tab)) throw new Error(`no tab ${tab}`);
    return ids.get(tab);
  };
  const cells = (tab, rowIndex, columnIndex, rows) => ({ updateCells: { start: { sheetId: idOf(tab), rowIndex, columnIndex }, rows: rowsIn(rows), fields: 'userEnteredValue' } });
  return cellsIn(asked).filter(({ rows }) => !rows || rows.length).map(({ addTab, firstRow, tab, rows, row, column, value }) => {
    if (addTab) {
      ids.set(addTab, Math.max(1000, ...ids.values()) + 1);
      return { addSheet: { properties: { title: addTab, sheetId: ids.get(addTab) } } };
    }
    if (firstRow) return cells(tab, 0, 0, [firstRow]);
    if (rows) return { appendCells: { sheetId: idOf(tab), rows: rowsIn(rows), fields: 'userEnteredValue' } };
    return cells(tab, row - 1, column, [[value]]);
  });
}

// A step's answer with `save` in place of the rows and cells, which are kept here, or
// the answer as it is: outside Claude Code, and for a step that read no Sheet. taken:
// what `takeRead` said of that read. `asked` may hold more, for `lastSave`. ok: the step
// went on, so what an earlier one wanted saved and nobody sent is out of date.
export function keepSave(answer, asked, { session, project, taken, ok = true, now = new Date().toISOString(), lockRoot }) {
  if (!session || !taken) return answer;
  if (!cellsIn(asked).length) {
    if (ok) forgetKept(project, session, ['save']);
    return answer;
  }
  const requests = requestsFor(asked, taken.tabs);
  const folder = folderOf(project);
  mkdirSync(folder, { recursive: true });
  if (!staysInside(project)) throw new Error('linked');
  forgetKept(project, session, ['save', 'sent']);
  const path = join(folder, `${mark(session)}-${randomUUID()}.save`);
  writeFileSync(path, JSON.stringify({ session, run: holder(taken.sheetId, lockRoot), sheetId: taken.sheetId, tabs: taken.tabs, at: now, asked }), { flag: 'wx', mode: 0o600 });
  chmodSync(path, 0o600);
  return { ...answer, save: `${requests.length} change${requests.length === 1 ? '' : 's'} to save` };
}
// What the last step of this session wanted saved, whether it was sent or not.
export const lastSave = (project, session) => mine(project, session, 'sent').concat(mine(project, session, 'save')).map(parsed).find(Boolean)?.asked ?? null;

const answered = (more) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...more } });
export const refuseWrite = (why) => answered({ permissionDecision: 'deny', permissionDecisionReason: `Nothing was written: ${why}` });
const RERUN = 'Read the Sheet again and run that step again.';

// The hook before a write of the bound Sheet. Several runs of it may work at once on one
// call: whichever renames the file, they all find it under the name of this call.
export function fillWrite(event, { project, now = new Date().toISOString(), lockRoot }) {
  const { tool_input: input, session_id: session, tool_use_id: id } = event;
  const asks = JSON.stringify(input?.requests ?? null).includes(SAVE);
  if (!asks && !sheetsOf(project)?.includes(input?.spreadsheetId)) return null;
  if (!staysInside(project)) return refuseWrite(`${LINKED}.`);
  // A read from before a write says nothing of what is there after it.
  forgetKept(project, session, ['json']);
  if (!asks) return null;
  if (input.requests.length !== 1 || !text(session) || !/^[\w-]{1,100}$/.test(id ?? '')) return refuseWrite(`a request with ${SAVE} goes alone.`);
  const sent = join(folderOf(project), `${mark(session)}-${id}.sent`);
  for (let tries = 0; !isPlain(sent) && tries < 4; tries += 1) {
    const [path] = mine(project, session, 'save');
    try {
      if (path) renameSync(path, sent);
    } catch {
      // Another run of this hook has it, or it is held for a moment.
    }
    if (!isPlain(sent)) pause(25);
  }
  const kept = parsed(sent);
  if (!kept) return refuseWrite('no step has an answer waiting to be saved. A refused step has none, and one that was sent is not sent twice. Look at the last answer of the script.');
  if (kept.session !== session || kept.sheetId !== input.spreadsheetId || kept.run !== holder(kept.sheetId, lockRoot)) return refuseWrite(`that answer was made for another Sheet or run. ${RERUN}`);
  if (!soon(kept.at, now)) return refuseWrite(`that answer is more than ${SAVE_MINUTES} minutes old. ${RERUN}`);
  return answered({ updatedInput: { spreadsheetId: input.spreadsheetId, requests: requestsFor(kept.asked, kept.tabs) } });
}

// ---- What Drive said of the file ---------------------------------------------

// The hook after a look at the bound file. Drive's answer is kept as it came, and once
// the Sheet is bound the agent need not see it. Whatever is odd about it is left to see.
export function keepFile(event, { project, now = new Date().toISOString() }) {
  const { tool_input: input, session_id: session, tool_use_id: id, tool_response: response } = event;
  if (!FILE_READS.includes(event.tool_name) || !text(session) || !/^[\w-]{1,100}$/.test(id ?? '') || !staysInside(project) || !sheetsOf(project)?.includes(input?.fileId)) return null;
  const answer = objectIn(response);
  if (!answer || (event.tool_name === FILE_READS[0] ? answer.id !== input.fileId : !Array.isArray(answer.permissions))) return null;
  mkdirSync(folderOf(project), { recursive: true });
  const path = join(folderOf(project), `${mark(session)}-${id}.file`);
  // Of several runs for one call, the first keeps it.
  if (staysInside(project) && claim(`${path.slice(0, -5)}.used`)) writeFileSync(path, JSON.stringify({ session, tool: event.tool_name, at: now, answer }), { flag: 'wx', mode: 0o600 });
  if (!existsSync(join(project, '.tapjob', 'binding.json'))) return null;
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedMCPToolOutput: 'Kept for the Tapjob script. Send "file": "latest" with the next step.' } };
}
function objectIn(response) {
  try {
    const words = typeof response === 'string' ? response : (Array.isArray(response) ? response : response?.content)?.map((part) => part?.text ?? '').join('');
    const value = JSON.parse(words);
    const inner = isObject(value?.content) ? value.content : value;
    return isObject(inner) ? inner : null;
  } catch {
    return null;
  }
}
// `file` for the scripts, of the newest answers kept for this session and not older than
// a read may be. A part that was not asked for is left out, and the script names it.
export function keptFile(project, session, now) {
  if (!staysInside(project)) return undefined;
  const all = mine(project, session, 'file').map(parsed).filter((one) => one?.session === session && soon(one.at, now));
  const [about, access] = FILE_READS.map((tool) => all.find((one) => one.tool === tool)?.answer);
  if (!about) return undefined;
  const { id, title, owner, trashed, visibility } = about;
  return { id, title, owner, trashed, visibility, ...(access && { permissions: access.permissions }) };
}
