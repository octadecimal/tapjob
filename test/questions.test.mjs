// What a parked job waits for: the reports, the next job and preparing must
// always agree, whatever is answered, corrected or withdrawn, and in any order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DECLINE, LEAVE_BLANK } from '../skills/shared/lib/answers.mjs';
import { openRun } from '../skills/shared/lib/context.mjs';
import { topicChoices, topicField } from '../skills/shared/lib/demographics.mjs';
import { isOpen, judge, needed, openQuestions } from '../skills/shared/lib/questions.mjs';
import { TABS } from '../skills/shared/lib/schema.mjs';
import { ids, jobRecord, NOW, resumeDigest } from '../skills/shared/fixtures/records.mjs';
import { readSnapshot } from '../skills/shared/practice/services.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { siteBlocks } from '../skills/tapjob-apply/lib/sites.mjs';
import { prepare } from '../skills/tapjob-apply/prepare/prepare.mjs';
import { createWorld, startRun, stopRun } from '../skills/tapjob-apply/submit/practice/world.mjs';
import { statusScreen } from '../skills/tapjob-status/scripts/status.mjs';

const LETTERS = ['A', 'B', 'C'];
const COUNTRY = { A: 'US', B: 'CA', C: 'US' };
const letterOf = (jobId) => LETTERS.find((l) => ids.job[l] === jobId);
const pick = (key, topic, label, options, required) => ({ key, label, type: 'select', meaning: `demographics.${topic}`, options, required, visible: true, value: '' });

// Ways a reading may not see the whole form. Each says only that itself, so
// `allSectionsChecked` stays true where the reading could have said so.
const PARTIAL = {
  signIn: { signIn: true }, registration: { registration: true }, tripped: { guardTripped: 1 }, unreadable: { unreadable: ['a frame'] },
  unknown: { unreadable: undefined }, unchecked: { allSectionsChecked: false }, empty: {},
};
// Prepares one job as far as it goes, without saving. `wall` is true for a sign-in
// without a form, or { how, sees } for a part of it: its first `sees` fields.
function prepared(store, letter, fields, now, wall = false, jurisdiction = COUNTRY[letter]) {
  const { how, sees = [] } = wall === true ? { how: 'signIn' } : wall || { sees: fields };
  const form = sees.map((f) => ({ about: 'applicant', ...structuredClone(f) }));
  const row = store.applications.find((r) => r.jobId === ids.job[letter]);
  const { url, title } = store.jobs.find((j) => j.jobId === ids.job[letter]);
  let answers = [...store.answers];
  const saved = [];
  for (let round = 1; round <= 5; round += 1) {
    const result = prepare({
      store: { ...store, answers }, applicationId: row.applicationId, now, accounts: ['person@example.test'], jurisdiction, channel: 'web', round,
      posting: { url, title, mentionsResume: false }, facts: [], files: { resume: { path: 'resume.pdf', digest: resumeDigest } },
      form: { url, allSectionsChecked: true, unreadable: [], completeForm: !wall, mentionsResume: false, ...PARTIAL[how], fields: form },
    });
    answers = [...answers, ...result.save.answers];
    saved.push(...result.save.answers);
    if (result.status !== 'fill') return { ...result, saved };
    for (const { key, op, value } of result.actions) {
      const at = form.find((f) => f.key === key);
      if (at.type === 'checkbox') at.checked = op === 'check';
      else at.value = op === 'set' ? value : '';
    }
  }
  throw new Error('did not settle');
}

const steps = {
  ...batch,
  prepareJob(input, env) {
    const context = openRun(input, env);
    if (!context.ok) return context;
    const result = prepared(context.store, input.letter, input.fields, env.now, input.wall, input.jurisdiction);
    const { applicationId } = context.store.applications.find((r) => r.jobId === ids.job[input.letter]);
    assert.ok(['parked', 'prepared'].includes(result.status), result.reasons.join());
    return { ok: true, status: result.status, appends: result.saved.map((record) => context.append('Answers', record)), updates: context.update('Applications', applicationId, result.changes) };
  },
};

async function inWorld(answers, body) {
  const world = createWorld({ steps, change: (r) => {
    r.Applications = [];
    r.Answers = structuredClone(answers);
    r.Profile = r.Profile.filter((p) => !p.key.startsWith('batch/'));
    r.Jobs = LETTERS.map((l) => jobRecord(l, { url: `https://${l.toLowerCase()}.example.test/job` }));
  } });
  try {
    await startRun(world, ids.run);
    const call = async (name, extra) => {
      const result = await world.step(name, extra);
      assert.notEqual(result.ok, false, `${name}: ${result.reason}`);
      await world.save(result);
      return result;
    };
    await call('offer', { listId: ids.list });
    const { batchId } = await call('approve', { listId: ids.list, mode: 'here' });
    await call('ready', { batchId });
    await body(world, call);
  } finally {
    world.cleanup();
  }
}

let next = 900;
const row = (topic, question, choices, value, scope = {}) => ({
  answerId: ids.make(next += 1), question, choices, value, source: value ? 'person' : '', ownWording: false, answeredAt: value ? NOW : null,
  scope: { field: topic ? `demographics.${topic}` : 'demographics', jurisdiction: 'any', recipient: 'any', reuse: 'reusable', ...scope },
});
// By hand, as a person might in the Sheet itself.
async function write(world, answerId, value) {
  const at = (await world.store()).answers.find((a) => a.answerId === answerId);
  await world.services.sheet.updateCells([{ tab: 'Answers', row: at._row, column: Object.keys(TABS.Answers.columns).indexOf('value'), value }]);
}
const GENDER = ['Male', 'Female'];
const visible = (store, letter) => openQuestions(store).filter(({ rows }) => rows.some((r) => r.jobId === ids.job[letter])).map(({ answer }) => answer.answerId);
const rowOf = (store, letter) => store.applications.find((r) => r.jobId === ids.job[letter]);
// Hands out and prepares jobs until none is left. One that is ready is set aside
// for a CAPTCHA, as in Away. `wall` says how much of the form is seen, and
// `wish` what else to give `next`.
async function drain(world, call, forms, wall = () => false, wish = () => ({}), named = () => {}) {
  const seen = [];
  for (let i = 0; i < 40; i += 1) {
    const wished = wish(await world.store());
    const given = await call('next', { mode: 'here', ...wished });
    // A job that was asked for comes first, or is said to wait.
    if (given.job && wished.applicationId && !wished.answerId) assert.equal(given.job.applicationId === wished.applicationId, given.notDue === undefined);
    if (given.job && given.job.applicationId === wished.applicationId) named();
    if (given.done) return seen;
    if (given.waitSeconds) {
      world.time += given.waitSeconds * 1000;
      continue;
    }
    const letter = letterOf(given.job.jobId);
    const before = await world.store();
    // Another question may be settled by a fact since, so its job is looked at once.
    const asked = rowOf(before, letter).state === 'parked' ? judge(before, rowOf(before, letter)).open.filter((one) => !one.unseen).map(({ answer }) => answer.scope.field) : [];
    assert.deepEqual(asked.filter((field) => field.startsWith('demographics.')), [], 'released with an open question');
    seen.push(letter);
    const { status } = await call('prepareJob', { letter, fields: forms[letter], wall: await wall(letter, before) });
    if (status === 'prepared') await call('park', { applicationIds: [given.job.applicationId], blocker: 'captcha', nextAction: 'Solve it' });
  }
  throw new Error('jobs were handed out without end');
}

