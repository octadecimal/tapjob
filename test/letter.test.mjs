import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findEdge, letterHtml, pdfText, renderLetter, sameText } from '../skills/tapjob-apply/prepare/letter.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';

const noEdge = findEdge() ? false : 'Microsoft Edge is not installed';

test('the letter page is escaped, self-contained and loads nothing', () => {
  const html = letterHtml('<script src="http://evil.test/x.js"></script> & "quotes"\n\nSecond <img src=x>');
  assert.ok(!/<script|<img/i.test(html));
  assert.match(html, /&lt;script src=&quot;http:\/\/evil\.test\/x\.js&quot;&gt;/);
  assert.match(html, /Content-Security-Policy[^>]*default-src 'none'/);
  assert.ok(!/<link|@import|url\(/i.test(html));
});

test('a rendered letter is a PDF whose text reads back exactly, with no headers or footers', { skip: noEdge }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tapjob-test-'));
  try {
    const text = 'Dear team,\n\n'
      + 'I build office tools and fix the workflows around them. “Quoted” words, an em—dash, é, <b>not bold</b> & 100% literal. '.repeat(3)
      + '\n\nSee https://portfolio.example.test/work\n\nRegards,\nSam Example';
    const tempRoot = mkdtempSync(join(dir, 'temp-'));
    const letter = await renderLetter({ text, project: dir, folder: 'proof/00000000-0000-4000-8000-000000000207/', tempRoot });
    assert.equal(letter.path, 'proof/00000000-0000-4000-8000-000000000207/letter.pdf');
    assert.equal(letter.textPath, 'proof/00000000-0000-4000-8000-000000000207/letter.txt');
    const bytes = readFileSync(join(dir, letter.path));
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    assert.equal(letter.digest, sha256(bytes));
    assert.ok(sameText(pdfText(bytes), text), pdfText(bytes));
    assert.equal(readFileSync(join(dir, letter.textPath), 'utf8'), text);
    // The same text is not rendered again, so an uploaded file stays current.
    assert.equal((await renderLetter({ text, project: dir, folder: 'proof/00000000-0000-4000-8000-000000000207/' })).digest, letter.digest);
    assert.deepEqual(readdirSync(tempRoot), [], 'the throwaway profile is removed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a long letter reads back across pages', { skip: noEdge }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tapjob-test-'));
  try {
    const text = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} about the work.`).join('\n\n');
    const letter = await renderLetter({ text, project: dir, folder: 'proof/a/' });
    assert.ok(sameText(pdfText(readFileSync(join(dir, letter.path))), text));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing browser or unreadable output leaves no letter behind', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tapjob-test-'));
  try {
    await assert.rejects(renderLetter({ text: 'Hello', project: dir, folder: 'proof/a/', edge: join(dir, 'missing.exe') }));
    assert.equal(existsSync(join(dir, 'proof/a/letter.pdf')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.throws(() => pdfText(Buffer.from('not a pdf')), /PDF/);
});

test('text comparison ignores wrapping and nothing else', () => {
  assert.ok(sameText('Dear\nteam', 'Dear  team'));
  assert.equal(sameText('Dear team', 'Dear team!'), false);
  assert.equal(sameText('12/23 about:blank Dear team', 'Dear team'), false);
});

test('a linked proof folder is never written or removed through', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tapjob-test-'));
  const id = '00000000-0000-4000-8000-000000000207';
  try {
    for (const linked of ['proof', join('proof', id)]) {
      const project = mkdtempSync(join(dir, 'project-'));
      const outside = mkdtempSync(join(dir, 'outside-'));
      const real = linked === 'proof' ? join(outside, id) : outside;
      mkdirSync(real, { recursive: true });
      for (const name of ['letter.txt', 'letter.pdf']) writeFileSync(join(real, name), 'outside');
      mkdirSync(join(project, linked, '..'), { recursive: true });
      symlinkSync(outside, join(project, linked), 'junction');
      await assert.rejects(renderLetter({ text: 'Dear team', project, folder: `proof/${id}/` }), /link/, linked);
      assert.deepEqual(readdirSync(real).sort(), ['letter.pdf', 'letter.txt']);
      for (const name of ['letter.txt', 'letter.pdf']) assert.equal(readFileSync(join(real, name), 'utf8'), 'outside');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
