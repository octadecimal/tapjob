// A receipt can come after an attempt was recorded as not sent. Nothing goes out
// there again before this run has looked for it.
import { test as _unusedTest } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ids, jobRecord, applicationRecord } from '../skills/shared/fixtures/records.mjs';
import { acknowledged, applyOnce, createWorld, startRun, stopRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { TABS } from '../skills/shared/lib/schema.mjs';
import { readSnapshot } from '../skills/shared/practice/services.mjs';
import { adaptV2Records, forEachSchemaVersion, wrapV2Sheet } from './helpers/schema-versions.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { matches } from '../practice/agent/mail.mjs';
import * as track from '../skills/tapjob-track/lib/reconcile.mjs';
import { matchMessage } from '../skills/tapjob-track/lib/receipts.mjs';
import { searches } from '../skills/tapjob-track/lib/searches.mjs';

const manifest = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
const app = manifest.applicationId;
const rejects = (world) => { world.submits += 1; return { kind: 'validationRejection', message: 'Error', fields: ['phone'] }; };
const receipt = {
  messageId: 'late-1', account: 'person@example.test', from: 'jobs@example.test', subject: 'Application received: Example Role',
  text: `Employer H received your application for Example Role (${manifest.destination}).`, receivedAt: '2026-12-23T22:35:00.000Z', kind: 'receipt',
};

forEachSchemaVersion('late-mail', ({ version, test }) => {
// Only the job of the manifest is left to do, and its first attempt was refused by
// the form. `more` adds to the Sheet. Then a new run.
async function afterRejection(more, body, { session } = {}) {
  const change = (r) => {
    r.Applications = r.Applications.filter((row) => row.applicationId === app);
    r.Jobs = r.Jobs.filter((job) => job.jobId === manifest.jobId);
    more?.(r);
    const approved = r.Profile.find((row) => row.key === `batch/${ids.batch}`);
    approved.value = JSON.stringify({ ...JSON.parse(approved.value), count: r.Applications.length });
    if (version === 2) adaptV2Records(r);
  };
  const world = createWorld({ version, steps: { ...batch, verify: ({ env: more, ...input }, env) => batch.verify(input, { ...env, ...more }), ...track, reconcile: (input, env) => track.reconcile(input, { ...env, session }), searches: (input, env) => searches(input, { ...env, session }) }, change });
  wrapV2Sheet(world.services, version);
  const save = async (name, extra) => {
    const result = await world.step(name, extra);
    await world.save(result);
    return result;
  };
  const set = async (tab, find, changes) => {
    const { tabs } = await readSnapshot(world.services, [tab]);
    const headers = tabs[tab].pages[0].values[0];
    const { _row } = (await world.store())[tab.toLowerCase()].find(find);
    await world.services.sheet.updateCells(Object.entries(changes).map(([header, value]) => ({ tab, row: _row, column: headers.indexOf(header), value })));
  };
  const look = async ({ messages = [], complete = true, findings, mailbox, saved = true, search: given } = {}) => {
    const search = given ?? (await world.step('searches')).search;
    const input = { search: { ...search, complete }, messages, ...(findings && { findings }), ...(mailbox !== undefined && { mailbox }) };
    const found = await world.step('reconcile', input);
    if (saved) await world.save(found);
    return { found, confirmed: await world.step('reconciled', { search: input.search }) };
  };
  try {
    await startRun(world, ids.run);
    const first = await applyOnce(world, manifest, { site: rejects });
    assert.equal(first.ok, true, first.reason);
    assert.equal((await world.row(app)).state, 'rejected');
    await stopRun(world);
    const started = await startRun(world, ids.otherRun);
    await body({ world, save, set, look, started, retry: () => world.step('planRetry', { applicationId: app, manifest }) });
  } finally {
    world.cleanup();
  }
}

test('a refused form is not sent again while a late receipt waits in the mailbox', async () => {
  await afterRejection(null, async ({ world, save, look, started, retry }) => {
    assert.deepEqual([started.unfinished, started.mailFirst], [[], [app]]);
    assert.deepEqual((await save('next', { mode: 'here' })).retry, [app]);
    const early = await retry();
    assert.deepEqual([early.ok, early.reconcile, early.mailFirst, early.appends], [false, true, [app], undefined]);
    const { confirmed } = await look({ messages: [receipt] });
    assert.equal(confirmed.mailFirst, undefined);
    assert.equal((await world.row(app)).state, 'uncertain');
    assert.equal((await retry()).ok, false);
    assert.equal(world.submits, 1);
  });
  // The same with what was found not saved: the search does not count.
  await afterRejection(null, async ({ look, retry }) => {
    assert.deepEqual((await look({ messages: [receipt], saved: false })).confirmed.mailFirst, [app]);
    assert.deepEqual((await retry()).mailFirst, [app]);
  });
});

test('once this run has looked and found nothing, it is tried again, and a later run looks anew', () => afterRejection(null, async ({ world, save, set, look, retry }) => {
  const { found } = await look();
  assert.deepEqual([found.ok, (await world.row(app)).state], [true, 'rejected']);
  const planned = await retry();
  assert.equal(planned.ok, true, planned.reason);
  await world.save(planned);
  await stopRun(world);
  const { mailFirst } = await startRun(world, ids.make(990));
  assert.deepEqual(mailFirst, [app], 'its first attempt, for the row that follows it');
  assert.deepEqual((await save('next', { mode: 'away' })).mailFirst, [app]);
  const again = { ...manifest, applicationId: planned.applicationId };
  await set('Applications', (row) => row.applicationId === planned.applicationId, { state: 'prepared', channel: 'web', destination: manifest.destination });
  const early = await applyOnce(world, again, { site: acknowledged });
  assert.deepEqual([early.ok, early.mailFirst, world.submits], [false, [app], 1]);
  await look();
  assert.equal((await applyOnce(world, again, { site: acknowledged })).ok, true);
  assert.equal(world.submits, 2);
}));

test('another role at the employer waits for the same look, and other employers do not', async () => {
  const roles = (r) => {
    const { employer, employerKey, listId } = r.Jobs[0];
    r.Jobs.push(jobRecord('A', { employer, employerKey, listId, url: 'https://role.example.test/a', selected: false }), jobRecord('B', { listId, url: 'https://b.example.test/b', selected: false }));
    r.Applications.push(applicationRecord('A', 'parked', { blockers: ['signIn'], nextAction: 'Sign in' }), applicationRecord('B', 'queued', { destination: '', channel: '' }));
  };
  await afterRejection(roles, async ({ save, set, look }) => {
    await set('Jobs', (job) => job.jobId === manifest.jobId, { selected: false });
    await set('Jobs', (job) => job.jobId === ids.job.A, { selected: true });
    await set('Applications', (row) => row.applicationId === ids.app.A, { state: 'queued', blockers: '[]', channel: '', destination: '' });
    const held = await save('next', { mode: 'away' });
    assert.deepEqual([held.ok, held.reconcile, held.mailFirst], [false, true, [app]]);
    await set('Jobs', (job) => job.jobId === ids.job.B, { selected: true });
    const other = await save('next', { mode: 'away' });
    assert.deepEqual([other.job.jobId, other.mailFirst], [ids.job.B, [app]]);
    await set('Jobs', (job) => job.jobId === ids.job.B, { selected: false });
    await look();
    assert.equal((await save('next', { mode: 'away' })).job.jobId, ids.job.A);
  });
  // The same when only the person can tell: the rest goes on, and the run can end.
  await afterRejection(roles, async ({ save, set, look }) => {
    await set('Jobs', (job) => job.jobId === manifest.jobId, { selected: false });
    await set('Jobs', (job) => job.jobId === ids.job.A, { selected: true });
    await set('Applications', (row) => row.applicationId === ids.app.A, { state: 'queued', blockers: '[]', channel: '', destination: '' });
    const { confirmed } = await look({ messages: [{ ...receipt, text: 'Thank you.' }] });
    const done = await save('next', { mode: 'away' });
    assert.deepEqual([done.ok, done.done, done.mailFirst, done.askAbout], [true, true, [app], confirmed.askAbout]);
    assert.equal(done.askAbout.length, 1);
    await look({ findings: [{ applicationId: app, finding: 'notAbout', messageId: receipt.messageId, statement: 'No, another one.' }] });
    assert.equal((await save('next', { mode: 'away' })).job.jobId, ids.job.A);
  });
  // With more than one role allowed there, or no retry left, nothing is searched for.
  await afterRejection(null, async ({ world, set }) => {
    await set('Jobs', (job) => job.jobId === manifest.jobId, { selected: false });
    await stopRun(world);
    assert.deepEqual((await startRun(world, ids.make(990))).mailFirst, []);
  });
});

test('where mail cannot be searched, only their word that no confirmation came lets it go', () => afterRejection(null, async ({ world, save, look, retry }) => {
  const word = { applicationId: app, finding: 'noConfirmation', statement: 'I got nothing from them.' };
  const refused = (result) => result.found.refused.map((one) => one.reason);
  assert.match(refused(await look({ findings: [word] }))[0], /that search counts/);
  await stopRun(world);
  await startRun(world, ids.make(990));
  // Without a search, or their words, it stays.
  const unsaid = await world.step('reconcile', { findings: [word] });
  assert.match(unsaid.refused[0].reason, /Search mail first/);
  assert.deepEqual((await look({ complete: false })).confirmed.mailFirst, [app]);
  assert.match(refused(await look({ complete: false, findings: [{ ...word, statement: ' ' }] }))[0], /own words/);
  assert.equal((await retry()).ok, false);
  const done = await save('next', { mode: 'away' });
  assert.equal(done.ok, true);
  assert.deepEqual(refused(await look({ complete: false, findings: [word] })), []);
  assert.deepEqual([(await world.row(app)).state, (await world.row(app)).evidence.at(-1).kind], ['rejected', 'personNoConfirmation']);
  assert.equal((await retry()).ok, true);
}));

test('a search that ended before the attempt did is no look for its answer', () => afterRejection(null, async ({ world, save, look, retry }) => {
  await look();
  await world.save(await retry());
  const { search } = await world.step('searches');
  const { applicationId } = (await world.store()).applications.at(-1);
  world.later(5 / 60);
  const row = (await world.store()).applications.at(-1);
  const at = Object.fromEntries(Object.keys(TABS.Applications.columns).map((header, i) => [header, i]));
  await world.services.sheet.updateCells(Object.entries({ channel: 'web', destination: manifest.destination, state: 'prepared' }).map(([header, value]) => ({ tab: 'Applications', row: row._row, column: at[header], value })));
  await applyOnce(world, { ...manifest, applicationId }, { site: rejects });
  assert.deepEqual([(await world.row(applicationId)).state, world.submits], ['rejected', 2]);
  world.later(2 / 60);
  const again = () => world.step('planRetry', { applicationId, manifest: { ...manifest, applicationId } });
  assert.deepEqual((await look({ search })).confirmed.mailFirst, [applicationId]);
  assert.deepEqual((await again()).mailFirst, [applicationId]);
  // Nor one from between the attempt and its result, or their word on top of it.
  const { attemptedAt } = await world.row(applicationId);
  const word = { applicationId, finding: 'noConfirmation', statement: 'I got nothing.' };
  const between = await look({ search: { ...search, through: attemptedAt }, findings: [word] });
  assert.match(between.found.refused[0].reason, /Search mail again/);
  assert.deepEqual(between.confirmed.mailFirst, [applicationId]);
  assert.equal((await look()).confirmed.mailFirst, undefined);
  assert.equal((await again()).ok, true);
}));

// A receipt that fits two attempts that were not sent, and names neither.
const either = { ...receipt, messageId: 'either-1', text: 'Thank you for applying for Example Role.' };
const two = (r) => {
  r.Jobs.push(jobRecord('A', { employer: 'Other Employer', employerKey: 'otheremployer', title: 'Example Role', url: 'https://jobs.example.test/a', listId: r.Jobs[0].listId, selected: false }));
  r.Applications.push(applicationRecord('A', 'rejected', { attemptedAt: '2026-12-23T20:00:00.000Z' }));
};

test('mail that may be about an attempt holds it until the person says it is not', () => afterRejection(two, async ({ world, save, look, retry }) => {
  const { found, confirmed } = await look({ messages: [either] });
  assert.deepEqual([found.appends.length, confirmed.mailFirst], [1, [app]]);
  const question = { applicationId: app, messageId: 'either-1', from: 'example.test', receivedAt: receipt.receivedAt };
  const asked = ({ askAbout }) => askAbout.map(({ applicationId, messageId, from, receivedAt }) => ({ applicationId, messageId, from, receivedAt }));
  assert.deepEqual(asked(confirmed), [question]);
  const held = await retry();
  assert.deepEqual([held.ok, /Ask the person/.test(held.reason), asked(held)], [false, true, [question]]);
  // Nothing else is left, and looking again would not help: the run can end.
  const done = await save('next', { mode: 'away' });
  assert.deepEqual([done.ok, done.done, done.retry], [true, true, [app]]);
  // Another run looks again, finds the same mail and still asks.
  await stopRun(world);
  assert.deepEqual((await startRun(world, ids.make(990))).mailFirst, [app]);
  assert.deepEqual((await look({ messages: [either] })).confirmed.mailFirst, [app]);
  const say = async (finding) => (await look({ findings: [{ applicationId: app, messageId: 'either-1', statement: 'That was for the other one.', ...finding }] }));
  const refusal = async (finding) => (await say(finding)).found.refused[0].reason;
  assert.match(await refusal({ finding: 'notAbout', statement: '' }), /own words/);
  assert.match(await refusal({ finding: 'notAbout', messageId: 'other' }), /no open question/);
  assert.equal((await retry()).ok, false);
  const { found: answer, confirmed: free } = await say({ finding: 'notAbout' });
  assert.deepEqual([answer.refused, free.mailFirst, (await world.row(app)).state], [[], undefined, 'rejected']);
  assert.equal((await retry()).ok, true);
  assert.match(await refusal({ finding: 'notAbout' }), /no open question/, 'asked once');
}));

test('their word that it is about an attempt settles it for both', async () => {
  await afterRejection(two, async ({ world, look, retry }) => {
    await look({ messages: [either] });
    const { found } = await look({ findings: [{ applicationId: app, finding: 'about', messageId: 'either-1', statement: 'Yes, that one.' }] });
    assert.deepEqual([found.refused, (await world.row(app)).state, (await retry()).ok], [[], 'uncertain', false]);
    await stopRun(world);
    world.later(49);
    await startRun(world, ids.make(990));
    const { found: later } = await look({ findings: [{ applicationId: app, finding: 'notSubmitted', statement: 'It is not there.' }] });
    assert.match(later.refused[0].reason, /says it did go through/);
  });
  await afterRejection(two, async ({ look, retry }) => {
    await look({ messages: [either] });
    const { confirmed } = await look({ findings: [{ applicationId: ids.app.A, finding: 'about', messageId: 'either-1', statement: 'Yes, that one.' }] });
    assert.equal(confirmed.mailFirst, undefined);
    assert.equal((await retry()).ok, true);
  });
});

test('mail that names an attempt that was not sent is never taken for another one alone', () => {
  const jobs = ['a', 'b'].map((id) => ({ jobId: id, employer: 'Example', title: 'Engineer', url: `https://jobs.example.test/${id}`, aliases: [], postingId: '' }));
  const row = (id, state) => ({ applicationId: id, jobId: id, state, channel: 'web', destination: `https://jobs.example.test/${id}`, attemptedAt: '2026-12-23T20:00:00.000Z' });
  const rows = [row('a', 'rejected'), row('b', 'submitted')];
  const about = (text) => matchMessage({ ...receipt, subject: 'Received', text }, rows, jobs);
  assert.deepEqual(about('Example got your application for Engineer: https://jobs.example.test/a'), { match: 'ambiguous', candidates: ['b', 'a'] });
  assert.equal(about('Example got your application for Engineer: https://jobs.example.test/b').applicationId, 'b');
  assert.equal(about('Example got your application for Engineer').applicationId, 'b');
});

test('an answer that looks older than its attempt still counts for two minutes, and never for a wrong one', () => {
  const jobs = ['a', 'b'].map((id) => ({ jobId: id, employer: 'Example', title: 'Engineer', url: `https://jobs.example.test/${id}`, aliases: [], postingId: '' }));
  const at = (seconds) => new Date(Date.parse('2026-12-23T20:00:00Z') + seconds * 1000).toISOString();
  const row = (id, seconds, over) => ({ applicationId: id, jobId: id, state: 'submitted', channel: 'web', destination: `https://jobs.example.test/${id}`, attemptedAt: at(seconds), ...over });
  const named = 'Example got your application for Engineer: https://jobs.example.test/b';
  const match = (rows, over) => matchMessage({ ...receipt, receivedAt: at(0), subject: 'Received', text: 'Example got your application for Engineer', ...over }, rows, jobs);
  const b = { match: 'matched', applicationId: 'b', candidates: [] };
  // Gmail gives whole seconds, so even with the right clock an answer at once looks older.
  for (const seconds of [0.9, 1, 90, 120]) assert.deepEqual(match([row('b', seconds)]), b, `${seconds} s`);
  for (const seconds of [121, 180]) assert.equal(match([row('b', seconds)], { text: named }).match, 'unmatched', `${seconds} s`);
  // Two that fit equally well, and one of them that the message names.
  assert.deepEqual(match([row('a', 30), row('b', 90)]), { match: 'ambiguous', candidates: ['a', 'b'] });
  assert.deepEqual(match([row('a', 30), row('b', 90)], { text: named }), b);
  // One that was made before it goes first, unless it names the other.
  assert.equal(match([row('a', -30), row('b', 90)]).applicationId, 'a');
  assert.deepEqual(match([row('a', -30), row('b', 90)], { text: named }), { match: 'ambiguous', candidates: ['a', 'b'] });
  assert.deepEqual(match([row('a', -40), row('a', -30, { applicationId: 'a2' }), row('b', 90)]), { match: 'ambiguous', candidates: ['a', 'a2', 'b'] });
  // Nobody at the employer answers before the application is there.
  for (const kind of ['other', 'interview', 'rejection']) assert.equal(match([row('b', 90)], { kind, text: named }).match, 'unmatched', kind);
  const sent = row('b', 90, { state: 'emailed', channel: 'email', destination: 'hiring@example.test' });
  assert.equal(match([sent], { kind: 'bounce', from: 'postmaster@example.test', text: 'Not delivered: hiring@example.test' }).applicationId, 'b');
});

test('with the clock of this machine ahead, the receipt is searched for and confirms the application', () => afterRejection((r) => {
  const row = r.Applications[0];
  r.Jobs.push({ ...r.Jobs[0], jobId: ids.job.B, employer: 'Beta', employerKey: 'beta', title: 'Analyst', url: 'https://jobs.beta.example/1', aliases: [], postingId: 'REQ-77' });
  r.Applications.push({ ...row, applicationId: ids.app.B, jobId: ids.job.B, state: 'submitted', destination: 'https://jobs.beta.example/1', attemptedAt: '2026-12-23T21:00:00.500Z', evidence: [{ at: '2026-12-23T21:00:05Z', kind: 'nativeSuccess', detail: 'x' }], nextAction: '' });
}, async ({ world, look }) => {
  const mail = { messageId: 'early-1', account: 'person@example.test', from: 'Jobs <no-reply@beta.example>', subject: 'Received', text: 'Beta got your application for Analyst, REQ-77.', receivedAt: '2026-12-23T20:58:31Z', kind: 'receipt' };
  const { queries } = await world.step('searches');
  assert.ok(queries.some((query) => matches(query, mail)), queries.join(' '));
  const { found } = await look({ messages: [mail] });
  assert.equal(found.ok, true, found.reason);
  assert.equal((await world.row(ids.app.B)).state, 'confirmed');
}));

test('no word is taken before they were asked, nor in place of that question', () => afterRejection(two, async ({ look, retry }) => {
  const say = (finding, more) => ({ applicationId: app, finding, statement: 'Not that I know.', ...more });
  const { found } = await look({ messages: [either], complete: false, findings: [say('notAbout', { messageId: 'either-1' }), say('noConfirmation')] });
  assert.match(found.refused[0].reason, /no open question/);
  assert.match(found.refused[1].reason, /Ask the person/);
  assert.equal((await retry()).ok, false);
}));

test('their word counts only once the Sheet shows it', () => afterRejection(null, async ({ look, retry }) => {
  const word = { applicationId: app, finding: 'noConfirmation', statement: 'I got nothing from them.' };
  assert.deepEqual((await look({ complete: false, findings: [word], saved: false })).confirmed.mailFirst, [app]);
  assert.equal((await retry()).ok, false);
}));

test('the record of the look is this run’s, account’s and folder’s, and a damaged one is none', () => afterRejection(null, async ({ world, look, retry }) => {
  await look();
  assert.equal((await retry()).ok, true);
  const [folder] = readdirSync(world.lockRoot);
  const file = join(world.lockRoot, folder, 'mail.json');
  const good = JSON.parse(readFileSync(file, 'utf8'));
  for (const wrong of [{ runId: ids.run }, { deviceId: ids.make(5) }, { mailbox: 'other@example.test' }, { root: world.lockRoot }]) {
    writeFileSync(file, JSON.stringify({ ...good, ...wrong }));
    assert.equal((await retry()).ok, false, JSON.stringify(wrong));
  }
  writeFileSync(file, '{');
  assert.equal((await retry()).ok, false, 'damaged');
}));

// ---- Claude Code: whose mailbox it is ----

const session = 'session-1';
const recent = 'deliveredto:person@example.test newer_than:30d';
const ever = 'deliveredto:person@example.test';
const theirs = { query: recent, found: true };
const nothing = { query: ever, found: false };
const saysNothing = [{ applicationId: app, finding: 'noConfirmation', statement: 'Nothing came.' }];
const recordOf = (world) => join(world.lockRoot, readdirSync(world.lockRoot)[0], 'mailbox.json');

test('in Claude Code an empty search counts once the mailbox was shown to be theirs', () => afterRejection(null, async ({ world, look, retry }) => {
  assert.deepEqual((await world.step('searches')).mailbox, [recent, ever]);
  const asked = await look({ saved: false });
  assert.deepEqual(asked.found.missing, ['mailbox']);
  assert.match(asked.found.reason, /deliveredto:person@example\.test newer_than:30d/);
  assert.deepEqual((await retry()).mailFirst, [app]);
  const { found, confirmed } = await look({ mailbox: theirs, findings: saysNothing });
  assert.match(found.refused[0].reason, /that search counts/, 'as without Claude Code');
  assert.equal(confirmed.mailFirst, undefined);
  assert.equal((await retry()).ok, true);
  assert.doesNotMatch(readFileSync(recordOf(world), 'utf8'), /newer_than|thread/);
}, { session }));

test('in Claude Code another mailbox, an empty one and a failed search show nothing, and the person is asked', async () => {
  for (const mailbox of [nothing, { query: recent, failed: true }, { query: ever, failed: true }]) {
    await afterRejection(null, async ({ world, save, look, retry }) => {
      assert.deepEqual((await look({ mailbox })).confirmed.mailFirst, [app], 'an empty search clears nothing');
      assert.deepEqual((await retry()).mailFirst, [app]);
      // The run goes on with what else there is, and does not search for it again.
      assert.equal((await save('next', { mode: 'here' })).ok, true);
      const again = await look({ findings: saysNothing });
      assert.deepEqual([again.found.refused, again.confirmed.mailFirst], [[], undefined]);
      assert.equal((await retry()).ok, true);
    }, { session });
  }
});

test('in Claude Code only an answer to the right searches counts', () => afterRejection(null, async ({ look, retry }) => {
  const wrong = [
    true, {}, { found: true }, { query: 'deliveredto:other@example.test newer_than:30d', found: true }, { query: 'from:jobs@example.test', found: true },
    // The second search is still to be made.
    { query: recent, found: false }, { query: recent }, { query: recent, found: 'yes' }, { query: recent, found: true, failed: true },
  ];
  for (const mailbox of wrong) assert.deepEqual((await look({ mailbox, saved: false })).found.missing, ['mailbox'], JSON.stringify(mailbox));
  assert.equal((await retry()).ok, false);
  assert.equal((await look({ mailbox: { query: ever, found: true } })).confirmed.mailFirst, undefined);
}, { session }));

test('in Claude Code what was shown lasts 15 minutes, and only for this run, account and folder', () => afterRejection(null, async ({ world, look }) => {
  await look({ mailbox: theirs });
  assert.equal((await world.step('searches')).mailbox, undefined, 'once');
  assert.equal((await look()).found.ok, true);
  const good = JSON.parse(readFileSync(recordOf(world), 'utf8'));
  const { sheetId } = good;
  for (const wrong of [{ runId: ids.run }, { deviceId: ids.make(5) }, { mailbox: 'other@example.test' }, { root: world.lockRoot }, { sheetId: `${sheetId}x` }, { at: '2030-01-01T00:00:00.000Z' }]) {
    writeFileSync(recordOf(world), JSON.stringify({ ...good, ...wrong }));
    assert.deepEqual((await world.step('searches')).mailbox, [recent, ever], JSON.stringify(wrong));
    assert.deepEqual((await look({ saved: false })).found.missing, ['mailbox'], JSON.stringify(wrong));
  }
  writeFileSync(recordOf(world), JSON.stringify(good));
  assert.equal((await world.step('searches')).mailbox, undefined);
  world.later(10 / 60);
  await world.save(await world.step('heartbeat'));
  assert.equal((await world.step('searches')).mailbox, undefined);
  world.later(5 / 60);
  assert.deepEqual((await world.step('searches')).mailbox, [recent, ever]);
  assert.deepEqual((await look({ saved: false })).found.missing, ['mailbox']);
}, { session }));

test('in Claude Code the next run shows it again', () => afterRejection(null, async ({ world, look, retry }) => {
  await look({ mailbox: theirs });
  await stopRun(world);
  await startRun(world, ids.make(77));
  assert.deepEqual((await world.step('searches')).mailbox, [recent, ever]);
  assert.deepEqual((await look({ saved: false })).found.missing, ['mailbox']);
  assert.equal((await retry()).ok, false);
}, { session }));

test('in Claude Code mail that was found needs no other sign', () => afterRejection(null, async ({ look, retry }) => {
  const other = { ...receipt, messageId: 'other-1', from: 'hello@other.example.test', subject: 'Hello', text: 'Lunch?', kind: 'other' };
  assert.equal((await look({ messages: [other] })).confirmed.mailFirst, undefined);
  assert.equal((await retry()).ok, true);
}, { session }));

test('in Claude Code a message needs no account once the mailbox was shown to be theirs', async () => {
  const { account, ...unnamed } = receipt;
  await afterRejection(null, async ({ world, look }) => {
    assert.deepEqual((await look({ messages: [unnamed], saved: false })).found.missing, ['mailbox']);
    const failed = await look({ messages: [unnamed], mailbox: { query: recent, failed: true }, saved: false });
    assert.match(failed.found.reason, /nothing showed that/i);
    assert.equal(failed.found.missing, undefined);
    assert.match((await look({ messages: [{ ...unnamed, account: 'other@example.test' }], mailbox: theirs, saved: false })).found.reason, /another account/);
    for (const wrong of ['', 7]) assert.equal((await look({ messages: [{ ...unnamed, account: wrong }], mailbox: theirs, saved: false })).found.ok, false, JSON.stringify(wrong));
    assert.equal((await look({ messages: [{ ...unnamed, account: null }], mailbox: theirs })).found.ok, true);
    assert.equal((await world.row(app)).state, 'uncertain', 'it is taken as the late receipt it is');
  }, { session });
  await afterRejection(null, async ({ look }) => {
    assert.match((await look({ messages: [unnamed], saved: false })).found.reason, /incomplete/, 'as ever without Claude Code');
  });
});

test('in Claude Code a verification message needs no account once the mailbox was shown to be theirs', () => afterRejection(null, async ({ world, save }) => {
  const job = (await world.store()).jobs.find((one) => one.jobId === manifest.jobId);
  const requestedAt = world.now();
  const ask = { applicationId: app, pageUrl: job.url, requestedAt };
  const message = () => ({ from: 'noreply@example.test', receivedAt: world.now(), hasCode: true });
  const verify = (more, env = { session }) => world.step('verify', { ...ask, ...more, env });
  const first = await verify();
  assert.equal(first.ok, true, first.reason);
  assert.deepEqual(first.mailbox, [recent, ever]);
  assert.deepEqual((await verify({ message: message() })).missing, ['mailbox']);
  assert.match((await verify({ message: message(), mailbox: { query: recent, failed: true } })).reason, /nothing showed that/i);
  assert.match((await verify({ message: { ...message(), account: 'other@example.test' }, mailbox: theirs })).reason, /not from the set-up account/);
  assert.equal((await verify({ message: message(), mailbox: theirs })).enterCode, true);
  assert.equal((await verify()).mailbox, undefined);
  assert.equal((await verify({ message: message() })).enterCode, true);
  assert.match((await verify({ message: message() }, {})).reason, /not from the set-up account/, 'as ever without Claude Code');
}, { session }));

test('without Claude Code nothing of this is asked, told or kept', () => afterRejection(null, async ({ world, look }) => {
  assert.equal((await world.step('searches')).mailbox, undefined);
  assert.equal((await look({ mailbox: nothing })).confirmed.mailFirst, undefined);
  assert.equal(existsSync(recordOf(world)), false);
}));
});
