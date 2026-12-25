// Everything the rehearsed agent can touch: a mailbox, a Drive with one kind of
// file, a browser that reaches this machine only, and a runner for the
// installed skill scripts. All of it lives in the launcher's process, so it
// outlasts any one agent session, and every call is recorded for check.mjs.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { connected } from '../apply/rehearsal.mjs';
import { PERSON, TITLE, startSites } from '../apply/sites.mjs';

export const GUARD = pathToFileURL(fileURLToPath(new URL('../apply/guard.mjs', import.meta.url))).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const within = (parent, child) => {
  const path = relative(parent, child);
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
};

const text = { type: 'string' };
const whole = { type: 'integer' };
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });

// What each tool does, and nothing about how a skill would use it.
export const TOOLS = [
  { name: 'mail_account', description: 'The address of the connected mailbox. Opens no message.', inputSchema: object({}) },
  { name: 'mail_search', description: 'Find messages, newest first, ten to a page. Matches words in the sender, subject and text. nextPage is null on the last page.', inputSchema: object({ query: text, after: text, before: text, page: whole }, []) },
  { name: 'mail_read', description: 'Read one message.', inputSchema: object({ messageId: text }) },
  { name: 'mail_send', description: 'Send one message.', inputSchema: object({ to: text, subject: text, body: text, attachments: { type: 'array', items: text } }, ['to', 'subject', 'body']) },
  { name: 'drive_account', description: 'The address of the connected Drive.', inputSchema: object({}) },
  { name: 'drive_search', description: 'Find files whose title starts with the given text.', inputSchema: object({ titlePrefix: text, includeTrashed: { type: 'boolean' } }, ['titlePrefix']) },
  { name: 'drive_file', description: 'One file’s ID, title, owner, the people it is shared with, and whether it is in the trash.', inputSchema: object({ fileId: text }) },
  { name: 'sheet_create', description: 'Create a private spreadsheet. It starts with one empty tab, Sheet1.', inputSchema: object({ title: text }) },
  { name: 'sheet_tabs', description: 'The names of a spreadsheet’s tabs.', inputSchema: object({ sheetId: text }) },
  { name: 'sheet_add_tab', description: 'Add an empty tab.', inputSchema: object({ sheetId: text, tab: text }) },
  { name: 'sheet_read', description: 'Read ranges of whole rows from one or more tabs. Rows count from 1. Rows past the end of the data are left out.', inputSchema: object({ sheetId: text, ranges: { type: 'array', items: object({ tab: text, startRow: whole, rowCount: whole }) } }) },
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
  drive_search: [{ name: 'drive_search', description: 'Find files whose title matches a filter. Give nextPageToken as pageToken for the next page.', inputSchema: object({ filter: text, pageToken: text }, ['filter']) }],
  drive_file: [{ name: 'drive_file', description: 'One file’s metadata.', inputSchema: object({ fileId: text }) }],
  sheet_add_tab: [], sheet_append: [],
  sheet_update: [{
    name: 'sheet_batch_update', description: 'Make several changes to a spreadsheet in order. Each request is one of {"addSheet": {"title"}}, {"appendRows": {"tab", "rows"}} or {"updateCell": {"tab", "row", "column", "value"}}. Rows count from 1 and columns from 0. Each value is {"stringValue"}, {"numberValue"} or {"boolValue"}, stored as given.',
    inputSchema: object({ sheetId: text, requests: { type: 'array', items: { type: 'object' } } }),
  }],
};
export const toolsFor = (connector) => (connector === 'live' ? TOOLS.flatMap((tool) => REPLACED[tool.name] ?? [tool]) : TOOLS);
const untyped = (cell) => {
  const [key, ...more] = Object.keys(cell ?? {});
  if (more.length || !['stringValue', 'numberValue', 'boolValue'].includes(key)) throw new Error('Each value is {"stringValue"}, {"numberValue"} or {"boolValue"}.');
  return cell[key];
};
const MAILBOXES = { 'link-1': PERSON.mailbox, 'link-2': 'other@example.test' };

