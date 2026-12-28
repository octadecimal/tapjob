import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planSetup, CAPABILITIES, CHECK_TAB } from '../skills/tapjob-setup/scripts/setup.mjs';
import { acquireLocalLock, localLockHolder, releaseLocalLock, takeOverLocalLock } from '../skills/shared/lib/local-lock.mjs';
import { ALL_TAB_NAMES, TABS, TAB_NAMES, tabsForVersion } from '../skills/shared/lib/schema.mjs';
import { formatHistoryRows } from '../skills/shared/lib/history-events.mjs';
import { encodeRecord } from '../skills/shared/lib/table.mjs';
import { applicationRecord, jobRecord, records, wholeTab, ids, NOW, snapshot, resumeDigest } from '../skills/shared/fixtures/records.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { searched } from '../skills/shared/practice/connector.mjs';
import { matchAnswer, checkPermission } from '../skills/shared/lib/answers.mjs';
import { resolveDemographic } from '../skills/shared/lib/demographics.mjs';
import { prepare } from '../skills/tapjob-apply/prepare/prepare.mjs';
import { external } from '../skills/shared/lib/render.mjs';
import { sha256 } from '../skills/shared/lib/digest.mjs';

// Everything here is synthetic: an invented person, a fake Drive and Sheet.
const MAILBOX = 'person@example.test';

const REPLIES = {
  1: ['Example Analyst', 'Example Coordinator'],
  2: ['Exampletown (on-site up to two days a week)', 'Remote'],
  3: { amount: 70000, currency: 'USD', period: 'year', basis: 'base' },
  4: { amount: 85000, currency: 'USD', period: 'year', basis: 'base' },
  5: { US: 'Yes', CA: 'No', GB: 'No' },
  6: { US: 'No', CA: 'Yes', GB: 'Yes' },
  7: { US: 'Citizen', CA: 'Not a citizen', GB: 'Not a citizen' },
  8: { startDate: 'Two weeks after an offer', relocate: 'No', excluded: ['Example Excluded Co'] },
  9: [{ kind: 'portfolio', url: 'https://portfolio.example.test', placements: ['portfolio field'] }],
  10: 'decline',
  11: { phone: '+1 555 0100', city: 'Springfield', state: 'Illinois', country: 'United States' },
};
const PERMISSIONS = {
  standardConsent: { enabled: true, jurisdictions: 'any', recipients: 'any' },
  emailVerification: { enabled: true, jurisdictions: 'any', recipients: 'any' },
  emailApplication: { enabled: false, jurisdictions: 'any', recipients: 'any' },
  coverLetter: { enabled: true, jurisdictions: 'any', recipients: 'any' },
};
const ALERTS = { linkedin: { outcome: 'verified', seenInList: true }, indeed: { outcome: 'skipped' } };
const FACTS = { stated: { name: 'Sam Example', recentRole: 'Example Analyst' }, provisional: { seniority: 'mid' } };

function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'tapjob-setup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  writeFileSync(join(project, '.tapjob', 'install.json'), JSON.stringify({
    revision: 'a'.repeat(40), entries: { shared: true, 'tapjob-setup': true, 'tapjob-find': true, 'tapjob-status': true },
  }));
  const resume = join(root, 'resume.pdf');
  writeFileSync(resume, 'synthetic resume bytes');
  const files = [];
  const writes = [];
  let now = Date.parse('2026-12-23T22:30:00Z');
  return {
    root, project, resume, files, writes, lockRoot: join(root, 'locks'),
    tick: (minutes = 1) => { now += minutes * 60000; },
    now: () => new Date(now).toISOString().replace(/\.\d+Z$/, 'Z'),
    addFile(title, over = {}) {
      const file = { id: `file-${files.length + 1}`, title, owner: MAILBOX, sharedWith: [], trashed: false, tabs: {}, ...over };
      files.push(file);
      return file;
    },
  };
}

