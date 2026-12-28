// Tapjob in Claude Code, against an offline copy of Claude's connectors: no account
// is shown, and the rows of the Sheet go to the scripts through a hook. The agent
// below does only what ../skills/shared/connected-tools-claude.md says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs, { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planSetup, CAPABILITIES, CHECK_TAB } from '../skills/tapjob-setup/scripts/setup.mjs';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import { fillRead, forClaude, keepRead, READ_FIELDS, SHEETS_READ, takeRead, wholeAnswer } from '../skills/shared/lib/claude-reads.mjs';
import { askFile, endWrite, FILE_READS, fillWrite, giveBack, keepFile, keepSave, lastSave, requestsFor, SAVE_AGAIN_REQUEST, SAVE_REQUEST, SHEETS_WRITE, takeFile } from '../skills/shared/lib/claude-saves.mjs';
import { landed, partsOf } from '../skills/shared/lib/landed.mjs';
import { acquireLocalLock, localLockHolder, releaseLocalLock } from '../skills/shared/lib/local-lock.mjs';
import { encodeRecord } from '../skills/shared/lib/table.mjs';
import { access, fileLacks } from '../skills/shared/lib/sheet-file.mjs';
import { inMailbox } from '../skills/shared/lib/mail-search.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { ALL_TAB_NAMES, TAB_NAMES, TABS } from '../skills/shared/lib/schema.mjs';
import { formatHistoryRows } from '../skills/shared/lib/history-events.mjs';
import { createClaudeConnector } from '../skills/shared/practice/connector.mjs';
import { pageOf } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { ids, records, sheetValues, wholeTab } from '../skills/shared/fixtures/records.mjs';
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
  permissions: { standardConsent: permission, emailVerification: permission, coverLetter: permission },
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
    kept: () => (existsSync(join(w.project, '.tapjob', 'reads')) ? readdirSync(join(w.project, '.tapjob', 'reads')).filter((name) => name.endsWith('.json')) : []),
    // The hook, as Claude Code calls it after a tool.
    event: (tool_input, tool_response, over = {}) => ({
      session_id: w.session, transcript_path: join(root, 'claude', `${w.session}.jsonl`), cwd: w.project, hook_event_name: 'PostToolUse',
      tool_name: SHEETS_READ, tool_input, tool_response, tool_use_id: `toolu_${w.calls += 1}`, ...over,
    }),
    hook: (event) => keepRead(event, { project: w.project, now: w.now(), lockRoot: w.lockRoot })?.hookSpecificOutput.updatedMCPToolOutput,
    // What the agent sees of one read.
    read(spreadsheetId, over = {}) {
      const request = { spreadsheetId, ...ASKED, ...over };
      const event = w.event(request);
      w.before(event);
      const answer = w.connector.call('get_spreadsheet', request);
      return w.hook({ ...event, tool_response: answer }) ?? answer;
    },
    hooks: () => ({ project: w.project, now: w.now(), lockRoot: w.lockRoot }),
    // What the hook does before a read, with the call as it was made.
    before: (event) => fillRead({ ...event, hook_event_name: 'PreToolUse' }, w.hooks()),
    // One write that asks for the last save: lets it go, makes it, says it is over.
    save(spreadsheetId, { again = false, lost, ended = true, says } = {}) {
      const event = { ...w.event({ spreadsheetId, requests: [again ? SAVE_AGAIN_REQUEST : SAVE_REQUEST] }), hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE };
      const said = fillWrite(event, w.hooks()).hookSpecificOutput;
      if (!said.updatedInput) return said.permissionDecisionReason;
      const made = lost ? undefined : w.connector.call('update_spreadsheet', said.updatedInput);
      if (ended) endWrite({ ...event, ...(lost ? { hook_event_name: 'PostToolUseFailure', error: lost } : { hook_event_name: 'PostToolUse', tool_response: made }) }, w.hooks());
      if (says) endWrite({ ...event, hook_event_name: 'PostToolUse', tool_response: says }, w.hooks());
      return 'sent';
    },
    // One look at the file: what each of the two calls answers. An Error is a failed one.
    drive(id, answers = {}) {
      for (const tool of FILE_READS) {
        const event = { ...w.event({ fileId: id }), tool_name: tool };
        askFile({ ...event, hook_event_name: 'PreToolUse' }, w.hooks());
        const answer = answers[tool] ?? w.connector.call(tool.replace(/^.*__/, ''), { fileId: id, includeRichMetadata: true });
        keepFile({ ...event, ...(answer instanceof Error ? { hook_event_name: 'PostToolUseFailure', error: answer.message } : { tool_response: answer }) }, w.hooks());
      }
    },
    // The hook before a write that asks for what the last step wants saved.
    fill: (spreadsheetId, over = {}) => fillWrite({ ...w.event({ spreadsheetId, requests: [SAVE_REQUEST] }), hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE, ...over }, { project: w.project, now: w.now(), lockRoot: w.lockRoot })?.hookSpecificOutput,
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

const nameOf = (told) => /^Kept.* Its name is "([\w-]+)"/.exec(told)?.[1];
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
      project: w.project, runId: id, capabilities: CAPABILITIES.filter((c) => c !== 'accountMetadata'), interpretsInput: false, name: 'Sam Example', resumeFile: w.resume, resumeName: 'resume.pdf',
      facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles', ...rest, ...(told && { connectedAccount }), ...known, ...ahead,
    })), w.env());
    id = result.runId;
    onResult?.(result);
    delete known.read;
    if (result.step === 'ask' && result.ask === 'account' && !told && connectedAccount) told = true;
    else if (['again', 'proof'].includes(result.need)) known = {};
    else if (result.need === 'found') known.found = { searches: { active: searchAll(result.queries.active), trashed: searchAll(result.queries.trashed) }, files: [] };
    else if (result.step === 'need' && ['both', 'rows'].includes(result.read)) {
      // It sends again what the answer says, as it was, and nothing else.
      known = Object.fromEntries(result.resend.map((name) => [name, known[name]]));
      if (result.read === 'both') known.file = w.file(result.sheetId);
      const said = w.read(result.sheetId);
      assert.ok(nameOf(said), said);
      known.read = nameOf(said);
      grids = w.connector.files.find((file) => file.id === result.sheetId).tabs;
    } else if (result.step === 'do') {
      write(w, result.ops, grids);
      known = {};
    } else return result;
  }
  throw new Error('Setup did not settle.');
}

const rowsOf = (w, name, file = w.connector.files[0]) => file.tabs.find((tab) => tab.title === name)?.rows ?? [];
const storeOf = (w) => loadStore({ tabs: Object.fromEntries(ALL_TAB_NAMES.map((name) => [name, wholeTab(rowsOf(w, name))])) });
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

test('setup asks for the file and its rows at once, and says what to send again', (t) => {
  const w = world(t);
  const needs = [];
  const searched = [];
  const done = setup(w, PERSON, { onResult: (result) => {
    if (result.step !== 'need') return;
    needs.push(`${result.need} ${result.read ?? ''}`.trim());
    if (result.need === 'found') searched.push(w.connector.files.length);
    // Searches made for this very answer are never old ones.
    assert.deepEqual(result.resend, { found: undefined, 'candidate both': ['found'], 'sheet both': [], 'sheet rows': ['file'] }[needs.at(-1)], needs.at(-1));
    // Before Setup creates the new v2 Sheet's structure (`setup-v2.json` absent), Setup asks for exact TAB_NAMES + CHECK_TAB;
    // once Setup is creating the new v2 Sheet (`setup-v2.json` present), it asks for exact ALL_TAB_NAMES + CHECK_TAB.
    if (result.read) {
      const expectedTabs = w.local('setup-v2.json') ? [...ALL_TAB_NAMES, CHECK_TAB] : [...TAB_NAMES, CHECK_TAB];
      assert.deepEqual([result.tabs, typeof result.sheetId], [expectedTabs, 'string']);
    }
  } });
  assert.equal(done.step, 'done', done.screen);
  assert.ok(!needs.some((one) => /metadata/.test(one)), needs.join());
  assert.deepEqual(needs.slice(0, 5), ['found', 'found', 'found', 'candidate both', 'sheet both']);
  assert.deepEqual(searched, [0, 0, 1], 'twice before the Sheet is made, and once after');
});

test('a file that is not theirs alone stops setup though its rows came with it', (t) => {
  const w = world(t);
  const answer = setup(w, PERSON, { onResult: (result) => {
    if (result.need === 'candidate') w.connector.files[0].permissions.push({ emailAddress: 'other@example.test', id: '2', role: 'writer', type: 'user' });
  } });
  assert.equal(answer.step, 'blocked', answer.screen);
  assert.equal(w.local('binding.json'), null);
  assert.deepEqual(w.kept(), []);
});

test('application email is not offered in Claude Code, and a permission for it from elsewhere stays', (t) => {
  const w = world(t);
  const asked = setup(w, { ...PERSON, permissions: undefined });
  assert.equal(asked.ask, 'permissions');
  assert.doesNotMatch(asked.screen, /Email applications/);
  assert.match(asked.screen, /Email verification[^]*Cover letters/);
  // Not even when it is sent all the same: nobody was shown it.
  const all = setup(w, { permissions: { ...PERSON.permissions, emailApplication: permission }, alerts: PERSON.alerts });
  assert.equal(all.step, 'done', all.screen);
  assert.doesNotMatch(all.screen, /Email applications/);
  assert.equal(storeOf(w).profile['permission/emailApplication'], undefined);

  // Saved on another host, it stays as it is and is shown with what it is worth here.
  const save = (value) => {
    const rows = rowsOf(w, 'Profile', w.connector.files[0]);
    const at = rows.findIndex(([key]) => key === 'permission/emailApplication');
    const like = rows.find(([key]) => key === 'permission/coverLetter');
    const row = like.with(0, 'permission/emailApplication').with(1, JSON.stringify({ ...JSON.parse(like[1]), ...value }));
    if (at < 0) rows.push(row); else rows[at] = row;
    return row[1];
  };
  const was = save({ enabled: true });
  const later = setup(w, {});
  assert.match(later.screen, /Permissions on · .*Email applications \(no effect in Claude Code\)/);
  assert.equal(rowsOf(w, 'Profile', w.connector.files[0]).find(([key]) => key === 'permission/emailApplication')[1], was);
  // They can still turn it off.
  assert.equal(setup(w, { permissions: { emailApplication: { ...permission, enabled: false } } }).step, 'done');
  assert.equal(storeOf(w).profile['permission/emailApplication'].enabled, false);
  assert.doesNotMatch(setup(w, {}).screen, /Email applications/);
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

test('a Sheet of a thousand rows is taken from its file in both forms Claude Code may give it', (t) => {
  const w = finished(t);
  const folder = join(w.root, 'claude', w.session, 'tool-results');
  mkdirSync(folder, { recursive: true });
  const request = { spreadsheetId: w.sheet.id, ...ASKED };
  const jobs = w.sheet.tabs.find((tab) => tab.title === 'Jobs');
  jobs.rowCount = 1001;
  const at = (name) => jobs.rows[0].indexOf(name);
  for (let i = 1; i <= 1000; i += 1) {
    const row = jobs.rows[0].map(() => '');
    row[at('title')] = `Example Role ${i}`;
    jobs.rows.push(row);
  }
  const answer = w.connector.call('get_spreadsheet', request);
  assert.ok(answer.length > 100000);
  const blocks = [{ type: 'text', text: answer }];
  const halves = [{ type: 'text', text: answer.slice(0, 5000) }, { type: 'text', text: answer.slice(5000) }];
  for (const [name, form] of Object.entries({ plain: answer, blocks: JSON.stringify(blocks), spaced: JSON.stringify(blocks, null, 2), halves: JSON.stringify(halves), wrapped: JSON.stringify({ content: blocks }) })) {
    const saved = join(folder, 'mcp-1.txt');
    writeFileSync(saved, form);
    const told = w.hook(w.event(request, `Error: result (223KB/50KB) is too long. Output has been saved to ${saved}.\nFormat: JSON`));
    assert.ok(nameOf(told), `${name}: ${told.slice(0, 90)}`);
    assert.doesNotMatch(told, /Example Role/);
    assert.equal(existsSync(saved), false);
    const { input } = takeRead({ root: w.project, read: nameOf(told) }, w.env(), { project: w.project });
    const { values } = input.tabs.Jobs.pages[0];
    assert.deepEqual([values.length, values[1000][at('title')]], [1001, 'Example Role 1000'], name);
    // The same not saved to a file.
    assert.ok(nameOf(w.hook(w.event(request, form))), name);
  }
  assert.ok(nameOf(w.hook(w.event(request, blocks))));
  for (const odd of ['[]', '[{"type":"image"}]', '["x"]', '[null]', '[{"type":"text","text":7}]']) assert.match(w.hook(w.event(request, odd)), /^Not kept/, odd);
});

const LINK = process.platform === 'win32' ? 'junction' : 'dir';
// Everything under a folder, with what the files hold.
const everything = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true })
  .map((one) => [join(one.parentPath, one.name), one.isFile() ? readFileSync(join(one.parentPath, one.name), 'utf8') : 'folder']).sort();

