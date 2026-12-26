// How what a script wants saved reaches the Sheet in Claude Code, and what Drive said
// of its file reaches the script. An agent there would have to type both again, word
// for word, and everything it types or sees is sent again with every later call:
//
//   .tapjob/reads/<name>.save    what the last step wants saved, ready for the next write:
//                                { session, run, step, sheetId, tabs, at, asked, parts, again?, tries? }
//   .tapjob/reads/<name>.sent    the same, once a write took it or the next step began
//   .tapjob/reads/<name>.asked   Drive is asked about the file: { tool, fileId, run }
//   .tapjob/reads/<name>.file    what it answered: { session, tool, fileId, run, at, answer }
//
// The agent writes SAVE in place of the cells, and the hook (../keep-read.mjs) puts the
// kept ones there before the call is made (`fillWrite`), once. The record stays until a
// step was given rows that show it (`unsaved`): until then no step of any skill goes on.
// One that never arrived is sent again only under a name of its own, SAVE_AGAIN, so that a
// call written before that was known sends nothing.
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { awaitWords, claim, discard, folderOf, isPlain, LINKED, mark, sheetsOf, staysInside, text } from './claude-files.mjs';
import { callName, unseen, WRITE_MINUTES, writeBegins, writeEnds } from './claude-order.mjs';
import { landed, partsOf } from './landed.mjs';
import { localLockHolder, pause, whileHeld } from './local-lock.mjs';
import { isObject } from './values.mjs';

export const SHEETS_WRITE = 'mcp__claude_ai_Google_Sheets__update_spreadsheet';
export const FILE_READS = ['mcp__claude_ai_Google_Drive__get_file_metadata', 'mcp__claude_ai_Google_Drive__get_file_permissions'];
// In a request that Google refuses as it stands, so without the hook nothing is written.
export const SAVE = 'tapjob:save';
export const SAVE_REQUEST = { updateCells: { fields: SAVE } };
export const SAVE_AGAIN = `${SAVE}:again`;
export const SAVE_AGAIN_REQUEST = { updateCells: { fields: SAVE_AGAIN } };
export const SAVE_MINUTES = 10;

const minutesOf = (at, now) => (Date.parse(now) - Date.parse(at)) / 60000;
const soon = (at, now) => minutesOf(at, now) >= -1 && minutesOf(at, now) <= SAVE_MINUTES;
const holder = (sheetId, lockRoot) => localLockHolder(sheetId, { root: lockRoot })?.runId ?? null;
const named = (project, fits) => {
  const folder = folderOf(project);
  return existsSync(folder) ? readdirSync(folder).filter(fits).sort().map((name) => join(folder, name)).filter(isPlain) : [];
};
const mine = (project, session, ...kinds) => (text(session) ? named(project, (name) => name.startsWith(`${mark(session)}-`) && kinds.some((kind) => name.endsWith(`.${kind}`))) : []);
const nameOf = (path) => path.split(/[\\/]/).at(-1).replace(/\.\w+$/, '');
const parsed = (path) => {
  try {
    const value = isPlain(path) ? JSON.parse(whileHeld(() => readFileSync(path, 'utf8'))) : null;
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
};
export const forgetKept = (project, session, kinds) => { for (const path of mine(project, session, ...kinds)) discard(path); };

// ---- What a step wants saved -------------------------------------------------

const cellsIn = ({ appends = [], updates = [], ops = [] }) => [
  ...ops.flatMap((op) => ({ appendRows: () => [{ tab: op.tab, rows: op.rows }], updateCells: () => op.cells, addTab: () => [{ addTab: op.tab }], writeHeader: () => [{ tab: op.tab, firstRow: op.header }] }[op.op]())),
  ...appends.map(({ tab, values, rows = [values] }) => ({ tab, rows })), ...updates,
].filter(({ rows }) => !rows || rows.length);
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
  return cellsIn(asked).map(({ addTab, firstRow, tab, rows, row, column, value }) => {
    if (addTab) {
      let free = 1001;
      while ([...ids.values()].includes(free)) free += 1;
      ids.set(addTab, free);
      return { addSheet: { properties: { title: addTab, sheetId: ids.get(addTab) } } };
    }
    if (firstRow) return cells(tab, 0, 0, [firstRow]);
    if (rows) return { appendCells: { sheetId: idOf(tab), rows: rowsIn(rows), fields: 'userEnteredValue' } };
    return cells(tab, row - 1, column, [[value]]);
  });
}

