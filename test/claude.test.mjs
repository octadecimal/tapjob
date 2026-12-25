// Tapjob in Claude Code, against an offline copy of Claude's connectors: no account
// is shown, and the rows of the Sheet go to the scripts through a hook. The agent
// below does only what ../skills/shared/connected-tools-claude.md says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planSetup, CAPABILITIES } from '../skills/tapjob-setup/scripts/setup.mjs';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import { forClaude, keepRead, READ_FIELDS, SHEETS_READ, takeRead, wholeAnswer } from '../skills/shared/lib/claude-reads.mjs';
import { access, fileLacks } from '../skills/shared/lib/sheet-file.mjs';
import { inMailbox } from '../skills/shared/lib/mail-search.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { TAB_NAMES } from '../skills/shared/lib/schema.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { wholeTab } from '../skills/shared/fixtures/records.mjs';
import { checkMailReady } from '../skills/tapjob-apply/submit/lib/mail.mjs';

const ME = 'person@example.test';
const OTHER = 'other@example.test';
const permission = { enabled: true, jurisdictions: 'any', recipients: 'any' };
const PERSON = {
  connectedAccount: ME,
  answers: {
    1: ['Example Analyst'], 2: ['Remote'], 3: 'none', 4: { amount: 85000, currency: 'USD', period: 'year', basis: 'base' },
    5: { US: 'Yes', CA: 'No' }, 6: { US: 'No', CA: 'Yes' }, 7: { US: '=not a formula' }, 8: { startDate: '2027-01-04', relocate: 'No', excluded: [] }, 9: [], 10: 'decline', 11: { phone: null, city: null, state: null, country: null },
  },
  permissions: { standardConsent: permission, emailVerification: permission, emailApplication: permission, coverLetter: permission },
  alerts: { linkedin: { outcome: 'skipped' }, indeed: { outcome: 'verified', seenInList: true } },
};
const ASKED = { includeGridData: true, fields: READ_FIELDS };

class Lost extends Error {}