test('a disagreement in one country holds only the jobs there', () => inWorld([row('gender', 'Gender', GENDER, 'Male'), row('gender', 'Gender', GENDER, 'Female', { jurisdiction: 'US' })], async (world, call) => {
  const forms = Object.fromEntries(LETTERS.map((l) => [l, [pick('g', 'gender', 'What is your gender?', ['Man', 'Woman'], false)]]));
  await drain(world, call, forms);
  const store = await world.store();
  assert.deepEqual(LETTERS.map((l) => rowOf(store, l).blockers), [['question'], ['captcha'], ['question']]);
  const { questions } = await call('report', {});
  assert.deepEqual([questions.length, questions[0].jobIds.sort(), questions[0].differs.length], [1, [ids.job.A, ids.job.C].sort(), 2]);
  // Withdrawing one of them ends it, although no answer is newer than the park.
  await write(world, store.answers[1].answerId, '');
  assert.deepEqual((await call('report', {})).questions, []);
  assert.deepEqual((await drain(world, call, forms)).sort(), ['A', 'C']);
  assert.deepEqual(LETTERS.map((l) => rowOf(store, l) && true), [true, true, true]);
  assert.ok((await world.store()).applications.every((r) => r.blockers.join() === 'captcha'));
}));

test('a disagreement that changed is asked anew, and the old question is gone', () => inWorld([row('gender', 'Gender', GENDER, 'Male'), row('gender', 'Gender now', [...GENDER, 'Other'], 'Female')], async (world, call) => {
  const forms = Object.fromEntries(LETTERS.map((l) => [l, [pick('g', 'gender', 'What is your gender?', ['Man', 'Woman'], true)]]));
  await drain(world, call, forms);
  const [first] = (await call('report', {})).questions;
  const { answers } = await world.store();
  await call('answer', { answerId: answers[1].answerId, value: 'Other', replace: true });
  // The jobs are not taken for answered: preparing asks about what differs now.
  assert.equal((await call('report', {})).questions.length, 0);
  // One job asks, and the others wait on the same question.
  assert.deepEqual(await drain(world, call, forms), ['A']);
  const { questions } = await call('report', {});
  assert.deepEqual(questions.map((q) => [q.answerId === first.answerId, q.differs.map((one) => one.value), q.jobIds.length]), [[false, ['Male', 'Other'], 3]]);
  await call('answer', { answerId: questions[0].answerId, value: 'Man' });
  assert.deepEqual((await drain(world, call, forms)).sort(), LETTERS);
  assert.deepEqual((await call('report', {})).questions, []);
}));

test('an answer for one application can be given for all, and only then serves others', () => inWorld([row('', 'Optional demographic questions', [], LEAVE_BLANK)], async (world, call) => {
  const field = (required) => [pick('g', 'gender', 'Gender', GENDER, required)];
  const forms = { A: field(true), B: field(true), C: field(false) };
  await drain(world, call, forms);
  const { questions } = await call('report', {});
  assert.deepEqual(questions.map((q) => [q.jobIds, q.also, Boolean(q.note)]), [[[ids.job.A], [], true], [[ids.job.B], [], true]]);
  const id = questions[0].answerId;
  for (const value of [LEAVE_BLANK, DECLINE]) assert.match((await world.step('answer', { answerId: id, value })).reason, /does not allow leaving it blank/);
  const once = await call('answer', { answerId: id, value: 'Male' });
  assert.deepEqual(once.jobs.map((j) => [j.jobId, j.stillWaiting]), [[ids.job.A, []]]);
  assert.deepEqual((await call('report', {})).questions.map((q) => q.jobIds), [[ids.job.B]]);
  const all = await call('answer', { answerId: id, value: 'Male', replace: true, reuse: true });
  assert.deepEqual([all.jobs.map((j) => j.jobId), all.settled], [[ids.job.B], [questions[1].answerId]]);
  assert.deepEqual((await drain(world, call, forms)).sort(), ['A', 'B']);
  assert.equal((await world.step('answer', { answerId: id, value: 'Male', replace: true, reuse: true })).ok, false, 'it already serves all');

  // Taken back, it is asked for that one application again, and answered for it alone.
  await write(world, id, '');
  await call('prepareJob', { letter: 'A', fields: forms.A });
  assert.deepEqual((await call('report', {})).questions.map((q) => [q.answerId, q.jobIds, Boolean(q.note)]), [[id, [ids.job.A], true]]);
  await call('answer', { answerId: id, value: 'Female' });
  const { scope } = (await world.store()).answers.find((a) => a.answerId === id);
  assert.deepEqual([scope.reuse, scope.applicationId, scope.recipient], ['application', rowOf(await world.store(), 'A').applicationId, ['employer-a']]);
}));

test('a job asked for by name still waits for its open question', () => inWorld([], async (world, call) => {
  const field = (required) => [pick('g', 'gender', 'Gender', GENDER, required)];
  const forms = { A: field(true), B: field(false), C: field(false) };
  await drain(world, call, forms);
  const store = await world.store();
  const { applicationId } = rowOf(store, 'B');
  const [question] = (await call('report', {})).questions;
  assert.equal(question.jobIds.length, 3);
  const early = await call('next', { mode: 'here', applicationId });
  assert.deepEqual([early.done, early.notDue], [true, applicationId]);
  await call('answer', { answerId: question.answerId, value: 'Male' });
  world.later(1 / 20);
  assert.equal((await call('next', { mode: 'here', applicationId })).job.applicationId, applicationId);
}));

test('a short stop hands out what an answer changed, and nothing else again', () => inWorld([], async (world, call) => {
  const forms = { A: [pick('g', 'gender', 'Gender', GENDER, false)], B: [], C: [pick('v', 'veteran', 'Are you a veteran?', ['Yes', 'No'], false)] };
  await drain(world, call, forms);
  const pause = async (id) => {
    const continues = world.runId;
    await stopRun(world);
    world.later(1 / 20);
    await startRun(world, ids.make(id));
    return continues;
  };
  const wish = (continues) => () => ({ continues });
  // First a new sitting, which looks at the CAPTCHA of B once more.
  await pause(7801);
  assert.deepEqual(await drain(world, call, forms), ['B']);
  let last = await pause(7802);
  assert.deepEqual(await drain(world, call, forms, undefined, wish(last)), []);
  const gender = (await world.store()).answers.find((a) => a.scope.field === 'demographics.gender');
  await call('answer', { answerId: gender.answerId, value: 'Male' });
  // The site asks to sign in, so A still waits, for that and not for its answer.
  assert.deepEqual(await drain(world, call, forms, () => true, wish(last)), ['A']);
  last = await pause(7803);
  assert.deepEqual(await drain(world, call, forms, undefined, wish(last)), []);
}));

test('a short stop does not bring back a job whose sign-in kept a changed disagreement from being asked', () => inWorld([row('gender', 'Gender', GENDER, 'Male'), row('gender', 'Gender now', [...GENDER, 'Other'], 'Female')], async (world, call) => {
  const forms = { A: [pick('g', 'gender', 'What is your gender?', ['Man', 'Woman'], true)], B: [], C: [] };
  await drain(world, call, forms);
  await call('answer', { answerId: (await world.store()).answers[1].answerId, value: 'Other', replace: true });
  assert.deepEqual(await drain(world, call, forms, () => true), ['A']);
  const continues = world.runId;
  await stopRun(world);
  world.later(1 / 20);
  await startRun(world, ids.make(7804));
  // B and C were not tried since they were parked. A was.
  assert.deepEqual(await drain(world, call, forms, undefined, () => ({ continues })), ['B', 'C']);
}));

