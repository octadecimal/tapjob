// Acting once: one claim, one dispatch, and no repeat after any interruption.
import { test as _unusedTest } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ids, jobRecord, applicationRecord } from '../skills/shared/fixtures/records.mjs';
import { saveGiven } from '../skills/shared/lib/uploads.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';
import { headerColumns, parseTable } from '../skills/shared/lib/table.mjs';
import { readSnapshot } from '../skills/shared/practice/services.mjs';
import { createWorld, startRun, stopRun, applyOnce, reconcileRun, acknowledged, Interrupted, FORM, pageOf } from '../skills/tapjob-apply/submit/practice/world.mjs';
import * as track from '../skills/tapjob-track/lib/reconcile.mjs';
import { adaptV2Records, forEachSchemaVersion, wrapV2Sheet } from './helpers/schema-versions.mjs';

const manifest = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
const app = manifest.applicationId;
const proof = (world, ...rest) => join(world.root, 'proof', app, ...rest);
const page = pageOf(manifest);

forEachSchemaVersion('attempt', ({ version, test }) => {
async function inWorld(options, body) {
  const { change, ...rest } = options;
  const wrappedChange = version === 2 ? (all) => { change?.(all); adaptV2Records(all); } : change;
  const world = createWorld({ version, steps: track, change: wrappedChange, ...rest });
  wrapV2Sheet(world.services, version);
  try {
    return await body(world);
  } finally {
    world.cleanup();
  }
}

// A person or another program changing one cell.
async function edit(world, tab, idColumn, id, header, value) {
  const { tabs } = await readSnapshot(world.services, [tab]);
  const values = tabs[tab].pages.flatMap((p) => p.values);
  const row = parseTable(tab, values, { version: world.version }).records.find((r) => r[idColumn] === id)._row;
  await world.services.sheet.updateCells([{ tab, row, column: headerColumns(tab, values[0], { version: world.version })[header], value }]);
}
const editRow = (world, header, value, id = app) => edit(world, 'Applications', 'applicationId', id, header, value);
const editJob = (world, header, value, id = manifest.jobId) => edit(world, 'Jobs', 'jobId', id, header, value);
const editProfile = (world, key, value) => edit(world, 'Profile', 'key', key, 'value', value);

test('a prepared application is acted on once, recorded and closed', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  const result = await applyOnce(world, manifest, { site: acknowledged });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.closed.ok, true, result.closed.reason);
  assert.equal(world.submits, 1);
  const row = await world.row(app);
  assert.equal(row.state, 'submitted');
  assert.equal(row.runId, ids.run);
  assert.equal(row.proofDevice, ids.device);
  assert.equal(row.proofPath, `proof/${app}/`);
  assert.deepEqual(row.evidence.map((e) => e.kind), ['approved', 'nativeSuccess']);
  const pending = JSON.parse(readFileSync(proof(world, 'pending-attempt.json'), 'utf8'));
  assert.equal(pending.attemptId, row.attemptId);
  assert.equal(pending.destination, manifest.destination);
  assert.equal(pending.channel, 'web');
  assert.match(readFileSync(proof(world, 'confirmation.txt'), 'utf8'), /We received your application/);

  assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false);
  assert.equal(world.submits, 1);
  assert.equal((await stopRun(world)).ok, true);
  assert.equal((await world.store()).profile.lock, undefined);
}));

test('the Sheet says submitting, and both saves are checked, before the action', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  let seen;
  await applyOnce(world, manifest, {
    site: async (w) => {
      seen = { row: await w.row(app), pending: existsSync(proof(w, 'pending-attempt.json')), decided: existsSync(proof(w, 'claim', 'decision.json')) };
      return acknowledged(w);
    },
  });
  assert.equal(seen.row.state, 'submitting');
  assert.ok(seen.row.attemptId);
  assert.equal(seen.pending, true);
  assert.equal(seen.decided, true);
}));

test('stopping at any boundary never leads to a second action, even two days later', async () => {
  let boundaries = Infinity;
  let uncertainAfterAction = 0;
  for (let stopAt = 1; stopAt <= boundaries; stopAt += 1) {
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      world.boundary = 0;
      world.stopAt = stopAt;
      let where = '';
      try {
        await applyOnce(world, manifest, { site: acknowledged });
        boundaries = world.boundary;
      } catch (error) {
        if (!(error instanceof Interrupted)) throw error;
        where = error.message;
      }
      world.stopAt = Infinity;
      const before = world.submits;
      const label = `stopped at ${stopAt} (${where || 'the end'})`;
      const takeOver = (runId) => startRun(world, runId, { takeover: { runId: world.runId, personConfirmedStopped: true } });

      // No other run may start until a person confirms that this one stopped.
      assert.equal((await world.step('start', { runId: ids.otherRun })).ok, false, label);
      world.later(1);
      const taken = await takeOver(ids.otherRun);
      assert.equal(taken.ok, true, `${label}: ${taken.reason}`);

      // Before reconciling, an interrupted attempt blocks everything.
      const claimed = existsSync(proof(world, 'claim'));
      if (claimed) assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false, label);
      const done = await reconcileRun(world);
      assert.equal(done.ok, true, `${label}: ${done.reason}`);
      assert.equal(done.confirmed.ok, true, `${label}: ${done.confirmed.reason}`);
      const row = await world.row(app);
      if (!claimed) return assert.equal(before, 0, label);
      assert.ok(['uncertain', 'submitted'].includes(row.state), `${label}: ${row.state}`);
      if (!before) assert.equal(row.state, 'uncertain', label);
      else if (row.state === 'uncertain') uncertainAfterAction += 1;

      assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false, label);
      world.later(49);
      assert.equal((await takeOver(ids.make(990))).ok, true, label);
      const receipts = await reconcileRun(world, { messages: [], search: { complete: true, from: '2026-12-20T00:00:00Z', through: world.now() } });
      assert.equal(receipts.ok, true, `${label}: ${receipts.reason}`);
      assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false, label);
      assert.equal((await world.step('planRetry', { applicationId: app, manifest })).ok, false, label);
      assert.equal(world.submits, before, label);
      assert.equal((await world.row(app)).state, row.state, label);
      return undefined;
    });
  }
  assert.ok(boundaries >= 30 && boundaries < 200, `boundaries: ${boundaries}`);
  assert.ok(uncertainAfterAction >= 1, 'a lost response after success stays uncertain');
});

