import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fateOf, givenFiles, givenTo, lacksFate, saveGiven, withGiven, withLines } from '../skills/shared/lib/uploads.mjs';
import { ids, NOW } from '../skills/shared/fixtures/records.mjs';

const later = (seconds) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();
const file = (key, meaning, more = {}) => ({ key, label: key, type: 'file', meaning, visible: true, files: [], beside: [], ...more });
const said = (state, says = '') => ({ upload: { state, says } });
const upload = (key, digest = 'd'.repeat(64)) => ({ op: 'upload', key, path: `${key}.pdf`, digest });
const fields = [file('cv', 'resume', { beside: ['Resume', 'Upload'] }), file('note', 'coverLetter')];
const shows = ['Resume', 'Upload', 'Letter'];
const given = withGiven([], [upload('cv'), upload('note')], { fields, shows }, NOW);

test('what a form was given is kept in the proof folder, and a damaged record gives nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-uploads-'));
  const app = ids.app.H;
  try {
    assert.deepEqual(givenFiles(root, app), []);
    saveGiven(root, app, given);
    assert.deepEqual(givenFiles(root, app), given);
    assert.deepEqual(given.map((one) => [one.kind, one.key, one.before]), [['resume', 'cv', shows], ['letter', 'note', shows]]);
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
  // Two with the same label are told apart by their keys. While only one was given its
  // file, the other may be the same one, drawn again.
  const twins = [file('one', 'resume', { label: 'Attach' }), file('two', 'resume', { label: 'Attach' })];
  const both = withGiven([], [upload('one', 'a'), upload('two', 'b')], { fields: twins }, NOW);
  assert.deepEqual(twins.map((f) => givenTo(both, f, twins).key), ['one', 'two']);
  assert.deepEqual(twins.map((f) => givenTo(both.slice(0, 1), f, twins)?.key), ['one', 'one']);
});

const why = (cv, note = said('unclear'), page = shows, all = given) => lacksFate({ fields: [{ ...fields[0], ...cv }, { ...fields[1], ...note }], shows: page }, all, []);

test('what is said of a file must be on the page, wherever it stands, and new', () => {
  assert.match(why({}), /what became of the file for "cv"/);
  assert.match(why(said('done')), /"taken", "refused", "working" or "unclear"/);
  for (const state of ['refused', 'working', 'unclear']) assert.equal(why(said(state)), '', state);
  const taken = (lines, says) => why(said('taken', says), undefined, [...shows, ...lines]);
  for (const [lines, says] of [
    [['cv_7f2b.pdf · 12 KB'], 'CV_7f2b.pdf'], [['cv_7f2b.pdf', '12 KB'], 'cv_7f2b.pdf 12 KB'], [['cv_7f2b.pdf12 KB'], 'cv_7f2b.pdf 12 KB'], [['cv_7f…pdf'], 'cv_7f…pdf'],
    [['Resume', 'Resume uploaded'], 'Resume uploaded'], [['100% uploaded'], '100% uploaded'], [['Fichier ajouté'], 'Fichier ajouté'], [['Datei hochgeladen'], 'Datei hochgeladen'], [['cv.pdf'], 'cv.pdf'],
  ]) assert.equal(says.trim().length < 2 ? '' : taken(lines, says), '', says);
  for (const says of ['cv.pdf', 'Uploaded']) assert.match(taken([], says), /does not show ".*" for "cv", or did so before/);
  assert.match(taken([], 'Upload'), /did so before it got the file/);
  for (const says of ['', ' ', 'x', undefined]) assert.match(taken(['cv.pdf'], says), /Give in `says`/, says);
  // Neither a name nor a word for having arrived.
  for (const says of ['Remove', '14 KB', 'Replace file', 'Resume', 'PDF', 'Accepted: .pdf', 'Not uploaded', 'No file attached', '0 files added', 'Nicht hochgeladen']) assert.match(taken([says], says), /is no file name and does not say that the file/, says);
  // The name it was given with, without its ending or cut short.
  const own = [{ ...given[0], name: 'Sam_Example_2027.pdf' }];
  for (const says of ['Sam_Example_2027', 'Sam_Exam…', 'sam_exam...']) assert.equal(lacksFate({ fields: [{ ...fields[0], ...said('taken', says) }], shows: [...shows, says] }, own, []), '', says);
  // A form of several sections: a line that stands in each is one line.
  assert.equal(why(said('taken', 'a.pdf'), undefined, [shows, ['Letter', 'a.pdf']]), '');
  assert.match(why(said('taken', 'uploaded'), said('taken', 'uploaded'), [[...shows, 'Uploaded'], ['Uploaded']]), /cannot stand for two files/);
  // A reading without the lines of the page still has what stands beside each upload.
  const bare = (says) => lacksFate({ fields: [{ ...fields[0], beside: ['Resume', 'cv_1.pdf'], ...said('taken', says) }] }, given.slice(0, 1), []);
  assert.equal(bare('cv_1.pdf'), '');
  assert.match(bare('cv_2.pdf'), /`shows` of the form is missing/);
  // Nothing is to be said of an upload that got no file.
  assert.equal(lacksFate({ fields, shows }, [], []), '');
  assert.match(lacksFate({ fields: [{ ...fields[0], files: [{ digest: 'mine' }] }], shows }, [], ['mine']), /what became/);
});

