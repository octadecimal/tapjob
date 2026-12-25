// Setup from start to finish through an offline connector shaped like the real
// apps: two Gmail accounts, no trash or owner fields, paged searches and typed
// cells. The agent below does only what the setup skill says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planSetup, CAPABILITIES, CHECK_TAB } from '../skills/tapjob-setup/scripts/setup.mjs';
import { createConnector } from '../skills/shared/practice/connector.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { TAB_NAMES } from '../skills/shared/lib/schema.mjs';

const ME = 'person@example.test';
const WORK = 'work@example.test';
const permission = { enabled: true, jurisdictions: 'any', recipients: 'any' };
const REPLIES = {
  answers: {
    1: ['Example Analyst'], 2: ['Remote'], 3: 'none', 4: { amount: 85000, currency: 'USD', period: 'year', basis: 'base' },
    5: { US: 'Yes', CA: 'No' }, 6: { US: 'No', CA: 'Yes' }, 7: { US: '=not a formula' }, 8: { startDate: '2027-01-04', relocate: 'No', excluded: [] }, 9: [], 10: 'decline',
  },
  permissions: { standardConsent: permission, emailVerification: permission, emailApplication: permission, coverLetter: permission },
  alerts: { linkedin: { outcome: 'skipped' }, indeed: { outcome: 'verified', seenInList: true } },
};
const CHOSEN = { ...REPLIES, useAccount: ME };
const STOPPED = { ...CHOSEN, oldRunStopped: true };

class Lost extends Error {}
const WRITES = ['practice_create_spreadsheet', 'google_drive_batch_update_spreadsheet'];