test('damaged or partial local markers stop everything until reconciled as uncertain', async () => {
  const claim = (w, file, text) => {
    mkdirSync(proof(w, 'claim'), { recursive: true });
    if (file) writeFileSync(proof(w, 'claim', file), text);
  };
  const cases = {
    'an empty claim': (w) => claim(w),
    'a pending file without a claim': (w) => { mkdirSync(proof(w), { recursive: true }); writeFileSync(proof(w, 'pending-attempt.json'), '{}'); },
    'a truncated owner record': (w) => claim(w, 'begun.json', '{"attemptId":'),
    'an empty decision': (w) => claim(w, 'decision.json', ''),
  };
  for (const [name, damage] of Object.entries(cases)) {
    await inWorld({}, async (world) => {
      damage(world);
      await startRun(world, ids.run);
      assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false, name);
      const done = await reconcileRun(world);
      assert.equal(done.confirmed?.ok, true, `${name}: ${done.reason ?? done.confirmed?.reason}`);
      assert.equal((await world.row(app)).state, 'uncertain', name);
      assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false, name);
      assert.equal(world.submits, 0, name);
    });
  }
});

test('losing the proof folder never permits another attempt', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  await assert.rejects(applyOnce(world, manifest, { site: (w) => { acknowledged(w); throw new Interrupted('lost'); } }), Interrupted);
  rmSync(join(world.root, 'proof'), { recursive: true });
  assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false);
  await reconcileRun(world);
  assert.equal((await world.row(app)).state, 'uncertain');
  assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false);
  assert.equal(world.submits, 1);
}));

test('a restored older Sheet does not reopen an application with local proof', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  await applyOnce(world, manifest, { site: acknowledged });
  for (const [header, value] of [['state', 'prepared'], ['attemptId', ''], ['runId', '']]) await editRow(world, header, value);
  assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false);
  assert.equal(world.submits, 1);
}));

test('dispatch is granted once, and never after an abort', async () => {
  const until = async (world) => {
    await startRun(world, ids.run);
    const common = { manifest, transport: world.transport };
    await world.save(await world.step('begin', common));
    await world.save(await world.step('record', common));
    return { ...common, action: 'submit', page };
  };
  await inWorld({}, async (world) => {
    const ask = await until(world);
    assert.equal((await world.step('dispatch', ask)).ok, true);
    assert.equal((await world.step('dispatch', ask)).ok, false);
    assert.equal((await world.step('abort', { applicationId: app, reason: 'too late' })).ok, false);
  });
  await inWorld({}, async (world) => {
    const ask = await until(world);
    assert.equal((await world.step('abort', { applicationId: app, reason: 'changed my mind' })).ok, true);
    assert.equal((await world.step('dispatch', ask)).ok, false);
    assert.equal((await world.step('finish', { applicationId: app, outcome: acknowledged(world) })).ok, false);
  });
});

test('a save that did not land, or was not read again, forbids acting', async () => {
  const cases = {
    'nothing landed': () => true,
    'the row was not saved': (u) => u.tab === 'Applications',
    'only the state landed': (u) => u.tab === 'Applications' && u.header !== 'state',
    'the lock refresh was not saved': (u) => u.tab === 'Profile',
  };
  for (const [name, lost] of Object.entries(cases)) {
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      const common = { manifest, transport: world.transport };
      await world.save(await world.step('begin', common));
      const recorded = await world.step('record', common);
      assert.equal(recorded.ok, true, recorded.reason);
      assert.ok(recorded.updates.some(lost), name);
      await world.save({ updates: recorded.updates.filter((u) => !lost(u)) });
      assert.equal((await world.step('dispatch', { ...common, action: 'submit', page })).ok, false, name);
      assert.equal(existsSync(proof(world, 'claim', 'decision.json')), false, name);
    });
  }
});

test('failed checks before the claim act zero times and leave no claim', async () => {
  const sibling = (employerKey, state) => (r) => {
    const job = jobRecord('H', { jobId: ids.make(700), postingId: 'P-2', url: 'https://jobs.example.test/2', employerKey });
    const failed = applicationRecord('H', 'failed', { applicationId: ids.make(703), jobId: job.jobId });
    r.Jobs.push(job);
    r.Applications.push(failed, applicationRecord('H', state, { applicationId: ids.make(701), jobId: job.jobId, attemptId: ids.make(702), evidence: [{ at: job.checkedAt, kind: 'retryOf', applicationId: failed.applicationId }] }));
    const batch = r.Profile.find((p) => p.key === `batch/${ids.batch}`);
    batch.value = batch.value.replace('"count":7', '"count":8');
  };
  const profileJson = async (w, key, over) => editProfile(w, key, JSON.stringify({ ...(await w.store()).profile[key], ...over }));
  const cases = [
    ['unticked', {}, (w) => editJob(w, 'selected', false)],
    ['removed', {}, (w) => editJob(w, 'dismissed', true)],
    ['a blocker', {}, (w) => editRow(w, 'blockers', '["captcha"]')],
    ['another destination', {}, (w) => editRow(w, 'destination', 'https://elsewhere.example.test/H')],
    ['a changed resume', {}, (w) => writeFileSync(w.resumeFile, 'edited')],
    ['a missing resume', {}, (w) => rmSync(w.resumeFile)],
    ['a revoked permission', {}, (w) => editProfile(w, 'permission/standardConsent', '')],
    ['unconfirmed history', {}, (w) => editProfile(w, 'historyCoverage', '')],
    ['an employer already reserved', { change: sibling('employer-h', 'uncertain') }],
    ['another attempt still open anywhere', { change: sibling('employer-z', 'submitting') }],
    ['a second connected account', {}, (w) => { w.services.mail.accounts = async () => ['person@example.test', 'other@example.test']; }],
    ['a shared Sheet', {}, (w) => { w.services.sheet.fileMetadata = async () => ({ id: ids.sheet, owner: 'person@example.test', sharedWith: ['x@example.test'], trashed: false }); }],
    ['another writer', {}, (w) => editProfile(w, 'writerDevice', ids.otherDevice)],
    ['a new writer epoch', {}, (w) => editProfile(w, 'writerEpoch', '2')],
    ['a lock taken by another run', {}, (w) => profileJson(w, 'lock', { run: ids.otherRun })],
    ['a lock left to go stale', {}, (w) => w.later(1)],
    ['a released lock', {}, (w) => editProfile(w, 'lock', '')],
    ['a lost local lock', {}, (w) => rmSync(w.lockRoot, { recursive: true })],
    ['a cancelled batch', {}, (w) => profileJson(w, `batch/${ids.batch}`, { cancelledAt: w.now() })],
    ['a transport that retries', {}, (w) => { w.transport = { name: 'x', singleAction: true, automaticRetries: true }; }],
    ['a transport without a single action', {}, (w) => { w.transport = { name: 'x' }; }],
    ['a data folder inside Git', {}, (w) => { mkdirSync(join(w.root, '.git')); }],
  ];
  for (const [name, options, act] of cases) {
    await inWorld(options, async (world) => {
      await startRun(world, ids.run);
      await act?.(world);
      const result = await applyOnce(world, manifest, { site: acknowledged });
      assert.equal(result.ok, false, name);
      assert.ok(result.reason, name);
      assert.equal(world.submits, 0, name);
      assert.equal(existsSync(proof(world, 'claim')), false, name);
      assert.equal((await world.row(app)).state, 'prepared', name);
    });
  }
  await inWorld({}, async (world) => {
    await startRun(world, ids.run);
    assert.equal((await applyOnce(world, { ...manifest, postingTitle: 'Another Role' }, { site: acknowledged })).ok, false);
    assert.equal(world.submits, 0);
  });
});

