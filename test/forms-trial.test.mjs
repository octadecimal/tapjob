// How a trial of a real form is run and written down, on made-up pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findChromium, openBrowser } from '../practice/forms/browser.mjs';
import { newDesk, openDesk, queueJobs } from '../practice/forms/desk.mjs';
import { createForms } from '../practice/forms/forms.mjs';
import { USUAL, usualAnswers } from '../practice/forms/person.mjs';
import { count, joined, runTrial, sheetOf, trialStep } from '../practice/forms/trial.mjs';
import { drawnParts } from './layouts.mjs';

const program = findChromium();
const skip = (!program || process.platform !== 'win32') && 'needs Windows and a plain Chromium';
const cv = { key: 'cv', label: 'Résumé', type: 'file', required: true, visible: true, files: [], beside: ['Attach'] };
const reading = (...fields) => ({ lists: 'read', url: 'https://jobs.example.test/1', fields, shows: ['Attach', ...fields.flatMap((f) => (f.beside ?? []).slice(1))], unreadable: [], captcha: false });
const notes = { applicationId: 'a', form: { allSectionsChecked: true }, fields: { cv: { meaning: 'resume' }, city: 'city' } };

test('no upload of a browser that is cut off is ever said to be taken', () => {
  for (const said of [{ uploads: { cv: { state: 'taken', says: 'resume.pdf' } } }, { uploads: { cv: {} } }, { uploads: { gone: { state: 'taken' } } }, { fields: { cv: { meaning: 'resume', upload: { state: 'taken', says: 'resume.pdf' } } } }, { add: [{ key: 'card', type: 'file', upload: { state: 'taken' } }] }]) {
    assert.throws(() => joined(reading(cv), { ...notes, ...said }), /nothing leaves/, JSON.stringify(said));
  }
  for (const state of ['refused', 'working', 'unclear']) assert.deepEqual(joined(reading(cv), { ...notes, uploads: { cv: { state, says: 'x', pageSays: 'resume.pdf' } } }).fields[0].upload, { state, says: 'x' });
  assert.throws(() => joined(reading(cv), { ...notes, form: {} }), /every section/);
  // A form whose lists could not be opened was not read whole, whatever was said.
  assert.equal(joined({ ...reading(cv), lists: 'It threw' }, notes).allSectionsChecked, false);
  assert.deepEqual(joined(reading({ key: 'city' }), notes).fields, [{ key: 'city', meaning: 'city', about: 'applicant' }]);
});