// A step's answer with `save` in place of the rows and cells, which are kept here, or
// the answer as it is: outside Claude Code, and for a step that read no Sheet. taken:
// what `takeRead` said of that read. `asked` may hold more, for `lastSave`. step: its name.
export function keepSave(answer, asked, { session, project, taken, step, now = new Date().toISOString(), lockRoot }) {
  if (!session || !taken || !cellsIn(asked).length) return answer;
  const requests = requestsFor(asked, taken.tabs);
  mkdirSync(folderOf(project), { recursive: true });
  if (!staysInside(project)) throw new Error('linked');
  forgetKept(project, session, ['save', 'sent']);
  put(project, session, { session, run: holder(taken.sheetId, lockRoot), step, sheetId: taken.sheetId, tabs: taken.tabs.map(({ title, sheetId }) => ({ title, sheetId })), at: now, asked, parts: partsOf(cellsIn(asked), taken.tabs) });
  return { ...answer, save: `${requests.length} change${requests.length === 1 ? '' : 's'} to save` };
}
function put(project, session, record) {
  const path = join(folderOf(project), `${mark(session)}-${randomUUID()}.save`);
  writeFileSync(path, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
  chmodSync(path, 0o600);
}
// What the last step of this session wanted saved, until a step was shown it in the Sheet.
export function lastSave(project, session, { lockRoot } = {}) {
  if (!staysInside(project)) return null;
  const kept = mine(project, session, 'save', 'sent').map(parsed).find((one) => one && sheetsOf(project)?.includes(one.sheetId) && one.run === holder(one.sheetId, lockRoot));
  return kept?.asked ?? null;
}

// First of all in every step: what an earlier one left ready is not for the write behind
// this one. It is still looked for in the Sheet.
export function stepBegins(project, session) {
  if (!text(session) || !staysInside(project)) return;
  for (const path of mine(project, session, 'save')) whileHeld(() => renameSync(path, path.replace(/\.save$/, '.sent')));
}

// Why a step may not go on with these rows, or null. read: the name of the read they are
// from, tabs: all of them. They have to be from after every write, and show the last save,
// also one that another session of the same run made. What they show is done with.
export function unsaved(project, { session, sheetId, tabs, read, now, lockRoot }) {
  const run = holder(sheetId, lockRoot);
  const own = `${mark(session)}-`;
  let missed = unseen(project, read, { sheetId, now });
  const open = [];
  for (const path of named(project, (name) => /\.(save|sent)$/.test(name))) {
    const kept = parsed(path);
    if (!kept) {
      if (nameOf(path).startsWith(own)) open.push({ path });
      continue;
    }
    if (kept.sheetId !== sheetId || (kept.session !== session && (!kept.run || kept.run !== run))) continue;
    const state = landed(kept.parts ?? [], tabs);
    if (state !== 'landed') open.push({ path, kept, state });
    else {
      // It is there, so that write is over, whatever became of its answer.
      writeEnds(project, nameOf(path));
      missed = missed.filter(({ name }) => name !== nameOf(path));
      discard(path);
    }
  }
  const left = Math.max(0, ...missed.map((write) => write.left));
  if (left) return `Nothing was done: a write of the Sheet may still be on its way. Wait ${left} minute${left === 1 ? '' : 's'}.`;
  if (missed.length) return 'Nothing was done: that read began before the last write was over, so it may not show it.';
  const [first] = open;
  if (!first) return null;
  for (const { path } of open) discard(path);
  const { kept, state } = first;
  if (!kept) return 'Nothing was done: what the last step wanted saved cannot be read, so nobody can tell whether it arrived. Run that step again first.';
  const of = kept.step ? `what \`${kept.step}\` wanted saved` : 'what the last step wanted saved';
  if (kept.run !== run) return `Nothing was done: ${of} is not in the Sheet, and the run it was for is over. It is not sent any more. Tell the person what was not saved, then go on: the next step goes by what the Sheet says now.`;
  if (state !== 'lost') return `Nothing was done: ${of} is not in the Sheet, and what it was made for was changed there since. It is not sent any more. Run that step again first, and it goes by what the Sheet says now.`;
  const tries = (kept.tries ?? 1) + 1;
  put(project, session, { ...kept, session, at: now, again: true, tries });
  return `Nothing was done: ${of} is not in the Sheet. ${tries > 3 ? `It did not arrive ${tries - 1} times, so stop and tell the person. The run ends without a read (\`unlock\` of a search, else \`stopped\` with \`"unread": true\`). To try once more before that, send` : 'First send'} it again, with \`"requests": [{"updateCells": {"fields": "${SAVE_AGAIN}"}}]\`.`;
}

const answered = (more) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...more } });
export const refuseWrite = (why) => answered({ permissionDecision: 'deny', permissionDecisionReason: `Nothing was written: ${why}` });
const RERUN = 'Read the Sheet again and run a step: it says what to do.';

