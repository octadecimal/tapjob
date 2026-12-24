import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateManifest } from '../skills/shared/lib/manifest.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { snapshot, jobRecord, applicationRecord, resumeDigest, ids, NOW } from '../skills/shared/fixtures/records.mjs';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../skills/shared/fixtures/${name}`, import.meta.url), 'utf8'));
const valid = fixture('manifest.valid.json');
const context = (change, files = { 'resume.pdf': resumeDigest }) => ({ store: loadStore(snapshot(change)), now: NOW, fileDigests: files });
const codes = (manifest, ctx = context()) => validateManifest(manifest, ctx).errors.map((e) => e.code);
const row = (r, letter) => r.Applications.find((a) => a.applicationId === ids.app[letter]);

test('the shared fixture passes against the shared records', () => {
  assert.deepEqual(validateManifest(valid, context()), { ok: true, errors: [] });
});

test('every invalid fixture is rejected for its reason', () => {
  for (const { name, set, code } of fixture('manifest.invalid.json')) {
    const manifest = { ...valid, ...set };
    for (const [key, value] of Object.entries(set)) if (value === null) delete manifest[key];
    const result = validateManifest(manifest, context());
    assert.equal(result.ok, false, name);
    assert.ok(result.errors.some((e) => e.code === code), `${name}: ${result.errors.map((e) => e.code)}`);
  }
});

test('changed selection, batch, files, permissions or history reject a prepared manifest', () => {
  const h = (r) => r.Jobs.find((j) => j.jobId === ids.job.H);
  const profile = (r, key) => r.Profile.find((p) => p.key === key);
  const cases = [
    ['unticked', (r) => { h(r).selected = false; }, 'SELECTION'],
    ['removed', (r) => { h(r).dismissed = true; }, 'SELECTION'],
    ['closed posting', (r) => { h(r).verification = 'closed'; }, 'POSTING'],
    ['blocked', (r) => { row(r, 'H').blockers = ['captcha']; }, 'BLOCKED'],
    ['already attempted', (r) => { row(r, 'H').state = 'uncertain'; }, 'STATE'],
    ['batch not ready', (r) => { const p = profile(r, `batch/${ids.batch}`); p.value = p.value.replace('"ready":true', '"ready":false'); }, 'BATCH'],
    ['batch cancelled', (r) => { const p = profile(r, `batch/${ids.batch}`); p.value = p.value.replace('{', `{"cancelledAt":"${NOW}",`); }, 'BATCH'],
    ['batch membership changed', (r) => { r.Applications = r.Applications.filter((a) => a.applicationId !== ids.app.F); }, 'BATCH'],
    ['answer edited', (r) => { r.Answers[1].value = 'https://new.example.test'; }, 'ANSWERS'],
    ['permission revoked', (r) => { const p = profile(r, 'permission/standardConsent'); p.value = p.value.replace('"enabled":true', '"enabled":false'); }, 'PERMISSION'],
    ['same posting applied elsewhere', (r) => { h(r).history = [{ source: 'mail', date: '2026-12-01', outcome: 'applied', confidence: 'confirmed' }]; }, 'HISTORY'],
    ['employer reserved', (r) => { const other = jobRecord('H', { jobId: ids.make(700), postingId: 'P-2', url: 'https://jobs.example.test/2' }); r.Jobs.push(other); r.Applications.push(applicationRecord('H', 'uncertain', { applicationId: ids.make(701), jobId: other.jobId, batchId: ids.batch, attemptId: ids.make(702), evidence: [{ at: NOW, kind: 'retryOf', applicationId: ids.make(703) }] })); r.Applications.push(applicationRecord('H', 'failed', { applicationId: ids.make(703), jobId: other.jobId })); r.Profile.find((p) => p.key === `batch/${ids.batch}`).value = r.Profile.find((p) => p.key === `batch/${ids.batch}`).value.replace('"count":7', '"count":8'); }, 'HISTORY'],
  ];
  for (const [name, change, code] of cases) assert.deepEqual(codes(valid, context(change)), [code], name);
  assert.deepEqual(codes(valid, context(undefined, {})), ['ATTACHMENT']);
  assert.deepEqual(codes(valid, context(undefined, { 'resume.pdf': '0'.repeat(64) })), ['ATTACHMENT']);
});

test('email needs its own permission and the advertised recipient on the row', () => {
  const change = (r) => Object.assign(row(r, 'H'), { channel: 'email', destination: 'hiring@employer-h.example.test' });
  const email = { ...valid, channel: 'email', destination: 'hiring@employer-h.example.test' };
  assert.deepEqual(codes(email, context(change)), ['PERMISSION']);
  const listed = { ...email, permissions: [...valid.permissions, { kind: 'emailApplication', version: valid.permissions[0].version }] };
  assert.deepEqual(codes(listed, context(change)), []);
});