test('a site to try again brings its job only when its question is answered', () => inWorld([], async (world, call) => {
  const forms = { A: [pick('g', 'gender', 'Gender', GENDER, false)], B: [], C: [] };
  await drain(world, call, forms);
  await call('block', { site: 'a.example.test' });
  const { applicationId } = rowOf(await world.store(), 'A');
  await call('park', { applicationIds: [applicationId], blocker: 'siteBlock', nextAction: 'Later' });
  const ask = { mode: 'here', retrySite: 'a.example.test', applicationId };
  // The question stays visible while the site rests, and after.
  assert.equal((await call('report', {})).questions.length, 1);
  const first = await call('next', ask);
  assert.deepEqual([first.done, first.notDue], [true, applicationId]);
  assert.deepEqual(rowOf(await world.store(), 'A').blockers, ['question']);
  const { questions } = await call('report', {});
  await call('answer', { answerId: questions[0].answerId, value: 'Male' });
  assert.deepEqual(await drain(world, call, forms), ['A']);
}));

test('parking a job again for something else changes nothing about its question', async () => {
  const forms = { A: [pick('g', 'gender', 'Gender', GENDER, true)], B: [], C: [] };
  const parkA = async (world, call, blocker = 'siteBlock') => call('park', { applicationIds: [rowOf(await world.store(), 'A').applicationId], blocker, nextAction: 'Try later' });
  const noted = async (world) => rowOf(await world.store(), 'A').evidence.findLast((e) => e.kind === 'waiting');
  const retry = { mode: 'here', retrySite: 'a.example.test' };
  // Parked again before and after the answer, and also once it was handed out.
  for (const when of ['before', 'after', 'handed out']) {
    await inWorld([], async (world, call) => {
      await drain(world, call, forms);
      const note = await noted(world);
      if (when === 'before') await parkA(world, call);
      const { questions: [question] } = await call('report', {});
      await call('answer', { answerId: question.answerId, value: 'Male' });
      if (when === 'handed out') {
        world.later(1 / 20);
        assert.equal((await call('next', { mode: 'here' })).job.jobId, ids.job.A);
        await call('block', { site: 'a.example.test' });
      }
      if (when !== 'before') await parkA(world, call);
      await parkA(world, call);
      assert.deepEqual(await noted(world), note, when);
      const { screen } = await call('report', {});
      assert.match(screen, /Ready to try again · Employer A/, when);
      assert.doesNotMatch(screen, /Decide:|Question:/, when);
      world.later(1 / 20);
      assert.equal((await call('next', retry)).job?.jobId, ids.job.A, when);
    });
  }
  // What no answer settles keeps its own words.
  await inWorld([row('gender', 'Gender', GENDER, 'Male')].map((a) => ({ ...a, scope: { ...a.scope, field: 'startDate' }, choices: [], value: LEAVE_BLANK })), async (world, call) => {
    await drain(world, call, { ...forms, A: [{ key: 's', label: 'Start date', type: 'text', meaning: 'startDate', required: true, visible: true, value: '' }] });
    await parkA(world, call);
    const decide = /Decide: You chose to leave this blank, but it is required.*Start date/;
    assert.match((await call('report', {})).screen, decide);
    // A sign-in in the way does not take it off the screen either.
    await call('prepareJob', { letter: 'A', fields: [], wall: true });
    assert.match((await call('report', {})).screen, decide);
  });
});

test('a reading that did not see the whole form keeps what was asked before, and adds to it', async () => {
  const one = pick('g', 'gender', 'Gender', GENDER, true);
  const two = pick('v', 'veteran', 'Are you a veteran?', ['Yes', 'No'], true);
  const three = pick('r', 'race', 'Race', ['White', 'Asian'], true);
  const start = { key: 's', label: 'Start date', type: 'text', meaning: 'startDate', required: true, visible: true, value: '' };
  for (const how of Object.keys(PARTIAL)) {
    await inWorld([], async (world, call) => {
      const labels = async () => {
        const store = await world.store();
        return openQuestions(store).map(({ answer }) => answer.question).sort();
      };
      const noted = async () => rowOf(await world.store(), 'A').evidence.findLast((e) => e.kind === 'waiting')?.asks.length;
      const A = [one, start, two];
      await drain(world, call, { A, B: [], C: [] });
      const all = ['Are you a veteran?', 'Gender', 'Start date'];
      assert.deepEqual(await labels(), all, how);
      const { answerIds } = rowOf(await world.store(), 'A');
      for (const sees of how === 'empty' ? [[]] : [[], [one], [two, start]]) {
        await call('prepareJob', { letter: 'A', fields: A, wall: { how, sees } });
        assert.deepEqual([await labels(), await noted()], [all, 3], `${how}, ${sees.length} seen`);
        const row = rowOf(await world.store(), 'A');
        assert.deepEqual(answerIds.filter((id) => !row.answerIds.includes(id)), [], how);
      }
      if (how === 'empty') return;
      // A later step asks something more.
      await call('prepareJob', { letter: 'A', fields: A, wall: { how, sees: [three] } });
      assert.deepEqual([await labels(), await noted()], [[...all, 'Race'].sort(), 4], how);
      const row = rowOf(await world.store(), 'A');
      assert.deepEqual(answerIds.filter((id) => !row.answerIds.includes(id)), [], how);
      // The whole form without the first question no longer asks it.
      await call('prepareJob', { letter: 'A', fields: [two, start, three] });
      assert.deepEqual([await labels(), await noted()], [['Are you a veteran?', 'Race', 'Start date'], 3], how);
    });
  }
});

test('a field that is read again counts as it is now, also when the rest is not seen', () => inWorld([], async (world, call) => {
  const work = { ...pick('w', '', 'Are you authorized to work here?', ['Yes', 'No'], true), meaning: 'workAuthorization' };
  const start = { key: 's', label: 'Start date', type: 'text', meaning: 'startDate', required: true, visible: true, value: '' };
  const forms = { A: [start, work], B: [], C: [] };
  const said = async () => {
    const store = await world.store();
    return needed(store, rowOf(store, 'A'), 'Ready');
  };
  const country = 'Decide: Confirm which country this job is in: Are you authorized to work here?';
  await call('prepareJob', { letter: 'A', fields: forms.A, jurisdiction: '' });
  assert.deepEqual(await said(), ['Question: Start date', country]);
  await call('prepareJob', { letter: 'A', fields: forms.A, wall: { how: 'unreadable', sees: [start] } });
  assert.deepEqual(await said(), ['Question: Start date', country, 'capability']);
  await call('prepareJob', { letter: 'A', fields: forms.A, wall: { how: 'unreadable', sees: [work] } });
  assert.deepEqual((await said()).sort(), ['Question: Are you authorized to work here?', 'Question: Start date', 'capability']);
  // Answered, it is handed out once, though a part stays unread.
  await drain(world, call, forms, () => ({ how: 'unreadable', sees: [] }));
  for (const { answer, rows } of openQuestions(await world.store())) {
    assert.equal(rows.length, 1);
    await call('answer', { answerId: answer.answerId, value: answer.choices[0] ?? 'Monday' });
  }
  assert.deepEqual(await drain(world, call, forms, () => ({ how: 'unreadable', sees: forms.A })), ['A']);
  assert.deepEqual(await said(), ['capability']);
}));