// The hook before a write of the bound Sheet. Several runs of it may work at once on one
// call: whichever renames the file, they all find it under the name of this call.
export function fillWrite(event, { project, now = new Date().toISOString(), lockRoot }) {
  const { tool_input: input, session_id: session, tool_use_id: id } = event;
  const asks = JSON.stringify(input?.requests ?? null).includes(SAVE);
  if (!asks && !sheetsOf(project)?.includes(input?.spreadsheetId)) return null;
  if (!staysInside(project)) return refuseWrite(`${LINKED}.`);
  const name = callName(session, id);
  // A read from before a write says nothing of what is there after it.
  forgetKept(project, session, ['json']);
  if (!asks) {
    if (name) writeBegins(project, name, { sheetId: input.spreadsheetId, now });
    return null;
  }
  const [{ updateCells: { fields } = {} } = {}] = input.requests;
  if (input.requests.length !== 1 || !name || ![SAVE, SAVE_AGAIN].includes(fields)) return refuseWrite(`a request with ${SAVE} goes alone.`);
  const again = fields === SAVE_AGAIN;
  const sent = join(folderOf(project), `${name}.sent`);
  for (let tries = 0; !isPlain(sent) && tries < 4; tries += 1) {
    const [path] = mine(project, session, 'save');
    const waiting = path && parsed(path);
    if (waiting && Boolean(waiting.again) !== again) return refuseWrite(again ? `nothing has to be sent again. Send ${SAVE}.` : `an earlier save is still missing in the Sheet. Do what the last step said, with ${SAVE_AGAIN}.`);
    try {
      if (path) renameSync(path, sent);
    } catch {
      // Another run of this hook has it, or it is held for a moment.
    }
    if (!isPlain(sent)) pause(25);
  }
  const kept = parsed(sent);
  if (!kept) return refuseWrite('no step has an answer waiting to be saved. A refused step has none, and one that was sent is not sent twice. Look at the last answer of the script.');
  if (kept.session !== session || kept.sheetId !== input.spreadsheetId || !sheetsOf(project)?.includes(kept.sheetId) || kept.run !== holder(kept.sheetId, lockRoot)) return refuseWrite(`that answer was made for another Sheet or run. ${RERUN}`);
  if (!soon(kept.at, now)) return refuseWrite(`that answer is more than ${SAVE_MINUTES} minutes old. ${RERUN}`);
  writeBegins(project, name, { sheetId: kept.sheetId, now });
  return answered({ updatedInput: { spreadsheetId: input.spreadsheetId, requests: requestsFor(kept.asked, kept.tabs) } });
}

// The hook after a write. One that failed is over only when Google itself refused it: a lost
// answer says nothing of the write.
const REFUSED = /\b(400|401|403|404|429)\b|INVALID_ARGUMENT|UNAUTHENTICATED|PERMISSION_DENIED|NOT_FOUND|RESOURCE_EXHAUSTED/;
export function endWrite(event, { project }) {
  const name = callName(event.session_id, event.tool_use_id);
  if (name && staysInside(project) && (event.hook_event_name === 'PostToolUse' || REFUSED.test(String(event.error ?? '')))) writeEnds(project, name);
  return null;
}

// ---- What Drive said of the file ---------------------------------------------

const DRIVE = ['asked', 'file'];
const aboutOurs = ({ tool_input: input }, project) => staysInside(project) && Boolean(sheetsOf(project)?.includes(input?.fileId));