test('a change after the claim aborts before acting, and records why', async () => {
  const cases = [
    ['unticked after the claim', 'claimed', (w) => editJob(w, 'selected', false)],
    ['unticked after the save', 'recorded', (w) => editJob(w, 'selected', false)],
    ['a changed answer', 'recorded', (w) => edit(w, 'Answers', 'answerId', ids.answerLink, 'value', 'https://new.example.test')],
    ['a competing attempt', 'claimed', (w) => editJob(w, 'employerKey', 'employer-h', ids.job.E)],
  ];
  for (const [name, when, act] of cases) {
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      const result = await applyOnce(world, manifest, { site: acknowledged, between: { [when]: () => act(world) } });
      assert.equal(result.ok, false, name);
      assert.equal(result.aborted?.ok, true, `${name}: ${result.aborted?.reason}`);
      assert.equal(world.submits, 0, name);
      const row = await world.row(app);
      assert.equal(row.state, 'aborted', name);
      assert.equal(row.runId, ids.run, name);
      assert.ok(row.evidence.some((e) => e.kind === 'preDispatchAbort'), name);
      assert.ok(existsSync(proof(world, 'claim', 'closed.json')), name);
      assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false, name);
    });
  }
});

test('losing the writer between the save and the action acts zero times and writes nothing', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  const result = await applyOnce(world, manifest, { site: acknowledged, between: { recorded: () => editProfile(world, 'writerEpoch', '2') } });
  assert.equal(result.ok, false);
  assert.equal(result.aborted.ok, false);
  assert.equal(world.submits, 0);
  assert.equal((await world.row(app)).state, 'submitting');
}));

// Applies once with this page, and says whether it was let through.
const shows = async (shown, prepared = manifest, options = {}) => inWorld(options, async (world) => {
  await startRun(world, ids.run);
  const result = await applyOnce(world, prepared, { site: acknowledged, show: { page: shown } });
  assert.equal(world.submits, result.ok ? 1 : 0);
  return result;
});
const input = (label, type, more) => ({ key: label, label, type, required: false, visible: true, about: 'applicant', ...more });
const listed = (name, value, about = 'applicant') => ({ name, digest: sha256(value), ...(about && { about }) });
const [name, link, resume] = FORM;

test('the page must still show exactly what was prepared', async () => {
  const cases = [
    ['an edited value', { fields: [{ ...name, value: 'Someone Else' }, link, resume] }],
    ['an extra field', { fields: [...FORM, input('Salary', 'text', { value: '1' })] }],
    ['an extra empty field', { fields: [...FORM, input('Salary', 'text', { value: '' })] }],
    ['a field nobody accounted for', { fields: [name, resume] }],
    ['a field without its value', { fields: [name, { ...link, value: undefined }, resume] }],
    ['a section that was not read', { allSectionsChecked: false }],
    ['a hidden field that holds something', { fields: [...FORM, input('Extra', 'text', { visible: false, value: 'x' })] }],
    ['a hidden required field', { fields: [...FORM, input('Extra', 'text', { visible: false, required: true, value: '' })] }],
  ];
  for (const [label, over] of cases) assert.equal((await shows({ ...page, ...over })).ok, false, label);
  assert.equal((await shows(undefined)).ok, false, 'no page');
  assert.equal((await shows(page)).ok, true);
});

test('a value that the page calls wrong is not sent', async () => {
  assert.equal((await shows(page, manifest)).ok, true);
  const result = await shows({ ...page, fields: page.fields.map((f, i) => (i ? f : { ...f, invalid: 'Not accepted' })) }, manifest);
  assert.match(result.reason, /does not accept what/);
});

test('fields are named and compared the way preparation lists them', async () => {
  const fields = [
    ...FORM,
    input('  Relocate\n now? ', 'checkbox', { checked: true }), input('News', 'checkbox', { checked: false }),
    input('Level', 'select', { value: 'Senior', options: ['Junior', 'Senior'] }), input('Notes', 'textarea', { value: '' }),
    input('Link', 'text', { value: 'a' }), input('Link', 'text', { value: 'b' }), { ...input('', 'text', { value: 'c' }), key: 'field#9' },
    input('Password', 'password', { secret: true, value: '', hasValue: true }), input('Date of birth', 'text', { secret: true, value: '', hasValue: false }),
    input('Veteran ID', 'checkbox', { secret: true, checked: true }), input('Hidden', 'text', { visible: false, value: '' }),
    input('Cover letter', 'textarea', { meaning: 'coverLetter', value: 'Hello' }),
  ];
  const prepared = {
    ...manifest,
    fields: [...manifest.fields, listed('Relocate now?', 'true'), listed('News', 'false'), listed('Level', 'Senior'), listed('Notes', ''), listed('Link', 'a'), listed('Link (2)', 'b'), listed('field#9', 'c'), listed('Cover letter', 'Hello', '')],
  };
  const result = await shows({ ...page, fields }, prepared);
  assert.equal(result.ok, true, result.reason);
  for (const swap of [{ checked: false }, { checked: undefined }, { checked: 'true' }]) {
    assert.equal((await shows({ ...page, fields: fields.map((f) => (f.type === 'checkbox' && !f.secret && f.checked ? { ...f, ...swap } : f)) }, prepared)).ok, false, JSON.stringify(swap));
  }
});

test('only explicit evidence counts as success or rejection', async () => {
  const cases = [
    [{ kind: 'unknown', detail: 'the page never answered' }, 'uncertain'],
    [{ kind: 'unknown', url: 'https://jobs.example.test/thanks' }, 'uncertain'],
    [{ kind: 'sentMessage', messageId: 'm-1', from: 'a@example.test', to: ['b@example.test'], sentAt: '2026-12-23T22:30:10Z' }, 'uncertain'],
    [{ kind: 'validationRejection', message: 'Enter a phone number', fields: ['Phone'] }, 'rejected'],
  ];
  for (const [outcome, state] of cases) {
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      const result = await applyOnce(world, manifest, { site: (w) => { w.submits += 1; return outcome; } });
      assert.equal(result.ok, true, result.reason);
      assert.equal((await world.row(app)).state, state, JSON.stringify(outcome));
      assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false);
      assert.equal(world.submits, 1);
    });
  }
});