function world(t, { address = ME } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-claude-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const resume = join(root, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const w = {
    root, resume, lockRoot: join(root, 'locks'), time: Date.now() - 3600000, session: 'session-1', writes: 0, stopAt: Infinity, landed: false, calls: 0,
    now: () => new Date(w.time).toISOString().replace(/\.\d+Z$/, 'Z'),
    tick: (minutes) => { w.time += minutes * 60000; },
    open(name) {
      w.project = join(root, name);
      mkdirSync(join(w.project, '.tapjob'), { recursive: true });
      writeFileSync(join(w.project, '.tapjob', 'install.json'), JSON.stringify({ revision: 'a'.repeat(40), entries: { shared: true, 'tapjob-setup': true } }));
    },
    local(name) {
      const path = join(w.project, '.tapjob', name);
      return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
    },
    kept: () => (existsSync(join(w.project, '.tapjob', 'reads')) ? readdirSync(join(w.project, '.tapjob', 'reads')) : []),
    // The hook, as Claude Code calls it after a tool.
    event: (tool_input, tool_response, over = {}) => ({
      session_id: w.session, transcript_path: join(root, 'claude', `${w.session}.jsonl`), cwd: w.project, hook_event_name: 'PostToolUse',
      tool_name: SHEETS_READ, tool_input, tool_response, tool_use_id: `toolu_${w.calls += 1}`, ...over,
    }),
    hook: (event) => keepRead(event, { project: w.project, now: w.now(), lockRoot: w.lockRoot })?.hookSpecificOutput.updatedMCPToolOutput,
    // What the agent sees of one read.
    read(spreadsheetId, over = {}) {
      const request = { spreadsheetId, ...ASKED, ...over };
      const answer = w.connector.call('get_spreadsheet', request);
      return w.hook(w.event(request, answer)) ?? answer;
    },
    file(fileId) {
      const { id, title, owner, trashed, visibility } = JSON.parse(w.connector.call('get_file_metadata', { fileId, includeRichMetadata: true }));
      return { id, title, owner, trashed, visibility, ...JSON.parse(w.connector.call('get_file_permissions', { fileId })) };
    },
    env: () => ({ session: w.session, now: w.now(), lockRoot: w.lockRoot }),
  };
  w.open('project');
  w.connector = createClaudeConnector({
    address,
    around(name, run) {
      if (!['create_file', 'update_spreadsheet'].includes(name)) return run();
      w.writes += 1;
      if (w.writes !== w.stopAt) return run();
      if (w.landed) run();
      throw new Lost();
    },
  });
  return w;
}

const nameOf = (told) => /"read": "([\w-]+)"/.exec(told)?.[1];
const typed = (value) => ({ userEnteredValue: value === '' ? {} : { [{ string: 'stringValue', boolean: 'boolValue', number: 'numberValue' }[typeof value]]: value } });
const rowsIn = (list) => list.map((row) => ({ values: row.map(typed) }));

// All operations of one answer in one call. grids: what the last read said of the tabs.
function write(w, ops, grids) {
  if (ops[0].op === 'createSheet') {
    assert.equal(ops.length, 1);
    return w.connector.call('create_file', { title: ops[0].title, contentMimeType: 'application/vnd.google-apps.spreadsheet' });
  }
  const known = new Map(grids.map((g) => [g.title, g.sheetId]));
  let next = 7000 + known.size;
  const requests = ops.flatMap((op) => {
    const set = (tab, rowIndex, columnIndex, rows) => ({ updateCells: { start: { sheetId: known.get(tab), rowIndex, columnIndex }, rows: rowsIn(rows), fields: 'userEnteredValue' } });
    return {
      addTab: () => { known.set(op.tab, next += 1); return [{ addSheet: { properties: { title: op.tab, sheetId: next } } }]; },
      writeHeader: () => [set(op.tab, 0, 0, [op.header])],
      appendRows: () => [{ appendCells: { sheetId: known.get(op.tab), rows: rowsIn(op.rows), fields: 'userEnteredValue' } }],
      updateCells: () => op.cells.map((c) => set(c.tab, c.row - 1, c.column, [[c.value]])),
    }[op.op]();
  });
  return w.connector.call('update_spreadsheet', { spreadsheetId: ops[0].sheetId, requests });
}

// One session of setup. The address is given only once it was asked for.
function setup(w, person = PERSON, { ahead = {}, runId, onResult } = {}) {
  let id = runId;
  let known = {};
  let grids = [];
  let told = false;
  const { connectedAccount, ...rest } = person;
  const searchAll = (query) => ({
    query,
    pages: [{
      pageToken: null, nextPageToken: null,
      files: (JSON.parse(w.connector.call('search_files', { query })).files ?? []).map(({ id: file, title, owner, trashed }) => ({ id: file, title, owner, trashed })),
    }],
  });
  for (let i = 0; i < 300; i += 1) {
    const result = planSetup(JSON.parse(JSON.stringify({
      project: w.project, runId: id, capabilities: CAPABILITIES.filter((c) => c !== 'accountMetadata'), interpretsInput: false, name: 'Sam Example', resumeFile: w.resume,
      facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles', ...rest, ...(told && { connectedAccount }), ...known, ...ahead,
    })), w.env());
    id = result.runId;
    onResult?.(result);
    delete known.read;
    if (result.step === 'ask' && result.ask === 'account' && !told && connectedAccount) told = true;
    else if (['again', 'proof'].includes(result.need)) known = {};
    else if (result.need === 'found') known.found = { searches: { active: searchAll(result.queries.active), trashed: searchAll(result.queries.trashed) }, files: [] };
    else if (result.step === 'need' && result.read === 'metadata') known.file = w.file(result.sheetId);
    else if (result.step === 'need' && result.read === 'rows') {
      const said = w.read(result.sheetId);
      assert.ok(nameOf(said), said);
      known.read = nameOf(said);
      grids = JSON.parse(said.slice(said.indexOf('Tabs: ') + 6));
    } else if (result.step === 'do') {
      write(w, result.ops, grids);
      known = {};
    } else return result;
  }
  throw new Error('Setup did not settle.');
}

const rowsOf = (w, name, file = w.connector.files[0]) => file.tabs.find((tab) => tab.title === name)?.rows ?? [];
const storeOf = (w) => loadStore({ tabs: Object.fromEntries(TAB_NAMES.map((name) => [name, wholeTab(rowsOf(w, name))])) });
function finished(t, options) {
  const w = world(t, options);
  const result = setup(w);
  assert.equal(result.step, 'done', result.screen);
  [w.sheet] = w.connector.files;
  return w;
}

// ---- Setup ----

test('a guided setup makes one Sheet for the account the person named, and keeps no rows', (t) => {
  const w = world(t);
  const first = setup(w, { ...PERSON, connectedAccount: undefined });
  assert.deepEqual([first.step, first.ask], ['ask', 'account']);
  assert.match(first.screen, /connected to the same one/);
  assert.equal(w.connector.log.length, 0, 'nothing was asked of Drive yet');
  assert.equal(w.local('setup.json'), null);

  const done = setup(w);
  assert.equal(done.step, 'done', done.screen);
  assert.equal(w.connector.files.length, 1);
  const { profile, answers } = storeOf(w);
  assert.deepEqual([profile.setupComplete, profile.mailbox, profile.lock], [true, ME, undefined]);
  assert.equal(answers.find((a) => a.scope.field === 'citizenship').value, '=not a formula');
  assert.equal(w.local('binding.json').mailbox, ME);
  assert.deepEqual([w.local('setup.json'), w.local('accounts-shown.json'), w.kept(), existsSync(w.lockRoot) ? readdirSync(w.lockRoot) : []], [null, null, [], []]);
  assert.ok(w.connector.log.every(({ name }) => ['create_file', 'get_file_metadata', 'get_file_permissions', 'search_files', 'get_spreadsheet', 'update_spreadsheet'].includes(name)));

  // Later it asks nothing and writes nothing.
  const { writes } = w;
  w.session = 'session-2';
  assert.equal(setup(w, {}).step, 'done');
  assert.equal(w.writes, writes);
});

test('an address counts only after the question, whole, and never changes later', (t) => {
  const early = world(t);
  let first;
  assert.equal(setup(early, PERSON, { ahead: { connectedAccount: ME }, onResult: (r) => { first ??= r; } }).step, 'done');
  assert.equal(first.ask, 'account', 'one given ahead is asked for all the same');

  const w = world(t);
  assert.match(setup(w, { ...PERSON, connectedAccount: 'person' }).screen, /not a whole email address/);
  assert.equal(w.connector.files.length, 0);
  assert.equal(setup(w).step, 'done');
  const other = setup(w, {}, { ahead: { connectedAccount: OTHER } });
  assert.equal(other.step, 'blocked');
  assert.match(other.screen, /already uses another account/);
});

test('a Sheet made for another account than the one named gets nothing written', (t) => {
  const w = world(t, { address: OTHER });
  const result = setup(w);
  assert.equal(result.step, 'blocked');
  assert.match(result.screen, /connected to other\\?@example\\?\.test, not to person\\?@example\\?\.test/);
  assert.match(result.screen, new RegExp(`Delete the empty Sheet “Tapjob - Sam Example.*${w.local('setup.json').profileId.slice(0, 8)}`));
  assert.match(result.screen, /start setup over/);
  assert.deepEqual(w.connector.log.filter(({ name }) => /update_spreadsheet|get_spreadsheet/.test(name)), []);
  assert.equal(w.connector.files.length, 1);
  // Again it makes no second one.
  assert.equal(setup(w).step, 'blocked');
  assert.equal(w.connector.files.length, 1);
});

test('a new Sheet that is shared or in the trash gets nothing written', (t) => {
  for (const spoil of [
    (file) => file.permissions.push({ emailAddress: OTHER, id: '2', role: 'reader', type: 'user' }),
    (file) => { file.trashed = true; },
  ]) {
    const w = world(t);
    Object.assign(w, { stopAt: 1, landed: true });
    assert.throws(() => setup(w), Lost);
    spoil(w.connector.files[0]);
    w.tick(20);
    const result = setup(w, { ...PERSON, oldRunStopped: true });
    assert.notEqual(result.step, 'done');
    assert.equal(w.writes, 1, result.screen);
  }
});

test('Sheets in the trash are noticed and a new one is still made', (t) => {
  const w = world(t);
  for (const name of ['Tapjob - Old (11111111)', 'Tapjob - Older (22222222)']) w.connector.add(ME, name, { trashed: true });
  let result = setup(w);
  assert.equal(result.step, 'done', result.screen);
  assert.equal(w.connector.files.filter((f) => !f.trashed).length, 1);
  assert.ok(w.connector.log.filter(({ name }) => name === 'get_spreadsheet').every(({ input }) => input.spreadsheetId === 'claude-file-3'));

  // One that is not is offered, and not read before the person chose it.
  const other = world(t);
  other.connector.add(ME, 'Tapjob - Old (11111111)');
  result = setup(other);
  assert.equal(result.ask, 'existingSheet');
  assert.equal(other.connector.log.some(({ name }) => name === 'get_spreadsheet'), false);
});

test('setup goes on in a new session after a stop at any write, landed or not', (t) => {
  const whole = finished(t).writes;
  assert.ok(whole > 4);
  for (let stopAt = 1; stopAt <= whole; stopAt += 1) {
    for (const landed of [true, false]) {
      const w = world(t);
      Object.assign(w, { stopAt, landed });
      assert.throws(() => setup(w), Lost);
      w.session = 'session-2';
      w.tick(20);
      let result = setup(w, { ...PERSON, oldRunStopped: true });
      if (result.ask === 'sheetMissing') result = setup(w, { ...PERSON, oldRunStopped: true }, { ahead: { noSheetInDrive: true } });
      assert.equal(result.step, 'done', `${stopAt} ${landed}: ${result.screen}`);
      assert.equal(w.connector.files.length, 1);
      assert.equal(storeOf(w).profile.setupComplete, true);
      assert.deepEqual(w.kept(), []);
    }
  }
});

test('a second folder cannot write while the first one is setting up', (t) => {
  const w = world(t);
  w.stopAt = 5;
  assert.throws(() => setup(w), Lost);
  w.open('second');
  w.session = 'session-2';
  const { writes } = w;
  assert.notEqual(setup(w).step, 'done');
  const chosen = setup(w, PERSON, { ahead: { useExisting: w.connector.files[0].id } });
  assert.equal(chosen.step, 'blocked', chosen.screen);
  assert.equal(w.writes, writes);
});

// ---- The hook ----

test('the hook keeps only the bound Sheet’s whole read, and shows none of its rows', (t) => {
  const w = finished(t);
  const said = w.read(w.sheet.id);
  assert.match(said, /^Kept for the Tapjob script/);
  assert.doesNotMatch(said, /not a formula|Example Analyst|example\.test/);
  assert.equal(w.kept().length, 1);
  const kept = JSON.parse(readFileSync(join(w.project, '.tapjob', 'reads', w.kept()[0]), 'utf8'));
  assert.deepEqual([kept.session, kept.sheetId, kept.request.spreadsheetId, kept.at], [w.session, w.sheet.id, w.sheet.id, w.now()]);
  // The next one clears it away.
  w.read(w.sheet.id);
  assert.equal(w.kept().length, 1);

  const request = { spreadsheetId: w.sheet.id, ...ASKED };
  const answer = w.connector.call('get_spreadsheet', request);
  const left = (event) => assert.equal(w.hook(event), undefined);
  left(w.event(request, answer, { tool_name: 'mcp__claude_ai_Google_Sheets__get_values' }));
  left(w.event(request, answer, { tool_name: 'Bash' }));
  left(w.event(request, answer, { hook_event_name: 'PreToolUse' }));
  left(w.event({ ...request, spreadsheetId: 'another' }, answer));
  left(w.event({ spreadsheetId: w.sheet.id, fields: ['sheets.properties.title', 'sheets.properties.gridProperties.rowCount'] }, answer));
  left(null);
  assert.equal(w.kept().length, 1);
  w.open('not-set-up');
  left(w.event(request, answer));
});

test('a read asked for in another way is neither kept nor shown', (t) => {
  const w = finished(t);
  for (const over of [{ fields: READ_FIELDS.slice(1) }, { fields: [] }, { fields: undefined }, { includeGridData: false }, { ranges: ["'Jobs'!A1:Z1000"] }, { excludeTables: true }]) {
    const said = w.read(w.sheet.id, over);
    assert.match(said, /^Not kept, and its rows are not shown/, JSON.stringify(over));
    assert.doesNotMatch(said, /not a formula|example\.test/);
  }
  assert.deepEqual(w.kept(), []);
  for (const over of [{ ranges: [] }, { excludeTables: false }]) assert.ok(nameOf(w.read(w.sheet.id, over)), JSON.stringify(over));
});

test('an answer too long for Claude Code is taken from its file, which is deleted', (t) => {
  const w = finished(t);
  const folder = join(w.root, 'claude', w.session, 'tool-results');
  mkdirSync(folder, { recursive: true });
  const request = { spreadsheetId: w.sheet.id, ...ASKED };
  const saved = join(folder, 'mcp-claude_ai_Google_Sheets-get_spreadsheet-1.txt');
  const words = (path) => `Error: result (223,000 characters) exceeds maximum allowed tokens. Output has been saved to ${path}.\nFormat: JSON`;
  writeFileSync(saved, w.connector.call('get_spreadsheet', request));
  assert.ok(nameOf(w.hook(w.event(request, words(saved)))));
  assert.equal(existsSync(saved), false);
  // Also when it is of no use.
  writeFileSync(saved, '{"content":{"sheets":[]}}');
  assert.match(w.hook(w.event(request, words(saved))), /^Not kept/);
  assert.equal(existsSync(saved), false);
  // A file outside this session's folder is not touched.
  const elsewhere = join(w.root, 'tool-results');
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, 'mine.txt'), '{}');
  assert.match(w.hook(w.event(request, words(join(elsewhere, 'mine.txt')))), /^Not kept/);
  assert.equal(existsSync(join(elsewhere, 'mine.txt')), true);
  assert.match(w.hook(w.event(request, 'Error: timed out')), /^Not kept/);
});

