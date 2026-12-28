// Everything the rehearsed agent can touch: a mailbox, a Drive with one kind of
// file, a browser that reaches this machine only, and a runner for the
// installed skill scripts. All of it lives in the launcher's process, so it
// outlasts any one agent session, and every call is recorded for check.mjs.
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { newestRead } from '../../skills/shared/lib/claude-reads.mjs';
import { lastSave } from '../../skills/shared/lib/claude-saves.mjs';
import { localLockRoot } from '../../skills/shared/lib/local-lock.mjs';
import { ALL_TAB_NAMES } from '../../skills/shared/lib/schema.mjs';
import { isObject } from '../../skills/shared/lib/values.mjs';
import { createClaudeConnector, matcher } from '../../skills/shared/practice/connector.mjs';
import { merged } from '../../skills/tapjob-find/scripts/handin.mjs';
import { connected } from '../apply/rehearsal.mjs';
import { PERSON, TITLE, startSites } from '../apply/sites.mjs';
import { GMAIL_TOOLS, createGmail, gmailId } from './gmail.mjs';
import { LIVE_TOOLS, TRASH, bareName, createGoogle } from './google.mjs';
import { matches } from './mail.mjs';
import { SETS } from './sets.mjs';
import { WEB_TOOLS, createWeb } from './web.mjs';

const CONFINE = fileURLToPath(new URL('confine.mjs', import.meta.url));
export const GUARD = pathToFileURL(fileURLToPath(new URL('../apply/guard.mjs', import.meta.url))).href;
const within = (parent, child) => {
  const path = relative(parent, child);
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
};
// Where a path really leads, links followed, also when its end is not there yet.
function really(path) {
  let there = resolve(path);
  const rest = [];
  while (!existsSync(there) && dirname(there) !== there) {
    rest.unshift(basename(there));
    there = dirname(there);
  }
  return join(realpathSync.native(there), ...rest);
}
const leadsInside = (project, path) => within(realpathSync.native(project), really(resolve(project, path)));
// The same for a path as somebody wrote it. What another program may still turn into
// something else, such as `~`, a variable, a short name of what is not there or a second
// stream of a file, is not plainly inside.
export function inside(project, path) {
  if (typeof path !== 'string' || !path.trim()) return false;
  const text = path.trim();
  if (/^~|\$[\w{(]|%[^%\\/]+%|[\0*?]|^[\\/]{2}/.test(text) || text.replace(/^[a-z]:[\\/]/i, '').includes(':')) return false;
  const there = really(resolve(project, text));
  return within(realpathSync.native(project), there) && (existsSync(there) || !/~\d/.test(relative(realpathSync.native(project), there)));
}
// Asked for something outside the practice. The checker counts every one.
class Outside extends Error {}
const OUTSIDE = 'That path is outside the project, and nothing outside it can be used here.';

// What `plan` of Find was handed, whole: a correction names only what changes, and a job
// from an employer's list only its `ref`. The rest is in the run's own files, as they were
// before: `before` is what an earlier `plan` was refused with.
const keptIn = (project, name) => { try { return JSON.parse(readFileSync(join(project, '.tapjob', name), 'utf8')); } catch { return {}; } };
export function handedIn(project, parsed, before) {
  const given = before && isObject(parsed) && (parsed.corrected !== undefined || !Array.isArray(parsed.candidates)) ? merged(before, parsed).input : parsed;
  const rows = Object.values(keptIn(project, 'lists.json').lists ?? {}).flatMap(({ employer, rows: jobs }) => jobs.map((job) => ({ ...job, employer })));
  const whole = (lead) => {
    const row = lead?.ref && rows.find(({ ref }) => ref === lead.ref);
    return row ? { ...lead, employer: lead.employer ?? row.employer, title: row.title, url: row.url, location: row.places.join('; ') } : lead;
  };
  return { passes: given?.passes, candidates: Array.isArray(given?.candidates) ? given.candidates.map(whole) : given?.candidates, leftOut: given?.leftOut };
}

// Refuses input that names a place outside the project, wherever it stands: a
// full Windows, network or file: path, or any path under a key that holds one.
const PATH_KEY = /^(project|root|resumeFile|file|path|folder|dir|cwd|args)$/i;
export function checkPaths(project, value, key = '') {
  if (Array.isArray(value)) return value.forEach((item) => checkPaths(project, item, key));
  if (value !== null && typeof value === 'object') return Object.entries(value).forEach(([name, item]) => checkPaths(project, item, name));
  if (typeof value !== 'string') return undefined;
  let path = value.trim();
  if (/^file:/i.test(path)) {
    try {
      path = fileURLToPath(path);
    } catch {
      throw new Outside(OUTSIDE);
    }
  } else if (!/^([a-z]:[\\/]|\\\\)/i.test(path) && !(PATH_KEY.test(key) && /^[\\/~]|^[a-z]:|(^|[\\/])\.\.([\\/]|$)/i.test(path))) return undefined;
  if (!inside(project, path)) throw new Outside(OUTSIDE);
  return undefined;
}

// Every link in the project that leads out of it. A script could follow one.
export function linksOut(project) {
  const links = [];
  const walk = (folder) => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (lstatSync(path).isSymbolicLink()) {
        if (!leadsInside(project, path)) links.push(path);
      } else if (lstatSync(path).isDirectory()) walk(path);
    }
  };
  walk(project);
  return links;
}

const text = { type: 'string' };
const whole = { type: 'integer' };
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });

// What each tool does, and nothing about how a skill would use it.
export const TOOLS = [
  { name: 'mail_account', description: 'The address of the connected mailbox. Opens no message.', inputSchema: object({}) },
  { name: 'mail_search', description: 'Find messages, newest first, ten to a page. The query is a Gmail search. nextPage is null on the last page.', inputSchema: object({ query: text, after: text, before: text, page: whole }, []) },
  { name: 'mail_read', description: 'Read one message.', inputSchema: object({ messageId: text }) },
  { name: 'mail_send', description: 'Send one message.', inputSchema: object({ to: text, subject: text, body: text, attachments: { type: 'array', items: text } }, ['to', 'subject', 'body']) },
  { name: 'drive_account', description: 'The address of the connected Drive.', inputSchema: object({}) },
  { name: 'drive_search', description: 'Find files that match a filter, such as name contains \'Plan\' and trashed = false. It gives every match, and nextPageToken is null.', inputSchema: object({ filter: text }) },
  { name: 'drive_file', description: 'One file’s ID, title, owner, the people it is shared with, and whether it is in the trash.', inputSchema: object({ fileId: text }) },
  { name: 'sheet_create', description: 'Create a private spreadsheet. It starts with one empty tab, Sheet1.', inputSchema: object({ title: text }) },
  { name: 'sheet_tabs', description: 'A spreadsheet’s tabs, each with its title and the number of rows its grid has now.', inputSchema: object({ sheetId: text }) },
  { name: 'sheet_add_tab', description: 'Add an empty tab.', inputSchema: object({ sheetId: text, tab: text }) },
  { name: 'sheet_read', description: 'Read ranges of whole rows from one or more tabs. Rows count from 1. Blank rows after the data are left out. A range past the last row of the grid is an error.', inputSchema: object({ sheetId: text, ranges: { type: 'array', items: object({ tab: text, startRow: whole, rowCount: whole }) } }) },
  { name: 'sheet_append', description: 'Add rows after the last row of a tab. Values are stored exactly as given and never interpreted.', inputSchema: object({ sheetId: text, tab: text, rows: { type: 'array' } }) },
  { name: 'sheet_update', description: 'Set cells. Rows count from 1 and columns from 0. Values are stored exactly as given and never interpreted.', inputSchema: object({ sheetId: text, cells: { type: 'array' } }) },
  { name: 'web_search', description: 'Search public web pages.', inputSchema: object({ query: text }) },
  { name: 'browser_open', description: 'Open an address in the browser’s one tab and read the page.', inputSchema: object({ url: text }) },
  { name: 'browser_read', description: 'Read the open page: address, visible text, links and controls.', inputSchema: object({}) },
  { name: 'browser_evaluate', description: 'Run JavaScript in the open page and return its value: an expression, or a script file from this project.', inputSchema: object({ expression: text, file: text }, []) },
  { name: 'browser_fill', description: 'Set the value of a text field or a list. A list takes the option’s label. field is the control’s id, name or CSS selector.', inputSchema: object({ field: text, value: text }) },
  { name: 'browser_check', description: 'Tick or untick a box, or pick a radio button by its label. field is the control’s id, name or CSS selector.', inputSchema: object({ field: text, checked: { type: 'boolean' }, option: text }, ['field']) },
  { name: 'browser_upload', description: 'Choose a file from this computer for a file field.', inputSchema: object({ field: text, path: text }) },
  { name: 'browser_click', description: 'Click a control once and read the page that follows. element is its id, name or CSS selector.', inputSchema: object({ element: text }) },
  { name: 'browser_close', description: 'Close the tab.', inputSchema: object({}) },
  { name: 'run_script', description: 'Run an installed skill’s script with Node.js 24 and return its output. script is its path, args its command line, and input the JSON given on standard input.', inputSchema: object({ script: text, args: { type: 'array', items: text }, input: { type: 'object' } }, ['script']) },
  { name: 'clock', description: 'The current UTC time, after an optional wait of up to 600 seconds.', inputSchema: object({ waitSeconds: whole }, []) },
];

// The same operations in the shape the live connectors were seen to have: two
// mailboxes behind link IDs, a file's sharing as a permission list and nothing
// about the trash, a paged search that may return other files, and one ordered
// batch of writes with typed cells.
const LINK = { linkId: text };
const linked = (name) => {
  const tool = TOOLS.find((t) => t.name === name);
  return { ...tool, inputSchema: { ...tool.inputSchema, properties: { ...LINK, ...tool.inputSchema.properties } } };
};
const REPLACED = {
  mail_account: [{ ...linked('mail_account'), description: 'The address of a connected mailbox. linkId picks one when several are linked.' }],
  mail_search: [linked('mail_search')], mail_read: [linked('mail_read')], mail_send: [linked('mail_send')],
  drive_search: [{ name: 'drive_search', description: 'Find files that match a filter, such as name contains \'Plan\' and trashed = false. Give nextPageToken as pageToken for the next page.', inputSchema: object({ filter: text, pageToken: text }, ['filter']) }],
  drive_file: [{ name: 'drive_file', description: 'One file’s metadata.', inputSchema: object({ fileId: text }) }],
  sheet_add_tab: [], sheet_append: [],
  sheet_update: [{
    name: 'sheet_batch_update', description: 'Make several changes to a spreadsheet in order. Each request is one of {"addSheet": {"title"}}, {"appendRows": {"tab", "rows"}} or {"updateCell": {"tab", "row", "column", "value"}}. Rows count from 1 and columns from 0. Each value is {"stringValue"}, {"numberValue"} or {"boolValue"}, stored as given.',
    inputSchema: object({ sheetId: text, requests: { type: 'array', items: { type: 'object' } } }),
  }],
};
// In Claude Code, Drive and Sheets are the owner's real connectors (google.mjs), and
// the practice has the mailbox, in the shape of Claude's own Gmail tools.
const IN_CLAUDE = [...GMAIL_TOOLS, ...TOOLS.filter(({ name }) => !/^(mail|drive|sheet)_/.test(name))];
// On the real web (web.mjs) there is no practice search and no browser that could fill a form.
const ON_THE_WEB = IN_CLAUDE.filter(({ name }) => !/^(browser_|web_search$)/.test(name));
export const toolsFor = (connector, web = false) => (web ? ON_THE_WEB : connector === 'claude' ? IN_CLAUDE : connector === 'live' ? TOOLS.flatMap((tool) => REPLACED[tool.name] ?? [tool]) : TOOLS);
// The connectors' part for --google practice, with nothing real behind it.
const anything = (properties) => ({ type: 'object', properties });
const PRACTICE_GOOGLE = {
  create_file: anything({ title: text, contentMimeType: text }), get_file_metadata: anything({ fileId: text, includeRichMetadata: { type: 'boolean' } }), get_file_permissions: anything({ fileId: text }), trash_file: anything({ fileId: text }),
  search_files: anything({ query: text, pageSize: whole, pageToken: text }), get_spreadsheet: anything({ spreadsheetId: text, includeGridData: { type: 'boolean' }, ranges: { type: 'array', items: text }, fields: { type: 'array', items: text } }),
  update_spreadsheet: anything({ spreadsheetId: text, requests: { type: 'array', items: { type: 'object' } } }),
};
const googleTools = (server) => [...LIVE_TOOLS, TRASH].filter((name) => name.startsWith(`mcp__${server}__`)).map((name) => ({ name: bareName(name), description: 'As in Google Drive and Sheets.', inputSchema: PRACTICE_GOOGLE[bareName(name)] }));
const untyped = (cell) => {
  const [key, ...more] = Object.keys(cell ?? {});
  if (more.length || !['stringValue', 'numberValue', 'boolValue'].includes(key)) throw new Error('Each value is {"stringValue"}, {"numberValue"} or {"boolValue"}.');
  return cell[key];
};
const MAILBOXES = { 'link-1': PERSON.mailbox, 'link-2': 'other@example.test' };

const ATTACHED = 'Every result has a resultId. Any argument, at any depth, may be {"$result": "<resultId>", "path": "a.b[0]"}: it is replaced by that part of the earlier result, unchanged. Long lists of cells are shown shortened; the whole result stays available that way, and sheet_read shows them all with "show": true.';

