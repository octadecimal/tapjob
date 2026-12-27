// How a file's owner, sharing and trash status are established from what the
// Drive app really reports. Everything here is synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { access, trashStatus } from '../skills/shared/lib/sheet-file.mjs';
import { checkSheet } from '../skills/shared/lib/writer.mjs';
import { openSheet } from '../skills/shared/lib/context.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { snapshot, ids, NOW } from '../skills/shared/fixtures/records.mjs';

const ME = 'person@example.test';
const OTHER = 'other@example.test';
const binding = { profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true };
const owner = { type: 'user', role: 'owner', emailAddress: ME };
const hit = { id: ids.sheet, title: 'Tapjob - Sam O\'Example' };
const other = { id: 'unrelated', title: 'Notes' };
const TITLE = "name = 'Tapjob - Sam O\\'Example'";
const search = (trashed, files = [], over = {}) => ({ query: `${TITLE} and trashed = ${trashed}`, pages: [{ files, nextPageToken: null }], ...over });
const searches = (active, trashed) => ({ active: search(false, active), trashed: search(true, trashed) });
// The same evidence, from a filter that starts otherwise.
const titled = (filter) => ({ active: search(false, [hit], { query: `${filter} and trashed = false` }), trashed: search(true, [], { query: `${filter} and trashed = true` }) });
const real = (over = {}) => ({ id: ids.sheet, title: hit.title, shared: false, permissions: [owner], searches: searches([hit], []), ...over });

