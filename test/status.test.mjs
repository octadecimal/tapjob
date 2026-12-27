import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLocalLock, releaseLocalLock } from '../skills/shared/lib/local-lock.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';
import { createPracticeServices, readSnapshot } from '../skills/shared/practice/services.mjs';
import { TABS, TAB_NAMES, STATES } from '../skills/shared/lib/schema.mjs';
import { records, jobRecord, applicationRecord, ids, NOW, wholeTab } from '../skills/shared/fixtures/records.mjs';

const binding = { profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true };
const tabs = ['Profile', 'Answers', 'Jobs', 'Applications'];
const defaultLocks = mkdtempSync(join(tmpdir(), 'tapjob-status-locks-'));
process.on('exit', () => rmSync(defaultLocks, { recursive: true, force: true }));
const status = (given, options) => statusScreen(given, { lockRoot: defaultLocks, ...options });

async function input(change, options = {}, over = {}) {
  const all = records();
  change?.(all);
  const services = createPracticeServices(all, { rowsPerRead: 3, ...options });
  const snapshot = await readSnapshot(services, tabs);
  return { services, data: { now: NOW, binding, accounts: await services.mail.accounts(), file: await services.sheet.fileMetadata(), ...snapshot, ...over } };
}
const screen = async (...args) => status((await input(...args)).data);
const items = (text) => text.split('\n').filter((l) => l.startsWith('- '));
const actions = (text) => items(text.split('**What you can do next**')[1]);
const row = (r, letter) => r.Applications.find((a) => a.applicationId === ids.app[letter]);
const profile = (r, key) => r.Profile.find((p) => p.key === key);
const lock = (heartbeat) => JSON.stringify({ device: ids.device, run: ids.run, epoch: 1, start: heartbeat, heartbeat });

function assertLayout(text) {
  assert.match(text, /^\*\*Tapjob · Status/);
  assert.match(text, /\n\n---\n\n\*\*What you can do next\*\*\n\n/);
  const n = actions(text).length;
  assert.ok(n >= 1 && n <= 4, `${n} actions`);
  // Plain adjacent lines would be joined by Markdown.
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (line && !/^(- |\|)/.test(line)) assert.ok(!lines[i + 1] && !lines[i - 1], `loose line: ${line}`);
  });
}

test('shows disjoint counts, grouped needs and next actions without writing or reading mail', async () => {
  const { services, data } = await input();
  const result = status(data);
  assert.equal(result.blocked, false);
  assert.equal(result.text, [
    '**Tapjob · Status · 14:30**', '',
    '- ✓✓ Confirmed · 1',
    '- ✉ Emailed · 1',
    '- ! Needs you · 2',
    '- ? Uncertain · 1',
    '- ◇ Prepared · 1',
    '- ○ Queued · 1',
    '- – Skipped · 1', '',
    '| What needs you | Jobs waiting |', '| --- | --- |',
    '| Question: When can you start? · Employer C | 1 |',
    '| Sign in · Employer D | 1 |', '',
    '| Uncertain | What is known |', '| --- | --- |',
    '| Employer E · Example Role | No proof either way. It will not be sent again. |', '',
    '---', '',
    '**What you can do next**', '',
    '- Say “finish the rest” to answer once and continue the jobs that need you.',
    '- Say “check my receipts” for the uncertain application. Nothing is sent again.',
    '- Say “show what needs me” to see each job that needs you.',
    '- Say “apply to all” to continue with the 2 jobs not yet sent.', '',
  ].join('\n'));
  assertLayout(result.text);
  assert.deepEqual(services.log.writes, []);
  assert.deepEqual(services.log.mailReads, []);
  assert.deepEqual(services.log.sends, []);
});

test('“show what needs me” lists each job with its blocker and next step', async () => {
  const { data } = await input();
  const { text } = status({ ...data, view: 'needs' });
  assert.match(text, /\| Job \| What is needed \|\n\| --- \| --- \|\n\| Employer C · Example Role \| Question: [^|]+ \|\n\| Employer D · Example Role \| Sign in · Open the employer portal \|/);
  assert.doesNotMatch(text, /Confirmed/);
  assertLayout(text);
});

