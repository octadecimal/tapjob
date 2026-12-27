// Application email: off until the mail check is recorded, one exact message,
// and a daily limit that survives runs, failures and time zones.
import { test as _unusedTest } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ids, jobRecord, applicationRecord } from '../skills/shared/fixtures/records.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';
import { createWorld, startRun, applyOnce, reconcileRun, Interrupted } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { adaptV2Records, forEachSchemaVersion, wrapV2Sheet } from './helpers/schema-versions.mjs';
import { matchMessage } from '../skills/tapjob-track/lib/receipts.mjs';
import * as track from '../skills/tapjob-track/lib/reconcile.mjs';

const base = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
const app = base.applicationId;
const ACCOUNT = 'person@example.test';
const TO = 'hiring@employer-h.example.test';
const TODAY = '2026-12-23';
const subject = 'Synthetic Person · Example Role';
const body = 'Hello. My resume is attached. https://portfolio.example.test';
const manifest = {
  ...base, channel: 'email', destination: TO,
  fields: [{ name: 'Recipient', digest: sha256(TO) }, { name: 'Subject', digest: sha256(subject) }, { name: 'Body', digest: sha256(body) }],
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

forEachSchemaVersion('mail-attempt', ({ version, test }) => {
async function inWorld(options, run) {
  const { change = asEmail(), ...rest } = options;
  const wrappedChange = version === 2 ? (all) => { change?.(all); adaptV2Records(all); } : change;
  const world = createWorld({ version, steps: track, change: wrappedChange, ...rest });
  wrapV2Sheet(world.services, version);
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
  const result = await send(world, { between: { recorded: () => rmSync(world.resumeFile) } });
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
  for (const state of ['emailed', 'uncertain', 'failed']) {
    await inWorld({ change: asEmail(24, { state, mailDay: null }) }, async (world) => assert.equal((await send(world)).ok, true, state));
    await inWorld({ change: asEmail(25, { state, mailDay: null }) }, async (world) => assert.equal((await send(world)).ok, false, state));
  }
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
  for (const outcome of [{ kind: 'unknown' }, { ...sent, to: ['x@else.test'] }, { ...sent, bcc: ['x@else.test'] }, { ...sent, sentAt: '2026-12-22T00:00:00Z' }, { kind: 'nativeSuccess', acknowledgement: 'Sent' }]) {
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

const notice = (world, over) => ({ messageId: 'n-1', account: ACCOUNT, from: 'mailer-daemon@googlemail.com', subject: 'Delivery status', text: `Your message to ${TO}`, receivedAt: world.now(), kind: 'bounce', ...over });
const search = (world) => ({ complete: true, from: '2026-12-20T00:00:00Z', through: world.now() });

test('a mail notice counts only from the account’s own mail system or the destination', async () => {
  const cases = [
    ['mailer-daemon@googlemail.com', true], ['postmaster@example.test', true], ['postmaster@employer-h.example.test', true], ['bounces@mx.employer-h.example.test', true],
    ['mailer-daemon@elsewhere.test', false], ['postmaster@elsewhere.test', false], ['someone@example.test', false], ['postmaster@notemployer-h.example.test', false],
  ];
  for (const [from, counts] of cases) {
    for (const [kind, state] of [['bounce', 'uncertain'], ['delivery', 'delivered']]) {
      await inWorld({}, async (world) => {
        await send(world);
        await reconcileRun(world, { search: search(world), messages: [notice(world, { from, kind })] });
        assert.equal((await world.row(app)).state, counts ? state : 'emailed', `${kind} from ${from}`);
        assert.equal((await world.store()).replies[0].match, counts ? 'matched' : 'ambiguous', `${kind} from ${from}`);
      });
    }
  }
});

// Sent, delivered to the server, then returned. Two days later the person says it did not go through.
async function returned(world, { bounce = true } = {}) {
  await send(world);
  await reconcileRun(world, { search: search(world), messages: [notice(world, { messageId: 'd-1', kind: 'delivery' })] });
  world.later(0.1);
  if (bounce) await reconcileRun(world, { search: search(world), messages: [notice(world, { messageId: 'b-1' })] });
  world.later(49);
  await startRun(world, ids.otherRun, { takeover: { runId: ids.run, personConfirmedStopped: true } });
  return reconcileRun(world, { search: search(world), messages: [], findings: [{ applicationId: app, finding: 'notSubmitted', statement: 'It came back to me.' }] });
}
const retry = (world, given = manifest) => world.step('planRetry', { applicationId: app, manifest: given });

test('a delivery notice does not outweigh a later bounce', async () => {
  await inWorld({}, async (world) => {
    assert.deepEqual((await returned(world)).refused, []);
    assert.equal((await world.row(app)).state, 'failed');
    const next = await retry(world);
    assert.equal(next.ok, true, next.reason);
  });
  await inWorld({}, async (world) => {
    assert.equal((await returned(world, { bounce: false })).refused.length, 1);
    assert.equal((await world.row(app)).state, 'delivered');
  });
});

test('a retry by email needs the permission and a free place in the day', async () => {
  await inWorld({}, async (world) => {
    await returned(world);
    const profile = await world.services.sheet.readRows('Profile', 1, 100);
    const row = profile.values.findIndex((r) => r[0] === 'permission/emailApplication') + 1;
    await world.services.sheet.updateCells([{ tab: 'Profile', row, column: 1, value: '' }]);
    const denied = await retry(world);
    assert.equal(denied.ok, false);
    assert.match(denied.reason, /permission/);
  });
  await inWorld({ change: asEmail(25, { mailDay: '2026-12-25', attemptedAt: '2026-12-25T17:00:00Z' }) }, async (world) => {
    await returned(world);
    const full = await retry(world);
    assert.equal(full.ok, false);
    assert.match(full.reason, /2026-12-26/);
    assert.equal(full.appends, undefined);
  });
});

test('the recipient, subject and body are each compared with their own prepared field', async () => {
  const [recipient, title, text] = manifest.fields;
  const cases = [
    ['subject and body exchanged', { ...manifest, fields: [recipient, { ...title, digest: text.digest }, { ...text, digest: title.digest }] }],
    ['the body used as the subject', manifest, { ...message, subject: body }],
    ['another prepared recipient', { ...manifest, fields: [{ ...recipient, digest: sha256('x@else.test') }, title, text] }],
    ['no prepared recipient', { ...manifest, fields: [title, text] }],
    ['a field an email does not have', { ...manifest, fields: [recipient, title, text, { name: 'Salary', digest: sha256('1') }] }],
    ['the subject listed twice', { ...manifest, fields: [recipient, title, title, text] }],
  ];
  for (const [name, prepared, shown = message] of cases) {
    await inWorld({}, async (world) => {
      assert.equal((await send(world, { manifest: prepared, show: { message: shown } })).ok, false, name);
      assert.equal(world.services.log.sends.length, 0, name);
    });
  }
});

test('at a mail provider many people share, only its postmaster speaks for the destination', () => {
  const row = applicationRecord('H', 'emailed', { channel: 'email', destination: 'hiring@outlook.com' });
  const match = (from) => matchMessage({ messageId: 'n-1', account: ACCOUNT, from, subject: 'Delivery status', text: 'Your message to hiring@outlook.com', receivedAt: '2026-12-23T00:00:00Z', kind: 'bounce' }, [row], [jobRecord('H')]).match;
  assert.equal(match('postmaster@outlook.com'), 'matched');
  assert.equal(match('someone@outlook.com'), 'ambiguous');
});

test('a delivery notice that is not later than the bounce does not count, in any order', async () => {
  const at = '2026-12-23T22:40:00Z';
  const bounce = { messageId: 'b-1', receivedAt: at };
  const orders = [
    ['together, bounce first', (d) => [[bounce, d]]], ['together, delivery first', (d) => [[d, bounce]]],
    ['bounce in an earlier check', (d) => [[bounce], [d]]], ['delivery in an earlier check', (d) => [[d], [bounce]]],
  ];
  for (const receivedAt of [at, '2026-12-23T22:39:00Z']) {
    for (const [name, batches] of orders) {
      await inWorld({}, async (world) => {
        await send(world);
        world.later(1 / 5);
        for (const batch of batches({ messageId: 'd-1', kind: 'delivery', receivedAt })) {
          await reconcileRun(world, { search: search(world), messages: batch.map((over) => notice(world, over)) });
        }
        assert.equal((await world.row(app)).state, 'uncertain', `${name}, ${receivedAt}`);
        world.later(49);
        await startRun(world, ids.otherRun, { takeover: { runId: ids.run, personConfirmedStopped: true } });
        const done = await reconcileRun(world, { search: search(world), messages: [], findings: [{ applicationId: app, finding: 'notSubmitted', statement: 'It came back to me.' }] });
        assert.deepEqual(done.refused, [], `${name}, ${receivedAt}`);
        assert.equal((await retry(world)).ok, true, `${name}, ${receivedAt}`);
      });
    }
  }
});
});