test('a link in place of the folder for reads is never followed', (t) => {
  for (const part of ['.tapjob', join('.tapjob', 'reads')]) {
    const w = finished(t);
    const read = nameOf(w.read(w.sheet.id));
    const outside = join(w.root, 'outside');
    renameSync(join(w.project, part), outside);
    symlinkSync(outside, join(w.project, part), LINK);
    const old = new Date(w.time - 7200000);
    mkdirSync(join(outside, 'folder'));
    for (const name of ['precious.txt', join('folder', 'nested.txt')]) writeFileSync(join(outside, name), 'keep');
    for (const name of readdirSync(outside)) utimesSync(join(outside, name), old, old);
    const before = everything(outside);
    const told = w.read(w.sheet.id);
    assert.match(told, /^Not kept.*link/, part);
    assert.doesNotMatch(told, /not a formula|example\.test/);
    for (const input of [{ read }, {}]) {
      const { refusal } = takeRead({ root: w.project, ...input }, w.env(), { project: w.project });
      assert.match(refusal.reason, /link/, part);
      assert.equal(refusal.missing, undefined, 'another read would not help');
    }
    assert.match(w.fill(w.sheet.id).permissionDecisionReason, /^Nothing was written.*link/s, part);
    assert.match(find('check', { root: w.project, read, file: w.file(w.sheet.id) }, { ...w.env(), project: w.project }).reason, /link/);
    assert.deepEqual(everything(outside), before, part);
  }
});

test('only plain files with a name of the hook’s own are cleared away', (t) => {
  const w = finished(t);
  const folder = join(w.project, '.tapjob', 'reads');
  const mine = nameOf(w.read(w.sheet.id));
  const outside = join(w.root, 'outside');
  mkdirSync(join(outside, 'folder'), { recursive: true });
  writeFileSync(join(outside, 'precious.txt'), 'keep');
  const other = 'a'.repeat(12);
  mkdirSync(join(folder, `${other}-toolu_1.json`));
  writeFileSync(join(folder, `${other}-toolu_1.json`, 'x.txt'), 'keep');
  symlinkSync(outside, join(folder, `${other}-toolu_2.json`), LINK);
  writeFileSync(join(folder, 'notes.txt'), 'keep');
  writeFileSync(join(folder, `${mine.slice(0, 13)}.txt`), 'keep');
  writeFileSync(join(folder, `${other}-toolu_3.json`), 'old read');
  const old = new Date(w.time - 7200000);
  for (const name of ['notes.txt', `${other}-toolu_1.json`, `${other}-toolu_3.json`]) utimesSync(join(folder, name), old, old);
  assert.ok(nameOf(w.read(w.sheet.id)));
  const left = readdirSync(folder);
  assert.ok(['notes.txt', `${mine.slice(0, 13)}.txt`, `${other}-toolu_1.json`, `${other}-toolu_2.json`].every((name) => left.includes(name)), left.join());
  assert.ok(![`${mine}.json`, `${other}-toolu_3.json`].some((name) => left.includes(name)));
  assert.equal(readFileSync(join(folder, `${other}-toolu_1.json`, 'x.txt'), 'utf8'), 'keep');
  assert.equal(readFileSync(join(outside, 'precious.txt'), 'utf8'), 'keep');
  // Nor is one of them taken as a read.
  for (const read of [`${other}-toolu_1`, `${other}-toolu_2`, 'notes']) assert.deepEqual(takeRead({ root: w.project, read }, w.env(), { project: w.project }).refusal.missing, ['read'], read);
  assert.equal(readFileSync(join(outside, 'precious.txt'), 'utf8'), 'keep');
});

test('Claude’s own file is taken and deleted only as a plain one of this session', (t) => {
  const w = finished(t);
  const claude = join(w.root, 'claude');
  const mine = join(claude, w.session, 'tool-results');
  const theirs = join(claude, 'session-2', 'tool-results');
  const outside = join(w.root, 'outside');
  for (const folder of [mine, theirs, outside]) mkdirSync(folder, { recursive: true });
  const request = { spreadsheetId: w.sheet.id, ...ASKED };
  const answer = w.connector.call('get_spreadsheet', request);
  const told = (path, over) => w.hook(w.event(request, `Error: too long. Output has been saved to ${path}.\nFormat: JSON`, over));
  const left = (path, over) => {
    const said = told(path, over);
    assert.match(said, /^Not kept/, path);
    assert.doesNotMatch(said, /not a formula/);
    assert.equal(readFileSync(path, 'utf8'), answer, path);
  };
  writeFileSync(join(theirs, 'one.json'), answer);
  left(join(theirs, 'one.json'));
  // The path of another session, though this one has a file of that name too.
  writeFileSync(join(mine, 'one.json'), answer);
  left(join(theirs, 'one.json'));
  assert.equal(existsSync(join(mine, 'one.json')), true);
  left(join(mine, 'one.json'), { session_id: '../claude/session-1' });
  left(join(mine, 'one.json'), { transcript_path: undefined });
  // Through a link from elsewhere.
  symlinkSync(mine, join(outside, 'tool-results'), LINK);
  left(join(outside, 'tool-results', 'one.json'));
  // A second name of a file somewhere else.
  writeFileSync(join(outside, 'two.json'), answer);
  linkSync(join(outside, 'two.json'), join(mine, 'two.json'));
  left(join(mine, 'two.json'));
  // A folder with the name of a file.
  mkdirSync(join(mine, 'folder.json'));
  assert.match(told(join(mine, 'folder.json')), /^Not kept/);
  assert.equal(existsSync(join(mine, 'folder.json')), true);
  assert.ok(nameOf(told(join(mine, 'one.json'))));
  assert.equal(existsSync(join(mine, 'one.json')), false);
  // The session's folder itself is a link.
  rmSync(join(outside, 'tool-results'));
  renameSync(mine, join(outside, 'tool-results'));
  symlinkSync(join(outside, 'tool-results'), mine, LINK);
  writeFileSync(join(outside, 'tool-results', 'three.json'), answer);
  left(join(mine, 'three.json'));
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
    'values that are no list': (s) => { s.data[0].rowData[0] = { values: { a: 1 } }; },
    'a row that is no row': (s) => { s.data[0].rowData[0] = 'x'; },
    'rows that are no list': (s) => { s.data[0].rowData = {}; },
    'a cell of another form': (s) => { s.data[0].rowData[0].values[0] = { effectiveValue: 5 }; },
    'a value of no known kind': (s) => { s.data[0].rowData[0].values[0] = { effectiveValue: { listValue: [] } }; },
    'a value of the wrong type': (s) => { s.data[0].rowData[0].values[0] = { effectiveValue: { numberValue: 'NaN' } }; },
  };
  for (const [name, change] of Object.entries(spoil)) {
    const one = answer();
    change(one.content.sheets[full]);
    assert.equal(wholeAnswer(JSON.stringify(one)), null, name);
    assert.match(w.hook(w.event(request, JSON.stringify(one))), /^Not kept: a tab was not read to its last row/, name);
  }
  for (const text of ['{"content":', '{}', 'null', '[]', '{"content":{"sheets":[]}}', '{"content":{"sheets":[null]}}', '{"sheets":[{"properties":{"title":"Chart1","sheetId":5}}]}']) assert.equal(wholeAnswer(text), null, text);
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
  // What it cannot make sense of may hold rows, so it is not shown.
  for (const input of ['', 'null', '{', '[]', '7']) {
    const odd = spawnSync(process.execPath, [fileURLToPath(new URL('../skills/shared/keep-read.mjs', import.meta.url))], { input, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: '' } });
    assert.deepEqual([odd.status, odd.stderr], [0, ''], input);
    assert.match(JSON.parse(odd.stdout).hookSpecificOutput.updatedMCPToolOutput, /^Not kept/, input);
  }
});

// ---- Several skills in one session ----

// Each skill registers the hook, and Claude Code starts it once for each one loaded, at
// the same moment for the same call. ROUNDS=100 repeats the races as often.
const ROUNDS = Number(process.env.ROUNDS ?? 4);
const HOOK = fileURLToPath(new URL('../skills/shared/keep-read.mjs', import.meta.url));
const SECRET = 'SECRETROW';
const together = (w, events) => Promise.all(events.map((event) => new Promise((done, fail) => {
  const child = spawn(process.execPath, [HOOK], { env: { ...process.env, ...(w.home && { HOME: w.home, USERPROFILE: w.home }), CLAUDE_PROJECT_DIR: w.project }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (data) => { out += data; });
  child.on('error', fail);
  child.on('close', (code) => done({ code, out, said: out && JSON.parse(out).hookSpecificOutput.updatedMCPToolOutput }));
  child.stdin.end(JSON.stringify(event));
})));
const secretSheet = (t) => {
  const w = finished(t);
  w.time = Date.now();
  rowsOf(w, 'Profile').push([SECRET, SECRET, SECRET]);
  w.request = { spreadsheetId: w.sheet.id, ...ASKED };
  w.answer = w.connector.call('get_spreadsheet', w.request);
  w.taken = (name) => takeRead({ root: w.project, read: name }, { ...w.env(), now: new Date().toISOString() }, { project: w.project, partial: true });
  // As Claude Code passes on an answer too long for it.
  w.long = () => {
    const folder = join(w.root, 'claude', w.session, 'tool-results');
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `call-${w.calls}.txt`);
    writeFileSync(file, w.answer);
    return { file, text: `Error: result exceeds maximum allowed tokens. Output has been saved to ${file}.` };
  };
  return w;
};

for (const count of [2, 3, 5]) {
  test(`${count} skills in one session keep each read once and say the same`, async (t) => {
    const w = secretSheet(t);
    for (let round = 0; round < ROUNDS; round += 1) {
      const long = round % 2 ? w.long() : null;
      const event = w.event(w.request, long?.text ?? w.answer);
      const answers = await together(w, Array(count).fill(event));
      const at = `round ${round}: ${answers.map((one) => one.said).join(' | ')}`;
      assert.deepEqual([...new Set(answers.map((one) => one.code))], [0], at);
      assert.equal(new Set(answers.map((one) => one.said)).size, 1, at);
      const name = nameOf(answers[0].said);
      assert.ok(name, at);
      assert.doesNotMatch(at, new RegExp(SECRET));
      assert.deepEqual(w.kept(), [`${name}.json`], at);
      assert.equal(long ? existsSync(long.file) : false, false, at);
      // One of them comes late, while and after a script takes the read.
      const late = together(w, [event]);
      const { input, refusal } = w.taken(name);
      assert.equal(refusal, undefined, `${at} ${refusal?.reason}`);
      assert.ok(input.tabs.Profile.pages[0].values.some((row) => row[0] === SECRET));
      assert.equal((await late)[0].said, answers[0].said, at);
      assert.deepEqual(w.kept(), [], at);
      assert.match(w.taken(name).refusal.reason, /used before/, at);
    }
  });
}

test('two reads at once never leave a half-written one, and the last can be used', async (t) => {
  const w = secretSheet(t);
  for (let round = 0; round < ROUNDS; round += 1) {
    const [a, b] = [w.event(w.request, w.answer), w.event(w.request, w.answer)];
    const answers = await together(w, [a, b, a, b]);
    const names = answers.map((one) => nameOf(one.said));
    assert.deepEqual([names[0], names[1]], [names[2], names[3]], answers.map((one) => one.said).join(' | '));
    assert.notEqual(names[0], names[1]);
    const left = w.kept();
    assert.ok(left.length >= 1 && left.every((file) => names.includes(file.slice(0, -5))), left.join());
    assert.equal(w.taken(left[0].slice(0, -5)).refusal, undefined);
  }
});

test('a read is used once though two scripts take it at the same moment', async (t) => {
  const w = secretSheet(t);
  const lib = new URL('../skills/shared/lib/claude-reads.mjs', import.meta.url).href;
  for (let round = 0; round < ROUNDS; round += 1) {
    const name = nameOf(w.hook(w.event(w.request, w.answer)));
    // Both wait for the same moment, so that starting them does not order them.
    const code = `import { takeRead } from ${JSON.stringify(lib)}; while (Date.now() < ${Date.now() + 400}); const { input } = takeRead(${JSON.stringify({ root: w.project, read: name })}, { session: ${JSON.stringify(w.session)}, lockRoot: ${JSON.stringify(w.lockRoot)} }, { project: ${JSON.stringify(w.project)}, partial: true }); process.stdout.write(input ? 'used' : 'refused');`;
    const outcomes = await Promise.all([1, 2, 3].map(() => new Promise((done) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
      let out = '';
      child.stdout.on('data', (data) => { out += data; });
      child.on('close', () => done(out));
    })));
    assert.deepEqual(outcomes.sort(), ['refused', 'refused', 'used'], `round ${round}`);
    assert.deepEqual(w.kept(), []);
  }
});