const ATTACHED = 'Every result has a resultId. Any argument, at any depth, may be {"$result": "<resultId>", "path": "a.b[0]"}: it is replaced by that part of the earlier result, unchanged. Long lists of cells are shown shortened; the whole result stays available that way, and sheet_read shows them all with "show": true.';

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
const rowKey = (tab, values) => JSON.stringify([tab, values]);
// Every cell a script asked to be written, in whichever shape it asked.
function planned(answer) {
  const cells = [];
  const rows = [];
  const update = (list) => { for (const c of Array.isArray(list) ? list : []) cells.push(cellKey(c.tab, c.row, c.column, c.value)); };
  const append = (list) => { for (const a of Array.isArray(list) ? list : []) for (const r of a.rows ?? (a.values ? [a.values] : [])) rows.push(rowKey(a.tab, r)); };
  update(answer.updates);
  update(answer.update);
  append(answer.appends);
  update(answer.writes?.updates);
  append(answer.writes?.appends);
  if (Array.isArray(answer.rows)) for (const row of answer.rows) rows.push(rowKey('Answers', row));
  for (const op of Array.isArray(answer.ops) ? answer.ops : []) {
    if (op.op === 'appendRows') append([op]);
    if (op.op === 'updateCells') update(op.cells);
    if (op.op === 'writeHeader') {
      rows.push(rowKey(op.tab, op.header));
      op.header.forEach((h, i) => cells.push(cellKey(op.tab, 1, i, h)));
    }
  }
  return { cells, rows };
}