test('only a read that reaches the last row of every tab counts', (t) => {
  const w = finished(t);
  const request = { spreadsheetId: w.sheet.id, ...ASKED };
  const answer = () => JSON.parse(w.connector.call('get_spreadsheet', request));
  const tabs = wholeAnswer(JSON.stringify(answer()));
  assert.deepEqual(tabs.map((tab) => tab.rows), w.sheet.tabs.map((tab) => tab.rowCount));
  const full = answer().content.sheets.findIndex((sheet) => sheet.data[0].rowData);
  const spoil = {
    'a block cut short': (s) => s.data[0].rowMetadata.pop(),
    'no row count': (s) => { delete s.properties.gridProperties; },
    'no rows counted': (s) => { delete s.data[0].rowMetadata; },
    'no data': (s) => { delete s.data; },
    'two blocks': (s) => s.data.push(s.data[0]),
    'not from the top': (s) => { s.data[0].startRow = 1; },
    'not from the left': (s) => { s.data[0].startColumn = 2; },
    'a value of no known kind': (s) => { s.data[0].rowData[0].values[0] = { effectiveValue: { listValue: [] } }; },
    'a value of the wrong type': (s) => { s.data[0].rowData[0].values[0] = { effectiveValue: { numberValue: 'NaN' } }; },
  };
  for (const [name, change] of Object.entries(spoil)) {
    const one = answer();
    change(one.content.sheets[full]);
    assert.equal(wholeAnswer(JSON.stringify(one)), null, name);
    assert.match(w.hook(w.event(request, JSON.stringify(one))), /^Not kept: a tab was not read to its last row/, name);
  }
  for (const text of ['{"content":', '{}', '{"content":{"sheets":[]}}']) assert.equal(wholeAnswer(text), null, text);
  // A chart on a sheet of its own has no rows, and a failed formula shows as its error.
  const odd = answer();
  odd.content.sheets.push({ properties: { title: 'Chart1', sheetId: 5 } });
  odd.content.sheets[0].data[0].rowData = [{ values: [{ effectiveValue: { errorValue: { type: 'REF' } } }, {}, { effectiveValue: { numberValue: 3 } }, { effectiveValue: { boolValue: true } }] }];
  const read = wholeAnswer(JSON.stringify(odd));
  assert.equal(read.length, w.sheet.tabs.length);
  assert.deepEqual(read[0].values, [['#REF!', '', 3, true]]);
});