test('a trial stops for whoever looks at the page, waits without counting a round, and keeps what was judged', async () => {
  const asked = { question: 'Which shift?', choices: ['Day', 'Night'], field: 'question.shift', value: '' };
  const answers = [
    { status: 'fill', reasons: [], report: [], actions: [{ op: 'set', key: 'city', value: 'Exampleville' }], asked: [asked, { ...asked, value: 'Day' }] },
    { status: 'fill', reasons: [], report: [], actions: [{ op: 'upload', key: 'cv', path: 'resume.pdf' }] },
    { status: 'refused', reasons: ['Look at the page'], report: [], actions: [] },
    { status: 'wait', reasons: [], report: [], actions: [] },
    { status: 'parked', reasons: ['The page does not show the file it was given'], report: [], actions: [] },
  ];
  const [rounds, waits] = [[], []];
  let filled = 0;
  const city = { key: 'city', label: 'City', type: 'text', required: true, visible: true, value: '' };
  const trap = { key: 'trap', label: 'Website', type: 'text', required: false, visible: false, waits: 'trap' };
  const phone = { key: 'phone', label: 'Phone', type: 'tel', visible: true, code: '+1', dial: true };
  const forms = {
    read: async () => reading(city, trap, phone, filled < 2 ? cv : { ...cv, beside: ['resume.pdf', 'Failed'] }, ...(filled < 2 ? [] : [{ key: 'last', label: 'Last employer', type: 'text', visible: true }])),
    fill: async () => { filled += 1; return { done: [] }; }, shot: async ({ name }) => ({ path: name }),
  };
  const step = async (path, input) => { assert.equal(input.mode, 'away'); rounds.push(input.round); return structuredClone(answers.shift()); };
  const go = (saved, more) => runTrial({ forms, step, notes: { ...notes, ...more }, name: 'one', saved, pause: async () => { waits.push(1); } });
  const first = await go();
  assert.match(first.needs, /became of the file on: cv/);
  const second = await go(first);
  assert.equal(second.needs, 'Look at the page');
  const uploads = { cv: { state: 'refused', says: 'Failed', pageSays: 'resume.pdf' } };
  const run = await go(second, { uploads });
  assert.equal(run.ended, 'parked');
  assert.deepEqual([[...rounds], waits.length], [[1, 2, 3, 3, 3], 1]);
  answers.push({ status: 'parked', reasons: ['Something else'], report: [], actions: [] });
  const later = await go(run, { uploads });
  assert.equal(rounds.at(-1), 1, 'prepared again from the start');
  assert.deepEqual(sheetOf(later).stops.map(({ reason }) => reason), ['The page does not show the file it was given', 'Something else']);
  assert.deepEqual(run.shots.slice(0, 4).map(({ when }) => when), ['empty', 'before-file', 'with-file', 'end']);

  const sheet = sheetOf(run, { ...notes, uploads, system: 'One' });
  assert.deepEqual(sheet.first, {
    uploads: [{ key: 'cv', label: 'Résumé', before: ['Attach'], after: ['resume.pdf', 'Failed'], said: 'refused', pageSays: 'resume.pdf' }], newLines: ['Failed'],
    hidden: [{ key: 'trap', label: 'Website', required: false, why: 'trap' }], phones: [{ key: 'phone', code: '+1', dial: true, codeKey: null }], afterFile: 1,
  });
  assert.deepEqual(sheet.fields.map(({ key, since }) => [key, since]), [['city', 'start'], ['trap', 'start'], ['phone', 'start'], ['cv', 'start'], ['last', 'file']]);
  assert.deepEqual(sheet.questions, [{ question: 'Which shift?', choices: ['Day', 'Night'], field: 'question.shift', needless: null }]);
  assert.deepEqual(sheet.stops, [{ reason: 'The page does not show the file it was given', afterFile: true, right: null }]);
  assert.deepEqual(sheet.outcome, { status: 'parked', readyBeforeFile: true, right: null });
  assert.equal(count([sheet]).toJudge, 8);

  for (const one of sheet.fields) one.seen = 'same';
  sheet.fields[0].seen = { required: false, value: 'Town' };
  sheet.fields[1].seen = { hidden: '' };
  sheet.missed.push('A box for night shifts');
  sheet.questions[0].needless = true;
  sheet.stops[0].right = true;
  sheet.outcome.right = false;
  const again = sheetOf(run, notes, sheet);
  assert.deepEqual(count([again]), {
    forms: 1, fields: 5, missed: 1, differs: { label: 0, required: 1, kind: 0, choices: 0, value: 1 }, wronglyHidden: 1, questions: 1, needless: 1, stops: 0, wrongStops: 0, ready: 1, wronglyReady: 1, withMoreAfterFile: 1, toJudge: 0,
  });
});

test('the invented person has each usual answer once, in both shapes of Yes and No', () => {
  assert.equal(new Set(USUAL.map(([field]) => field)).size, USUAL.length);
  const rows = usualAnswers();
  assert.equal(new Set(rows.map(({ answerId }) => answerId)).size, rows.length);
  assert.deepEqual(rows.filter(({ scope }) => scope.field === 'question.adult').map(({ choices }) => choices), [[], ['Yes', 'No']]);
});

