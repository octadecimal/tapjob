// Application email: off until the mail check is recorded, one exact message,
// and a daily limit that survives runs, failures and time zones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ids, jobRecord, applicationRecord } from '../skills/shared/fixtures/records.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';
import { createWorld, startRun, applyOnce, reconcileRun, Interrupted } from '../skills/tapjob-apply/submit/practice/world.mjs';

const base = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
const app = base.applicationId;
const ACCOUNT = 'person@example.test';
const TO = 'hiring@employer-h.example.test';
const TODAY = '2026-12-23';
const subject = 'Synthetic Person · Example Role';
const body = 'Hello. My resume is attached. https://portfolio.example.test';
const manifest = {
  ...base, channel: 'email', destination: TO,
  fields: [{ name: 'Subject', digest: sha256(subject) }, { name: 'Body', digest: sha256(body) }],
  permissions: [...base.permissions, { kind: 'emailApplication', version: base.permissions[0].version }],
};
const message = { from: ACCOUNT, to: [TO], cc: [], bcc: [], subject, body, attachments: ['resume.pdf'] };
const posting = { url: manifest.postingUrl, asksForEmail: true, recipient: TO };

// counted: how many other emails the Sheet already counts for today.
const asEmail = (counted = 0, over = {}) => (r) => {
  Object.assign(r.Applications.find((a) => a.applicationId === app), { channel: 'email', destination: TO });
  const states = ['emailed', 'delivered', 'uncertain', 'failed'];
  for (let i = 0; i < counted; i += 1) {
    const jobId = ids.make(1000 + i);
    r.Jobs.push(jobRecord('A', { jobId, employerKey: `mailed-${i}`, postingId: `M-${i}`, url: `https://mail.example.test/${i}` }));
    r.Applications.push(applicationRecord('A', states[i % states.length], { applicationId: ids.make(2000 + i), jobId, batchId: ids.make(50), attemptId: ids.make(3000 + i), runId: ids.otherRun, channel: 'email', destination: `jobs@e${i}.example.test`, attemptedAt: '2026-12-23T17:00:00Z', mailDay: TODAY, ...over }));
  }
  const batch = r.Profile.find((p) => p.key === `batch/${ids.batch}`);
  r.Profile.push({ ...batch, key: `batch/${ids.make(50)}` });
};

const record = { checkVersion: 1, check: 'tapjob-skills/8b', result: 'passed', checkedAt: '2026-12-22T00:00:00Z', account: ACCOUNT, deviceId: ids.device, path: 'practice-mail' };
const recordCheck = (world, over = {}) => writeFileSync(join(world.root, '.tapjob', 'mail-check.json'), JSON.stringify({ ...record, ...over }));

async function inWorld(options, run) {
  const world = createWorld({ change: asEmail(), ...options });
  world.transport = { name: 'practice-mail', singleAction: true, automaticRetries: false };
  try {
    if (options.checked !== false) recordCheck(world);
    await startRun(world, ids.run);
    return await run(world);
  } finally {
    world.cleanup();
  }
}
const deliver = async (world) => {
  world.sends += 1;
  await world.services.mail.send(message);
  return { kind: 'sentMessage', messageId: 'sent-1', from: ACCOUNT, to: [TO], sentAt: world.now() };
};
const send = (world, over = {}) => applyOnce(world, over.manifest ?? manifest, { site: deliver, action: 'send', begin: { posting }, show: { message }, ...over });

test('employer mail is refused until the mail check is recorded for this account, machine and path', async () => {
  const cases = [undefined, { result: 'failed' }, { account: 'other@example.test' }, { deviceId: ids.otherDevice }, { path: 'another-tool' }, { check: 'tapjob-skills/8a' }, { checkedAt: '' }];
  for (const over of cases) {
    await inWorld({ checked: false }, async (world) => {
      if (over) recordCheck(world, over);
      const result = await send(world);
      assert.equal(result.ok, false, JSON.stringify(over));
      assert.match(result.reason, /mail check/);
      assert.equal(world.services.log.sends.length, 0);
      await world.save(result);
      const row = await world.row(app);
      assert.equal(row.state, 'parked');
      assert.deepEqual(row.blockers, ['capability']);
    });
  }
});

test('with the check recorded, one exact message is sent, counted and recorded as emailed', () => inWorld({}, async (world) => {
  const result = await send(world);
  assert.equal(result.ok, true, result.reason);
  const row = await world.row(app);
  assert.equal(row.state, 'emailed');
  assert.equal(row.mailDay, TODAY);
  assert.equal(row.evidence.at(-1).messageId, 'sent-1');
  assert.equal((await send(world)).ok, false);
  assert.equal(world.services.log.sends.length, 1);
}));

test('a changed sender, recipient, subject, body or attachment is never sent', async () => {
  const cases = [
    ['recipient', { to: ['someone@else.test'] }], ['second recipient', { to: [TO, 'x@else.test'] }], ['cc', { cc: ['x@else.test'] }], ['bcc', { bcc: ['x@else.test'] }],
    ['sender', { from: 'alias@example.test' }], ['subject', { subject: 'Hi' }], ['body', { body: 'Hi' }], ['no attachment', { attachments: [] }], ['reply-to', { replyTo: 'x@else.test' }],
  ];
  for (const [name, over] of cases) {
    await inWorld({}, async (world) => {
      const result = await send(world, { show: { message: { ...message, ...over } } });
      assert.equal(result.ok, false, name);
      assert.equal(world.services.log.sends.length, 0, name);
      const row = await world.row(app);
      assert.equal(row.state, 'aborted', name);
      assert.equal(row.mailDay, null, `${name}: an unused place in the day is free again`);
    });
  }
  for (const [name, other] of [['another address', { ...posting, recipient: 'new@employer-h.example.test' }], ['no email asked for', { ...posting, asksForEmail: false }], ['nothing', undefined]]) {
    await inWorld({}, async (world) => {
      assert.equal((await send(world, { begin: { posting: other } })).ok, false, name);
      assert.equal(world.services.log.sends.length, 0, name);
    });
  }
});