test('a disagreement stays shown when one side is withdrawn and another answer disagrees', () => inWorld([], async (world, call) => {
  const start = (value) => ({ ...row('', 'Start date', [], value), scope: { field: 'startDate', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' } });
  const [monday, friday, sunday] = ['Monday', 'Friday', 'Sunday'].map(start);
  await world.services.sheet.appendRecords('Answers', [monday, friday]);
  await call('prepareJob', { letter: 'A', fields: [{ key: 's', label: 'Start date', type: 'text', meaning: 'startDate', required: true, visible: true, value: '' }] });
  const said = async () => {
    const store = await world.store();
    return needed(store, rowOf(store, 'A'), 'Ready');
  };
  const decide = ['Decide: Saved answers disagree, so say which is right: Start date'];
  assert.deepEqual(await said(), decide);
  await world.services.sheet.appendRecords('Answers', [sunday]);
  await write(world, monday.answerId, '');
  assert.deepEqual(await said(), decide);
  await write(world, sunday.answerId, '');
  assert.deepEqual(await said(), ['Ready']);
}));

test('a question of a part that is gone keeps no job back: the next run reads the form again', () => inWorld([], async (world, call) => {
  const forms = { A: [pick('g', 'gender', 'Gender', GENDER, true), pick('r', 'race', 'Race', ['White', 'Asian'], true)], B: [], C: [] };
  const again = async (n) => {
    await stopRun(world);
    world.later(1);
    await startRun(world, ids.make(n));
  };
  await drain(world, call, forms);
  await again(7820);
  assert.ok(!(await drain(world, call, forms)).includes('A'), 'it would only ask the same again');
  await call('prepareJob', { letter: 'A', fields: forms.A, wall: true });
  forms.A = [forms.A[1]];
  assert.equal(visible(await world.store(), 'A').length, 2);
  await again(7821);
  // Once for each run, also when it still cannot be read.
  assert.deepEqual((await drain(world, call, forms, () => true)).filter((l) => l === 'A'), ['A']);
  assert.equal(visible(await world.store(), 'A').length, 2);
  await again(7822);
  assert.deepEqual((await drain(world, call, forms)).filter((l) => l === 'A'), ['A']);
  assert.deepEqual(openQuestions(await world.store()).map(({ answer }) => answer.question), ['Race']);
  await again(7823);
  assert.ok(!(await drain(world, call, forms)).includes('A'));
}));

test('a hidden field that is required or filled in keeps no earlier question', () => inWorld([], async (world, call) => {
  const gender = pick('g', 'gender', 'Gender', GENDER, true);
  const start = { key: 's', label: 'Start date', type: 'text', meaning: 'startDate', required: true, visible: true, value: '' };
  const said = async () => {
    const store = await world.store();
    return needed(store, rowOf(store, 'A'), 'Ready');
  };
  for (const hidden of [{ required: true, value: '' }, { required: false, value: 'prefilled' }]) {
    const extra = { key: 'h', label: 'More', type: 'text', meaning: 'question.more', visible: false, ...hidden };
    await call('prepareJob', { letter: 'A', fields: [gender, start, extra] });
    assert.deepEqual(await said(), ['Question: Gender', 'Question: Start date', 'capability']);
    await call('prepareJob', { letter: 'A', fields: [start, extra] });
    assert.deepEqual(await said(), ['Question: Start date', 'capability']);
    // The field that asked is hidden now.
    await call('prepareJob', { letter: 'A', fields: [{ ...gender, required: false, visible: false }, { ...start, required: false, visible: false }, extra] });
    assert.deepEqual(await said(), ['capability']);
  }
}));

test('a field that is read again is known by what it asks and where, not by its answer', () => inWorld([], async (world, call) => {
  const boxes = ['White', 'Black', 'Asian'].map((label, i) => ({ key: `b${i}`, label, type: 'checkbox', meaning: 'demographics.race', question: 'Race', group: 1, required: i === 0, visible: true, checked: false }));
  const travel = { key: 't', label: 'I can travel', type: 'checkbox', meaning: 'question.travel', required: true, visible: true, checked: false };
  const start = { key: 's', label: 'Start date', type: 'text', meaning: 'startDate', required: true, visible: true, value: '' };
  const said = async () => {
    const store = await world.store();
    return needed(store, rowOf(store, 'A'), 'Ready').sort();
  };
  const part = async (sees) => call('prepareJob', { letter: 'A', fields: [], wall: { how: 'unreadable', sees } });
  await call('prepareJob', { letter: 'A', fields: [...boxes, travel, start] });
  assert.deepEqual(await said(), ['Question: I can travel', 'Question: Race', 'Question: Start date']);
  // The person ticked these on the form. The rest was not seen, so it stays.
  await part([{ ...boxes[0], checked: true, byPerson: true }, boxes[1], boxes[2], { ...travel, checked: true, byPerson: true }]);
  assert.deepEqual(await said(), ['Question: Start date', 'capability']);
  // Another row holds the answer to this one.
  await world.services.sheet.appendRecords('Answers', [{ ...row('', 'When can you start?', [], 'Monday'), scope: { field: 'startDate', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' } }]);
  await part([start]);
  assert.deepEqual(await said(), ['capability']);
  const [{ asks }] = rowOf(await world.store(), 'A').evidence.filter((e) => e.kind === 'waiting').concat({ asks: [] });
  assert.deepEqual(asks, []);
}));

test('a field settles an earlier question only when it asks the same thing about the same person', () => inWorld([], async (world, call) => {
  const text = (key, over) => ({ key, label: 'Full Name', type: 'text', meaning: 'fullName', required: true, visible: true, value: '', ...over });
  const said = async () => {
    const store = await world.store();
    return needed(store, rowOf(store, 'A'), 'Ready').sort();
  };
  const part = async (...sees) => call('prepareJob', { letter: 'A', fields: [], wall: { how: 'unreadable', sees } });
  const mine = text('n', { pageTitle: ['Step 1'] });
  const theirs = text('r', { pageTitle: ['Reference 1'] });
  await call('prepareJob', { letter: 'A', fields: [mine, theirs] });
  assert.deepEqual(await said(), ['Question: Full Name', 'Question: Reference 1: Full Name']);
  // Only the first step is read again, with the applicant's name typed by hand.
  await world.services.sheet.appendRecords('Answers', [{ ...row('', 'Full Name', [], 'Sam Example'), scope: { field: 'fullName', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' } }]);
  await part(mine);
  assert.deepEqual(await said(), ['Question: Reference 1: Full Name', 'capability']);
  // The same label under another heading, with another meaning or other options.
  const team = { ...pick('t', '', 'Which team', ['Red', 'Blue'], true), meaning: 'question.team', section: 'Work' };
  await call('prepareJob', { letter: 'A', fields: [mine, team] });
  assert.deepEqual(await said(), ['Question: Which team']);
  for (const over of [{ section: 'Play' }, { meaning: 'question.colour' }, { options: ['Red', 'Blue', 'Green'] }, { pageTitle: ['Step 2'] }]) {
    await part({ ...team, ...over, required: false });
    assert.deepEqual(await said(), ['Question: Which team', 'capability'], JSON.stringify(over));
  }
  await part({ ...team, required: false });
  assert.deepEqual(await said(), ['capability']);
}));

test('an answer about somebody else is never given for every form', () => inWorld([], async (world, call) => {
  const fields = [{ ...pick('g', 'gender', 'Gender', GENDER, true), section: 'Spouse' }];
  await call('prepareJob', { letter: 'A', fields });
  const [{ answerId }] = (await call('report', {})).questions;
  const refused = await world.step('answer', { answerId, value: 'Male', reuse: true });
  assert.deepEqual([refused.ok, refused.reason], [false, 'That is about somebody else, so its answer serves this application only.']);
  await call('answer', { answerId, value: 'Male' });
  await call('prepareJob', { letter: 'B', fields });
  await call('prepareJob', { letter: 'C', fields: [pick('g', 'gender', 'Gender', GENDER, true)] });
  assert.deepEqual(openQuestions(await world.store()).map(({ answer }) => answer.question).sort(), ['Gender', 'Spouse: Gender']);
}));

test('answers that differ only in their spaces do not disagree', () => inWorld([], async (world, call) => {
  const start = (value) => ({ ...row('', 'Start date', [], value), scope: { field: 'startDate', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' } });
  const [one, two] = [start('In May'), start('In June')];
  await world.services.sheet.appendRecords('Answers', [one, two]);
  await call('prepareJob', { letter: 'A', fields: [{ key: 's', label: 'Start date', type: 'text', meaning: 'startDate', required: true, visible: true, value: '' }] });
  await write(world, two.answerId, ' in  may');
  const store = await world.store();
  assert.deepEqual(needed(store, rowOf(store, 'A'), 'Ready'), ['Ready']);
}));

test('a question linked by hand is asked, whatever its form was noted to ask', () => inWorld([row('veteran', 'Are you a veteran?', ['Yes', 'No'], '')], async (world, call) => {
  const forms = { A: [pick('g', 'gender', 'Gender', GENDER, true)], B: [], C: [] };
  await drain(world, call, forms);
  const store = await world.store();
  const [veteran, gender] = store.answers.map((a) => a.answerId);
  await call('park', { applicationIds: [rowOf(store, 'A').applicationId], blocker: 'question', nextAction: 'Answer', answerIds: [veteran] });
  assert.deepEqual(visible(await world.store(), 'A').sort(), [veteran, gender].sort());
  await call('answer', { answerId: gender, value: 'Male' });
  assert.deepEqual(visible(await world.store(), 'A'), [veteran]);
  await call('answer', { answerId: veteran, value: 'No' });
  assert.deepEqual(await drain(world, call, forms), ['A']);
}));

test('a job parked by an earlier version is judged for the country its answers name', () => inWorld([
  row('gender', 'Gender', GENDER, 'Male', { jurisdiction: 'US' }), row('gender', 'Gender', GENDER, '', { jurisdiction: 'US' }), row('gender', 'Gender', GENDER, '', { jurisdiction: 'CA' }),
], async (world, call) => {
  const { answers } = await world.store();
  for (const [letter, at] of [['A', 1], ['B', 2]]) {
    await call('park', { applicationIds: [rowOf(await world.store(), letter).applicationId], blocker: 'question', nextAction: 'Answer', answerIds: [answers[at].answerId] });
  }
  const store = await world.store();
  assert.deepEqual(['A', 'B'].map((l) => [visible(store, l), judge(store, rowOf(store, l)).due]), [[[], true], [[answers[2].answerId], false]]);
}));

test('a sign-in in the way does not make up what an earlier version left unsaid', () => inWorld([], async (world, call) => {
  const forms = { A: [pick('g', 'gender', 'Gender', GENDER, true)], B: [], C: [] };
  await world.services.sheet.appendRecords('Answers', [row('', 'Optional demographic questions', [], LEAVE_BLANK)]);
  await drain(world, call, forms);
  const forget = async () => {
    const at = rowOf(await world.store(), 'A');
    await world.services.sheet.updateCells([{ tab: 'Applications', row: at._row, column: Object.keys(TABS.Applications.columns).indexOf('evidence'), value: JSON.stringify(at.evidence.filter((e) => e.kind !== 'waiting')) }]);
  };
  await forget();
  const [question] = visible(await world.store(), 'A');
  assert.ok(question, 'asked because the form takes no blank, so the standing choice does not settle it');
  await call('prepareJob', { letter: 'A', fields: forms.A, wall: true });
  assert.ok(!rowOf(await world.store(), 'A').evidence.some((e) => e.kind === 'waiting'));
  assert.deepEqual(visible(await world.store(), 'A'), [question]);
  // Answered, handed out, and stopped again: a new answer brings it back once more.
  await call('park', { applicationIds: [rowOf(await world.store(), 'A').applicationId], blocker: 'question', nextAction: 'Answer' });
  for (const value of ['Male', 'Female']) {
    await call('answer', { answerId: question, value, replace: true });
    assert.deepEqual(await drain(world, call, forms, () => true), ['A'], value);
    await call('park', { applicationIds: [rowOf(await world.store(), 'A').applicationId], blocker: 'question', nextAction: 'Answer' });
  }
}));

test('a sign-in in the way, with no country known, keeps what the form asked and where', () => inWorld([row('gender', 'Gender', GENDER, 'Male', { jurisdiction: 'US' }), row('gender', 'Gender', GENDER, 'Female', { jurisdiction: 'US' })], async (world, call) => {
  await drain(world, call, { A: [pick('g', 'gender', 'Gender', GENDER, true)], B: [], C: [] });
  const note = async () => {
    const { at, asks, ...rest } = rowOf(await world.store(), 'A').evidence.findLast((e) => e.kind === 'waiting');
    return at && { ...rest, asks: asks.map(({ unseen, ...ask }) => ask) };
  };
  const before = await note();
  await call('prepareJob', { letter: 'A', fields: [], wall: true, jurisdiction: '' });
  assert.deepEqual(await note(), before);
  assert.equal(visible(await world.store(), 'A').length, 1);
}));

test('an answer given for every form takes the place of the choice to leave that topic blank', async () => {
  for (const [choice, options] of [[LEAVE_BLANK, GENDER], [DECLINE, GENDER], ['Decline to answer', [...GENDER, 'Decline to answer']]]) {
    await inWorld([row('gender', 'What is your gender?', options, choice), row('gender', 'Gender identity', options, choice, { jurisdiction: 'US' }), row('race', 'Race', ['White', 'Asian'], LEAVE_BLANK), row('', 'Optional demographic questions', [], LEAVE_BLANK)], async (world, call) => {
      const forms = { A: [pick('g', 'gender', 'Gender', GENDER, true)], B: [pick('g', 'gender', 'Your gender', ['Man', 'Woman'], false)], C: [pick('g', 'gender', 'Your gender', ['Man', 'Woman'], true), pick('r', 'race', 'Race', ['White', 'Asian'], false)] };
      await drain(world, call, forms);
      const { answers } = await world.store();
      const { questions } = await call('report', {});
      assert.deepEqual(questions.map((q) => q.jobIds[0]), [ids.job.A, ids.job.C], choice);
      // For this application alone, the choice stays.
      const once = await call('answer', { answerId: questions[0].answerId, value: 'Male' });
      assert.equal(once.retired, undefined);
      const kept = (await world.store()).answers.slice(0, 4).map((a) => a.value);
      assert.deepEqual(kept, answers.slice(0, 4).map((a) => a.value));
      const all = await call('answer', { answerId: questions[0].answerId, value: 'Male', replace: true, reuse: true });
      assert.deepEqual(all.retired, answers.slice(0, 2).map(({ answerId, question, value }) => ({ answerId, question, value })), choice);
      const after = await world.store();
      assert.deepEqual(after.answers.slice(0, 4).map((a) => a.value), ['', '', LEAVE_BLANK, LEAVE_BLANK]);
      const report = await call('report', {});
      assert.deepEqual(report.questions, [], choice);
      assert.deepEqual((await drain(world, call, forms)).sort(), ['A', 'C']);
      assert.doesNotMatch((await call('report', {})).screen, /disagree|Question:/);
      // The retired rows are no open questions either.
      const { answers: now } = await world.store();
      assert.deepEqual(now.filter((a) => isOpen(now, a)), []);
    });
  }
});

test('a standing choice taken back is not a question', () => inWorld([row('', 'Optional demographic questions', [], DECLINE)], async (world, call) => {
  const forms = Object.fromEntries(LETTERS.map((l) => [l, [pick('g', 'gender', 'Gender', [...GENDER, 'Prefer not to say'], false)]]));
  await drain(world, call, forms);
  const { answers } = await world.store();
  assert.deepEqual(LETTERS.map((l) => l && answers.length), [1, 1, 1]);
  await write(world, answers[0].answerId, '');
  const report = await call('report', {});
  assert.deepEqual(report.questions, []);
  assert.doesNotMatch(report.screen, /Question:/);
  assert.equal(isOpen((await world.store()).answers, (await world.store()).answers[0]), false);
}));

// Repeatable numbers from a seed.
const dice = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const FORMS = [
  ['gender', 'Gender', ['Male', 'Female']], ['gender', 'What is your gender?', ['Man', 'Woman', 'Non-binary']], ['gender', 'Gender', ['Man', 'Woman', 'Transgender man', 'Prefer not to say']], ['gender', 'Gender', ['Male', 'Man', 'Female']],
  ['race', 'Race', ['White', 'Black', 'Asian']], ['race', 'Race', ['White', 'Black or African American', 'Asian', 'Decline to answer']],
  ['veteran', 'Are you a veteran?', ['Yes', 'No']], ['veteran', 'Are you a disabled veteran?', ['Yes', 'No']], ['veteran', 'Veteran status', ['I am a protected veteran', 'I am not a protected veteran']],
];

// Everything else a form may ask, in the same shape.
const tick = (key, label, meaning, required, more) => ({ key, label, type: 'checkbox', meaning, required, visible: true, checked: false, ...more });
const MORE = [
  (key, required) => [{ key, label: 'Start date', type: 'text', meaning: 'startDate', required, visible: true, value: '' }],
  (key, required) => [{ ...pick(key, '', 'Are you authorized to work here?', ['Yes', 'No'], required), meaning: 'workAuthorization' }],
  (key, required) => [{ ...pick(key, '', 'Which team?', ['Red', 'Blue'], required), meaning: 'question.team' }],
  (key, required) => [tick(key, 'I can travel', 'question.travel', required)],
  (key, required) => [tick(key, 'I am a protected veteran', 'demographics.veteran', required)],
  // About somebody else, on the same form.
  (key, required) => [{ ...pick(key, 'gender', 'Gender', ['Male', 'Female', 'Prefer not to say'], required), section: 'Spouse' }],
  (key, required) => [tick(key, 'I am a protected veteran', 'demographics.veteran', required, { section: 'Your partner' })],
  (key, required) => ['White', 'Black', 'Asian'].map((label, i) => tick(`${key}${i}`, label, 'demographics.race', required && i === 0, { question: 'Race (tick one)', group: 7 })),
];
// What a person may say to a question without choices.
const TEXTS = { startDate: ['Monday', 'Friday', LEAVE_BLANK], 'question.travel': ['yes', 'no'] };

const SEEDS = Number(process.env.TAPJOB_SEEDS) || 40;
test('reports, the next job and preparing always agree, whatever happens to the answers', async () => {
  const happened = new Map();
  const count = (what) => happened.set(what, (happened.get(what) ?? 0) + 1);
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const roll = dice(seed);
    const one = (list) => list[Math.floor(roll() * list.length)];
    const forms = Object.fromEntries(LETTERS.map((l) => [l, [...new Map(Array.from({ length: 1 + Math.floor(roll() * 3) }, () => one(FORMS)).map((f) => [f[0], f])).values()]
      .map(([topic, question, options], i) => pick(`f${i}`, topic, question, options, roll() < 0.5))]));
    for (const l of LETTERS) if (roll() < 0.6) forms[l].push(...one(MORE)(`m${l}`, roll() < 0.8));
    const trail = [];
    // What was read of each form since its note began, and whether an earlier
    // version left questions linked to it that no note knows.
    const read = {};
    const loose = {};
    const seenOf = (l) => [...read[l]?.values() ?? []].flat();
    // The parts of a form as it is now, and a copy as it was read.
    const partsOf = (l) => new Map([...Map.groupBy(forms[l], (f) => f.group ?? f.key)].map(([key, fields]) => [key, structuredClone(fields)]));
    let made = 0;
    const another = (l) => {
      made += 1;
      const part = structuredClone(one(MORE)(`n${made}`, roll() < 0.8));
      // Each stands in a part of its own.
      for (const f of part) Object.assign(f, { section: `${f.section ?? 'Part'} ${made}`, ...(f.group && { group: `g${made}` }) });
      forms[l].push(...part);
    };
    // Mostly the whole form. Otherwise any of its parts, or steps, in any way.
    const reading = (l, store, whole = roll() < 0.7) => {
      const noted = rowOf(store, l).evidence.some((e) => e.kind === 'waiting');
      const now = partsOf(l);
      const parts = [...now.keys()];
      const how = one(Object.keys(PARTIAL));
      const some = whole ? parts : how === 'empty' ? [] : parts.filter(() => roll() < 0.5);
      if (whole) loose[l] = false;
      else if (!noted) loose[l] = rowOf(store, l).answerIds.length > 0;
      read[l] = new Map([...(noted && !whole ? read[l] ?? [] : []), ...some.map((key) => [key, now.get(key)])]);
      if (whole) return false;
      count(`partial: ${how}`);
      if (some.length && noted) count('a step after others');
      return { how, sees: forms[l].filter((f) => some.includes(f.group ?? f.key)) };
    };
    await inWorld([], async (world, call) => {
      const agree = async () => {
        const store = await world.store();
        const mixed = [...store.answers].sort(() => roll() - 0.5);
        for (const answers of [store.answers, [...store.answers].reverse(), mixed]) {
          const all = { ...store, answers };
          for (const letter of LETTERS) {
            const parked = rowOf(all, letter);
            if (parked.state !== 'parked') continue;
            const why = `seed ${seed}, ${letter} after ${trail.join(', ')}`;
            const says = needed(all, parked, 'Ready').filter((one) => /^(Question: |Decide: |Ready$)/.test(one));
            if (parked.blockers.includes('question')) assert.ok(says.length, why);
            if (!parked.evidence.some((e) => e.kind === 'waiting')) {
              // Nobody knows what its form asked, so it is asked about or looked at again.
              if (parked.blockers.includes('question')) assert.equal(judge(all, parked).due, visible(all, letter).length === 0, why);
              count('without a note');
              continue;
            }
            const result = prepared(all, letter, seenOf(letter), world.now());
            const asks = result.status === 'parked' ? (result.changes.evidence.findLast((e) => e.kind === 'waiting')?.asks ?? []).filter((ask) => !ask.met && !ask.unseen) : [];
            // What preparing has to say for the first time is not there to be seen yet.
            const fieldOf = (id) => answers.find((a) => a.answerId === id)?.scope.field;
            const key = (ask) => JSON.stringify([fieldOf(ask.answerId ?? ask.answerIds?.[0]), ask.still]);
            const noted = new Set(parked.evidence.findLast((e) => e.kind === 'waiting').asks.map(key));
            const held = asks.filter((ask) => ask.still && noted.has(key(ask)));
            const waits = asks.filter((ask) => !ask.still).map((ask) => ask.answerId);
            const known = waits.filter((id) => answers.some((a) => a.answerId === id));
            const stands = judge(all, parked);
            // Shown for this job is what preparing would stop on, if it was asked.
            if (loose[letter]) {
              // Those it is linked to besides stay as well.
              assert.deepEqual(known.filter((id) => !visible(all, letter).includes(id)), [], why);
              count('linked besides');
              continue;
            }
            assert.deepEqual(visible(all, letter).sort(), [...new Set(known)].sort(), why);
            // Nothing to see means that preparing gets further, or asks anew.
            if (known.length) assert.match(needed(all, parked, 'Ready')[0], /^Question: /, why);
            assert.equal(stands.held.length > 0, held.length > 0, why);
            assert.deepEqual(says.filter((said) => said.startsWith('Decide: ')).length, held.length, why);
            if (known.length || held.length || parked.blockers.includes('question')) assert.equal(stands.due, known.length + held.length === 0, why);
            if (!known.length && !held.length && parked.blockers.includes('question')) assert.equal(says[0], 'Ready', why);
            if (held.length) count('held');
            if (!parked.blockers.includes('question')) count('behind a sign-in');
            if (known.length) count('shown');
            else if (!held.length) count(result.saved.length ? 'asks anew' : 'ready');
          }
        }
        // Nothing said about somebody else is ever an answer about the applicant.
        for (const { scope, question } of store.answers) assert.equal(/^(Spouse|Your partner)( \d+)?: /.test(question), scope.field.startsWith('question.somebodyElse.') && scope.reuse === 'application', `seed ${seed}: ${question}`);
        // Both screens say the same.
        const report = await call('report', {});
        assert.deepEqual(report.questions.map((q) => q.answerId), openQuestions(store).map((q) => q.answer.answerId));
        const { tabs } = await readSnapshot(world.services);
        const screenOf = async (view) => statusScreen({ view, now: world.now(), binding: { profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true }, accounts: ['person@example.test'], file: await world.services.sheet.fileMetadata(), tabs });
        const status = await screenOf('summary');
        // So does the list of jobs, for each of them.
        const detail = (await screenOf('needs')).text.split('\n');
        for (const letter of LETTERS) {
          const parked = rowOf(store, letter);
          if (parked.state !== 'parked') continue;
          const said = detail.find((line) => line.startsWith(`| Employer ${letter} `));
          const needs = needed(store, parked, 'Answered, ready to continue').filter((one) => /^(Question: |Decide: |Answered, )/.test(one));
          for (const need of needs) assert.ok(said.includes(need), `seed ${seed}, ${letter}: "${need}" is missing in ${said}`);
          assert.equal(said.match(/Question: |Decide: |Answered, ready/g)?.length ?? 0, needs.length, `seed ${seed}: ${said}`);
          if (needs.length && !parked.blockers.includes('question')) count('listed behind something else');
        }
        const asked = (screen, ready) => screen.split('\n').filter((line) => /^\| (Question|Decide): /.test(line) || line.includes(ready)).map((line) => line.replace(ready, 'Ready').replace(/ \| \d+ \|$/, '')).sort();
        assert.deepEqual(asked(status.text, 'Answered, ready to continue'), asked(report.screen, 'Ready to try again'), `seed ${seed}`);
      };
      let before;
      const wish = (store) => ({
        continues: before,
        ...(roll() < 0.2 && { applicationId: rowOf(store, one(LETTERS)).applicationId }),
        ...(roll() < 0.2 && store.answers.length && { answerId: one(store.answers).answerId }),
        ...(roll() < 0.2 && { retrySite: `${one(LETTERS).toLowerCase()}.example.test` }),
      });
      const does = {
        async answers(insisted = false) {
          const { questions: all } = await call('report', {});
          const noted = all.filter((q) => q.note);
          const questions = insisted && noted.length ? noted : all;
          if (!questions.length) return;
          const { answerId, choices, also, note } = one(questions);
          const { scope } = (await world.store()).answers.find((a) => a.answerId === answerId);
          const reuse = Boolean(note) && (insisted || roll() < 0.5);
          const { retired } = await call('answer', { answerId, value: one(choices.length ? [...choices, ...choices, ...(also ?? [])] : TEXTS[scope.field]), ...(reuse && { reuse }) });
          if (retired) count('a choice retired');
          if (!reuse) return;
          // The person answers this topic now, so no choice of theirs contradicts it.
          const { answers } = await world.store();
          assert.deepEqual(topicChoices(answers, topicField(scope.field)).filter((a) => a.answerId !== answerId), [], `seed ${seed}`);
        },
        async corrects() {
          const given = (await world.store()).answers.filter((a) => a.value !== '' && (a.choices.length || TEXTS[a.scope.field]));
          if (!given.length) return;
          const { answerId, choices, scope } = one(given);
          await call('answer', { answerId, value: one(choices.length ? choices : TEXTS[scope.field]), replace: true });
        },
        async withdraws() {
          const given = (await world.store()).answers.filter((a) => a.value !== '');
          if (given.length) await write(world, one(given).answerId, '');
        },
        async country() {
          const [topic, question, choices] = one(FORMS);
          await world.services.sheet.appendRecords('Answers', [row(topic, question, choices, one(choices), { jurisdiction: one(['US', 'CA']) })]);
        },
        // The person left one topic blank, or declined it, on some form.
        async topic() {
          // Mostly one that a form here insists on.
          const strict = Object.values(forms).flat().filter((f) => f.required && f.meaning.startsWith('demographics.')).map((f) => f.meaning.split('.')[1]);
          const [topic, question, choices] = one(FORMS.filter(([name]) => !strict.length || roll() < 0.2 || strict.includes(name)));
          await world.services.sheet.appendRecords('Answers', [row(topic, question, choices, one([LEAVE_BLANK, DECLINE]), { jurisdiction: one(['any', 'any', 'US']) })]);
        },
        // A form does not take that choice, and the person then answers for all.
        async insisted() {
          await does.topic();
          await does.works();
          await does.answers(true);
        },
        // A second answer to a question that is no demographic one.
        async other() {
          await world.services.sheet.appendRecords('Answers', [{ ...row('', 'Start date', [], one(TEXTS.startDate)), scope: { field: 'startDate', jurisdiction: 'any', recipient: 'any', reuse: 'reusable' } }]);
        },
        // A form is looked at again and not seen whole. Nothing that was asked is lost.
        async partly() {
          const letter = one(LETTERS);
          const store = await world.store();
          const row = rowOf(store, letter);
          if (row.state !== 'parked') return;
          const was = visible(store, letter);
          const wall = reading(letter, store, false);
          const { sees } = wall;
          await call('prepareJob', { letter, fields: forms[letter], wall });
          const after = await world.store();
          const asksOf = (r) => r.evidence.findLast((e) => e.kind === 'waiting')?.asks ?? [];
          // Only what a field that was read again asked may go. `agree` checks that
          // nothing which is still asked went with it.
          const still = new Set(asksOf(rowOf(after, letter)).filter((ask) => ask.unseen).map((ask) => ask.of));
          const reached = new Set(sees.map((f) => f.key));
          const settled = asksOf(row).filter((ask) => !still.has(ask.of)).flatMap((ask) => [ask.answerId, ...(ask.answerIds ?? [])]);
          const why = `seed ${seed}, ${letter} after ${trail.join(', ')}`;
          if (!reached.size) assert.deepEqual(settled, [], why);
          assert.deepEqual(row.answerIds.filter((id) => !rowOf(after, letter).answerIds.includes(id) && !settled.includes(id)), [], why);
          // Without a note its country was not known. A reading says it, and an answer
          // for that country may settle the question.
          if (!row.evidence.some((e) => e.kind === 'waiting')) return;
          const kept = judge(store, row).open.filter(({ ask }) => !ask.of || still.has(ask.of)).map(({ answer }) => answer.answerId);
          assert.deepEqual(kept.filter((id) => !visible(after, letter).includes(id)), [], why);
          if (was.length) count('kept through a partial reading');
        },
        // The whole form is read. The job then waits for what it asks, as if it had
        // never been read before.
        async wholly() {
          const letter = one(LETTERS);
          const store = await world.store();
          if (rowOf(store, letter).state !== 'parked') return;
          await call('prepareJob', { letter, fields: forms[letter], wall: reading(letter, store, true) });
          const after = await world.store();
          const row = rowOf(after, letter);
          if (row.state !== 'parked') return;
          const fresh = { ...row, answerIds: [], evidence: row.evidence.filter((e) => e.kind !== 'waiting') };
          const result = prepared({ ...after, applications: after.applications.map((r) => (r === row ? fresh : r)) }, letter, forms[letter], world.now());
          const asks = (result.changes.evidence.findLast((e) => e.kind === 'waiting')?.asks ?? []).filter((ask) => !ask.met);
          const why = `seed ${seed}, ${letter} after ${trail.join(', ')}`;
          assert.deepEqual(result.saved, [], why);
          assert.deepEqual(visible(after, letter).sort(), [...new Set(asks.filter((ask) => !ask.still).map((ask) => ask.answerId))].sort(), why);
          assert.deepEqual(needed(after, row, 'Ready').filter((said) => said.startsWith('Decide: ')), [...new Set(asks.filter((ask) => ask.still).map((ask) => `Decide: ${ask.say}`))], why);
          assert.ok(!row.evidence.some((e) => e.asks?.some((ask) => ask.unseen)), why);
          count('waits for what the whole form asks');
        },
        async appears() {
          another(one(LETTERS));
        },
        async disappears() {
          const letter = one(LETTERS);
          const gone = one([...partsOf(letter).keys()]);
          forms[letter] = forms[letter].filter((f) => (f.group ?? f.key) !== gone);
          if (!forms[letter].length) another(letter);
        },
        // A field that nobody can see, required or filled in, until it goes.
        async hides() {
          const letter = one(LETTERS);
          const left = forms[letter].filter((f) => f.key !== 'hidden');
          if (left.length === forms[letter].length) left.push({ key: 'hidden', label: 'More', type: 'text', meaning: 'question.more', visible: false, ...one([{ required: true, value: '' }, { required: false, value: 'filled' }]) });
          forms[letter] = left;
        },
        // The person ticks a box on the form themselves.
        async ticks() {
          const boxes = LETTERS.flatMap((l) => forms[l]).filter((f) => f.type === 'checkbox');
          if (!boxes.length) return;
          const box = one(boxes);
          for (const f of boxes) if (f === box) Object.assign(f, { checked: true, byPerson: true });
          count('ticked by the person');
        },
        // Another row answers an open question.
        async besides() {
          const { questions } = await call('report', {});
          if (!questions.length) return;
          const { answerId } = one(questions);
          const asked = (await world.store()).answers.find((a) => a.answerId === answerId);
          await world.services.sheet.appendRecords('Answers', [{ ...row('', `${asked.question} again`, asked.choices, one(asked.choices.length ? asked.choices : TEXTS[asked.scope.field])), scope: { ...asked.scope } }]);
          count('answered in another row');
        },
        // Something else stops a job, whether or not its question was answered.
        async parks() {
          const { applicationId, evidence } = rowOf(await world.store(), one(LETTERS));
          await call('park', { applicationIds: [applicationId], blocker: one(['siteBlock', 'siteBlock', 'mailLimit', 'signIn', 'terms', 'capability']), nextAction: 'Try later' });
          assert.deepEqual((await world.store()).applications.find((r) => r.applicationId === applicationId).evidence, evidence);
        },
        // As an earlier version left it.
        async forgets() {
          const at = rowOf(await world.store(), one(LETTERS));
          await world.services.sheet.updateCells([{ tab: 'Applications', row: at._row, column: Object.keys(TABS.Applications.columns).indexOf('evidence'), value: JSON.stringify(at.evidence.filter((e) => e.kind !== 'waiting')) }]);
        },
        async standing() {
          const standing = (await world.store()).answers.find((a) => a.scope.field === 'demographics');
          const value = one([LEAVE_BLANK, DECLINE, '']);
          if (standing) await write(world, standing.answerId, value);
          else await world.services.sheet.appendRecords('Answers', [row('', 'Optional demographic questions', [], value)]);
        },
        async newRun() {
          // A run that handed nothing out left nothing to go on from.
          const { profile } = await world.store();
          before = roll() < 0.5 && profile[`run/${world.runId}`] ? world.runId : undefined;
          await stopRun(world);
          world.later(1);
          await startRun(world, ids.make(7000 + trail.length));
        },
        async block() {
          await call('block', { site: `${one(LETTERS).toLowerCase()}.example.test` });
        },
        async works() {
          await drain(world, call, forms, reading, wish, () => count('handed out by name'));
          const store = await world.store();
          const { blocked } = siteBlocks(store.profile, { now: world.now(), runId: world.runId });
          for (const letter of LETTERS) {
            const { blockers } = rowOf(store, letter);
            const stands = judge(store, rowOf(store, letter));
            if (!blockers.includes('question') || stands.open.length || stands.held.length) continue;
            // Its note was removed after this run had looked at it. The next run looks again.
            if (!rowOf(store, letter).evidence.some((e) => e.kind === 'waiting')) continue;
            assert.ok(blockers.includes('siteBlock') || blockers.includes('mailLimit') || blocked(`${letter.toLowerCase()}.example.test`), `seed ${seed}, ${letter} is parked without a question`);
            count('ready behind a blocked site');
          }
        },
      };
      await does.works();
      for (let i = 0; i < 16; i += 1) {
        const what = one(['answers', 'answers', 'answers', 'corrects', 'withdraws', 'country', 'standing', 'works', 'works', 'newRun', 'block', 'parks', 'parks', 'topic', 'insisted', 'other', 'forgets', 'partly', 'partly', 'partly', 'wholly', 'wholly', 'appears', 'disappears', 'hides', 'ticks', 'besides']);
        trail.push(what);
        await does[what]();
        await agree();
      }
      await does.works();
      // Two days later nothing is held back but by what the person can see.
      await stopRun(world);
      world.later(48);
      before = undefined;
      await startRun(world, ids.make(7900));
      await drain(world, call, forms, (l) => {
        read[l] = partsOf(l);
        loose[l] = false;
      });
      await agree();
      const store = await world.store();
      for (const letter of LETTERS) {
        const stands = judge(store, rowOf(store, letter));
        if (rowOf(store, letter).blockers.includes('question')) assert.ok(stands.open.length + stands.held.length > 0, `seed ${seed}, ${letter} at the end`);
      }
    });
  }
  if (process.env.TAPJOB_SEEDS) console.log(Object.fromEntries(happened));
  for (const what of ['shown', 'asks anew', 'ready', 'behind a sign-in', 'handed out by name', 'held', 'without a note', 'a choice retired', 'a step after others', 'kept through a partial reading', 'waits for what the whole form asks', 'ticked by the person', 'answered in another row', 'listed behind something else', ...Object.keys(PARTIAL).map((how) => `partial: ${how}`)]) assert.ok(happened.get(what) >= (/retired|something else|partial|by the person|another row/.test(what) ? 5 : 20), `${what}: ${happened.get(what)}`);
});
