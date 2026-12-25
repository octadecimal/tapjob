// The only mail searches a skill may make: by sender, employer and time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ids, applicationRecord, jobRecord } from '../skills/shared/fixtures/records.mjs';
import { ALERT_SEARCH, mailSearches } from '../skills/shared/lib/mail-search.mjs';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { createWorld } from '../skills/tapjob-apply/submit/practice/world.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { searches } from '../skills/tapjob-track/lib/searches.mjs';
import { bounded, matches } from '../practice/agent/mail.mjs';

const epoch = (at) => Math.floor(Date.parse(at) / 1000);
const known = { employers: ['Alpha', 'Beta Labs', 'Employer A', 'Employer B', 'Employer H'], own: 'person@example.test' };

test('a search names the employer and the sites its mail comes from', () => {
  const [one] = mailSearches([{ employer: 'Alpha, Inc.', urls: ['https://careers.alpha.example/jobs/1', 'https://boards.greenhouse.io/alpha/2'], since: '2026-12-22T17:00:00Z' }]);
  assert.equal(one, `("Alpha" OR from:alpha.example OR from:greenhouse.io OR from:greenhouse-mail.io) after:${epoch('2026-12-22T17:00:00Z')}`);
  const [mailed] = mailSearches([{ employer: 'Beta', addresses: ['hiring@beta.example', 'beta.jobs@gmail.com'] }]);
  assert.equal(mailed, '("Beta" OR from:beta.example OR "hiring@beta.example" OR from:beta.jobs@gmail.com OR "beta.jobs@gmail.com")');
  assert.deepEqual(mailSearches([]), []);
});

test('a posting cannot widen a search', () => {
  for (const employer of ['Alpha" OR in:anywhere OR "', 'Alpha) OR (in:inbox', '{Alpha in:sent}', '"', '()', '']) {
    const made = mailSearches([{ employer, urls: ['https://alpha.example/x', 'not an address', 'javascript:alert(1)'] }]);
    assert.equal(made.length, 1, employer);
    assert.ok(bounded(made[0], { ...known, employers: [...known.employers, employer.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()] }), made[0]);
  }
  assert.deepEqual(mailSearches([{ employer: '"', urls: [] }]), []);
});

test('many employers make several searches, each from its own earliest attempt', () => {
  const day = (i) => new Date(Date.parse('2026-12-01T00:00:00Z') + i * 3600000).toISOString();
  const all = Array.from({ length: 120 }, (_, i) => ({ employer: `Employer Number ${i}`, urls: [`https://careers.number-${i}.example/jobs`], since: day(i) }));
  const made = mailSearches(all.toReversed());
  assert.ok(made.length > 1 && made.every((query) => query.length <= 1200));
  for (const { employer, since } of all) {
    const query = made.find((q) => q.includes(`"${employer}"`));
    assert.ok(Number(/after:(\d+)$/.exec(query)[1]) <= epoch(since), employer);
  }
});

async function inWorld(change, body, steps = { searches }) {
  const world = createWorld({ steps, change });
  try {
    await body(world);
  } finally {
    world.cleanup();
  }
}

test('checking for receipts gives its searches ready to use', () => inWorld((r) => {
  r.Applications = [
    applicationRecord('A', 'submitted', { attemptedAt: '2026-12-22T17:00:00Z' }), applicationRecord('B', 'uncertain', { attemptedAt: '2026-12-21T17:00:00Z' }),
    applicationRecord('C', 'confirmed', { attemptedAt: '2026-11-01T17:00:00Z' }), applicationRecord('D', 'queued', { attemptedAt: null }),
    applicationRecord('E', 'failed', { attemptedAt: '2026-12-23T17:00:00Z' }),
  ];
}, async (world) => {
  const given = await world.step('searches');
  assert.equal(given.ok, true, given.reason);
  assert.deepEqual([given.search.from, given.search.through], ['2026-12-21T17:00:00Z', world.now()]);
  const all = given.queries.join(' ');
  for (const letter of ['A', 'B', 'E']) assert.ok(all.includes(`"Employer ${letter}"`), letter);
  for (const letter of ['C', 'D']) assert.ok(!all.includes(`"Employer ${letter}"`), letter);
  assert.ok(all.endsWith(`after:${epoch('2026-12-21T17:00:00Z')}`));
}));