test('a second run waits for the first, and says so when the first one never finishes', async (t) => {
  const w = secretSheet(t);
  const folder = join(w.project, '.tapjob', 'reads');
  mkdirSync(folder, { recursive: true });
  const ask = (event) => keepRead(event, { project: w.project, now: w.now(), lockRoot: w.lockRoot, wait: 60 })?.hookSpecificOutput.updatedMCPToolOutput;
  // The first run was killed: it left its claim, and perhaps half of a read.
  const long = w.long();
  const dead = w.event(w.request, long.text);
  const mark = nameOf(w.hook(w.event(w.request, w.answer))).split('-')[0];
  const claim = join(folder, `${mark}-${dead.tool_use_id}.call`);
  writeFileSync(claim, '');
  writeFileSync(join(folder, `${mark}-${dead.tool_use_id}.json`), `{"answer":"${SECRET}`);
  const said = ask(dead);
  assert.match(said, /^Not kept: another run/);
  assert.doesNotMatch(said, new RegExp(SECRET));
  assert.equal(existsSync(long.file), false);
  // Another call leaves alone what may still be in the middle of being written ...
  const next = nameOf(ask(w.event(w.request, w.answer)));
  assert.deepEqual(w.kept().sort(), [`${mark}-${dead.tool_use_id}.json`, `${next}.json`].sort());
  assert.equal(w.taken(`${mark}-${dead.tool_use_id}`).input, undefined);
  // ... and clears it once nobody can be writing it.
  writeFileSync(join(folder, `${mark}-${dead.tool_use_id}.json`), `{"answer":"${SECRET}`);
  utimesSync(claim, new Date(Date.now() - 300000), new Date(Date.now() - 300000));
  const last = nameOf(ask(w.event(w.request, w.answer)));
  assert.deepEqual(w.kept(), [`${last}.json`]);
  // The words of a call are half written while they are awaited.
  const slow = w.event(w.request, w.answer);
  const half = join(folder, `${mark}-${slow.tool_use_id}.call`);
  writeFileSync(half, '{"said":"Kept for');
  const waiting = together(w, [slow]);
  await new Promise((done) => { setTimeout(done, 300); });
  writeFileSync(half, JSON.stringify({ said: 'Kept for the test.' }));
  assert.equal((await waiting)[0].said, 'Kept for the test.');
});

test('a read that fails says so in every run, and its rows stay hidden', async (t) => {
  const w = secretSheet(t);
  for (const [request, response, words] of [
    [{ ...w.request, ranges: ['Profile!A1:Z9'] }, w.answer, /^Not kept, and its rows are not shown/],
    [w.request, w.answer.replace(/"rowMetadata":\[/, '"rowMetadata":[{},'), /^Not kept: a tab was not read/],
    [w.request, 'no answer', /^Not kept: the answer was not one/],
  ]) {
    const answers = await together(w, Array(3).fill(w.event(request, response)));
    assert.equal(new Set(answers.map((one) => one.said)).size, 1);
    assert.match(answers[0].said, words);
    assert.doesNotMatch(answers[0].said, new RegExp(SECRET));
    assert.deepEqual(w.kept(), []);
  }
  // Nothing can be written there.
  writeFileSync(join(w.root, 'plain'), '');
  rmSync(join(w.project, '.tapjob', 'reads'), { recursive: true, force: true });
  writeFileSync(join(w.project, '.tapjob', 'reads'), '');
  for (const { said } of await together(w, Array(3).fill(w.event(w.request, w.answer)))) assert.match(said, /^Not kept/);
});

test('a record that names no Sheet hides the rows, as it may be of this very one', (t) => {
  const w = secretSheet(t);
  const put = (name, value) => writeFileSync(join(w.project, '.tapjob', name), value);
  const said = () => w.hook(w.event(w.request, w.answer));
  for (const value of ['{"sheetId":', '{}', '{"sheetId":null}', '{"sheetId":""}', '[]', 'null']) {
    put('binding.json', value);
    assert.match(said() ?? 'shown', /^Not kept, and not shown/, value);
  }
  rmSync(join(w.project, '.tapjob', 'binding.json'));
  for (const value of ['{"reading":', '{"reading":null}', '{"reading":7}']) {
    put('setup.json', value);
    assert.match(said() ?? 'shown', /^Not kept, and not shown/, value);
  }
  // Setup looks at no Sheet yet, so this one is another.
  put('setup.json', '{}');
  assert.equal(said(), undefined);
});

// One function of node:fs as another process can make it behave. change(real, ...args).
const meddle = (t, name, change) => {
  const real = fs[name];
  fs[name] = (...args) => change(real, ...args);
  syncBuiltinESMExports();
  const undo = () => { fs[name] = real; syncBuiltinESMExports(); };
  t.after(undo);
  return undo;
};
const held = () => { throw Object.assign(new Error('held'), { code: 'EPERM' }); };

test('files that another process deletes in the middle of a look break nothing', (t) => {
  const w = secretSheet(t);
  const folder = join(w.project, '.tapjob', 'reads');
  const old = nameOf(w.hook(w.event(w.request, w.answer)));
  writeFileSync(join(folder, `${old}.call`), '');
  // Whatever is looked at once is gone at the second look.
  for (const gone of [`${old}.call`, `${old}.json`]) {
    const looks = new Set();
    const undo = meddle(t, 'lstatSync', (real, path, options) => {
      if (!String(path).endsWith(gone)) return real(path, options);
      if (looks.has(path)) return undefined;
      looks.add(path);
      return real(path, options);
    });
    const name = nameOf(w.hook(w.event(w.request, w.answer)));
    assert.ok(name, gone);
    looks.clear();
    assert.equal(w.taken(name).refusal, undefined, gone);
    undo();
  }
  let looks = 0;
  const undo = meddle(t, 'lstatSync', (real, path, options) => (String(path).endsWith('setup.json') && (looks += 1) > 1 ? undefined : real(path, options)));
  writeFileSync(join(w.project, '.tapjob', 'setup.json'), '{}');
  assert.ok(nameOf(w.hook(w.event(w.request, w.answer))));
  undo();
});

test('files held for a moment are tried again, and a note that cannot be written keeps nothing', (t) => {
  const w = secretSheet(t);
  const ask = (event) => keepRead(event, { project: w.project, now: w.now(), lockRoot: w.lockRoot, wait: 60 }).hookSpecificOutput.updatedMCPToolOutput;
  const isNote = (path, data) => String(path).endsWith('.call') && data !== '';
  let left = 3;
  let undo = meddle(t, 'writeFileSync', (real, path, data, options) => (isNote(path, data) && (left -= 1) >= 0 ? held() : real(path, data, options)));
  const event = w.event(w.request, w.answer);
  const said = ask(event);
  assert.ok(nameOf(said), said);
  assert.equal(ask(event), said);
  undo();

  // For good: no run says that it was kept, and nothing is left of it.
  undo = meddle(t, 'writeFileSync', (real, path, data, options) => (isNote(path, data) ? held() : real(path, data, options)));
  const lost = w.event(w.request, w.answer);
  assert.match(ask(lost), /^Not kept \(EPERM\)/);
  assert.match(ask(lost), /^Not kept/);
  assert.deepEqual(w.kept(), []);
  undo();

  // The long answer, and the read itself.
  const long = w.long();
  let times = {};
  undo = meddle(t, 'readFileSync', (real, path, ...more) => {
    const which = path === long.file ? 'long' : /reads.*\.json$/.test(String(path)) && 'read';
    if (which && (times[which] = (times[which] ?? 0) + 1) <= 3) held();
    return real(path, ...more);
  });
  const name = nameOf(ask(w.event(w.request, long.text)));
  assert.ok(name);
  assert.equal(w.taken(name).refusal, undefined);
  assert.deepEqual(times, { long: 4, read: 4 });
  undo();
});

test('a run that cannot make its claim leaves the long answer to the one that has it', (t) => {
  const w = secretSheet(t);
  const long = w.long();
  const event = w.event(w.request, long.text);
  const ask = () => keepRead(event, { project: w.project, now: w.now(), lockRoot: w.lockRoot, wait: 60 }).hookSpecificOutput.updatedMCPToolOutput;
  let taken = true;
  const undo = meddle(t, 'writeFileSync', (real, path, data, options) => {
    if (!String(path).endsWith('.call') || data !== '') return real(path, data, options);
    if (taken) real(path, data, { ...options, flag: 'a' });
    throw Object.assign(new Error('full'), { code: 'ENOSPC' });
  });
  assert.match(ask(), /^Not kept/);
  assert.equal(existsSync(long.file), true);
  // Nobody has it, so nobody would delete it.
  rmSync(join(w.project, '.tapjob', 'reads'), { recursive: true, force: true });
  taken = false;
  assert.match(ask(), /^Not kept \(ENOSPC\)/);
  assert.equal(existsSync(long.file), false);
  undo();
});

test('what a call was told is cleared after a day, and holds no row', (t) => {
  const w = secretSheet(t);
  const folder = join(w.project, '.tapjob', 'reads');
  const name = nameOf(w.hook(w.event(w.request, w.answer)));
  assert.equal(w.taken(name).refusal, undefined);
  for (const file of readdirSync(folder)) {
    assert.doesNotMatch(readFileSync(join(folder, file), 'utf8'), new RegExp(SECRET));
    utimesSync(join(folder, file), new Date(Date.now() - 25 * 3600000), new Date(Date.now() - 25 * 3600000));
  }
  const next = nameOf(w.hook(w.event(w.request, w.answer)));
  assert.ok(readdirSync(folder).every((file) => file.startsWith(next)), readdirSync(folder).join());
});

test('every skill carries the hook, and only for the Sheet and its file', () => {
  const command = ['      hooks:', '        - type: command', '          command: node "${CLAUDE_PROJECT_DIR}/.claude/skills/shared/keep-read.mjs"'];
  for (const name of ['setup', 'find', 'apply', 'track', 'status']) {
    const [, head] = readFileSync(new URL(`../skills/tapjob-${name}/SKILL.md`, import.meta.url), 'utf8').replaceAll('\r', '').split('---\n');
    assert.deepEqual(head.trimEnd().split('\n').slice(2), [
      'hooks:', ...['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].flatMap((when) => [
        `  ${when}:`, '    - matcher: "^mcp__claude_ai_Google_(Sheets__(get|update)_spreadsheet|Drive__get_file_(metadata|permissions))$"', ...command]),
    ], name);
  }
  const guide = readFileSync(new URL('../skills/shared/connected-tools-claude.md', import.meta.url), 'utf8');
  assert.ok(guide.includes(JSON.stringify([SAVE_REQUEST]).replaceAll('":', '": ')), 'the guide sends the very request');
  assert.ok(guide.includes(SAVE_AGAIN_REQUEST.updateCells.fields));
});

// ---- Taking a read ----

test('a read is used once, by its own session and run, and soon', (t) => {
  const w = finished(t);
  const take = (over = {}, env = {}) => takeRead({ root: w.project, file: w.file(w.sheet.id), accounts: [OTHER], sheetId: 'typed', tabNames: [], ...over }, { ...w.env(), ...env }, { project: w.project });
  const refused = (result, words) => {
    assert.match(result.refusal.reason, words);
    assert.deepEqual([result.refusal.ok, result.refusal.missing, w.kept()], [false, ['read'], []]);
  };
  const read = nameOf(w.read(w.sheet.id));
  const { input } = take({ read });
  assert.deepEqual([input.accounts, input.sheetId, input.read], [[ME], w.sheet.id, undefined], 'neither is taken from the agent');
  assert.ok(input.tabNames.includes('Profile'));
  assert.equal(take().input.tabNames, undefined);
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
  const typedRows = takeRead({ root: w.project, tabs: { Profile: wholeTab([['key', 'value']]) } }, w.env(), { project: w.project });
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
  takeRead({ root: w.project }, w.env(), { project: w.project });
  assert.deepEqual(w.kept(), []);
});