test('an attachment that disappears after the claim aborts the send', () => inWorld({}, async (world) => {
  const result = await send(world, { between: { recorded: () => rmSync(join(world.root, 'resume.pdf')) } });
  assert.equal(result.ok, false);
  assert.equal(world.services.log.sends.length, 0);
  assert.equal((await world.row(app)).state, 'aborted');
}));

test('the 25th email of the day is sent and the 26th is carried forward', async () => {
  await inWorld({ change: asEmail(24) }, async (world) => {
    const result = await send(world);
    assert.equal(result.ok, true, result.reason);
    assert.equal(world.services.log.sends.length, 1);
  });
  await inWorld({ change: asEmail(25) }, async (world) => {
    const result = await send(world);
    assert.equal(result.ok, false);
    assert.equal(world.services.log.sends.length, 0);
    await world.save(result);
    const row = await world.row(app);
    assert.equal(row.state, 'parked');
    assert.deepEqual(row.blockers, ['mailLimit']);
    assert.match(row.nextAction, /2026-12-24/);
  });
  // An email counts by when it was tried, even if its day was lost.
  await inWorld({ change: asEmail(28, { mailDay: null }) }, async (world) => assert.equal((await send(world)).ok, true, '21 of 28 were dispatched'));
  await inWorld({ change: asEmail(36, { mailDay: null }) }, async (world) => assert.equal((await send(world)).ok, false, '27 of 36 were dispatched'));
});

test('the day is the person’s own, and a send never crosses midnight', async () => {
  // 07:30 UTC on the 24th is still the 23rd in Los Angeles.
  await inWorld({ change: asEmail(25), start: '2026-12-24T07:30:00.000Z' }, async (world) => assert.equal((await send(world)).ok, false));
  await inWorld({ change: asEmail(25), start: '2026-12-24T08:30:00.000Z' }, async (world) => assert.equal((await send(world)).ok, true));
  await inWorld({ start: '2026-12-24T07:59:00.000Z' }, async (world) => {
    const result = await send(world, { between: { recorded: () => world.later(1 / 30) } });
    assert.equal(result.ok, false);
    assert.equal(world.services.log.sends.length, 0);
  });
});

test('an unverified send is uncertain and keeps its place in the day', async () => {
  const sent = { kind: 'sentMessage', messageId: 'sent-1', from: ACCOUNT, to: [TO], sentAt: '2026-12-23T22:30:10Z' };
  for (const outcome of [undefined, { ...sent, messageId: '' }, { ...sent, to: ['x@else.test'] }, { ...sent, bcc: ['x@else.test'] }, { ...sent, sentAt: '2026-12-22T00:00:00Z' }, { kind: 'nativeSuccess', acknowledgement: 'Sent' }]) {
    await inWorld({}, async (world) => {
      await send(world, { site: async (w) => { await deliver(w); return outcome; } });
      const row = await world.row(app);
      assert.equal(row.state, 'uncertain', JSON.stringify(outcome));
      assert.equal(row.mailDay, TODAY);
      assert.equal((await send(world)).ok, false);
      assert.equal(world.services.log.sends.length, 1);
    });
  }
});

test('stopping a send at any boundary never sends twice', async () => {
  for (let stopAt = 1, finished = false; !finished; stopAt += 1) {
    await inWorld({}, async (world) => {
      world.boundary = 0;
      world.stopAt = stopAt;
      try {
        await send(world);
        finished = true;
      } catch (error) {
        if (!(error instanceof Interrupted)) throw error;
      }
      world.stopAt = Infinity;
      const before = world.services.log.sends.length;
      world.later(1);
      const taken = await startRun(world, ids.otherRun, { takeover: { runId: ids.run, personConfirmedStopped: true } });
      assert.equal(taken.ok, true, taken.reason);
      await reconcileRun(world);
      const again = await send(world);
      if (before) assert.equal(again.ok, false, `stopped at ${stopAt}`);
      assert.ok(world.services.log.sends.length <= 1, `stopped at ${stopAt}`);
      if (before) assert.equal((await world.row(app)).mailDay, TODAY, `stopped at ${stopAt}`);
    });
  }
});

test('a delivery notice is not a receipt, and a bounce reopens the attempt', () => inWorld({}, async (world) => {
  await send(world);
  const notice = (messageId, kind) => ({ messageId, account: ACCOUNT, from: 'mailer-daemon@example.test', subject: 'Delivery status', text: `Your message to ${TO}`, receivedAt: world.now(), kind });
  const search = { complete: true, from: '2026-12-20T00:00:00Z', through: world.now() };
  await reconcileRun(world, { search, messages: [notice('d-1', 'delivery')] });
  assert.equal((await world.row(app)).state, 'delivered');
  await reconcileRun(world, { search, messages: [notice('b-1', 'bounce')] });
  assert.equal((await world.row(app)).state, 'uncertain');
  assert.equal((await send(world)).ok, false);
  assert.equal(world.services.log.sends.length, 1);
}));