test('words away from the upload must speak of a file, and what was read in it never counts', () => {
  const says = (line, beside, quote = line) => why({ ...said('taken', quote), beside }, undefined, [...shows, line]);
  for (const line of ['Draft saved', 'Changes saved', 'Saved ✓', 'Profile saved', 'Step 1 complete', 'Done', 'Added', 'Success', 'Gespeichert', 'Enregistré']) {
    assert.match(says(line), /does not stand beside the upload for "cv"/, line);
    assert.equal(says(line, ['Resume', 'Upload', line]), '', `${line}, beside`);
  }
  for (const line of ['Uploaded', 'File attached', 'File received', 'Your file was received', 'Received your document', 'Upload complete', 'Resume added', 'Datei hinzugefügt', 'Fichier ajouté', 'Archivo recibido', 'Bestand toegevoegd']) assert.equal(says(line), '', line);
  for (const line of ['Autofill complete', 'Resume parsed successfully', 'Parsing complete', 'Resume uploaded and parsed', 'Details imported from your file: done', 'resume.pdf parsed']) for (const beside of [undefined, ['Resume', 'Upload', line]]) assert.match(says(line, beside), /about what the page read in a file/, line);
  assert.match(says('Resume parsed successfully', undefined, 'successfully'), /about what the page read/);
  for (const [line, quote] of [['No file attached', 'file attached'], ['Your file was not uploaded', 'uploaded'], ['Uploaded file rejected', 'Uploaded file rejected'], ['Files must be uploaded as PDF', 'uploaded']]) assert.match(says(line, undefined, quote), /does not say that the file/, line);
});

test('a line about the other kind of file counts for that kind alone', () => {
  const both = (lines, one, other) => why(said('taken', one), said('taken', other), [...shows, ...lines]);
  assert.match(both(['Cover letter uploaded', 'File uploaded'], 'Cover letter uploaded', 'File uploaded'), /is about the other file. Give the words for "cv"/);
  assert.match(both(['Cover letter uploaded', 'File uploaded'], 'uploaded', 'Cover letter uploaded'), /^$/, 'the words of the line that is left');
  assert.match(both(['Cover letter uploaded'], 'uploaded', 'Cover letter uploaded'), /about the other file/);
  assert.match(both(['CV uploaded'], 'CV uploaded', 'CV uploaded'), /about the other file. Give the words for "note"/);
  assert.equal(both(['CV uploaded', 'Letter uploaded'], 'CV uploaded', 'Letter uploaded'), '');
  assert.match(why(said('taken', 'CL_9.pdf'), undefined, [...shows, 'Cover letter: CL_9.pdf']), /about the other file/);
  // Both words, or the name the file really has.
  assert.equal(why(said('taken', 'Resume and letter uploaded'), undefined, [...shows, 'Resume and letter uploaded']), '');
  assert.equal(lacksFate({ fields: [{ ...fields[0], ...said('taken', 'letter_2027.pdf') }], shows: [...shows, 'letter_2027.pdf'] }, [{ ...given[0], name: 'letter_2027.pdf' }], []), '');
});