test('a tab that is gone is for the person, not for another read', (t) => {
  const w = finished(t);
  w.sheet.tabs = w.sheet.tabs.filter((tab) => tab.title !== 'Replies');
  const { refusal } = takeRead({ root: w.project, read: nameOf(w.read(w.sheet.id)) }, w.env(), { project: w.project });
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

test('setup names what is missing of the file as Claude has it', (t) => {
  const w = finished(t);
  const { visibility, ...file } = w.file(w.sheet.id);
  const told = planSetup({ project: w.project, capabilities: CAPABILITIES.filter((c) => c !== 'accountMetadata'), interpretsInput: false, name: 'Sam Example', resumeFile: w.resume, resumeName: 'resume.pdf', facts: { stated: { name: 'Sam Example' }, provisional: {} }, timeZone: 'America/Los_Angeles', ...PERSON, file, read: nameOf(w.read(w.sheet.id)) }, w.env());
  assert.deepEqual([told.step, told.need], ['need', 'proof'], told.screen);
  assert.match(told.reason, /file\.visibility/);
  assert.doesNotMatch(told.reason, /file\.shared/);
});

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
  const words = '("your application" OR "application for" OR "application to" OR "application with" OR "application at" OR "application was" OR "application has" OR "you applied" OR "for applying" OR "applying for" OR "applying to" OR "your interest in" OR "your candidacy" OR "your interview" OR "time to apply" OR "writing to apply" OR "received your resume" OR "received your CV" OR "other candidates" OR subject:(application OR applying OR applied OR candidate OR candidacy OR interview))';
  const excl = '-from:jobalerts-noreply@linkedin.com -from:jobs-listings@linkedin.com -from:alert@indeed.com';
  assert.deepEqual(find('searches', asked, env).history, [
    `deliveredto:${ME} ((("Example Widgets") ${words}) OR from:widgets.example) ${excl}${after}`,
    `in:sent from:${ME} ((("Example Widgets") ${words}) OR to:widgets.example) ${excl}${after}`,
  ]);
  assert.deepEqual(find('searches', asked).history, [`((("Example Widgets") ${words}) OR from:widgets.example OR to:widgets.example) ${excl}${after}`], 'Codex makes one of both');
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
  // Only an alert that counts is a sign of their mailbox.
  const lead = { source: 'alerts', pass: 1, sourceKind: 'alert', sender: 'alert@indeed.com', employer: 'Example Widgets', title: 'Example Analyst', url: 'https://www.indeed.com/viewjob?jk=1', checkedAt: now() };
  for (const wrong of [{ sender: 'spam@evil.test' }, { sender: undefined }, { sourceKind: 'other' }, { sourceKind: 'board' }, { employer: '' }, { pass: 2 }]) {
    assert.deepEqual(plan(first, { history: undefined, passes: alerts, candidates: [{ ...lead, ...wrong }] }).missing, ['mailbox'], JSON.stringify(wrong));
  }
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
  assert.equal(plan(first, { passes: [{ ...alerts[0], query: 'from:other.test' }] }).ok, false);
  assert.deepEqual(asks(), queries);
  // What is wrong whatever the Sheet says is told before its read is used up.
  const read = nameOf(w.read(w.sheet.id));
  const bare = (more) => find('plan', { root: w.project, now: now(), file: w.file(w.sheet.id), read, runId: first, sources: ['alerts'], history: { answered: true, noPriorHistory: true, mail: { checked: true, complete: true } }, ...more }, { ...w.env(), project: w.project });
  assert.deepEqual([bare({ width: 'wrong', candidates: [] }).correct, asks()], [true, queries]);
  const lacking = bare({ width: 'everything', corrected: [] });
  assert.deepEqual(lacking.missing, ['mailbox']);
  assert.match(lacking.reason, /The rest is kept/);
  assert.equal(step('plan', { runId: first, corrected: [], mailbox: { query: queries[0], found: true } }).ok, true, 'nothing else is typed again');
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
  // An ignored one does not end the alerts of a mailbox that is not theirs.
  const ignored = plan(second, { passes: alerts.map((pass) => ({ ...pass, searchedAt: now() })), candidates: [{ ...lead, sender: 'spam@evil.test' }], mailbox: { query: queries[1], found: false } });
  assert.deepEqual([ignored.summary.ignored.sender, coverageOf(second).complete, coverageOf(second).exhausted], [1, false, undefined]);
  // One that counts needs no other sign.
  const found = plan(second, { history: undefined, passes: alerts.map((pass) => ({ ...pass, searchedAt: now() })), candidates: [lead] });
  assert.deepEqual([found.ok, coverageOf(second).complete], [true, true], found.reason);
});

test('a search whose read was not accepted still lets go of this machine', (t) => {
  const w = finished(t);
  w.time = Date.now();
  const step = (name, more = {}) => find(name, { root: w.project, file: w.file(w.sheet.id), read: nameOf(w.read(w.sheet.id)), ...more }, { ...w.env(), project: w.project });
  const save = (result) => { for (const { tab, row, column, value } of result.writes.updates) rowsOf(w, tab)[row - 1][column] = value; };
  const first = step('lock');
  save(first);
  assert.match(step('lock').reason, /Another run holds the lock/);
  const failed = step('unlock', { runId: first.runId, read: 'never-kept' });
  assert.deepEqual([failed.ok, failed.missing], [false, ['read']]);
  // It may go on to clear the Sheet, and if it never can, the next one starts at once.
  const next = step('lock');
  assert.equal(next.ok, true, next.reason);
  save(next);
  assert.match(step('heartbeat', { runId: first.runId }).reason, /does not hold the lock/);
  save(step('unlock', { runId: next.runId }));
  assert.equal(storeOf(w).profile.lock, undefined);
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
  w.lockRoot = join(w.root, '.tapjob', 'locks');
  mkdirSync(w.lockRoot, { recursive: true });
  assert.equal(setup(w).step, 'done');
  w.time = Date.now();
  const [sheet] = w.connector.files;
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: w.session };
  const step = (name, more = {}) => {
    w.read(sheet.id);
    const input = { step: name, root: w.project, read: 'latest', ...more };
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('../skills/tapjob-track/scripts/track.mjs', import.meta.url))], { input: JSON.stringify(input), encoding: 'utf8', env });
    const answer = JSON.parse(run.stdout);
    assert.deepEqual([answer.updates, answer.appends], [undefined, undefined], 'no cell is shown');
    if (answer.save) {
      const { updatedInput, permissionDecisionReason } = w.fill(sheet.id);
      assert.ok(updatedInput, permissionDecisionReason);
      w.connector.call('update_spreadsheet', updatedInput);
    }
    return answer;
  };
  assert.deepEqual(step('start').missing, ['file'], 'no address is asked for');
  assert.match(w.fill(sheet.id).permissionDecisionReason, /^Nothing was written: no step has an answer waiting/);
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

// ---- What a step wants saved, and what Drive said ----

const CELL = { tab: 'Profile', row: 2, column: 1, header: 'value', value: '=not a formula' };
// A step that wants one cell saved.
const wanting = (w, value = CELL.value, asked = { updates: [{ ...CELL, value }] }) => {
  const request = { spreadsheetId: w.sheet.id, ...ASKED };
  return keepSave({ ok: true }, asked, { ...w.env(), project: w.project, step: 'plan', taken: { sheetId: w.sheet.id, tabs: wholeAnswer(w.connector.call('get_spreadsheet', request)) } });
};
const cellsOf = (said) => said.updatedInput?.requests.map((one) => one.updateCells.rows[0].values[0].userEnteredValue.stringValue);
const saves = (w) => readdirSync(join(w.project, '.tapjob', 'reads')).filter((name) => name.endsWith('.save'));
// What the next step is told when it takes the newest read.
const next = (w, { read = true, ...input } = {}) => {
  if (read) w.read(w.sheet.id);
  return takeRead({ root: w.project, read: 'latest', ...input }, w.env(), { project: w.project });
};
// `running`: a run goes on, and what is saved is its own.
const RUN = { deviceId: 'device', runId: '99999999-9999-4999-8999-999999999999' };
const recent = (t) => {
  const w = finished(t);
  w.time = Date.now();
  return w;
};
const running = (t) => {
  const w = recent(t);
  acquireLocalLock(w.sheet.id, RUN, { root: w.lockRoot });
  return w;
};

test('what a step wants saved is written once, and never seen or typed', (t) => {
  const w = recent(t);
  assert.deepEqual(wanting(w), { ok: true, save: '1 change to save' });
  const said = w.fill(w.sheet.id);
  assert.equal(said.permissionDecision, undefined, 'whether the write is allowed is not for the hook to say');
  const { sheetId } = w.sheet.tabs.find((tab) => tab.title === 'Profile');
  assert.deepEqual(said.updatedInput, { spreadsheetId: w.sheet.id, requests: [{ updateCells: { start: { sheetId, rowIndex: 1, columnIndex: 1 }, rows: [{ values: [{ userEnteredValue: { stringValue: CELL.value } }] }], fields: 'userEnteredValue' } }] });
  assert.match(w.fill(w.sheet.id).permissionDecisionReason, /not sent twice/);
  // Only the last answer counts.
  wanting(w, 'first');
  wanting(w, 'second');
  assert.equal(saves(w).length, 1);
  assert.deepEqual(cellsOf(w.fill(w.sheet.id)), ['second']);
  // Outside Claude Code, without a read, and with nothing to save, the answer stays as it was.
  assert.deepEqual(keepSave({ ok: true }, { updates: [CELL] }, { project: w.project, taken: { tabs: [] } }), { ok: true });
  assert.deepEqual(wanting(w, '', { appends: [{ tab: 'Jobs', rows: [] }], updates: [] }), { ok: true });
});

test('a save goes only to its own Sheet, run and session, alone and soon', (t) => {
  const w = recent(t);
  const refused = (words, id = w.sheet.id, over) => {
    const said = w.fill(id, over);
    assert.deepEqual([said.permissionDecision, said.updatedInput], ['deny', undefined], String(words));
    assert.match(said.permissionDecisionReason, words);
  };
  const asking = (...requests) => ({ tool_input: { spreadsheetId: w.sheet.id, requests } });
  wanting(w);
  w.tick(11);
  refused(/more than 10 minutes old/);
  wanting(w);
  refused(/another Sheet/, 'another');
  wanting(w);
  refused(/no step has an answer/, w.sheet.id, { session_id: 'session-2' });
  refused(/goes alone/, w.sheet.id, asking(SAVE_REQUEST, SAVE_REQUEST));
  refused(/goes alone/, w.sheet.id, asking({ updateCells: { fields: 'tapjob:saved' } }));
  refused(/goes alone/, w.sheet.id, { tool_use_id: '../x' });
  refused(/nothing has to be sent again/, w.sheet.id, asking(SAVE_AGAIN_REQUEST));
  assert.deepEqual(cellsOf(w.fill(w.sheet.id)), [CELL.value]);
  wanting(w);
  const [name] = saves(w);
  const path = join(w.project, '.tapjob', 'reads', name);
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), held: 'run-1' }));
  refused(/another Sheet or run/);
  // The project was bound to another Sheet since.
  wanting(w);
  const binding = join(w.project, '.tapjob', 'binding.json');
  writeFileSync(binding, JSON.stringify({ ...JSON.parse(readFileSync(binding, 'utf8')), sheetId: 'another' }));
  refused(/another Sheet or run/);
  assert.equal(lastSave(w.project, w.session, w.env()), null);
  // Google refuses both requests as they stand, so without the hook nothing is written.
  assert.deepEqual([SAVE_REQUEST, SAVE_AGAIN_REQUEST], [{ updateCells: { fields: 'tapjob:save' } }, { updateCells: { fields: 'tapjob:save:again' } }]);
});

test('a write makes an earlier read void, and any other write is left alone', (t) => {
  const w = recent(t);
  w.read(w.sheet.id);
  const requests = [{ updateCells: { fields: 'userEnteredValue' } }];
  assert.equal(w.fill('another', { tool_input: { spreadsheetId: 'another', requests } }), undefined);
  assert.equal(w.kept().length, 1);
  assert.equal(w.fill(w.sheet.id, { tool_input: { spreadsheetId: w.sheet.id, requests }, tool_use_id: 'toolu_other' }), undefined);
  assert.deepEqual(next(w, { read: false }).refusal.missing, ['read']);
  assert.match(next(w).refusal.reason, /may still be on its way\. Wait 3 minutes/);
  endWrite({ session_id: w.session, tool_use_id: 'toolu_other', hook_event_name: 'PostToolUse', tool_input: { spreadsheetId: w.sheet.id }, tool_response: JSON.stringify({ content: { replies: [{}], spreadsheetId: w.sheet.id } }) }, w.hooks());
  assert.ok(next(w).input.tabs.Profile);
  assert.deepEqual(next(w, { read: false }).refusal.missing, ['read'], 'once');
});

const LINE = ['historyCoverage', '{}', '', 'tapjob-find', '2026-12-25T10:00:00Z'];
const lines = (w) => rowsOf(w, 'Profile').filter(([key]) => key === LINE[0]).length;
const WITH_LINE = { appends: [{ tab: 'Profile', values: LINE }], updates: [CELL] };

