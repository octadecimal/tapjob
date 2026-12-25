// From preparation's own output into one submission, through the installed
// scripts: one web form and one email. Submit and Send are fakes that count.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ids } from '../skills/shared/fixtures/records.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';
import { readSnapshot } from '../skills/shared/practice/services.mjs';
import { createWorld } from '../skills/tapjob-apply/submit/practice/world.mjs';

const app = ids.app.H;
const ACCOUNT = 'person@example.test';
const POSTING = { url: 'https://jobs.example.test/H', title: 'Example Role' };
const TO = 'hiring@employer-h.example.test';
const facts = [{ meaning: 'fullName', value: 'Sam Example', source: 'resume' }];
const script = (name) => fileURLToPath(new URL(`../skills/tapjob-apply/${name}`, import.meta.url));

async function inWorld(body) {
  const change = (r) => Object.assign(r.Applications.find((a) => a.applicationId === app), { state: 'queued', channel: '', destination: '', answerIds: [] });
  const world = createWorld({ change, start: new Date().toISOString() });
  const env = { ...process.env, USERPROFILE: world.base, HOME: world.base };
  const run = async (file, extra) => {
    const { tabs } = await readSnapshot(world.services);
    const input = { runId: world.runId, accounts: await world.services.mail.accounts(), file: await world.services.sheet.fileMetadata(), tabs, ...extra };
    const child = spawnSync(process.execPath, [script(file)], { input: JSON.stringify(input), encoding: 'utf8', env });
    assert.ok(child.stdout, child.stderr);
    return JSON.parse(child.stdout);
  };
  // Runs one step and saves its answer, as a worker does.
  const submit = async (step, extra) => {
    const result = await run('submit/scripts/submit.mjs', { step, root: world.root, ...extra });
    assert.equal(result.ok, true, `${step}: ${result.reason}`);
    await world.save(result);
    return result;
  };
  const prepare = async (extra) => {
    const result = await run('prepare/cli.mjs', { project: world.root, applicationId: app, jurisdiction: 'US', posting: POSTING, facts, ...extra });
    assert.ok(['fill', 'prepared'].includes(result.status), `${result.status}: ${result.reasons.join(' ')}`);
    for (const { tab, records } of result.append) await world.services.sheet.appendRecords(tab, records);
    await world.services.sheet.updateCells(result.update);
    return result;
  };
  try {
    world.runId = (await submit('start')).runId;
    await body({ world, prepare, submit, refused: (step, extra) => run('submit/scripts/submit.mjs', { step, root: world.root, ...extra }) });
  } finally {
    world.cleanup();
  }
}
const readJson = (world, name) => JSON.parse(readFileSync(join(world.root, 'proof', app, name), 'utf8'));

// Does what preparation asked for, on fields in the shape inspect.js returns.
function fill(world, fields, actions) {
  for (const { op, key, value, path } of actions) {
    const field = fields.find((f) => f.key === key);
    if (op === 'set') field.value = value;
    else if (op === 'clear') field.value = '';
    else if (op === 'check' || op === 'uncheck') field.checked = op === 'check';
    else if (op === 'upload') Object.assign(field, { files: [{ name: 'resume.pdf', digest: sha256(readFileSync(resolve(world.root, path))) }], beside: ['resume.pdf'], upload: { state: 'taken', says: 'resume.pdf' } });
    else assert.fail(`unknown action ${op}`);
  }
}

test('a web form that preparation filled is submitted once, as prepared', () => inWorld(async ({ world, prepare, submit, refused }) => {
  const field = (key, label, type, more) => ({ key, label, type, required: true, visible: true, submitsForm: false, about: 'applicant', ...more });
  const fields = [
    field('name', ' Full  name', 'text', { meaning: 'fullName', value: '' }),
    field('sign', 'Full name', 'text', { meaning: 'fullName', value: 'Autofilled' }),
    field('site', 'Portfolio', 'url', { meaning: 'portfolioLink', required: false, value: '' }),
    field('consent', 'I certify that this is accurate', 'checkbox', { meaning: 'standardConsent', checked: false }),
    field('news', 'Tell me about other things', 'checkbox', { meaning: 'otherConsent', required: false, checked: true }),
    field('notes', 'Anything else?', 'textarea', { required: false, value: 'Autofilled' }),
    field('cv', 'Résumé', 'file', { meaning: 'resume', accept: '.pdf', files: [] }),
    field('dob', 'Date of birth', 'text', { required: false, secret: true, value: '', hasValue: false }),
  ];
  const form = { url: 'https://jobs.example.test/H?utm_source=x', fields, captcha: false, guardTripped: 0, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false };
  let result;
  for (let round = 1; round <= 4 && result?.status !== 'prepared'; round += 1) {
    result = await prepare({ channel: 'web', form, round });
    fill(world, fields, result.actions);
  }
  assert.equal(result.status, 'prepared');

  const manifest = readJson(world, 'manifest.json');
  assert.deepEqual(manifest.fields.map((f) => f.name), ['Full name', 'Full name (2)', 'Portfolio', 'I certify that this is accurate', 'Tell me about other things', 'Anything else?']);
  const common = { manifest, transport: { name: 'browser', singleAction: true, automaticRetries: false } };
  await submit('begin', common);
  await submit('record', common);
  const edited = { ...form, fields: fields.map((f) => (f.key === 'name' ? { ...f, value: 'Someone Else' } : f)) };
  assert.equal((await refused('dispatch', { ...common, action: 'submit', page: edited })).ok, false);
  const granted = await submit('dispatch', { ...common, action: 'submit', page: form });
  assert.equal(granted.act, 'submit');
  world.submits += 1;
  await submit('finish', { applicationId: app, outcome: { kind: 'nativeSuccess', acknowledgement: 'We received your application.' } });
  await submit('close', { applicationId: app });

  assert.equal((await world.row(app)).state, 'submitted');
  assert.equal((await refused('begin', common)).ok, false);
  assert.equal(world.submits, 1);
}));