test('no line and no name counts for two files', () => {
  const both = (lines, one, other, more = {}) => why({ ...said('taken', one), ...more.cv }, { ...said('taken', other), ...more.note }, [...shows, ...lines]);
  const SHARED = /cannot stand for two files|is about the other file/;
  assert.equal(both(['CV_11.pdf', 'CL_22.pdf'], 'CV_11.pdf', 'CL_22.pdf'), '');
  assert.equal(both(['Uploaded', 'CV_11.pdf', 'Uploaded', 'CL_22.pdf'], 'Uploaded CV_11.pdf', 'Uploaded CL_22.pdf'), '');
  assert.equal(both(['CV uploaded', 'Letter uploaded'], 'CV uploaded', 'Letter uploaded'), '');
  assert.equal(both(['File uploaded', 'File uploaded'], 'File uploaded', 'File uploaded'), '');
  assert.match(both(['CV_11.pdf'], 'CV_11.pdf', 'CV_11.pdf'), SHARED);
  assert.match(both(['CV_11.pdf and CL_22.pdf'], 'CV_11.pdf', 'CL_22.pdf'), SHARED);
  assert.match(both(['File uploaded'], 'File uploaded', 'File uploaded'), SHARED);
  // One name in other words, on another line, or that of the other file.
  assert.match(both(['Uploaded', 'CoverLetter_99.pdf'], 'Uploaded CoverLetter_99.pdf', 'CoverLetter_99.pdf'), SHARED);
  assert.match(both(['CoverLetter_99.pdf', 'Your files: CoverLetter_99.pdf'], 'CoverLetter_99.pdf', 'Your files: CoverLetter_99.pdf'), SHARED);
  assert.match(both(['cv.pdf', 'note.pdf', 'Added'], 'note.pdf', 'cv.pdf'), SHARED);
  // A word that may be about the other one.
  assert.match(both(['Uploaded', 'CoverLetter_99.pdf'], 'Uploaded', 'CoverLetter_99.pdf'), /"Uploaded" does not say which file arrived/);
  assert.equal(both(['Uploaded', 'CoverLetter_99.pdf'], 'Uploaded', 'CoverLetter_99.pdf', { cv: { beside: ['Resume', 'Upload', 'Uploaded'] } }), '');
  // Two of one name, each in its own part.
  assert.match(both(['document.pdf', 'document.pdf'], 'document.pdf', 'document.pdf'), SHARED);
  assert.equal(both(['document.pdf', 'document.pdf'], 'document.pdf', 'document.pdf', { cv: { beside: ['document.pdf'] }, note: { beside: ['document.pdf'] } }), '');
});