test('a read that began before a write was over never counts, whichever of them ends first', (t) => {
  for (const last of ['the write', 'the read']) {
    const w = running(t);
    wanting(w, '', WITH_LINE);
    // Both calls of one message are under way: the read is answered from before the write.
    const write = { ...w.event({ spreadsheetId: w.sheet.id, requests: [SAVE_REQUEST] }), hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE };
    const { updatedInput } = fillWrite(write, w.hooks()).hookSpecificOutput;
    const read = w.event({ spreadsheetId: w.sheet.id, ...ASKED });
    w.before(read);
    const old = w.connector.call('get_spreadsheet', read.tool_input);
    const ends = [() => { const tool_response = w.connector.call('update_spreadsheet', updatedInput); endWrite({ ...write, hook_event_name: 'PostToolUse', tool_response }, w.hooks()); }, () => w.hook({ ...read, tool_response: old })];
    if (last === 'the write') ends.reverse();
    for (const end of ends) end();
    const { refusal } = next(w, { read: false });
    assert.match(refusal.reason, /that read began before the last write was over/, last);
    assert.deepEqual(refusal.missing, ['read']);
    for (const again of [false, true]) assert.match(w.save(w.sheet.id, { again }), /no step has an answer/, 'nothing is sent once more');
    assert.ok(next(w).input, `${last}: a fresh read shows it`);
    assert.equal(lines(w), 1);
  }
  // Without the hook before it, nobody knows when a read began.
  const w = running(t);
  wanting(w);
  w.save(w.sheet.id);
  const event = w.event({ spreadsheetId: w.sheet.id, ...ASKED });
  rowsOf(w, 'Profile')[1][1] = 'typed since';
  w.hook({ ...event, tool_response: w.connector.call('get_spreadsheet', event.tool_input) });
  assert.match(next(w, { read: false }).refusal.reason, /began before/);
});

test('no step goes on until the last save is in its rows, and a lost one is sent again once', (t) => {
  const cases = {
    'it was never sent': () => {},
    'Google refused it': (w) => w.save(w.sheet.id, { lost: 'Error 429 RESOURCE_EXHAUSTED' }),
    'the person refused it': (w) => {
      w.save(w.sheet.id, { lost: 'x', ended: false });
      assert.match(next(w).refusal.reason, /Wait 3 minutes/);
      w.tick(3);
    },
    'its answer was lost and it had not arrived': (w) => {
      w.save(w.sheet.id, { lost: 'socket hang up' });
      w.tick(1);
      assert.match(next(w).refusal.reason, /Wait 2 minutes/);
      w.tick(2);
    },
    'Claude Code gave its lost answer as any other': (w) => {
      w.save(w.sheet.id, { lost: 'x', ended: false, says: [{ type: 'text', text: 'Error: 503 Service Unavailable (request 404)' }] });
      assert.match(next(w).refusal.reason, /Wait 3 minutes/);
      w.tick(3);
    },
    'Google refused it in an answer like any other': (w) => w.save(w.sheet.id, { lost: 'x', ended: false, says: 'Error: 403 PERMISSION_DENIED' }),
  };
  for (const [name, lose] of Object.entries(cases)) {
    const w = running(t);
    wanting(w, '', WITH_LINE);
    lose(w);
    assert.match(next(w).refusal.reason, /what `plan` wanted saved is not in the Sheet\. First send it again.*tapjob:save:again/, name);
    // A save written behind that step, before anybody read this, sends nothing.
    assert.match(w.save(w.sheet.id), /still missing in the Sheet.*tapjob:save:again/, name);
    assert.equal(lines(w), 0, name);
    assert.equal(w.save(w.sheet.id, { again: true }), 'sent', name);
    assert.match(w.save(w.sheet.id, { again: true }), /no step has an answer/, name);
    assert.ok(next(w).input, name);
    assert.equal(lines(w), 1, name);
  }
});

test('a save that arrived is seen, also when its answer was lost or a cell was edited since', (t) => {
  const w = running(t);
  wanting(w, '', { ...WITH_LINE, updates: [{ ...CELL, value: 'the new value' }] });
  const write = { ...w.event({ spreadsheetId: w.sheet.id, requests: [SAVE_REQUEST] }), hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE };
  w.connector.call('update_spreadsheet', fillWrite(write, w.hooks()).hookSpecificOutput.updatedInput);
  endWrite({ ...write, hook_event_name: 'PostToolUseFailure', error: 'timed out' }, w.hooks());
  rowsOf(w, 'Profile')[1][1] = 'edited by the person';
  assert.ok(next(w).input, 'at once, as the row is there');
  assert.equal(rowsOf(w, 'Profile')[1][1], 'edited by the person');
  assert.ok(next(w).input);
  // Rows that moved are found by their ID.
  wanting(w, 'moved');
  w.save(w.sheet.id);
  rowsOf(w, 'Profile').splice(1, 0, ['another', '', '', '', '']);
  assert.ok(next(w).input);
});

test('a lost save whose cells were edited since is not sent, and the run goes on', (t) => {
  const w = running(t);
  const edits = [
    () => { rowsOf(w, 'Profile')[1][1] = 'edited by the person'; },
    () => { rowsOf(w, 'Profile').splice(1, 0, ['another', '', '', '', '']); },
  ];
  for (const edit of edits) {
    wanting(w, 'the new value');
    w.save(w.sheet.id, { lost: '403 PERMISSION_DENIED' });
    edit();
    const before = structuredClone(rowsOf(w, 'Profile'));
    assert.match(next(w).refusal.reason, /was changed there since\. It is not sent any more\. Run `plan` again first/);
    for (const again of [false, true]) assert.match(w.save(w.sheet.id, { again }), /no step has an answer/);
    assert.deepEqual(rowsOf(w, 'Profile'), before);
    assert.ok(next(w).input, 'said once');
  }
});

test('a save that never arrives ends with the person, and its age is that of the first time', (t) => {
  const w = running(t);
  wanting(w, 'new');
  assert.match(next(w).refusal.reason, /First send it again/, 'not sent yet');
  for (let i = 1; i <= 3; i += 1) {
    w.save(w.sheet.id, { again: true, lost: '400 INVALID_ARGUMENT' });
    assert.equal(/sent 3 times and did not arrive, so stop and tell the person/.test(next(w).refusal.reason), i === 3, `after ${i}`);
  }
  assert.equal(w.save(w.sheet.id, { again: true }), 'sent');
  assert.ok(next(w).input);
  // Asking for it again makes it no younger.
  wanting(w, 'newer');
  w.tick(7);
  assert.match(next(w).refusal.reason, /First send it again/);
  w.tick(4);
  assert.match(w.save(w.sheet.id, { again: true }), /more than 10 minutes old/);
  assert.match(next(w).refusal.reason, /more than 10 minutes old\. It is not sent any more\. Run `plan` again first/);
  assert.match(w.save(w.sheet.id, { again: true }), /no step has an answer/);
  assert.ok(next(w).input);
});

test('only the run that made a save waits for it, only its session sends it, and a look never waits', (t) => {
  const taken = (w, more) => { w.read(w.sheet.id); return takeRead({ root: w.project, read: 'latest', ...more }, w.env(), { project: w.project, look: more?.look }); };
  const w = running(t);
  wanting(w, 'new');
  assert.ok(taken(w, { look: true }).taken.left.length, 'a look says that it is not there');
  assert.ok(taken(w, { runId: ids.otherRun }).input, 'another run');
  const { session } = w;
  w.session = 'session-2';
  const told = (answer) => keepSave(answer, {}, { ...w.env(), project: w.project, step: 'start', taken: taken(w).taken }).note;
  assert.equal(told({ ok: true }), undefined, 'another session, while that run goes on');
  for (const again of [false, true]) assert.match(w.save(w.sheet.id, { again }), /no step has an answer/);
  // It is over. The next step that goes on says it, once.
  releaseLocalLock(w.sheet.id, RUN, { root: w.lockRoot });
  assert.equal(told({ ok: false }), undefined);
  assert.match(told({ ok: true }), /`plan` wanted saved in an earlier run did not arrive.*Tell the person/);
  assert.equal(told({ ok: true }), undefined);
  w.session = session;
  assert.ok(taken(w).input);
});

test('what an earlier step left is never sent behind a later one, whatever that one says', (t) => {
  const w = recent(t);
  const home = join(w.root, 'home');
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: w.session };
  w.lockRoot = join(w.root, '.tapjob', 'locks');
  mkdirSync(w.lockRoot, { recursive: true });
  acquireLocalLock(w.sheet.id, RUN, { root: w.lockRoot });
  const scripts = {
    setup: 'tapjob-setup/scripts/setup.mjs', find: 'tapjob-find/scripts/find.mjs', apply: 'tapjob-apply/scripts/apply.mjs', prepare: 'tapjob-apply/prepare/cli.mjs',
    submit: 'tapjob-apply/submit/scripts/submit.mjs', track: 'tapjob-track/scripts/track.mjs', status: 'tapjob-status/scripts/status.mjs',
  };
  const inputs = ['next', 'none'].map((step) => JSON.stringify({ project: w.project, root: w.project, step })).concat('not json');
  for (const [name, script] of Object.entries(scripts)) {
    for (const input of inputs) {
      for (const cwd of input === 'not json' ? [w.project] : [w.project, w.root]) {
        rowsOf(w, 'Profile')[1][1] = '';
        wanting(w, 'left');
        const run = spawnSync(process.execPath, [fileURLToPath(new URL(`../skills/${script}`, import.meta.url)), ...(name === 'find' ? ['plan'] : [])], { input, encoding: 'utf8', env, cwd });
        assert.equal(run.stderr, '', name);
        assert.deepEqual(saves(w), [], `${name}: ${input}`);
        assert.match(w.save(w.sheet.id), /no step has an answer/, name);
        assert.match(next(w).refusal.reason, /First send it again/, `${name}: it is still missed`);
        assert.equal(w.save(w.sheet.id, { again: true }), 'sent');
        assert.ok(next(w).input);
      }
    }
  }
});

const SUBMIT = 'tapjob-apply/submit/scripts/submit.mjs';
const FIND = 'tapjob-find/scripts/find.mjs';
// Two jobs in a batch, ready to be handed out, by the scripts themselves.
function batch(t) {
  const w = world(t);
  const home = join(w.root, 'home');
  w.lockRoot = join(w.root, '.tapjob', 'locks');
  mkdirSync(w.lockRoot, { recursive: true });
  assert.equal(setup(w).step, 'done');
  w.time = Date.now();
  [w.sheet] = w.connector.files;
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: w.session };
  w.step = (script, step, { args = [], ...more } = {}) => {
    w.time = Date.now();
    w.read(w.sheet.id);
    const run = spawnSync(process.execPath, [fileURLToPath(new URL(`../skills/${script}`, import.meta.url)), ...args], { input: JSON.stringify({ step, root: w.project, read: 'latest', runId: w.runId, ...more }), encoding: 'utf8', env: { ...env, CLAUDE_CODE_SESSION_ID: w.session } });
    return JSON.parse(run.stdout);
  };
  w.apply = (...given) => w.step('tapjob-apply/scripts/apply.mjs', ...given);
  w.sheetNow = () => JSON.stringify(w.sheet.tabs);
  const at = w.now();
  const listId = '22222222-2222-4222-8222-222222222222';
  const jobs = rowsOf(w, 'Jobs');
  const emptyList = formatHistoryRows('', []);
  for (const [number, jobId, employer] of [[1, '11111111-1111-4111-8111-111111111111', 'One'], [2, '33333333-3333-4333-8333-333333333333', 'Two']]) {
    jobs.push(encodeRecord('Jobs', {
      jobId, listId, number, employer, employerKey: employer.toLowerCase(), title: 'Example Analyst', url: `https://${employer.toLowerCase()}.example.test/jobs/${number}`, location: 'Remote', jurisdiction: 'US', payMin: null, payMax: null,
      currency: '', period: '', basis: '', verification: 'verified', checkedAt: at, selected: true, dismissed: false, reason: 'Matches', source: 'boards', history: [], createdAt: at,
      applicationStatus: 'No application recorded', employerHistory: 'None recorded under this employer name', historyRows: emptyList,
    }, jobs[0], { version: 2 }));
  }
  rowsOf(w, 'Profile').push(['historyCoverage', JSON.stringify({ confirmed: true, gaps: [], checkedAt: at }), '', 'tapjob-find', at]);
  const saved = (answer) => {
    assert.ok(answer.ok, answer.reason);
    assert.equal(w.save(w.sheet.id), 'sent');
    return answer;
  };
  w.drive(w.sheet.id);
  w.runId = saved(w.step('tapjob-apply/submit/scripts/submit.mjs', 'start', { file: 'latest', runId: undefined })).runId;
  saved(w.apply('offer', { listId }));
  const { batchId } = saved(w.apply('approve', { listId, mode: 'away' }));
  saved(w.apply('ready', { batchId }));
  w.application = rowsOf(w, 'Applications')[1][0];
  return w;
}

