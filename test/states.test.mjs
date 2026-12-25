import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STATES } from '../skills/shared/lib/schema.mjs';
import { checkTransition, currentAttempt, displayState } from '../skills/shared/lib/states.mjs';
import { applicationRecord, ids, NOW } from '../skills/shared/fixtures/records.mjs';

const proof = (kind) => [{ at: NOW, kind, detail: 'synthetic' }];
const claim = { attemptId: ids.make(900), runId: ids.run, proofDevice: ids.device, destination: 'https://jobs.example.test/A', channel: 'web', attemptedAt: NOW };

test('a claimed attempt needs its identity saved first', () => {
  const row = applicationRecord('A', 'prepared');
  assert.equal(checkTransition(row, 'submitting', claim).ok, true);
  assert.equal(checkTransition(row, 'submitting', { ...claim, attemptId: null }).ok, false);
  assert.equal(checkTransition(applicationRecord('A', 'parked', { blockers: ['captcha'] }), 'submitting', claim).ok, false);
  assert.equal(checkTransition({ ...row, blockers: ['captcha'] }, 'submitting', claim).ok, false);
  assert.equal(checkTransition(applicationRecord('A', 'queued'), 'submitting', claim).ok, false);
});

test('each positive state needs its own evidence and channel', () => {
  const web = applicationRecord('A', 'submitting');
  const mail = applicationRecord('B', 'submitting', { channel: 'email' });
  assert.equal(checkTransition(web, 'submitted', { evidence: proof('nativeSuccess') }).ok, true);
  assert.equal(checkTransition(web, 'submitted', { evidence: proof('redirect') }).ok, false);
  assert.equal(checkTransition(web, 'confirmed', { evidence: proof('nativeSuccess') }).ok, false);
  assert.equal(checkTransition(web, 'emailed', { evidence: proof('sentMessage') }).ok, false);
  assert.equal(checkTransition(mail, 'emailed', { evidence: proof('sentMessage') }).ok, true);
  assert.equal(checkTransition(mail, 'submitted', { evidence: proof('nativeSuccess') }).ok, false);
  assert.equal(checkTransition(applicationRecord('B', 'emailed', { channel: 'email' }), 'delivered', { evidence: proof('delivery') }).ok, true);
  assert.equal(checkTransition(applicationRecord('A', 'submitted'), 'confirmed', { evidence: proof('portalRecord') }).ok, true);
});

test('negative outcomes need their evidence and nothing is requeued', () => {
  const claimed = applicationRecord('A', 'submitting');
  const unsure = applicationRecord('A', 'uncertain');
  assert.equal(checkTransition(claimed, 'aborted', { runId: ids.run, evidence: proof('preDispatchAbort') }).ok, true);
  assert.equal(checkTransition(claimed, 'rejected', { evidence: proof('validationRejection') }).ok, true);
  assert.equal(checkTransition(unsure, 'failed', { evidence: proof('personNotSubmitted') }).ok, true);
  assert.equal(checkTransition(unsure, 'failed', { evidence: proof('noReceipt') }).ok, false);
  assert.equal(checkTransition(unsure, 'aborted', { evidence: proof('preDispatchAbort') }).ok, false);
  for (const to of ['queued', 'prepared', 'submitting', 'parked', 'skipped']) {
    assert.equal(checkTransition(unsure, to, { ...claim, evidence: proof('receipt') }).ok, false, to);
    assert.equal(checkTransition(claimed, to, { ...claim, evidence: proof('receipt') }).ok, false, to);
  }
  for (const from of ['failed', 'aborted', 'rejected']) {
    assert.equal(checkTransition(applicationRecord('A', from), 'uncertain', { evidence: proof('contrary') }).ok, true, from);
    assert.equal(checkTransition(applicationRecord('A', from), 'queued', {}).ok, false, from);
  }
  assert.equal(checkTransition(applicationRecord('A', 'confirmed'), 'uncertain', { evidence: proof('contrary') }).ok, false);
});

test('one job shows its latest valid attempt once', () => {
  const failed = applicationRecord('A', 'failed', { updatedAt: '2026-12-23T01:00:00Z' });
  const retry = applicationRecord('A', 'queued', { applicationId: ids.make(901), evidence: [{ at: NOW, kind: 'retryOf', applicationId: failed.applicationId }], updatedAt: '2026-12-21T01:00:00Z' });
  assert.equal(currentAttempt([failed, retry]).row, retry);
  const sent = applicationRecord('A', 'submitted', { updatedAt: '2026-12-20T01:00:00Z' });
  const later = applicationRecord('A', 'skipped', { applicationId: ids.make(902) });
  assert.equal(currentAttempt([sent, later]).row, sent);
  const unsure = applicationRecord('A', 'uncertain', { applicationId: ids.make(903) });
  const both = currentAttempt([sent, unsure]);
  assert.equal(both.row, unsure);
  assert.equal(both.conflict, true);
});

test('every state has a label, and an unfinished one is never shown as sent', () => {
  for (const state of STATES) assert.ok(displayState({ state }, { selected: true, dismissed: false }).label, state);
  assert.equal(displayState({ state: 'submitting' }, {}).label, 'Uncertain');
  for (const state of ['parked', 'aborted', 'rejected', 'failed']) {
    for (const removed of [{ dismissed: true }, { selected: false }]) assert.equal(displayState({ state }, removed).label, 'Skipped', state);
  }
  assert.equal(displayState({ state: 'aborted' }, { selected: true }).label, 'Needs you');
  assert.equal(displayState({ state: 'failed' }, { selected: true }).label, 'Needs you');
  assert.equal(displayState({ state: 'rejected' }, { selected: true }).label, 'Needs you');
});
