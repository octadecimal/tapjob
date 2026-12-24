import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderScreen, external } from '../skills/shared/lib/render.mjs';

test('lays out header, list items, table, rule and next actions', () => {
  const screen = renderScreen({
    skill: 'Status', context: [], time: '14:30', items: ['✓✓ Confirmed · 1', '! Needs you · 2'],
    tables: [{ headers: ['What needs you', 'Jobs waiting'], rows: [['Sign in · Employer C', '1']] }],
    actions: ['Say “finish the rest”.', 'Say “find jobs”.'],
  });
  assert.equal(screen, [
    '**Tapjob · Status · 14:30**', '',
    '- ✓✓ Confirmed · 1', '- ! Needs you · 2', '',
    '| What needs you | Jobs waiting |', '| --- | --- |', '| Sign in · Employer C | 1 |', '',
    '---', '',
    '**What you can do next**', '',
    '- Say “finish the rest”.', '- Say “find jobs”.', '',
  ].join('\n'));
});

test('a screen always ends with one to four actions', () => {
  const base = { skill: 'Status', time: '14:30', items: ['x'] };
  assert.throws(() => renderScreen({ ...base, actions: [] }));
  assert.throws(() => renderScreen({ ...base, actions: ['a', 'b', 'c', 'd', 'e'] }));
});

test('text from outside cannot add lines, cells, links or formatting', () => {
  const hostile = 'A|B\n---\n[click](http://evil.example.test) <img> **x** www.evil.example.test';
  const shown = external(hostile);
  assert.doesNotMatch(shown, /\n|(?<!\\)[|[\]<>*]|:\/\/|(?<!\\)www\./);
  assert.equal(external('a'.repeat(500)).length <= 121, true);
});