test('behind a step that was refused for want of an input, the next one does nothing', (t) => {
  const w = batch(t);
  const park = { applicationIds: [w.application], blocker: 'terms' };
  const parked = w.apply('park', park);
  assert.deepEqual([parked.ok, parked.missing], [false, ['nextAction', 'file']]);
  assert.match(parked.reason, /nextAction.*get_file_metadata/s);
  const before = w.sheetNow();
  assert.match(w.save(w.sheet.id), /^Nothing was written/);
  const refused = w.apply('next', { mode: 'away' });
  assert.deepEqual([refused.ok, refused.missing], [false, ['file']]);
  assert.match(w.save(w.sheet.id), /^Nothing was written/);
  assert.equal(w.sheetNow(), before);
  w.drive(w.sheet.id);
  assert.equal(w.apply('park', { ...park, nextAction: 'Decide', file: 'latest' }).ok, true);
  assert.equal(w.save(w.sheet.id), 'sent');
  assert.equal(w.apply('next', { mode: 'away' }).ok, true);
});

test('behind a save that failed, the next job is not handed out and nothing is written', (t) => {
  const w = batch(t);
  assert.equal(w.apply('block', { site: 'two.example.test' }).ok, true);
  assert.equal(w.save(w.sheet.id, { lost: '429 RESOURCE_EXHAUSTED' }), 'sent');
  const before = w.sheetNow();
  const refused = w.apply('next', { mode: 'away' });
  assert.deepEqual([refused.ok, refused.job, refused.missing], [false, undefined, ['read', 'file']]);
  assert.match(refused.reason, /what `block` wanted saved is not in the Sheet/);
  assert.match(w.save(w.sheet.id), /tapjob:save:again/);
  assert.equal(w.sheetNow(), before);
  assert.equal(w.save(w.sheet.id, { again: true }), 'sent');
  w.drive(w.sheet.id);
  const after = w.apply('next', { mode: 'away', file: 'latest' });
  assert.deepEqual([after.ok, after.job?.url], [true, 'https://one.example.test/jobs/1'], after.reason);
});

test('mail is not called looked at while an earlier save is not in the Sheet', (t) => {
  const w = batch(t);
  const track = (...given) => w.step('tapjob-track/scripts/track.mjs', ...given);
  const beat = track('heartbeat');
  assert.ok(beat.save, beat.reason);
  w.save(w.sheet.id, { lost: '403 PERMISSION_DENIED' });
  const refused = track('reconciled', { search: { complete: true } });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /what `heartbeat` wanted saved is not in the Sheet/);
});

test('a run whose last save never arrived ends itself without the Sheet, and the next one goes on', (t) => {
  const w = batch(t);
  const held = () => localLockHolder(w.sheet.id, { root: w.lockRoot })?.runId;
  assert.ok(w.step(SUBMIT, 'heartbeat').save);
  assert.match(w.save(w.sheet.id, { lost: 'Error: 403 PERMISSION_DENIED' }), /sent/);
  assert.equal(w.step(SUBMIT, 'stop').ok, false);
  assert.equal(held(), w.runId);
  // Also with a read that shows the save is not there, and with one still ready to go.
  const ended = w.step(SUBMIT, 'stopped', { unread: true });
  assert.equal(ended.ok, true, ended.reason);
  assert.equal(held(), undefined);
  const before = w.sheetNow();
  for (const again of [false, true]) assert.match(w.save(w.sheet.id, { again }), /^Nothing was written/);
  assert.equal(w.sheetNow(), before);
  // The next run is told once what is lost.
  const start = () => { w.drive(w.sheet.id); return w.step(SUBMIT, 'start', { file: 'latest', runId: undefined }); };
  const next = start();
  assert.equal(next.ok, true, next.reason);
  assert.match(next.note, /`heartbeat` wanted saved in an earlier run did not arrive.*Tell the person/);
  assert.equal(w.save(w.sheet.id), 'sent');
});

test('a search lets go without the Sheet though its last save never arrived, and clears it when it can', (t) => {
  const w = batch(t);
  assert.equal(w.step(SUBMIT, 'stop').ok, true);
  assert.equal(w.save(w.sheet.id), 'sent');
  assert.equal(w.step(SUBMIT, 'stopped').ok, true);
  const held = () => localLockHolder(w.sheet.id, { root: w.lockRoot })?.runId;
  const search = (step, more) => { w.drive(w.sheet.id); return w.step('tapjob-find/scripts/find.mjs', step, { file: 'latest', ...more }); };
  const begin = () => {
    const found = search('lock');
    assert.equal(found.ok, true, found.reason);
    w.runId = found.runId;
    assert.equal(held(), found.runId);
  };
  begin();
  // Its rows can be read, so the save is sent again first, and the lock here stays for that.
  assert.match(search('unlock').reason, /send it again/);
  assert.equal(held(), w.runId);
  assert.equal(w.save(w.sheet.id, { again: true }), 'sent');
  const cleared = search('unlock');
  assert.equal(cleared.ok, true, cleared.reason);
  assert.equal(held(), undefined, 'let go before the write is handed out');
  // Nobody waits for that save, and the way to clear the lock is said.
  assert.equal(search('verify', { writes: 'latest' }).ok, false, 'not cleared yet');
  for (const step of ['check', 'report']) assert.match(search(step, { summary: {} }).note, new RegExp(`Run .unlock. again with .*${w.runId}`), step);
  assert.match(w.save(w.sheet.id, { again: true }), /^Nothing was written/);
  assert.equal(search('unlock').ok, true);
  assert.equal(w.save(w.sheet.id), 'sent');
  assert.equal(storeOf(w).profile.lock, undefined);

  begin();
  assert.deepEqual([search('unlock', { read: undefined }).missing, held()], [['read'], undefined]);
  assert.match(w.save(w.sheet.id), /^Nothing was written/);
  assert.equal(storeOf(w).profile.lock, undefined);
  begin();
  assert.equal(w.save(w.sheet.id), 'sent');
  assert.equal(search('unlock').ok, true);
  assert.equal(w.save(w.sheet.id), 'sent');
  const checked = search('verify', { writes: 'latest' });
  assert.equal(checked.ok, true, checked.reason);
  assert.equal(checked.save, undefined);
});

test('a step named twice does nothing, and what was ready before it is not sent', (t) => {
  const w = batch(t);
  assert.ok(w.step('tapjob-apply/submit/scripts/submit.mjs', 'heartbeat').save);
  for (const script of ['tapjob-apply/submit/scripts/submit.mjs', 'tapjob-find/scripts/find.mjs']) {
    assert.match(w.step(script, 'heartbeat', { args: ['stop'] }).reason, /named twice/);
    assert.match(w.save(w.sheet.id), /^Nothing was written/);
  }
});

test('a look at the mail that is refused its rows leaves no search of an earlier one', (t) => {
  const w = batch(t);
  const TRACK = 'tapjob-track/scripts/track.mjs';
  const search = { complete: true, from: w.now(), through: w.now() };
  w.drive(w.sheet.id);
  const looked = w.step(TRACK, 'reconcile', { file: 'latest', messages: [], search });
  assert.equal(looked.ok, true, looked.reason);
  if (looked.save) assert.equal(w.save(w.sheet.id), 'sent');
  assert.equal(w.step(TRACK, 'reconcile', { read: 'never-kept', messages: [], search: { ...search, complete: false } }).ok, false);
  w.drive(w.sheet.id);
  assert.deepEqual(w.step(TRACK, 'reconciled', { file: 'latest' }).missing, ['search']);
});

// Every way a save can go wrong, for every kind of step that made it and whoever comes next.
// The agent here knows nothing: it does what the last answer says, and only that. Each way
// ends with the lock free and a new run made, and until then a look at the Sheet always answers.
const FATES = {
  landed: {},
  lost: { lost: 'Error 429 RESOURCE_EXHAUSTED' },
  'answer unknown, not there': { lost: 'x', ended: false, says: 'Error: 503 (timed out)' },
  'answer unknown, but there': { ended: false, says: 'Error: 503 (timed out)' },
  'refused by the person': { lost: 'x', ended: false },
  'never sent': null,
};
const NEXT = {
  'the same session': {}, 'the same session, late': { after: 20 }, 'a new session': { fresh: true }, 'a new session after a crash': { fresh: true, after: 20 },
  'the same session once the run ended itself': { ended: true }, 'a new session once the run ended itself': { ended: true, fresh: true },
};
const MADE_BY = {
  start: { step: 'start' }, heartbeat: { first: 'start', step: 'heartbeat' }, stop: { first: 'start', step: 'stop' },
  lock: { find: true, step: 'lock' }, unlock: { find: true, first: 'lock', step: 'unlock' },
};
const TIME = /\d{4}-\d\d-\d\dT[\d:.]+Z/g;
function agent(t) {
  const w = world(t);
  assert.equal(setup(w).step, 'done');
  [w.sheet] = w.connector.files;
  const home = join(w.root, 'home');
  w.lockRoot = join(w.root, '.tapjob', 'locks');
  mkdirSync(w.lockRoot, { recursive: true });
  w.call = (script, input, args = []) => new Promise((ended, failed) => {
    w.time = Date.now();
    if (input.read) { w.drive(w.sheet.id); w.read(w.sheet.id); }
    const child = spawn(process.execPath, [fileURLToPath(new URL(`../skills/${script}`, import.meta.url)), ...args], { cwd: w.project, env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: w.session } });
    let out = '';
    child.stdout.on('data', (data) => { out += data; });
    child.on('error', failed);
    child.on('close', () => ended(out));
    child.stdin.end(JSON.stringify({ root: w.project, ...input }));
  });
  w.step = async (step, more = {}) => JSON.parse(await w.call(['lock', 'unlock'].includes(step) ? FIND : SUBMIT, { step, file: 'latest', read: 'latest', runId: step === 'start' || step === 'lock' ? undefined : w.runId, ...more }));
  // All that has a time gets older.
  w.age = (minutes) => {
    const old = (at) => new Date(Date.parse(at) - minutes * 60000).toISOString();
    const reads = join(w.project, '.tapjob', 'reads');
    for (const name of readdirSync(reads)) {
      const path = join(reads, name);
      const { mtime } = statSync(path);
      const words = readFileSync(path, 'utf8');
      if (/"at":/.test(words) && !name.endsWith('.json')) writeFileSync(path, words.replace(TIME, old));
      utimesSync(path, mtime, new Date(old(mtime)));
    }
    for (const name of readdirSync(w.lockRoot)) { const { mtime } = statSync(join(w.lockRoot, name)); utimesSync(join(w.lockRoot, name), mtime, new Date(old(mtime))); }
    const cells = rowsOf(w, 'Profile').find(([key]) => key === 'lock') ?? [];
    cells.forEach((cell, i) => { cells[i] = String(cell).replace(TIME, old); });
  };
  // Runs a step until it is done, or until it says that this run is over.
  w.follow = async (step, more = {}, told = [], turns = 1) => {
    assert.ok(turns < 7, `no way on:\n${told.join('\n')}`);
    const answer = await w.step(step, more);
    const { ok, reason = '', note = '', missing } = answer;
    told.push(`${step}: ${ok ? 'ok' : reason.slice(0, 260)} ${note}`);
    const go = () => w.follow(step, more, told, turns + 1);
    if (answer.save) assert.equal(w.save(w.sheet.id), 'sent');
    if (ok) { if (['start', 'lock'].includes(step)) w.runId = answer.runId; return told; }
    const [, minutes] = /Wait (\d) minutes?\./.exec(reason) ?? [];
    if (minutes) { w.age(Number(minutes)); return go(); }
    if (/send it again, with/.test(reason)) {
      assert.equal(w.session, w.maker, 'only the session that made it sends it');
      assert.equal(w.save(w.sheet.id, { again: true }), 'sent');
      w.runId = /go on in that run, with `"runId": "([\w-]+)"/.exec(reason)?.[1] ?? w.runId;
      return go();
    }
    const [, first, run] = /Run `(stopped|unlock)`(?: again)? with `"runId": "([\w-]+)"/.exec(reason + note) ?? [];
    if (first) { w.runId = run; await w.follow(first, {}, told); if (/then `start` again/.test(reason) && step !== 'start') await w.follow('start', {}, told); return go(); }
    const [, anew] = /Run `(\w+)` again first/.exec(reason) ?? [];
    if (anew) { if (anew !== step) await w.follow(anew, {}, told); return go(); }
    if (answer.again) return go();
    if (/can only record what it already did and stop/.test(reason) && step !== 'stop') return w.follow('stop', {}, told);
    if (answer.staleRun) return w.follow(step, { takeover: { runId: answer.staleRun, personConfirmedStopped: true } }, told);
    // It says when that run was last active, and the guides say after how long it is over.
    if (/Another run holds the lock/.test(reason)) { w.age(16); return go(); }
    return assert.fail(`nothing to do (${missing}):\n${told.join('\n')}`);
  };
  return w;
}
for (const [name, { find: isSearch, first, step }] of Object.entries(MADE_BY)) {
  test(`whatever becomes of what ${name} wanted saved, and whoever comes next, there is a way on`, async (t) => {
    const cases = Object.keys(FATES).flatMap((fate) => Object.keys(NEXT).map((who) => [fate, who]));
    const run = async ([fate, who]) => {
      const label = `${fate} · ${who}`;
      const w = agent(t);
      w.maker = w.session;
      if (first) await w.follow(first);
      const made = await w.step(step);
      assert.ok(made.save, `${label}: ${made.reason}`);
      w.runId = made.runId ?? w.runId;
      if (FATES[fate]) assert.equal(w.save(w.sheet.id, FATES[fate]), 'sent', label);
      const { after, fresh, ended } = NEXT[who];
      if (ended) await w.call(isSearch ? FIND : SUBMIT, { step: isSearch ? 'unlock' : 'stopped', unread: true, runId: w.runId });
      if (after) w.age(after);
      if (fresh) w.session = 'session-2';
      const looks = async () => {
        assert.match(await w.call('tapjob-status/scripts/status.mjs', { file: 'latest', read: 'latest' }), /^\*\*Tapjob · Status/, label);
        const report = JSON.parse(await w.call(FIND, { file: 'latest', read: 'latest', summary: {} }, ['report']));
        assert.equal(report.ok, true, `${label}: ${report.reason}`);
      };
      await looks();
      const told = [];
      try {
        // The run goes on where it can, and ends. Then the next one starts and ends.
        const goesOn = !fresh && !ended;
        if (goesOn && isSearch && step === 'lock') await w.follow('unlock', {}, told);
        else if (goesOn && !isSearch) {
          if (step !== 'stop') await w.follow('heartbeat', {}, told);
          if (step !== 'stop' && !told.some((line) => line.startsWith('stop: ok'))) await w.follow('stop', {}, told);
          await w.follow('stopped', {}, told);
        }
        await looks();
        await w.follow('start', {}, told);
        await looks();
        for (const one of ['heartbeat', 'stop', 'stopped']) await w.follow(one, {}, told);
      } catch (error) {
        error.message = `${label}\n${told.join('\n')}\n${error.message}`;
        throw error;
      }
      assert.deepEqual([localLockHolder(w.sheet.id, { root: w.lockRoot }), storeOf(w).profile.lock], [null, undefined], label);
      const isLost = !fate.includes('landed') && !fate.includes('but there');
      const says = told.filter((line) => /in an earlier run did not arrive/.test(line)).length;
      assert.equal(says, isLost && (fresh || ended) && !['stop', 'unlock'].includes(step) ? 1 : 0, `${label}: told once\n${told.join('\n')}`);
      assert.equal(rowsOf(w, 'Profile').filter(([key]) => key === 'lock').length, 1, label);
      assert.deepEqual(readdirSync(join(w.project, '.tapjob', 'reads')).filter((file) => /\.(save|sent)$/.test(file)), [], label);
      if (process.env.SHOW) process.stdout.write(`${name} · ${label}\n  ${told.join('\n  ')}\n`);
    };
    // Several at once: most of the time goes into starting the scripts.
    const lane = async () => { while (cases.length) await run(cases.shift()); };
    await Promise.all(Array.from({ length: 8 }, lane));
  });
}

