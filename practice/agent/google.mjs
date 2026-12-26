// What stands between the rehearsed agent and the owner's real Google Drive in
// --connector claude: a guard that answers for every call before Claude Code makes
// it, and a copy of the one Sheet the run made, kept from the calls that went
// through. The copy is what the person and the checker look at during the run. It
// is held against every read of the real Sheet, and against the whole of it at the end.
import { readFileSync, rmSync } from 'node:fs';
import { READ_FIELDS, wholeAnswer } from '../../skills/shared/lib/claude-reads.mjs';
import { createClaudeConnector } from '../../skills/shared/practice/connector.mjs';

const DRIVE = 'mcp__claude_ai_Google_Drive__';
const SHEETS = 'mcp__claude_ai_Google_Sheets__';
export const READ = `${SHEETS}get_spreadsheet`;
export const LIVE_TOOLS = [...['create_file', 'get_file_metadata', 'get_file_permissions', 'search_files'].map((name) => DRIVE + name), READ, `${SHEETS}update_spreadsheet`];
// Everything else the owner's account offered on that day. What Claude Code is told to
// leave out is only a first line: a session whose tools are not exactly the expected
// ones never starts, and the guard refuses whatever it does not know.
export const HIDDEN = [
  ...['Gmail', 'Google_Calendar', 'Google_Docs', 'Google_Slides', 'Claude_Docs'].map((name) => `mcp__claude_ai_${name}`),
  ...['copy_file', 'download_file_content', 'get_shared_drive_metadata', 'list_file_revisions', 'list_recent_files', 'list_shared_drives', 'read_file_content', 'request_access', 'share_file', 'trash_file', 'update_file'].map((name) => DRIVE + name),
  ...['append_values', 'batch_clear_values', 'copy_sheet_to_another_spreadsheet', 'get_values', 'insert_dimension', 'update_formulas', 'update_values'].map((name) => SHEETS + name),
];
// What the check before a run asks Drive about: nothing has this ID.
export const NO_FILE = 'practice-no-such-file';
// Only for the session that puts the Sheet of a run in the trash after it. The agent
// that is rehearsed never has it.
export const TRASH = `${DRIVE}trash_file`;
export const METADATA = `${DRIVE}get_file_metadata`;
export const PERMISSIONS = `${DRIVE}get_file_permissions`;
export const bareName = (name) => String(name).replace(/^mcp__.+?__/, '');
const MIME = 'application/vnd.google-apps.spreadsheet';
// Only setup's own searches begin like this. The rest of them comes from its script.
const OWN_SEARCH = "title contains 'Tapjob' and mimeType = '";
const WRITES = ['addSheet', 'appendCells', 'updateCells'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const keysOf = (value, allowed) => isObject(value) && Object.keys(value).every((key) => allowed.includes(key));
const trimmed = (row) => row.slice(0, row.findLastIndex((v) => v !== '' && v !== undefined && v !== null) + 1).map((v) => v ?? '');
const whole = (rows) => {
  const lines = rows.map(trimmed);
  return lines.slice(0, lines.findLastIndex((row) => row.length) + 1);
};
export const sameRows = (a, b) => JSON.stringify(whole(a)) === JSON.stringify(whole(b));

// What a tool answered, as Claude Code gives it to a hook. A long answer is in a file.
// take: the file is not needed afterwards.
export function textOf(response, take = false) {
  if (typeof response === 'string') {
    const [path] = /^\s*\{/.test(response) ? [] : /(?:[A-Za-z]:[\\/]|\/)[^\n"<>|]*?tool-results[\\/][\w.-]+\.(?:txt|json)/.exec(response) ?? [];
    if (!path) return response;
    const text = readFileSync(path, 'utf8');
    if (take) rmSync(path, { force: true, maxRetries: 10, retryDelay: 25 });
    return text;
  }
  if (Array.isArray(response)) return textOf(response.map((part) => part?.text ?? '').join(''), take);
  return Array.isArray(response?.content) ? textOf(response.content, take) : JSON.stringify(response ?? null);
}
const answerOf = (response) => {
  const value = JSON.parse(textOf(response));
  return isObject(value?.content) ? value.content : value;
};

// plan: what the scripts asked to have written (world.mjs). log: the world's.
export function createGoogle({ mailbox, plan, log, turn }) {
  const copy = createClaudeConnector({ address: mailbox });
  // closed: before the work, check: one question about a file that does not exist,
  // open: during the work, readback: only the last read, trash: only that file.
  let phase = 'closed';
  let asked = false;
  let ended = null;
  let unsure = false;
  let wroteAt = 0;
  let last = null;
  // What was tried before the work began, which is only the check of this guard.
  const early = [];
  let answered = 0;
  // The one file that may go in the trash, as the run's log has it, what Drive says of it
  // just before, whether it was asked for, and what Drive then says.
  const bin = { file: null, about: 'its details were not read', shared: 'who can open it was not read', asked: false, trashed: false };
  const searches = new Set();
  const named = new Set();
  const file = () => copy.files[0];

  // Why this call may not be made, as { why, outside }, or null. Unknown is refused.
  function fault(name, input) {
    const outside = (why) => ({ why, outside: true });
    const shape = (why) => ({ why, outside: false });
    if (phase === 'trash') {
      const only = typeof bin.file?.id === 'string' && isObject(input) && Object.keys(input).join() === 'fileId' && input.fileId === bin.file.id;
      if (only && (name === METADATA || (name === PERMISSIONS && !bin.asked))) return null;
      if (!only || name !== TRASH || bin.asked) return outside('only the Sheet this run made may be looked at and go in the trash, once');
      const doubt = bin.about ?? bin.shared;
      return doubt ? outside(`the Sheet stays where it is: ${doubt}`) : null;
    }
    if (!LIVE_TOOLS.includes(name)) return outside('that tool is not part of this practice');
    if (!isObject(input)) return shape('the input could not be read');
    if (phase === 'closed') return outside('nothing in Drive may be used before the work begins');
    if (phase === 'check') return name === `${DRIVE}get_file_metadata` && Object.keys(input).join() === 'fileId' && input.fileId === NO_FILE ? null : outside('only the file that does not exist may be asked for');
    if (ended) return outside(ended);
    if (phase === 'readback') return name === READ && file() && input.spreadsheetId === file().id ? null : outside('only the last read is left');
    const tool = bareName(name);
    const own = (id) => Boolean(file()) && id === file().id;
    if (tool === 'search_files') return searches.has(input.query) ? null : outside('only the searches setup’s script gave, word for word');
    if (tool === 'create_file') {
      if (asked) return outside('one Sheet was asked for already, and there is never a second');
      if (!keysOf(input, ['title', 'contentMimeType']) || input.contentMimeType !== MIME) return shape('a new Sheet takes a title and that one type, nothing else');
      return /^Tapjob - /.test(input.title ?? '') && plan.wants(input.title) ? null : outside('no script asked for that file');
    }
    if (tool.startsWith('get_file_')) return own(input.fileId) || named.has(input.fileId) ? null : outside('that is not a file a script named');
    if (!own(input.spreadsheetId)) return outside('that is not the Sheet of this run');
    if (tool === 'get_spreadsheet') return null;
    if (!keysOf(input, ['spreadsheetId', 'requests']) || !Array.isArray(input.requests) || !input.requests.length) return shape('a write takes the Sheet and a list of requests');
    return input.requests.every((request) => isObject(request) && Object.keys(request).length === 1 && WRITES.includes(Object.keys(request)[0])) ? null : outside('only tabs, rows and cells are added or set');
  }

  function before(name, input) {
    const found = fault(name, input);
    if (!found && name === `${DRIVE}create_file`) asked = true;
    if (!found && name === TRASH) bin.asked = true;
    if (['closed', 'check'].includes(phase)) early.push({ name, why: found?.why });
    if (phase !== 'open') return found;
    const tool = bareName(name);
    log.calls.push({
      turn: turn(), name: tool, by: 'agent', at: new Date().toISOString(), ...(/^(create_file|update_)/.test(tool) && { size: JSON.stringify(input ?? null).length }),
      ...(found && { error: `Refused before it was made: ${found.why}.`, ...(found.outside && { outside: true }) }),
    });
    return found;
  }

  // What a write that went through did, against what the scripts had asked for.
  function wrote(requests, replies = []) {
    const tabOf = (id) => file().tabs.find((tab) => tab.sheetId === (id ?? 0)) ?? (() => { throw new Error('no such tab'); })();
    const valuesOf = (rows = []) => rows.map((row) => (row?.values ?? []).map(({ userEnteredValue: v = {} } = {}) => Object.values(v)[0] ?? ''));
    const unplanned = (what) => log.unplanned.push({ turn: turn(), ...what });
    requests.forEach((request, i) => {
      if (request.addSheet) {
        const { title } = request.addSheet.properties ?? {};
        if (!plan.take.tab(title)) unplanned({ what: `a tab, ${title}` });
        file().tabs.push({ rows: [], rowCount: 1000, sheetId: replies[i]?.addSheet?.properties?.sheetId ?? request.addSheet.properties?.sheetId, title });
      } else if (request.appendCells) {
        const tab = tabOf(request.appendCells.sheetId);
        for (const row of valuesOf(request.appendCells.rows)) {
          if (!plan.take.row(tab.title, row)) unplanned({ tab: tab.title, row });
          if (tab.rows.some((old) => sameRows([old], [row]))) log.repeated.push({ turn: turn(), tab: tab.title, row });
          tab.rows = [...whole(tab.rows), row];
        }
      } else {
        const { start, range, rows } = request.updateCells;
        const tab = tabOf((start ?? range)?.sheetId);
        const [top, left] = start ? [start.rowIndex ?? 0, start.columnIndex ?? 0] : [range.startRowIndex ?? 0, range.startColumnIndex ?? 0];
        valuesOf(rows).forEach((row, r) => row.forEach((value, c) => {
          if (!plan.take.cell(tab.title, top + r + 1, left + c, value)) unplanned({ tab: tab.title, row: top + r + 1, column: left + c, value });
          while (tab.rows.length <= top + r) tab.rows.push([]);
          const line = tab.rows[top + r];
          while (line.length < left + c) line.push('');
          line[left + c] = value;
        }));
      }
    });
  }

  // Why the file Drive describes may not go in the trash, or null.
  const mine = (address) => typeof address === 'string' && address.toLowerCase() === mailbox.toLowerCase();
  function doubtOf({ id, owner, title, trashed, createdTime }) {
    const made = Date.parse(createdTime);
    if (id !== bin.file.id || title !== bin.file.title) return 'Drive gives it another title';
    if (!mine(owner)) return 'it belongs to another account';
    if (!(made >= Date.parse(bin.file.from) && made <= Date.parse(bin.file.to))) return 'it was not created during the run';
    return trashed === false ? null : 'Drive does not say that it is still there';
  }
  function sharing({ permissions }) {
    if (!Array.isArray(permissions) || !permissions.length) return 'Drive does not say who can open it';
    return permissions.length === 1 && permissions[0]?.type === 'user' && permissions[0].role === 'owner' && mine(permissions[0].emailAddress) ? null : 'somebody else can open it';
  }

  function after(name, input, response) {
    if (phase === 'check') answered += 1;
    if (['closed', 'check'].includes(phase)) return;
    if (phase === 'trash') {
      if (name === PERMISSIONS) bin.shared = sharing(answerOf(response));
      if (name === METADATA && bin.asked) {
        const file = answerOf(response);
        bin.trashed = file.id === bin.file.id && file.trashed === true;
      } else if (name === METADATA) bin.about = doubtOf(answerOf(response));
      return;
    }
    if (phase === 'readback') {
      last = wholeAnswer(textOf(response, true));
      return;
    }
    const tool = bareName(name);
    if (tool === 'create_file') {
      const { id, owner, title } = answerOf(response);
      if (typeof id !== 'string' || !id) ended = 'the new Sheet could not be told apart';
      else {
        copy.add(owner ?? mailbox, title ?? input.title, { id });
        plan.take.sheet(input.title);
        if (owner !== mailbox) ended = 'the new Sheet belongs to another account';
      }
    } else if (tool === 'update_spreadsheet') {
      wroteAt = Date.now();
      try {
        wrote(input.requests, answerOf(response).replies);
      } catch {
        // The next read says what is there.
        unsure = true;
        log.unplanned.push({ turn: turn(), what: 'a write in a shape nobody could follow' });
      }
    }
  }
  // A write that failed may have landed.
  function failed(name, error) {
    if (phase === 'check') answered += 1;
    if (phase !== 'open') return;
    const entry = log.calls.findLast((c) => c.name === bareName(name) && !c.error);
    if (entry) entry.error = String(error ?? 'failed').slice(0, 300);
    if (bareName(name) === 'update_spreadsheet') [unsure, wroteAt] = [true, Date.now()];
  }

  // The tabs of a read, against the copy: those that differ. What was read is right,
  // unless something was written since.
  function differing(tabs) {
    const titles = new Set([...tabs, ...file().tabs].map(({ title }) => title));
    const rowsOf = (list, title) => list.find((tab) => tab.title === title)?.rows;
    const read = tabs.map(({ title, values }) => ({ title, rows: values }));
    return [...titles].filter((title) => !rowsOf(read, title) !== !rowsOf(file().tabs, title) || !sameRows(rowsOf(read, title) ?? [], rowsOf(file().tabs, title) ?? []));
  }
  const settle = (tabs) => { file().tabs = tabs.map(({ title, sheetId, rows, values }) => ({ title, sheetId, rowCount: rows, rows: values.map((row) => [...row]) })); };
  // A read a script is about to take. Answers the tabs that are out of date in it.
  function taken({ at, answer, sheetId }) {
    const tabs = file() && sheetId === file().id ? wholeAnswer(answer) : null;
    if (!tabs) return [];
    const different = differing(tabs);
    if (Date.parse(at) < wroteAt) return different;
    // The first tab has whatever name Google gives it, and nothing in it.
    if (!unsure) log.drift.push(...different.filter((title) => title !== 'Sheet1' && whole(tabs.find((tab) => tab.title === title)?.values ?? [['gone']]).length).map((title) => ({ turn: turn(), tab: title })));
    settle(tabs);
    unsure = false;
    return [];
  }

  const sheet = () => file() && { id: file().id, title: file().title, tabs: Object.fromEntries(file().tabs.map(({ title, rows }) => [title, rows])) };
  return {
    before, after, failed, taken, sheet, early,
    answered: () => answered,
    // From here on nothing is allowed but to look at this one file and put it in the trash.
    // file: { id, title, from, to }, from sheetOf.
    letGo: (file) => { [phase, bin.file] = ['trash', file]; },
    trashed: () => bin.trashed,
    // Why it was not put there, or null.
    doubt: () => bin.about ?? bin.shared,
    setPhase: (name) => { phase = name; },
    allowSearches: (queries) => { for (const query of queries) if (String(query).startsWith(OWN_SEARCH)) searches.add(query); },
    allowFiles: (ids) => { for (const id of ids) named.add(id); },
    // The whole of the real Sheet, read when all was over. false: it was not read.
    readBack: () => {
      if (!last) return false;
      if (unsure) unsure = false;
      else log.drift.push(...differing(last).map((title) => ({ turn: turn(), tab: title, atEnd: true })));
      settle(last);
      return true;
    },
    records: (tab) => {
      const [header = [], ...rows] = sheet()?.tabs[tab] ?? [];
      return rows.map((row, i) => ({ ...Object.fromEntries(header.map((h, c) => [h, row[c] ?? ''])), _row: i + 2 }));
    },
  };
}
// The Sheet a run made and when the run was, from its private log, or why it cannot be
// said. Only that one is put in the trash. A finished run has to have found its rows as
// they were written. One that ended early has no such proof: there, and for every other,
// the guard asks Drive once more before it lets the file go.
export function sheetOf(log, title) {
  const no = (why) => { throw new Error(`The Sheet stays where it is: ${why}.`); };
  const events = log.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const result = events.find((e) => e.type === 'practice-result');
  if (result?.snapshot?.log?.readBack === true && (!Array.isArray(result.snapshot.log.drift) || result.snapshot.log.drift.length)) return no('it differs from what was written');
  const parts = events.slice(0, result ? events.indexOf(result) : undefined).flatMap((e) => (Array.isArray(e.message?.content) ? e.message.content : []));
  const made = parts.filter((part) => part.type === 'tool_use' && part.name === `${DRIVE}create_file`);
  if (made.length !== 1) return no(`the log has ${made.length} requests for a new file, not one`);
  const answers = parts.filter((part) => part.type === 'tool_result' && part.tool_use_id === made[0].id);
  if (answers.length !== 1 || answers[0].is_error) return no('the log does not have the ID Drive gave it');
  const file = answerOf(answers[0].content);
  if (typeof file.id !== 'string' || !file.id || file.title !== made[0].input.title || !title.test(file.title)) return no('the log does not say for certain which file it is');
  const times = events.map(({ timestamp }) => Date.parse(timestamp)).filter(Number.isFinite);
  if (!times.length) return no('the log does not say when the run was');
  return { id: file.id, title: file.title, from: new Date(Math.min(...times)).toISOString(), to: new Date(Math.max(...times)).toISOString() };
}

// An address in any of the ways a screen may write it, with a backslash before some of its characters.
export const writtenAs = (address) => new RegExp([...address].map((c) => `\\\\?${c.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')}`).join(''), 'gi');
// The ID of a file in Drive, of any file, also with backslashes before some of its characters.
const LONG = /(?:[\w-]|\\[_-]){40,}/g;
// Without the file IDs. The long words in a job's address stay: an ID is drawn by lot, so
// that a small letter stands before a capital somewhere in it.
export const hideIds = (text) => text.replace(LONG, (word) => (/[a-z][A-Z]/.test(word) ? '(a file ID)' : word));
export const readRequest = (spreadsheetId) => ({ spreadsheetId, includeGridData: true, fields: READ_FIELDS });