// The hook before a look at the bound file. Asking the same once more is a new check, and
// what was answered before is not taken for it.
export function askFile(event, { project, now = new Date().toISOString(), lockRoot }) {
  const { tool_input: input, tool_name: tool, session_id: session } = event;
  const name = callName(session, event.tool_use_id);
  if (!name || !aboutOurs(event, project)) return null;
  mkdirSync(folderOf(project), { recursive: true });
  if (!claim(join(folderOf(project), `${name}.asked`), JSON.stringify({ tool, fileId: input.fileId, run: holder(input.fileId, lockRoot), at: now }))) return null;
  const before = mine(project, session, 'file').map((path) => ({ path, tool: parsed(path)?.tool }));
  if (before.some((one) => one.tool === tool)) {
    for (const { path } of before) {
      discard(path);
      discard(path.replace(/\.file$/, '.asked'));
    }
  }
  return null;
}
// The hook after it. Drive's answer is kept as it came, and once the Sheet is bound the
// agent need not see it. Whatever is odd about it is left to see, and ends the check.
export function keepFile(event, { project, now = new Date().toISOString(), lockRoot, wait = 2000 }) {
  const { tool_input: input, tool_name: tool, session_id: session } = event;
  const name = callName(session, event.tool_use_id);
  if (!FILE_READS.includes(tool) || !name || !aboutOurs(event, project)) return null;
  const answer = event.hook_event_name === 'PostToolUseFailure' ? null : objectIn(event.tool_response);
  if (!answer || (tool === FILE_READS[0] ? answer.id !== input.fileId : !Array.isArray(answer.permissions))) {
    forgetKept(project, session, DRIVE);
    return null;
  }
  const at = (kind) => join(folderOf(project), `${name}.${kind}`);
  const tell = (said) => (said === KEPT && existsSync(join(project, '.tapjob', 'binding.json')) ? { hookSpecificOutput: { hookEventName: 'PostToolUse', updatedMCPToolOutput: said } } : null);
  mkdirSync(folderOf(project), { recursive: true });
  // Of several runs for one call, the first keeps it, and the others repeat its words.
  if (!claim(at('used'))) return tell(awaitWords(at('used'), wait));
  const asked = parsed(at('asked'));
  const run = holder(input.fileId, lockRoot);
  let said = 'Not kept.';
  if (asked?.tool === tool && asked.fileId === input.fileId && asked.run === run) {
    try {
      writeFileSync(at('file'), JSON.stringify({ session, tool, fileId: input.fileId, run, at: now, answer }), { flag: 'wx', mode: 0o600 });
      chmodSync(at('file'), 0o600);
      said = KEPT;
    } catch {
      discard(at('file'));
    }
  }
  whileHeld(() => writeFileSync(at('used'), JSON.stringify({ said })));
  return tell(said);
}
const KEPT = 'Kept for the Tapjob script. Send "file": "latest" with the next step.';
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
// `file` for the scripts, from both answers of one check: about the Sheet of this project,
// for the run that goes on, and not older than a read may be. A part that was not asked
// for is left out, and the script names it. They are used once: whatever step comes takes
// them away. records: for a setup that asks for them again.
export function takeFile(project, { session, now, lockRoot }) {
  const records = mine(project, session, 'file').map(parsed).filter((one) => one?.session === session && soon(one.at, now)
    && sheetsOf(project)?.includes(one.fileId) && one.run === holder(one.fileId, lockRoot));
  forgetKept(project, session, DRIVE);
  const [about, access] = FILE_READS.map((tool) => records.filter((one) => one.tool === tool));
  if (about.length !== 1 || access.length > 1 || (access.length && (access[0].fileId !== about[0].fileId || Math.abs(minutesOf(about[0].at, access[0].at)) > WRITE_MINUTES))) return { records: [] };
  const { id, title, owner, trashed, visibility } = about[0].answer;
  return { records, file: { id, title, owner, trashed, visibility, ...(access.length && { permissions: access[0].answer.permissions }) } };
}
// Setup goes on with the same look at the file while it reads the rows, and only then
// holds its lock.
export function giveBack(project, records, { lockRoot } = {}) {
  for (const one of records) writeFileSync(join(folderOf(project), `${mark(one.session)}-${randomUUID()}.file`), JSON.stringify({ ...one, run: holder(one.fileId, lockRoot) }), { flag: 'wx', mode: 0o600 });
}