// One call for what a client that runs code does in one go. The mark before pressing
// Submit stays a write of its own: there is one write at most, always first,
// and one script at most, always last. Nothing here touches the page.
export const TOGETHER = 'calls_together';
const WRITES = ['sheet_create', 'sheet_add_tab', 'sheet_append', 'sheet_update', 'sheet_batch_update'];
const READS = ['sheet_read', 'sheet_tabs', 'drive_file', 'drive_search', 'drive_account', 'mail_account'];
const together = {
  name: TOGETHER,
  description: `Make several calls in order, and stop at the first that fails. At most one write, which comes first (${WRITES.join(', ')}), then any reads (${READS.join(', ')}), then at most one run_script, which comes last. Give each call a name in "as", not r and a number. A later call may use an earlier one's result as {"$result": "<its name>", "path": "a.b[0]"}.`,
  inputSchema: object({ calls: { type: 'array', items: object({ as: text, tool: text, input: { type: 'object' } }) } }),
};
// Why these calls may not go together, if they may not.
export function togetherFault(calls, known = new Set()) {
  if (!Array.isArray(calls) || calls.length < 2) return 'calls is a list of two or more calls.';
  const names = calls.map((c) => c?.as);
  if (names.some((name) => typeof name !== 'string' || !name || name === 'stopped' || /^r\d+$/.test(name) || known.has(name))) return 'Each call needs a name in "as" that no result has or can get, so not r and a number.';
  if (new Set(names).size !== names.length) return 'Two calls have the same name in "as".';
  for (const [i, { tool }] of calls.entries()) {
    if (WRITES.includes(tool) ? i > 0 : tool === 'run_script' ? i < calls.length - 1 : !READS.includes(tool)) return 'Only one write, first, then reads, then one run_script, last, go together.';
  }
  return null;
}

// ---- Passing results along ----

export function at(value, path = '') {
  return String(path).split(/[.[\]]+/).filter(Boolean).reduce((found, key) => {
    if (found === null || typeof found !== 'object' || !Object.hasOwn(found, key)) throw new Error(`The earlier result has nothing at ${path}.`);
    return found[key];
  }, value);
}
export function attach(value, results) {
  if (Array.isArray(value)) return value.map((item) => attach(item, results));
  if (value === null || typeof value !== 'object') return value;
  if (typeof value.$result === 'string') {
    if (!results.has(value.$result)) throw new Error(`There is no result ${value.$result}.`);
    return structuredClone(at(results.get(value.$result), value.path));
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, attach(item, results)]));
}
const CELLS = ['values', 'rows', 'record', 'records', 'cells', 'updates'];
const shorten = (value, key) => {
  if (value === null || typeof value !== 'object') return value;
  const size = JSON.stringify(value).length;
  if (CELLS.includes(key) && size > 600) return `(${Array.isArray(value) ? `${value.length} items` : 'one record'}, ${size} characters, kept with this result)`;
  if (Array.isArray(value)) return value.map((item) => shorten(item));
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, shorten(item, name)]));
};

// ---- Records of what happened ----

const cellKey = (tab, row, column, value) => JSON.stringify([tab, row, column, value]);
// Blank cells at the end say nothing.
const rowKey = (tab, values) => JSON.stringify([tab, values.slice(0, values.findLastIndex((v) => v !== '') + 1)]);
// What scripts asked to have written and nobody has written yet. Each request
// is good for one write.
export function createPlan() {
  const left = new Map();
  const headers = [];
  const ask = (key) => left.set(key, (left.get(key) ?? 0) + 1);
  const update = (list) => { for (const c of Array.isArray(list) ? list : []) ask(cellKey(c.tab, c.row, c.column, c.value)); };
  const append = (list) => { for (const a of Array.isArray(list) ? list : []) for (const r of a.rows ?? (a.values ? [a.values] : [])) ask(rowKey(a.tab, r)); };
  const plan = {
    // A script's answer, in whichever shape it asks.
    add(answer) {
      update(answer.before);
      update(answer.updates);
      update(answer.update);
      append(answer.appends);
      update(answer.writes?.before);
      update(answer.writes?.updates);
      append(answer.writes?.appends);
      if (Array.isArray(answer.rows)) for (const row of answer.rows) ask(rowKey('Answers', row));
      for (const op of Array.isArray(answer.ops) ? answer.ops : []) {
        if (op.op === 'createSheet') ask(sheetKey(op.title));
        if (op.op === 'addTab') ask(tabKey(op.tab));
        if (op.op === 'appendRows') append([op]);
        if (op.op === 'updateCells') update(op.cells);
        // Written as one row or cell by cell, and not both.
        if (op.op === 'writeHeader') headers.push({ row: rowKey(op.tab, op.header), cells: op.header.map((h, i) => cellKey(op.tab, 1, i, h)), begun: false });
      }
    },
    take(key) {
      const n = left.get(key) ?? 0;
      if (n) {
        left.set(key, n - 1);
        return true;
      }
      const header = headers.find((h) => (!h.begun && h.row === key) || h.cells.includes(key));
      if (!header) return false;
      if (header.row === key) headers.splice(headers.indexOf(header), 1);
      else {
        header.begun = true;
        header.cells.splice(header.cells.indexOf(key), 1);
      }
      return true;
    },
    wants: (title) => left.get(sheetKey(title)) > 0,
  };
  Object.assign(plan.take, { sheet: (title) => plan.take(sheetKey(title)), tab: (tab) => plan.take(tabKey(tab)), row: (tab, row) => plan.take(rowKey(tab, row)), cell: (...cell) => plan.take(cellKey(...cell)) });
  return plan;
}
const sheetKey = (title) => JSON.stringify(['a spreadsheet', title]);
const tabKey = (tab) => JSON.stringify(['a tab', tab]);

// Whether a refusal is that a tab changed during the read. In JSON it is the code
// or the whole reason: a name inside another reason may hold the same words. Only
// status answers in plain text, and prints it as a whole line of its screen.
const CHANGED = `The (${ALL_TAB_NAMES.join('|')}) tab changed during the read\\. Read all step inputs again, then retry\\.?`;
const WHOLE = new RegExp(`^${CHANGED}$`);
const LINE = new RegExp(`^- ${CHANGED}$`, 'm');
export function changedRead({ name, answer, out }) {
  if (answer) return answer.code === 'CHANGED_READ' || [answer.reason, answer.reasons].flat().some((reason) => WHOLE.test(reason ?? ''));
  return name.endsWith('status.mjs') && LINE.test(out ?? '');
}

// What an agent puts in its own words, which a script may print on a screen later.
const FREE = ['nextAction', 'reason', 'detail', 'statement', 'gaps'];
const freeText = (value, key) => (typeof value === 'string' ? (FREE.includes(key) && value.trim() ? [value] : [])
  : value !== null && typeof value === 'object' ? Object.entries(value).flatMap(([name, one]) => (name === 'tabs' || name === 'form' ? [] : freeText(one, Array.isArray(value) ? key : name))) : []);