test('an equivalent demographic option is reported, accepted on the form, and nothing else is', () => inWorld(async ({ world, prepare, submit, refused }) => {
  await world.services.sheet.appendRecords('Answers', [{
    answerId: ids.make(880), question: 'Gender', choices: ['Man', 'Woman'], value: 'Man', source: 'person', ownWording: false, answeredAt: '2026-12-20T00:00:00Z',
    scope: { field: 'demographics.gender', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' },
  }]);
  const field = (key, label, type, more) => ({ key, label, type, required: true, visible: true, submitsForm: false, about: 'applicant', ...more });
  const fields = [
    field('name', 'Full name', 'text', { meaning: 'fullName', value: '' }), field('cv', 'Résumé', 'file', { meaning: 'resume', accept: '.pdf', files: [] }),
    field('gender', 'What is your gender?', 'select', { meaning: 'demographics.gender', options: ['Female', 'Male', 'Prefer not to say'], value: '' }),
  ];
  const form = { url: 'https://jobs.example.test/H', fields, captcha: false, guardTripped: 0, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false };
  let result;
  for (let round = 1; round <= 4 && result?.status !== 'prepared'; round += 1) {
    result = await prepare({ channel: 'web', form, round });
    fill(world, fields, result.actions);
  }
  assert.equal(result.status, 'prepared');
  assert.equal(fields[2].value, 'Male');
  assert.ok(result.report.includes('What is your gender?: chose "Male" for your saved answer "Man"'), result.report.join());
  const manifest = readJson(world, 'manifest.json');
  const common = { manifest, transport: { name: 'browser', singleAction: true, automaticRetries: false } };
  await submit('begin', common);
  await submit('record', common);
  for (const value of ['Man', 'Female', 'Prefer not to say', '']) {
    const page = { ...form, fields: fields.map((f) => (f.key === 'gender' ? { ...f, value } : f)) };
    assert.equal((await refused('dispatch', { ...common, action: 'submit', page })).ok, false, value);
  }
  assert.equal((await submit('dispatch', { ...common, action: 'submit', page: form })).act, 'submit');
}));

test('an email that preparation drafted is sent once, as prepared', () => inWorld(async ({ world, prepare, submit, refused }) => {
  // The check itself belongs to a separate, approved step. This one is invented.
  writeFileSync(join(world.root, '.tapjob', 'mail-check.json'), JSON.stringify({ checkVersion: 1, check: 'tapjob-skills/8b', result: 'passed', checkedAt: '2026-12-22T00:00:00Z', account: ACCOUNT, deviceId: ids.device, path: 'practice-mail' }));
  const email = { requestedByPosting: true, recipients: [TO], keywords: ['REQ-7'] };
  let result;
  for (let round = 1; round <= 3 && result?.status !== 'prepared'; round += 1) result = await prepare({ channel: 'email', email, noLetter: 'not needed here', round });
  assert.equal(result.status, 'prepared');

  const manifest = readJson(world, 'manifest.json');
  const { to, subject, body, attachments } = readJson(world, 'email.json');
  assert.match(subject, /REQ-7/);
  const message = { from: ACCOUNT, to: [to], cc: [], bcc: [], subject, body, attachments };
  const common = { manifest, transport: { name: 'practice-mail', singleAction: true, automaticRetries: false }, posting: { url: POSTING.url, asksForEmail: true, recipient: TO } };
  await submit('begin', common);
  await submit('record', common);
  assert.equal((await refused('dispatch', { ...common, action: 'send', message: { ...message, body: `${body} ` } })).ok, false);
  const granted = await submit('dispatch', { ...common, action: 'send', message });
  assert.equal(granted.act, 'send');
  await world.services.mail.send(message);
  await submit('finish', { applicationId: app, outcome: { kind: 'sentMessage', messageId: 'sent-1', from: ACCOUNT, to: [TO], sentAt: new Date().toISOString() } });
  await submit('close', { applicationId: app });

  assert.equal((await world.row(app)).state, 'emailed');
  assert.equal((await refused('begin', common)).ok, false);
  assert.equal(world.services.log.sends.length, 1);
}));
