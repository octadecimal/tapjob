// The script a worker runs, installed beside shared, against practice services.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { records, resumeDigest, ids, NOW } from '../skills/shared/fixtures/records.mjs';
import { acquireLocalLock, localLockState, releaseLocalLock } from '../skills/shared/lib/local-lock.mjs';
import { findEdge } from '../skills/tapjob-apply/prepare/letter.mjs';
import { validateManifest } from '../skills/shared/lib/manifest.mjs';
import { TABS } from '../skills/shared/lib/schema.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { parseTable } from '../skills/shared/lib/table.mjs';
import { groupQuestions } from '../skills/tapjob-apply/prepare/prepare.mjs';

const skills = fileURLToPath(new URL('../skills/', import.meta.url));
const app = ids.app.H;
const URL_H = 'https://jobs.example.test/H';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-cli-'));
  for (const name of ['shared', 'tapjob-apply']) cpSync(join(skills, name), join(root, '.agents', 'skills', name), { recursive: true });
  const project = join(root, 'data');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  // As setup writes it: the full path of the file the person chose, outside the project.
  const resume = join(root, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  // This run's per-Sheet lock, under a home folder of its own.
  const locks = { root: join(root, '.tapjob', 'locks') };
  const owner = { deviceId: ids.device, runId: ids.run };
  acquireLocalLock(ids.sheet, owner, locks);
  writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify({
    bindingVersion: 1, profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true, resumeFile: resume,
  }));
  const all = records();
  Object.assign(all.Applications.find((a) => a.applicationId === app), { state: 'queued', answerIds: [] });
  all.Profile.push({ key: 'lock', value: JSON.stringify({ device: ids.device, run: ids.run, epoch: 1, start: NOW, heartbeat: NOW }), scope: '', source: '', updatedAt: NOW });
  const services = createPracticeServices(all);
  const run = async (over = {}) => {
    const input = {
      project, ...(await readSnapshot(services)), accounts: await services.mail.accounts(), file: await services.sheet.fileMetadata(),
      applicationId: app, runId: ids.run, round: 1, now: NOW, jurisdiction: 'US', channel: 'web', posting: { url: URL_H, title: 'Example Role' },
      facts: [{ meaning: 'fullName', value: 'Sam Example', source: 'resume' }],
      form: { url: URL_H, captcha: false, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false, fields: [{ key: 'name', label: 'Full name', type: 'text', meaning: 'fullName', about: 'applicant', required: true, visible: true, value: '' }] },
      ...over,
    };
    const child = spawnSync(process.execPath, [join(root, '.agents', 'skills', 'tapjob-apply', 'prepare', 'cli.mjs')], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, USERPROFILE: root, HOME: root } });
    assert.ok(child.stdout, child.stderr);
    return { exit: child.status, ...JSON.parse(child.stdout) };
  };
  // What the worker does with the answer: append, then update cells.
  const write = async (result) => {
    if (result.rows?.length) await services.sheet.appendRecords('Answers', parseTable('Answers', [Object.keys(TABS.Answers.columns), ...result.rows]).records);
    await services.sheet.updateCells(result.update);
  };
  const manifestPath = join(project, 'proof', app, 'manifest.json');
  const bind = (resumeFile) => {
    const path = join(project, '.tapjob', 'binding.json');
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), resumeFile }));
  };
  return { root, project, services, run, write, manifestPath, resume, locks, owner, bind };
}