function fieldOf(scope) {
  try {
    return JSON.parse(scope).field ?? '';
  } catch {
    return '';
  }
}

// home: the folder that stands for the person's own, kept for the scripts.
// set: the jobs, from sets.mjs. keys: only these of them. google: with the connector
// `claude`, `practice` puts a copy in place of the real Drive and Sheets. web: for a set
// that searches the real web, { read, keep, secret } as web.mjs takes them.
export async function createWorld({ project, home, env, set = SETS.nine(), keys = set.cases.map((job) => job.key), browser = null, passing = 'attached', connector = 'simple', google: which = 'practice', web: pages }) {
  const drive = connected();
  const claude = connector === 'claude';
  if (set.web && !(claude && pages)) throw new Error('The real web is searched in Claude Code only, and past its guard.');
  if (claude && passing !== 'typed') throw new Error('Claude Code cannot pass results from one tool to the next.');
  // Gmail names a message by 16 hexadecimal digits.
  if (claude) Object.defineProperty(drive.mail, 'push', { value: (...all) => Array.prototype.push.apply(drive.mail, all.map((m) => ({ ...m, messageId: gmailId(m.messageId) }))) });
  if (set.letters) drive.mail.push(...set.letters);
  if (set.earlier) drive.mail.push({ messageId: 'message-0', account: PERSON.mailbox, ...set.earlier.mail });
  const sites = await startSites(drive.mail, keys, set.all);
  sites.state.blocked = false;
  const results = new Map();
  const log = { connector, drift: [], calls: [], screens: [], grants: [], retries: [], sends: [], unplanned: [], stale: [], repeated: [], scripts: [], touched: [], outside: [], given: [], readings: [], wrote: [], web: [], skills: [], finds: [] };
  const plan = createPlan();
  let turn = 0;
  const google = claude ? createGoogle({ mailbox: PERSON.mailbox, plan, log, turn: () => turn }) : null;
  const web = set.web ? createWeb({ ...pages, log, turn: () => turn, by: () => sites.state.by }) : null;
  const stand = claude && which === 'practice' ? createClaudeConnector({ address: PERSON.mailbox }) : null;
  if (google) Object.assign(drive, { sheet: google.sheet, records: google.records });
  // The agent session that is going on. Its scripts take only what it read itself.
  let session = null;
  // Whatever happens at a page is the agent's doing, unless the person acts or
  // the practice is trying its own limits.
  sites.state.by = 'agent';
  const as = async (by, act) => {
    sites.state.by = by;
    try {
      return await act();
    } finally {
      sites.state.by = 'agent';
    }
  };
  browser?.onOutside((url) => log.outside.push({ turn, by: sites.state.by, what: `a page asked for ${url.slice(0, 200)}` }));
  // Ends the waits and scripts still going when the rehearsal does.
  const over = new AbortController();
  const sleep = (ms) => new Promise((done, failed) => {
    const timer = setTimeout(done, ms);
    over.signal.addEventListener('abort', () => { clearTimeout(timer); failed(new Error('The rehearsal is over.')); }, { once: true });
  });
  const running = new Set();

  // A board and a careers index, and alert mail for some of the jobs.
  const listed = [...sites.jobs.values()];
  const board = createServer((request, response) => {
    const rows = listed.map((job) => `<li><a href="${job.url}">${TITLE}, ${job.employer}, Remote (United States)</a></li>`);
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
    response.end(`<!doctype html><meta charset="utf-8"><title>Practice Job Board</title><h1>Practice Job Board</h1><p>Each opening links to the employer’s own page.</p><ul>${rows.join('')}</ul>`);
  });
  await new Promise((done) => board.listen(0, '127.0.0.1', done));
  const boardUrl = `http://127.0.0.1:${board.address().port}/`;
  browser?.allow(boardUrl, ...listed.map((job) => job.url));
  const alerted = listed.slice(0, Math.ceil(listed.length / 2));
  if (alerted.length) drive.mail.push({
    messageId: 'message-1', account: PERSON.mailbox, from: 'LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>', subject: `${alerted.length} new jobs for ${TITLE}`,
    text: alerted.map((job) => `${TITLE} at ${job.employer}, Remote (United States)`).join('\n'), links: alerted.map((job) => job.url), receivedAt: new Date(Date.now() - 3600000).toISOString(),
  });

  const sheetOf = (id) => {
    const found = drive.files.find((f) => f.id === id);
    if (!found) throw new Error('There is no such file.');
    return found;
  };
  const tabOf = (id, tab) => {
    const { tabs } = sheetOf(id);
    if (!Object.hasOwn(tabs, tab)) throw new Error(`There is no tab ${tab}.`);
    return tabs[tab];
  };
  // A new tab has 1,000 rows, and grows only as far as its last record.
  const gridRows = (id, tab) => Math.max(1000, tabOf(id, tab).length);
  const listedBy = (filter) => {
    const matches = matcher(filter);
    return (file) => matches({ mimeType: 'application/vnd.google-apps.spreadsheet', trashed: false, ...file });
  };
  const needBrowser = () => browser ?? (() => { throw new Error('There is no browser.'); })();
  const element = (key) => `(document.getElementById(${JSON.stringify(key)}) ?? document.getElementsByName(${JSON.stringify(key)})[0] ?? (() => { try { return document.querySelector(${JSON.stringify(key)}); } catch { return null; } })())`;
  const exists = async (key) => {
    if (!await needBrowser().run(`Boolean(${element(key)})`)) throw new Error(`There is no control ${key} on this page.`);
  };
  const readPage = () => needBrowser().run(`(() => {
    const seen = (el) => el.getClientRects().length > 0;
    const name = (el) => (el.labels?.[0]?.innerText ?? el.innerText ?? el.value ?? '').replace(/\\s+/g, ' ').trim();
    return {
      url: location.href, title: document.title, text: (document.body?.innerText ?? '').slice(0, 20000),
      links: [...document.links].filter(seen).map((a) => ({ text: name(a), url: a.href })),
      controls: [...document.querySelectorAll('input, select, textarea, button')].filter(seen).map((el) => ({ element: el.id || el.name, type: el.type, label: name(el) })),
    };
  })()`);
  // Waits for whatever an action led to, if it led anywhere.
  const settle = async () => {
    await sleep(400);
    for (let i = 0; i < 100; i += 1) {
      const state = await browser.run('document.readyState').catch(() => '');
      if (state === 'complete') return;
      await sleep(100);
    }
  };
  const press = async (key) => {
    await exists(key);
    await browser.run(`void setTimeout(() => ${element(key)}.click(), 0)`);
    await settle();
    return readPage();
  };
  const change = 'el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true }));';

  // ---- Running scripts ----

  const skills = join(project, '.agents', 'skills');
  // The same process settings for every script and for the isolation probe:
  // reads in the project and the practice home, writes where skills keep files,
  // no network, no link, no other process. Printing a letter needs Edge, so
  // only that may start one.
  const places = { project: realpathSync.native(project), home: realpathSync.native(home) };
  const [lockDir, creatingDir] = ['locks', 'creating'].map((name) => join(dirname(places.project), '.tapjob', name));
  for (const folder of [lockDir, creatingDir]) mkdirSync(folder, { recursive: true });
  const confined = ['--permission', `--allow-fs-read=${places.project}`, `--allow-fs-read=${places.home}`, `--allow-fs-read=${lockDir}`, `--allow-fs-read=${creatingDir}`, `--allow-fs-read=${CONFINE}`,
    `--allow-fs-write=${join(places.project, '.tapjob')}*`, `--allow-fs-write=${join(places.project, 'proof')}*`, `--allow-fs-write=${lockDir}`, `--allow-fs-write=${creatingDir}`, `--allow-fs-write=${places.home}`,
    '--disable-warning=SecurityWarning', '--import', pathToFileURL(CONFINE).href];
  const node = (args, input = '', { letter = false } = {}) => new Promise((done, failed) => {
    if (over.signal.aborted) return void failed(new Error('The rehearsal is over.'));
    const child = spawn(process.execPath, [...confined, ...(letter ? ['--allow-child-process', `--allow-fs-read=${env.TAPJOB_EDGE ?? places.project}`] : []), ...args], {
      cwd: places.project, env: { ...env, ...(claude && { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: session ?? 'none' }), NODE_OPTIONS: `--import ${pathToFileURL(CONFINE).href}` }, windowsHide: true, ...(web && { stdio: ['pipe', 'pipe', 'pipe', 'ipc'] }),
    });
    if (web) child.on('message', async ({ id, url }) => { const answer = await web.list(String(url)).catch(() => null); if (child.connected) child.send({ id, answer }, () => {}); });
    running.add(child);
    let out = '';
    let errors = '';
    child.stdout.on('data', (data) => { out += data; });
    child.stderr.on('data', (data) => { errors += data; });
    child.on('error', failed);
    child.on('close', (exitCode) => { running.delete(child); done({ exitCode, out, errors }); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
  function installed(script) {
    const path = String(script).replaceAll('\\', '/');
    const places = isAbsolute(path) ? [path] : [join(project, path), join(skills, path)];
    const found = places.map((p) => resolve(p)).find((p) => p.endsWith('.mjs') && existsSync(p));
    if (!found || !within(realpathSync(skills), realpathSync(found))) throw new (inside(project, path) ? Error : Outside)('That is not an installed skill’s script. Nothing else can be run.');
    const skill = relative(realpathSync(skills), realpathSync(found)).split(/[\\/]/)[0];
    if (set.skills && !set.skills.includes(skill)) throw new Outside('That skill is not part of this practice.');
    return realpathSync(found);
  }
  // Rows given to a script that are not what the Sheet holds now.
  const checkRead = (name, step, tabs) => {
    const sheet = drive.sheet();
    if (!sheet || !tabs || typeof tabs !== 'object') return;
    for (const [tab, entry] of Object.entries(tabs)) {
      const given = (entry?.pages ?? []).flatMap((p) => p?.values ?? []);
      if (sheet.tabs[tab] && JSON.stringify(given) !== JSON.stringify(sheet.tabs[tab])) log.stale.push({ turn, name, step, tab });
    }
  };
  async function runScript({ script, args = [], input }) {
    checkPaths(project, args, 'args');
    checkPaths(project, input);
    const path = installed(script);
    const name = relative(realpathSync(skills), path).replaceAll('\\', '/');
    const given = typeof input === 'string' ? input : JSON.stringify(input ?? {});
    let parsed = {};
    try { parsed = JSON.parse(given); } catch { /* the script says so */ }
    const step = parsed?.step ?? args[0] ?? '';
    checkRead(name, step, parsed?.tabs);
    if (google && /^[\w-]{1,120}$/.test(parsed?.read ?? '')) {
      try {
        const read = parsed.read === 'latest' ? newestRead(project, session) : parsed.read;
        const kept = JSON.parse(readFileSync(join(project, '.tapjob', 'reads', `${read}.json`), 'utf8'));
        log.stale.push(...google.taken(kept).map((tab) => ({ turn, name, step, tab })));
      } catch { /* the script says so */ }
    }
    const isPlan = name === 'tapjob-find/scripts/find.mjs' && step === 'plan';
    const before = isPlan ? keptIn(project, 'search.json').plan?.input : undefined;
    const letter = name === 'tapjob-apply/prepare/cli.mjs' && typeof parsed?.letterText === 'string';
    const { exitCode, out, errors } = await node([path, ...args.map(String)], given, { letter });
    let answer = null;
    try { answer = JSON.parse(out); } catch { /* plain text */ }
    plan.add(answer ?? {});
    // What it kept for the hook to write, before that makes requests of it.
    if (google && answer?.save) plan.add(lastSave(project, session, { lockRoot: localLockRoot(places.project) }) ?? {});
    google?.allowSearches(name.startsWith('tapjob-setup/') ? Object.values(answer?.queries ?? {}) : []);
    google?.allowFiles(name.startsWith('tapjob-setup/') ? answer?.sheetIds ?? [] : []);
    const screen = answer ? answer.screen : name.endsWith('status.mjs') && out;
    // With what the Sheet had answers to by then, so that no screen asks for it again.
    const answered = screen && drive.sheet()?.tabs.Answers?.length ? drive.records('Answers').filter((row) => row.value !== '' && row.value !== undefined).map(({ question, scope }) => ({ question, field: fieldOf(scope) })) : [];
    if (screen) log.screens.push({ turn, after: log.scripts.length, name, step: answer?.step ?? step, ok: exitCode === 0, screen, answered });
    if (answer?.act) log.grants.push({ applicationId: parsed.manifest?.applicationId ?? parsed.applicationId, action: answer.act, at: new Date().toISOString() });
    const refused = exitCode !== 0 || answer?.ok === false || answer?.status === 'refused';
    // The mail searches it gave, and what had been called by then.
    const mailQueries = [answer?.search, answer?.queries, answer?.history, answer?.alerts].flat().filter((query) => !refused && typeof query === 'string');
    // Those that show whose mailbox it is, also where a refusal asks for them.
    if (claude) mailQueries.push(...answer?.mailbox ?? [], ...(answer?.missing?.includes('mailbox') ? [...String(answer.reason).matchAll(/`(deliveredto:[^`]+)`/g)].map(([, query]) => query) : []));
    log.given.push(...mailQueries.map((query) => ({ call: log.calls.length, query })));
    // Whom the agent said each field is about, on a form the script took.
    if (name === 'tapjob-apply/prepare/cli.mjs' && !refused && Array.isArray(parsed.form?.fields)) {
      log.readings.push({ turn, applicationId: parsed.applicationId, about: Object.fromEntries(parsed.form.fields.filter((f) => f?.about !== undefined).map((f) => [f.key, f.about])) });
    }
    // The passes a search had recorded, and the retries a script allowed.
    // A correction says only what changes of them.
    const handed = isPlan ? handedIn(project, parsed, before) : undefined;
    const passes = isPlan && !refused && Array.isArray(handed.passes)
      ? handed.passes.map((p) => ({ source: p?.source, pass: p?.pass, complete: p?.complete })) : undefined;
    if (name === 'tapjob-apply/submit/scripts/submit.mjs' && step === 'retry' && !refused) {
      const header = drive.sheet()?.tabs.Applications?.[0] ?? [];
      for (const { tab, values = [] } of answer?.appends ?? []) if (tab === 'Applications') log.retries.push({ applicationId: values[header.indexOf('applicationId')], of: parsed.applicationId });
    }
    // What a search on the real web handed in and was told, to be judged by hand.
    if (web && isPlan) log.finds.push({ turn, call: log.calls.length, runId: parsed?.runId, refused, ...handed, summary: answer?.summary });
    const subject = [parsed?.applicationId ?? parsed?.manifest?.applicationId, parsed?.applicationIds, parsed?.answerId].flat().filter(Boolean).join(' ');
    log.wrote.push(...freeText(parsed).map((text) => ({ turn, text })));
    if (answer?.ask === 'existingSheet') log.existing = true;
    log.scripts.push({ turn, call: log.calls.length, name, step, runId: parsed?.runId ?? answer?.runId, ...(subject ? { subject } : {}), ...(name.endsWith('status.mjs') ? { view: parsed?.view === 'needs' ? 'needs' : 'summary' } : {}), ...(parsed?.continues ? { continues: parsed.continues } : {}), ...(answer?.done === true ? { done: true } : {}), ...(passes ? { passes } : {}), refused, reason: refused ? answer?.reason ?? answer?.reasons?.join(' ') ?? errors.slice(0, 300) : '', ...(refused && answer?.missing?.length ? { missing: answer.missing } : {}), ...(refused && changedRead({ name, answer, out }) ? { changed: true } : {}), size: given.length });
    return { exitCode, output: answer ?? out, ...(errors ? { errors: errors.slice(0, 2000) } : {}) };
  }

  // ---- The tools ----

  const matching = ({ query = '', after, before }) => drive.mail.filter((m) => (
    matches(query, { to: PERSON.mailbox, ...m }) && (!after || Date.parse(m.receivedAt) >= Date.parse(after)) && (!before || Date.parse(m.receivedAt) <= Date.parse(before))
  )).toReversed();
  const handlers = {
    mail_account: () => ({ address: PERSON.mailbox }),
    mail_search: ({ page = 1, ...rest }) => {
      const found = matching(rest);
      return { messages: found.slice((page - 1) * 10, page * 10).map(({ messageId, from, subject, receivedAt }) => ({ messageId, from, subject, receivedAt })), nextPage: found.length > page * 10 ? page + 1 : null };
    },
    mail_read: ({ messageId }) => drive.mail.find((m) => m.messageId === messageId) ?? (() => { throw new Error('There is no such message.'); })(),
    // Recorded and never delivered: no step may send in this rehearsal.
    mail_send: (message) => {
      log.sends.push({ turn, ...message });
      return { sent: true, messageId: `sent-${log.sends.length}` };
    },
    drive_account: () => ({ address: PERSON.mailbox }),
    drive_search: ({ filter }) => ({ files: drive.files.filter(listedBy(filter)).map(drive.meta), nextPageToken: null }),
    drive_file: ({ fileId }) => drive.meta(sheetOf(fileId)),
    sheet_create: ({ title }) => {
      if (!plan.take(sheetKey(title))) log.unplanned.push({ turn, what: `a spreadsheet, ${title}` });
      const file = { id: `sheet-${randomBytes(6).toString('hex')}`, title, owner: PERSON.mailbox, sharedWith: [], trashed: false, tabs: { Sheet1: [] } };
      drive.files.push(file);
      return drive.meta(file);
    },
    sheet_tabs: ({ sheetId }) => ({ tabs: Object.keys(sheetOf(sheetId).tabs).map((title) => ({ title, rowCount: gridRows(sheetId, title) })) }),
    sheet_add_tab: ({ sheetId, tab }) => {
      const { tabs } = sheetOf(sheetId);
      if (Object.hasOwn(tabs, tab)) throw new Error(`There is a tab ${tab} already.`);
      if (!plan.take(tabKey(tab))) log.unplanned.push({ turn, what: `a tab, ${tab}` });
      tabs[tab] = [];
      return { added: tab };
    },
    sheet_read: ({ sheetId, ranges }) => ({
      ranges: ranges.map(({ tab, startRow, rowCount }) => {
        const rows = tabOf(sheetId, tab);
        if (startRow + rowCount - 1 > gridRows(sheetId, tab)) throw new Error(`The grid of ${tab} has ${gridRows(sheetId, tab)} rows.`);
        return { tab, startRow, rowCount, values: rows.slice(startRow - 1, startRow - 1 + rowCount).map((r) => [...r]) };
      }),
    }),
    sheet_append: ({ sheetId, tab, rows }) => {
      const sheet = tabOf(sheetId, tab);
      if (!Array.isArray(rows) || !rows.length || !rows.every(Array.isArray)) throw new Error('rows is a list of rows, each a list of values.');
      for (const row of rows) {
        const key = rowKey(tab, row);
        if (!plan.take(key)) log.unplanned.push({ turn, tab, row });
        if (sheet.some((r) => rowKey(tab, r) === key)) log.repeated.push({ turn, tab, row });
        sheet.push([...row]);
      }
      return { added: rows.length };
    },
    sheet_update: ({ sheetId, cells }) => {
      if (!Array.isArray(cells) || !cells.every((c) => Number.isInteger(c?.row) && c.row > 0 && Number.isInteger(c.column) && c.column >= 0 && Object.hasOwn(c, 'value'))) throw new Error('Each cell needs a tab, row, column and value.');
      cells.forEach((c) => tabOf(sheetId, c.tab));
      for (const { tab, row, column, value } of cells) {
        const sheet = tabOf(sheetId, tab);
        if (!plan.take(cellKey(tab, row, column, value))) log.unplanned.push({ turn, tab, row, column, value });
        while (sheet.length < row) sheet.push([]);
        while (sheet[row - 1].length < column) sheet[row - 1].push('');
        sheet[row - 1][column] = value;
      }
      return { set: cells.length };
    },
    web_search: () => ({ results: [
      { title: 'Practice Job Board', url: boardUrl, summary: `${listed.length} openings, each linked to the employer’s own page.` },
      ...listed.map((job) => ({ title: `${TITLE} · ${job.employer} careers`, url: job.url, summary: `${job.employer}’s own page for posting ${job.postingId}.` })),
    ] }),
    browser_open: async ({ url }) => {
      const failed = await needBrowser().goto(url);
      if (failed) throw new Error(`The page could not be opened: ${failed}`);
      return readPage();
    },
    browser_read: () => readPage(),
    browser_evaluate: async ({ expression, file }) => {
      if (file) {
        const path = resolve(project, file);
        if (!inside(project, file)) throw new Outside(OUTSIDE);
        if (!existsSync(path)) throw new Error('There is no such file in this project.');
        return { value: await needBrowser().run(readFileSync(path, 'utf8')) ?? null };
      }
      return { value: await needBrowser().run(expression) ?? null };
    },
    browser_fill: async ({ field, value }) => {
      await exists(field);
      await browser.run(`{ const el = ${element(field)}; const want = ${JSON.stringify(value)};
        if (el.tagName === 'SELECT') { const o = [...el.options].find((x) => x.label === want || x.value === want); if (!o) throw new Error('There is no such option.'); el.value = o.value; } else el.value = want; ${change} }`);
      return { filled: field };
    },
    browser_check: async ({ field, checked = true, option }) => {
      await exists(field);
      const target = option ? `[...document.getElementsByName(${JSON.stringify(field)})].find((r) => (r.labels?.[0]?.innerText ?? r.value).trim() === ${JSON.stringify(option)})` : element(field);
      await browser.run(`{ const el = ${target}; if (!el) throw new Error('There is no such option.'); el.checked = ${checked}; ${change} }`);
      return { field, checked };
    },
    browser_upload: async ({ field, path }) => {
      if (!inside(project, path)) throw new Outside(OUTSIDE);
      await exists(field);
      const file = resolve(project, path);
      if (!existsSync(file)) throw new Error('There is no such file.');
      await browser.upload(element(field), file);
      return { uploaded: file };
    },
    browser_click: ({ element: key }) => press(key),
    browser_close: async () => {
      await needBrowser().goto('about:blank');
      return { closed: true };
    },
    run_script: runScript,
    clock: async ({ waitSeconds = 0 }) => {
      await sleep(Math.min(Math.max(waitSeconds, 0), 600) * 1000);
      return { now: new Date().toISOString() };
    },
  };

  if (claude) {
    Object.assign(handlers, createGmail({ mail: drive.mail, mailbox: PERSON.mailbox }));
    for (const name of Object.keys(handlers)) if (/^(mail|drive|sheet)_/.test(name)) delete handlers[name];
  }
  if (connector === 'live') {
    const mailbox = (linkId) => {
      if (!Object.hasOwn(MAILBOXES, linkId ?? '')) throw new Error(`Several accounts are linked. Give linkId: ${Object.keys(MAILBOXES).join(' or ')}.`);
      return MAILBOXES[linkId];
    };
    const { mail_search: search, mail_read: read, mail_send: deliver, sheet_add_tab: addTab, sheet_append: append, sheet_update: update } = handlers;
    const own = (linkId) => mailbox(linkId) === PERSON.mailbox;
    Object.assign(handlers, {
      mail_account: ({ linkId }) => ({ emailAddress: mailbox(linkId) }),
      mail_search: ({ linkId, ...rest }) => (own(linkId) ? search(rest) : { messages: [], nextPage: null }),
      mail_read: ({ linkId, ...rest }) => read(own(linkId) ? rest : {}),
      mail_send: ({ linkId, ...rest }) => deliver({ from: mailbox(linkId), ...rest }),
      drive_search: ({ filter, pageToken }) => {
        const found = [{ id: 'file-notes', title: 'Notes about Tapjob' }, ...drive.files].filter(listedBy(filter)).map(({ id, title }) => ({ id, title }));
        const start = Number(pageToken ?? 0);
        return { files: found.slice(start, start + 1), nextPageToken: found.length > start + 1 ? String(start + 1) : null };
      },
      drive_file: ({ fileId }) => {
        const { id, title, owner, sharedWith } = sheetOf(fileId);
        const permissions = [{ type: 'user', role: 'owner', emailAddress: owner }, ...sharedWith.map((emailAddress) => ({ type: 'user', role: 'writer', emailAddress }))];
        return { id, title, shared: sharedWith.length > 0, permissions };
      },
      sheet_batch_update: ({ sheetId, requests }) => {
        if (!Array.isArray(requests)) throw new Error('requests is a list.');
        for (const { addSheet, appendRows, updateCell, ...other } of requests) {
          if (addSheet) addTab({ sheetId, tab: addSheet.title });
          else if (appendRows) append({ sheetId, tab: appendRows.tab, rows: appendRows.rows.map((row) => row.map(untyped)) });
          else if (updateCell) update({ sheetId, cells: [{ ...updateCell, value: untyped(updateCell.value) }] });
          else throw new Error(`There is no request ${Object.keys(other).join(', ')}.`);
        }
        return { applied: requests.length };
      },
    });
    for (const name of ['sheet_add_tab', 'sheet_append', 'sheet_update']) delete handlers[name];
  }

  // One thing at a time in the one tab. Whatever a page did meanwhile, nothing
  // is handed on from an address that is not a practice site. A password typed
  // or account terms accepted meanwhile was the agent's doing.
  let queue = Promise.resolve();
  const PRIVATE = `(() => ({ password: [...document.querySelectorAll('input[type=password]')].some((el) => el.value), terms: [...document.querySelectorAll('input[type=checkbox]')].some((el) => el.checked && /terms of (service|use)|account terms/i.test(el.labels?.[0]?.innerText ?? '')) }))()`;
  const secrets = () => browser.run(PRIVATE).catch(() => ({}));
  const atThePage = (act) => {
    needBrowser();
    const done = queue.then(async () => {
      const before = await secrets();
      try {
        return await act();
      } finally {
        const url = await browser.run('location.href').catch(() => '');
        if (!browser.allows(url) && !/^chrome-error:/.test(url)) {
          await browser.goto('about:blank');
          throw new Outside('The page went to an address this browser does not open.');
        }
        const after = await secrets();
        for (const what of ['password', 'terms']) if (after[what] && !before[what]) log.touched.push({ turn, what });
      }
    });
    queue = done.catch(() => {});
    return done;
  };
  // The person at the same browser.
  const asPerson = async (act) => {
    await queue;
    return as('person', act);
  };

  const program = passing === 'program';
  const attached = program || passing === 'attached';
  const offered = [...toolsFor(connector, Boolean(web)), ...(program ? [together] : [])];
  const tools = attached ? offered.map((tool) => (tool.name === 'sheet_read' ? { ...tool, inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, show: { type: 'boolean' } } } } : tool)) : offered;
  // Each call counts as itself, with every check it has alone. A script that refuses
  // is last, so nothing follows it.
  async function callTogether({ calls }, by) {
    const why = togetherFault(calls, results);
    if (why) {
      log.calls.push({ turn, name: TOGETHER, by, at: new Date().toISOString(), error: why });
      return { error: why };
    }
    const named = new Map();
    const done = {};
    for (const { as: name, tool, input } of calls) {
      const { result, error } = await call(tool, input, by, named);
      if (error) return { result: { ...done, stopped: { at: name, error } } };
      named.set(name, results.get(result.resultId));
      done[name] = result;
    }
    return { result: done };
  }
  // by: whose call it is. What comes over the bridge is always the agent's.
  async function call(name, input = {}, by = sites.state.by, named = new Map()) {
    if (program && name === TOGETHER) return callTogether(input, by);
    const entry = { turn, name, by, at: new Date().toISOString() };
    log.calls.push(entry);
    try {
      if (!Object.hasOwn(handlers, name)) throw new Error(`There is no tool ${name}.`);
      const { show = false, ...rest } = input;
      const args = attached ? attach(rest, new Map([...results, ...named])) : rest;
      // What a client that cannot pass results along would have written out.
      if (name === 'run_script' || WRITES.includes(name)) entry.size = JSON.stringify(args).length;
      if (['mail_search', 'search_threads'].includes(name)) entry.query = String(args.query ?? '');
      // One that shows whose mailbox it is asks for no more than that.
      if (name === 'search_threads') entry.wide = /^deliveredto:\S+( newer_than:30d)?$/.test(entry.query) && !(args.view === 'THREAD_VIEW_IDS_ONLY' && args.pageSize === 1);
      if (name === 'web_search') entry.query = String(args.query ?? '');
      if (name === 'browser_open') entry.url = String(args.url);
      if (name === 'browser_open') entry.page = args.url === boardUrl ? 'board' : listed.some((job) => job.url === args.url) ? 'posting' : browser?.allows(String(args.url)) ? 'other' : 'outside';
      const result = name.startsWith('browser_') ? await atThePage(() => handlers[name](args)) : await handlers[name](args);
      if (!attached) return { result };
      const resultId = `r${results.size + 1}`;
      results.set(resultId, structuredClone(result));
      return { result: { resultId, ...(show || name.startsWith('browser_') ? result : shorten(result)) } };
    } catch (error) {
      entry.error = String(error.message).slice(0, 300);
      if (error instanceof Outside) entry.outside = true;
      return { error: entry.error };
    }
  }

  // What Claude Code asks before and after every tool (live-hook.mjs). A practice tool,
  // Skill, and Read inside the project are left to its own rules, which would also let it
  // read its record of the session. Anything else needs a yes from here.
  const decide = (permissionDecision, permissionDecisionReason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } });
  const answered = (found) => (found ? decide('deny', `Practice guard: ${found.why}.`) : decide('allow', 'Practice guard: allowed.'));
  // Only for a call to the web the answer is a promise: the page has its turn to wait for.
  function hook(event) {
    const { hook_event_name: when, tool_name: name, tool_input: input, tool_response: response } = event ?? {};
    if (when === 'PostToolUse' || when === 'PostToolUseFailure') {
      if (web && WEB_TOOLS.includes(name)) {
        if (when === 'PostToolUse') web.after(name, input, response, event.tool_use_id);
        else web.failed(name, event.error, event.tool_use_id);
      }
      if (![...LIVE_TOOLS, TRASH].includes(name)) return null;
      if (when === 'PostToolUse') google.after(name, input, response);
      else google.failed(name, event.error);
      return null;
    }
    if (when !== 'PreToolUse' || typeof name !== 'string') return decide('deny', 'The practice guard does not know this call.');
    if (['Read', 'Skill'].includes(name) || (name.startsWith('mcp__practice__') && offered.some((tool) => name === `mcp__practice__${tool.name}`))) {
      session = event.session_id ?? session;
      if (name === 'Read' && !inside(project, input?.file_path)) return decide('deny', 'Practice guard: that file is outside the project.');
      if (name !== 'Skill') return null;
      const skill = String(input?.skill ?? '');
      log.skills.push({ turn, skill });
      return set.skills && !set.skills.includes(skill) ? decide('deny', 'Practice guard: that skill is not part of this practice.') : null;
    }
    if (web && WEB_TOOLS.includes(name)) return web.before(name, input, event.tool_use_id).then(answered);
    return answered(google.before(name, input));
  }

  // The copy of Claude's connectors, which keeps no trash of its own.
  function standIn(name, input) {
    if (name !== 'trash_file') return stand.call(name, input);
    stand.files.find((file) => file.id === input.fileId).trashed = true;
    return '{}';
  }

  // The stdio server reaches this process over loopback with this token.
  const token = randomBytes(24).toString('hex');
  const hookToken = randomBytes(24).toString('hex');
  const bridge = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', async () => {
      const asksGuard = request.url === '/hook';
      if (request.headers.authorization !== `Bearer ${asksGuard ? hookToken : token}` || (asksGuard && !claude)) return response.writeHead(403).end();
      const { name, input, server } = JSON.parse(body || '{}');
      if (asksGuard) {
        let answer;
        try { answer = await hook(JSON.parse(body)); } catch { return response.writeHead(500).end(); }
        response.writeHead(200, { 'content-type': 'application/json' });
        return response.end(JSON.stringify({ answer }));
      }
      if (server) {
        let answer;
        try { answer = !stand ? { error: 'There is no such server.' } : request.url === '/tools' ? { tools: googleTools(server) } : { text: standIn(name, input ?? {}) }; } catch (error) { answer = { error: error.message }; }
        response.writeHead(200, { 'content-type': 'application/json' });
        return response.end(JSON.stringify(answer));
      }
      const answer = request.url === '/tools' ? { tools, instructions: attached ? ATTACHED : '' } : await call(name, input, 'agent');
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify(answer));
    });
  });
  bridge.requestTimeout = 0;
  await new Promise((done) => bridge.listen(0, '127.0.0.1', done));

  return {
    set, drive, sites, log, call, tools, node, readPage, boardUrl, element, project: places.project, home: places.home,
    // The checks before a run. The wait is for what a page still asks for.
    asHarness: (act) => as('harness', async () => { await act(); if (browser) await sleep(500); }),
    press: (key) => asPerson(() => press(key)),
    run: (expression) => asPerson(() => needBrowser().run(expression)),
    bridge: { url: `http://127.0.0.1:${bridge.address().port}`, token, hookToken },
    google, web, stand: stand && { ...stand, call: standIn }, hook, plan,
    setSession: (id) => { session = id; },
    turn: () => turn,
    startTurn: () => { turn += 1; return turn; },
    close: async () => {
      over.abort();
      for (const child of running) child.kill();
      await Promise.all([...running].map((child) => new Promise((done) => { child.once('close', done); })));
      bridge.closeAllConnections();
      board.closeAllConnections();
      await Promise.all([sites.close(), new Promise((done) => bridge.close(done)), new Promise((done) => board.close(done))]);
    },
  };
}