test('a second run, project or device cannot act beside the first', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  const project = createWorld({ from: world });
  const device = createWorld({ from: world, deviceId: ids.otherDevice });
  for (const rival of [project, device]) {
    assert.equal((await startRun(rival, ids.otherRun)).ok, false);
    rival.runId = ids.otherRun;
    assert.equal((await applyOnce(rival, manifest, { site: acknowledged })).ok, false);
    assert.equal(rival.submits, 0);
  }
  // Even with this run's ID, another device or a machine without the local lock is refused.
  device.runId = ids.run;
  project.runId = ids.run;
  project.lockRoot = join(world.base, 'other-locks');
  for (const rival of [project, device]) assert.equal((await applyOnce(rival, manifest, { site: acknowledged })).ok, false);
  const result = await applyOnce(world, manifest, { site: acknowledged });
  assert.equal(result.ok, true, result.reason);
}));

test('a stale lock is taken over only by name, after a person confirms', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  const confirmed = { runId: ids.run, personConfirmedStopped: true };
  const claim = (takeover) => world.step('start', { runId: ids.otherRun, takeover });
  assert.equal((await claim(confirmed)).ok, false, 'still active');
  world.later(1);
  for (const takeover of [undefined, { runId: ids.run }, { ...confirmed, runId: ids.otherRun }]) {
    assert.equal((await claim(takeover)).ok, false, JSON.stringify(takeover));
  }
  assert.equal((await startRun(world, ids.otherRun, { takeover: confirmed })).ok, true);
  world.runId = ids.run;
  assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false, 'the old run is shut out');
}));

test('a blocked site is parked for the run instead of tried', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  await world.services.sheet.appendRecords('Profile', [{ key: `run/${ids.run}`, value: JSON.stringify({ blockedSites: ['jobs.example.test'] }), scope: '', source: 'synthetic', updatedAt: world.now() }]);
  const result = await applyOnce(world, manifest, { site: acknowledged });
  assert.equal(result.ok, false);
  await world.save(result);
  const row = await world.row(app);
  assert.equal(row.state, 'parked');
  assert.deepEqual(row.blockers, ['siteBlock']);
}));

test('a blocked site is recognized with a port, as an address or by its parent domain', async () => {
  for (const [site, destination, blocked] of [['localhost:8080', 'http://localhost:8080/form', true], ['https://jobs.example.test/x', manifest.destination, true], ['example.test', manifest.destination, true], ['s.example.test', manifest.destination, false]]) {
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      await editRow(world, 'destination', destination);
      await world.services.sheet.appendRecords('Profile', [{ key: `run/${ids.run}`, value: JSON.stringify({ blockedSites: [site] }), scope: '', source: 'synthetic', updatedAt: world.now() }]);
      const result = await world.step('begin', { manifest: { ...manifest, destination }, transport: world.transport });
      assert.equal(result.ok, !blocked, `${site}: ${result.reason}`);
    });
  }
});

test('handing over a challenge that may submit is the one action', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  let second;
  const result = await applyOnce(world, manifest, {
    action: 'handoff',
    site: async (w) => {
      second = await w.step('dispatch', { manifest, transport: w.transport, action: 'submit', page });
      return { kind: 'unknown', detail: 'the person did not say how the challenge ended' };
    },
  });
  assert.equal(second.ok, false);
  assert.equal(result.state, 'uncertain');
  assert.equal((await applyOnce(world, manifest, { site: acknowledged })).ok, false);
  assert.equal(world.submits, 0);
}));

test('an unfinished claim for any other job stops the next one', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  mkdirSync(join(world.root, 'proof', ids.app.F, 'claim'), { recursive: true });
  const result = await applyOnce(world, manifest, { site: acknowledged });
  assert.equal(result.ok, false);
  assert.equal(result.reconcile, true);
  assert.equal(world.submits, 0);
}));

test('closed proof of an action the Sheet forgot blocks the same employer', async () => {
  for (const [employerKey, ok] of [['employer-h', false], ['employer-f', true]]) {
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      const folder = join(world.root, 'proof', ids.app.F, 'claim');
      mkdirSync(folder, { recursive: true });
      for (const [name, value] of [['decision', { kind: 'dispatch' }], ['closed', { state: 'submitted' }]]) writeFileSync(join(folder, `${name}.json`), JSON.stringify(value));
      await editJob(world, 'employerKey', employerKey, ids.job.F);
      // Not selected, so the Sheet alone would not reserve the employer.
      await editJob(world, 'selected', false, ids.job.F);
      const result = await applyOnce(world, manifest, { site: acknowledged });
      assert.equal(result.ok, ok, `${employerKey}: ${result.reason}`);
    });
  }
});

test('the claimed manifest cannot be swapped, even for another valid one', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  const common = { manifest, transport: world.transport };
  await world.save(await world.step('begin', common));
  await world.save(await world.step('record', common));
  const swapped = { ...manifest, preparedAt: '2026-12-23T22:30:01Z' };
  assert.equal((await world.step('dispatch', { ...common, manifest: swapped, action: 'submit', page })).ok, false);
}));

// The local record of an earlier attempt, made on this computer and closed.
function earlier(world, id, { attemptId, manifest: used = { resumeUpload: false }, ...over }) {
  const folder = join(world.root, 'proof', id);
  mkdirSync(join(folder, 'claim'), { recursive: true });
  const files = {
    'manifest.json': { applicationId: id, ...used }, 'claim/begun.json': { applicationId: id, attemptId, runId: ids.run, deviceId: ids.device, ...over },
    'claim/decision.json': { kind: 'dispatch', attemptId }, 'claim/outcome.json': { state: 'rejected', attemptId }, 'claim/closed.json': { state: 'rejected' },
  };
  for (const [name, value] of Object.entries(files)) writeFileSync(join(folder, name), JSON.stringify(value));
}

test('an application may only follow attempts resolved as not sent', async () => {
  for (const [state, ok] of [['parked', false], ['skipped', false], ['rejected', true]]) {
    const change = (r) => {
      const made = state === 'rejected' ? { attemptId: ids.make(712), proofDevice: ids.device } : {};
      const old = applicationRecord('H', state, { applicationId: ids.make(710), nextAction: 'x', ...made });
      const row = r.Applications.find((a) => a.applicationId === app);
      row.evidence = [{ at: old.updatedAt, kind: 'retryOf', applicationId: old.applicationId }];
      r.Applications.push(old);
    };
    await inWorld({ change }, async (world) => {
      await startRun(world, ids.run);
      if (state === 'rejected') earlier(world, ids.make(710), { attemptId: ids.make(712) });
      const result = await applyOnce(world, manifest, { site: acknowledged });
      assert.equal(result.ok, ok, `${state}: ${result.reason}`);
    });
  }
});