test('the script saves answers, fills and then writes a manifest that validates against the Sheet', async () => {
  const { root, services, run, write, manifestPath, resume } = setup();
  try {
    const first = await run();
    assert.equal(first.status, 'fill', first.reasons?.join());
    assert.equal(existsSync(manifestPath), false);
    await write(first);
    const second = await run({ round: 2, form: { url: URL_H, captcha: false, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false, fields: [{ key: 'name', label: 'Full name', type: 'text', meaning: 'fullName', about: 'applicant', required: true, visible: true, value: 'Sam Example' }] } });
    assert.equal(second.status, 'prepared', second.reasons?.join());
    await write(second);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal('manifest' in second, false, 'it is in its file, and not printed again');
    const store = loadStore(await readSnapshot(services));
    assert.equal(store.applications.find((a) => a.applicationId === app).state, 'prepared');
    assert.deepEqual(validateManifest(manifest, { store, now: NOW, fileDigests: { [resume]: resumeDigest } }), { ok: true, errors: [] });
    assert.deepEqual([services.log.sends, services.log.mailReads], [[], []]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('nothing is decided or written without the writer, the Sheet, the lock and the real file', async () => {
  const { root, project, run, manifestPath, resume } = setup();
  try {
    const refusals = [
      { runId: ids.otherRun },
      { accounts: ['other@example.test'] },
      { file: { id: ids.sheet, owner: 'person@example.test', sharedWith: ['x@example.test'], trashed: false } },
      { applicationId: '../../escape' },
      { round: 0 },
    ];
    for (const over of refusals) {
      const result = await run(over);
      assert.deepEqual([result.status, result.exit, result.rows, result.update], ['refused', 2, [], []], JSON.stringify(over));
    }
    mkdirSync(join(project, 'proof', app), { recursive: true });
    writeFileSync(manifestPath, '{}');
    writeFileSync(resume, 'edited');
    const changed = await run();
    assert.equal(changed.status, 'parked');
    assert.equal(existsSync(manifestPath), false, 'a manifest from an earlier try is removed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('waiting questions are grouped with their choices and every employer they hold up', () => {
  const all = records();
  const row = all.Applications.find((a) => a.applicationId === ids.app.D);
  row.answerIds = [ids.answerStart];
  const tabs = Object.fromEntries(Object.entries(all).map(([tab, list]) => [tab, list]));
  const store = {
    answers: tabs.Answers, applications: tabs.Applications, jobs: tabs.Jobs,
  };
  assert.deepEqual(groupQuestions(store), [{
    answerId: ids.answerStart, question: 'When can you start?', choices: [], employers: ['Employer C', 'Employer D'], jobIds: [ids.job.C, ids.job.D],
  }]);
});

const proofFiles = (project) => Object.fromEntries(['manifest.json', 'email.json', 'letter.txt', 'letter.pdf']
  .filter((n) => existsSync(join(project, 'proof', app, n))).map((n) => [n, readFileSync(join(project, 'proof', app, n), 'utf8')]));
function seed(project) {
  mkdirSync(join(project, 'proof', app), { recursive: true });
  for (const name of ['manifest.json', 'email.json', 'letter.txt', 'letter.pdf']) writeFileSync(join(project, 'proof', app, name), `kept ${name}`);
}
const letterForm = { url: URL_H, captcha: false, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false, fields: [{ key: 'letter', label: 'Cover letter', type: 'file', accept: '.pdf', meaning: 'coverLetter', required: true, visible: true, files: [] }] };

test('1: without this run’s lock on this machine nothing is written, deleted or returned', async () => {
  const { root, project, run, locks, owner } = setup();
  try {
    seed(project);
    const before = proofFiles(project);
    releaseLocalLock(ids.sheet, owner, locks);
    for (const holder of [null, { ...owner, runId: ids.otherRun }]) {
      if (holder) acquireLocalLock(ids.sheet, holder, locks);
      const result = await run({ form: letterForm, letterText: 'Dear team' });
      assert.deepEqual([result.status, result.rows, result.update, result.actions], ['refused', [], [], []]);
      assert.deepEqual(proofFiles(project), before);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('2: refusals and rejected drafts leave proof alone and render nothing', async () => {
  const { root, project, run, services } = setup();
  try {
    seed(project);
    const before = proofFiles(project);
    for (const over of [{ posting: { url: URL_H, title: 'Example Role' }, applicationId: ids.app.A }, { form: letterForm, letterText: 'Dear [Name],' }, { form: letterForm }]) {
      const result = await run(over);
      assert.ok(['refused', 'letter'].includes(result.status), result.status);
      // A new preparation that goes ahead ends the old one. Letters stay.
      if (result.status === 'letter') for (const name of ['manifest.json', 'email.json']) delete before[name];
      assert.deepEqual(proofFiles(project), before, result.status);
    }
    const [row] = (await services.sheet.readRows('Profile', 1, 100)).values.map((r, i) => [i, r]).filter(([, r]) => r[0] === 'permission/coverLetter');
    await services.sheet.updateCells([{ tab: 'Profile', row: row[0] + 1, column: 1, value: row[1][1].replace('"enabled":true', '"enabled":false') }]);
    const denied = await run({ form: letterForm, letterText: 'Dear team' });
    assert.equal(denied.status, 'parked');
    assert.equal(proofFiles(project)['letter.pdf'], 'kept letter.pdf');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('2: an accepted draft is rendered and offered for upload', { skip: findEdge() ? false : 'Microsoft Edge is not installed' }, async () => {
  const { root, project, run } = setup();
  try {
    const result = await run({ form: letterForm, letterText: 'Dear team,\n\nSynthetic letter.' });
    assert.equal(result.status, 'fill', result.reasons?.join());
    assert.equal(result.actions[0].path, `proof/${app}/letter.pdf`);
    assert.match(proofFiles(project)['letter.pdf'], /^%PDF-/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('3: the résumé is the full path setup saved, and only an existing regular file', async () => {
  const { root, project, run, resume, bind } = setup();
  try {
    assert.equal((await run()).status, 'fill');
    for (const bad of ['resume.pdf', root, join(root, 'gone.pdf'), '']) {
      bind(bad);
      assert.equal((await run()).status, 'refused', bad);
    }
    bind(resume);
    const upload = await run({ form: { url: URL_H, captcha: false, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false, fields: [{ key: 'cv', label: 'Résumé', type: 'file', accept: '.pdf', meaning: 'resume', required: true, visible: true, files: [] }] } });
    assert.equal(upload.actions[0].path, resume);
    assert.equal(existsSync(join(project, 'resume.pdf')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('10: a linked proof folder is refused before anything is written or removed', async () => {
  const { root, project, run } = setup();
  try {
    for (const linked of ['proof', join('proof', app)]) {
      const outside = mkdtempSync(join(root, 'outside-'));
      mkdirSync(join(outside, app), { recursive: true });
      for (const dir of [outside, join(outside, app)]) writeFileSync(join(dir, 'manifest.json'), 'outside');
      rmSync(join(project, 'proof'), { recursive: true, force: true });
      mkdirSync(join(project, linked, '..'), { recursive: true });
      symlinkSync(outside, join(project, linked), 'junction');
      const result = await run({ form: letterForm, letterText: 'Dear team' });
      assert.equal(result.status, 'refused', linked);
      assert.deepEqual(readdirSync(outside).sort(), [app, 'manifest.json'].sort());
      assert.equal(readFileSync(join(outside, 'manifest.json'), 'utf8'), 'outside');
      assert.deepEqual(readdirSync(join(outside, app)), ['manifest.json']);
      rmSync(join(project, linked), { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const nameField = { key: 'name', label: 'Full name', type: 'text', meaning: 'fullName', about: 'applicant', required: true, visible: true, value: 'Sam Example' };
const formOf = (...fields) => ({ url: URL_H, captcha: false, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false, fields });

test('a résumé upload that disappears after it was read is still demanded, also from a retry', async () => {
  const { root, project, services, run, write } = setup();
  const cv = { key: 'cv', label: 'Résumé', type: 'file', accept: '.pdf', meaning: 'resume', required: false, visible: true, files: [] };
  try {
    const first = await run({ form: formOf(nameField, cv) });
    assert.deepEqual([first.status, first.actions.map((a) => a.op)], ['fill', ['upload']]);
    await write(first);
    // The site swaps its upload control for a file name, and the count starts over.
    for (const round of [2, 1]) {
      // It may show only a card by then, so whoever looks at the page is asked once more.
      const missing = await run({ round, form: formOf(nameField) });
      assert.equal(missing.status, 'refused');
      assert.match(missing.reasons.join(), /"Résumé", which got its file, does not show any more.*add this field: \{"key":"cv","label":"Résumé","type":"file","meaning":"resume"/);
      const gone = await run({ round, now: new Date(Date.parse(NOW) + 60000).toISOString(), form: formOf(nameField, { ...cv, upload: { state: 'unclear', says: '' } }) });
      assert.equal(gone.status, 'parked', gone.reasons.join());
      assert.equal(existsSync(join(project, 'proof', app, 'manifest.json')), false);
    }
    // A retry of the same job, read in the same tab.
    const { _row, ...old } = loadStore(await readSnapshot(services)).applications.find((a) => a.applicationId === app);
    const next = ids.make(730);
    await services.sheet.updateCells([{ tab: 'Applications', row: _row, column: 7, value: 'aborted' }]);
    await services.sheet.appendRecords('Applications', [{ ...old, applicationId: next, answerIds: [], evidence: [{ at: NOW, kind: 'retryOf', applicationId: app, detail: 'synthetic' }] }]);
    assert.equal((await run({ applicationId: next, form: formOf(nameField) })).status, 'parked');
    // The card itself says it, in words that were not on the page before.
    const card = { ...cv, upload: { state: 'taken', says: 'resume.pdf' } };
    await services.sheet.updateCells([{ tab: 'Applications', row: _row, column: 7, value: 'queued' }]);
    assert.equal((await run({ form: { ...formOf(nameField, card), shows: ['Name', 'On file: resume.pdf'] } })).status, 'prepared');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a file is given to an upload once, whatever happens to the page, the run or the computer after that', async () => {
  const { root, project, run, write } = setup();
  const cv = { key: 'cv', label: 'Résumé', type: 'file', accept: '.pdf', meaning: 'resume', required: true, visible: true, files: [], beside: ['Résumé'] };
  const says = (state, words = '', more = {}) => formOf(nameField, { ...cv, ...more, upload: { state, says: words } });
  const later = new Date(Date.parse(NOW) + 60000).toISOString();
  const path = join(project, 'proof', app, 'uploads.json');
  const ops = (result) => [result.status, result.actions.map((a) => a.op)];
  try {
    // Nothing is noted by a run that gives nothing.
    const waiting = await run({ form: formOf({ ...nameField, value: '' }, cv) });
    assert.deepEqual([...ops(waiting), existsSync(path)], ['fill', ['set'], false]);
    const first = await run({ round: 2, form: formOf(nameField, cv) });
    assert.deepEqual(ops(first), ['fill', ['upload']]);
    // It is noted before the page has it: the run may end here.
    const noted = JSON.parse(readFileSync(path, 'utf8'));
    assert.deepEqual([noted.applicationId, noted.given.map((one) => [one.kind, one.key, one.digest])], [app, [['resume', 'cv', resumeDigest]]]);
    // A new page, with the count starting over, that shows nothing of it.
    for (const more of [{}, { key: 'cv2' }, { key: 'cv2', label: 'Upload your CV' }]) {
      assert.equal((await run({ now: later, form: formOf(nameField, { ...cv, ...more }) })).status, 'refused');
      const gone = await run({ now: later, form: says('unclear', '', more) });
      assert.deepEqual(ops(gone), ['parked', []]);
      assert.match(gone.reasons.join(), /does not show the file it was given.*upload it yourself/i);
    }
    const early = await run({ form: says('unclear') });
    await write(early);
    assert.deepEqual([...ops(early), (await run({ form: says('unclear') })).status], ['fill', [], 'wait']);
    assert.equal(JSON.stringify(JSON.parse(readFileSync(path, 'utf8'))), JSON.stringify(noted));
    assert.equal((await run({ now: later, form: says('taken', 'resume.pdf', { beside: ['Résumé', 'resume.pdf'] }) })).status, 'prepared');
    // Nobody knows any more what the form got.
    writeFileSync(path, '{');
    const damaged = await run({ now: later, form: formOf(nameField, cv) });
    assert.deepEqual(ops(damaged), ['parked', []]);
    assert.match(damaged.reasons.join(), /not known whether this form got its files/);
    assert.equal(readFileSync(path, 'utf8'), '{');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a form without a résumé upload leaves a manifest that says so', async () => {
  const { root, services, run, write, manifestPath } = setup();
  try {
    let result;
    for (let round = 1; round <= 2; round += 1) {
      result = await run({ round, form: formOf(nameField) });
      await write(result);
    }
    assert.equal(result.status, 'prepared', result.reasons.join());
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.resumeUpload, false);
    assert.equal(manifest.attachments[0].digest, resumeDigest);
    const files = Object.fromEntries(manifest.attachments.map((a) => [a.path, a.digest]));
    assert.deepEqual(validateManifest(manifest, { store: loadStore(await readSnapshot(services)), now: NOW, fileDigests: files }).errors, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const cvField = { key: 'cv', label: 'Résumé', type: 'file', accept: '.pdf', meaning: 'resume', required: false, visible: true, files: [] };
const anyFile = { key: 'extra', label: 'Attachment', type: 'file', accept: '.pdf', required: false, visible: true, files: [] };
const portfolioFile = { ...anyFile, meaning: 'question.portfolio' };
const markerOf = (project, id = app) => join(project, 'proof', id, 'resume-upload.json');

test('a new preparation ends the old manifest first, whatever happens next', async () => {
  const letter = letterForm.fields[0];
  const cases = {
    'a letter is asked for': { form: formOf(nameField, cvField, letter) },
    'it parks': { form: { ...formOf(nameField), signIn: true } },
    'it fills': { form: formOf({ ...nameField, value: '' }) },
    'nothing about the form can be read': { form: { ...formOf(), allSectionsChecked: false, unreadable: ['the form'], completeForm: false } },
    'the page is another one': { form: { ...formOf(nameField), url: 'https://jobs.example.test/other' } },
    // Refused calls change nothing.
    ...Object.fromEntries(['url', 'fields', 'allSectionsChecked', 'unreadable', 'captcha', 'completeForm', 'mentionsResume'].map((name) => [`form.${name} is missing`, { form: { ...formOf(nameField), [name]: undefined }, keeps: `\`form.${name}\`` }])),
    'the form is missing': { form: null, keeps: '`form`' },
    'the email is missing': { channel: 'email', form: undefined, keeps: '`email`' },
    'the email says too little': { channel: 'email', form: undefined, email: { keywords: [] }, keeps: '`email.requestedByPosting`, `email.recipients`' },
    'no channel is given': { channel: undefined, keeps: '`channel`' },
    'no posting is given': { posting: {}, keeps: true },
    'the account changed': { accounts: ['other@example.test'], keeps: true },
    'another run asks': { runId: ids.otherRun, keeps: true },
    'no round is given': { round: 0, keeps: true },
  };
  for (const [name, { keeps = false, ...over }] of Object.entries(cases)) {
    const { root, project, run, write, manifestPath } = setup();
    try {
      for (let round = 1; round <= 2; round += 1) await write(await run({ round, form: formOf(nameField) }));
      assert.equal(JSON.parse(readFileSync(manifestPath, 'utf8')).resumeUpload, false, name);
      const emailPath = join(project, 'proof', app, 'email.json');
      writeFileSync(emailPath, '{}');
      const before = readFileSync(manifestPath, 'utf8');
      const result = await run(over);
      const kept = Boolean(keeps);
      assert.equal(result.status === 'refused', kept, `${name}: ${result.status}`);
      if (typeof keeps === 'string') assert.ok(result.reasons[0].includes(keeps), `${name}: ${result.reasons}`);
      assert.deepEqual([existsSync(manifestPath), existsSync(emailPath)], [kept, kept], name);
      if (keeps) assert.equal(readFileSync(manifestPath, 'utf8'), before, name);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('the manifest of an attempt already made is never removed by preparing again', async () => {
  const { root, project, run, services } = setup();
  try {
    seed(project);
    const before = proofFiles(project);
    mkdirSync(join(project, 'proof', app, 'claim'));
    const claimed = await run();
    assert.deepEqual([claimed.status, proofFiles(project)], ['refused', before]);
    rmSync(join(project, 'proof', app, 'claim'), { recursive: true });
    const { _row } = loadStore(await readSnapshot(services)).applications.find((a) => a.applicationId === app);
    await services.sheet.updateCells([{ tab: 'Applications', row: _row, column: 7, value: 'failed' }]);
    assert.equal((await run()).status, 'refused');
    assert.deepEqual(proofFiles(project), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an upload of unknown use that disappears is still demanded, until a reading of it says what it is for', async () => {
  const cases = [
    ['gone', [[anyFile], []], false],
    ['identified while it is there', [[anyFile], [portfolioFile], []], true],
    ['identified, then unknown again', [[anyFile], [portfolioFile], [anyFile], []], false],
    ['another control was identified', [[anyFile], [{ ...portfolioFile, key: 'other' }], []], false],
    ['the same key under another label', [[anyFile], [{ ...portfolioFile, label: 'Portfolio' }], []], false],
    ['identified, but its name says résumé', [[{ ...anyFile, label: 'CV' }], [{ ...portfolioFile, label: 'CV' }], []], false],
    ['one of two identified', [[anyFile, { ...anyFile, key: 'more' }], [portfolioFile, { ...anyFile, key: 'more' }], []], false],
    ['the résumé upload is never settled', [[cvField], [{ ...cvField, meaning: 'question.other', label: 'Document' }], []], false, true],
  ];
  for (const [name, readings, ok, given] of cases) {
    const { root, run, write, manifestPath } = setup();
    try {
      let result;
      for (const files of [...readings, readings.at(-1)]) {
        result = await run({ form: formOf(nameField, ...files) });
        await write(result);
      }
      assert.equal(result.status, ok ? 'prepared' : given ? 'refused' : 'parked', `${name}: ${result.reasons.join()}`);
      if (ok) assert.equal(JSON.parse(readFileSync(manifestPath, 'utf8')).resumeUpload, false, name);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('a damaged, older or linked record of the form’s uploads counts as a résumé upload', async () => {
  const damage = {
    empty: (path) => writeFileSync(path, ''),
    'cut short': (path) => writeFileSync(path, '{"at":"2026-12-2'),
    'an older one': (path) => writeFileSync(path, JSON.stringify({ at: NOW })),
    'the wrong shape': (path) => writeFileSync(path, JSON.stringify({ at: NOW, certain: false, unclear: 'none' })),
    'a folder': (path) => mkdirSync(path),
  };
  for (const [name, spoil] of Object.entries(damage)) {
    const { root, project, run, write } = setup();
    try {
      mkdirSync(join(project, 'proof', app), { recursive: true });
      spoil(markerOf(project));
      let result;
      for (let round = 1; round <= 2; round += 1) {
        result = await run({ round, form: formOf(nameField) });
        await write(result);
      }
      assert.notEqual(result.status, 'prepared', name);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('no marker is written through a link', { skip: process.platform !== 'win32' }, async () => {
  for (const name of ['resume-upload.json', 'resume-upload.json.tmp', 'both-shown.json', 'both-shown.json.tmp']) {
    const { root, project, run } = setup();
    try {
      mkdirSync(join(root, 'outside'));
      mkdirSync(join(project, 'proof', app), { recursive: true });
      symlinkSync(join(root, 'outside'), join(project, 'proof', app, name), 'junction');
      const result = await run({ form: formOf(nameField, cvField) });
      assert.deepEqual([result.status, result.reasons], ['refused', ['The proof folder is a link to somewhere else.']], name);
      assert.deepEqual(readdirSync(join(root, 'outside')), [], name);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('a form with a part that could not be read is not prepared', async () => {
  for (const unreadable of [['a frame from forms.example.test'], 'none']) {
    const { root, run, write, manifestPath } = setup();
    try {
      let result;
      for (let round = 1; round <= 2; round += 1) {
        result = await run({ round, form: { ...formOf({ ...nameField }), unreadable } });
        await write(result);
      }
      assert.equal(result.status, 'parked');
      assert.match(result.reasons.join(), /could not be read/);
      assert.equal(existsSync(manifestPath), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('a preparation that breaks off after it went ahead leaves no old manifest and keeps what it saw', async () => {
  const { root, project, run, write, manifestPath } = setup();
  try {
    for (let round = 1; round <= 2; round += 1) await write(await run({ round, form: formOf(nameField) }));
    assert.equal(existsSync(manifestPath), true);
    // The letter cannot be written, so the step stops halfway.
    mkdirSync(join(project, 'proof', app, 'letter.txt'));
    await run({ form: formOf(nameField, cvField, letterForm.fields[0]), letterText: 'Dear team,\n\nSynthetic letter.' });
    assert.equal(existsSync(manifestPath), false);
    assert.equal(JSON.parse(readFileSync(markerOf(project), 'utf8')).certain, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // The record of uploads cannot be written: the old manifest goes all the same.
  const other = setup();
  try {
    for (let round = 1; round <= 2; round += 1) await other.write(await other.run({ round, form: formOf(nameField) }));
    mkdirSync(markerOf(other.project));
    assert.notEqual((await other.run({ form: formOf(nameField, cvField) })).status, 'prepared');
    assert.equal(existsSync(other.manifestPath), false);
  } finally {
    rmSync(other.root, { recursive: true, force: true });
  }
});

test('the record of uploads of another application counts as a résumé upload', async () => {
  for (const applicationId of [ids.app.A, undefined]) {
    const { root, project, run, write } = setup();
    try {
      mkdirSync(join(project, 'proof', app), { recursive: true });
      writeFileSync(markerOf(project), JSON.stringify({ applicationId, at: NOW, certain: false, unclear: [], settled: [] }));
      let result;
      for (let round = 1; round <= 2; round += 1) {
        result = await run({ round, form: formOf(nameField) });
        await write(result);
      }
      assert.equal(result.status, 'parked', String(applicationId));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('a run that was quiet for too long prepares nothing, and a live one keeps its lock on this machine recent', async () => {
  const { root, run, write, manifestPath, locks } = setup();
  try {
    for (let round = 1; round <= 2; round += 1) await write(await run({ round, form: formOf(nameField) }));
    const before = readFileSync(manifestPath, 'utf8');
    const at = (minutes) => new Date(Date.parse(NOW) + minutes * 60000).toISOString();
    const quiet = await run({ round: 3, now: at(15), form: formOf(nameField) });
    assert.deepEqual([quiet.status, quiet.update, readFileSync(manifestPath, 'utf8')], ['refused', [], before]);
    assert.match(quiet.reasons[0], /quiet for too long/);
    assert.notEqual(localLockState(ids.sheet, { ...locks, now: at(15) }).minutes, 0, 'it does not look active again');
    assert.equal((await run({ round: 3, now: at(14), form: formOf(nameField) })).status, 'prepared');
    assert.equal(localLockState(ids.sheet, { ...locks, now: at(14) }).minutes, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('which saved answer was used is told once, at the end, and all of it is in a file', async () => {
  const { root, project, services, run, write } = setup();
  const reportFile = join(project, 'proof', app, 'report.txt');
  try {
    const answerId = ids.make(504);
    const adult = { answerId, question: 'Are you at least 18 years old?', choices: [], scope: { field: 'question.adult', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' }, value: 'Yes', source: 'person', ownWording: false, answeredAt: NOW };
    await services.sheet.appendRecords('Answers', [adult]);
    const posting = { url: URL_H, title: 'Example Role', mentionsResume: false };
    const field = { key: 'age', label: 'Are you 18 years of age or older?', type: 'select', options: ['Yes', 'No'], about: 'applicant', required: true, visible: true, value: '', sameAs: { answerId, option: 'Yes', only: true } };
    const first = await run({ posting, form: formOf(nameField, field) });
    await write(first);
    assert.deepEqual([first.status, first.report, first.reportFile, existsSync(reportFile)], ['fill', [], undefined, false], 'the next round says it');
    const other = await run({ posting, round: 2, form: formOf(nameField, { ...field, value: 'Yes' }) });
    await write(other);
    const last = other.status === 'prepared' ? other : await run({ posting, round: 3, form: formOf(nameField, { ...field, value: 'Yes' }) });
    assert.equal(last.status, 'prepared', last.reasons.join());
    assert.equal(last.reportFile, reportFile);
    assert.match(last.first, /each line of `report` to the person/);
    assert.equal(first.first, undefined);
    assert.ok(last.report.some((line) => line.includes(field.label) && line.includes('saved answer to "Are you at least 18')), last.report.join());
    const lines = readFileSync(reportFile, 'utf8').trimEnd().split('\n');
    assert.deepEqual(last.report.filter((line) => !lines.includes(line)), []);
    assert.equal(lines.length, last.report.length + (last.onlyInFile ?? 0), 'what is not printed is counted');
    // The same for the closing screen of the batch.
    const usedFile = join(project, 'proof', app, 'used.json');
    const used = JSON.parse(readFileSync(usedFile, 'utf8'));
    assert.deepEqual(used.find((one) => one.question === field.label), { question: field.label, answer: 'Yes', same: false });
    assert.equal(used.filter((one) => one.same).length, last.onlyInFile ?? 0);
    // The next preparation starts without it.
    await run({ posting, form: formOf(nameField, field) });
    assert.deepEqual([existsSync(reportFile), existsSync(usedFile)], [false, false]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