const meta = ({ tabs, ...file }) => file;
const env = (w) => ({ lockRoot: w.lockRoot, now: w.now() });
const locks = (w) => ({ root: w.lockRoot, now: w.now() });
const bindingOf = (w) => {
  const path = join(w.project, '.tapjob', 'binding.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
};
const sheetOf = (w) => w.files.find((f) => f.id === bindingOf(w)?.sheetId);
const pages = (file) => Object.fromEntries(Object.entries(file.tabs).map(([tab, values]) => [tab, wholeTab(values.map((r) => [...r]))]));
const storeOf = (w) => loadStore({ tabs: pages(sheetOf(w)) });

// The app reads typed text, so a leading apostrophe keeps a value literal.
const typed = (w, value) => (w.interprets && typeof value === 'string' ? value.replace(/^'/, '') : value);

function perform(w, op) {
  if (op.op === 'createSheet') return w.addFile(op.title);
  const file = w.files.find((f) => f.id === op.sheetId);
  w.writes.push(op);
  if (op.op === 'addTab') file.tabs[op.tab] ??= [];
  if (op.op === 'writeHeader') file.tabs[op.tab][0] = [...op.header];
  if (op.op === 'appendRows') file.tabs[op.tab].push(...op.rows.map((r) => r.map((v) => typed(w, v))));
  if (op.op === 'updateCells') for (const c of op.cells) file.tabs[c.tab][c.row - 1][c.column] = typed(w, c.value);
  return file;
}

// Plays the agent: gathers what the planner asks for and performs its writes
// until it needs the person or stops. `crash` ends the run early.
function drive(w, person = {}, { runId, crash, limit = 60, override = {} } = {}) {
  let id = runId;
  const known = {};
  const { noSheetInDrive, ...told } = person;
  let looked = {};
  for (let i = 0; i < limit; i += 1) {
    const bound = sheetOf(w);
    const input = {
      project: w.project, runId: id, capabilities: [...CAPABILITIES], interpretsInput: false,
      accounts: { gmail: [MAILBOX], drive: [MAILBOX] }, name: 'Sam Example', resumeFile: w.resume, resumeName: basename(told.resumeFile ?? w.resume),
      facts: FACTS, timeZone: 'America/Los_Angeles', ...told, ...looked, ...known, ...override,
    };
    if (bound) Object.assign(input, { file: meta(bound), tabNames: Object.keys(bound.tabs), tabs: pages(bound) });
    const result = planSetup(input, env(w));
    id = result.runId;
    // They look in Drive only once asked to.
    if (result.ask === 'sheetMissing' && noSheetInDrive && !looked.noSheetInDrive) {
      looked = { noSheetInDrive };
      continue;
    }
    if (result.step === 'need') {
      if (result.need === 'found') known.found = searched(w.files, result.queries);
      else if (result.need === 'candidate') {
        const file = w.files.find((f) => f.id === result.sheetId);
        Object.assign(known, { file: meta(file), tabNames: Object.keys(file.tabs), tabs: pages(file) });
      } else if (result.need === 'sheet') {
        for (const key of ['file', 'tabNames', 'tabs']) delete known[key];
      } else return result;
      continue;
    }
    if (result.step !== 'do') return result;
    for (const [n, op] of result.ops.entries()) {
      if (crash?.(op, n)) return { ...result, step: 'crashed' };
      const file = perform(w, op);
      if (op.op === 'createSheet' && crash?.({ op: 'afterCreate' })) return { ...result, step: 'crashed' };
      assert.ok(file);
    }
    for (const key of ['file', 'tabNames', 'tabs']) delete known[key];
    delete known.found;
  }
  throw new Error('The planner did not settle.');
}

const answered = { answers: REPLIES, permissions: PERMISSIONS, alerts: ALERTS };
const complete = (w) => drive(w, answered);
const answerValue = (store, field, jurisdiction) => store.answers.find((a) => a.scope.field === field && a.scope.jurisdiction === jurisdiction)?.value;
const items = (screen) => screen.split('\n').filter((l) => l.startsWith('- '));
const actions = (screen) => items(screen.split('**What you can do next**')[1]);

test('setup follow-up questions carry full prompts and show just the next one', (t) => {
  const w = world(t);
  const first = drive(w, { resumeName: 'Sam Example.pdf' });
  assert.equal(first.ask, 'questions');
  assert.deepEqual(first.asks.map(({ number }) => number), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.match(first.screen, /Question 1 of 11/);
  assert.doesNotMatch(first.screen, /Question (2|11) of 11/);
  assert.ok(first.asks.find(({ number }) => number === 10).topics.includes('veteran'));
  assert.ok(first.asks.at(-1).question.includes(external(MAILBOX)));
  const next = drive(w, { answers: { 1: REPLIES[1], 2: REPLIES[2] } });
  assert.match(next.screen, /Question 3 of 11/);
  assert.deepEqual(next.asks[0].choices, ['No pay floor']);
  const permission = drive(w, { answers: REPLIES });
  assert.deepEqual(permission.asks[0].choices, ['Allow all as shown', 'Decide one at a time']);
  assert.match(permission.asks[0].question, /All countries and employers/);
  const one = drive(w, { permissionMode: 'oneAtATime' });
  assert.match(one.asks[0].question, /Standard consents/);
  assert.doesNotMatch(one.asks[0].question, /Email verification/);
  assert.equal(storeOf(w).profile['permission/standardConsent'], undefined);
  const second = drive(w, { permissionMode: 'oneAtATime', permissions: { standardConsent: PERMISSIONS.standardConsent } });
  assert.match(second.asks[0].question, /Email verification/);
  assert.equal(storeOf(w).profile['permission/emailVerification'], undefined);
  const alerts = drive(w, { permissions: PERMISSIONS });
  assert.deepEqual(alerts.asks[0].choices, ['Create them for me', 'I’ll do it myself', 'Skip alerts']);
});

test('setup follow-up saves and clears kinds of work without reopening setup', (t) => {
  const w = world(t);
  assert.equal(drive(w, { ...answered, resumeName: 'resume.pdf' }).step, 'done');
  for (const [skipKinds, expected] of [[['Door-to-door sales'], ['Door-to-door sales']], [null, ['Door-to-door sales']], [[], []]]) {
    assert.equal(drive(w, { answers: { 8: { skipKinds } } }).step, 'done');
    assert.deepEqual(storeOf(w).profile.search.skipKinds, expected);
  }
});

test('setup follow-up demographic words fill a form or ask when its options do not fit', (t) => {
  const w = world(t);
  const reply = { choice: 'ask', answers: { gender: 'Woman' } };
  const done = drive(w, { ...answered, resumeName: 'resume.pdf', answers: { ...REPLIES, 10: reply } });
  assert.equal(done.step, 'done');
  assert.doesNotMatch(done.screen, /Woman/);
  const form = (options) => {
    const r = records();
    Object.assign(r.Applications.find((row) => row.applicationId === ids.app.H), { state: 'queued', answerIds: [] });
    r.Answers.push(...storeOf(w).answers);
    const url = 'https://jobs.example.test/H';
    return prepare({
      store: loadStore(snapshot((rows) => Object.assign(rows, r))), applicationId: ids.app.H, now: NOW, accounts: [MAILBOX], jurisdiction: 'CA',
      channel: 'web', posting: { url, title: 'Example Role' }, facts: [], files: { resume: { path: 'resume.pdf', digest: resumeDigest } },
      form: { url, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false,
        fields: [{ key: 'gender', label: 'Gender', type: 'select', meaning: 'demographics.gender', about: 'applicant', required: true, visible: true, value: '', options }] },
    });
  };
  assert.ok(form(['Male', 'Female']).actions.some(({ op, value }) => op === 'set' && value === 'Female'));
  assert.match(JSON.stringify(form(['Cis woman', 'Trans woman']).save.answers), /demographics.gender/);
  assert.equal(drive(w, { answers: { 1: ['Other job'], 10: { choice: 'blank', answers: { unknown: 'Other' } } } }).step, 'blocked');
  assert.deepEqual(storeOf(w).profile.search.titles, REPLIES[1]);
  assert.equal(drive(w, { answers: { 10: 'decline' } }).step, 'done');
  assert.equal(answerValue(storeOf(w), 'demographics.gender', 'any'), 'Woman');
  const optional = { field: 'demographics.gender', question: 'Gender', choices: ['Cis woman', 'Trans woman', 'Prefer not to say'], jurisdiction: 'GB', employerKey: 'another-employer', required: false };
  assert.equal(resolveDemographic(storeOf(w).answers, optional).status, 'none');
  assert.equal(drive(w, { answers: { 10: { choice: 'ask', answers: { gender: null } } } }).step, 'done');
  assert.equal(answerValue(storeOf(w), 'demographics.gender', 'any'), '');
});

test('setup follow-up keeps a temporary attachment under its original name', (t) => {
  const w = world(t);
  const unnamed = drive(w, { resumeName: undefined });
  assert.equal(unnamed.ask, 'resumeName');
  assert.equal(w.files.length, 0);
  assert.equal(bindingOf(w), null);
  for (const resumeName of ['../outside.pdf', 'COM1.pdf', 'Sam.pdf ', 'Sam.docx', 'Sam:Example.pdf', 'Résumé 999-99-9999.pdf']) {
    assert.equal(drive(w, { resumeName }).step, 'blocked', resumeName);
  }
  const done = drive(w, { ...answered, resumeName: 'Sam Example.pdf' });
  assert.equal(done.step, 'done');
  const saved = bindingOf(w).resumeFile;
  assert.equal(saved, join(w.project, 'resume', storeOf(w).profile.resumeDigest.slice(0, 8), 'Sam Example.pdf'));
  assert.deepEqual(readFileSync(saved), readFileSync(w.resume));
  assert.match(done.screen, /Sam Example\.pdf/);
  assert.ok(done.screen.includes(external(join(w.project, 'resume'), 300)));
  const binding = join(w.project, '.tapjob', 'binding.json');
  writeFileSync(binding, JSON.stringify({ ...bindingOf(w), resumeFile: w.resume }));
  assert.match(drive(w).screen, /temporary folder/i);
  assert.equal(drive(w, { confirmResume: true, resumeName: 'Sam Example.pdf' }).step, 'done');
  assert.equal(bindingOf(w).resumeFile, saved);
});

test('attachment copy refuses a linked folder and an existing file with different bytes', (t) => {
  const linked = world(t);
  const elsewhere = join(linked.root, 'outside');
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, join(linked.project, 'resume'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.match(drive(linked, { resumeName: 'Sam.pdf' }).screen, /could not be copied/);
  assert.deepEqual(readdirSync(elsewhere), []);
  assert.equal(bindingOf(linked), null);

  const w = world(t);
  assert.equal(complete(w).step, 'done');
  const chosen = bindingOf(w).resumeFile;
  const occupied = join(chosen, '..', 'Sam.pdf');
  writeFileSync(occupied, 'different synthetic bytes');
  const result = drive(w, { confirmResume: true, resumeName: 'Sam.pdf', answers: { 1: ['Other job'] } });
  assert.match(result.screen, /could not be copied/);
  assert.equal(bindingOf(w).resumeFile, chosen);
  assert.deepEqual(storeOf(w).profile.search.titles, REPLIES[1]);
  assert.equal(readFileSync(occupied, 'utf8'), 'different synthetic bytes');
  assert.deepEqual(readdirSync(join(chosen, '..')).sort(), ['Sam.pdf', 'resume.pdf']);
});

test('a failed attachment replacement leaves neither lock held', (t) => {
  const w = world(t);
  complete(w);
  writeFileSync(join(bindingOf(w).resumeFile, '..', 'Taken.pdf'), 'different bytes');
  assert.equal(drive(w, { confirmResume: true, resumeName: 'Taken.pdf' }).step, 'blocked');
  assert.equal(storeOf(w).profile.lock, undefined);
  assert.deepEqual(localLocks(w), []);
  if (process.platform === 'win32') {
    assert.equal(drive(w, { confirmResume: true, resumeName: 'Resume.pdf' }).step, 'blocked');
    assert.equal(storeOf(w).profile.lock, undefined);
    assert.deepEqual(localLocks(w), []);
  }
});

test('a résumé replacement stopped before its Sheet write asks again, and only the label waits when the bytes are the same', (t) => {
  for (const changed of [false, true]) {
    const w = world(t);
    complete(w);
    const replacement = join(w.root, 'replacement.pdf');
    writeFileSync(replacement, changed ? 'new synthetic résumé bytes' : readFileSync(w.resume));
    const facts = changed ? { ...FACTS, stated: { ...FACTS.stated, recentRole: 'Example Lead' } } : FACTS;
    const stopped = drive(w, { confirmResume: true, resumeFile: replacement, facts }, {
      crash: (op) => op.op === 'updateCells' && op.cells.some((cell) => cell.value === 'replacement.pdf'),
    });
    assert.equal(stopped.step, 'crashed');
    assert.equal(basename(bindingOf(w).resumeFile), 'replacement.pdf');
    const plain = drive(w, {}, { runId: stopped.runId });
    if (changed) assert.equal(plain.ask, 'resumeChanged');
    else {
      assert.equal(plain.step, 'done');
      assert.match(plain.screen, /replacement\.pdf/);
    }
    assert.equal(storeOf(w).profile.resumeName, 'resume.pdf');
    assert.equal(drive(w, { confirmResume: true, resumeFile: replacement, facts }, { runId: stopped.runId }).step, 'done');
    const { profile } = storeOf(w);
    assert.equal(profile.resumeName, 'replacement.pdf');
    assert.equal(profile.resumeDigest, sha256(readFileSync(replacement)));
    assert.deepEqual(profile.facts.stated, facts.stated);
    assert.equal(profile.lock, undefined);
    assert.deepEqual(localLocks(w), []);
  }
});

test('a résumé confirmed on this machine never replaces a later one from another machine without asking', (t) => {
  const w = world(t);
  complete(w);
  const replacement = join(w.root, 'replacement.pdf');
  writeFileSync(replacement, 'new synthetic résumé bytes');
  assert.equal(drive(w, { confirmResume: true, resumeFile: replacement }).step, 'done');
  const set = (key, value) => { sheetOf(w).tabs.Profile.find((row) => row[0] === key)[1] = value; };
  set('writerEpoch', '3');
  set('resumeDigest', 'b'.repeat(64));
  set('resumeName', 'newer.pdf');
  writeFileSync(join(w.project, '.tapjob', 'binding.json'), JSON.stringify({ ...bindingOf(w), writerEpoch: 3 }));
  const writes = w.writes.length;
  assert.equal(drive(w).ask, 'resumeChanged');
  assert.equal(w.writes.length, writes);
});

test('attaching the same résumé again puts back a lost copy and refuses a changed one', (t) => {
  const w = world(t);
  complete(w);
  const { resumeFile } = bindingOf(w);
  const bytes = readFileSync(w.resume);
  rmSync(resumeFile);
  assert.equal(drive(w).step, 'blocked');
  assert.equal(drive(w, { confirmResume: true }).step, 'done');
  assert.deepEqual(readFileSync(resumeFile), bytes);
  writeFileSync(resumeFile, 'different bytes');
  assert.equal(drive(w, { confirmResume: true }).step, 'blocked');
  assert.equal(readFileSync(resumeFile, 'utf8'), 'different bytes');
  assert.equal(storeOf(w).profile.lock, undefined);
  assert.deepEqual(localLocks(w), []);
});

test('looking up a résumé with a different local name leaves the Sheet alone', (t) => {
  const w = world(t);
  complete(w);
  const path = join(w.project, '.tapjob', 'binding.json');
  writeFileSync(path, JSON.stringify({ ...bindingOf(w), resumeFile: w.resume }));
  sheetOf(w).tabs.Profile.find((row) => row[0] === 'resumeName')[1] = 'older-attachment.pdf';
  const writes = w.writes.length;
  assert.equal(drive(w).step, 'done');
  assert.equal(w.writes.length, writes);
  assert.equal(storeOf(w).profile.resumeName, 'older-attachment.pdf');
});

test('a case-only attachment collision through a project junction stops before locking', { skip: process.platform !== 'win32' }, (t) => {
  const w = world(t);
  complete(w);
  const junction = join(w.root, 'alias');
  symlinkSync(w.project, junction, 'junction');
  const writes = w.writes.length;
  const result = drive(w, { confirmResume: true, resumeName: 'Resume.pdf' }, { override: { project: junction }, limit: 12 });
  assert.equal(result.step, 'blocked');
  assert.match(result.screen, /could not be copied/);
  assert.equal(w.writes.length, writes);
  assert.equal(storeOf(w).profile.lock, undefined);
  assert.deepEqual(localLocks(w), []);
});

test('setup leaves form-saved free-text demographic rows byte-identical', (t) => {
  const w = world(t);
  complete(w);
  const field = 'demographics.gender';
  const need = { field, question: 'Gender', choices: ['Male', 'Female'], jurisdiction: 'CA', employerKey: 'one', required: true };
  const form = encodeRecord('Answers', {
    answerId: ids.make(678), question: 'Gender shown in your passport', choices: [], value: 'Man', source: 'person',
    ownWording: true, answeredAt: NOW, scope: { field, jurisdiction: 'any', recipient: 'any', reuse: 'reusable' },
  }, Object.keys(TABS.Answers.columns));
  const original = JSON.stringify(form);
  sheetOf(w).tabs.Answers.push(form);
  for (const value of ['Woman', null]) {
    assert.equal(drive(w, { answers: { 10: { choice: 'ask', answers: { gender: value } } } }).step, 'done');
    assert.equal(JSON.stringify(form), original);
    const saved = storeOf(w).answers;
    assert.equal(saved.find((a) => a.scope.field === field && a.source === 'setup')?.value, value ?? '');
    if (value) assert.equal(resolveDemographic(saved, need).status, 'disputed');
    else assert.equal(resolveDemographic(saved, { ...need, question: 'Gender shown in your passport', choices: [] }).value, 'Man');
  }
});

test('setup interprets plain requests to leave a demographic topic blank', (t) => {
  const w = world(t);
  complete(w);
  const field = 'demographics.gender';
  const need = { field, question: 'Gender', choices: [], jurisdiction: 'CA', employerKey: 'one', required: false };
  for (const value of ['leave blank', 'Leave it blank.', 'blank', 'skip', 'leave it empty', 'blank is part of my answer']) {
    assert.equal(drive(w, { answers: { 10: { choice: 'ask', answers: { gender: value } } } }).step, 'done');
    assert.equal(resolveDemographic(storeOf(w).answers, need).value, value.includes('part of') ? value : '');
  }
});

test('a nested app attachment is kept and a regular résumé is used in place', (t) => {
  const attached = world(t);
  const regular = world(t);
  const folder = join(attached.root, '.t3', 'thread', 'attachments');
  mkdirSync(folder, { recursive: true });
  const upload = join(folder, 'some-id.pdf');
  writeFileSync(upload, 'synthetic attachment');
  const sandbox = join(regular.root, 'system-temp');
  mkdirSync(sandbox);
  const vars = ['TEMP', 'TMP', 'TMPDIR'];
  const old = vars.map((key) => process.env[key]);
  try {
    vars.forEach((key) => { process.env[key] = sandbox; });
    assert.equal(drive(attached, { resumeFile: upload, resumeName: undefined }).ask, 'resumeName');
    assert.equal(drive(attached, { ...answered, resumeFile: upload, resumeName: 'Sam.pdf' }).step, 'done');
    assert.equal(bindingOf(attached).resumeFile, join(attached.project, 'resume', storeOf(attached).profile.resumeDigest.slice(0, 8), 'Sam.pdf'));
    assert.equal(drive(regular, { ...answered, resumeName: undefined }).step, 'done');
    assert.equal(bindingOf(regular).resumeFile, regular.resume);
    assert.equal(existsSync(join(regular.project, 'resume')), false);
  } finally {
    vars.forEach((key, index) => { if (old[index] === undefined) delete process.env[key]; else process.env[key] = old[index]; });
  }
});

function assertLayout(screen) {
  assert.match(screen, /^\*\*Tapjob · Setup/);
  assert.match(screen, /\n\n---\n\n\*\*What you can do next\*\*\n\n/);
  const n = actions(screen).length;
  assert.ok(n >= 1 && n <= 4, `${n} actions`);
  const lines = screen.split('\n');
  lines.forEach((line, i) => {
    if (line && !/^(- |\|)/.test(line)) assert.ok(!lines[i + 1] && !lines[i - 1], `loose line: ${line}`);
  });
}

test('sets up one Sheet in the approved order and writes completion last', (t) => {
  const w = world(t);
  let result = drive(w);
  assert.equal(result.step, 'ask');
  assert.equal(result.ask, 'questions');
  assertLayout(result.screen);
  assert.deepEqual(result.asks.map(({ number }) => number), Array.from({ length: 11 }, (_, i) => i + 1));
  assert.deepEqual(items(result.screen).filter((line) => line.startsWith('- Question ')).length, 1);
  assert.equal(w.files.length, 1);
  assert.match(w.files[0].title, /^Tapjob - Sam Example \([0-9a-f]{8}\)$/);
  assert.deepEqual(Object.keys(w.files[0].tabs).sort(), [...ALL_TAB_NAMES, CHECK_TAB].sort());
  assert.ok(w.files[0].tabs[CHECK_TAB].flat().every((cell) => cell === ''), 'no check text is left');
  for (const tab of ALL_TAB_NAMES) assert.deepEqual(w.files[0].tabs[tab][0], Object.keys(tabsForVersion(2)[tab].columns));
  assert.equal(w.files[0].tabs.Jobs[0].includes('history'), false);
  assert.equal(storeOf(w).profile.schemaVersion, 2);
  assert.equal(storeOf(w).profile.setupComplete, false);

  result = drive(w, { answers: REPLIES }, { runId: result.runId });
  assert.equal(result.ask, 'permissions');
  assertLayout(result.screen);
  result = drive(w, { answers: REPLIES, permissions: PERMISSIONS }, { runId: result.runId });
  assert.equal(result.ask, 'alerts');
  assertLayout(result.screen);
  assert.equal(storeOf(w).profile.setupComplete, false);
  const before = w.writes.length;
  result = drive(w, answered, { runId: result.runId });
  assert.equal(result.step, 'done');
  assertLayout(result.screen);
  assert.match(result.screen, /find jobs/);

  const store = storeOf(w);
  const { profile } = store;
  assert.equal(profile.setupComplete, true);
  assert.equal(profile.mailbox, MAILBOX);
  assert.equal(profile.resumeName, 'resume.pdf');
  assert.equal(profile.onePerEmployer, true);
  assert.equal(profile.writerEpoch, 1);
  assert.equal(profile.lock, undefined);
  assert.deepEqual(profile.alerts, { linkedin: 'verified', indeed: 'skipped' });
  assert.deepEqual(profile.facts, { ...FACTS, setupAnswered: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] });
  assert.deepEqual(profile.links, { items: REPLIES[9] });
  assert.equal(profile['permission/emailApplication'].enabled, false);
  assert.equal(profile['permission/coverLetter'].date, '2026-12-23');
  assert.equal(checkPermission(profile, 'emailApplication', { now: w.now() }).allowed, false);

  // The completion flag is the last change before the lock is released.
  const cells = w.writes.slice(before).flatMap((op) => (op.op === 'updateCells' ? op.cells : [{ tab: op.tab, header: 'append', row: null }]));
  const keyOf = (c) => sheetOf(w).tabs.Profile[c.row - 1]?.[0];
  const changed = cells.filter((c) => c.tab === 'Profile' && c.header === 'value').map(keyOf);
  assert.deepEqual(changed.slice(-2), ['setupComplete', 'lock']);

  // Only the record tabs setup owns received data, and nothing was applied to.
  for (const tab of ['Jobs', 'Applications', 'Replies', 'Outreach', 'Certifications']) assert.equal(sheetOf(w).tabs[tab].length, 1, tab);
  assert.deepEqual(readdirSync(w.project).sort(), ['.tapjob', 'resume']);
  assert.deepEqual(readdirSync(join(w.project, '.tapjob')).sort(), ['binding.json', 'install.json']);
  assert.ok(!existsSync(w.lockRoot) || readdirSync(w.lockRoot).length === 0, 'local locks released');
  const binding = bindingOf(w);
  assert.equal(binding.sheetId, sheetOf(w).id);
  assert.equal(binding.deviceId, profile.writerDevice);
  assert.equal(binding.resumeFile, join(w.project, 'resume', profile.resumeDigest.slice(0, 8), 'resume.pdf'));
  assert.equal(binding.installedRevision, 'a'.repeat(40));
});

test('the contact details are read from the résumé, shown once and asked for only where one is missing', (t) => {
  const contact = { name: 'Sam Example', phone: '+1 555 0100', city: 'Springfield', state: 'Illinois', country: 'United States' };
  const facts = (over, more = {}) => ({ stated: { contact: Object.fromEntries(Object.entries({ ...contact, ...over }).filter(([, v]) => v)), ...more }, provisional: {} });
  const shown = (screen) => Object.fromEntries([...screen.matchAll(/^\| (Full name|Phone|City|State or province|Country|Email) \| (.+) \|$/gm)].map(([, name, value]) => [name, value.replace(/\\(.)/g, '$1')]));
  const saved = (w) => Object.fromEntries(storeOf(w).answers.filter((a) => a.value !== '' && ['fullName', 'phone', 'location', 'country', 'state'].includes(a.scope.field)).map((a) => [a.scope.field, a.value]));
  const others = Object.fromEntries(Object.entries(REPLIES).filter(([n]) => n !== '11'));

  // All of it is in the résumé: they see it when they reach question 11.
  const w = world(t);
  const first = drive(w, { facts: facts(), answers: others });
  assertLayout(first.screen);
  assert.match(first.screen, /Question 11 of 11 ·/);
  assert.deepEqual(first.asks[0].choices, ['All correct']);
  assert.deepEqual(shown(first.screen), { 'Full name': 'Sam Example', Phone: '+1 555 0100', City: 'Springfield', 'State or province': 'Illinois', Country: 'United States', Email: `${MAILBOX}, where receipts arrive` });
  assert.deepEqual(saved(w), {}, 'nothing is saved before they confirm it');
  // The same reply answers everything, so setup takes no message more.
  assert.equal(drive(w, { facts: facts(), answers: { ...others, 11: {} } }).ask, 'permissions');
  assert.deepEqual(saved(w), { fullName: 'Sam Example', phone: '+1 555 0100', location: 'Springfield, Illinois', country: 'United States' });
  assert.ok(storeOf(w).answers.filter((a) => ['phone', 'location'].includes(a.scope.field)).every((a) => a.scope.recipient === 'any' && a.scope.reuse === 'reusable' && !a.choices.length));

  // A résumé without a phone number, and that says "Remote".
  const some = facts({ phone: '', city: '', state: '' }, { email: 'old@example.test' });
  const partly = world(t);
  const asked = shown(drive(partly, { facts: some, answers: others }).screen);
  assert.deepEqual([asked.Phone, asked.City, asked['State or province'], asked.Country], ['! Missing', '! Missing', '! Missing', 'United States']);
  assert.match(asked.Email, /not old@example\.test from your résumé/);
  // "That is right" leaves what is missing open, and only that.
  const again = drive(partly, { facts: some, answers: { ...others, 11: { phone: '+1 555 0100' } } });
  assert.equal(again.ask, 'questions');
  assert.deepEqual(again.asks.map(({ number }) => number), [11]);
  assert.deepEqual(shown(again.screen).Phone, '+1 555 0100');
  assert.equal(drive(partly, { answers: { 11: { city: 'Springfield', state: 'Illinois' } } }).ask, 'permissions');
  assert.deepEqual(saved(partly), saved(w));

  // A detail they keep back is not missing, and is not saved.
  const kept = world(t);
  assert.equal(drive(kept, { facts: some, answers: { ...others, 11: { phone: null, city: 'Munich', country: 'Germany' } } }).ask, 'permissions');
  assert.deepEqual(saved(kept), { fullName: 'Sam Example', location: 'Munich, Germany', country: 'Germany' });

  const finish = (w) => drive(w, { permissions: PERMISSIONS, alerts: ALERTS });
  // It stays kept back until they give it, whatever else is still missing or changes.
  const slow = world(t);
  assert.equal(drive(slow, { facts: some, answers: { ...others, 11: { phone: null } } }).ask, 'questions');
  assert.deepEqual(shown(drive(slow).screen).Phone, undefined);
  assert.equal(drive(slow, { answers: { 11: { city: 'Winston, Upper', state: 'Ohio' } } }).ask, 'permissions');
  assert.deepEqual(saved(slow), { fullName: 'Sam Example', location: 'Winston, Upper, Ohio', country: 'United States' });
  finish(slow);
  assert.equal(drive(slow, { answers: { 11: { name: 'Sam B. Example' } } }).step, 'done');
  assert.deepEqual(saved(slow), { fullName: 'Sam B. Example', location: 'Winston, Upper, Ohio', country: 'United States' });
  assert.equal(drive(slow, { answers: { 11: { phone: '+1 555 0111' } } }).step, 'done');
  assert.equal(saved(slow).phone, '+1 555 0111');
  // All of it kept back, then one given: nothing comes from the résumé any more.
  const none = world(t);
  const all = Object.fromEntries(['name', 'phone', 'city', 'state', 'country'].map((key) => [key, null]));
  assert.equal(drive(none, { facts: facts(), answers: { ...others, 11: all } }).ask, 'permissions');
  assert.deepEqual(saved(none), {});
  finish(none);
  assert.equal(drive(none, { answers: { 11: { phone: '+1 555 0199' } } }).step, 'done');
  assert.deepEqual(saved(none), { phone: '+1 555 0199' });
  // A country kept back asks for no state, and a comma stays in a city's name.
  const abroad = world(t);
  assert.equal(drive(abroad, { facts: some, answers: { ...others, 11: { phone: null, city: 'Halle, Saale', country: null } } }).ask, 'permissions');
  const town = world(t);
  assert.equal(drive(town, { facts: some, answers: { ...others, 11: { phone: null, city: 'Halle, Saale', country: 'Germany' } } }).ask, 'permissions');
  finish(town);
  assert.equal(drive(town, { answers: { 11: { name: 'Sam C. Example' } } }).step, 'done');
  assert.equal(saved(town).location, 'Halle, Saale, Germany');

  // Whoever moves does not keep the old state.
  complete(w);
  drive(w, { answers: { 11: { city: 'Boston' } } });
  assert.match(drive(w).screen, /State or province \| ! Missing/);
  assert.equal(drive(w, { answers: { 11: { city: 'Boston', state: 'Massachusetts' } } }).step, 'done');
  assert.deepEqual(saved(w).location, 'Boston, Massachusetts');
  assert.equal(drive(w, { answers: { 11: { city: 'Munich', state: 'Bavaria', country: 'Germany' } } }).step, 'done');
  assert.deepEqual(saved(w), { fullName: 'Sam Example', phone: '+1 555 0100', location: 'Munich, Germany', state: 'Bavaria', country: 'Germany' });

  for (const bad of ['right', { street: '1 Example Road' }, { phone: 'none' }, { city: '' }]) assert.equal(drive(world(t), { answers: { 11: bad } }).step, 'blocked', JSON.stringify(bad));
});

test('writes the search settings in exactly the shape Find reads', (t) => {
  const w = world(t);
  complete(w);
  assert.deepEqual(storeOf(w).profile.search, {
    titles: REPLIES[1], locations: REPLIES[2], payFloor: REPLIES[3], skipEmployers: ['Example Excluded Co'], employerExceptions: [],
  });
  const bare = world(t);
  drive(bare, { ...answered, answers: { ...REPLIES, 3: 'none', 8: { startDate: null, relocate: null, excluded: [] } } });
  assert.equal(storeOf(bare).profile.search.payFloor, null);
  assert.deepEqual(storeOf(bare).profile.search.skipEmployers, []);
  for (const answers of [{ 1: [] }, { 2: [] }, { 3: { amount: 1, currency: 'USD', period: 'fortnight', basis: '' } }]) {
    const empty = world(t);
    drive(empty);
    assert.equal(drive(empty, { answers }).step, 'blocked', JSON.stringify(answers));
  }
});

test('keeps three independent country-scoped answers and the pay floor off forms', (t) => {
  const w = world(t);
  assert.equal(complete(w).step, 'done');
  const store = storeOf(w);
  for (const [field, n] of [['workAuthorization', 5], ['sponsorshipRequired', 6], ['citizenship', 7]]) {
    for (const [country, value] of Object.entries(REPLIES[n])) assert.equal(answerValue(store, field, country), value, `${field} ${country}`);
    const need = { field, choices: [], employerKey: 'employer-a' };
    assert.equal(matchAnswer(store.answers, { ...need, jurisdiction: 'US' }).answer.value, REPLIES[n].US);
    assert.equal(matchAnswer(store.answers, { ...need, jurisdiction: 'FR' }).status, 'none');
  }
  assert.equal(answerValue(store, 'salaryExpectation/USD/year/base', 'any'), '85000');
  assert.ok(!store.answers.some((a) => a.value.includes('70000')), 'the floor is not a form answer');
  assert.equal(store.profile.search.payFloor.amount, 70000);
});

test('optional disclosures can be declined and salary left to ask each time', (t) => {
  const w = world(t);
  const answers = { ...REPLIES, 3: 'none', 4: 'ask', 9: [], 10: 'blank', 8: { startDate: null, relocate: null, excluded: [] } };
  assert.equal(drive(w, { ...answered, answers }).step, 'done');
  const store = storeOf(w);
  assert.equal(answerValue(store, 'demographics', 'any'), '(leave blank)');
  assert.ok(!store.answers.some((a) => a.scope.field.startsWith('salaryExpectation') && a.value !== ''));
  assert.ok(!store.answers.some((a) => a.scope.field === 'startDate'), 'a skipped detail is asked later, not invented');
});

test('the demographic question says what each choice does, and each does it', (t) => {
  const w = world(t);
  const shown = drive(w);
  assert.equal(shown.asks.find(({ number }) => number === 10).question, 'How should I handle optional demographic questions? '
    + 'If you choose decline or leave blank, I do that for every demographic question you have not answered yourself. '
    + 'If you choose ask, I ask you even when the question is optional. You can also give your own answers by topic now. '
    + 'They go in your private Sheet for reuse across employers and countries. I ask when no option clearly fits.');
  assertLayout(shown.screen);

  // An optional question, as a form in each country would ask it.
  const asked = (over) => ({ field: 'demographics.gender', question: 'Gender', choices: ['Male', 'Female', 'Prefer not to say'], recipient: 'employer-z', required: false, ...over });
  const own = { ...records().Answers[0], answerId: '00000000-0000-4000-8000-00000000d001', question: 'What is your gender?', choices: ['Man', 'Woman', 'Decline to answer'], scope: { field: 'demographics.gender', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' }, value: 'Man' };
  const outcome = (answers, jurisdiction, over) => {
    const found = resolveDemographic(answers, asked({ jurisdiction, ...over }));
    return found.status === 'answered' ? found.value : found.status;
  };
  drive(w, answered);
  // The last choice replaces the one before it.
  for (const [choice, unanswered] of [['decline', 'Prefer not to say'], ['blank', ''], ['ask', 'none']]) {
    assert.equal(drive(w, { answers: { 10: choice } }).step, 'done', choice);
    const { answers } = storeOf(w);
    for (const country of ['US', 'CA', 'GB']) {
      assert.equal(outcome(answers, country), unanswered, `${choice}, ${country}`);
      assert.equal(outcome([...answers, own], country), 'Male', `${choice}, ${country}: an own answer wins`);
    }
  }
  assert.equal(outcome([...storeOf(w).answers, own], 'US', { choices: ['Cis man', 'Trans man', 'Woman'] }), 'none', 'no option clearly fits');
});

test('resumes after an interruption at creation with one Sheet', (t) => {
  for (const at of ['afterCreate', 'writeHeader', 'appendRows']) {
    const w = world(t);
    assert.equal(drive(w, {}, { crash: (op) => op.op === at }).step, 'crashed', at);
    w.tick(20);
    let result = drive(w);
    if (result.ask === 'oldRunStopped') result = drive(w, { oldRunStopped: true });
    assert.equal(result.ask, 'questions', at);
    assert.equal(w.files.length, 1, at);
    const rows = sheetOf(w).tabs.Profile.map((r) => r[0]);
    assert.equal(new Set(rows).size, rows.length, `${at}: duplicated keys`);
  }
});

test('asked for the searches a second time, it says that the first ones were right', (t) => {
  const w = world(t);
  const step = (more, runId) => planSetup({ project: w.project, runId, capabilities: [...CAPABILITIES], interpretsInput: false, accounts: { gmail: [MAILBOX], drive: [MAILBOX] }, name: 'Sam Example', resumeFile: w.resume, resumeName: 'resume.pdf', ...more }, env(w));
  const first = step({});
  assert.deepEqual([first.need, first.reason], ['found', undefined]);
  const found = searched(w.files, first.queries);
  const second = step({ found }, first.runId);
  assert.deepEqual([second.need, second.queries], ['found', first.queries]);
  assert.match(second.reason, /in the right shape.*both searches once more/);
  assert.equal(step({ found }, first.runId).ops[0].op, 'createSheet');
});

test('searches sent in a wrong form are refused by what is wrong, and the run goes on from there', (t) => {
  const begin = () => {
    const w = world(t);
    const step = (more, runId) => planSetup({ project: w.project, runId, capabilities: [...CAPABILITIES], interpretsInput: false, accounts: { gmail: [MAILBOX], drive: [MAILBOX] }, name: 'Sam Example', resumeFile: w.resume, resumeName: 'resume.pdf', ...more }, env(w));
    const { runId, queries } = step({});
    const { searches } = searched(w.files, queries);
    return { w, runId, searches, page: searches.active.pages[0], send: (given) => step({ found: { files: [], searches: given } }, runId), held: () => localLockHolder(`setup:${MAILBOX}`, { root: w.lockRoot }) };
  };
  const wrong = [
    [({ active, trashed }, page) => ({ active: { files: page.files }, trashed }), /`searches\.active` needs its `query`/],
    [({ active, trashed }, page) => ({ active: { query: active.query, files: page.files, nextPageToken: null }, trashed }), /`searches\.active` needs `pages`/],
    [({ active, trashed }) => ({ active, trashed: { ...trashed, pages: [{ ...trashed.pages[0], nextPageToken: undefined }] } }), /`searches\.trashed` needs `"nextPageToken": null`/],
    [({ active, trashed }, page) => ({ active: { ...active, pages: [{ ...page, files: [{ title: 'x' }] }] }, trashed }), /has its `id`/], [({ active }) => ({ active }), /`searches\.trashed` is missing/], [() => undefined, /`searches` is an object/],
    [({ active, trashed }, page) => ({ active: { ...active, pages: [{ ...page, pageToken: 'x' }] }, trashed }), /first page is null/], [({ active, trashed }, page) => ({ active: { ...active, pages: [{ ...page, incompleteSearch: true }] }, trashed }), /not completed/],
    [({ active, trashed }) => ({ active: { ...active, query: `${active.query} ` }, trashed }), /word for word/],
  ];
  // Three wrong ones before setup took its lock, and three after.
  for (const three of [0, 3, 6].map((at) => wrong.slice(at, at + 3))) {
    for (const early of [true, false]) {
      const { w, runId, searches, page, send, held } = begin();
      if (!early) assert.match(send(searches).reason, /once more/);
      const lock = held();
      assert.equal(lock?.runId, early ? undefined : runId);
      for (const [change, words] of three) {
        const refused = send(change(searches, page));
        assert.deepEqual([refused.step, refused.need, refused.runId, refused.screen], ['need', 'found', runId, undefined]);
        assert.match(refused.reason, words);
        assert.deepEqual(held(), lock, 'the lock stays as it was');
      }
      if (early) assert.match(send(searches).reason, /once more/);
      // Nothing is asked for again.
      const { ops } = send(searches);
      assert.deepEqual(ops.map(({ op }) => op), ['createSheet']);
      assert.equal(existsSync(join(w.project, '.tapjob', 'setup-reads.json')), false, 'a right one ends the count');
      perform(w, ops[0]);
      assert.equal(drive(w, {}, { runId }).ask, 'questions');
      assert.equal(w.files.length, 1);
    }
  }
  // One that never comes right ends the run, and leaves no lock.
  const { searches, send, held } = begin();
  send(searches);
  assert.deepEqual(Array.from({ length: 6 }, () => send({}).step), ['need', 'need', 'need', 'need', 'need', 'blocked']);
  assert.equal(held(), null);
});

test('asks a person to look before creating again when a created Sheet is not found', (t) => {
  const w = world(t);
  drive(w, {}, { crash: (op) => op.op === 'createSheet' });
  assert.equal(w.files.length, 0);
  w.tick(20);
  const asked = drive(w, { oldRunStopped: true });
  assert.equal(asked.ask, 'sheetMissing');
  assertLayout(asked.screen);
  assert.equal(w.files.length, 0);
  assert.equal(drive(w, { oldRunStopped: true, noSheetInDrive: true }).ask, 'questions');
  assert.equal(w.files.length, 1);
});

test('resumes at a question without repeating saved answers', (t) => {
  const w = world(t);
  const first = drive(w, { answers: { 1: REPLIES[1], 2: REPLIES[2], 5: REPLIES[5] } });
  assert.ok(first.asks.every(({ number }) => ![1, 2, 5].includes(number)));
  // A new thread knows nothing of the earlier replies.
  const again = drive(w);
  assert.equal(again.ask, 'questions');
  assert.ok(again.asks.every(({ number }) => ![1, 2, 5].includes(number)));
  assert.match(again.screen, /Question 3 of 11 ·/);

  // Dropped between the answer rows and the marker: the rows are not doubled.
  const crashed = drive(w, { answers: { 6: REPLIES[6] } }, { crash: (op) => op.op === 'updateCells' && op.cells.some((c) => c.header === 'value' && String(c.value).includes('"setupAnswered":[1,2,5,6]')) });
  assert.equal(crashed.step, 'crashed');
  w.tick(20);
  const resumed = drive(w, { answers: { 6: REPLIES[6] }, oldRunStopped: true });
  assert.ok(resumed.asks.every(({ number }) => number !== 6));
  const store = storeOf(w);
  assert.equal(store.answers.filter((a) => a.scope.field === 'sponsorshipRequired').length, 3);
});

test('a lock left by an interrupted final write needs a person, then completion lands', (t) => {
  const w = world(t);
  drive(w, { answers: REPLIES, permissions: PERMISSIONS });
  let claims = 0;
  const final = (op) => op.op === 'updateCells' && op.cells.some((c) => sheetOf(w).tabs.Profile[c.row - 1]?.[0] === 'setupComplete');
  const crashed = drive(w, answered, { crash: (op) => final(op) && (claims += 1) > 0 });
  assert.equal(crashed.step, 'crashed');
  assert.equal(storeOf(w).profile.setupComplete, false);
  assert.ok(storeOf(w).profile.lock);

  const tooSoon = drive(w, { ...answered, oldRunStopped: true });
  assert.equal(tooSoon.step, 'blocked');
  assert.match(tooSoon.screen, /may still be going/i);
  assert.equal(storeOf(w).profile.setupComplete, false);
  w.tick(20);
  const asked = drive(w, answered);
  assert.equal(asked.ask, 'oldRunStopped');
  assertLayout(asked.screen);
  assert.equal(storeOf(w).profile.setupComplete, false);
  assert.equal(drive(w, { ...answered, oldRunStopped: true }).step, 'done');
  assert.equal(storeOf(w).profile.setupComplete, true);
  assert.equal(w.files.length, 1);
});

test('a second run finds setup complete and writes nothing', (t) => {
  const w = world(t);
  complete(w);
  const count = w.writes.length;
  const again = drive(w);
  assert.equal(again.step, 'done');
  assert.equal(w.writes.length, count);
  assert.equal(w.files.length, 1);
});

test('a changed résumé needs confirmation and keeps saved answers', (t) => {
  const w = world(t);
  complete(w);
  const count = storeOf(w).answers.length;
  const selected = bindingOf(w).resumeFile;
  writeFileSync(selected, 'a newer synthetic resume');
  const asked = drive(w);
  assert.equal(asked.ask, 'resumeChanged');
  assertLayout(asked.screen);
  const writes = w.writes.length;
  assert.equal(w.writes.length, writes);
  const facts = { stated: { name: 'Sam Example', recentRole: 'Example Lead' }, provisional: {} };
  const done = drive(w, { confirmResume: true, resumeFile: selected, facts });
  assert.equal(done.step, 'done');
  const store = storeOf(w);
  assert.deepEqual(store.profile.facts, { ...facts, setupAnswered: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] });
  assert.equal(store.profile.setupComplete, true);
  assert.equal(store.answers.length, count);
  rmSync(bindingOf(w).resumeFile);
  const gone = drive(w);
  assert.equal(gone.step, 'blocked');
  assert.match(gone.screen, /résumé/);
});

test('alerts are reported as they are and never inferred', (t) => {
  const w = world(t);
  const alerts = { linkedin: { outcome: 'verified' }, indeed: { outcome: 'incomplete' } };
  const done = drive(w, { ...answered, alerts });
  assert.equal(done.step, 'done');
  assert.deepEqual(storeOf(w).profile.alerts, { linkedin: 'incomplete', indeed: 'incomplete' });
  assert.match(done.screen, /LinkedIn alerts · incomplete/);
  const later = drive(w, { alerts: { linkedin: { outcome: 'verified', seenInList: true } } });
  assert.equal(later.step, 'done');
  assert.deepEqual(storeOf(w).profile.alerts, { linkedin: 'verified', indeed: 'incomplete' });
});

test('stops with a fix, and creates nothing, when a check fails', (t) => {
  const cases = {
    'a missing capability': { capabilities: CAPABILITIES.filter((c) => c !== 'createSheet') },
    'an account listed twice': { accounts: { gmail: [MAILBOX, MAILBOX], drive: [MAILBOX] } },
    'different accounts': { accounts: { gmail: [MAILBOX], drive: ['other@example.test'] } },
    'no account': { accounts: { gmail: [], drive: [] } },
    'no write mode': { interpretsInput: undefined },
  };
  for (const [name, override] of Object.entries(cases)) {
    const w = world(t);
    const result = drive(w, {}, { override });
    assert.equal(result.step, 'blocked', name);
    assertLayout(result.screen);
    assert.equal(w.files.length, 0, name);
    assert.equal(w.writes.length, 0, name);
    assert.equal(bindingOf(w), null, name);
  }
  const noInstall = world(t);
  rmSync(join(noInstall.project, '.tapjob', 'install.json'));
  assert.equal(drive(noInstall).step, 'blocked');
  const inGit = world(t);
  mkdirSync(join(inGit.project, '.git'));
  assert.equal(drive(inGit).step, 'blocked');
  assert.equal(inGit.files.length, 0);
});

test('a skipped résumé or name is asked for before anything is created', (t) => {
  const w = world(t);
  const result = drive(w, {}, { override: { resumeFile: undefined } });
  assert.equal(result.ask, 'resume');
  assertLayout(result.screen);
  assert.equal(w.files.length, 0);
});

test('a wrong, shared or foreign Sheet stops before any write or saved content', (t) => {
  const changes = {
    shared: (f) => { f.sharedWith = ['someone@example.test']; },
    trashed: (f) => { f.trashed = true; },
    'another owner': (f) => { f.owner = 'other@example.test'; },
    'unknown sharing': (f) => { delete f.sharedWith; },
    'another profile': (f) => {
      const row = f.tabs.Profile.find((r) => r[0] === 'profileId');
      row[1] = '00000000-0000-4000-8000-000000000999';
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    const w = world(t);
    complete(w);
    change(sheetOf(w));
    const count = w.writes.length;
    let result = drive(w);
    // Not read whole is read again, and stops only when that never helps.
    for (let n = 0; name === 'unknown sharing' && n < 2; n += 1) {
      assert.deepEqual([result.step, result.need, result.screen], ['need', 'proof', undefined], name);
      result = drive(w, {}, { runId: result.runId });
    }
    assert.equal(result.step, 'blocked', name);
    assert.doesNotMatch(result.screen, /Example Analyst|Sam Example/, name);
    assert.equal(w.writes.length, count, name);
  }
});

test('tabs that nobody looked at do not start the count of failed reads anew', (t) => {
  const w = world(t);
  complete(w);
  const bound = sheetOf(w);
  const input = {
    project: w.project, capabilities: [...CAPABILITIES], interpretsInput: false, accounts: { gmail: [MAILBOX], drive: [MAILBOX] },
    file: meta(bound), tabNames: Object.keys(bound.tabs), tabs: pages(bound),
  };
  const cut = { ...input, tabs: { ...input.tabs, Jobs: { pages: input.tabs.Jobs.pages.map(({ grid, ...page }) => page) } } };
  const call = (given, runId) => planSetup({ ...given, runId }, env(w));
  const first = call(cut);
  assert.equal(first.need, 'proof');
  // Without the file, the tabs are not used. Each of these asks for the file.
  assert.equal(call({ ...input, file: undefined }, first.runId).need, 'sheet');
  assert.equal(call(cut, first.runId).need, 'proof');
  assert.equal(call({ ...cut, file: undefined }, first.runId).need, 'sheet');
  assert.equal(call(cut, first.runId).step, 'blocked');
  // A read that was used does end it.
  const again = call(cut).runId;
  assert.equal(call(cut, again).need, 'proof');
  assert.notEqual(call(input, again).step, 'blocked');
  assert.equal(call(cut, again).need, 'proof');
});

test('refuses a second Sheet or binds this machine as a reader', (t) => {
  const first = world(t);
  complete(first);
  const second = world(t);
  second.files.push(...structuredClone(first.files));
  const asked = drive(second);
  assert.equal(asked.ask, 'existingSheet');
  assertLayout(asked.screen);
  assert.equal(second.files.length, 1);
  assert.equal(bindingOf(second), null);
  const bound = drive(second, { useExisting: second.files[0].id, resumeName: 'second-machine.pdf' });
  assert.equal(bound.step, 'blocked');
  assert.match(bound.screen, /another machine/i);
  assert.equal(second.writes.length, 0);
  assert.equal(bindingOf(second).sheetId, second.files[0].id);
  assert.equal(basename(bindingOf(second).resumeFile), 'second-machine.pdf');
  assert.equal(storeOf(second).profile.resumeName, 'resume.pdf');
  assert.doesNotMatch(actions(bound.screen).join(), /apply|find jobs/i);
});

test('a duplicate match or a trashed earlier Sheet stops without creating', (t) => {
  for (const change of [(w) => w.addFile(w.files[0].title), (w) => { w.files[0].trashed = true; }]) {
    const w = world(t);
    drive(w, {}, { crash: (op) => op.op === 'afterCreate' });
    change(w);
    const count = w.files.length;
    w.tick(20);
    const result = drive(w, { oldRunStopped: true });
    assert.equal(result.step, 'blocked');
    assert.equal(w.files.length, count);
    assert.equal(bindingOf(w), null);
  }
});

test('refuses malformed or private replies and saves none of them', (t) => {
  const w = world(t);
  drive(w);
  const count = w.writes.length;
  const bad = [
    { 3: { amount: 70000, currency: 'dollars', period: 'year', basis: 'base' } },
    { 5: { America: 'Yes' } },
    { 10: 'whatever' },
    { 7: { US: '123-45-6789' } },
    { 9: [{ kind: 'portfolio', url: 'javascript:alert(1)', placements: [] }] },
  ];
  for (const answers of bad) {
    const result = drive(w, { answers });
    assert.equal(result.step, 'blocked', JSON.stringify(answers));
    assert.equal(w.writes.length, count);
  }
});

test('refuses facts that hold private identifiers', (t) => {
  const w = world(t);
  const result = drive(w, { facts: { stated: { passportNumber: 'X1234567' }, provisional: {} } });
  assert.equal(result.step, 'blocked');
  assert.doesNotMatch(JSON.stringify(result), /X1234567/);
  assert.ok(!JSON.stringify(w.files).includes('X1234567'));
});

test('writes outside text literally when the app reads typed input', (t) => {
  const w = world(t);
  w.interprets = true;
  const formula = '=IMPORTRANGE("x")';
  const result = drive(w, { ...answered, interpretsInput: true, answers: { ...REPLIES, 7: { US: formula } } });
  assert.equal(result.step, 'done');
  const sent = w.writes.filter((op) => op.op === 'appendRows' && op.tab === 'Answers').flatMap((op) => op.rows.flat());
  assert.ok(sent.includes(`'${formula}`), JSON.stringify(sent));
  assert.ok(sent.every((c) => typeof c !== 'string' || !c.startsWith('=')));
  assert.equal(answerValue(storeOf(w), 'citizenship', 'US'), formula);
});

test('a person’s word never takes a lock from a run that may still be going', (t) => {
  const w = world(t);
  drive(w, { answers: REPLIES, permissions: PERMISSIONS });
  drive(w, answered, { crash: (op) => op.op === 'updateCells' && op.cells.some((c) => sheetOf(w).tabs.Profile[c.row - 1]?.[0] === 'setupComplete') });
  const held = () => readdirSync(w.lockRoot).map((d) => readFileSync(join(w.lockRoot, d, 'owner.json'), 'utf8'));
  const before = held();
  assert.equal(before.length, 1);
  assert.equal(drive(w, { ...answered, answers: { ...REPLIES, 1: ['Another Title'] }, oldRunStopped: true }).step, 'blocked');
  assert.deepEqual(held(), before);
});

test('a Sheet of unknown trash status stops setup instead of being offered or passed over', (t) => {
  const w = world(t);
  w.addFile('Tapjob - Sam Example (0a0a0a0a)', { trashed: undefined });
  assert.equal(drive(w).step, 'blocked');
  assert.equal(w.files.length, 1);
});

test('changing one part of an answer keeps the other parts', (t) => {
  const w = world(t);
  complete(w);
  drive(w, { answers: { 8: { startDate: null, relocate: 'Yes', excluded: null } } });
  const store = storeOf(w);
  assert.equal(answerValue(store, 'willingToRelocate', 'any'), 'Yes');
  assert.equal(answerValue(store, 'startDate', 'any'), REPLIES[8].startDate);
});

test('asks for the Sheet’s metadata and checks it before asking for any row', (t) => {
  const w = world(t);
  complete(w);
  const base = {
    project: w.project, capabilities: [...CAPABILITIES], interpretsInput: false,
    accounts: { gmail: [MAILBOX], drive: [MAILBOX] },
  };
  const first = planSetup(base, env(w));
  assert.deepEqual([first.step, first.need, first.read], ['need', 'sheet', 'metadata']);
  const second = planSetup({ ...base, runId: first.runId, file: meta(sheetOf(w)) }, env(w));
  assert.deepEqual([second.step, second.need, second.read], ['need', 'sheet', 'rows']);
});

test('accepts a link with @ in its path and refuses one that hides a sign-in', (t) => {
  const w = world(t);
  drive(w);
  const link = (url) => ({ answers: { 9: [{ kind: 'portfolio', url, placements: ['portfolio field'] }] } });
  assert.equal(drive(w, link('https://user:secret@portfolio.example.test/')).step, 'blocked');
  assert.equal(drive(w, link('https://blog.example.test/@sam')).step, 'ask');
  assert.equal(storeOf(w).profile.links.items[0].url, 'https://blog.example.test/@sam');
});

const baseInput = (w, over = {}) => ({
  project: w.project, capabilities: [...CAPABILITIES], interpretsInput: false,
  accounts: { gmail: [MAILBOX], drive: [MAILBOX] }, name: 'Sam Example', resumeFile: w.resume, resumeName: 'resume.pdf',
  facts: FACTS, timeZone: 'America/Los_Angeles', ...over,
});
const boundInput = (w, over) => baseInput(w, { file: meta(sheetOf(w)), tabNames: Object.keys(sheetOf(w).tabs), tabs: pages(sheetOf(w)), ...over });
const localLocks = (w) => {
  const held = [`setup:${MAILBOX}`, bindingOf(w)?.sheetId ?? ''].map((key) => localLockHolder(key, locks(w))).filter(Boolean);
  assert.equal(held.length, existsSync(w.lockRoot) ? readdirSync(w.lockRoot).length : 0);
  return held;
};
const sheetLock = (w, value) => { sheetOf(w).tabs.Profile.find((r) => r[0] === 'lock')[1] = JSON.stringify(value); };
const OTHER_RUN = '00000000-0000-4000-8000-000000000555';

test('1: a found Sheet with an unread owner or trash status never leads to a second one', (t) => {
  const found = { id: 'file-x', title: 'Tapjob - Sam Example (11111111)', owner: MAILBOX, sharedWith: [], trashed: false };
  const asked = world(t);
  const { queries } = planSetup(baseInput(asked), env(asked));
  const answer = (files) => searched(files, queries);
  for (const [key, step] of [['owner', 'blocked'], ['title', 'blocked'], ['id', 'need']]) {
    const w = world(t);
    const entry = answer([found]);
    delete entry.files[0][key];
    const result = planSetup(baseInput(w, { found: entry }), env(w));
    assert.equal(result.step, step, key);
  }
  const w = world(t);
  const { trashed, ...unknown } = found;
  for (const over of [{}, { useExisting: 'file-x' }]) {
    const listed = planSetup(baseInput(w, { found: answer([unknown]), ...over }), env(w));
    assert.equal(listed.step, 'blocked');
    assert.match(listed.screen, /in the trash/);
  }
  // Another person's Sheet is not in the way.
  assert.notEqual(planSetup(baseInput(w, { found: answer([{ ...unknown, owner: 'other@example.test' }]) }), env(w)).step, 'blocked');

  const own = world(t);
  drive(own, {}, { crash: (op) => op.op === 'afterCreate' });
  delete own.files[0].trashed;
  own.tick(20);
  const result = drive(own, { oldRunStopped: true });
  assert.equal(result.step, 'blocked');
  assert.match(result.screen, /in the trash/);
  assert.equal(own.files.length, 1);
});

test('2: an answer limited to a form’s choices is never overwritten or retired', (t) => {
  const w = world(t);
  complete(w);
  const header = sheetOf(w).tabs.Answers[0];
  const row = [...sheetOf(w).tabs.Answers.find((r) => r[header.indexOf('value')] === 'Yes')];
  row[header.indexOf('answerId')] = '00000000-0000-4000-8000-000000000777';
  row[header.indexOf('choices')] = '["Authorized","Not authorized"]';
  row[header.indexOf('value')] = 'Authorized';
  sheetOf(w).tabs.Answers.push(row);
  assert.equal(drive(w, { answers: { 5: { CA: 'Yes' } } }).step, 'done');
  const limited = storeOf(w).answers.find((a) => a.answerId === '00000000-0000-4000-8000-000000000777');
  assert.equal(limited.value, 'Authorized');
  assert.equal(drive(w, { answers: { 5: { US: 'Later' } } }).step, 'done');
  const plain = storeOf(w).answers.filter((a) => a.scope.field === 'workAuthorization' && a.scope.jurisdiction === 'US' && !a.choices.length);
  assert.deepEqual(plain.map((a) => a.value), ['Later']);
});

test('3: a skipped part of question 8 keeps the skipped employers', (t) => {
  const w = world(t);
  complete(w);
  assert.equal(drive(w, { answers: { 8: { startDate: null, relocate: 'Yes', excluded: null } } }).step, 'done');
  assert.deepEqual(storeOf(w).profile.search.skipEmployers, ['Example Excluded Co']);
  assert.equal(drive(w, { answers: { 8: { excluded: [] } } }).step, 'done');
  assert.deepEqual(storeOf(w).profile.search.skipEmployers, []);

  // Never given at all: the question stays open and no empty list is assumed.
  const first = world(t);
  const result = drive(first, { ...answered, answers: { ...REPLIES, 8: { startDate: 'Soon', relocate: null, excluded: null } } });
  assert.equal(result.ask, 'questions');
  assert.ok(result.asks.some(({ number }) => number === 8));
  assert.equal('skipEmployers' in storeOf(first).profile.search, false);
});

test('4: the binding changes only once this run holds both locks', (t) => {
  const w = world(t);
  complete(w);
  const moved = join(w.root, 'moved.pdf');
  writeFileSync(moved, readFileSync(w.resume));
  const { deviceId } = bindingOf(w);
  const earlier = bindingOf(w).resumeFile;
  sheetLock(w, { device: deviceId, run: OTHER_RUN, epoch: 1, start: w.now(), heartbeat: w.now() });
  const change = { confirmResume: true, resumeFile: moved };
  assert.equal(drive(w, change).step, 'blocked');
  assert.equal(bindingOf(w).resumeFile, earlier);
  sheetOf(w).tabs.Profile.find((r) => r[0] === 'lock')[1] = '';
  assert.equal(drive(w, change).step, 'done');
  assert.equal(bindingOf(w).resumeFile, join(w.project, 'resume', storeOf(w).profile.resumeDigest.slice(0, 8), 'moved.pdf'));
  assert.equal(storeOf(w).profile.resumeName, 'moved.pdf');
  assert.equal(storeOf(w).profile.lock, undefined);
});

test('5: a stale Sheet lock is cleared only while holding the local lock', (t) => {
  const w = world(t);
  complete(w);
  const { deviceId, sheetId } = bindingOf(w);
  const old = new Date(Date.parse(w.now()) - 30 * 60000).toISOString().replace(/\.\d+Z$/, 'Z');
  const stale = { device: deviceId, run: OTHER_RUN, epoch: 1, start: old, heartbeat: old };
  sheetLock(w, stale);
  acquireLocalLock(sheetId, { deviceId, runId: '00000000-0000-4000-8000-000000000666' }, locks(w));
  const refused = planSetup(boundInput(w, { oldRunStopped: true }), env(w));
  assert.equal(refused.step, 'blocked');
  assert.deepEqual(localLocks(w).map((l) => l.runId), ['00000000-0000-4000-8000-000000000666']);

  releaseLocalLock(sheetId, { deviceId, runId: '00000000-0000-4000-8000-000000000666' }, { root: w.lockRoot });
  acquireLocalLock(sheetId, { deviceId, runId: OTHER_RUN }, { root: w.lockRoot, now: old });
  const cleared = planSetup(boundInput(w, { oldRunStopped: true }), env(w));
  assert.equal(cleared.step, 'do');
  assert.deepEqual(localLocks(w).map((l) => l.runId), [cleared.runId]);
});

test('6: a machine turned off as a writer builds and claims nothing', (t) => {
  for (const at of ['addTab', 'appendRows']) {
    const w = world(t);
    drive(w, {}, { crash: (op) => op.op === at });
    writeFileSync(join(w.project, '.tapjob', 'binding.json'), JSON.stringify({ ...bindingOf(w), active: false }));
    w.tick(20);
    const count = w.writes.length;
    const result = drive(w, { oldRunStopped: true });
    assert.equal(result.step, 'blocked', at);
    assert.match(result.screen, /turned off/);
    assert.equal(w.writes.length, count, at);
  }
});

test('7: an unknown time zone, as any wrong input, stops without a screen for the person', (t) => {
  const w = world(t);
  const result = drive(w, { timeZone: 'Pacific Standard Time' });
  assert.equal(result.step, 'blocked');
  assert.equal(result.screen, undefined);
  assert.match(result.reason, /time zone/);
  const wrong = drive(world(t), { answers: { 1: 'not a list' } });
  assert.deepEqual([wrong.step, wrong.screen], ['blocked', undefined]);
  assert.match(wrong.reason, /question 1 could not be saved as given/);
});

test('one application per employer is shown as Tapjob’s own setting until the person sets it', (t) => {
  const w = world(t);
  const line = () => /- (One application per employer.*)/.exec(drive(w, answered).screen)[1];
  assert.equal(line(), 'One application per employer · yes (standard, say “allow more than one application per employer” to change)');
  const bad = drive(w, { onePerEmployer: 'no' });
  assert.deepEqual([bad.step, bad.screen, storeOf(w).profile.onePerEmployer], ['blocked', undefined, true]);
  for (const [value, shown] of [[true, 'yes'], [false, 'no'], [true, 'yes']]) {
    assert.equal(drive(w, { onePerEmployer: value }).step, 'done');
    const row = storeOf(w).profileRows.find(({ key }) => key === 'onePerEmployer');
    assert.deepEqual([row.value, row.source], [String(value), 'person']);
    assert.equal(line(), `One application per employer · ${shown}`);
  }
});

test('8: answers that landed are not asked again when their marker did not', (t) => {
  const w = world(t);
  drive(w);
  const answers = { 1: REPLIES[1], 2: REPLIES[2], 5: REPLIES[5], 9: REPLIES[9] };
  const crashed = drive(w, { answers }, { crash: (op) => op.op === 'updateCells' && op.cells.some((c) => String(c.value).includes('"setupAnswered"')) });
  assert.equal(crashed.step, 'crashed');
  w.tick(20);
  const resumed = drive(w, { oldRunStopped: true });
  assert.equal(resumed.ask, 'questions');
  assert.ok(resumed.asks.every(({ number }) => ![1, 2, 9].includes(number)));
  assert.ok(resumed.asks.some(({ number }) => number === 5));
  assert.deepEqual(storeOf(w).profile.facts.setupAnswered, [1, 2, 9]);
});

test('9: a blank or malformed account is a missing account', (t) => {
  for (const value of [['   '], 'a', [42], ['not an address'], undefined]) {
    const w = world(t);
    const result = drive(w, {}, { override: { accounts: { gmail: value, drive: value } } });
    assert.equal(result.step, 'blocked', JSON.stringify(value));
    assert.equal(w.files.length, 0);
  }
});

test('10: a run that pauses to ask leaves no local lock behind', (t) => {
  const w = world(t);
  drive(w, {}, { crash: (op) => op.op === 'createSheet' });
  w.tick(20);
  assert.equal(drive(w, { oldRunStopped: true }).ask, 'sheetMissing');
  assert.deepEqual(localLocks(w), []);
  assert.equal(drive(w, { noSheetInDrive: true }).ask, 'questions');

  const changed = world(t);
  complete(changed);
  writeFileSync(bindingOf(changed).resumeFile, 'different bytes');
  assert.equal(drive(changed).ask, 'resumeChanged');
  assert.deepEqual(localLocks(changed), []);
});

const interrupted = (w) => {
  drive(w, { answers: REPLIES, permissions: PERMISSIONS });
  drive(w, answered, { crash: (op) => op.op === 'updateCells' && op.cells.some((c) => sheetOf(w).tabs.Profile[c.row - 1]?.[0] === 'setupComplete') });
};
const clearsLock = (op) => op.op === 'updateCells' && op.cells.some((c) => c.header === 'value' && c.value === '' && sheetOf(w0).tabs.Profile[c.row - 1]?.[0] === 'lock');
let w0;

test('a lost lock-clearing write can still be recovered once that run is old', (t) => {
  const w = w0 = world(t);
  interrupted(w);
  w.tick(20);
  assert.equal(drive(w, { ...answered, oldRunStopped: true }, { crash: clearsLock }).step, 'crashed');
  // The run that was clearing may still be going.
  const soon = drive(w, { ...answered, oldRunStopped: true });
  assert.equal(soon.step, 'blocked');
  assert.match(soon.screen, /may still be going/);
  w.tick(20);
  assert.equal(drive(w, answered).ask, 'oldRunStopped');
  assert.equal(drive(w, { ...answered, oldRunStopped: true }).step, 'done');
  assert.equal(storeOf(w).profile.setupComplete, true);
  assert.deepEqual(localLocks(w), []);
});

test('another dead run’s local lock is taken only when old and confirmed', (t) => {
  const w = world(t);
  interrupted(w);
  const { deviceId, sheetId } = bindingOf(w);
  const [held] = localLocks(w);
  releaseLocalLock(sheetId, held, { root: w.lockRoot });
  acquireLocalLock(sheetId, { deviceId, runId: OTHER_RUN }, locks(w));
  w.tick(20);
  assert.equal(drive(w, answered).ask, 'oldRunStopped');
  assert.equal(drive(w, { ...answered, oldRunStopped: true }).step, 'done');
});

test('a person’s word does not take a fresh local lock where the Sheet has none', (t) => {
  const w = world(t);
  drive(w);
  const { deviceId, sheetId } = bindingOf(w);
  acquireLocalLock(sheetId, { deviceId, runId: OTHER_RUN }, locks(w));
  const count = w.writes.length;
  const reply = { answers: { 1: REPLIES[1] }, oldRunStopped: true };
  const refused = drive(w, reply);
  assert.equal(refused.step, 'blocked');
  assert.equal(w.writes.length, count);
  assert.deepEqual(localLocks(w).map((l) => l.runId), [OTHER_RUN]);
  w.tick(20);
  assert.equal(drive(w, reply).ask, 'questions');
});

test('a country answer cut off partway is asked again and only the rest added', (t) => {
  for (const [number, field] of [[5, 'workAuthorization'], [6, 'sponsorshipRequired'], [7, 'citizenship']]) {
    const w = world(t);
    drive(w);
    // One country row lands and the connection drops.
    drive(w, { answers: { [number]: REPLIES[number] } }, { crash: (op) => {
      if (op.op !== 'appendRows' || op.tab !== 'Answers') return false;
      sheetOf(w).tabs.Answers.push(op.rows[0]);
      return true;
    } });
    w.tick(20);
    const resumed = drive(w, { oldRunStopped: true });
    assert.equal(resumed.ask, 'questions');
    assertLayout(resumed.screen);
    assert.ok(resumed.asks.find((ask) => ask.number === number).question.includes(`US · ${REPLIES[number].US}`));

    const { US, ...rest } = REPLIES[number];
    const added = drive(w, { answers: { [number]: rest } });
    assert.ok(added.asks.every((ask) => ask.number !== number));
    const saved = storeOf(w).answers.filter((a) => a.scope.field === field);
    assert.deepEqual(Object.fromEntries(saved.map((a) => [a.scope.jurisdiction, a.value])), REPLIES[number]);
    assert.equal(saved.length, 3);
  }
});

test('saved countries can be confirmed as complete, changed or dropped', (t) => {
  const w = world(t);
  drive(w);
  drive(w, { answers: { 5: REPLIES[5] } }, { crash: (op) => op.op === 'updateCells' && op.cells.some((c) => String(c.value).includes('"setupAnswered"')) });
  w.tick(20);
  assert.ok(drive(w, { oldRunStopped: true }).asks.some(({ number }) => number === 5));
  assert.ok(drive(w, { answers: { 5: {} } }).asks.every(({ number }) => number !== 5));
  const country = () => Object.fromEntries(storeOf(w).answers.filter((a) => a.scope.field === 'workAuthorization').map((a) => [a.scope.jurisdiction, a.value]));
  assert.deepEqual(country(), REPLIES[5]);
  drive(w, { answers: { 5: { CA: 'Yes', GB: null, FR: null } } });
  assert.deepEqual(country(), { US: 'Yes', CA: 'Yes', GB: '' });
  assert.equal(drive(w, { answers: { 6: {} } }).step, 'blocked');
});

test('runs from the command line on standard input and writes no records', (t) => {
  const w = world(t);
  const script = fileURLToPath(new URL('../skills/tapjob-setup/scripts/setup.mjs', import.meta.url));
  const env = { ...process.env, USERPROFILE: w.root, HOME: w.root };
  const run = spawnSync(process.execPath, [script], { input: JSON.stringify({ project: w.project, capabilities: [] }), encoding: 'utf8', env });
  assert.equal(run.status, 2, run.stderr);
  assert.equal(JSON.parse(run.stdout).step, 'blocked');
  assert.deepEqual(readdirSync(join(w.project, '.tapjob')), ['install.json']);
});

const openAttempt = (w) => {
  const header = Object.keys(TABS.Applications.columns);
  sheetOf(w).tabs.Applications.push(encodeRecord('Applications', applicationRecord('A', 'submitting'), header));
  const jobsHeader = sheetOf(w).tabs.Jobs[0];
  const isV2 = jobsHeader.includes('historyRows');
  const job = isV2
    ? { ...jobRecord('A'), applicationStatus: 'May have applied, not confirmed', employerHistory: 'None recorded under this employer name', historyRows: formatHistoryRows('', []) }
    : jobRecord('A');
  sheetOf(w).tabs.Jobs.push(encodeRecord('Jobs', job, jobsHeader, { version: isV2 ? 2 : 1 }));
  const batch = records().Profile.find((r) => r.key.startsWith('batch/'));
  sheetOf(w).tabs.Profile.push(encodeRecord('Profile', batch, Object.keys(TABS.Profile.columns)));
};

test('the lock of a run that ended itself here is cleared without waiting, but not over an open attempt', (t) => {
  for (const open of [false, true]) {
    const w = world(t);
    complete(w);
    const { deviceId, sheetId } = bindingOf(w);
    const owner = { deviceId, runId: OTHER_RUN };
    acquireLocalLock(sheetId, owner, locks(w));
    sheetLock(w, { device: deviceId, run: OTHER_RUN, epoch: 1, start: w.now(), heartbeat: w.now() });
    if (open) openAttempt(w);
    assert.match(drive(w, {}).screen, /may still be going/);
    releaseLocalLock(sheetId, owner, { ...locks(w), unread: true });
    const result = drive(w, {});
    assert.equal(result.step, open ? 'blocked' : 'done', result.screen);
    if (open) assert.match(result.screen, /attempt is still open/);
    else assert.equal(storeOf(w).profile.lock, undefined);
  }
});

test('no leftover lock is cleared while an application attempt is open', (t) => {
  // By a run with something to save, by one with nothing left, and with either lock.
  for (const person of [{}, { answers: { 1: ['Another Title'] } }]) {
    for (const onSheet of [false, true]) {
      const w = world(t);
      complete(w);
      const { deviceId, sheetId } = bindingOf(w);
      acquireLocalLock(sheetId, { deviceId, runId: OTHER_RUN }, locks(w));
      if (onSheet) sheetLock(w, { device: deviceId, run: OTHER_RUN, epoch: 1, start: w.now(), heartbeat: w.now() });
      openAttempt(w);
      w.tick(20);
      const { length } = w.writes;
      const result = drive(w, { ...person, oldRunStopped: true });
      assert.equal(result.step, 'blocked');
      assert.match(result.screen, /attempt is still open/);
      assert.match(result.screen, /check my receipts/);
      assertLayout(result.screen);
      assert.deepEqual(localLocks(w).map((l) => l.runId), [OTHER_RUN]);
      assert.equal(w.writes.length, length);
    }
  }
});

test('a Sheet lock that is not this machine’s stops setup and clears nothing', (t) => {
  for (const change of [{ device: '00000000-0000-4000-8000-000000000444' }, { epoch: 2 }]) {
    for (const person of [{}, { answers: { 1: ['Another Title'] } }]) {
      const w = world(t);
      complete(w);
      const { deviceId, sheetId } = bindingOf(w);
      const lock = { device: deviceId, run: OTHER_RUN, epoch: 1, start: w.now(), heartbeat: w.now(), ...change };
      sheetLock(w, lock);
      acquireLocalLock(sheetId, { deviceId, runId: OTHER_RUN }, locks(w));
      w.tick(600);
      const { length } = w.writes;
      const result = drive(w, { ...person, oldRunStopped: true });
      assert.equal(result.step, 'blocked');
      assert.match(result.screen, /another machine/i);
      assert.match(result.screen, /last active 600 minutes ago/);
      assertLayout(result.screen);
      assert.equal(w.writes.length, length);
      assert.deepEqual(localLocks(w).map((l) => l.runId), [OTHER_RUN]);
    }
  }
});

test('a lock’s age is its latest activity, by this machine’s clock', (t) => {
  const early = (w, minutes) => new Date(Date.parse(w.now()) - minutes * 60000).toISOString().replace(/\.\d+Z$/, 'Z');
  for (const [sheet, local, minutes] of [[30, 3, 3], [3, 30, 3], [undefined, 3, 3]]) {
    for (const oldRunStopped of [true, undefined]) {
      const w = world(t);
      complete(w);
      const { deviceId, sheetId } = bindingOf(w);
      if (sheet) sheetLock(w, { device: deviceId, run: OTHER_RUN, epoch: 1, start: early(w, 30), heartbeat: early(w, sheet) });
      acquireLocalLock(sheetId, { deviceId, runId: OTHER_RUN }, { root: w.lockRoot, now: early(w, local) });
      // A clock given in the input is not believed.
      const later = new Date(Date.parse(w.now()) + 3600000).toISOString();
      const refused = drive(w, { oldRunStopped, now: later });
      assert.equal(refused.step, 'blocked');
      assert.match(refused.screen, new RegExp(`active ${minutes} minutes ago and may still be going`));
      assert.match(refused.screen, /Wait 12 minutes/);
      assert.deepEqual(localLocks(w).map((l) => l.runId), [OTHER_RUN]);
      w.tick(17);
      const asked = drive(w);
      assert.equal(asked.ask, 'oldRunStopped');
      assert.match(asked.screen, /last active 20 minutes ago/);
      assertLayout(asked.screen);
      assert.equal(drive(w, { oldRunStopped: true }).step, 'done');
      assert.deepEqual(localLocks(w), []);
    }
  }
});

test('a lock folder nobody can read names itself and stays', (t) => {
  const w = world(t);
  complete(w);
  const { deviceId, sheetId } = bindingOf(w);
  const { dir } = acquireLocalLock(sheetId, { deviceId, runId: OTHER_RUN }, locks(w));
  writeFileSync(join(dir, 'owner.json'), 'not json');
  w.tick(20);
  const result = drive(w, { oldRunStopped: true });
  assert.equal(result.step, 'blocked');
  assert.ok(result.screen.replaceAll('\\', '').includes(basename(dir)), result.screen);
  assert.ok(existsSync(dir));
});

test('a run that waited for the lock reads again before it writes', (t) => {
  const before = {
    'the first tab': (op) => op.op === 'addTab',
    'the first Sheet lock': (op) => op.op === 'appendRows' && op.records?.some((r) => r.key === 'lock'),
  };
  for (const [name, crash] of Object.entries(before)) {
    const w = world(t);
    assert.equal(drive(w, {}, { crash }).step, 'crashed', name);
    w.tick(20);
    // Read then. Another run finished the Sheet in the meantime.
    const stale = boundInput(w, { oldRunStopped: true });
    assert.equal(drive(w, { ...answered, oldRunStopped: true }).step, 'done', name);
    const next = planSetup(stale, env(w));
    assert.deepEqual([next.step, next.need, next.read], ['need', 'sheet', 'rows'], name);
    assert.equal(drive(w, {}, { runId: next.runId }).step, 'done', name);
  }
});

test('the setup skill declares its name and links only to files that exist', () => {
  const skill = readFileSync(new URL('../skills/tapjob-setup/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /^---\r?\nname: tapjob-setup\r?\ndescription: Use when /);
});

test('a setup run that was quiet for too long shows it is back before it writes or lets go', (t) => {
  for (const [name, person] of [['answers still to save', answered], ['nothing to save', {}]]) {
    const w = world(t);
    interrupted(w);
    const { sheetId, deviceId } = bindingOf(w);
    const [{ runId }] = localLocks(w);
    w.tick(20);
    const heartbeat = () => storeOf(w).profile.lock?.heartbeat;
    const saved = sheetOf(w).tabs.Profile.length;
    const first = planSetup(boundInput(w, { runId, ...person }), env(w));
    assert.equal(first.step, 'do', name);
    for (const op of first.ops) perform(w, op);
    assert.deepEqual([heartbeat(), sheetOf(w).tabs.Profile.length], [w.now(), saved], `${name}: only the lock`);
    assert.equal(planSetup(boundInput(w, { oldRunStopped: true }), env(w)).step, 'blocked', `${name}: nobody can take over now`);
    assert.equal(drive(w, answered, { runId }).step, 'done', name);

    // Taken over before it came back, it touches nothing.
    const other = world(t);
    interrupted(other);
    const old = localLocks(other)[0];
    other.tick(20);
    takeOverLocalLock(bindingOf(other).sheetId, old, { deviceId: old.deviceId, runId: OTHER_RUN }, locks(other));
    assert.notEqual(planSetup(boundInput(other, { runId: old.runId, ...person }), env(other)).step, 'do', name);
    assert.ok(sheetId && deviceId);
  }
});
