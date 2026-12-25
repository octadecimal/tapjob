// What a parked job waits for: the reports, the next job and preparing must
// always agree, whatever is answered, corrected or withdrawn, and in any order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DECLINE, LEAVE_BLANK } from '../skills/shared/lib/answers.mjs';
import { openRun } from '../skills/shared/lib/context.mjs';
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

// Prepares one job as far as it goes, without saving.
function prepared(store, letter, fields, now, wall = false) {
  const form = wall ? [] : structuredClone(fields);
  const row = store.applications.find((r) => r.jobId === ids.job[letter]);
  const { url, title } = store.jobs.find((j) => j.jobId === ids.job[letter]);
  let answers = [...store.answers];
  const saved = [];
  for (let round = 1; round <= 5; round += 1) {
    const result = prepare({
      store: { ...store, answers }, applicationId: row.applicationId, now, accounts: ['person@example.test'], jurisdiction: COUNTRY[letter], channel: 'web', round,
      posting: { url, title, mentionsResume: false }, facts: [], files: { resume: { path: 'resume.pdf', digest: resumeDigest } },
      form: { url, allSectionsChecked: !wall, signIn: wall, unreadable: [], completeForm: true, mentionsResume: false, fields: form },
    });
    answers = [...answers, ...result.save.answers];
    saved.push(...result.save.answers);
    if (result.status !== 'fill') return { ...result, saved };
    for (const { key, op, value } of result.actions) form.find((f) => f.key === key).value = op === 'set' ? value : '';
  }
  throw new Error('did not settle');
}

