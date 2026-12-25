import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempFolder } from '../practice/temp.mjs';
import { renderScreen, external, screenTime } from '../skills/shared/lib/render.mjs';
import { TABS } from '../skills/shared/lib/schema.mjs';
import { encodeRecord } from '../skills/shared/lib/table.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { records, snapshot, ids, wholeTab, NOW } from '../skills/shared/fixtures/records.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { planSetup } from '../skills/tapjob-setup/scripts/setup.mjs';
import { refusalScreen } from '../skills/tapjob-track/lib/screen.mjs';

test('lays out header, list items, table, rule and next actions', () => {
  const screen = renderScreen({
    skill: 'Status', context: [], time: '14:30', items: ['✓✓ Confirmed · 1', '! Needs you · 2'],
    tables: [{ headers: ['What needs you', 'Jobs waiting'], rows: [['Sign in · Employer C', '1']] }],
    actions: ['Say “finish the rest”.', 'Say “find jobs”.'],
  });
  assert.equal(screen, [
    '**Tapjob · Status · 14:30**', '',
    '- ✓✓ Confirmed · 1', '- ! Needs you · 2', '',
    '| What needs you | Jobs waiting |', '| --- | --- |', '| Sign in · Employer C | 1 |', '',
    '---', '',
    '**What you can do next**', '',
    '- Say “finish the rest”.', '- Say “find jobs”.', '',
  ].join('\n'));
});

test('a screen always ends with one to four actions', () => {
  const base = { skill: 'Status', time: '14:30', items: ['x'] };
  assert.throws(() => renderScreen({ ...base, actions: [] }));
  assert.throws(() => renderScreen({ ...base, actions: ['a', 'b', 'c', 'd', 'e'] }));
});

test('text from outside cannot add lines, cells, links or formatting', () => {
  const hostile = 'A|B\n---\n[click](http://evil.example.test) <img> **x** www.evil.example.test';
  const shown = external(hostile);
  assert.doesNotMatch(shown, /\n|(?<!\\)[|[\]<>*]|:\/\/|(?<!\\)www\./);
  assert.equal(external('a'.repeat(500)).length <= 121, true);
});

// Every screen of one run has to show one clock: the zone in the Sheet, and this
// machine's until that is saved. Setup saves this machine's.
test('every screen shows the person’s own time, also when nothing is set up yet or the step is refused', () => {
  const before = process.env.TZ;
  const lockRoot = tempFolder('tapjob-screens-');
  process.env.TZ = 'Asia/Tokyo';
  try {
    const now = '2026-12-23T22:30:00Z';
    const all = records();
    all.Profile = all.Profile.filter((r) => !['mailbox', 'setupComplete'].includes(r.key));
    all.Profile.push({ key: 'setupComplete', value: 'false', scope: '', source: 'setup', updatedAt: null });
    const header = Object.keys(TABS.Profile.columns);
    const Profile = wholeTab([header, ...all.Profile.map((r) => encodeRecord('Profile', r, header))]);
    const other = { ...Profile, pages: Profile.pages.map((page) => ({ ...page, values: page.values.map((r) => (r[0] === 'timeZone' ? ['timeZone', 'Nowhere/Real', ...r.slice(2)] : r)) })) };
    const binding = { profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true };
    const file = { id: ids.sheet, owner: 'person@example.test', sharedWith: [], trashed: false };
    const screens = (tabs) => ({
      status: statusScreen({ now, binding, accounts: ['person@example.test'], file, tabs }).text,
      shared: statusScreen({ now, binding, accounts: ['person@example.test'], file: { ...file, sharedWith: ['other@example.test'] }, tabs }).text,
      find: find('check', { now, tabs }).screen,
      track: refusalScreen('Refused.', { now, tabs }),
      setup: planSetup({ tabs }, { now, lockRoot }).screen,
    });
    for (const [name, screen] of Object.entries(screens({ Profile }))) assert.match(screen, /· 14:30\*\*/, name);
    for (const [name, screen] of Object.entries(screens({ Profile: other }))) assert.match(screen, /· 07:30\*\*/, name);
    assert.match(planSetup({ timeZone: 'America/New_York' }, { now, lockRoot }).screen, /· 17:30\*\*/);
    assert.match(statusScreen({ now, tabs: {} }).text, /· 07:30\*\*/);
    assert.equal(screenTime(now, 'UTC'), '22:30 UTC');
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test('the rows of a double key are named in full on every screen', () => {
  const row = (key) => [key, '{}', '', 'tapjob-find', ''];
  const key = `coverage/${ids.run}/${'careers of one employer '.repeat(3).trim()}/1`;
  const twice = snapshot();
  const { values } = twice.tabs.Profile.pages[0];
  values.push(row(key), row(key));
  Object.assign(twice.tabs.Profile.pages[0], { count: values.length, grid: { before: values.length, after: values.length } });
  let reason;
  try { loadStore(twice, { tabs: ['Profile'] }); } catch (error) { reason = error.message; }
  assert.match(reason, /rows \d+ and \d+\..*delete row \d+/);
  const last = `delete row ${values.length}, then run this again`;
  for (const screen of [refusalScreen(reason, { now: NOW, tabs: twice.tabs }), statusScreen({ now: NOW, binding: { sheetId: ids.sheet, profileId: ids.profile }, ...twice }).text]) assert.ok(screen.includes(last), screen);
});