test('a file whose upload is gone or hidden is asked about, with the field to give', () => {
  const only = given.slice(0, 1);
  const lacks = (all, more = {}) => lacksFate({ fields: all, shows: [...shows, 'cv.pdf'], ...more }, only, []);
  assert.match(lacks([file('name', 'fullName', { type: 'text' })]), /"cv", which got its file, does not show any more.*add this field: \{"key":"cv","label":"cv","type":"file","meaning":"resume","visible":true,"files":\[\]\} with its `upload`/);
  assert.match(lacks([{ ...fields[0], visible: false }]), /give the field "cv" "meaning": "resume", "visible": true with its/);
  assert.equal(lacks([{ ...fields[0], beside: undefined, ...said('taken', 'cv.pdf') }]), '');
  assert.equal(lacks([file('user', undefined, { type: 'text' })], { signIn: true }), '');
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

test('a new line that names a file and says that it failed stands against it, and any other that may is asked about once', () => {
  const all = [{ ...fields[0], ...said('taken', 'cv.pdf') }, { ...fields[1], ...said('taken', 'note.pdf') }];
  // What becomes of each, with these lines on the page besides.
  const read = (lines, those, more, failed) => {
    const form = { fields: all.map((one, at) => ({ ...one, ...more[at], ...(failed !== undefined && { upload: { ...one.upload, lines: lines.map((line) => ({ line, failed })) } }) })), shows: [...shows, 'cv.pdf', 'note.pdf', ...lines] };
    return { fates: form.fields.map((f, i) => fateOf(f, those[i], later(60), form, those).state).join(), asks: lacksFate(form, those, []) };
  };
  const fates = (lines, those = given, more = [], failed = undefined) => read(lines, those, more, failed).fates;
  // Whoever looks is asked, and what they say decides.
  const asked = (line, whom, those = given, more = []) => {
    const open = read([line], those, more);
    assert.match(open.asks, /upload\.lines/, line);
    assert.ok(open.asks.includes(JSON.stringify([line])), line);
    assert.deepEqual([open.fates, fates([line], those, more, true), fates([line], those, more, false)], [whom.replaceAll('refused', 'unclear'), whom, NONE], line);
    assert.equal(read([line], those, more, false).asks, '', line);
  };
  const [NONE, CV, NOTE, BOTH] = ['taken,taken', 'refused,taken', 'taken,refused', 'refused,refused'];
  assert.equal(fates([]), NONE);
  // The file it names.
  for (const line of ['cv.pdf failed to upload', 'Failed to upload CV.PDF', 'cv.pdf: upload error', 'An error occurred when uploading cv.pdf', 'cv.pdf is too large', 'cv.pdf could not be uploaded', 'cv.pdf rejected', 'Upload of cv.pdf was cancelled', 'cv.pdf: unsupported file type', 'cv.pdf is corrupted', 'cv.pdf is empty', 'Virus found in cv.pdf', 'cv.pdf was blocked', 'Access denied: cv.pdf', 'cv.pdf ist besch\u00e4digt']) assert.equal(fates([line]), CV, line);
  assert.equal(fates(['Error', 'note.pdf failed to upload']), 'unclear,refused');
  assert.equal(fates(['cv.pdf and note.pdf failed to upload']), BOTH);
  // One that names no file, by its kind, or the one it stands beside.
  asked('Cover letter failed to upload', NOTE);
  asked('Your resume was not accepted', CV);
  // Every file of that round when it names none, or one that nobody gave.
  for (const line of ['Upload failed', 'Upload failed. Please try again.', 'File upload unsuccessful', 'Your file couldn’t be uploaded', "We can't accept this file", 'This file type is not supported', 'Invalid file type', 'This document exceeds what we take', 'Unable to upload the file', 'Something went wrong with your file', 'x_71.pdf failed to upload',
    'Datei konnte nicht hochgeladen werden', 'Hochladen fehlgeschlagen', 'Échec du téléchargement', 'Le fichier n’a pas pu être téléversé', 'No se pudo subir el archivo', 'Archivo rechazado', 'Uploaden mislukt', 'Bestand niet geaccepteerd', 'Upload fehlgeschlagen, bitte noch einmal versuchen', 'Échec du téléchargement, essayez encore', '10 MB upload failed', '0 KB, upload failed', '2 files failed to upload',
    // What nobody thought of, and what only looks so.
    'Unsupported file type.', 'Unsupported file format', 'The file is corrupted', 'This PDF is empty', 'Unreadable document', 'Error', 'Something went wrong', '0 KB', 'Virus found', 'File too big', 'Format non pris en charge', 'Please review your uploaded resume or letter for errors.', 'You do not need to upload a portfolio.', 'Please do not upload password-protected files.', 'Your uploaded file is not saved until you submit.', 'Upload failed. Retrying\u2026']) asked(line, BOTH);
  // Each on a line of its own, beside its upload, of whatever kind.
  asked('Upload failed', NOTE, given, [{}, { beside: ['Letter', 'Upload failed'] }]);
  const other = { fields: [...all, file('work', undefined, { beside: ['Portfolio', 'Do not upload links'] })], shows: [...shows, 'cv.pdf', 'note.pdf', 'Portfolio', 'Do not upload links'] };
  assert.deepEqual([lacksFate(other, given, []), fateOf(all[0], given[0], later(60), other, given).state], ['', 'taken']);
  // A question of the form with its choices is not asked about, if it was there before.
  const step = { fields: [...all, { key: 'q', type: 'select', label: 'Are you not a veteran?', options: ['I do not say'] }], shows: [...shows, 'cv.pdf', 'note.pdf', 'Are you not a veteran?', 'I do not say'] };
  const [first] = withGiven([], [{ op: 'upload', key: 'cv', path: 'x/cv.pdf', digest: 'd' }], { ...step, shows }, given[0].at);
  assert.equal(lacksFate({ ...step, fields: [step.fields[0], step.fields[2]] }, [first], []), '');
  assert.match(lacksFate(step, given, []), /Are you not a veteran\?.*I do not say/);
  // A title or words that came with the failure are no question of the form.
  for (const over of [{ section: 'Upload failed' }, { before: 'Upload failed' }]) assert.match(lacksFate({ fields: [...all, { key: 'q', type: 'text', label: 'Team', ...over }], shows: [...shows, 'cv.pdf', 'note.pdf', 'Upload failed'] }, given, []), /Upload failed/);
  assert.equal(read(['No', 'Yes'], given, []).asks, '', 'a choice alone');
  // One round after the other: a new line is about the last.
  const rounds = [given[0], { ...given[1], at: later(20), before: [...shows, 'cv.pdf'] }];
  asked('Upload failed', NOTE, rounds);
  asked('Upload failed', CV, [given[0], { ...rounds[1], before: [...shows, 'cv.pdf', 'Upload failed'] }]);
  // It stood there before.
  assert.equal(fates(['Upload failed'], given.map((one) => ({ ...one, before: [...shows, 'Upload failed'] }))), NONE);
  // What was said once counts for that line from then on.
  const once = (failed) => withLines(given.slice(0, 1), { fields: [{ ...all[0], upload: { ...all[0].upload, lines: [{ line: 'upload  FAILED', failed }, { line: 'Never there', failed: true }] } }], shows: [...shows, 'cv.pdf', 'Upload failed'] });
  assert.deepEqual(once(false)[0].lines, { 'Upload failed': false });
  const then = { fields: [all[0]], shows: [...shows, 'cv.pdf', 'Upload failed'] };
  assert.deepEqual([lacksFate(then, once(false), []), fateOf(all[0], once(false)[0], later(60), then, once(false)).state, fateOf(all[0], once(true)[0], later(60), then, once(true)).state], ['', 'taken', 'refused']);
  assert.equal(withLines(given, { fields: all, shows }), given);
  // Said to be no failure although it names the file, it is one.
  for (const line of ['cv.pdf failed to upload', 'cv.pdf: unsupported file type']) assert.equal(fates([line], given, [], false), CV, line);
  // The name itself may have such a word.
  const odd = [{ ...given[0], name: 'failed-projects-cv.pdf' }];
  const names = { fields: [{ ...all[0], ...said('taken', 'failed-projects-cv.pdf') }], shows: [...shows, 'failed-projects-cv.pdf Remove'] };
  assert.notEqual(fateOf(names.fields[0], odd[0], later(60), names, odd).state, 'refused');
  for (const line of ['cv.pdf uploaded', 'Uploaded']) assert.equal(fates([line]), NONE, line);
  for (const line of ['cv.pdf uploaded. Could not parse resume.', 'cv.pdf: no upload errors']) assert.notEqual(fates([line]).split(',')[0], 'refused', line);
  for (const line of ['Draft could not be saved', 'Your email is invalid', 'No upload errors', 'No files failed', 'Uploaded without error', 'If the upload fails, write to us', 'Upload failed?', 'Files over 5 MB will fail to upload', 'Resume uploaded, but autofill failed', 'cv.pdf uploaded. Could not parse resume.', "Couldn't auto-read resume.", 'We were unable to read your resume to fill in the form', 'Cover letter not uploaded yet', 'Files must not exceed 5 MB', 'cv.pdf uploaded', 'Failed to load the map', 'Fichier ajouté sans erreur', '0 files failed', 'Noch nicht hochgeladen', 'We do not accept unsolicited resumes from agencies', 'We cannot accept files over 5 MB']) assert.ok(!fates([line]).includes('refused') && fates([line], given, [], false) === NONE, line);
  // It says why, and counts also while the file is said to be on its way or nothing is said.
  assert.deepEqual(fateOf({ ...fields[0], ...said('working') }, given[0], later(5), { fields, shows: [...shows, 'cv.pdf failed to upload'] }, given), { state: 'refused', why: 'cv.pdf failed to upload' });
  // One that showed for a moment only, unless the site goes on by itself.
  assert.equal(fates([], given, [{ passed: ['cv.pdf failed to upload'] }]), CV);
  assert.equal(fates([], given, [{ passed: ['cv.pdf', 'Upload failed. Retrying…'] }]), 'unclear,taken');
  // Nothing was given here.
  assert.equal(fateOf(all[0], undefined, NOW, { fields: all, shows: [...shows, 'Upload failed'] }, []).state, 'taken');
});