test('the hook runs as a command and answers in the form Claude Code takes', (t) => {
  const w = finished(t);
  const request = { spreadsheetId: w.sheet.id, ...ASKED };
  const run = (event) => spawnSync(process.execPath, [fileURLToPath(new URL('../skills/shared/keep-read.mjs', import.meta.url))], { input: JSON.stringify(event), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: w.project } });
  const kept = run(w.event(request, w.connector.call('get_spreadsheet', request)));
  assert.equal(kept.status, 0, kept.stderr);
  const { hookSpecificOutput: out, ...rest } = JSON.parse(kept.stdout);
  assert.deepEqual([rest, out.hookEventName, Boolean(nameOf(out.updatedMCPToolOutput))], [{}, 'PostToolUse', true]);
  const other = run(w.event({ ...request, spreadsheetId: 'another' }, '{}'));
  assert.deepEqual([other.status, other.stdout], [0, '']);
});

test('every skill carries the hook, and only for that one tool', () => {
  for (const name of ['setup', 'find', 'apply', 'track', 'status']) {
    const [, head] = readFileSync(new URL(`../skills/tapjob-${name}/SKILL.md`, import.meta.url), 'utf8').replaceAll('\r', '').split('---\n');
    assert.deepEqual(head.trimEnd().split('\n').slice(2), [
      'hooks:', '  PostToolUse:', `    - matcher: "^${SHEETS_READ}$"`, '      hooks:', '        - type: command',
      '          command: node "${CLAUDE_PROJECT_DIR}/.claude/skills/shared/keep-read.mjs"',
    ], name);
  }
  const guide = readFileSync(new URL('../skills/shared/connected-tools-claude.md', import.meta.url), 'utf8');
  assert.ok(guide.includes(JSON.stringify(READ_FIELDS).replaceAll('","', '", "')), 'the guide asks for the very fields');
});