test('no retry follows while the same posting on another record is said to be applied to', async () => {
  for (const [blocker, ok] of [['history', false], ['signIn', true]]) {
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      await applyOnce(world, manifest, { site: acknowledged, between: { recorded: () => editJob(world, 'selected', false) } });
      await editJob(world, 'selected', true);
      const { row, job } = await world.store().then((store) => ({ row: store.applications.find((r) => r.applicationId === app), job: store.jobs.find((j) => j.jobId === store.applications.find((r) => r.applicationId === app).jobId) }));
      assert.equal(row.state, 'aborted');
      const twin = ids.make(7710);
      await world.services.sheet.appendRecords('Jobs', [jobRecord('Z', { jobId: twin, employer: 'Agency', employerKey: 'agency', url: 'https://agency.example.test/z', aliases: [job.url], selected: false })]);
      await world.services.sheet.appendRecords('Applications', [applicationRecord('Z', 'parked', { applicationId: ids.make(7711), jobId: twin, batchId: row.batchId, blockers: [blocker], nextAction: 'The site says you applied before' })]);
      // This run looked for a late receipt, so only the other record decides.
      const looked = await reconcileRun(world, { search: { complete: true, from: row.attemptedAt, through: new Date(world.time).toISOString() }, messages: [] });
      assert.deepEqual([looked.confirmed.ok, looked.confirmed.mailFirst], [true, undefined]);
      const planned = await world.step('planRetry', { applicationId: app, manifest });
      assert.equal(planned.ok, ok, `${blocker}: ${planned.reason}`);
      if (!ok) assert.match(planned.reason, /rules this job out/);
    });
  }
});

test('an unreadable decision counts as an action that may have happened', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  await applyOnce(world, manifest, { site: acknowledged, between: { recorded: () => editJob(world, 'selected', false) } });
  assert.equal((await world.row(app)).state, 'aborted');
  await editJob(world, 'selected', true);
  writeFileSync(proof(world, 'claim', 'decision.json'), '');
  assert.equal((await world.step('planRetry', { applicationId: app, manifest })).ok, false);
  await reconcileRun(world);
  assert.equal((await world.row(app)).state, 'uncertain');
}));

test('a takeover names the run on the Sheet, and the machine lock outlives the Sheet lock', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  assert.equal((await world.step('stopped')).ok, false, 'the Sheet still shows the run');
  world.later(1);
  rmSync(world.lockRoot, { recursive: true });
  const wrong = await world.step('start', { runId: ids.otherRun, takeover: { runId: ids.make(77), personConfirmedStopped: true } });
  assert.equal(wrong.ok, false);
}));

test('a result is only accepted for an action that was clearly granted', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  const result = await applyOnce(world, manifest, { site: (w) => { writeFileSync(proof(w, 'claim', 'decision.json'), '{}'); return acknowledged(w); } });
  assert.equal(result.ok, false);
  await reconcileRun(world);
  assert.equal((await world.row(app)).state, 'uncertain');
}));

test('two attempts for any one job that may both have gone out block every application', async () => {
  for (const state of ['submitted', 'uncertain']) {
    const change = (r) => r.Applications.push(applicationRecord('A', state, { applicationId: ids.make(720), attemptId: ids.make(721), evidence: [{ at: '2026-12-22T17:00:00Z', kind: 'retryOf', applicationId: ids.app.A }] }));
    await inWorld({ change }, async (world) => {
      await startRun(world, ids.run);
      const result = await applyOnce(world, manifest, { site: acknowledged });
      assert.equal(result.ok, false, state);
      assert.match(result.reason, /[Tt]wo attempts/);
      assert.equal(world.submits, 0);
      assert.equal(existsSync(proof(world, 'claim')), false);
      const { confirmed } = await reconcileRun(world);
      assert.match(confirmed.screen, /Employer A · Example Role[^\n]*[Tt]wo attempts/);
    });
  }
});

test('a stale lock is refused with its last activity', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  world.later(1);
  const waiting = await world.step('start', { runId: ids.otherRun });
  assert.equal(waiting.staleRun, ids.run);
  // 22:30 UTC is 14:30 in the person's own time zone.
  assert.match(waiting.reason, /last active Dec 23, 14:30, 60 minutes ago/);
  const quiet = await world.step('heartbeat');
  assert.match(quiet.reason, /last active Dec 23, 14:30, 60 minutes ago/);
}));

test('a data project anywhere below a Git checkout is refused', async () => {
  for (const inside of [(w) => join(w.base, '.git'), (w) => join(w.root, '.git')]) {
    for (const asFile of [false, true]) {
      await inWorld({}, async (world) => {
        await startRun(world, ids.run);
        if (asFile) writeFileSync(inside(world), 'gitdir: elsewhere');
        else mkdirSync(inside(world));
        const result = await applyOnce(world, manifest, { site: acknowledged });
        assert.match(result.reason, /Git checkout/);
        assert.equal(world.submits, 0);
      });
    }
  }
});