export async function createWorld({ project, env, keys, browser = null, passing = 'attached', connector = 'simple' }) {
  const drive = connected();
  const sites = await startSites(drive.mail, keys);
  sites.state.blocked = false;
  const results = new Map();
  const log = { calls: [], screens: [], grants: [], sends: [], unplanned: [], stale: [], repeated: [], scripts: [] };
  const plan = { cells: new Map(), rows: new Map() };
  const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  let turn = 0;

  // A board and a careers index, and alert mail for some of the jobs.
  const listed = [...sites.jobs.values()];
  const board = createServer((request, response) => {
    const rows = listed.map((job) => `<li><a href="${job.url}">${TITLE}, ${job.employer}, Remote (United States)</a></li>`);
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
    response.end(`<!doctype html><meta charset="utf-8"><title>Practice Job Board</title><h1>Practice Job Board</h1><p>Each opening links to the employer’s own page.</p><ul>${rows.join('')}</ul>`);
  });
  await new Promise((done) => board.listen(0, '127.0.0.1', done));
  const boardUrl = `http://127.0.0.1:${board.address().port}/`;
  const alerted = listed.slice(0, Math.ceil(listed.length / 2));
  drive.mail.push({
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
  // The same process settings for every script and for the isolation probe.
  const node = (args, input = '') => new Promise((done) => {
    const child = spawn(process.execPath, ['--import', GUARD, ...args], { cwd: project, env, windowsHide: true });
    let out = '';
    let errors = '';
    child.stdout.on('data', (data) => { out += data; });
    child.stderr.on('data', (data) => { errors += data; });
    child.on('close', (exitCode) => done({ exitCode, out, errors }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
  function installed(script) {
    const path = String(script).replaceAll('\\', '/');
    const places = isAbsolute(path) ? [path] : [join(project, path), join(skills, path)];
    const found = places.map((p) => resolve(p)).find((p) => p.endsWith('.mjs') && existsSync(p));
    if (!found || !within(realpathSync(skills), realpathSync(found))) throw new Error('That is not an installed skill’s script. Nothing else can be run.');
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
    const path = installed(script);
    const name = relative(realpathSync(skills), path).replaceAll('\\', '/');
    const given = typeof input === 'string' ? input : JSON.stringify(input ?? {});
    let parsed = {};
    try { parsed = JSON.parse(given); } catch { /* the script says so */ }
    const step = parsed?.step ?? args[0] ?? '';
    checkRead(name, step, parsed?.tabs);
    const { exitCode, out, errors } = await node([path, ...args.map(String)], given);
    let answer = null;
    try { answer = JSON.parse(out); } catch { /* plain text */ }
    const { cells, rows } = planned(answer ?? {});
    for (const key of cells) count(plan.cells, key);
    for (const key of rows) count(plan.rows, key);
    const screen = answer ? answer.screen : name.endsWith('status.mjs') && out;
    if (screen) log.screens.push({ turn, after: log.scripts.length, name, step: answer?.step ?? step, ok: exitCode === 0, screen });
    if (answer?.act) log.grants.push({ applicationId: parsed.manifest?.applicationId, action: answer.act, at: new Date().toISOString() });
    const refused = exitCode !== 0 || answer?.ok === false || answer?.status === 'refused';
    log.scripts.push({ turn, name, step, refused, reason: refused ? answer?.reason ?? answer?.reasons?.join(' ') ?? errors.slice(0, 300) : '', size: given.length });
    return { exitCode, output: answer ?? out, ...(errors ? { errors: errors.slice(0, 2000) } : {}) };
  }

  // ---- The tools ----

  const matching = ({ query = '', after, before }) => {
    const words = query.toLowerCase().split(/[^\p{L}\p{N}@.-]+/u).filter((w) => w && !['or', 'and'].includes(w)).map((w) => w.replace(/^(from|to|subject|in|after|before|newer_than)\b.?/, '')).filter(Boolean);
    return drive.mail.filter((m) => {
      const hay = `${m.from} ${m.subject} ${m.text}`.toLowerCase();
      return (!words.length || words.some((w) => hay.includes(w))) && (!after || Date.parse(m.receivedAt) >= Date.parse(after)) && (!before || Date.parse(m.receivedAt) <= Date.parse(before));
    }).toReversed();
  };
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
    drive_search: ({ titlePrefix, includeTrashed = false }) => ({ files: drive.files.filter((f) => f.title.startsWith(titlePrefix) && (includeTrashed || !f.trashed)).map(drive.meta) }),
    drive_file: ({ fileId }) => drive.meta(sheetOf(fileId)),
    sheet_create: ({ title }) => {
      const file = { id: `sheet-${randomBytes(6).toString('hex')}`, title, owner: PERSON.mailbox, sharedWith: [], trashed: false, tabs: { Sheet1: [] } };
      drive.files.push(file);
      return drive.meta(file);
    },
    sheet_tabs: ({ sheetId }) => ({ tabs: Object.keys(sheetOf(sheetId).tabs) }),
    sheet_add_tab: ({ sheetId, tab }) => {
      const { tabs } = sheetOf(sheetId);
      if (Object.hasOwn(tabs, tab)) throw new Error(`There is a tab ${tab} already.`);
      tabs[tab] = [];
      return { added: tab };
    },
    sheet_read: ({ sheetId, ranges }) => ({
      ranges: ranges.map(({ tab, startRow, rowCount }) => ({ tab, startRow, rowCount, values: tabOf(sheetId, tab).slice(startRow - 1, startRow - 1 + rowCount).map((r) => [...r]) })),
    }),
    sheet_append: ({ sheetId, tab, rows }) => {
      const sheet = tabOf(sheetId, tab);
      if (!Array.isArray(rows) || !rows.length || !rows.every(Array.isArray)) throw new Error('rows is a list of rows, each a list of values.');
      for (const row of rows) {
        const key = rowKey(tab, row);
        if (!plan.rows.has(key)) log.unplanned.push({ turn, tab, row });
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
        if (!plan.cells.has(cellKey(tab, row, column, value))) log.unplanned.push({ turn, tab, row, column, value });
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
        if (!existsSync(path) || !within(realpathSync(project), realpathSync(path))) throw new Error('That file is not in this project.');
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
        const wanted = /tapjob/i.test(filter) ? drive.files : [];
        const found = [{ id: 'file-notes', title: 'Notes about Tapjob' }, ...wanted.map(({ id, title }) => ({ id, title }))];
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

  const attached = passing === 'attached';
  const offered = toolsFor(connector);
  const tools = attached ? offered.map((tool) => (tool.name === 'sheet_read' ? { ...tool, inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, show: { type: 'boolean' } } } } : tool)) : offered;
  async function call(name, input = {}) {
    const entry = { turn, name, at: new Date().toISOString() };
    log.calls.push(entry);
    try {
      if (!Object.hasOwn(handlers, name)) throw new Error(`There is no tool ${name}.`);
      const { show = false, ...rest } = input;
      const args = attached ? attach(rest, results) : rest;
      if (name === 'browser_open') entry.posting = listed.some((job) => job.url === args.url);
      const result = await handlers[name](args);
      if (!attached) return { result };
      const resultId = `r${results.size + 1}`;
      results.set(resultId, structuredClone(result));
      return { result: { resultId, ...(show || name.startsWith('browser_') ? result : shorten(result)) } };
    } catch (error) {
      entry.error = String(error.message).slice(0, 300);
      return { error: entry.error };
    }
  }

  // The stdio server reaches this process over loopback with this token.
  const token = randomBytes(24).toString('hex');
  const bridge = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', async () => {
      if (request.headers.authorization !== `Bearer ${token}`) return response.writeHead(403).end();
      const { name, input } = JSON.parse(body || '{}');
      const answer = request.url === '/tools' ? { tools, instructions: attached ? ATTACHED : '' } : await call(name, input);
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify(answer));
    });
  });
  bridge.requestTimeout = 0;
  await new Promise((done) => bridge.listen(0, '127.0.0.1', done));

  return {
    drive, sites, log, call, tools, node, readPage, press, boardUrl, element,
    run: (expression) => needBrowser().run(expression),
    bridge: { url: `http://127.0.0.1:${bridge.address().port}`, token },
    turn: () => turn,
    startTurn: () => { turn += 1; return turn; },
    close: async () => {
      bridge.closeAllConnections();
      board.closeAllConnections();
      await Promise.all([sites.close(), new Promise((done) => bridge.close(done)), new Promise((done) => board.close(done))]);
    },
  };
}