test('setup clears the lock of a run that died before its save, in a new session, and sends nothing of it', async (t) => {
  const w = agent(t);
  assert.ok((await w.step('start')).save);
  w.session = 'session-2';
  w.age(20);
  const before = JSON.stringify(w.sheet.tabs);
  const next = JSON.parse(await w.call('tapjob-setup/scripts/setup.mjs', {
    project: w.project, capabilities: CAPABILITIES.filter((c) => c !== 'accountMetadata'), interpretsInput: false, name: 'Sam Example', resumeFile: w.resume, resumeName: 'resume.pdf', oldRunStopped: true, file: 'latest', read: 'latest',
  }));
  assert.equal(next.step, 'done', next.screen);
  for (const again of [false, true]) assert.match(w.save(w.sheet.id, { again }), /^Nothing was written/);
  assert.equal(JSON.stringify(w.sheet.tabs), before);
});

test('a result that was not saved before a crash is found again, and nothing is pressed twice', async (t) => {
  for (const [saw, fate] of [[true, null], [true, { lost: 'x', ended: false }], [false, null]]) {
    const w = agent(t);
    const TRACK = 'tapjob-track/scripts/track.mjs';
    const label = `${saw} ${JSON.stringify(fate)}`;
    // The records of the fixtures, on this computer and for this person.
    const all = records();
    const manifest = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
    const resume = join(w.root, 'resume-of-the-fixtures.pdf');
    writeFileSync(resume, 'synthetic resume bytes');
    const at = join(w.project, '.tapjob', 'binding.json');
    const binding = JSON.parse(readFileSync(at, 'utf8'));
    writeFileSync(at, JSON.stringify({ ...binding, profileId: ids.profile, deviceId: ids.device, writerEpoch: 1, resumeFile: resume }));
    manifest.attachments[0].path = resume;
    for (const [tab, list] of Object.entries(all)) w.sheet.tabs.find(({ title }) => title === tab).rows.splice(0, Infinity, ...sheetValues(tab, list));
    const app = manifest.applicationId;
    mkdirSync(join(w.project, 'proof', app), { recursive: true });
    writeFileSync(join(w.project, 'proof', app, 'manifest.json'), JSON.stringify(manifest));
    const given = { applicationId: app, transport: { name: 'practice-form', singleAction: true, automaticRetries: false } };
    const run = async (script, step, more = {}) => {
      const answer = JSON.parse(await w.call(script, { step, file: 'latest', read: 'latest', runId: w.runId, ...more }));
      return answer;
    };
    const saved = async (...args) => {
      const answer = await run(...args);
      assert.equal(answer.ok, true, `${label} ${args[1]}: ${answer.reason}`);
      if (answer.save) assert.equal(w.save(w.sheet.id), 'sent');
      return answer;
    };
    w.runId = (await saved(SUBMIT, 'start', { runId: undefined })).runId;
    await saved(SUBMIT, 'begin', given);
    await saved(SUBMIT, 'record', given);
    assert.equal((await run(SUBMIT, 'dispatch', { ...given, action: 'submit', page: pageOf(manifest) })).act, 'submit');
    // The one press. Then the session is gone, before or after `finish`, and nothing was saved.
    if (saw) assert.ok((await run(SUBMIT, 'finish', { applicationId: app, outcome: { kind: 'nativeSuccess', acknowledgement: 'We received your application' } })).save);
    if (fate) w.save(w.sheet.id, fate);
    const row = () => storeOf(w).applications.find((one) => one.applicationId === app);
    assert.equal(row().state, 'submitting');
    w.session = 'session-2';
    w.age(20);
    const again = async () => { for (const [step, more] of [['begin', given], ['dispatch', { ...given, action: 'submit', page: pageOf(manifest) }]]) assert.notEqual((await run(SUBMIT, step, more)).ok, true, `${label}: ${step}`); };
    await again();
    const { staleRun } = await run(SUBMIT, 'start', { runId: undefined });
    assert.equal(staleRun, w.runId, label);
    const next = await saved(SUBMIT, 'start', { runId: undefined, takeover: { runId: staleRun, personConfirmedStopped: true } });
    w.runId = next.runId;
    assert.deepEqual(next.unfinished?.includes(app), true, label);
    assert.equal(/`finish` wanted saved/.test(next.note), saw, label);
    await again();
    await saved(TRACK, 'reconcile');
    await saved(TRACK, 'reconciled', { search: { complete: false } });
    assert.equal(row().state, saw ? 'submitted' : 'uncertain', label);
    await again();
  }
});

test('a session that lost its run gets it back from any step, and no other session does', (t) => {
  const w = batch(t);
  const { session } = w;
  const lost = (script, step) => { w.drive(w.sheet.id); return w.step(script, step, { runId: undefined, file: 'latest', sources: ['x'], width: 'wide' }); };
  for (const [script, step] of [[SUBMIT, 'heartbeat'], ['tapjob-track/scripts/track.mjs', 'reconcile'], ['tapjob-apply/scripts/apply.mjs', 'next'], [FIND, 'plan']]) {
    const { missing, note } = lost(script, step);
    assert.ok(missing.includes('runId'), step);
    assert.equal(note, `The run of this session is "runId": "${w.runId}".`, step);
  }
  const as = w.runId;
  w.session = 'session-2';
  assert.equal(lost(SUBMIT, 'heartbeat').note, undefined);
  w.session = session;
  assert.equal(w.step(SUBMIT, 'stop', { runId: as }).ok, true);
  assert.equal(w.save(w.sheet.id), 'sent');
  assert.equal(w.step(SUBMIT, 'stopped', { runId: as }).ok, true);
  assert.equal(lost(SUBMIT, 'heartbeat').note, undefined);
});

test('several skills put the same save into one write', async (t) => {
  const w = recent(t);
  w.home = join(w.root, 'home');
  w.lockRoot = join(w.root, '.tapjob', 'locks');
  mkdirSync(w.lockRoot, { recursive: true });
  acquireLocalLock(w.sheet.id, RUN, { root: w.lockRoot });
  for (let round = 0; round < ROUNDS; round += 1) {
    const again = round % 2 === 1;
    wanting(w, `round ${round}`);
    if (again) next(w);
    const event = { ...w.event({ spreadsheetId: w.sheet.id, requests: [again ? SAVE_AGAIN_REQUEST : SAVE_REQUEST] }), hook_event_name: 'PreToolUse', tool_name: SHEETS_WRITE };
    const answers = (await together(w, Array(5).fill(event))).map((one) => JSON.parse(one.out).hookSpecificOutput);
    assert.deepEqual(answers.map(cellsOf), Array(5).fill([`round ${round}`]));
    const made = w.connector.call('update_spreadsheet', answers[0].updatedInput);
    assert.deepEqual((await together(w, Array(5).fill({ ...event, hook_event_name: 'PostToolUse', tool_response: made }))).map((one) => one.out), Array(5).fill(''));
    w.time = Date.now();
    assert.ok(next(w).input);
  }
});

test('tabs, rows and cells go in the order given, as they were typed', () => {
  const ops = [
    { op: 'addTab', tab: 'Jobs' }, { op: 'writeHeader', tab: 'Jobs', header: ['a', 'b'] }, { op: 'appendRows', tab: 'Jobs', rows: [['=1', true], ['', 3]] }, { op: 'appendRows', tab: 'Jobs', rows: [] },
    { op: 'updateCells', cells: [{ ...CELL, value: '' }] },
  ];
  const [add, header, rows, cell, ...more] = requestsFor({ ops }, [{ title: 'Profile', sheetId: 1001 }, { title: 'Notes', sheetId: 2147483647 }]);
  assert.deepEqual(add, { addSheet: { properties: { title: 'Jobs', sheetId: 1002 } } });
  assert.deepEqual([header.updateCells.start, rows.appendCells.sheetId], [{ sheetId: 1002, rowIndex: 0, columnIndex: 0 }, 1002]);
  assert.deepEqual(rows.appendCells.rows, [{ values: [{ userEnteredValue: { stringValue: '=1' } }, { userEnteredValue: { boolValue: true } }] }, { values: [{ userEnteredValue: {} }, { userEnteredValue: { numberValue: 3 } }] }]);
  assert.deepEqual([cell.updateCells.rows, more], [[{ values: [{ userEnteredValue: {} }] }], []]);
  assert.throws(() => requestsFor({ updates: [CELL] }, []), /no tab Profile/);
});