function world(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-connected-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  writeFileSync(join(project, '.tapjob', 'install.json'), JSON.stringify({ revision: 'a'.repeat(40), entries: { shared: true, 'tapjob-setup': true } }));
  const resume = join(root, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const w = {
    root, project, resume, lockRoot: join(root, 'locks'), time: Date.parse('2026-12-24T18:00:00Z'), writes: 0, stopAt: Infinity, landed: false,
    now: () => new Date(w.time).toISOString().replace(/\.\d+Z$/, 'Z'),
    tick(minutes) {
      w.time += minutes * 60000;
      for (const name of existsSync(w.lockRoot) ? readdirSync(w.lockRoot) : []) {
        const then = new Date(statSync(join(w.lockRoot, name)).mtimeMs - minutes * 60000);
        utimesSync(join(w.lockRoot, name), then, then);
      }
    },
    local(name) {
      const path = join(project, '.tapjob', name);
      return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
    },
    locks: () => (existsSync(w.lockRoot) ? readdirSync(w.lockRoot) : []),
  };
  w.connector = createConnector({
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
  w.drive = options.drive?.map((l) => l.link_id) ?? ['d-me'];
  return w;
}

const typed = (value) => ({ userEnteredValue: value === '' ? {} : { [{ string: 'stringValue', boolean: 'boolValue', number: 'numberValue' }[typeof value]]: value } });

// One session. It forgets everything when it ends, the runId included.
function session(w, person = {}, { runId, override = {}, onOp } = {}) {
  const { call } = w.connector;
  let id = runId;
  let known = {};
  const linkFor = (account) => w.drive.find((l) => call('practice_drive_get_profile', { link_id: l }).emailAddress === account);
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
  const tabsOf = (link_id, spreadsheetId) => call('practice_list_tabs', { link_id, spreadsheetId });
  const readTab = (link_id, spreadsheetId, name) => {
    const pages = [];
    for (let startRow = 1; ; startRow += 100) {
      const { values } = call('google_drive_get_spreadsheet_range', { link_id, spreadsheetId, range: `'${name}'!A${startRow}:Z${startRow + 99}`, valueRenderOption: 'UNFORMATTED_VALUE' });
      pages.push({ startRow, count: 100, values, more: values.length > 0 });
      if (!values.length) return { pages };
    }
  };
  const write = (link_id, op) => {
    if (op.op === 'createSheet') return call('practice_create_spreadsheet', { link_id, title: op.title });
    const grid = (name) => tabsOf(link_id, op.sheetId).find((t) => t.title === name).sheetId;
    const rows = (list) => list.map((row) => ({ values: row.map(typed) }));
    const requests = {
      addTab: () => [{ addSheet: { properties: { title: op.tab } } }],
      writeHeader: () => [{ updateCells: { start: { sheetId: grid(op.tab), rowIndex: 0, columnIndex: 0 }, rows: rows([op.header]), fields: 'userEnteredValue' } }],
      appendRows: () => [{ appendCells: { sheetId: grid(op.tab), rows: rows(op.rows), fields: 'userEnteredValue' } }],
      updateCells: () => op.cells.map((c) => ({ updateCells: { start: { sheetId: grid(c.tab), rowIndex: c.row - 1, columnIndex: c.column }, rows: rows([[c.value]]), fields: 'userEnteredValue' } })),
    }[op.op]();
    return call('google_drive_batch_update_spreadsheet', { link_id, spreadsheetId: op.sheetId, requests });
  };

  for (let i = 0; i < 80; i += 1) {
    const input = {
      now: w.now(), project: w.project, runId: id, capabilities: [...CAPABILITIES], interpretsInput: false,
      accounts: {
        gmail: w.gmail.map((l) => call('gmail_get_profile', { link_id: l }).emailAddress),
        drive: w.drive.map((l) => call('practice_drive_get_profile', { link_id: l }).emailAddress),
      },
      name: 'Sam O\'Example', resumeFile: w.resume, facts: { stated: { name: 'Sam O\'Example' }, provisional: {} }, timeZone: 'America/Los_Angeles',
      ...person, ...known, ...override,
    };
    const result = planSetup(JSON.parse(JSON.stringify(input)), { lockRoot: w.lockRoot });
    id = result.runId;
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
        const tabNames = tabsOf(link, result.sheetId).map((x) => x.title);
        known.tabNames = tabNames;
        known.tabs = Object.fromEntries(result.tabs.filter((name) => tabNames.includes(name)).map((name) => [name, readTab(link, result.sheetId, name)]));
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
const storeOf = (w) => loadStore({ tabs: Object.fromEntries(TAB_NAMES.map((name) => [name, { values: rowsOf(w, name), complete: true }])) });
const blank = (rows) => rows.every((row) => row.every((cell) => cell === ''));

function assertFinished(w, name = '') {
  assert.equal(w.connector.files.length, 1, `${name}: one Sheet`);
  const store = storeOf(w);
  assert.equal(store.profile.setupComplete, true, name);
  assert.equal(store.profile.mailbox, ME, name);
  assert.equal(store.profile.lock, undefined, name);
  assert.equal(store.answers.find((a) => a.scope.field === 'citizenship').value, '=not a formula', name);
  assert.ok(blank(rowsOf(w, CHECK_TAB)), `${name}: no check text left`);
  for (const tab of TAB_NAMES) assert.ok(!JSON.stringify(rowsOf(w, tab)).includes('=1+1'), `${name}: ${tab}`);
  assert.equal(new Set(rowsOf(w, 'Answers').slice(1).map((r) => r[0])).size, rowsOf(w, 'Answers').length - 1, name);
  assert.deepEqual(w.locks(), [], `${name}: locks`);
  assert.equal(w.local('setup.json'), null, name);
}

test('asks once which account to use, then finishes with only that account', (t) => {
  const w = world(t);
  const asked = session(w, REPLIES);
  assert.deepEqual([asked.step, asked.ask], ['ask', 'account']);
  assert.match(asked.screen, /\| person\\@example\.test \| Gmail and Drive \|\n\| work\\@example\.test \| Gmail only \|/);
  assert.equal(w.connector.files.length, 0);
  assert.equal(w.writes, 0);
  assert.equal(w.local('setup.json'), null, 'nothing is chosen for the person');

  const done = session(w, CHOSEN, { runId: asked.runId });
  assert.equal(done.step, 'done', done.screen);
  assertFinished(w);
  const used = w.connector.log.filter(({ name }) => /^google_drive|spreadsheet|list_tabs/.test(name));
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
  const twice = world(t, { gmail: [{ link_id: 'a', address: ME }, { link_id: 'b', address: ME }] });
  assert.equal(session(twice, CHOSEN).step, 'blocked');
  // One account in each app needs no question, but a different choice is refused.
  const single = { gmail: [{ link_id: 'g', address: ME }], drive: [{ link_id: 'd', address: ME }] };
  assert.equal(session(world(t, single), REPLIES).step, 'done');
  assert.equal(session(world(t, single), { ...REPLIES, useAccount: WORK }).step, 'blocked');
  // Two in both apps: the person's choice decides.
  const two = [{ link_id: '1', address: WORK }, { link_id: '2', address: ME }];
  const w = world(t, { gmail: two, drive: two });
  assert.equal(session(w, REPLIES).ask, 'account');
  assert.equal(session(w, CHOSEN).step, 'done');
  assert.equal(w.connector.files[0].permissions[0].emailAddress, ME);
});

test('a choice stays once recorded, before and after the Sheet is bound', (t) => {
  const two = [{ link_id: '1', address: WORK }, { link_id: '2', address: ME }];
  const w = world(t, { gmail: two, drive: two });
  // The Sheet exists, but nothing on this machine is bound to it yet.
  Object.assign(w, { stopAt: 1, landed: true });
  assert.throws(() => session(w, CHOSEN), Lost);
  w.tick(20);
  const changed = session(w, { ...STOPPED, useAccount: WORK });
  assert.equal(changed.step, 'blocked');
  assert.match(changed.screen, /another account/);
  assert.equal(w.connector.files.length, 1);
  assert.equal(session(w, { ...REPLIES, oldRunStopped: true }).step, 'done', 'not asked again');
  const count = w.writes;
  const after = session(w, { ...REPLIES, useAccount: WORK });
  assert.equal(after.step, 'blocked');
  assert.match(after.screen, /another account/);
  // The chosen account was disconnected.
  Object.assign(w, { gmail: ['1'], drive: ['1'] });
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
    const queries = planSetup({ now: w.now(), project: w.project, capabilities: CAPABILITIES, interpretsInput: false, accounts: { gmail: [ME], drive: [ME] }, name: 'Sam', resumeFile: w.resume }, { lockRoot: w.lockRoot }).queries;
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
  typedIn.connector.files[0].tabs.push({ sheetId: 77, title: CHECK_TAB, rows: [['my own note']] });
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