// ---- Taking a read ----

test('a read is used once, by its own session and run, and soon', (t) => {
  const w = finished(t);
  const take = (over = {}, env = {}) => takeRead({ root: w.project, file: w.file(w.sheet.id), accounts: [OTHER], sheetId: 'typed', ...over }, { ...w.env(), ...env });
  const refused = (result, words) => {
    assert.match(result.refusal.reason, words);
    assert.deepEqual([result.refusal.ok, result.refusal.missing, w.kept()], [false, ['read'], []]);
  };
  const read = nameOf(w.read(w.sheet.id));
  const { input } = take({ read });
  assert.deepEqual([input.accounts, input.sheetId, input.read], [[ME], w.sheet.id, undefined], 'neither is taken from the agent');
  assert.deepEqual(Object.keys(input.tabs).filter((name) => TAB_NAMES.includes(name)).sort(), [...TAB_NAMES].sort());
  assert.equal(loadStore({ tabs: input.tabs }).profile.mailbox, ME);
  refused(take({ read }), /used before/);
  refused(take({ read: '../../binding' }), /used before/);
  refused(take({ read: 7 }), /used before/);
  assert.ok(w.local('binding.json'));

  refused(take({ read: nameOf(w.read(w.sheet.id)) }, { session: 'session-2' }), /another run/);
  const late = nameOf(w.read(w.sheet.id));
  w.tick(11);
  refused(take({ read: late }), /more than 10 minutes/);
  const change = (edit) => {
    const name = nameOf(w.read(w.sheet.id));
    const path = join(w.project, '.tapjob', 'reads', `${name}.json`);
    const kept = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, edit(kept) ?? JSON.stringify(kept));
    return name;
  };
  refused(take({ read: change(() => '{"session":') }), /damaged/);
  refused(take({ read: change((k) => { k.sheetId = 'another'; }) }), /not one of the bound Sheet/);
  refused(take({ read: change((k) => { k.request.ranges = ['Jobs!A1:B2']; }) }), /not one of the bound Sheet/);
  refused(take({ read: change((k) => { k.run = 'run-1'; }) }), /another run/);
  refused(take({ read: change((k) => { k.answer = '{}'; }) }), /last row/);
});