test('two complete searches establish the trash status, and nothing less does', () => {
  assert.equal(trashStatus(real()), false);
  assert.equal(trashStatus(real({ searches: searches([], [hit]) })), true);
  assert.equal(trashStatus(real({ searches: searches([other, hit], [other]) })), false);
  const paged = (next, token = next) => ({
    active: search(false, [], { pages: [{ files: [other], nextPageToken: next }, { pageToken: token, files: [hit], nextPageToken: '' }] }),
    trashed: search(true),
  });
  assert.equal(trashStatus(real({ searches: paged('p2') })), false);

  const good = searches([hit], []);
  const unknown = {
    'no searches': undefined,
    'both': searches([hit], [hit]),
    'neither': searches([other], []),
    'same title, another file': searches([{ ...hit, id: 'copy' }], []),
    'only the active search': { active: good.active },
    'only the trashed search': { trashed: good.trashed },
    'a failed search': { ...good, trashed: { query: good.trashed.query, error: 'timeout' } },
    'no pages': { ...good, trashed: search(true, [], { pages: [] }) },
    'a page without results': { ...good, trashed: search(true, [], { pages: [{ nextPageToken: null }] }) },
    'an unread next page': { ...good, trashed: search(true, [], { pages: [{ files: [], nextPageToken: 'p2' }] }) },
    'an unsaid next page': { ...good, trashed: search(true, [], { pages: [{ files: [] }] }) },
    'a skipped page': paged('p2', 'p3'),
    'a missing first page': { ...good, trashed: search(true, [], { pages: [{ pageToken: 'p2', files: [], nextPageToken: null }] }) },
    'results the app calls incomplete': { ...good, trashed: search(true, [], { pages: [{ files: [], nextPageToken: null, incompleteSearch: true }] }) },
    'a result without an ID': { ...good, trashed: search(true, [{ title: hit.title }]) },
    'the same search twice': { active: good.active, trashed: good.active },
    'the searches swapped': { active: good.trashed, trashed: good.active },
    'a search for something else': { ...good, trashed: { ...good.trashed, query: "name = 'Other' and trashed = true" } },
    'no trash limit': { active: search(false, [hit], { query: TITLE }), trashed: good.trashed },
    'an alternative': { active: search(false, [hit], { query: `${TITLE} or trashed = false` }), trashed: search(true, [], { query: `${TITLE} or trashed = true` }) },
    'a negation': { active: search(false, [hit], { query: `not ${TITLE} and trashed = false` }), trashed: search(true, [], { query: `not ${TITLE} and trashed = true` }) },
    'two trash limits': { active: search(false, [hit], { query: `trashed = false and ${TITLE} and trashed = true` }), trashed: search(true, [], { query: `trashed = true and ${TITLE} and trashed = true` }) },
    'the limit only inside a title': { active: search(false, [hit], { query: "name = 'x and trashed = false'" }), trashed: search(true, [], { query: "name = 'x and trashed = true'" }) },
    'an unfinished quote': { active: search(false, [hit], { query: "name = 'x and trashed = false" }), trashed: search(true, [], { query: "name = 'x and trashed = true" }) },
    'junk': 'searched both, not in the trash',
    'a page token seen before': { ...good, trashed: search(true, [], { pages: [
      { files: [], nextPageToken: 'p2' }, { pageToken: 'p2', files: [], nextPageToken: 'p3' }, { pageToken: 'p3', files: [], nextPageToken: 'p2' }, { pageToken: 'p2', files: [], nextPageToken: null },
    ] }) },
    'a page that leads to itself': { ...good, trashed: search(true, [], { pages: [{ files: [], nextPageToken: 'p2' }, { pageToken: 'p2', files: [], nextPageToken: 'p2' }, { pageToken: 'p2', files: [], nextPageToken: null }] }) },
    'searches for another title': titled("name = 'Tapjob - Someone'"),
    'searches for the start of the title': titled("name contains 'Tapjob'"),
    'the title unescaped': titled(`name = '${hit.title}'`),
    'searches without a title': titled("mimeType = 'application/vnd.google-apps.spreadsheet'"),
    'a second condition': titled(`${TITLE} and starred = true`),
    'another title in the result': searches([{ ...hit, title: 'Tapjob - Renamed' }], []),
  };
  assert.equal(trashStatus(real({ searches: titled(`mimeType = 'application/vnd.google-apps.spreadsheet' and ${TITLE}`) })), false);
  assert.equal(trashStatus(real({ searches: searches([{ id: hit.id }], []) })), false, 'a result need not repeat the title');
  for (const title of [undefined, '', 'Tapjob - Renamed']) assert.equal(trashStatus(real({ title })), undefined, `now called ${title}`);
  for (const [name, evidence] of Object.entries(unknown)) {
    const file = real({ searches: evidence });
    assert.equal(trashStatus(file), undefined, name);
    const checked = checkSheet(binding, file, ME);
    assert.equal(checked.ok, false, name);
    // Read whole and still unclear is a finding. All else is the caller's to add.
    if (['both', 'neither', 'same title, another file', 'another title in the result'].includes(name)) {
      assert.match(checked.reason, /unknown/, name);
      assert.equal(checked.missing, undefined, name);
    } else assert.ok(checked.missing?.length && checked.missing.every((one) => one.startsWith('file.searches')), `${name}: ${checked.reason}`);
  }
});

test('a connector that reports trash status is believed, unless the searches disagree', () => {
  assert.equal(trashStatus({ trashed: false }), false);
  assert.equal(trashStatus({ trashed: true }), true);
  for (const trashed of [undefined, null, 'false', 0]) assert.equal(trashStatus({ trashed }), undefined);
  assert.equal(trashStatus(real({ trashed: false })), false);
  assert.equal(trashStatus(real({ trashed: true })), undefined);
  assert.equal(trashStatus(real({ trashed: false, searches: searches([], [hit]) })), undefined);
  assert.equal(trashStatus(real({ trashed: false, searches: { active: search(false, [hit]) } })), undefined);
});