test('an attachment is only the résumé setup saved or this application’s own letter', async () => {
  const own = `proof/${app}/letter.pdf`;
  const withLetter = (path) => ({
    ...manifest, attachments: [...manifest.attachments, { kind: 'letter', path, digest: sha256('letter') }],
    permissions: [...manifest.permissions, { ...manifest.permissions[0], kind: 'coverLetter' }],
  });
  const uploaded = { ...page, fields: [...FORM, input('Cover letter', 'file', { meaning: 'coverLetter', files: [{ name: 'letter.pdf', digest: sha256('letter') }], beside: ['letter.pdf'], upload: { state: 'taken', says: 'letter.pdf' } })] };
  const put = (path) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, 'letter'); };
  const linked = (w, folder) => {
    put(join(w.base, 'outside', app, 'letter.pdf'));
    mkdirSync(join(w.root, folder, '..'), { recursive: true });
    symlinkSync(folder === 'proof' ? join(w.base, 'outside') : join(w.base, 'outside', app), join(w.root, folder), 'junction');
  };
  const cases = [
    ['its own letter', own, (w) => put(join(w.root, own)), true],
    ['another application’s letter', `proof/${ids.app.F}/letter.pdf`, (w) => put(join(w.root, 'proof', ids.app.F, 'letter.pdf'))],
    ['a file beside proof', 'letter.pdf', (w) => put(join(w.root, 'letter.pdf'))],
    ['a way out', `proof/${app}/../../letter.pdf`, (w) => { put(join(w.root, 'letter.pdf')); mkdirSync(proof(w), { recursive: true }); }],
    ['a full path', (w) => join(w.root, own), (w) => put(join(w.root, own))],
    ['a linked proof folder', own, (w) => linked(w, 'proof')],
    ['a linked application folder', own, (w) => linked(w, `proof/${app}`)],
    ['the résumé as a letter', (w) => w.resumeFile, () => {}],
  ];
  for (const [label, path, arrange, ok = false] of cases) {
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      arrange(world);
      if (label === 'the résumé as a letter') writeFileSync(world.resumeFile, 'synthetic resume bytes');
      const prepared = withLetter(typeof path === 'string' ? path : path(world));
      if (label === 'the résumé as a letter') prepared.attachments[1].digest = manifest.attachments[0].digest;
      const result = await applyOnce(world, prepared, { site: acknowledged, show: { page: uploaded } });
      assert.equal(result.ok, ok, `${label}: ${result.reason}`);
      assert.equal(world.submits, ok ? 1 : 0, label);
    });
  }
  // The same bytes somewhere else are not the file setup saved.
  await inWorld({}, async (world) => {
    await startRun(world, ids.run);
    for (const path of ['./resume.pdf', join(world.root, 'resume.pdf')]) {
      writeFileSync(join(world.root, 'resume.pdf'), 'synthetic resume bytes');
      const prepared = { ...manifest, attachments: [{ ...manifest.attachments[0], path }] };
      assert.equal((await applyOnce(world, prepared, { site: acknowledged })).ok, false, path);
    }
    assert.equal(world.submits, 0);
  });
});

test('the page must be the approved destination: scheme, site, path and role', async () => {
  const destination = 'https://jobs.example.test/apply?role=7&utm_source=x';
  const change = (r) => { r.Applications.find((a) => a.applicationId === app).destination = destination; };
  const prepared = { ...manifest, destination };
  const cases = [
    [destination, true], ['https://jobs.example.test/apply/?role=7', true], ['https://jobs.example.test/apply?role=7&utm_medium=y', true],
    ['http://jobs.example.test/apply?role=7', false], ['https://elsewhere.example.test/apply?role=7', false], ['https://jobs.example.test/other?role=7', false],
    ['https://jobs.example.test/apply?role=8', false], ['https://jobs.example.test/apply', false], ['https://jobs.example.test/apply?role=7&step=2', false],
    ['https://jobs.example.test/apply?role=7#/other', false], ['https://jobs.example.test/apply?role=7#top', true], ['not an address', false],
  ];
  for (const [url, ok] of cases) assert.equal((await shows({ ...page, url }, prepared, { change })).ok, ok, url);
});

test('the page must hold exactly the prepared files', async () => {
  const cases = [
    ['the résumé twice', [resume, { ...resume, label: 'Résumé again' }], true],
    ['an optional upload left empty', [resume, input('Portfolio', 'file', { files: [] })], true],
    ['another file', [{ ...resume, files: [{ name: 'resume.pdf', digest: sha256('edited') }] }], false],
    ['no file', [{ ...resume, files: [] }], false],
    ['no upload on the page', [], false],
    ['files that were not read', [{ ...resume, files: undefined }], false],
    ['a file without its digest', [{ ...resume, files: [{ name: 'resume.pdf' }] }], false],
    ['one more file', [resume, input('Other', 'file', { files: [{ name: 'x.pdf', digest: sha256('x') }] })], false],
    ['an unread hidden upload', [resume, input('Other', 'file', { visible: false })], false],
    ['an unread upload beside the résumé', [resume, input('Other', 'file', {})], false],
    ['the résumé with nothing said of it', [{ ...resume, upload: undefined }], false],
    ['the résumé that the page does not show', [{ ...resume, beside: [] }], false],
    ['the résumé the page calls wrong', [{ ...resume, invalid: 'Too large' }], false],
    ['the résumé still on its way', [{ ...resume, working: true }], false],
  ];
  for (const [label, files, ok] of cases) assert.equal((await shows({ ...page, fields: [name, link, ...files] })).ok, ok, label);
});

test('a file the site took out of its control counts only as one that was given', async () => {
  const cv = { ...resume, files: [], beside: ['CV_7f2b.pdf'], upload: { state: 'taken', says: 'CV_7f2b.pdf' } };
  const sends = (upload, over = {}, note = {}) => inWorld({}, async (world) => {
    await startRun(world, ids.run);
    if (note) saveGiven(world.root, app, [{ kind: 'resume', key: cv.key, label: cv.label, name: 'resume.pdf', digest: manifest.attachments[0].digest, at: '2026-12-01T00:00:00Z', before: [], ...note }]);
    return (await applyOnce(world, manifest, { site: acknowledged, show: { page: { ...page, fields: [name, link, { ...cv, ...upload, ...over }] } } })).ok;
  });
  assert.equal(await sends({}), true);
  assert.equal(await sends({}, {}, null), false, 'never given');
  assert.equal(await sends({}, {}, { digest: sha256('older') }), false, 'an older file');
  for (const over of [{ upload: { state: 'unclear' } }, { upload: { state: 'refused' } }, { upload: undefined }, { beside: [] }, { invalid: 'Too large' }, { beside: ['CV_7f2b.pdf', 'Upload failed'] }, { passed: ['resume.pdf failed to upload'] }]) assert.equal(await sends(over), false, JSON.stringify(over));
});

test('a form prepared without a résumé upload is sent only while it still has none', async () => {
  const without = { ...manifest, resumeUpload: false };
  const { resumeUpload, ...old } = manifest;
  const portfolio = input('Portfolio', 'file', { meaning: 'question.portfolio', files: [] });
  const cases = [
    ['still none', [], without, true],
    ['another known upload, left empty', [portfolio], without, true],
    ['an upload for it appeared', [{ ...resume, files: [] }], without, false],
    ['it appeared, filled', [resume], without, false],
    ['it appeared hidden', [{ ...resume, required: false, visible: false, files: [] }], without, false],
    ['it appeared without a meaning', [input('Your CV', 'file', { files: [] })], without, false],
    ['it appeared under another meaning', [{ ...portfolio, label: 'Resume' }], without, false],
    ['an upload of unknown use appeared', [input('Attachment', 'file', { files: [] })], without, false],
    ['another file was put on it', [{ ...portfolio, files: [{ name: 'x.pdf', digest: sha256('x') }] }], without, false],
    ['the form had an upload', [], manifest, false],
    ['the form had an upload, now empty', [{ ...resume, files: [] }], manifest, false],
    ['an older manifest that does not say', [], old, false],
    ['an older manifest, uploaded', [resume], old, true],
  ];
  assert.equal(resumeUpload, true);
  for (const [label, files, prepared, ok] of cases) {
    const result = await shows({ ...page, fields: [name, link, ...files] }, prepared);
    assert.equal(result.ok, ok, `${label}: ${result.reason}`);
  }
  const appeared = await shows({ ...page, fields: [name, link, { ...resume, files: [] }] }, without);
  assert.match(appeared.reason, /résumé.*[Pp]repare/);
  assert.equal(appeared.prepareAgain, true);
  assert.equal((await shows({ ...page, fields: [name, link], allSectionsChecked: false }, without)).ok, false);
  // The résumé stays bound to the application, also when the form does not take it.
  await inWorld({}, async (world) => {
    await startRun(world, ids.run);
    writeFileSync(world.resumeFile, 'another file');
    const result = await applyOnce(world, without, { site: acknowledged, show: { page: { ...page, fields: [name, link] } } });
    assert.deepEqual([result.ok, result.codes, world.submits], [false, ['ATTACHMENT'], 0]);
  });
});