test('typed rows are refused, and leftovers go with the next step', (t) => {
  const w = finished(t);
  const typedRows = takeRead({ root: w.project, tabs: { Profile: wholeTab([['key', 'value']]) } }, w.env());
  assert.match(typedRows.refusal.reason, /did not come from the Tapjob hook/);
  assert.equal(typedRows.refusal.missing, undefined);
  // In Codex the same input goes through as it is.
  const given = { root: w.project, tabs: { Profile: 1 }, accounts: [ME] };
  assert.equal(takeRead(given, { now: w.now() }).input, given);

  w.read(w.sheet.id);
  const [left] = w.kept();
  const old = new Date(w.time - 20 * 60000);
  utimesSync(join(w.project, '.tapjob', 'reads', left), old, old);
  w.session = 'session-2';
  takeRead({ root: w.project }, w.env());
  assert.deepEqual(w.kept(), []);
});

test('a tab that is gone is for the person, not for another read', (t) => {
  const w = finished(t);
  w.sheet.tabs = w.sheet.tabs.filter((tab) => tab.title !== 'Replies');
  const { refusal } = takeRead({ root: w.project, read: nameOf(w.read(w.sheet.id)) }, w.env());
  assert.match(refusal.reason, /no tab named Replies/);
  assert.equal(refusal.missing, undefined);
});

test('what is missing is named as Claude has it', () => {
  const told = forClaude({ ok: false, reason: 'x', missing: ['accounts', 'file', 'tabs.Jobs', 'sheetId'] }, {});
  assert.deepEqual(told.missing, ['file', 'read']);
  assert.match(told.reason, /get_file_metadata.*includeRichMetadata.*get_spreadsheet/s);
  const partly = forClaude({ ok: false, reason: 'x', missing: ['file.shared', 'file.searches'] }, { file: { id: 'x' } });
  assert.deepEqual(partly.missing, ['file.visibility', 'file.trashed']);
  const done = { ok: true };
  assert.equal(forClaude(done, {}), done);
});

// ---- The other skills ----

test('visibility stands for sharing only when it says private', (t) => {
  const w = finished(t);
  const file = w.file(w.sheet.id);
  assert.deepEqual([fileLacks(file), access(file).owner], [[], ME]);
  const { visibility, ...unknown } = file;
  assert.notDeepEqual(fileLacks(unknown), [], visibility);
  w.time = Date.now();
  const status = (over) => statusScreen({ view: 'summary', root: w.project, file: { ...file, ...over }, read: nameOf(w.read(w.sheet.id)) }, { session: w.session });
  assert.ok(!status({}).blocked, status({}).text);
  assert.match(status({ visibility: 'ANYONE_WITH_LINK' }).text, /shared/i);
  assert.match(status({ trashed: true }).text, /trash/i);
  assert.match(status({ owner: OTHER, permissions: [{ type: 'user', role: 'owner', emailAddress: OTHER }] }).text, /account/i);
});