test('a made-up form goes from the cut to its sheet with the real skill, and nothing leaves', { skip, timeout: 300000 }, async () => {
  const { WIDGETS, STAR, FULL, search, opens, yesNo } = drawnParts();
  const input = (id, label, type = 'text') => `<p><label for="${id}">${label} ${STAR}</label> <input id="${id}" name="${id}" type="${type}"></p>`;
  const page = `<h1>Helper</h1>${WIDGETS}<form method="post" action="/sent">${input('first', 'First name')}${input('mail', 'Email', 'email')}${input('phone', 'Phone', 'tel')}
    ${search('home', 'Country', ['Canada', 'United States'], FULL)}${opens('auth', `Are you authorized to work in the United States? ${STAR}`, ['Yes', 'No'])}${yesNo('adult', 'Are you at least 18?')}
    ${opens('shift', `Which shift do you like? ${STAR}`, ['Day', 'Night'])}<p hidden>x</p>${input('cv', 'Résumé', 'file')}<p id="state"></p><div id="more"></div><button>Submit application</button></form>
    <script>document.getElementById('cv').addEventListener('change', async ({ target }) => { const say = document.getElementById('state'); say.textContent = 'Uploading'; await fetch('/up', { method: 'POST', body: target.files[0] }).then(() => { say.textContent = 'Done'; }, () => { say.textContent = 'Upload failed'; }); document.getElementById('more').innerHTML = '<label for="note">Anything else?</label><input id="note">'; });</script>`;
  const seen = [];
  const server = createServer((request, response) => { seen.push(`${request.method} ${request.url}`); response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(request.url === '/' ? page : ''); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const host = `127.0.0.1:${server.address().port}`;
  const base = mkdtempSync(join(tmpdir(), 'tapjob-trial-'));
  const forms = await createForms({ program, folder: join(base, 'forms'), between: 0, launch: (options) => openBrowser({ ...options, open: false, local: [host] }) });
  try {
    const desk = await newDesk(base);
    const [job] = queueJobs(desk, [{ employer: 'Example Co', title: 'Helper', url: `https://${host}/` }]);
    await forms.visit({ url: `http://${host}/` });
    const { lists } = await forms.cut();
    assert.equal(lists, 'read');
    // A list can also be opened by hand.
    await forms.read();
    assert.deepEqual((await forms.list({ key: 'shift' })).field.options, ['Day', 'Night']);
    await assert.rejects(forms.list({ key: 'nothing' }), /not a list/);
    const said = {
      applicationId: job.applicationId, posting: { url: job.url, title: 'Helper', mentionsResume: true }, form: { allSectionsChecked: true, url: job.url },
      facts: [['email', 'sample.testperson@example.test'], ['phone', '+1 202 555 0143'], ['location', 'Exampleville, Ohio, United States']].map(([meaning, value]) => ({ meaning, value, source: 'resume' })),
      fields: { first: 'firstName', mail: 'email', phone: 'phone', home: 'country', auth: 'workAuthorization', adult: 'question.adult', shift: 'question.shift', cv: 'resume', note: 'question.anything-else' },
    };
    mkdirSync(join(base, 'trial'));
    const write = () => writeFileSync(join(base, 'trial', 'made-up.json'), JSON.stringify(said));
    write();
    // It asks what nobody answered yet, and goes on once the person has.
    const sheetNow = () => JSON.parse(readFileSync(join(base, 'trial', 'made-up-sheet.json'), 'utf8'));
    assert.equal((await trialStep(base, forms, 'made-up')).ended, 'parked');
    assert.deepEqual(sheetNow().questions.map(({ question, choices }) => [question, choices]), [['Which shift do you like?', ['Day', 'Night']]]);
    const { drive, save } = openDesk(base);
    drive.edit('Answers', drive.records('Answers').find(({ value }) => !value)._row, 'value', 'Day');
    save();
    const first = await trialStep(base, forms, 'made-up');
    assert.match(first.needs, /became of the file on: cv/, JSON.stringify(first.steps.map(({ status, reasons, filled }) => [status, reasons, filled]), null, 1));
    said.uploads = { cv: { state: 'refused', says: 'Upload failed' } };
    write();
    const run = await trialStep(base, forms, 'made-up');
    assert.equal(run.ended, 'parked');
    assert.match(run.steps.at(-1).reasons.join(), /file was not taken: Upload failed/);
    const sheet = sheetNow();
    assert.deepEqual(Object.fromEntries(sheet.fields.map(({ key, read }) => [key, read.value])), { first: 'Sample', mail: 'sample.testperson@example.test', phone: '+1 202 555 0143', home: 'United States', auth: 'Yes', adult: 'Yes', shift: 'Day', cv: ['resume.pdf'], note: '' });
    assert.deepEqual([sheet.outcome.readyBeforeFile, sheet.first.afterFile, sheet.questions.length], [true, 1, 1]);
    assert.deepEqual(sheet.first.uploads[0].after, ['Résumé *', 'Upload failed', 'resume.pdf']);
    assert.ok(sheet.first.newLines.includes('Upload failed'));
    assert.deepEqual((await forms.end()).pressed, []);
    assert.deepEqual(seen.filter((one) => !one.startsWith('GET /')), []);
    assert.ok(!seen.includes('GET /up') && !seen.includes('GET /sent'));
  } finally {
    await forms.close().catch(() => {});
    await new Promise((done) => { server.close(done); server.closeAllConnections(); });
    await rm(base, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 });
  }
});