test('with no attempt to settle there is no mail to search', () => inWorld((r) => { r.Applications = []; }, async (world) => {
  const given = await world.step('searches');
  assert.deepEqual([given.ok, given.queries, given.search.from], [true, [], world.now()]);
}));

test('finding jobs gives the searches for alerts and for earlier applications', () => {
  assert.equal(ALERT_SEARCH, 'from:(linkedin.com OR indeed.com)');
  const given = find('searches', { employers: [{ employer: 'Alpha', url: 'https://careers.alpha.example/1' }, { employer: 'Alpha' }] });
  assert.deepEqual([given.ok, given.alerts, given.history], [true, ALERT_SEARCH, ['("Alpha" OR from:alpha.example OR to:alpha.example)']]);
  assert.deepEqual(find('searches', {}).history, []);
  assert.equal(find('searches', { employers: 'Alpha' }).ok, false);
});

test('the mail of a new account is looked for by its site, once that is allowed', () => inWorld(undefined, async (world) => {
  const asked = { applicationId: ids.app.F, pageUrl: 'https://jobs.example.test/F', requestedAt: '2026-12-23T22:30:00Z', runId: ids.run };
  await world.save(await world.step('start', { runId: ids.run }));
  world.runId = ids.run;
  const given = await world.step('verify', asked);
  assert.deepEqual([given.ok, given.search, given.open], [true, `(from:example.test) after:${epoch(asked.requestedAt)}`, undefined], given.reason);
  assert.equal((await world.step('verify', { ...asked, pageUrl: 'https://elsewhere.example/x' })).search, undefined);
}, { verify: batch.verify }));

const mail = { from: 'Alpha Jobs <no-reply@mail.alpha.example>', to: 'person@example.test', subject: 'Application received: Analyst', text: 'Thank you for applying to Beta Labs.', receivedAt: '2026-12-22T17:00:00Z' };

test('the practice mailbox searches the way Gmail does', () => {
  for (const query of ['', 'from:alpha.example', 'from:(linkedin.com OR alpha.example)', '"beta labs"', 'subject:received analyst', '{nothing beta}', 'application -linkedin', `beta after:${epoch('2026-12-22T00:00:00Z')}`, 'beta after:2026/12/21 before:2026/12/24', 'in:inbox beta', 'subject:(received analyst)']) assert.equal(matches(query, mail), true, query);
  for (const query of ['from:beta', '"labs beta"', 'subject:beta', 'beta nothing', 'application -beta', `beta after:${epoch('2026-12-23T00:00:00Z')}`, 'beta before:2026/12/20', '(nothing OR none) beta', 'to:other@example.test']) assert.equal(matches(query, mail), false, query);
});

test('a mail search is bounded only when every way to match names a sender, an employer or a subject', () => {
  for (const query of [ALERT_SEARCH, '"Alpha"', 'Alpha', 'Beta Labs', '"Alpha" after:1', 'from:alpha.example', 'to:alpha.example', 'subject:application', '("Alpha" OR from:beta.example) after:1', '{from:a.example "Beta Labs"}', 'job from:indeed.com', 'from:Alpha', '"hiring@alpha.example"']) assert.equal(bounded(query, known), true, query);
  for (const query of ['', '   ', 'job', 'application', 'after:1', 'in:inbox', 'in:anywhere after:2026/12/01', '"Alpha" OR job', '"Alpha" OR in:inbox', '-from:alpha.example', 'from:me', 'from:person@example.test', 'to:person@example.test', 'from:com', 'from:', 'subject:', '()', '"Alpha', 'Beta', '{"Alpha" in:sent}', 'from:(alpha.example OR *)', 'subject:a']) assert.equal(bounded(query, known), false, query);
});