test('status takes binding and rows from the project, and says when the hook is not running', (t) => {
  const w = finished(t);
  w.time = Date.now();
  const input = { view: 'summary', root: w.project, file: w.file(w.sheet.id) };
  const shown = statusScreen({ ...input, read: nameOf(w.read(w.sheet.id)) }, { session: w.session });
  assert.ok(!shown.blocked, shown.text);
  const lacking = statusScreen(input, { session: w.session });
  assert.deepEqual(lacking.missing, ['read']);
  assert.match(lacking.text, /hook is not running/);
  assert.match(statusScreen({ ...input, tabs: { Profile: wholeTab([['key', 'value']]) } }, { session: w.session }).text, /did not come from the Tapjob hook/);
  w.open('fresh');
  assert.match(statusScreen({ view: 'summary', root: w.project }, { session: w.session }).text, /not set up on this machine/);
});

test('every mail search names the mailbox', (t) => {
  const w = finished(t);
  const env = { session: w.session, lockRoot: w.lockRoot };
  const found = find('searches', { root: w.project, employers: [{ employer: 'Example Widgets' }], from: '2026-12-01' }, env);
  assert.equal(found.alerts, `deliveredto:${ME} from:(linkedin.com OR indeed.com)`);
  assert.deepEqual(found.mailbox, [`deliveredto:${ME} newer_than:30d`, `deliveredto:${ME}`]);
  const employers = [{ employer: 'Example Widgets', url: 'https://careers.widgets.example/jobs/1' }];
  const asked = { employers, from: '2026-12-01', root: w.project };
  const after = ' after:1795996800';
  assert.deepEqual(find('searches', asked, env).history, [
    `deliveredto:${ME} ("Example Widgets" OR from:widgets.example)${after}`,
    `in:sent from:${ME} ("Example Widgets" OR to:widgets.example)${after}`,
  ]);
  assert.deepEqual(find('searches', asked).history, [`("Example Widgets" OR from:widgets.example OR to:widgets.example)${after}`], 'Codex makes one of both');
  assert.equal(inMailbox('from:x.test', ME, undefined), 'from:x.test', 'Codex names the link instead');
  w.time = Date.now();
  const checked = find('check', { file: w.file(w.sheet.id), read: nameOf(w.read(w.sheet.id)) }, { ...env, project: w.project });
  assert.equal(checked.ok, true, JSON.stringify(checked));
});

test('a search for jobs counts mail that was not found only in a mailbox shown to be theirs', (t) => {
  const w = finished(t);
  // The hook and the lock on this machine go by the real clock.
  w.time = Date.now();
  let later = 0;
  const now = () => new Date(w.time + later * 60000).toISOString();
  const step = (name, more = {}) => {
    const result = find(name, { root: w.project, now: now(), file: w.file(w.sheet.id), read: nameOf(w.read(w.sheet.id)), ...more }, { ...w.env(), project: w.project });
    for (const { tab, row, column, value } of result.writes?.updates ?? []) rowsOf(w, tab)[row - 1][column] = value;
    for (const { tab, rows } of result.writes?.appends ?? []) rowsOf(w, tab).push(...rows);
    return result;
  };
  const queries = [`deliveredto:${ME} newer_than:30d`, `deliveredto:${ME}`];
  const lock = () => {
    const { ok, runId, reason } = step('lock');
    assert.equal(ok, true, reason);
    return runId;
  };
  const asks = () => find('searches', { root: w.project, now: now(), employers: [], from: null }, w.env()).mailbox;
  const plan = (runId, more) => step('plan', {
    runId, width: 'everything', sources: ['alerts'], candidates: [],
    history: { answered: true, noPriorHistory: true, mail: { checked: true, complete: true } }, ...more,
  });
  const alerts = [{ source: 'alerts', pass: 1, query: `deliveredto:${ME} from:(linkedin.com OR indeed.com)`, searchedAt: now(), complete: true, exhausted: 'alertMail', gaps: [] }];
  const gaps = () => storeOf(w).profile.historyCoverage.gaps;
  const coverageOf = (runId) => storeOf(w).profile[`coverage/${runId}/alerts/1`];

  const first = lock();
  assert.deepEqual(asks(), queries);
  assert.deepEqual(plan(first).missing, ['mailbox']);
  assert.deepEqual(plan(first, { history: undefined, passes: alerts }).missing, ['mailbox']);
  // Another mailbox, or an empty one.
  const unproven = plan(first, { passes: alerts, mailbox: { query: queries[1], found: false } });
  assert.equal(unproven.ok, true, unproven.reason);
  assert.equal(asks(), undefined);
  assert.deepEqual(gaps(), ['Sent mail and receipts not fully checked']);
  assert.deepEqual([coverageOf(first).complete, coverageOf(first).exhausted, coverageOf(first).gaps.length], [false, undefined, 1]);
  // Their word closes what the search could not.
  assert.equal(plan(first, { history: { answered: true, noPriorHistory: true, mail: { checked: true, complete: true, noMail: 'I never applied anywhere.' } } }).ok, true);
  assert.deepEqual(gaps(), []);

  // It was shown to be theirs.
  const shown = plan(first, { passes: alerts, mailbox: { query: queries[0], found: true } });
  assert.equal(shown.ok, true, shown.reason);
  assert.deepEqual([gaps(), coverageOf(first).complete, coverageOf(first).exhausted], [[], true, 'alertMail']);
  assert.equal(asks(), undefined);
  assert.equal(plan(first).ok, true, 'once');
  // A refused step has it shown again.
  assert.equal(plan(first, { width: 'wrong' }).ok, false);
  assert.deepEqual(asks(), queries);
  assert.equal(plan(first, { mailbox: { query: queries[0], found: true } }).ok, true);
  later = 10;
  assert.equal(plan(first).ok, true);
  later = 15;
  assert.deepEqual(asks(), queries);
  assert.deepEqual(plan(first).missing, ['mailbox']);

  assert.equal(step('unlock', { runId: first }).ok, true);
  const second = lock();
  assert.deepEqual(asks(), queries);
  assert.deepEqual(plan(second).missing, ['mailbox']);
});

