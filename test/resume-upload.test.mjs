// What is known about uploads for the résumé, over an application's attempts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ids, NOW } from '../skills/shared/fixtures/records.mjs';
import { knownUploads, saveUploads, uploadSeen, withReading } from '../skills/shared/lib/resume-upload.mjs';

const [first, middle, last] = [ids.make(901), ids.make(902), ids.make(903)];
const row = (applicationId, follows) => ({ applicationId, evidence: follows ? [{ at: NOW, kind: 'retryOf', applicationId: follows }] : [] });
const applications = [row(first), row(middle, first), row(last, middle)];
const unknown = { key: 'extra', label: 'Attachment', type: 'file', files: [] };
const known = { ...unknown, meaning: 'question.portfolio' };
const cv = { key: 'cv', label: 'Résumé', type: 'file', meaning: 'resume', files: [] };

function inFolder(body) {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-uploads-'));
  const put = (id, name, value) => {
    mkdirSync(join(root, 'proof', id), { recursive: true });
    writeFileSync(join(root, 'proof', id, name), typeof value === 'string' ? value : JSON.stringify(value));
  };
  // Attempts made without a résumé upload, as their manifests say.
  for (const id of [first, middle]) put(id, 'manifest.json', { resumeUpload: false });
  try {
    return body({ root, put, read: (id = last) => knownUploads(root, applications, id) });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('a retry can settle what an earlier reading left unclear, and only by reading it again', () => inFolder(({ root, read }) => {
  assert.deepEqual(read(), { certain: false, unclear: [] });
  saveUploads(root, first, withReading(read(first), [unknown]), NOW);
  assert.equal(uploadSeen(read()), true);
  assert.equal(uploadSeen(withReading(read(), [])), true, 'gone is not settled');
  saveUploads(root, last, withReading(read(), [known]), NOW);
  assert.equal(uploadSeen(read()), false);
  // The attempts before it keep what they recorded.
  assert.equal(uploadSeen(read(middle)), true);
  saveUploads(root, last, withReading(read(), [unknown]), NOW);
  assert.equal(uploadSeen(read()), true, 'unclear again');
}));

test('a résumé upload seen once is never settled, whichever attempt saw it', () => {
  for (const where of [first, middle, last]) {
    inFolder(({ root, read }) => {
      saveUploads(root, where, withReading(read(where), [cv]), NOW);
      saveUploads(root, last, withReading(read(), [{ ...cv, meaning: 'question.other', label: 'Other', key: 'cv' }]), NOW);
      assert.equal(read().certain, true);
    });
  }
});

test('an attempt before this one counts as having taken the résumé unless its manifest says otherwise', () => {
  for (const value of [{ resumeUpload: true }, {}, '', '{"resumeUpload":fal', '[]']) {
    inFolder(({ put, read }) => {
      put(first, 'manifest.json', value);
      assert.equal(read().certain, true, JSON.stringify(value));
      assert.equal(read(first).certain, false, 'its own manifest is not asked');
    });
  }
  inFolder(({ root, read }) => {
    rmSync(join(root, 'proof', middle), { recursive: true });
    assert.equal(read().certain, true, 'its record is gone');
  });
});
