// A list that does not say to a script what is chosen in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lacksShown, optionShown, withShown } from '../skills/shared/lib/shown.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';
import { checkPage } from '../skills/tapjob-apply/submit/lib/page.mjs';
import { FORM, pageOf } from '../skills/tapjob-apply/submit/practice/world.mjs';

const list = (over) => ({ key: 'zone', label: 'Time zone', type: 'select', required: true, visible: true, about: 'applicant', meaning: 'question.zone', value: '', options: ['Pacific Time (PT)', 'Eastern Time (ET)'], near: ['Eastern Time (ET)'], chose: 1, ...over });

test('what a list shows counts when it is new beside it and names one option', () => {
  const veteran = { options: ['I am a veteran', 'I am not a veteran', 'I do not wish to answer'] };
  for (const [over, expected] of [
    [{ shown: 'Eastern Time (ET)' }, 'Eastern Time (ET)'],
    [{ shown: 'eastern time' }, 'Eastern Time (ET)'],
    [{ shown: 'Eastern Time (ET)', near: ['Chosen: Eastern Time (ET)'] }, 'Eastern Time (ET)'],
    [{ shown: '' }, null],
    [{ shown: 'Pacific Time (PT)' }, null], // not on the page
    [{ shown: 'Time', near: ['Time'] }, null], // both
    [{ shown: 'Eastern Time (ET)', near: ['Pacific Time (PT), not Eastern Time (ET)'] }, null],
    [{ shown: 'Central', near: ['Central'] }, null], // not offered
    [{ shown: 'East', near: ['Eastern Time (ET)'] }, null],
    [{ ...veteran, shown: 'veteran', near: ['I am not a veteran'] }, null],
    [{ ...veteran, shown: 'I am not a veteran', near: ['I am not a veteran'] }, 'I am not a veteran'],
    [{ options: undefined, shown: 'Eastern Time (ET)' }, null],
  ]) assert.equal(optionShown(list(over)), expected, JSON.stringify(over));
  assert.deepEqual(lacksShown([list(), list({ shown: '' }), list({ near: undefined }), list({ value: 'Pacific Time (PT)' }), list({ visible: false })]).length, 1);
  assert.deepEqual(withShown([list({ shown: 'Eastern Time' }), list({ shown: '' })]).map((f) => f.value), ['Eastern Time (ET)', '']);
});

test('before sending, such a list must be said again to show what was prepared', () => {
  const valid = JSON.parse(readFileSync(new URL('../skills/shared/fixtures/manifest.valid.json', import.meta.url), 'utf8'));
  const manifest = { ...valid, fields: [...valid.fields, { name: 'Time zone', digest: sha256('Eastern Time (ET)'), about: 'applicant' }] };
  const page = (over) => ({ ...pageOf(valid), fields: [...FORM, list(over)] });
  assert.deepEqual(checkPage(page({ shown: 'Eastern Time (ET)' }), manifest, { given: [] }), { ok: true });
  assert.match(checkPage(page(), manifest, { given: [] }).reason, /say in `shown` what these lists show now.*"Time zone"/);
  // Then the check is run again, and nothing is given up.
  assert.deepEqual(checkPage(page(), manifest, { given: [] }).missing, ['page.fields']);
  for (const over of [{ shown: '' }, { shown: 'Pacific Time (PT)', near: ['Pacific Time (PT)'] }]) assert.equal(checkPage(page(over), manifest, { given: [] }).ok, false);
});