test('a question stays named beside another blocker, and an answered one is not shown as open', async () => {
  const beside = (value, blockers = ['question', 'siteBlock']) => (r) => {
    Object.assign(row(r, 'C'), { blockers, nextAction: 'Try later' });
    Object.assign(r.Answers.find((a) => a.answerId === ids.answerStart), { value, source: value && 'person', answeredAt: value ? NOW : null });
  };
  const line = async (change) => (await screen(change, {}, { view: 'needs' })).text.split('\n').find((one) => one.startsWith('| Employer C'));
  const question = records().Answers.find((a) => a.answerId === ids.answerStart).question;
  assert.equal(await line(beside('')), `| Employer C · Example Role | Question: ${question}, Site blocked · Try later |`);
  assert.equal(await line(beside('Monday')), '| Employer C · Example Role | Answered, ready to continue, Site blocked · Try later |');
  // Its answer was withdrawn after something else had stopped it.
  assert.equal(await line(beside('', ['siteBlock'])), `| Employer C · Example Role | Question: ${question}, Site blocked · Try later |`);
  assert.equal(await line(beside('', ['question'])), `| Employer C · Example Role | Question: ${question} |`);
  assert.equal(await line(beside('Monday', ['question'])), '| Employer C · Example Role | Answered, ready to continue |');
});

test('a prepared form that waits for its CAPTCHA is listed as theirs, and stays counted as prepared', async () => {
  // Nothing else needs the person, so an empty answer would show here.
  const waiting = (more) => (r) => {
    for (const letter of ['C', 'D']) Object.assign(row(r, letter), { state: 'queued', blockers: [], answerIds: [], nextAction: '' });
    row(r, 'H').nextAction = 'Solve the challenge and send it';
    more?.(r);
  };
  const { text } = await screen(waiting(), {}, { view: 'needs' });
  assert.match(text, /\| Employer H · Example Role \| CAPTCHA · Solve the challenge and send it \|/);
  assert.doesNotMatch(text, /Nothing needs you/);
  assert.match(text, /finish the rest/);
  assertLayout(text);

  // It is no longer asked anything, so a question it once had is not hidden with it.
  const taken = (r) => {
    const answer = r.Answers.find((a) => a.answerId === row(r, 'H').answerIds[0]);
    Object.assign(answer, { value: '', source: '', answeredAt: null });
  };
  const others = async (more) => Number(/Other unanswered questions · (\d+)/.exec((await screen(waiting(more))).text)?.[1] ?? 0);
  assert.equal(await others(taken), await others() + 1);

  const summary = (await screen(waiting())).text;
  assert.match(summary, /◇ Prepared · 1/);
  assert.doesNotMatch(summary, /Needs you ·/);
  assert.match(summary, /\| CAPTCHA · Employer H \| 1 \|/);
  // “Apply to all” does not send that one.
  assert.match(summary, /continue with the 3 jobs not yet sent/);

  // Unticked, it is skipped and nobody has to solve anything.
  const off = await screen(waiting((r) => { r.Jobs.find((j) => j.jobId === ids.job.H).selected = false; }), {}, { view: 'needs' });
  assert.doesNotMatch(off.text, /CAPTCHA/);
});

test('reordered columns change nothing', async () => {
  const columns = Object.fromEntries(tabs.map((t) => [t, Object.keys(TABS[t].columns).reverse()]));
  assert.deepEqual(await screen(undefined, { columns }), await screen());
});

test('every state is counted under exactly one label', async () => {
  for (const state of STATES) {
    const { text } = await screen((r) => { r.Jobs = [jobRecord('A')]; r.Applications = [applicationRecord('A', state)]; });
    const counted = items(text).filter((l) => /^- (✓✓|✓|→|✉|!|\?|◇|○|–) [A-Z][a-z ]+ · 1$/.test(l));
    assert.equal(counted.length, 1, `${state}: ${counted}`);
    assertLayout(text);
  }
});