test('a hidden control that only waits is let through, unless it holds something', async () => {
  const hidden = (more) => shows({ ...page, fields: [...FORM, input('Which visa?', 'text', { visible: false, required: true, value: '', ...more })] });
  for (const [more, ok] of [[{}, false], [{ waits: 'answer' }, true], [{ waits: 'row' }, true], [{ waits: 'row', value: 'x' }, false], [{ waits: 'row', value: 'x', untouched: true }, true], [{ waits: 'maybe' }, false]]) {
    assert.equal((await hidden(more)).ok, ok, JSON.stringify(more));
  }
});

test('about whom each field is must be said again, as it was when it was prepared', async () => {
  const unsaid = await shows({ ...page, fields: [name, { ...link, about: undefined }, resume] });
  assert.deepEqual([unsaid.ok, unsaid.reason], [false, 'Say in `about` whom these fields are about: Portfolio link.']);
  for (const about of ['other', 'unclear']) {
    const differs = await shows({ ...page, fields: [name, { ...link, about }, resume] });
    assert.equal(differs.ok, false);
    assert.match(differs.reason, /Portfolio link.*Prepare this application again/);
    const prepared = { ...manifest, fields: manifest.fields.map((f) => (f.name === 'Portfolio link' ? { ...f, about } : f)) };
    assert.equal((await shows({ ...page, fields: [name, { ...link, about }, resume] }, prepared)).ok, true);
    assert.equal((await shows(page, prepared)).ok, false);
  }
  // Said of a consent or a file, it counts as well. To say nothing there means the applicant.
  const consent = input('I certify that this is accurate', 'checkbox', { meaning: 'standardConsent', checked: true, about: undefined });
  const agreed = { ...manifest, fields: [...manifest.fields, listed(consent.label, 'true', '')] };
  for (const [about, ok] of [[undefined, true], ['applicant', true], ['other', false], ['unclear', false], ['me', false]]) {
    assert.equal((await shows({ ...page, fields: [...FORM, { ...consent, about }] }, agreed)).ok, ok, `consent ${about}`);
    assert.equal((await shows({ ...page, fields: [name, link, { ...resume, about }] })).ok, ok, `file ${about}`);
  }
  // Boxes of one question have one answer to it.
  const boxes = ['Male', 'Female'].map((label) => input(label, 'checkbox', { meaning: 'demographics.gender', question: 'Gender', group: 0, checked: false }));
  const asked = { ...manifest, fields: [...manifest.fields, ...boxes.map((f) => listed(f.label, 'false', 'unclear'))] };
  for (const [first, second, ok] of [['applicant', 'other', true], ['unclear', 'unclear', true], ['applicant', 'applicant', false], ['other', 'other', false]]) {
    assert.equal((await shows({ ...page, fields: [...FORM, { ...boxes[0], about: first }, { ...boxes[1], about: second }] }, asked)).ok, ok, `${first} ${second}`);
  }
  // One prepared before this was asked.
  const before = { ...manifest, fields: manifest.fields.map(({ about, ...f }) => f) };
  assert.equal((await shows(page, before)).ok, false);
});

test('a form that reads with a challenge is only ever handed to the person', () => inWorld({}, async (world) => {
  await startRun(world, ids.run);
  const common = { manifest, transport: world.transport };
  for (const name of ['begin', 'record']) await world.save(await world.step(name, common));
  for (const captcha of [true, undefined]) {
    assert.equal((await world.step('dispatch', { ...common, action: 'submit', page: pageOf(manifest, { captcha }) })).ok, false);
  }
  assert.equal((await world.step('dispatch', { ...common, action: 'handoff', page: pageOf(manifest, { captcha: true }) })).act, 'handoff');
}));

// A manifest that claims the form had no résumé upload is checked against what
// this computer recorded of that form, and of the forms of earlier attempts.
const bare = { ...manifest, resumeUpload: false };
const barePage = pageOf(manifest, { fields: [name, link] });
const record = (world, value, id = app) => {
  mkdirSync(join(world.root, 'proof', id), { recursive: true });
  const whole = { applicationId: id, at: '2026-12-23T00:00:00Z', certain: false, unclear: [], settled: [], ...value };
  writeFileSync(join(world.root, 'proof', id, 'resume-upload.json'), typeof value === 'string' ? value : JSON.stringify(whole));
};
const SEEN = {
  'a résumé upload': { certain: true },
  'an upload of unknown use': { unclear: [{ key: 'x', label: 'Attachment' }] },
  'a damaged record': '{"at":',
  'an empty record': '',
  'an older record': { certain: undefined, unclear: undefined, settled: undefined, applicationId: undefined },
  'a record without its application': { applicationId: undefined },
  'the record of another application': { applicationId: ids.app.A },
};

test('submission itself refuses to leave the résumé out once an upload for it was ever seen', async () => {
  const send = (world) => applyOnce(world, bare, { site: acknowledged, show: { page: barePage } });
  for (const [label, value] of Object.entries(SEEN)) {
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      record(world, value);
      const result = await send(world);
      assert.deepEqual([result.ok, result.prepareAgain, world.submits], [false, true, 0], label);
      assert.match(result.reason, /résumé/, label);
      assert.equal(existsSync(proof(world, 'claim')), false, label);
    });
    // Recorded after the claim, or by an attempt this one follows.
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      const result = await applyOnce(world, bare, { site: acknowledged, show: { page: barePage }, between: { recorded: () => record(world, value) } });
      assert.deepEqual([result.ok, world.submits], [false, 0], label);
    });
  }
  await inWorld({}, async (world) => {
    await startRun(world, ids.run);
    record(world, {});
    assert.equal((await send(world)).ok, true, 'every upload was identified as something else');
  });
});

