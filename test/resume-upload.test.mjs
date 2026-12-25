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
  for (const id of [first, middle]) put(id, 'manifest.json', { applicationId: id, resumeUpload: false });
  try {
    return body({ root, put, read: (id = last) => knownUploads(root, applications, id) });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('a retry can settle what an earlier reading left unclear, and only by reading it again', () => inFolder(({ root, read }) => {
  assert.deepEqual(read(), { certain: false, unclear: [], settled: [] });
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
  for (const value of [{ applicationId: first, resumeUpload: true }, { applicationId: first }, { resumeUpload: false }, { applicationId: middle, resumeUpload: false }, '', '{"resumeUpload":fal', '[]']) {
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

const clean = (applicationId, more) => ({ applicationId, at: NOW, certain: false, unclear: [], settled: [], ...more });

test('the marker of another application, or one that does not say whose it is, counts as a résumé upload', () => {
  const others = { 'another application': clean(ids.make(904)), 'an attempt before it': clean(first), 'no application': clean(undefined), 'an older one': { at: NOW, certain: false, unclear: [] } };
  for (const [name, marker] of Object.entries(others)) {
    for (const where of [middle, last]) {
      inFolder(({ root, put, read }) => {
        saveUploads(root, first, withReading(read(first), [unknown]), NOW);
        put(where, 'resume-upload.json', marker);
        assert.equal(read().certain, true, `${name} at ${where}`);
      });
    }
  }
  inFolder(({ put, read }) => {
    put(last, 'resume-upload.json', clean(last));
    assert.equal(uploadSeen(read()), false, 'its own');
  });
});

test('a marker hides nothing an earlier attempt left open: only what it settled goes', () => {
  const other = { key: 'more', label: 'Another file' };
  inFolder(({ put, read }) => {
    put(first, 'resume-upload.json', clean(first, { unclear: [{ key: 'extra', label: 'Attachment' }, other] }));
    // This says nothing about either upload.
    put(middle, 'resume-upload.json', clean(middle));
    assert.deepEqual(read().unclear, [{ key: 'extra', label: 'Attachment' }, other]);
    put(middle, 'resume-upload.json', clean(middle, { settled: [{ key: 'extra', label: 'Attachment' }] }));
    assert.deepEqual(read().unclear, [other]);
    put(last, 'resume-upload.json', clean(last, { unclear: [{ key: 'new', label: 'File' }] }));
    assert.deepEqual(read().unclear, [other, { key: 'new', label: 'File' }]);
  });
});

test('what one reading settled stays settled through later readings of the same attempt', () => inFolder(({ root, read }) => {
  saveUploads(root, first, withReading(read(first), [unknown]), NOW);
  for (const fields of [[known], [], []]) saveUploads(root, last, withReading(read(), fields), NOW);
  assert.equal(uploadSeen(read()), false);
}));
