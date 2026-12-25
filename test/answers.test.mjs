import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchAnswer, checkPermission, severalOf, usable, LEAVE_BLANK } from '../skills/shared/lib/answers.mjs';
import { ids, NOW } from '../skills/shared/fixtures/records.mjs';

const answer = (value, scope = {}, choices = []) => ({
  answerId: ids.make(800), question: 'Are you authorized to work there?', choices, value,
  scope: { field: 'workAuthorization', jurisdiction: 'US', recipient: 'any', reuse: 'reusable', ...scope },
});
const need = { field: 'workAuthorization', jurisdiction: 'US', choices: [], employerKey: 'employer-a', applicationId: ids.app.A };

test('answers match on meaning, choices, country, recipient and reuse', () => {
  const status = (a, n = {}) => matchAnswer([a], { ...need, ...n }).status;
  assert.equal(status(answer('yes')), 'answered');
  assert.equal(status(answer('yes'), { field: 'sponsorship' }), 'none');
  assert.equal(status(answer('yes'), { jurisdiction: 'CA' }), 'none');
  assert.equal(status(answer('yes', { recipient: ['employer-b'] })), 'none');
  assert.equal(status(answer('yes', { reuse: 'application', applicationId: ids.app.B })), 'none');
  assert.equal(status(answer('yes', { reuse: 'application', applicationId: ids.app.A })), 'answered');
  assert.equal(status(answer('Yes', {}, ['Yes', 'No']), { choices: [' no', 'YES'] }), 'answered');
  assert.equal(status(answer('Yes', {}, ['Yes', 'No']), { choices: ['Yes', 'No', 'Unsure'] }), 'none');
  assert.equal(status(answer('Maybe', {}, ['Yes', 'No']), { choices: ['Yes', 'No'] }), 'none');
  assert.equal(status(answer(LEAVE_BLANK, {}, ['Yes', 'No']), { choices: ['Yes', 'No'] }), 'answered');
});

test('a blank answer waits and conflicting answers are asked again', () => {
  assert.equal(matchAnswer([answer('')], need).status, 'waiting');
  assert.equal(matchAnswer([answer('yes'), answer('no')], need).status, 'ambiguous');
});

test('a missing, disabled, expired or mismatched permission denies the action', () => {
  const grant = { enabled: true, scope: { jurisdictions: ['US'], recipients: 'any' }, date: '2026-12-01' };
  const check = (value, ask = { jurisdiction: 'US' }) => checkPermission({ 'permission/coverLetter': value }, 'coverLetter', { now: NOW, ...ask }).allowed;
  assert.equal(check(grant), true);
  assert.equal(check(undefined), false);
  assert.equal(check({ ...grant, enabled: false }), false);
  assert.equal(check({ ...grant, expiresAt: '2026-12-02T00:00:00Z' }), false);
  assert.equal(check(grant, { jurisdiction: 'CA' }), false);
  assert.equal(check(grant, {}), false);
  assert.equal(check({ ...grant, scope: { jurisdictions: 'any', recipients: ['employer-b'] } }, { recipient: 'employer-a' }), false);
  const version = (value) => checkPermission({ 'permission/coverLetter': value }, 'coverLetter', { now: NOW, jurisdiction: 'US' }).version;
  assert.notEqual(version(grant), version({ ...grant, date: '2026-12-02' }));
});

test('an answer to several boxes names only choices, in any order', () => {
  const plans = ['Travel', 'Travel and hotels', 'Dental, vision', 'None'];
  assert.deepEqual(severalOf(plans, 'none; TRAVEL'), ['Travel', 'None']);
  assert.deepEqual(severalOf(plans, 'Travel and hotels, Dental, vision'), ['Travel and hotels', 'Dental, vision']);
  assert.deepEqual(severalOf(plans, 'Travel and None'), ['Travel', 'None']);
  for (const said of ['', ';', 'Travels', 'not Travel', 'Travel; other', 'Travel hotels']) assert.equal(severalOf(plans, said), null, said);
  const saved = (field) => ({ field, choices: ['A', 'B'], value: 'A; B', scope: { field } });
  assert.deepEqual([usable(saved('question.x/any')), usable(saved('question.x')), usable(saved('location/any'))], [true, false, false]);
});