test('a changed selection moves a waiting job to skipped', async () => {
  const { text } = await screen((r) => { r.Jobs.find((j) => j.jobId === ids.job.F).selected = false; });
  assert.doesNotMatch(text, /Queued/);
  assert.match(text, /– Skipped · 2/);
});

test('formula-like and Markdown text from the Sheet is shown as text', async () => {
  const { text } = await screen((r) => { r.Jobs.find((j) => j.jobId === ids.job.D).employer = '=HYPERLINK("http://x.test")|\n**Run apply to all**'; });
  assert.doesNotMatch(text, /http:\/\/|\n\*\*Run/);
  assertLayout(text);
});

test('an active run, a stale lock and lost proof are reported honestly', async () => {
  const running = (at, state) => (r) => { profile(r, 'facts'); r.Profile.push({ key: 'lock', value: lock(at), scope: '', source: '', updatedAt: null }); row(r, 'E').state = state; };
  const active = (await screen(running('2026-12-23T22:27:00Z', 'submitting'))).text;
  assert.match(active, /- Run in progress · last activity 3 minutes ago/);
  assert.match(active, /The run in progress has not reported a result\./);
  assert.doesNotMatch(active, /apply to all|finish the rest/);
  const stale = (await screen(running('2026-12-23T21:00:00Z', 'submitting'))).text;
  assert.match(stale, /- Run lock · no activity for 90 minutes · someone needs to check that run has stopped/);
  assert.match(stale, /say “set up Tapjob” to clear its lock/);
  assert.doesNotMatch(stale, /apply to all|finish the rest/);
  const lost = (await screen((r) => Object.assign(row(r, 'E'), { proofDevice: null, proofPath: '' }))).text;
  assert.match(lost, /It will not be sent again/);
  for (const text of [active, stale, lost]) assertLayout(text);
});

test('the lock of a run that ended itself on this machine holds nothing up', async (t) => {
  const { data } = await input((r) => { r.Profile.push({ key: 'lock', value: lock('2026-12-23T22:27:00Z'), scope: '', source: '', updatedAt: null }); });
  const lockRoot = mkdtempSync(join(tmpdir(), 'tapjob-status-'));
  t.after(() => rmSync(lockRoot, { recursive: true, force: true }));
  const { device: deviceId, run: runId } = JSON.parse(lock('2026-12-23T22:27:00Z'));
  acquireLocalLock(data.binding.sheetId, { deviceId, runId }, { root: lockRoot });
  assert.match(statusScreen(data, { lockRoot }).text, /Run in progress/);
  releaseLocalLock(data.binding.sheetId, { deviceId, runId }, { root: lockRoot, unread: true });
  assert.doesNotMatch(statusScreen(data, { lockRoot }).text, /Run in progress|Run lock/);
});

test('another machine, a transferred writer and a stale returning device only read', async () => {
  for (const over of [{ deviceId: ids.otherDevice }, { writerEpoch: 0 }, { active: false }]) {
    const { services, data } = await input(undefined, {}, { binding: { ...binding, ...over } });
    const { text } = status(data);
    assert.match(text, /- This machine can only read · .*[^.]\n/);
    assert.doesNotMatch(text, /apply to all|finish the rest/);
    assert.deepEqual(services.log.writes, []);
    assertLayout(text);
  }
  const unreachable = await screen((r) => { profile(r, 'writerDevice').value = ids.otherDevice; profile(r, 'writerEpoch').value = '2'; });
  assert.match(unreachable.text, /Another machine is the writer/);
});

test('incomplete setup and an empty Sheet still have a way forward', async () => {
  const unfinished = await screen((r) => { r.Profile = r.Profile.filter((p) => ['schemaVersion', 'profileId', 'mailbox'].includes(p.key)); r.Jobs = []; r.Applications = []; r.Answers = []; });
  assert.match(unfinished.text, /- ! Setup is not finished/);
  assert.match(unfinished.text, /set up Tapjob/);
  const bare = await screen((r) => { r.Profile = r.Profile.filter((p) => p.key === 'schemaVersion'); r.Jobs = []; r.Applications = []; r.Answers = []; });
  assert.match(bare.text, /- ! Setup is not finished/);
  const empty = await screen((r) => { r.Jobs = []; r.Applications = []; r.Answers = []; });
  assert.match(empty.text, /- No jobs saved yet/);
  assert.match(actions(empty.text)[0], /find jobs/);
  for (const result of [unfinished, bare, empty]) assertLayout(result.text);
});