test('the owner and sharing are read from the permission list', () => {
  assert.deepEqual(access(real()), { owner: ME, sharedWith: [] });
  assert.equal(checkSheet(binding, real(), ME).ok, true);
  assert.equal(checkSheet(binding, real({ permissions: [{ ...owner, deleted: false }], sharedWith: [] }), ME).ok, true);
  const shared = {
    'a person': { type: 'user', role: 'reader', emailAddress: OTHER },
    'anyone with the link': { type: 'anyone', role: 'reader' },
    'a domain': { type: 'domain', role: 'reader', domain: 'example.test' },
    'a group': { type: 'group', role: 'writer', emailAddress: 'group@example.test' },
    'the owner’s other address': { type: 'user', role: 'writer', emailAddress: 'per.son@example.test' },
  };
  for (const [name, entry] of Object.entries(shared)) {
    for (const flag of [true, false]) {
      const file = real({ shared: flag, permissions: [owner, entry] });
      assert.equal(access(file).sharedWith.length, 1, name);
      assert.match(checkSheet(binding, file, ME).reason, /shared/, name);
    }
  }
  const refused = {
    'no list': { permissions: undefined },
    'an empty list': { permissions: [] },
    'an unread list': { permissions: null },
    'a list without an owner': { permissions: [{ type: 'user', role: 'writer', emailAddress: ME }] },
    'two owners': { permissions: [owner, { ...owner, emailAddress: OTHER }] },
    'an owner without an address': { permissions: [{ type: 'user', role: 'owner' }] },
    'an entry without a role': { permissions: [owner, { type: 'user' }] },
    'shared, but only the owner listed': { shared: true },
    'an unread sharing flag': { shared: undefined },
    'another owner': { permissions: [{ ...owner, emailAddress: OTHER }] },
    'an owner in another case': { permissions: [{ ...owner, emailAddress: 'Person@example.test' }] },
    'an owner that disagrees with the list': { owner: OTHER },
    'sharing that disagrees with the list': { sharedWith: [OTHER] },
    'an owner whose account is deleted': { permissions: [{ ...owner, deleted: true }] },
    'an owner that may be deleted': { permissions: [{ ...owner, deleted: 'false' }] },
    'sharing that is not a list': { sharedWith: OTHER },
    'sharing that could not be read': { sharedWith: null },
  };
  const unread = {
    'no list': 'permissions', 'an empty list': 'permissions', 'an unread list': 'permissions', 'an entry without a role': 'permissions',
    'an unread sharing flag': 'shared', 'sharing that is not a list': 'sharedWith', 'sharing that could not be read': 'sharedWith',
  };
  for (const [name, over] of Object.entries(refused)) {
    const checked = checkSheet(binding, real(over), ME);
    assert.equal(checked.ok, false, name);
    assert.deepEqual(checked.missing, unread[name] && [`file.${unread[name]}`], name);
  }
  assert.equal(checkSheet(binding, { id: ids.sheet, owner: ME, sharedWith: [], shared: true, trashed: false }, ME).ok, false);
});

test('status, find and every running step accept the same evidence and refuse the same gaps', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-file-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.tapjob'));
  writeFileSync(join(root, '.tapjob', 'binding.json'), JSON.stringify(binding));
  const searchable = (r) => { r.Profile.find((p) => p.key === 'search').value = JSON.stringify({ titles: ['Example Role'], locations: ['Remote'], payFloor: null, skipEmployers: [], employerExceptions: [] }); };
  const checks = {
    status: (input) => !statusScreen(input, { lockRoot: join(root, 'locks') }).blocked,
    find: (input) => find('check', input, { lockRoot: join(root, 'locks') }).ok,
    step: (input) => openSheet({ ...input, root }, { now: NOW }).ok,
  };
  for (const [name, passes] of Object.entries(checks)) {
    const input = (file) => ({ now: NOW, binding, accounts: [ME], file, ...snapshot(searchable) });
    assert.equal(passes(input(real())), true, name);
    assert.equal(passes(input(real({ searches: undefined }))), false, `${name}: no searches`);
    assert.equal(passes(input(real({ searches: searches([], [hit]) }))), false, `${name}: in the trash`);
    assert.equal(passes(input(real({ shared: true }))), false, `${name}: shared`);
  }
});

test('a tab Tapjob does not own is left out of a step', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-file-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.tapjob'));
  writeFileSync(join(root, '.tapjob', 'binding.json'), JSON.stringify(binding));
  const { tabs } = snapshot();
  const input = { root, accounts: [ME], file: real(), tabs: { ...tabs, 'Setup check': { pages: [] } } };
  assert.equal(openSheet(input, { now: NOW }).ok, true);
});
