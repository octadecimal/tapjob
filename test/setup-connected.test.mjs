// Setup from start to finish through an offline connector shaped like the real
// apps: two Gmail accounts, no trash or owner fields, paged searches, typed
// cells, exact grids and a limit on reads. The agent below does only what the setup skill says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planSetup, CAPABILITIES, CHECK_TAB } from '../skills/tapjob-setup/scripts/setup.mjs';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';
import { acquireLocalLock } from '../skills/shared/lib/local-lock.mjs';
import { openSheet } from '../skills/shared/lib/context.mjs';
import { encodeRecord } from '../skills/shared/lib/table.mjs';
import { jobRecord, ids, wholeTab } from '../skills/shared/fixtures/records.mjs';
import { createConnector } from '../skills/shared/practice/connector.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { ALL_TAB_NAMES, TAB_NAMES } from '../skills/shared/lib/schema.mjs';
import { formatHistoryRows } from '../skills/shared/lib/history-events.mjs';

const ME = 'person@example.test';
const WORK = 'work@example.test';
const permission = { enabled: true, jurisdictions: 'any', recipients: 'any' };
const REPLIES = {
  answers: {
    1: ['Example Analyst'], 2: ['Remote'], 3: 'none', 4: { amount: 85000, currency: 'USD', period: 'year', basis: 'base' },
    5: { US: 'Yes', CA: 'No' }, 6: { US: 'No', CA: 'Yes' }, 7: { US: '=not a formula' }, 8: { startDate: '2027-01-04', relocate: 'No', excluded: [] }, 9: [], 10: 'decline', 11: { phone: null, city: null, state: null, country: null },
  },
  permissions: { standardConsent: permission, emailVerification: permission, emailApplication: permission, coverLetter: permission },
  alerts: { linkedin: { outcome: 'skipped' }, indeed: { outcome: 'verified', seenInList: true } },
};
const CHOSEN = { ...REPLIES, useAccount: ME };
const STOPPED = { ...CHOSEN, oldRunStopped: true };
// What the person says only when asked, and the question it answers.
const WHEN_ASKED = { useAccount: 'account', noSheetInDrive: 'sheetMissing' };

class Lost extends Error {}
const WRITES = ['google_drive_create_file', 'google_drive_batch_update_spreadsheet'];