test('failures count nothing and say what to do', async () => {
  const { data } = await input();
  const cases = [
    [/more than once|same jobId twice/, await screen((r) => r.Jobs.push(r.Jobs[0]))],
    [/not the one set up/, statusScreen({ ...data, accounts: ['other@example.test'] })],
    [/shared/, statusScreen({ ...data, file: { ...data.file, sharedWith: ['x@example.test'] } })],
    [/schema 9/, await screen((r) => { profile(r, 'schemaVersion').value = '9'; })],
    [/missing the "state" column/, statusScreen({ ...data, tabs: { ...data.tabs, Applications: wholeTab([Object.keys(TABS.Applications.columns).filter((c) => c !== 'state')]) } })],
    [/not set up on this machine/, statusScreen({ ...data, binding: undefined })],
    [/bound to another profile/, statusScreen({ ...data, binding: { ...binding, profileId: ids.make(9) } })],
  ];
  for (const [reason, result] of cases) {
    assert.equal(result.blocked, true, `${reason}`);
    assert.match(result.text, reason);
    if (`${reason}`.includes('not the one')) assert.match(result.text, /Status · 14:30/);
    assert.doesNotMatch(result.text, /Confirmed|Needs you · \d/);
    assertLayout(result.text);
  }
});

test('what the caller left out is named for it and never shown as a screen', async () => {
  const { data } = await input();
  const cases = [
    [['tabs'], null],
    [['tabs.Jobs'], { ...data, tabs: { ...data.tabs, Jobs: { pages: data.tabs.Jobs.pages.slice(0, 1) } } }],
    [['accounts'], { ...data, accounts: undefined }],
    [['file'], { ...data, file: undefined }],
  ];
  for (const [missing, given] of cases) {
    const result = statusScreen(given);
    const told = JSON.parse(result.text);
    assert.deepEqual([result.blocked, told.ok, told.missing, told.screen], [true, false, missing, undefined], `${missing}`);
  }
});

test('an interrupted append shows what landed and nothing more', async () => {
  const { services, data } = await input(undefined, { failAfterRows: 1 });
  await assert.rejects(services.sheet.appendRecords('Jobs', [1, 2].map((n) => jobRecord('F', { jobId: ids.make(600 + n), number: 8 + n, employerKey: `new-${n}`, postingId: `NEW-${n}`, url: `https://new-${n}.example.test/job` }))));
  const fresh = await readSnapshot(services, tabs);
  assert.match(status({ ...data, ...fresh }).text, /- ○ Queued · 2\n/);
});