test('a retry does not leave the résumé out when an earlier attempt’s form took it', async () => {
  const first = ids.make(710);
  const middle = ids.make(711);
  const attempts = { [first]: ids.make(760), [middle]: ids.make(761) };
  const follows = (id) => ({ at: '2026-12-22T17:00:00Z', kind: 'retryOf', applicationId: id });
  const change = (r) => {
    const old = (id, evidence) => applicationRecord('H', 'rejected', { applicationId: id, attemptId: attempts[id], proofDevice: ids.device, evidence });
    r.Applications.push(old(first, []), old(middle, [follows(first)]));
    r.Applications.find((a) => a.applicationId === app).evidence = [follows(middle)];
  };
  const cases = [
    ['neither form had one', {}, true],
    ['the first form took it', { [first]: { manifest: { resumeUpload: true } } }, false],
    ['an older manifest that does not say', { [middle]: { manifest: {} } }, false],
    ['a manifest that is gone', { [middle]: { gone: true } }, false],
    ['the manifest of another application', { [middle]: { manifest: { applicationId: ids.app.A, resumeUpload: false } } }, false],
    ['an upload between them that was never settled', { [first]: { marker: { unclear: [{ key: 'x', label: 'Attachment' }] } }, [middle]: { marker: {} } }, false],
    ['an upload the second form settled', { [first]: { marker: { unclear: [{ key: 'x', label: 'Attachment' }] } }, [middle]: { marker: { settled: [{ key: 'x', label: 'Attachment' }] } } }, true],
    ...Object.entries(SEEN).map(([label, value]) => [`${label} on the first form`, { [first]: { marker: value } }, false]),
  ];
  for (const [label, more, ok] of cases) {
    await inWorld({ change }, async (world) => {
      await startRun(world, ids.run);
      for (const id of [first, middle]) {
        const { marker, gone, ...over } = more[id] ?? {};
        earlier(world, id, { attemptId: attempts[id], ...over });
        if (gone) rmSync(join(world.root, 'proof', id, 'manifest.json'));
        if (marker !== undefined) record(world, marker, id);
      }
      const result = await applyOnce(world, bare, { site: acknowledged, show: { page: barePage } });
      assert.equal(result.ok, ok, `${label}: ${result.reason}`);
      assert.equal(world.submits, ok ? 1 : 0, label);
    });
  }
});

test('the last reading must show the whole form and no mention of a résumé when none was uploaded', async () => {
  for (const over of [{ mentionsResume: true }, { mentionsResume: undefined }, { completeForm: false }, { completeForm: undefined }]) {
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      const result = await applyOnce(world, bare, { site: acknowledged, show: { page: { ...barePage, ...over } } });
      assert.deepEqual([result.ok, result.prepareAgain, world.submits], [false, true, 0], JSON.stringify(over));
    });
    // With the résumé uploaded, neither matters.
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      assert.equal((await applyOnce(world, manifest, { site: acknowledged, show: { page: pageOf(manifest, over) } })).ok, true);
    });
  }
});

test('an upload that appears on the last reading is remembered for the next try', async () => {
  const attachment = input('Attachment', 'file', { files: [] });
  for (const [files, certain, unclear] of [[[{ ...resume, files: [] }], true, []], [[attachment], false, [{ key: 'Attachment', label: 'Attachment' }]]]) {
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      const result = await applyOnce(world, bare, { site: acknowledged, show: { page: { ...barePage, fields: [{ ...name, value: 'changed too' }, ...files] } } });
      assert.deepEqual([result.ok, result.prepareAgain, world.submits], [false, true, 0]);
      const { at, ...saved } = JSON.parse(readFileSync(proof(world, 'resume-upload.json'), 'utf8'));
      assert.deepEqual(saved, { applicationId: app, certain, unclear, settled: [] });
    });
  }
});

test('only the manifest that preparation left on this computer is submitted', async () => {
  const cases = {
    'a new preparation removed it': (w) => rmSync(proof(w, 'manifest.json')),
    'a new preparation replaced it': (w) => writeFileSync(proof(w, 'manifest.json'), JSON.stringify({ ...manifest, jurisdiction: 'CA' })),
    'it was cut short': (w) => writeFileSync(proof(w, 'manifest.json'), '{"manifestVersion":1'),
  };
  for (const [label, act] of Object.entries(cases)) {
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      world.leaveManifest(manifest);
      world.prepares = false;
      act(world);
      const result = await applyOnce(world, manifest, { site: acknowledged });
      assert.deepEqual([result.ok, result.prepareAgain, world.submits], [false, true, 0], label);
      assert.equal(existsSync(proof(world, 'claim')), false, label);
    });
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      const result = await applyOnce(world, manifest, { site: acknowledged, between: { recorded: () => act(world) } });
      assert.deepEqual([result.ok, world.submits], [false, 0], label);
    });
  }
});

test('a form with a part that could not be read is not sent', async () => {
  for (const prepared of [manifest, bare]) {
    const fields = prepared === bare ? barePage.fields : page.fields;
    for (const unreadable of [['a frame from forms.example.test'], undefined, null, 'none']) {
      const result = await shows({ ...page, fields, unreadable }, prepared);
      assert.equal(result.ok, false);
      assert.match(result.reason, /could not be read/);
    }
  }
});

// A person's real history may be read only after the job was approved and prepared.
test('history that arrives after preparing still stops the attempt', async () => {
  const past = (confidence) => [{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence }];
  const elsewhere = (history) => async (world) => {
    const job = (await world.store()).jobs.find((j) => j.jobId === manifest.jobId);
    await world.services.sheet.appendRecords('Jobs', [jobRecord('A', { jobId: ids.make(7700), employer: job.employer, employerKey: job.employerKey, postingId: 'OLD', url: 'https://old.example.test/1', selected: false, listId: null, number: null, history })]);
  };
  for (const [name, arrive] of [
    ['this posting, unsure', (world) => editJob(world, 'history', JSON.stringify(past('ambiguous')))],
    ['this posting, sure', (world) => editJob(world, 'history', JSON.stringify(past('confirmed')))],
    ['this employer, unsure', elsewhere(past('ambiguous'))],
    ['another role there, sure', elsewhere(past('confirmed'))],
  ]) {
    await inWorld({}, async (world) => {
      await startRun(world, ids.run);
      await arrive(world);
      const result = await applyOnce(world, manifest, { site: acknowledged });
      assert.equal(result.ok, false, name);
      assert.match(result.reason, /history|another application/i, name);
      assert.equal(world.submits, 0, name);
    });
  }
});
});