test('application email is off, whatever a mail check recorded', (t) => {
  const w = world(t);
  const mail = { checkVersion: 1, check: 'tapjob-skills/8b', result: 'passed', checkedAt: w.now(), account: ME, deviceId: 'd', path: 'p' };
  writeFileSync(join(w.project, '.tapjob', 'mail-check.json'), JSON.stringify(mail));
  assert.equal(checkMailReady(w.project, { account: ME, deviceId: 'd', path: 'p' }).ok, true);
  assert.match(checkMailReady(w.project, { account: ME, deviceId: 'd', path: 'p', session: w.session }).reason, /off in Claude Code/);
});

test('a run goes from start to stopped with one kept read for each step', (t) => {
  const w = world(t);
  const home = join(w.root, 'home');
  w.lockRoot = join(home, '.tapjob', 'locks');
  mkdirSync(w.lockRoot, { recursive: true });
  assert.equal(setup(w).step, 'done');
  w.time = Date.now();
  const [sheet] = w.connector.files;
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: w.session };
  const step = (name, more = {}) => {
    const input = { step: name, root: w.project, read: nameOf(w.read(sheet.id)), ...more };
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('../skills/tapjob-track/scripts/track.mjs', import.meta.url))], { input: JSON.stringify(input), encoding: 'utf8', env });
    const answer = JSON.parse(run.stdout);
    for (const { tab, row, column, value } of answer.updates ?? []) {
      const { sheetId } = sheet.tabs.find((one) => one.title === tab);
      w.connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: [{ updateCells: { start: { sheetId, rowIndex: row - 1, columnIndex: column }, rows: rowsIn([[value]]), fields: 'userEnteredValue' } }] });
    }
    for (const { tab, values } of answer.appends ?? []) {
      w.connector.call('update_spreadsheet', { spreadsheetId: sheet.id, requests: [{ appendCells: { sheetId: sheet.tabs.find((one) => one.title === tab).sheetId, rows: rowsIn([values]), fields: 'userEnteredValue' } }] });
    }
    return answer;
  };
  assert.deepEqual(step('start').missing, ['file'], 'no address is asked for');
  assert.deepEqual(step('start', { file: w.file(sheet.id), read: undefined }).missing, ['read']);
  const started = step('start', { file: w.file(sheet.id) });
  assert.equal(started.ok, true, started.reason);
  const { runId } = started;
  assert.equal(storeOf(w).profile.lock.run, runId);
  assert.equal(step('heartbeat', { runId }).ok, true);
  const found = step('searches', { runId });
  assert.deepEqual([found.ok, found.queries], [true, []]);
  assert.equal(step('stop', { runId }).ok, true);
  assert.equal(step('stopped', { runId }).ok, true);
  assert.deepEqual([storeOf(w).profile.lock, readdirSync(w.lockRoot), w.kept()], [undefined, [], []]);
});