function world(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-connected-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const resume = join(root, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const w = {
    root, resume, lockRoot: join(root, 'locks'), time: Date.parse('2026-12-24T18:00:00Z'), writes: 0, stopAt: Infinity, landed: false,
    now: () => new Date(w.time).toISOString().replace(/\.\d+Z$/, 'Z'),
    tick: (minutes) => { w.time += minutes * 60000; },
    // A project folder of its own on the same machine.
    open(name) {
      w.project = join(root, name);
      mkdirSync(join(w.project, '.tapjob'), { recursive: true });
      writeFileSync(join(w.project, '.tapjob', 'install.json'), JSON.stringify({ revision: 'a'.repeat(40), entries: { shared: true, 'tapjob-setup': true } }));
    },
    local(name) {
      const path = join(w.project, '.tapjob', name);
      return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
    },
    locks: () => (existsSync(w.lockRoot) ? readdirSync(w.lockRoot) : []),
  };
  w.open('project');
  w.connector = createConnector({
    clock: () => w.time,
    gmail: [{ link_id: 'g-work', address: WORK }, { link_id: 'g-me', address: ME }],
    drive: [{ link_id: 'd-me', address: ME }],
    around(name, run) {
      if (!WRITES.includes(name)) return run();
      w.writes += 1;
      if (w.writes !== w.stopAt) return run();
      if (w.landed) run();
      throw new Lost();
    },
    ...options,
  });
  w.gmail = options.gmail?.map((l) => l.link_id) ?? ['g-work', 'g-me'];
  return w;
}

// Tab names, numeric IDs and grid sizes.
const gridsOf = (w, link_id, spreadsheetId) => w.connector.call('google_drive_get_spreadsheet_metadata', { link_id, spreadsheetId })
  .sheets.map(({ properties: p }) => ({ title: p.title, sheetId: p.sheetId, rows: p.gridProperties.rowCount }));

// The documented way: grid sizes, every tab in one call, grid sizes again.
function readTabs(w, link_id, spreadsheetId, wanted, between = () => {}) {
  const before = gridsOf(w, link_id, spreadsheetId);
  const names = wanted.filter((name) => before.some((g) => g.title === name));
  const rowsOfTab = (list, name) => list.find((g) => g.title === name)?.rows;
  const { valueRanges } = w.connector.call('google_drive_get_spreadsheet_ranges', {
    link_id, spreadsheetId, ranges: names.map((name) => `'${name}'!A1:Z${rowsOfTab(before, name)}`), valueRenderOption: 'UNFORMATTED_VALUE',
  });
  between();
  const after = gridsOf(w, link_id, spreadsheetId);
  return {
    tabNames: before.map((g) => g.title),
    tabs: Object.fromEntries(names.map((name, i) => [name, {
      pages: [{ startRow: 1, count: rowsOfTab(before, name), values: valueRanges[i].values, more: false, grid: { before: rowsOfTab(before, name), after: rowsOfTab(after, name) } }],
    }])),
  };
}

// On a rate limit: wait, then do the whole read again.
function patiently(w, read) {
  for (let tries = 0; tries < 5; tries += 1) {
    try {
      return read();
    } catch (error) {
      if (!error.message.startsWith('HTTP 429')) throw error;
      w.waits = (w.waits ?? 0) + 1;
      w.tick(1);
    }
  }
  throw new Error('Still limited');
}

const typed = (value) => ({ userEnteredValue: value === '' ? {} : { [{ string: 'stringValue', boolean: 'boolValue', number: 'numberValue' }[typeof value]]: value } });

// One session. It forgets everything when it ends, the runId included. `ahead`
// is what it sends without having been asked.
function session(w, person = {}, { runId, override = {}, ahead = {}, onOp, onResult, between, spoil } = {}) {
  const { call } = w.connector;
  let id = runId;
  let known = {};
  const asked = new Set();
  const linkFor = (account) => {
    assert.equal(call('google_drive_get_profile', {}).emailAddress, account);
    return w.connector.driveLink();
  };
  const searchAll = (link_id, query) => {
    const pages = [];
    let pageToken = null;
    do {
      const answer = call('google_drive_search', { link_id, query, ...(pageToken ? { pageToken } : {}) });
      pages.push({ pageToken, files: answer.files, nextPageToken: answer.nextPageToken ?? null });
      pageToken = answer.nextPageToken;
    } while (pageToken);
    return { query, pages };
  };
  const both = (link, queries) => ({ active: searchAll(link, queries.active), trashed: searchAll(link, queries.trashed) });
  const write = (link_id, op) => {
    if (op.op === 'createSheet') return call('google_drive_create_file', { link_id, title: op.title, mimeType: 'application/vnd.google-apps.spreadsheet' });
    const grid = (name) => patiently(w, () => gridsOf(w, link_id, op.sheetId)).find((t) => t.title === name).sheetId;
    const rows = (list) => list.map((row) => ({ values: row.map(typed) }));
    const requests = {
      addTab: () => [{ addSheet: { properties: { title: op.tab } } }],
      writeHeader: () => [{ updateCells: { start: { sheetId: grid(op.tab), rowIndex: 0, columnIndex: 0 }, rows: rows([op.header]), fields: 'userEnteredValue' } }],
      appendRows: () => [{ appendCells: { sheetId: grid(op.tab), rows: rows(op.rows), fields: 'userEnteredValue' } }],
      updateCells: () => op.cells.map((c) => ({ updateCells: { start: { sheetId: grid(c.tab), rowIndex: c.row - 1, columnIndex: c.column }, rows: rows([[c.value]]), fields: 'userEnteredValue' } })),
    }[op.op]();
    return call('google_drive_batch_update_spreadsheet', { link_id, spreadsheetId: op.sheetId, requests });
  };

  for (let i = 0; i < 300; i += 1) {
    const input = {
      project: w.project, runId: id, capabilities: [...CAPABILITIES], interpretsInput: false,
      accounts: {
        gmail: w.gmail.map((l) => call('gmail_get_profile', { link_id: l }).emailAddress),
        drive: [call('google_drive_get_profile', {}).emailAddress],
      },
      name: 'Sam O\'Example', resumeFile: w.resume, resumeName: 'resume.pdf', facts: { stated: { name: 'Sam O\'Example' }, provisional: {} }, timeZone: 'America/Los_Angeles',
      ...Object.fromEntries(Object.entries(person).filter(([key]) => !WHEN_ASKED[key] || asked.has(WHEN_ASKED[key]))), ...ahead, ...known, ...override,
    };
    spoil?.(input);
    const result = planSetup(JSON.parse(JSON.stringify(input)), { lockRoot: w.lockRoot, now: w.now() });
    id = result.runId;
    onResult?.(result);
    if (result.step === 'ask' && !asked.has(result.ask) && Object.entries(WHEN_ASKED).some(([key, ask]) => ask === result.ask && key in person)) {
      asked.add(result.ask);
      continue;
    }
    if (['again', 'proof'].includes(result.need)) {
      known = {};
      continue;
    }
    if (result.step === 'need') {
      const link = linkFor(result.account);
      if (result.need === 'found' && !result.sheetIds) known.found = { searches: both(link, result.queries), files: [] };
      else if (result.need === 'found') known.found.files = result.sheetIds.map((fileId) => call('google_drive_get_file_metadata', { link_id: link, fileId }));
      else if (result.read === 'metadata') {
        const file = call('google_drive_get_file_metadata', { link_id: link, fileId: result.sheetId });
        const name = `name = '${file.title.replace(/[\\']/g, '\\$&')}'`;
        const file2 = { ...file, searches: both(link, { active: `${name} and trashed = false`, trashed: `${name} and trashed = true` }) };
        known = { ...known, file: file2 };
      } else if (result.read === 'rows') {
        Object.assign(known, patiently(w, () => readTabs(w, link, result.sheetId, result.tabs, between)));
      } else return result;
      continue;
    }
    if (result.step !== 'do') return result;
    for (const op of result.ops) {
      onOp?.(op);
      write(linkFor(result.account), op);
    }
    known = {};
  }
  throw new Error('Setup did not settle.');
}

const rowsOf = (w, name, file = w.connector.files[0]) => file.tabs.find((tab) => tab.title === name)?.rows ?? [];
const storeOf = (w) => loadStore({ tabs: Object.fromEntries(ALL_TAB_NAMES.map((name) => [name, wholeTab(rowsOf(w, name))])) });
const blank = (rows) => rows.every((row) => row.every((cell) => cell === ''));

function assertFinished(w, name = '') {
  assert.equal(w.connector.files.length, 1, `${name}: one Sheet`);
  const store = storeOf(w);
  assert.equal(store.profile.setupComplete, true, name);
  assert.equal(store.profile.mailbox, ME, name);
  assert.equal(store.profile.lock, undefined, name);
  assert.equal(store.answers.find((a) => a.scope.field === 'citizenship').value, '=not a formula', name);
  assert.ok(blank(rowsOf(w, CHECK_TAB)), `${name}: no check text left`);
  for (const tab of ALL_TAB_NAMES) assert.ok(!JSON.stringify(rowsOf(w, tab)).includes('=1+1'), `${name}: ${tab}`);
  assert.equal(new Set(rowsOf(w, 'Answers').slice(1).map((r) => r[0])).size, rowsOf(w, 'Answers').length - 1, name);
  assert.ok(blank(w.connector.files[0].tabs[0].rows), `${name}: the default tab is left alone`);
  assert.deepEqual(w.locks(), [], `${name}: locks`);
  assert.equal(w.local('setup.json'), null, name);
  const creating = join(w.root, 'creating');
  assert.deepEqual(existsSync(creating) ? readdirSync(creating) : [], [], `${name}: no Sheet is waited for`);
}

test('asks once which account to use, then finishes with only that account', (t) => {
  const w = world(t);
  const asked = session(w, REPLIES);
  assert.deepEqual([asked.step, asked.ask], ['ask', 'account']);
  assert.match(asked.screen, /\| person\\@example\.test \| Gmail and Drive \|\n\| work\\@example\.test \| Gmail only \|/);
  assert.equal(w.connector.files.length, 0);
  assert.equal(w.writes, 0);
  assert.equal(w.local('setup.json'), null, 'nothing is chosen for the person');

  const done = session(w, REPLIES, { runId: asked.runId, ahead: { useAccount: ME } });
  assert.equal(done.step, 'done', done.screen);
  assertFinished(w);
  const used = w.connector.log.filter(({ name }) => /^google_drive/.test(name) && name !== 'google_drive_get_profile');
  assert.deepEqual([...new Set(used.map(({ input }) => input.link_id))], ['d-me']);

  // A new session is not asked again, and writes nothing.
  const count = w.writes;
  assert.equal(session(w).step, 'done');
  assert.equal(w.writes, count);
});

test('accepts only an exact address that both apps have, and never the only match by itself', (t) => {
  for (const useAccount of [WORK, 'Person@example.test', 'per.son@example.test', 'person+jobs@example.test', ` ${ME}`, '', null, [ME], 'stranger@example.test']) {
    const w = world(t);
    const result = session(w, { ...REPLIES, useAccount });
    assert.equal(result.step, 'blocked', JSON.stringify(useAccount));
    assert.equal(w.connector.files.length, 0);
    assert.equal(w.local('setup.json'), null);
  }
  const apart = world(t, { drive: [{ link_id: 'd-x', address: 'third@example.test' }] });
  assert.equal(session(apart, CHOSEN).step, 'blocked');
  assert.equal(apart.local('setup.json'), null);
  const twice = world(t, { gmail: [{ link_id: 'a', address: ME }, { link_id: 'b', address: ME }] });
  assert.equal(session(twice, CHOSEN).step, 'blocked');
  // One account in each app needs no question, but a different choice is refused.
  const single = { gmail: [{ link_id: 'g', address: ME }], drive: [{ link_id: 'd', address: ME }] };
  assert.equal(session(world(t, single), REPLIES).step, 'done');
  assert.equal(session(world(t, single), REPLIES, { ahead: { useAccount: WORK } }).step, 'blocked');
  // An app that does show several: the person's choice decides.
  const w = world(t);
  const both = { override: { accounts: { gmail: [WORK, ME], drive: [ME, WORK] } } };
  assert.equal(session(w, REPLIES, both).ask, 'account');
  assert.equal(session(w, CHOSEN, both).step, 'done');
  assert.equal(w.connector.files[0].permissions[0].emailAddress, ME);
});

test('Drive shows one account, and the way to another is to switch Drive', (t) => {
  const two = [{ link_id: '1', address: WORK }, { link_id: '2', address: ME }];
  const w = world(t, { gmail: two, drive: two });
  const asked = session(w, REPLIES);
  assert.match(asked.screen, /\| work\\@example\.test \| Gmail and Drive \|\n\| person\\@example\.test \| Gmail only \|/);
  assert.match(asked.screen, /connect it in the Drive app first/);
  const refused = session(w, CHOSEN);
  assert.equal(refused.step, 'blocked');
  assert.match(refused.screen, /connect it in the Drive app first/i);
  w.connector.useDrive('2');
  // Another list than the one shown, so it is shown again.
  assert.equal(session(w, REPLIES, { ahead: { useAccount: ME } }).ask, 'account');
  assert.equal(session(w, REPLIES, { ahead: { useAccount: ME } }).step, 'done');
  assertFinished(w);
  // Switched back later: nothing is read or written with the wrong account.
  w.connector.useDrive('1');
  const count = w.connector.log.length;
  const switched = session(w);
  assert.equal(switched.step, 'blocked');
  assert.match(switched.screen, /Connect the account used for setup/);
  assert.ok(w.connector.log.slice(count).every(({ name }) => /get_profile$/.test(name)));
});

test('a chosen account counts only after exactly this list was shown', (t) => {
  const w = world(t);
  const ahead = { useAccount: ME };
  const shown = (gmail) => session(w, REPLIES, { ahead, override: { accounts: { gmail, drive: [ME] } } });
  assert.equal(shown([WORK, ME]).ask, 'account', 'never asked');
  assert.equal(w.local('setup.json'), null);
  assert.equal(w.connector.files.length, 0);
  assert.equal(shown([WORK, ME, 'third@example.test']).ask, 'account', 'one more than was shown');
  assert.equal(shown([WORK, ME]).ask, 'account', 'one fewer');
  // The order the app lists them in does not matter.
  assert.equal(shown([ME, WORK]).step, 'done');
  assert.equal(w.local('accounts-shown.json'), null);
  assertFinished(w);
});

test('the account is saved before the first search, and only starting over changes it', (t) => {
  const two = [{ link_id: '1', address: ME }, { link_id: '2', address: WORK }];
  for (const [person, gmail] of [[REPLIES, ['1']], [CHOSEN, ['1', '2']]]) {
    const w = world(t, { gmail: two, drive: two });
    w.gmail = gmail;
    w.connector.add(ME, 'Tapjob - Sam (0a0a0a0a)');
    let saved;
    w.connector.call = ((call) => (name, input) => {
      if (name === 'google_drive_search') saved ??= w.local('setup.json').mailbox;
      return call(name, input);
    })(w.connector.call);
    assert.equal(session(w, person).ask, 'existingSheet');
    assert.equal(saved, ME, 'before the first search');
    // Now the other account is the only one connected.
    w.gmail = ['2'];
    w.connector.useDrive('2');
    const refused = session(w, REPLIES);
    assert.equal(refused.step, 'blocked');
    assert.match(refused.screen, /Connect the account used for setup/);
    assert.match(refused.screen, /start setup over/);
    assert.equal(w.connector.files.length, 1);
    // Their word starts it over, once, and the flag can stay in the input.
    const over = session(w, REPLIES, { ahead: { startOver: true } });
    assert.equal(over.ask, 'startedOver');
    assert.equal(w.local('setup.json'), null);
    assert.equal(session(w, REPLIES).step, 'done');
    assert.equal(w.connector.files[1].permissions[0].emailAddress, WORK);
    // With a Sheet, there is nothing to start over.
    const bound = session(w, REPLIES, { ahead: { startOver: true } });
    assert.equal(bound.step, 'blocked');
    assert.equal(w.connector.files.length, 2);
    assert.equal(session(w).step, 'done');
  }
});

test('starting over waits for a Sheet that was asked for', (t) => {
  for (const landed of [true, false]) {
    const w = world(t);
    Object.assign(w, { stopAt: 1, landed });
    assert.throws(() => session(w, CHOSEN), Lost);
    const ahead = { startOver: true };
    assert.equal(session(w, STOPPED, { ahead }).step, 'blocked', 'the run may still be going');
    w.tick(20);
    assert.equal(session(w, REPLIES, { ahead }).ask, 'oldRunStopped');
    const looked = session(w, STOPPED, { ahead });
    assert.equal(looked.ask, 'sheetMissing');
    assert.ok(w.local('setup.json').createRequestedBy);
    if (landed) {
      // They found it, and go on with it.
      assert.equal(session(w, STOPPED).step, 'done');
      assertFinished(w);
    } else {
      assert.equal(session(w, { ...STOPPED, noSheetInDrive: true }, { ahead }).ask, 'startedOver');
      assert.equal(w.local('setup.json'), null);
      assert.equal(session(w, CHOSEN).step, 'done');
      assertFinished(w);
    }
  }
});

test('a second folder makes no Sheet while the first one’s is unresolved', (t) => {
  for (const landed of [true, false]) {
    const w = world(t);
    Object.assign(w, { stopAt: 1, landed });
    assert.throws(() => session(w, CHOSEN), Lost);
    const first = w.project;
    const name = w.local('setup.json').profileId.slice(0, 8);
    // Drive does not list the new file yet.
    const [file] = w.connector.files;
    if (landed) w.connector.files.pop();
    w.open('second');
    w.tick(20);
    for (const person of [CHOSEN, STOPPED, { ...STOPPED, noSheetInDrive: true }]) {
      const refused = session(w, person);
      assert.equal(refused.step, 'blocked');
      assert.match(refused.screen, /Another Tapjob folder/);
      assert.match(refused.screen, /project/, 'names the folder');
      assert.match(refused.screen, /start setup over/);
    }
    assert.equal(w.connector.files.length, 0);
    assert.equal(w.writes, 1);

    if (landed) {
      w.connector.files.push(file);
      assert.equal(session(w, CHOSEN).ask, 'existingSheet');
      w.project = first;
      assert.equal(session(w, STOPPED).step, 'done');
      assertFinished(w);
      continue;
    }
    // The first folder is gone, so the person looks in Drive.
    renameSync(first, join(w.root, 'elsewhere'));
    const asked = session(w, STOPPED);
    assert.equal(asked.ask, 'sheetMissing');
    assert.match(asked.screen, new RegExp(name));
    assert.equal(session(w, { ...STOPPED, noSheetInDrive: true }).step, 'done');
    assertFinished(w);
    // Back again, the first one finds the Sheet and makes none.
    w.project = join(w.root, 'elsewhere');
    assert.equal(session(w, { ...STOPPED, noSheetInDrive: true }).ask, 'existingSheet');
    assert.equal(w.connector.files.length, 1);
  }
});

test('the first folder starting over lets the second one go on', (t) => {
  const w = world(t);
  Object.assign(w, { stopAt: 1 });
  assert.throws(() => session(w, CHOSEN), Lost);
  w.tick(20);
  assert.equal(session(w, { ...STOPPED, noSheetInDrive: true }, { ahead: { startOver: true } }).ask, 'startedOver');
  w.open('second');
  assert.equal(session(w, CHOSEN).step, 'done');
  assertFinished(w);
});

test('two folders at once make one Sheet, whichever read Drive first', (t) => {
  const w = world(t);
  const first = w.project;
  // The second folder has searched and is about to go on when the first finishes.
  const { call } = w.connector;
  let searches = 0;
  w.open('second');
  w.connector.call = (name, input) => {
    const answer = call(name, input);
    if (name === 'google_drive_search' && (searches += 1) === 2) {
      w.project = first;
      assert.equal(session(w, CHOSEN).step, 'done');
      w.project = join(w.root, 'second');
    }
    return answer;
  };
  assert.equal(session(w, CHOSEN).ask, 'existingSheet');
  assert.equal(w.connector.files.length, 1);
});

test('a word that there is no Sheet is good for one new Sheet', (t) => {
  const w = world(t);
  Object.assign(w, { stopAt: 1 });
  assert.throws(() => session(w, CHOSEN), Lost);
  w.tick(20);
  // Never asked for, so never taken.
  assert.equal(session(w, STOPPED, { ahead: { noSheetInDrive: true } }).ask, 'sheetMissing');
  // The new Sheet is not listed yet when Drive is searched again.
  const { call } = w.connector;
  w.connector.call = (name, input) => (name === 'google_drive_search' ? { files: [] } : call(name, input));
  assert.equal(session(w, STOPPED, { ahead: { noSheetInDrive: true } }).ask, 'sheetMissing');
  assert.equal(w.connector.files.length, 1);
  w.connector.call = call;
  assert.equal(session(w, STOPPED).step, 'done');
  assertFinished(w);
});

test('a found Sheet is judged by its own metadata and by exactly one search', (t) => {
  const reach = [{ type: 'user', role: 'owner', emailAddress: ME }];
  const cases = {
    'listed as in the trash too': (w) => { w.both = true; },
    'called something else in the results': (w) => { w.rename = 'Tapjob - Renamed'; },
    'an owner whose account is deleted': (w) => { w.connector.files[0].permissions = [{ ...reach[0], deleted: true }]; },
  };
  for (const [name, change] of Object.entries(cases)) {
    const w = world(t);
    w.connector.add(ME, 'Tapjob - Sam (0a0a0a0a)');
    change(w);
    const { call } = w.connector;
    w.connector.call = (tool, input) => {
      const query = w.both ? input.query?.replace('trashed = true', 'trashed = false') : input.query;
      const answer = call(tool, { ...input, ...(query ? { query } : {}) });
      if (tool === 'google_drive_search' && w.rename) for (const f of answer.files) f.title = w.rename;
      return answer;
    };
    const result = session(w, CHOSEN);
    assert.equal(result.step, 'blocked', name);
    assert.equal(w.connector.files.length, 1, name);
  }
  // A result without a title does not hide the real one, whatever it is.
  for (const [title, step] of [['My taxes', 'done'], ['Tapjob - Sam (0a0a0a0a)', 'ask']]) {
    const w = world(t);
    w.connector.add(ME, title);
    const { call } = w.connector;
    w.connector.call = (tool, input) => {
      const answer = call(tool, input);
      if (tool === 'google_drive_search' && input.query.includes('contains') && input.query.endsWith('false')) {
        return { ...answer, files: [...answer.files.filter((f) => f.id !== 'practice-file-1'), ...(input.pageToken ? [] : [{ id: 'practice-file-1' }])] };
      }
      return answer;
    };
    const result = session(w, CHOSEN);
    assert.equal(result.step, step, title);
    if (step === 'ask') assert.equal(result.ask, 'existingSheet');
  }
});

test('a bare list of Sheets is no search, so nothing is made on it', (t) => {
  for (const title of [undefined, 'Tapjob - Sam (0a0a0a0a)']) {
    const w = world(t);
    if (title) w.connector.add(ME, title);
    for (const found of [[], title ? [{ id: 'practice-file-1', title, owner: ME, sharedWith: [], trashed: false }] : []]) {
      const results = [];
      assert.throws(() => session(w, CHOSEN, { override: { found }, onResult: (r) => results.push(r) }));
      assert.deepEqual([...new Set(results.slice(-20).map((r) => `${r.step} ${r.need}`))], ['need found']);
      assert.equal(w.writes, 0);
    }
  }
});

test('a tab that changed during the read is read again before the person hears of it', (t) => {
  const w = world(t);
  assert.equal(session(w, { ...CHOSEN, alerts: {} }).ask, 'alerts');
  const grow = () => {
    const jobs = w.connector.files[0].tabs.find((tab) => tab.title === 'Jobs');
    jobs.rowCount += 1;
  };
  let left = 2;
  const between = () => { if (left > 0) { left -= 1; grow(); } };
  assert.equal(session(w, REPLIES, { between }).step, 'done');
  assert.equal(left, 0);
  const { writes } = w;
  const seen = [];
  const stuck = session(w, { answers: { 1: ['Another Title'] } }, { between: grow, onResult: (r) => { if (r.need === 'again' || r.step !== 'need') seen.push([r.step, r.need, r.reason]); } });
  const again = ['need', 'again', 'The Jobs tab changed during the read. Read all step inputs again, then retry.'];
  assert.deepEqual(seen, [again, again, ['blocked', undefined, undefined]], 'the script counts');
  assert.match(stuck.screen, /Jobs tab changed during the read/);
  assert.match(stuck.screen, /Stop editing the Sheet/);
  assert.equal(w.writes, writes);
  assert.equal(w.local('setup-reads.json'), null);
  assert.deepEqual(w.locks(), []);
  assert.equal(session(w).step, 'done');
});

test('only failed reads in a row count towards the limit', (t) => {
  const w = world(t);
  let reads = 0;
  // Two of every three reads fail, all through setup.
  const between = () => { reads += 1; if (reads % 3) for (const tab of w.connector.files[0].tabs) tab.rowCount += 1; };
  assert.equal(session(w, CHOSEN, { between }).step, 'done');
  assert.ok(reads > 9, `${reads}`);
  assertFinished(w);
});

test('a run that cannot read keeps its locks while it tries, and then ends without stranding one', (t) => {
  const missingGrid = (input) => { for (const { pages } of Object.values(input.tabs ?? {})) delete pages[0].grid; };
  const profile = (w) => rowsOf(w, 'Profile').some((r) => r[0] === 'lock' && r[1] !== '');
  // At every write of setup, the reads after it stop proving anything.
  const whole = world(t);
  session(whole, CHOSEN);
  let kept = 0;
  for (let at = 3; at <= whole.writes; at += 1) {
    for (const spoil of [missingGrid, (input) => { if (input.tabs?.Jobs) input.tabs.Jobs.pages[0].grid.after += 1; }]) {
      const w = world(t);
      const held = [];
      let locks = [];
      const stopped = session(w, CHOSEN, {
        spoil: (input) => { if (w.writes >= at) { spoil(input); locks = w.locks(); } },
        onResult: (r) => { if (['again', 'proof'].includes(r.need)) { held.push(r); assert.deepEqual(w.locks(), locks, `${at}: ${r.need}`); } },
      });
      const name = `write ${at}, ${spoil === missingGrid ? 'no grid' : 'changed'}`;
      if (!held.length) continue;
      assert.equal(stopped.step, 'blocked', name);
      assert.equal(held.length, 2, name);
      if (spoil === missingGrid) {
        assert.equal(held[0].need, 'proof', name);
        assert.match(held[0].reason, /tab was not read to the end: .*grid row count from before and after/, name);
        assert.doesNotMatch(stopped.screen, /Stop editing/, name);
      } else assert.equal(held[0].need, 'again', name);
      if (profile(w)) {
        kept += 1;
        assert.equal(w.locks().length, 1, `${name}: both locks or none`);
        assert.match(stopped.screen, /in this thread/, name);
        assert.match(stopped.screen, /15 minutes/, name);
      }
      if (at % 2) assert.equal(session(w, REPLIES, { runId: stopped.runId }).step, 'done', `${name}: same thread`);
      else {
        w.tick(20);
        assert.equal(session(w, STOPPED).step, 'done', `${name}: a new thread`);
      }
      assertFinished(w, name);
    }
  }
  assert.ok(kept > 2, `${kept} with a Sheet lock`);
});

test('any other stop keeps this machine’s lock while the Sheet shows the run', (t) => {
  const w = world(t);
  assert.equal(session(w, { ...CHOSEN, alerts: {} }).ask, 'alerts');
  const claimed = () => rowsOf(w, 'Profile').some((r) => r[0] === 'lock' && r[1] !== '');
  // Shared with someone right after the Sheet lock was claimed.
  const stopped = session(w, REPLIES, { spoil: (input) => { if (claimed() && input.file) input.file.shared = true; } });
  assert.equal(stopped.step, 'blocked');
  assert.match(stopped.screen, /shared/);
  assert.ok(claimed());
  assert.equal(w.locks().length, 1);
  assert.match(stopped.screen, /in this thread/);
  assert.equal(session(w, REPLIES, { runId: stopped.runId }).step, 'done');
  assertFinished(w);
});

test('using an existing Sheet leaves no lock and no waiting record behind', (t) => {
  const w = world(t);
  assert.equal(session(w, CHOSEN).step, 'done');
  const [{ id }] = w.connector.files;
  // This folder asked for a Sheet of its own and never saw it.
  w.open('second');
  const { files } = w.connector;
  const [file] = files.splice(0, 1);
  Object.assign(w, { stopAt: w.writes + 1 });
  assert.throws(() => session(w, CHOSEN), Lost);
  files.push(file);
  assert.equal(w.locks().length, 1);
  assert.equal(readdirSync(join(w.root, 'creating')).length, 1);
  const person = { ...REPLIES, useExisting: id };
  assert.equal(session(w, person).step, 'blocked', 'the run that asked may still be going');
  assert.equal(w.local('binding.json'), null);
  w.tick(20);
  assert.equal(session(w, person).ask, 'oldRunStopped');
  const bound = session(w, { ...person, oldRunStopped: true });
  assert.match(bound.screen, /[Aa]nother machine is the writer/);
  assert.equal(w.local('binding.json').sheetId, id);
  assert.deepEqual(w.locks(), []);
  assert.deepEqual(readdirSync(join(w.root, 'creating')), []);
});

test('a damaged record on this machine stops setup by name, before anything is made', (t) => {
  const creating = (w) => join(w.root, 'creating', readdirSync(join(w.root, 'creating'))[0]);
  const ready = () => {
    const w = world(t);
    Object.assign(w, { stopAt: 1 });
    assert.throws(() => session(w, CHOSEN), Lost);
    w.tick(20);
    return w;
  };
  const damage = ['{}', 'null', '[]', '', '{"folder":"x"', JSON.stringify({ folder: 7, profileId: ids.profile }), JSON.stringify({ folder: 'relative', profileId: ids.profile }), JSON.stringify({ folder: tmpdir(), profileId: 'x' })];
  for (const text of damage) {
    const w = ready();
    const file = creating(w);
    writeFileSync(file, text);
    w.open('second');
    for (const ahead of [{}, { startOver: true }]) {
      const result = session(w, { ...STOPPED, noSheetInDrive: true }, { ahead });
      if (ahead.startOver && !w.local('setup.json')) continue;
      assert.equal(result.step, 'blocked', text);
      assert.ok(result.screen.replaceAll('\\', '').includes(file.split(/[\\/]/).at(-1)), `${text}: names the file`);
      assert.match(result.screen, /delete/);
    }
    assert.equal(w.connector.files.length, 0, text);
    assert.equal(readFileSync(file, 'utf8'), text);
    rmSync(file);
    assert.equal(session(w, STOPPED).step, 'done', 'the way out');
  }
  // The other folder's own record is damaged: it may still be waiting.
  for (const text of ['{}', 'null', '{"profileId":3}']) {
    const w = ready();
    writeFileSync(join(w.project, '.tapjob', 'setup.json'), text);
    assert.match(session(w, STOPPED).screen, /setup\.json/);
    w.open('second');
    assert.match(session(w, STOPPED).screen, /Another Tapjob folder/, text);
  }
  const fields = {
    'setup.json': { profileId: 'x', deviceId: null, mailbox: 7, createRequestedBy: 7, lookedFor: 'x' },
    'binding.json': { profileId: 'x', deviceId: 7, mailbox: null, sheetId: 7, writerEpoch: '1' },
  };
  for (const [name, changes] of Object.entries(fields)) {
    for (const [field, value] of Object.entries(changes)) {
      const w = ready();
      if (name === 'binding.json') session(w, { ...STOPPED, noSheetInDrive: true });
      writeFileSync(join(w.project, '.tapjob', name), JSON.stringify({ ...w.local(name), [field]: value }));
      const { writes } = w;
      const result = session(w, STOPPED);
      assert.equal(result.step, 'blocked', `${name} ${field}`);
      assert.ok(result.screen.includes(name), `${name} ${field}: ${result.screen}`);
      assert.equal(w.writes, writes);
    }
  }
  // Only asked again.
  const w = world(t);
  assert.equal(session(w, REPLIES).ask, 'account');
  writeFileSync(join(w.project, '.tapjob', 'accounts-shown.json'), 'not json');
  assert.equal(session(w, REPLIES, { ahead: { useAccount: ME } }).ask, 'account');
  assert.equal(session(w, REPLIES, { ahead: { useAccount: ME } }).step, 'done');
});

test('a choice stays once recorded, before and after the Sheet is bound', (t) => {
  const two = [{ link_id: '1', address: WORK }, { link_id: '2', address: ME }];
  const w = world(t, { gmail: two, drive: two });
  w.connector.useDrive('2');
  // The Sheet exists, but nothing on this machine is bound to it yet.
  Object.assign(w, { stopAt: 1, landed: true });
  assert.throws(() => session(w, CHOSEN), Lost);
  w.tick(20);
  assert.match(session(w, STOPPED, { ahead: { useAccount: WORK } }).screen, /start setup over/);
  const changed = session(w, STOPPED, { ahead: { useAccount: WORK } });
  assert.equal(changed.step, 'blocked');
  assert.match(changed.screen, /another account/);
  assert.equal(w.connector.files.length, 1);
  assert.equal(session(w, { ...REPLIES, oldRunStopped: true }).step, 'done', 'not asked again');
  const count = w.writes;
  const after = session(w, REPLIES, { ahead: { useAccount: WORK } });
  assert.equal(after.step, 'blocked');
  assert.match(after.screen, /another account/);
  // The chosen account was disconnected.
  w.gmail = ['1'];
  w.connector.useDrive('1');
  assert.equal(session(w).step, 'blocked');
  assert.equal(w.writes, count);
  assertFinished(w);
});

test('a binding saved before accounts were recorded is asked once and then remembers', (t) => {
  const w = world(t);
  session(w, CHOSEN);
  const path = join(w.project, '.tapjob', 'binding.json');
  const { mailbox, ...old } = w.local('binding.json');
  assert.equal(mailbox, ME);
  writeFileSync(path, JSON.stringify(old));
  assert.equal(session(w).ask, 'account');
  assert.equal(session(w, { useAccount: ME }).step, 'done');
  assert.deepEqual(w.local('binding.json'), { ...old, mailbox });
  assert.equal(w.local('accounts-shown.json'), null);
  assert.equal(session(w).step, 'done');
});

test('a setup begun before accounts were recorded goes on with its Sheet, or records the account before asking for one', (t) => {
  for (const landed of [true, false]) {
    const w = world(t);
    Object.assign(w, { stopAt: 1, landed });
    assert.throws(() => session(w, CHOSEN), Lost);
    w.tick(20);
    const { mailbox, ...old } = w.local('setup.json');
    assert.equal(mailbox, ME);
    writeFileSync(join(w.project, '.tapjob', 'setup.json'), JSON.stringify(old));
    assert.equal(session(w, REPLIES).ask, 'account');
    if (!landed) {
      Object.assign(w, { stopAt: 2 });
      assert.throws(() => session(w, { ...STOPPED, noSheetInDrive: true }), Lost);
      assert.equal(w.local('setup.json').mailbox, ME);
      w.tick(20);
    }
    assert.equal(session(w, { ...STOPPED, noSheetInDrive: true }).step, 'done');
    assertFinished(w);
  }
});

test('the trash is known only from both finished searches', (t) => {
  const cut = (found, name) => ({ ...found, searches: { ...found.searches, [name]: undefined } });
  for (const name of ['active', 'trashed']) {
    const w = world(t);
    // Extra files make the searches run over several pages.
    for (const title of ['Tapjob notes', 'Tapjob - Someone', 'Tapjob ideas']) w.connector.add(WORK, title, { permissions: [{ type: 'user', role: 'owner', emailAddress: WORK }, { type: 'user', role: 'reader', emailAddress: ME }], shared: true });
    const single = world(t);
    const queries = planSetup({ project: single.project, capabilities: CAPABILITIES, interpretsInput: false, accounts: { gmail: [ME], drive: [ME] }, name: 'Sam', resumeFile: w.resume, resumeName: 'resume.pdf' }, { lockRoot: w.lockRoot, now: w.now() }).queries;
    const empty = { searches: { active: { query: queries.active, pages: [{ files: [], nextPageToken: null }] }, trashed: { query: queries.trashed, pages: [{ files: [], nextPageToken: null }] } }, files: [] };
    const narrower = structuredClone(empty);
    for (const s of Object.values(narrower.searches)) s.query = s.query.replace("contains 'Tapjob'", "= 'Tapjob - Sam'");
    for (const found of [cut(empty, name), narrower]) {
      assert.equal(session(w, CHOSEN, { override: { found } }).step, 'blocked');
      assert.equal(w.writes, 0);
    }
    assert.equal(session(w, CHOSEN).step, 'done', 'other people’s and unrelated titles are left alone');
    assert.equal(w.connector.files.length, 4);
  }
});

test('a Sheet in the trash or shared by link stops setup', (t) => {
  for (const change of [(f) => { f.trashed = true; }, (f) => { f.shared = true; }, (f) => { f.shared = true; f.permissions.push({ type: 'anyone', role: 'reader' }); }]) {
    for (const stopAt of [1, 4]) {
      const w = world(t);
      Object.assign(w, { stopAt, landed: true });
      assert.throws(() => session(w, CHOSEN), Lost);
      w.tick(20);
      change(w.connector.files[0]);
      const { writes } = w;
      assert.equal(session(w, STOPPED).step, 'blocked');
      assert.equal(w.writes, writes);
      assert.equal(w.connector.files.length, 1);
    }
  }
});

test('an existing Sheet is offered instead of a second one', (t) => {
  const w = world(t);
  w.connector.add(ME, 'Tapjob - Sam (0a0a0a0a)');
  assert.equal(session(w, CHOSEN).ask, 'existingSheet');
  assert.equal(w.connector.files.length, 1);
  // One known to be in the trash is not in the way.
  w.connector.files[0].trashed = true;
  assert.equal(session(w, CHOSEN).step, 'done');
});

test('text is proven to be saved as written before anything depends on it', (t) => {
  const w = world(t, { interprets: true });
  const wrong = session(w, CHOSEN);
  assert.equal(wrong.step, 'blocked');
  assert.match(wrong.screen, /did not save text exactly/);
  assert.equal(rowsOf(w, 'Profile').length, 1, 'only its header');
  // The same session gets no further, and a new one that knows better does.
  assert.equal(session(w, CHOSEN, { runId: wrong.runId }).step, 'blocked');
  assert.equal(session(w, CHOSEN, { override: { interpretsInput: true } }).step, 'done');
  assertFinished(w);

  // The other way round: an apostrophe the app keeps.
  const literal = world(t);
  const kept = session(literal, CHOSEN, { override: { interpretsInput: true } });
  assert.equal(kept.step, 'blocked');
  assert.match(kept.screen, /did not save text exactly/);
  assert.equal(session(literal, CHOSEN).step, 'done');
  assertFinished(literal);
});

test('the check covers appends and updates, and stops on text it did not write', (t) => {
  // Only updates are misread.
  const w = world(t);
  const { call } = w.connector;
  w.connector.call = (name, input) => {
    const answer = call(name, input);
    if (name === 'google_drive_batch_update_spreadsheet' && input.requests[0].updateCells?.start.rowIndex === 0) {
      const tab = w.connector.files[0].tabs.find((x) => x.title === CHECK_TAB);
      if (tab?.rows[0]?.[0].startsWith('update')) tab.rows[0][3] = 9.87654321e19;
    }
    return answer;
  };
  const result = session(w, CHOSEN);
  assert.equal(result.step, 'blocked');
  assert.match(result.screen, /did not save text exactly/);
  assert.equal(rowsOf(w, 'Profile').length, 1);

  const typedIn = world(t);
  Object.assign(typedIn, { stopAt: 2, landed: true });
  assert.throws(() => session(typedIn, CHOSEN), Lost);
  typedIn.tick(20);
  typedIn.connector.files[0].tabs.push({ sheetId: 77, title: CHECK_TAB, rowCount: 1000, rows: [['my own note']] });
  assert.equal(session(typedIn, STOPPED).step, 'blocked');
  assert.deepEqual(rowsOf(typedIn, CHECK_TAB), [['my own note']]);
  typedIn.connector.files[0].tabs.pop();
  assert.equal(session(typedIn, STOPPED).step, 'done');
});

test('a new session without the runId finishes setup, wherever the last one stopped', (t) => {
  const whole = world(t);
  session(whole, CHOSEN);
  assert.ok(whole.writes > 15, `${whole.writes} writes`);
  for (let stopAt = 1; stopAt <= whole.writes; stopAt += 1) {
    for (const landed of [false, true]) {
      const name = `write ${stopAt}, ${landed ? 'answer lost' : 'not made'}`;
      const w = world(t);
      Object.assign(w, { stopAt, landed });
      assert.throws(() => session(w, CHOSEN), Lost, name);
      const { writes } = w;
      const held = w.locks();
      assert.equal(held.length, 1, name);

      // Straight away, no word and no choice of the person's lets it write.
      const soon = session(w, REPLIES);
      assert.ok(['ask', 'blocked'].includes(soon.step), name);
      assert.equal(session(w, STOPPED).step, 'blocked', name);
      assert.equal(w.writes, writes, `${name}: too soon`);
      assert.deepEqual(w.locks(), held, name);

      // Later it still asks, and goes on only after the person confirms.
      w.tick(20);
      const asked = session(w, CHOSEN);
      assert.equal(asked.ask, 'oldRunStopped', name);
      assert.equal(w.writes, writes, name);
      let done = session(w, STOPPED);
      if (done.ask === 'sheetMissing') {
        assert.ok(stopAt === 1 && !landed, name);
        done = session(w, { ...STOPPED, noSheetInDrive: true });
      }
      assert.equal(done.step, 'done', `${name}: ${done.screen}`);
      assertFinished(w, name);
    }
  }
});

test('a second interruption while recovering is no worse', (t) => {
  for (let first = 2; first <= 16; first += 3) {
    for (let second = 1; second <= 6; second += 1) {
      const name = `${first}, then ${second}`;
      const w = world(t);
      Object.assign(w, { stopAt: first, landed: true });
      assert.throws(() => session(w, CHOSEN), Lost, name);
      w.tick(20);
      Object.assign(w, { stopAt: first + second, landed: second % 2 === 0 });
      try {
        session(w, STOPPED);
      } catch (error) {
        assert.ok(error instanceof Lost, `${name}: ${error}`);
      }
      w.tick(20);
      assert.equal(session(w, STOPPED).step, 'done', name);
      assertFinished(w, name);
    }
  }
});

// ---- Every way a run ends ----

const KEPT = /This run still holds its lock · go on in this thread, or in a new one after 15 minutes/;
// Every name in the lock folder that this run left there, read without the code
// under test.
const heldBy = (lockRoot, runId) => (existsSync(lockRoot) ? readdirSync(lockRoot, { recursive: true }) : [])
  .filter((name) => name.endsWith('.json') && readFileSync(join(lockRoot, name), 'utf8').includes(runId));

test('a run stopped by the wrong account leaves nothing in the way of starting over', (t) => {
  for (const over of [{ accounts: { gmail: [WORK], drive: [WORK] } }, { capabilities: [] }]) {
    const w = world(t);
    let n = 0;
    // The second search is asked for by a run that has just taken the lock.
    const spoil = (input) => {
      if (heldBy(w.lockRoot, input.runId ?? 'none').length && !n) {
        n += 1;
        Object.assign(input, over);
      }
    };
    const stopped = session(w, CHOSEN, { spoil });
    assert.deepEqual([stopped.step, n], ['blocked', 1]);
    assert.deepEqual(w.locks(), []);
    assert.doesNotMatch(stopped.screen, KEPT);
    assert.equal(session(w, { startOver: true }).ask, 'startedOver');
  }
});

// What can end a run at any step. Each changes the step's input `i`, or files.
const profileRows = (i) => i.tabs?.Profile?.pages[0].values ?? [];
const cell = (i, key, value) => { const row = profileRows(i).find((r) => r[0] === key); if (row) row[1] = value; };
const unsaved = (i, key) => { const at = profileRows(i).findIndex((r) => r[0] === key); if (at > 0) profileRows(i).splice(at, 1); };
const edit = (path, change) => { if (existsSync(path)) writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), ...change })); };
const damage = (path) => { if (existsSync(path)) writeFileSync(path, '{'); };
const searches = (i, change) => { if (i.found?.searches) change(i.found.searches, i.found.files); };
const eachFound = (i, change) => searches(i, ({ active, trashed }, files) => { for (const list of [active.pages, trashed.pages, [{ files }]]) for (const f of list.flatMap((p) => p.files)) change(f); });
const extraFound = (i, title) => searches(i, ({ active }, files) => {
  active.pages[0].files.push({ id: 'extra', title });
  files.push({ id: 'extra', title, shared: false, permissions: [{ type: 'user', role: 'owner', emailAddress: ME }] });
});
const other = { device: '00000000-0000-4000-8000-0000000000d1', run: '00000000-0000-4000-8000-0000000000e1' };
// Another run of this machine holds whichever lock this step needs.
const othersLocks = (p, minutes, text) => {
  rmSync(p.lockRoot, { recursive: true, force: true });
  const bound = p.local('binding.json');
  const key = bound?.sheetId ?? `setup:${ME}`;
  const deviceId = (bound ?? p.local('setup.json'))?.deviceId ?? other.device;
  const { dir } = acquireLocalLock(key, { deviceId, runId: other.run }, { root: p.lockRoot, now: new Date(Date.parse(p.now) - minutes * 60000).toISOString() });
  if (text !== undefined) {
    const { mtime } = statSync(dir);
    writeFileSync(join(dir, 'owner.json'), text);
    utimesSync(dir, mtime, mtime);
  }
};
const lockValue = (device, at) => JSON.stringify({ device, run: other.run, epoch: 1, start: at, heartbeat: at });
// They name a Sheet that holds these records.
const adopt = (i, p, over) => {
  i.useExisting = p.sheetId;
  if (!i.tabNames) return;
  const records = { mailbox: ME, profileId: other.run, writerEpoch: '1', schemaVersion: '1', resumeDigest: 'x', ...over };
  i.tabNames.push('Profile');
  i.tabs.Profile = wholeTab([['key', 'value', 'scope', 'source', 'updatedAt'], ...Object.entries(records).map(([key, value]) => [key, value, '', 'setup', p.now])]);
};
const EXITS = {
  'nothing wrong': () => {},
  'tools missing': (i) => { i.capabilities = []; },
  'typed text unknown': (i) => { delete i.interpretsInput; },
  'accounts unread': (i) => { i.accounts = {}; },
  'only another account': (i) => { i.accounts = { gmail: [WORK], drive: [WORK] }; },
  'no account in common': (i) => { i.accounts = { gmail: [WORK], drive: [ME] }; },
  'another account chosen': (i) => { i.useAccount = WORK; },
  'account not chosen yet': (i, p) => { delete i.useAccount; for (const name of ['binding.json', 'setup.json']) edit(p.at(name), { mailbox: undefined }); },
  'start over': (i) => { i.startOver = true; },
  'no project': (i) => { delete i.project; },
  'folder gone': (i, p) => { i.project = join(p.root, 'nowhere'); },
  'folder in Git': (i, p) => { mkdirSync(join(p.project, '.git')); },
  'install being changed': (i, p) => { writeFileSync(p.at('switch.json'), '{}'); },
  'binding damaged': (i, p) => damage(p.at('binding.json')),
  'setup record damaged': (i, p) => damage(p.at('setup.json')),
  'waiting record damaged': (i, p) => { const dir = join(p.root, 'creating'); for (const name of existsSync(dir) ? readdirSync(dir) : []) damage(join(dir, name)); },
  'another folder waits': (i, p) => {
    const folder = join(p.root, 'other');
    const profileId = '00000000-0000-4000-8000-0000000000f1';
    mkdirSync(join(folder, '.tapjob'), { recursive: true });
    writeFileSync(join(folder, '.tapjob', 'setup.json'), JSON.stringify({ profileId, deviceId: other.device, mailbox: ME, createRequestedBy: other.run }));
    mkdirSync(join(p.root, 'creating'), { recursive: true });
    writeFileSync(join(p.root, 'creating', `${sha256(ME).slice(0, 32)}.json`), JSON.stringify({ folder, profileId }));
  },
  'no résumé given': (i) => { delete i.resumeFile; },
  'no original résumé name': (i) => { delete i.resumeName; },
  'résumé copy clashes': (i, p) => {
    if (!i.resumeFile || !existsSync(i.resumeFile)) return;
    const folder = join(p.project, 'resume', sha256(readFileSync(i.resumeFile)).slice(0, 8));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'resume.pdf'), 'different synthetic bytes');
  },
  'no name given': (i) => { i.name = ''; },
  'no name when creating': (i, p) => { i.name = ' '; edit(p.at('setup.json'), { createRequestedBy: other.run }); i.noSheetInDrive = true; edit(p.at('setup.json'), { lookedFor: [p.local('setup.json')?.profileId] }); },
  'résumé gone': (i, p) => edit(p.at('binding.json'), { resumeFile: join(p.root, 'gone.pdf') }),
  'résumé changed': (i, p) => { writeFileSync(join(p.root, 'new.pdf'), 'other bytes'); edit(p.at('binding.json'), { resumeFile: join(p.root, 'new.pdf') }); },
  'one search missing': (i) => searches(i, (s) => { delete s.trashed; }),
  'one search missing for the sixth time': (i, p) => { searches(i, (s) => { delete s.trashed; }); writeFileSync(p.at('setup-reads.json'), JSON.stringify({ runId: i.runId, searches: 5 })); },
  'renamed meanwhile': (i) => searches(i, (s, files) => { for (const f of files) f.title += ' x'; }),
  'owner unread': (i) => eachFound(i, (f) => { delete f.permissions; }),
  'in both searches': (i) => searches(i, (s) => { s.trashed.pages = structuredClone(s.active.pages); }),
  'in the trash': (i) => searches(i, (s) => { [s.active.pages, s.trashed.pages] = [s.trashed.pages, s.active.pages]; }),
  'two of them': (i, p) => extraFound(i, `Tapjob - Sam (${p.local('setup.json')?.profileId.slice(0, 8)})`),
  'another Sheet': (i) => extraFound(i, 'Tapjob - Sam (0a0a0a0a)'),
  'asked for and not found': (i, p) => { edit(p.at('setup.json'), { createRequestedBy: other.run }); searches(i, (s, files) => { s.active.pages = [{ pageToken: null, files: [], nextPageToken: null }]; files.length = 0; }); },
  'an unknown Sheet named': (i) => { i.useExisting = 'nothing'; },
  'its own Sheet named': (i, p) => { i.useExisting = p.sheetId; },
  'a Sheet of another version named': (i, p) => adopt(i, p, { schemaVersion: '9' }),
  'a finished Sheet named, another résumé': (i, p) => adopt(i, p, {}),
  'shared': (i) => { i.file?.permissions.push({ type: 'anyone', role: 'reader' }); },
  'turned off as writer': (i, p) => edit(p.at('binding.json'), { active: false }),
  'writer moved': (i, p) => edit(p.at('binding.json'), { writerEpoch: 2 }),
  'another profile': (i) => { cell(i, 'profileId', other.run); },
  'records of another profile': (i) => { if (profileRows(i).length === 1) profileRows(i).push(['profileId', other.run, '', 'setup', '2026-12-24T18:00:00Z']); else if (i.tabs && !profileRows(i).length) { i.tabNames.push('Profile'); i.tabs.Profile = wholeTab([['key', 'value', 'scope', 'source', 'updatedAt'], ['profileId', other.run, '', 'setup', '2026-12-24T18:00:00Z']]); } },
  'another mailbox recorded': (i) => { cell(i, 'mailbox', WORK); },
  'identity cut': (i) => unsaved(i, 'schemaVersion'),
  'tab removed': (i) => { if (i.tabs?.Jobs) { delete i.tabs.Jobs; i.tabNames = i.tabNames.filter((name) => name !== 'Jobs'); } },
  'check text changed': (i) => { if (i.tabs?.[CHECK_TAB]) i.tabs[CHECK_TAB] = wholeTab([['my own note']]); },
  'cell unreadable': (i) => { cell(i, 'search', '{'); cell(i, 'writerEpoch', 'x'); },
  'a setting missing': (i) => { delete i.answers; const row = profileRows(i).find((r) => r[0] === 'search'); if (row) row[1] = JSON.stringify({ ...JSON.parse(row[1]), payFloor: undefined }); },
  'third unproven read': (i, p) => { for (const tab of Object.values(i.tabs ?? {})) delete tab.pages[0].grid; writeFileSync(p.at('setup-reads.json'), JSON.stringify({ runId: i.runId, tries: 2 })); },
  'third changed read': (i, p) => { for (const tab of Object.values(i.tabs ?? {})) tab.pages[0].grid.after += 1; writeFileSync(p.at('setup-reads.json'), JSON.stringify({ runId: i.runId, tries: 2 })); },
  'bad answer': (i) => { i.answers = { 1: 5 }; },
  'answer without a question': (i) => { i.answers = { 99: 'x' }; },
  'bad facts': (i) => { i.facts = 'x'; },
  'bad permission': (i) => { i.permissions = { other: true }; },
  'bad alert': (i) => { i.alerts = { linkedin: 'x' }; },
  'no answers': (i) => { delete i.answers; const row = profileRows(i).find((r) => r[0] === 'facts'); if (row) { const facts = JSON.parse(row[1]); row[1] = JSON.stringify({ ...facts, setupAnswered: facts.setupAnswered?.filter((n) => n !== 5) }); } },
  'no permissions': (i) => { delete i.permissions; unsaved(i, 'permission/coverLetter'); },
  'no alerts': (i) => { delete i.alerts; unsaved(i, 'alerts'); },
  'run ID lost': (i) => { delete i.runId; },
  'fresh lock of another run': (i, p) => othersLocks(p, 3),
  'old lock of another run': (i, p) => othersLocks(p, 30),
  'old lock and an open attempt': (i, p) => {
    othersLocks(p, 30);
    const header = i.tabs?.Applications?.pages[0].values[0];
    if (header) i.tabs.Applications = wholeTab([header, header.map((h) => (h === 'state' ? 'submitting' : ''))]);
  },
  'unreadable lock': (i, p) => othersLocks(p, 30, '{'),
  'lock of another machine in the Sheet': (i) => { cell(i, 'lock', lockValue(other.device, '2026-12-24T18:00:00Z')); },
  'old lock of another run in the Sheet': (i, p) => { cell(i, 'lock', lockValue(p.local('binding.json')?.deviceId, '2026-12-24T17:00:00Z')); },
};
// Not reached here: another Node.js, two races, and a guard behind the check for
// a tab that was removed. They end the same way as every other stop.
const NOT_HERE = ['Tapjob needs Node.js 24', 'Another setup run has just started', 'Another run has just taken the lock', 'The Sheet is missing a tab or its headers',
  // Only in Claude Code: claude.test.mjs.
  'That is not a whole email address', 'Claude’s Google Drive is connected to '];