const steps = {
  ...batch,
  prepareJob(input, env) {
    const context = openRun(input, env);
    if (!context.ok) return context;
    const result = prepared(context.store, input.letter, input.fields, env.now, input.wall);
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
// for a CAPTCHA, as in Away. `wall` says when a site asks to sign in first, and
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
    if (rowOf(before, letter).state === 'parked') assert.deepEqual(visible(before, letter), [], 'released with an open question');
    seen.push(letter);
    const { status } = await call('prepareJob', { letter, fields: forms[letter], wall: wall() });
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

const SEEDS = Number(process.env.TAPJOB_SEEDS) || 40;
test('reports, the next job and preparing always agree, whatever happens to the answers', async () => {
  const happened = new Map();
  const count = (what) => happened.set(what, (happened.get(what) ?? 0) + 1);
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const roll = dice(seed);
    const one = (list) => list[Math.floor(roll() * list.length)];
    const forms = Object.fromEntries(LETTERS.map((l) => [l, [...new Map(Array.from({ length: 1 + Math.floor(roll() * 3) }, () => one(FORMS)).map((f) => [f[0], f])).values()]
      .map(([topic, question, options], i) => pick(`f${i}`, topic, question, options, roll() < 0.5))]));
    const trail = [];
    await inWorld([], async (world, call) => {
      const agree = async () => {
        const store = await world.store();
        const mixed = [...store.answers].sort(() => roll() - 0.5);
        for (const answers of [store.answers, [...store.answers].reverse(), mixed]) {
          const all = { ...store, answers };
          for (const letter of LETTERS) {
            const parked = rowOf(all, letter);
            if (parked.state !== 'parked' || !parked.evidence.some((e) => e.kind === 'waiting')) continue;
            const why = `seed ${seed}, ${letter} after ${trail.join(', ')}`;
            const result = prepared(all, letter, forms[letter], world.now());
            const waits = result.status === 'parked' ? result.changes.evidence.findLast((e) => e.kind === 'waiting').asks.filter((ask) => !ask.met).map((ask) => ask.answerId) : [];
            const known = waits.filter((id) => answers.some((a) => a.answerId === id));
            const stands = judge(all, parked);
            // Shown for this job is what preparing would stop on, if it was asked.
            assert.deepEqual(visible(all, letter).sort(), [...new Set(known)].sort(), why);
            // Nothing to see means that preparing gets further, or asks anew.
            if (known.length) assert.match(needed(all, parked, 'Ready')[0], /^Question: /, why);
            if (known.length || parked.blockers.includes('question')) assert.equal(stands.due, known.length === 0, why);
            if (!known.length && parked.blockers.includes('question')) assert.equal(needed(all, parked, 'Ready')[0], 'Ready', why);
            if (!parked.blockers.includes('question')) count('behind a sign-in');
            if (known.length) count('shown');
            else count(result.saved.length ? 'asks anew' : 'ready');
          }
        }
        // Both screens say the same.
        const report = await call('report', {});
        assert.deepEqual(report.questions.map((q) => q.answerId), openQuestions(store).map((q) => q.answer.answerId));
        const { tabs } = await readSnapshot(world.services);
        const status = statusScreen({ now: world.now(), binding: { profileId: ids.profile, sheetId: ids.sheet, deviceId: ids.device, writerEpoch: 1, active: true }, accounts: ['person@example.test'], file: await world.services.sheet.fileMetadata(), tabs });
        const asked = (screen, ready) => screen.split('\n').filter((line) => line.startsWith('| Question: ') || line.includes(ready)).map((line) => line.replace(ready, 'Ready').replace(/ \| \d+ \|$/, '')).sort();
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
        async answers() {
          const { questions } = await call('report', {});
          if (!questions.length) return;
          const { answerId, choices, also, note } = one(questions);
          await call('answer', { answerId, value: one([...choices, ...choices, ...also]), ...(note && roll() < 0.3 && { reuse: true }) });
        },
        async corrects() {
          const given = (await world.store()).answers.filter((a) => a.value !== '' && a.choices.length);
          if (!given.length) return;
          const { answerId, choices } = one(given);
          await call('answer', { answerId, value: one(choices), replace: true });
        },
        async withdraws() {
          const given = (await world.store()).answers.filter((a) => a.value !== '');
          if (given.length) await write(world, one(given).answerId, '');
        },
        async country() {
          const [topic, question, choices] = one(FORMS);
          await world.services.sheet.appendRecords('Answers', [row(topic, question, choices, one(choices), { jurisdiction: one(['US', 'CA']) })]);
        },
        async standing() {
          const standing = (await world.store()).answers.find((a) => a.scope.field === 'demographics');
          const value = one([LEAVE_BLANK, DECLINE, '']);
          if (standing) await write(world, standing.answerId, value);
          else await world.services.sheet.appendRecords('Answers', [row('', 'Optional demographic questions', [], value)]);
        },
        async newRun() {
          before = roll() < 0.5 ? world.runId : undefined;
          await stopRun(world);
          world.later(1);
          await startRun(world, ids.make(7000 + trail.length));
        },
        async block() {
          await call('block', { site: `${one(LETTERS).toLowerCase()}.example.test` });
        },
        async works() {
          await drain(world, call, forms, () => roll() < 0.15, wish, () => count('handed out by name'));
          const store = await world.store();
          const { blocked } = siteBlocks(store.profile, { now: world.now(), runId: world.runId });
          for (const letter of LETTERS) {
            if (!rowOf(store, letter).blockers.includes('question') || visible(store, letter).length) continue;
            assert.ok(blocked(`${letter.toLowerCase()}.example.test`), `seed ${seed}, ${letter} is parked without a question`);
            count('ready behind a blocked site');
          }
        },
      };
      await does.works();
      for (let i = 0; i < 14; i += 1) {
        const what = one(['answers', 'answers', 'answers', 'corrects', 'withdraws', 'country', 'standing', 'works', 'works', 'newRun', 'block']);
        trail.push(what);
        await does[what]();
        await agree();
      }
      await does.works();
    });
  }
  for (const what of ['shown', 'asks anew', 'ready', 'behind a sign-in', 'handed out by name']) assert.ok(happened.get(what) > 20, `${what}: ${happened.get(what)}`);
});