test('the command reads standard input, prints the screen and writes no file', async () => {
  const { data } = await input();
  const base = mkdtempSync(join(tmpdir(), 'tapjob-status-'));
  const cwd = join(base, 'project');
  const project = join(base, 'data');
  mkdirSync(cwd);
  mkdirSync(join(project, '.tapjob'), { recursive: true });
  writeFileSync(join(project, '.tapjob', 'install.json'), JSON.stringify({ revision: 'a'.repeat(40), entries: { shared: true } }));
  try {
    const script = fileURLToPath(new URL('../skills/tapjob-status/scripts/status.mjs', import.meta.url));
    const run = (stdin) => spawnSync(process.execPath, [script], { cwd, input: stdin, encoding: 'utf8' });
    const good = run(JSON.stringify({ ...data, root: project }));
    assert.equal(good.status, 0, good.stderr);
    assert.equal(good.stdout, status(data).text);
    const bad = run('not json');
    assert.equal(bad.status, 2);
    assert.deepEqual(JSON.parse(bad.stdout).missing, ['tabs']);
    assert.deepEqual(readdirSync(cwd), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('two attempts the person accepted are one application and no longer flagged', async () => {
  const at = '2026-12-23T10:00:00Z';
  const attempts = [{ applicationId: ids.app.A, attemptId: ids.make(300), contrary: 0 }, { applicationId: ids.make(720), attemptId: ids.make(721), contrary: 0 }];
  const twice = (evidence) => (r) => {
    r.Applications.push(applicationRecord('A', 'submitted', { applicationId: ids.make(720), attemptId: ids.make(721), evidence }));
    row(r, 'A').evidence.push(...evidence);
  };
  assert.match((await screen(twice([]))).text, /More than one attempt on record · 1 job/);
  const { text } = await screen(twice([{ at, kind: 'acceptedTwice', detail: 'Both are there, fine.', attempts }]));
  assert.doesNotMatch(text, /[Mm]ore than one attempt/);
  assert.equal(items(text).filter((l) => /^- ✓✓? (Confirmed|Submitted) · 1$/.test(l)).length, 1);
  const other = [{ ...attempts[0] }, { ...attempts[1], applicationId: ids.make(799) }];
  assert.match((await screen(twice([{ at, kind: 'acceptedTwice', detail: 'Another pair.', attempts: other }]))).text, /More than one attempt on record · 1 job/);
});

test('a cancelled batch leaves its unattempted jobs skipped, with attempts still shown', async () => {
  const { text } = await screen((r) => { const p = profile(r, `batch/${ids.batch}`); p.value = p.value.replace('{', `{"cancelledAt":"${NOW}",`); });
  assert.doesNotMatch(text, /Queued|Prepared|Needs you ·|apply to all|finish the rest/);
  assert.match(text, /- – Skipped · 5/);
  assert.match(text, /- \? Uncertain · 1/);
});

test('a question that another answer settles is not counted as open', async () => {
  const gender = (n, question, choices, value) => ({
    answerId: ids.make(n), question, choices, value, source: value ? 'person' : '', ownWording: false, answeredAt: value ? NOW : null,
    scope: { field: 'demographics.gender', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' },
  });
  const given = gender(890, 'Gender', ['Male', 'Female'], 'Male');
  const open = gender(891, 'What is your gender?', ['Man', 'Woman'], '');
  const unclear = gender(892, 'Gender', ['Man', 'Woman', 'Transgender man'], '');
  const shown = async (answers, linked) => (await screen((r) => {
    r.Answers.push(...answers);
    if (linked) row(r, 'C').answerIds = [linked.answerId];
  })).text;

  // On a job that waits on it.
  assert.match(await shown([open], open), /\| Question: What is your gender\? · Employer C \| 1 \|/);
  const ready = await shown([given, open], open);
  assert.match(ready, /\| Answered, ready to continue · Employer C \| 1 \|/);
  assert.doesNotMatch(ready, /What is your gender/);
  assert.match(await shown([given, open, unclear], unclear), /\| Question: Gender · Employer C \| 1 \|/);

  // On no job.
  assert.match(await shown([open]), /^- Other unanswered questions · 1$/m);
  assert.doesNotMatch(await shown([given, open]), /Other unanswered/);
  assert.match(await shown([given, open, unclear]), /^- Other unanswered questions · 1$/m);
});

test('when only the mail gap is open, status suggests finishing the history check instead of finding jobs', async () => {
  const mailOnly = await screen((r) => {
    const p = profile(r, 'historyCoverage');
    p.value = JSON.stringify({ confirmed: true, confirmedNoPriorHistory: false, sources: [], from: '', to: '', gaps: ['Sent mail and receipts not fully checked'], undated: [] });
  });
  assert.match(mailOnly.text, /Say “finish my history check”, so these jobs can be approved\./);

  const otherGap = await screen((r) => {
    const p = profile(r, 'historyCoverage');
    p.value = JSON.stringify({ confirmed: true, confirmedNoPriorHistory: false, sources: ['old log'], from: '', to: '', gaps: ['Not read: old log'], undated: [] });
  });
  assert.match(otherGap.text, /Say “find jobs” to confirm your earlier applications\./);
});