test('whether a save landed is told by what only it can have written', () => {
  const tabs = [{ title: 'Profile', values: [['key', 'value'], ['a', 'old'], ['b', 1], ['c', '']] }];
  const cell = (row, value) => ({ tab: 'Profile', row, column: 1, value });
  const at = '2026-12-25T10:00:00Z';
  const other = (more) => ({ title: 'Other', values: [['a', 'b'], ...more] });
  for (const [name, cells, rows, says, more = []] of [
    ['nothing it changes', [cell(2, 'old')], [['a', 'x']], 'landed'],
    ['all as it was', [cell(2, 'new'), cell(3, 2)], [['a', 'old'], ['b', 1], ['c']], 'lost'],
    ['all as wanted', [cell(2, 'new'), cell(3, 2)], [['a', 'new'], ['b', 2]], 'landed'],
    ['one as wanted by chance', [cell(2, 'new'), cell(3, 2)], [['a', 'new'], ['b', 1]], 'changed'],
    ['one with its own time, the other edited', [cell(2, 'new'), cell(3, at)], [['a', 'mine'], ['b', at]], 'landed'],
    ['its row is gone', [cell(2, 'new')], [['b', 1]], 'changed'],
    ['its row moved', [cell(2, 'new')], [['z', ''], ['a', 'old']], 'changed'],
    ['a line break as Google keeps it', [cell(2, 'x\r\ny')], [['a', 'x\ny']], 'landed'],
    ['a row that is new', [{ tab: 'Profile', rows: [['d', '1']] }], [['a', 'old'], ['d', 'edited']], 'landed'],
    ['a row that is not there', [{ tab: 'Profile', rows: [['d', '1']] }], [['a', 'old']], 'lost'],
    ['a row without an ID that is not there', [{ tab: 'Other', rows: [['x', 1]] }], [], 'lost', []],
    ['a row without an ID, edited since', [{ tab: 'Other', rows: [['x', 1]] }], [], 'changed', [['mine', 1]]],
    ['a new tab', [{ addTab: 'Jobs' }], [], 'lost'],
  ]) assert.equal(landed(partsOf(cells, [...tabs, other([])]), [{ title: 'Profile', values: [['key', 'value'], ...rows] }, other(more)]), says, name);
});

test('what a search wrote is checked without typing it again, and an edit since is left alone', (t) => {
  const w = recent(t);
  const run = (command, more = {}) => {
    w.read(w.sheet.id);
    return find(command, { root: w.project, file: w.file(w.sheet.id), read: 'latest', ...more }, { ...w.env(), project: w.project, onRead: (read) => { w.took = read; } });
  };
  const { writes, runId } = run('lock');
  keepSave({}, { ...writes, writes }, { ...w.env(), project: w.project, taken: w.took, step: 'lock' });
  assert.equal(lastSave(w.project, w.session, w.env()).writes.runId, runId);
  assert.equal(lastSave(w.project, 'session-2', w.env()), null);
  const latest = { writes: 'latest' };
  assert.match(run('verify', latest).reason, /what `lock` wanted saved is not in the Sheet/);
  assert.equal(w.save(w.sheet.id, { again: true }), 'sent');
  const checked = run('verify', latest);
  assert.deepEqual([checked.ok, lastSave(w.project, w.session, w.env())], [true, null], checked.reason);
  // On a new v2 Sheet, verify with writes:'latest' refuses once no open save or ledger remains.
  assert.match(run('verify', latest).reason, /No open save or ledger is stored/);
  assert.match(run('verify', { ...latest, runId }).reason, /No open save or ledger is stored/);
  // On a v1 Sheet, verify with writes:'latest' keeps exact v1 behavior.
  const prof = rowsOf(w, 'Profile');
  const verRow = prof.find((r, i) => i > 0 && r[0] === 'schemaVersion');
  verRow[1] = '1';
  rowsOf(w, 'Jobs')[0] = Object.keys(TABS.Jobs.columns);
  assert.equal(run('verify', latest).ok, true, 'v1: it was seen before, and the run is that of this session');
  assert.equal(run('verify', { ...latest, runId }).ok, true);
});

test('input of a search that is wrong as it stands sends nothing old, and what was right is kept for the run', (t) => {
  const w = recent(t);
  const run = (command, more = {}) => {
    w.read(w.sheet.id);
    return find(command, { root: w.project, file: w.file(w.sheet.id), read: 'latest', ...more }, { ...w.env(), project: w.project, onRead: (read) => { w.took = read; } });
  };
  const { writes, runId } = run('lock');
  keepSave({}, { ...writes, writes }, { ...w.env(), project: w.project, taken: w.took, step: 'lock' });
  const input = { width: 'everything', sources: ['careers'], candidates: [], history: { answered: true, noPriorHistory: true } };
  assert.equal(run('plan', { ...input, runId, width: 'wrong' }).correct, true);
  assert.match(w.save(w.sheet.id), /no step has an answer/);
  assert.match(run('plan', { ...input, runId }).reason, /what `lock` wanted saved is not in the Sheet/);
  assert.equal(w.save(w.sheet.id, { again: true }), 'sent');
  // To check the save behind a refused `plan` never says that all is well.
  assert.equal(run('plan', { ...input, runId, width: 'wrong' }).correct, true);
  for (let i = 0; i < 2; i += 1) {
    const checked = run('verify', { writes: 'latest' });
    assert.deepEqual([checked.ok, checked.correct, /The last `plan` was refused/.test(checked.reason)], [false, true, true], checked.reason);
  }
  // The run was forgotten: what was typed is not lost with it.
  const lost = run('plan', input);
  assert.deepEqual(lost.missing, ['runId']);
  assert.match(lost.reason, /`"corrected": \[\]`/);
  const planned = run('plan', { runId, corrected: [] });
  assert.equal(planned.ok, true, planned.reason);
  // It is of this session, and ends with the run.
  const kept = () => readdirSync(join(w.project, '.tapjob')).filter((name) => ['search.json', 'lists.json'].includes(name));
  assert.deepEqual(kept(), ['search.json']);
  assert.ok(!readFileSync(join(w.project, '.tapjob', 'search.json'), 'utf8').includes(w.session));
  keepSave({}, { ...planned.writes, writes: planned.writes }, { ...w.env(), project: w.project, taken: w.took, step: 'plan' });
  assert.equal(w.save(w.sheet.id), 'sent');
  assert.equal(run('verify', { writes: 'latest' }).ok, true);
  assert.equal(run('unlock', { runId }).ok, true);
  assert.equal(JSON.parse(readFileSync(join(w.project, '.tapjob', 'search.json'), 'utf8')).plan, undefined);
});

test('what Drive said of the file goes to one step, whole or not at all', (t) => {
  const w = recent(t);
  const [META, SHARED] = FILE_READS;
  const said = (tool, id = w.sheet.id) => w.connector.call(tool.replace(/^.*__/, ''), { fileId: id, includeRichMetadata: true });
  const taken = () => next(w, { file: 'latest' }).input;
  const began = (tool, id, answer) => {
    const event = { ...w.event({ fileId: id }, answer), tool_name: tool };
    askFile({ ...event, hook_event_name: 'PreToolUse' }, w.hooks());
    return event;
  };
  const look = (tool, id = w.sheet.id, answer = said(tool, id)) => keepFile(began(tool, id, answer), { ...w.hooks(), wait: 0 })?.hookSpecificOutput.updatedMCPToolOutput;
  for (const tool of FILE_READS) assert.match(look(tool), /^Kept.*"file": "latest"/);
  assert.deepEqual(taken().file, { ...w.file(w.sheet.id) });
  assert.deepEqual([taken().file, taken().accounts], [undefined, undefined], 'once');
  look(META);
  assert.deepEqual(fileLacks(taken().file), ['file.sharedWith']);
  look(SHARED);
  assert.equal(taken().file, undefined);
  // Any step uses it up, also one that is refused or did not ask for it.
  for (const input of [{}, { read: 'none' }]) {
    w.drive(w.sheet.id);
    takeRead({ root: w.project, ...input }, w.env(), { project: w.project });
    assert.equal(taken().file, undefined);
  }
  // Not for another session, not when it is old, and not when half of it is.
  w.drive(w.sheet.id);
  assert.equal(takeFile(w.project, { ...w.env(), session: 'session-2' }).file, undefined);
  w.tick(11);
  assert.equal(taken().file, undefined);
  look(META);
  w.tick(4);
  look(SHARED);
  assert.equal(taken().file, undefined);
  // What the person has to see, such as another file or an error, stays as it was.
  const other = w.connector.add(ME, 'Another');
  assert.equal(look(META, other.id), undefined);
  assert.equal(look(META, w.sheet.id, 'Requested entity was not found.'), undefined);
  assert.equal(look(META, w.sheet.id, JSON.stringify({ id: other.id })), undefined);
  assert.equal(look(SHARED, w.sheet.id, '{}'), undefined);
  // A call that nobody saw begin is not kept, nor one whose answer cannot be written.
  rmSync(join(w.project, '.tapjob', 'reads'), { recursive: true });
  assert.equal(keepFile({ ...w.event({ fileId: w.sheet.id }, said(META)), tool_name: META }, w.hooks()), null);
  const event = began(META, w.sheet.id, said(META));
  const [asked] = readdirSync(join(w.project, '.tapjob', 'reads')).filter((name) => name.endsWith(`${event.tool_use_id}.asked`));
  mkdirSync(join(w.project, '.tapjob', 'reads', asked.replace(/asked$/, 'file')));
  for (const run of ['the one that keeps it', 'the one that repeats']) assert.equal(keepFile(event, { ...w.hooks(), wait: 0 }), null, run);
});

test('an earlier look at the file never stands in for one that failed, or for another Sheet or run', (t) => {
  const w = recent(t);
  const [META, SHARED] = FILE_READS;
  const lost = new Error('transient');
  const taken = () => next(w, { file: 'latest' }).input.file;
  const before = JSON.stringify({ permissions: w.sheet.permissions.slice() });
  w.sheet.permissions.push({ type: 'user', role: 'reader', emailAddress: OTHER });
  for (const answers of [{ [META]: lost, [SHARED]: lost }, { [SHARED]: lost }, { [META]: lost }, { [META]: 'Error: x' }]) {
    w.drive(w.sheet.id, { [SHARED]: before });
    w.drive(w.sheet.id, answers);
    const file = taken();
    assert.equal(file?.permissions?.some((one) => one.emailAddress === OTHER) ?? true, true, Object.keys(answers).join());
  }
  // Only the first half was asked for again.
  w.drive(w.sheet.id, { [SHARED]: before });
  const event = { ...w.event({ fileId: w.sheet.id }), tool_name: META };
  askFile({ ...event, hook_event_name: 'PreToolUse' }, w.hooks());
  keepFile({ ...event, tool_response: w.connector.call('get_file_metadata', { fileId: w.sheet.id, includeRichMetadata: true }) }, w.hooks());
  assert.deepEqual(fileLacks(taken()), ['file.sharedWith']);
  // A run began since.
  w.drive(w.sheet.id);
  acquireLocalLock(w.sheet.id, { deviceId: 'device', runId: 'run-1' }, { root: w.lockRoot });
  assert.equal(taken(), undefined);
  w.drive(w.sheet.id);
  assert.ok(taken());
  // Setup looks at one Sheet, then at another.
  w.open('second');
  const [one, two] = [w.connector.add(ME, 'Tapjob - A (11111111)'), w.connector.add(ME, 'Tapjob - B (22222222)')];
  const pending = (id) => writeFileSync(join(w.project, '.tapjob', 'setup.json'), JSON.stringify({ reading: id }));
  const file = () => takeFile(w.project, w.env()).file;
  pending(one.id);
  w.drive(one.id);
  pending(two.id);
  assert.equal(file(), undefined);
  pending(one.id);
  w.drive(one.id);
  pending(two.id);
  w.drive(two.id, { [SHARED]: lost });
  assert.equal(file()?.permissions, undefined);
  w.drive(two.id);
  assert.equal(file().id, two.id);
});

test('setup may ask for the same look at the file again, and then takes it once', (t) => {
  const w = recent(t);
  w.drive(w.sheet.id);
  const { file, records } = takeFile(w.project, w.env());
  acquireLocalLock(w.sheet.id, { deviceId: 'device', runId: 'run-1' }, { root: w.lockRoot });
  giveBack(w.project, records, w.env());
  assert.deepEqual([takeFile(w.project, w.env()).file, takeFile(w.project, w.env()).file], [file, undefined]);
});

test('a read that names only the Sheet asks for every tab, whole', (t) => {
  const w = finished(t);
  const fill = (tool_input) => w.before({ ...w.event(tool_input), tool_input })?.hookSpecificOutput.updatedInput;
  assert.deepEqual(fill({ spreadsheetId: w.sheet.id }), { spreadsheetId: w.sheet.id, ...ASKED });
  for (const input of [{ spreadsheetId: 'another' }, { spreadsheetId: w.sheet.id, ranges: ['A1:B2'] }, {}, undefined]) assert.equal(fill(input), undefined);
  // Without the hook it shows no row.
  assert.doesNotMatch(w.connector.call('get_spreadsheet', { spreadsheetId: w.sheet.id }), /not a formula|rowData/);
});