test('every way a run ends leaves no lock behind, or says that it kept one and how to go on', (t) => {
  const w = world(t);
  const seen = new Set();
  const shown = [];
  const asked = new Set();
  const ended = { released: new Set(), kept: new Set() };
  let cells = 0;
  const spoil = (input) => {
    const sheet = w.connector.files[0];
    const lockIn = (rows) => { const value = rows.find((r) => r[0] === 'lock')?.[1]; return value ? JSON.parse(value).run : null; };
    const local = readdirSync(join(w.project, '.tapjob')).sort();
    // Once for each different state of this machine, the Sheet and the input.
    const state = JSON.stringify([local, Object.keys(w.local('setup.json') ?? {}), w.locks().length, sheet && [lockIn(rowsOf(w, 'Profile')), rowsOf(w, 'Profile').map((r) => r[0]), sheet.tabs.length],
      Object.keys(input), Object.keys(input.tabs ?? {}).sort(), input.found?.files.length]);
    if (seen.has(state)) return;
    seen.add(state);
    for (const [name, change] of Object.entries(EXITS)) {
      const root = join(w.root, `case-${cells += 1}`);
      const [project, lockRoot] = [join(root, 'project'), join(root, 'locks')];
      cpSync(w.project, project, { recursive: true });
      for (const part of ['locks', 'creating']) if (existsSync(join(w.root, part))) cpSync(join(w.root, part), join(root, part), { recursive: true });
      const at = (file) => join(project, '.tapjob', file);
      const i = JSON.parse(JSON.stringify({ ...input, project }));
      const p = { root, project, lockRoot, at, now: w.now(), sheetId: sheet?.id, local: (file) => (existsSync(at(file)) ? JSON.parse(readFileSync(at(file), 'utf8')) : null) };
      change(i, p);
      // Without its ID the run is a new one, which holds nothing.
      const before = i.runId ? heldBy(lockRoot, i.runId).length : 0;
      const others = heldBy(lockRoot, other.run).length;
      const result = planSetup(i, { lockRoot, now: w.now() });
      assert.equal(heldBy(lockRoot, other.run).length, others, `another run's lock, ${name}`);
      const where = `state ${seen.size}, ${name}: ${result.screen ?? result.reason}`;
      const after = heldBy(lockRoot, result.runId).length;
      rmSync(root, { recursive: true, force: true });
      if (['need', 'do'].includes(result.step)) continue;
      const words = result.screen ?? result.reason;
      shown.push(words.replaceAll('\\', ''));
      if (result.ask) asked.add(result.ask);
      const run = lockIn(i.tabs?.Profile ? profileRows(i) : sheet ? rowsOf(w, 'Profile') : []);
      if (!w.local('binding.json')) assert.equal(after, 0, `kept before there is a Sheet: ${where}`);
      if (before && run === result.runId) assert.equal(after, before, `let go beside the Sheet's: ${where}`);
      assert.equal(KEPT.test(words), after > 0, `${after ? 'not ' : ''}mentioned: ${where}`);
      if (before) ended[after ? 'kept' : 'released'].add(name);
    }
  };
  assert.equal(session(w, CHOSEN, { spoil }).step, 'done');
  assertFinished(w);
  // Both kinds happened, to runs that held a lock.
  assert.ok(ended.released.size > 30 && ended.kept.size > 20, `${ended.released.size} released, ${ended.kept.size} kept`);

  // The table is whole: every stop and question in the source was reached.
  const source = readFileSync(new URL('../skills/tapjob-setup/scripts/setup.mjs', import.meta.url), 'utf8');
  const stops = [...source.matchAll(/\bstop\(['`]([^'`$]*)/g)].map((m) => m[1]).filter(Boolean);
  const questions = [...source.matchAll(/\bask\(c, '(\w+)'/g)].map((m) => m[1]);
  assert.ok(stops.length > 35 && questions.length > 9, `${stops.length}, ${questions.length}`);
  const missed = stops.filter((reason) => !NOT_HERE.some((known) => reason.startsWith(known)) && !shown.some((text) => text.includes(reason)));
  assert.deepEqual(missed, []);
  assert.deepEqual(questions.filter((name) => !asked.has(name)), []);
  const unread = planSetup(null, { lockRoot: w.lockRoot, now: w.now() });
  assert.deepEqual([unread.step, unread.reason, unread.screen], ['blocked', 'Setup was given no readable input.', undefined]);
});

test('setup finishes under a tight read limit, whatever the default tab is called', (t) => {
  for (const [defaultTab, readsPerMinute] of [['Tabelle1', 120], ['Feuille 1', 3], ['シート1', 5]]) {
    const w = world(t, { defaultTab, readsPerMinute });
    assert.equal(session(w, CHOSEN).step, 'done', defaultTab);
    assert.equal(w.waits > 0, readsPerMinute < 120, defaultTab);
    assertFinished(w, defaultTab);
  }
});

test('a thousand jobs are read to the last grid row by every reader', (t) => {
  const w = world(t);
  assert.equal(session(w, CHOSEN).step, 'done');
  const [file] = w.connector.files;
  const sheet = { link_id: 'd-me', spreadsheetId: file.id };
  const { sheetId } = gridsOf(w, 'd-me', file.id).find((g) => g.title === 'Jobs');
  const emptyList = formatHistoryRows('', []);
  const jobs = Array.from({ length: 1000 }, (_, i) => jobRecord('A', {
    jobId: ids.make(5000 + i), employer: `Employer ${i}`, employerKey: `employer-${i}`, postingId: `P-${i}`, url: `https://jobs.example.test/n${i}`, number: i + 1,
    applicationStatus: 'No application recorded', employerHistory: 'None recorded under this employer name', historyRows: emptyList,
  }));
  const add = (list) => w.connector.call('google_drive_batch_update_spreadsheet', {
    ...sheet, requests: [{ appendCells: { sheetId, rows: list.map((j) => ({ values: encodeRecord('Jobs', j, rowsOf(w, 'Jobs')[0], { version: 2 }).map(typed) })), fields: 'userEnteredValue' } }],
  });
  for (let i = 0; i < 1000; i += 250) add(jobs.slice(i, i + 250));
  assert.equal(gridsOf(w, 'd-me', file.id).find((g) => g.title === 'Jobs').rows, 1001);
  // The read the records page once asked for is an error here, not an empty page.
  assert.throws(() => w.connector.call('google_drive_get_spreadsheet_range', { ...sheet, range: "'Jobs'!A1002:W1002", valueRenderOption: 'UNFORMATTED_VALUE' }), /exceeds grid limits/);

  const meta = w.connector.call('google_drive_get_file_metadata', { link_id: 'd-me', fileId: file.id });
  const query = `name = '${file.title.replace(/'/g, "\\'")}' and trashed = `;
  const search = (trashed) => ({ query: `${query}${trashed}`, pages: [{ pageToken: null, files: w.connector.call('google_drive_search', { link_id: 'd-me', query: `${query}${trashed}` }).files, nextPageToken: null }] });
  const binding = w.local('binding.json');
  const base = { now: w.now(), root: w.project, binding, accounts: [ME], file: { ...meta, searches: { active: search(false), trashed: search(true) } } };
  const readers = {
    store: ({ tabs }) => loadStore({ tabs }).jobs.length === 1000,
    status: ({ tabs }) => statusScreen({ ...base, tabs }).text.includes('Queued · 1000'),
    find: ({ tabs }) => find('check', { ...base, tabs }, { lockRoot: w.lockRoot }).ok,
    'apply and track': ({ tabs }) => openSheet({ ...base, tabs }, { now: w.now() }).ok,
    setup: ({ tabs, tabNames }) => planSetup({ ...base, project: w.project, capabilities: CAPABILITIES, interpretsInput: false, accounts: { gmail: [WORK, ME], drive: [ME] }, tabs, tabNames }, { lockRoot: w.lockRoot, now: w.now() }).step === 'done',
  };
  const passes = (read, tabs) => {
    try {
      return read(tabs);
    } catch (error) {
      if (!['INCOMPLETE_READ', 'CHANGED_READ'].includes(error.code)) throw error;
      return false;
    }
  };
  const whole = readTabs(w, 'd-me', file.id, ALL_TAB_NAMES);
  // One more job lands after the rows were read.
  const extra = jobRecord('A', {
    jobId: ids.make(7000), employerKey: 'late', postingId: 'late', url: 'https://jobs.example.test/late', number: 1001,
    applicationStatus: 'No application recorded', employerHistory: 'None recorded under this employer name', historyRows: emptyList,
  });
  const stale = readTabs(w, 'd-me', file.id, ALL_TAB_NAMES, () => add([extra]));
  const cut = structuredClone(whole);
  Object.assign(cut.tabs.Jobs.pages[0], { count: 1000, values: cut.tabs.Jobs.pages[0].values.slice(0, 1000) });
  const unproven = structuredClone(whole);
  delete unproven.tabs.Jobs.pages[0].grid;
  for (const [name, read] of Object.entries(readers)) {
    assert.equal(passes(read, whole), true, name);
    for (const [why, tabs] of Object.entries({ stale, cut, unproven })) assert.equal(passes(read, tabs), false, `${name}: ${why}`);
  }
  const told = find('check', { ...base, tabs: stale.tabs }, { lockRoot: w.lockRoot });
  assert.equal(told.reason, 'The Jobs tab changed during the read. Read all step inputs again, then retry.');
  assert.match(told.screen, /Say “find jobs” to read everything again/);
  assert.doesNotMatch(told.screen, /Fix what is described/);
  assert.equal(loadStore(readTabs(w, 'd-me', file.id, ALL_TAB_NAMES)).jobs.length, 1001);
});
