import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fateOf, givenFiles, givenTo, lacksFate, saveGiven, withGiven } from '../skills/shared/lib/uploads.mjs';
import { ids, NOW } from '../skills/shared/fixtures/records.mjs';

const later = (seconds) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const file = (key, meaning, more = {}) => ({ key, label: key, type: 'file', meaning, visible: true, files: [], beside: [], ...more });
const said = (state, says = '') => ({ upload: { state, says } });
const upload = (key, digest = 'd'.repeat(64)) => ({ op: 'upload', key, path: `${key}.pdf`, digest });
const fields = [file('cv', 'resume', { beside: ['Resume', 'Upload'] }), file('note', 'coverLetter', { nearby: ['Letter'] })];
const given = withGiven([], [upload('cv'), upload('note')], fields, NOW);

test('what a form was given is kept in the proof folder, and a damaged record gives nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-uploads-'));
  const app = ids.app.H;
  try {
    assert.deepEqual(givenFiles(root, app), []);
    saveGiven(root, app, given);
    assert.deepEqual(givenFiles(root, app), given);
    assert.deepEqual(given.map((one) => [one.kind, one.key, one.before]), [['resume', 'cv', ['Resume', 'Upload']], ['letter', 'note', ['Letter']]]);
    const path = join(root, 'proof', app, 'uploads.json');
    for (const bad of ['', '{', '[]', JSON.stringify({ applicationId: ids.app.F, given }), JSON.stringify({ applicationId: app, given: [{ kind: 'resume' }] }), JSON.stringify({ applicationId: app })]) {
      writeFileSync(path, bad);
      assert.equal(givenFiles(root, app), null, bad);
    }
    rmSync(path);
    mkdirSync(path);
    assert.equal(givenFiles(root, app), null, 'a folder');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an upload is known again by its key, its label or its kind, and never by that of another', () => {
  const [cv, note] = given;
  assert.equal(givenTo(given, fields[0], fields), cv);
  assert.equal(givenTo(given, fields[1], fields), note);
  // The page made its controls anew.
  const moved = file('x7', 'resume', { label: 'CV' });
  assert.equal(givenTo(given, moved, [moved, fields[1]]), cv);
  assert.equal(givenTo(given, file('x8', 'resume', { label: 'cv' }), fields), cv);
  // A second upload of that kind, beside the one that got the file.
  const second = file('again', 'resume', { label: 'Another résumé' });
  assert.equal(givenTo(given, second, [...fields, second]), undefined);
  assert.equal(givenTo([], fields[0], fields), undefined);
});

test('what is said of a file must stand beside it, be new, and count for one file', () => {
  const why = (cv, note = said('unclear')) => lacksFate([{ ...fields[0], ...cv }, { ...fields[1], ...note }], given, []);
  assert.match(why({}), /what became of the file for "cv"/);
  assert.match(why(said('done')), /"taken", "refused", "working" or "unclear"/);
  for (const state of ['refused', 'working', 'unclear']) assert.equal(why(said(state)), '', state);
  const shows = (beside, says, more) => why({ beside, ...said('taken', says), ...more });
  assert.equal(shows(['Resume', 'Upload', 'cv_7f2b.pdf · 12 KB'], 'CV_7f2b.pdf'), '');
  assert.match(shows(['Resume', 'Upload'], 'cv.pdf'), /does not show "cv\.pdf" beside "cv"/);
  assert.match(shows(['Resume', 'Upload'], 'Resume'), /did so before it got the file/);
  assert.equal(shows(['Resume', 'Resume'], 'Resume'), '', 'a second line with the same words is new');
  for (const says of ['', ' ', 'x', undefined]) assert.match(shows(['cv.pdf'], says), /Give in `says`/, says);
  // Both in one part, with what is there in `nearby`.
  const both = (nearby, one, other) => why({ beside: [], nearby, ...said('taken', one) }, { nearby, ...said('taken', other) });
  assert.equal(both(['CV_11.pdf', 'CL_22.pdf'], 'CV_11.pdf', 'CL_22.pdf'), '');
  assert.match(both(['CV_11.pdf'], 'CV_11.pdf', 'CV_11.pdf'), /cannot stand for two files/);
  assert.match(both(['cv.pdf and letter.pdf'], 'cv.pdf', 'letter.pdf'), /cannot stand for two files/);
  assert.equal(both(['document.pdf', 'document.pdf'], 'document.pdf', 'document.pdf'), '');
  // Nothing is to be said of an upload that got no file.
  assert.equal(lacksFate(fields, [], []), '');
  assert.match(lacksFate([{ ...fields[0], files: [{ digest: 'mine' }] }], [], ['mine']), /what became/);
});

test('a file is there only when whoever looks says so and nothing on the page speaks against it', () => {
  const [record] = given;
  const fate = (more, seconds = 60) => fateOf({ ...fields[0], ...more }, record, later(seconds)).state;
  const taken = said('taken', 'cv.pdf');
  assert.equal(fate(taken), 'taken');
  assert.equal(fate({ ...taken, invalid: 'Too large' }), 'refused');
  assert.equal(fate({ ...taken, complaint: 'Too large' }), 'refused');
  assert.equal(fate({ ...taken, working: true }), 'working');
  assert.equal(fate({ ...taken, working: true }, 181), 'unclear');
  assert.equal(fate(said('working'), 180), 'working');
  assert.equal(fate(said('working'), 181), 'unclear');
  assert.equal(fate(said('refused', 'No')), 'refused');
  assert.equal(fate({ ...said('refused'), working: true }), 'refused');
  // Nothing shows yet, for a moment.
  assert.deepEqual([fate(said('unclear'), 5), fate(said('unclear'), 31)], ['working', 'unclear']);
  assert.equal(fateOf({ ...fields[0], ...said('working') }, undefined, NOW).state, 'unclear');
});
