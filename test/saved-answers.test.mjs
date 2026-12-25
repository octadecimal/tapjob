// A saved answer settles a question in other words when exactly one option clearly
// matches it and nothing speaks against that. Anything else is asked. All made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupQuestions, prepare } from '../skills/tapjob-apply/prepare/prepare.mjs';
import { aboutOthers } from '../skills/tapjob-apply/prepare/parts.mjs';
import { loadStore } from '../skills/shared/lib/store.mjs';
import { DECLINE, LEAVE_BLANK } from '../skills/shared/lib/answers.mjs';
import { validateManifest } from '../skills/shared/lib/manifest.mjs';
import { ids, NOW, records, resumeDigest, snapshot } from '../skills/shared/fixtures/records.mjs';

const row = (n, field, question, value, over = {}) => ({
  answerId: ids.make(n), question, choices: over.choices ?? [], value, source: 'person', ownWording: false, answeredAt: value ? NOW : null,
  scope: { field, jurisdiction: 'any', recipient: 'any', reuse: 'reusable', ...over.scope },
});
const field = (over) => ({ key: 'q', type: over.options ? 'select' : 'text', about: 'applicant', required: true, visible: true, value: '', ...over });
const as = (n, option, only) => ({ answerId: ids.make(n), ...(option !== undefined && { option }), ...(only && { only }) });

// Fills one form for the job of one letter until nothing is left to do.
function run(fields, { saved = [], letter = 'H', jurisdiction = 'US', job = {} } = {}) {
  const form = structuredClone([fields].flat());
  const answers = structuredClone(saved);
  const url = `https://jobs.example.test/${letter}`;
  const store = () => loadStore(snapshot((r) => {
    Object.assign(r.Applications.find((a) => a.applicationId === ids.app[letter]), { state: 'queued', answerIds: [], blockers: [] });
    Object.assign(r.Jobs.find((j) => j.jobId === ids.job[letter]), job);
    r.Answers.push(...structuredClone(answers));
  }));
  for (let round = 1; round <= 4; round += 1) {
    const result = prepare({
      store: store(), applicationId: ids.app[letter], now: NOW, accounts: ['person@example.test'], jurisdiction, channel: 'web', posting: { url, title: 'Example Role', mentionsResume: false },
      facts: [], files: { resume: { path: 'resume.pdf', digest: resumeDigest } }, round,
      form: { url, allSectionsChecked: true, unreadable: [], completeForm: true, mentionsResume: false, fields: form },
    });
    answers.push(...result.save.answers);
    if (result.status !== 'fill') return { ...result, form, answers, store: store(), asked: answers.slice(saved.length), held: form.map((f) => f.value) };
    for (const { op, key, value } of result.actions) if (['set', 'choose', 'clear'].includes(op)) form.find((f) => f.key === key).value = value ?? '';
  }
  throw new Error('did not settle');
}
const answered = (result, value) => result.asked.map((one) => ({ ...one, value, source: 'person', answeredAt: NOW }));

const YEAR = row(500, 'salaryExpectation/USD/year/base', 'Salary expectation, USD per year, base pay', '45000');
const HOUR = row(501, 'salaryExpectation/USD/hour/base', 'Salary expectation, USD per hour, base pay', '21');
const ZONE = row(502, 'question.time-zone', 'What is your time zone?', 'Eastern');
const LINK = row(503, 'linkedinLink', 'LinkedIn', 'https://www.linkedin.com/in/example-person');
const ADULT = row(504, 'question.adult', 'Are you at least 18 years old?', 'Yes');
const HEARD = row(505, 'heardAbout', 'How did you hear about this job?', 'Company website');
const SPONSOR = row(506, 'sponsorshipRequired', 'Will you need sponsorship to work in the US?', 'No', { scope: { jurisdiction: 'US' } });
const STATE = row(507, 'state', 'State', 'Ohio');
const COUNTRY = row(508, 'country', 'Country', 'United States');
const BOUND = row(509, 'question.non-compete', 'Are you bound by a non-compete agreement?', 'No');
const INTERNET = row(510, 'question.internet', 'Do you have reliable internet at home?', 'Yes');
const NAME = row(516, 'preferredName', 'Preferred name', 'Sam');
const SAVED = [NAME, YEAR, HOUR, ZONE, LINK, ADULT, HEARD, SPONSOR, STATE, COUNTRY, BOUND, INTERNET];

const ZONES = ['EST/EDT', 'CST/CDT', 'MST/MDT', 'PST/PDT', 'Other'];
const BANDS = ['$0 - $20,000', '$20,001 - $40,000', '$40,001 - $60,000', '$60,001+'];
const YES_NO = ['Yes', 'No'];

test('a saved answer in other words is used when one option says the same, and shown', () => {
  const cases = {
    'a time zone': [{ label: 'Which timezone are you in?', options: ZONES, sameAs: as(502, 'EST/EDT') }, 'EST/EDT'],
    'a link that is there': [{ label: 'Do you have a LinkedIn profile?', options: YES_NO, sameAs: as(503, 'Yes', true) }, 'Yes'],
    'pay in a band': [{ label: 'What yearly pay do you want? (USD)', meaning: 'salaryExpectation', currency: 'USD', period: 'year', options: BANDS, sameAs: as(500, BANDS[2]) }, BANDS[2]],
    'pay in a band of no stated period': [{ label: 'Salary range', meaning: 'salaryExpectation', options: BANDS, sameAs: as(500, BANDS[2], true) }, BANDS[2]],
    'pay as text': [{ label: 'What is your desired salary (or hourly rate)?', meaning: 'salaryExpectation', sameAs: as(500, undefined, true) }, '45000'],
    'pay by the hour': [{ label: 'Desired hourly rate', meaning: 'salaryExpectation', sameAs: as(501, undefined, true) }, '21'],
    'the currency beside a box for pay': [{ label: 'Desired salary', options: ['US Dollar ($)', 'Canadian Dollar ($)', 'Euro (€)'], value: 'Euro (€)', canClear: false, required: false, sameAs: as(500, 'US Dollar ($)') }, 'US Dollar ($)'],
    'the period beside it': [{ label: 'Desired salary', options: ['Hourly', 'Weekly', 'Yearly'], sameAs: as(500, 'Yearly') }, 'Yearly'],
    'an age in other words, past a first choice that is none': [{ label: 'Are you 18 years of age or older?', options: ['No answer', ...YES_NO], value: 'No answer', canClear: false, placeholder: 'No answer', sameAs: as(504, 'Yes', true) }, 'Yes'],
    'where the job was found': [{ label: 'How did you learn about this position?', options: ['Careers Page', 'A friend', 'Other'], sameAs: as(505, 'Careers Page', true) }, 'Careers Page'],
    'one of three choices': [{ label: 'Do you have any signed agreements regarding competition?', meaning: 'question.non-compete', options: [...YES_NO, 'Other'], sameAs: as(509, 'No') }, 'No'],
    'a country': [{ label: 'Where are you based?', options: ['USA', 'Canada'], sameAs: as(508, 'USA') }, 'USA'],
  };
  for (const [name, [over, holds]] of Object.entries(cases)) {
    const result = run(field(over), { saved: SAVED });
    assert.deepEqual([result.status, result.held, result.asked], ['prepared', [holds], []], `${name}: ${result.reasons} ${result.report}`);
    const { value } = SAVED.find((one) => one.answerId === over.sameAs.answerId);
    assert.ok(result.report.some((line) => line.includes(over.label) && line.includes(`"${value}" \u2192 "${holds}"`)), `${name} is shown: ${result.report}`);
    assert.ok(result.changes.answerIds.includes(over.sameAs.answerId), `${name} is relied on`);
  }
});

test('without one named option, or with anything against it, the question is asked', () => {
  const WHY = { label: 'Do you have an internet connection at home?', options: YES_NO };
  const cases = {
    'no saved answer named': [WHY],
    'not said to be the only one': [{ ...WHY, sameAs: as(510, 'Yes') }],
    'an answer that is not there': [{ ...WHY, sameAs: as(999, 'Yes', true) }],
    'an option that is not there': [{ ...WHY, sameAs: as(510, 'Yes, always', true) }],
    'an option that is there twice': [{ ...WHY, options: ['Yes', 'Yes', 'No'], sameAs: as(510, 'Yes', true) }],
    'the opposite': [{ ...WHY, sameAs: as(510, 'No', true) }],
    'a question the other way round': [{ label: 'Would you work without internet at home?', options: YES_NO, sameAs: as(510, 'Yes', true) }],
    'the same, turned by whoever read it': [{ label: 'Do you lack internet at home?', options: YES_NO, sameAs: as(510, 'No', true) }],
    'an option that denies it': [{ ...WHY, options: ['I do not have it', 'I have it'], sameAs: as(510, 'I do not have it', true) }],
    'another age': [{ label: 'Are you 21 or older?', options: YES_NO, sameAs: as(504, 'Yes', true) }],
    'a first choice that is none': [{ label: 'Are you over 18?', options: ['No answer', ...YES_NO], sameAs: as(504, 'No answer', true) }],
    'pay outside the band': [{ label: 'Yearly pay', meaning: 'salaryExpectation', currency: 'USD', period: 'year', options: BANDS, sameAs: as(500, BANDS[1], true) }],
    'pay in two bands': [{ label: 'Yearly pay', meaning: 'salaryExpectation', currency: 'USD', period: 'year', options: ['$40,000 - $45,000', '$45,000 - $50,000'], sameAs: as(500, '$40,000 - $45,000', true) }],
    'pay above the last band': [{ label: 'Yearly pay', meaning: 'salaryExpectation', options: ['Under $30,000', '$30,000 or more', 'Over $45,000'], sameAs: as(500, 'Over $45,000', true) }],
    'pay in another currency': [{ label: 'Yearly pay (EUR)', meaning: 'salaryExpectation', currency: 'EUR', period: 'year', sameAs: as(500, undefined, true) }],
    'another currency in the bands': [{ label: 'Yearly pay', meaning: 'salaryExpectation', options: ['£40,000 - £50,000', '£50,001+'], sameAs: as(500, '£40,000 - £50,000', true) }],
    'pay for another period': [{ label: 'Desired hourly salary', meaning: 'salaryExpectation', sameAs: as(500, undefined, true) }],
    'pay by the month': [{ label: 'Desired pay', meaning: 'salaryExpectation', period: 'month', sameAs: as(500, undefined, true) }],
    'all pay together': [{ label: 'Total compensation wanted', meaning: 'salaryExpectation', basis: 'total', sameAs: as(500, undefined, true) }],
    'pay in a job elsewhere': [{ label: 'Desired yearly salary ($)', meaning: 'salaryExpectation', sameAs: as(500, undefined, true) }, { jurisdiction: 'CA' }],
    'pay where no pay is asked': [{ label: 'How many calls did you take?', sameAs: as(500, undefined, true) }],
    'another currency by name': [{ label: 'Currency of your pay', options: ['US Dollar', 'Euro'], sameAs: as(500, 'Euro', true) }],
    'another period by name': [{ label: 'Pay period', options: ['Hourly', 'Yearly'], sameAs: as(500, 'Hourly', true) }],
    'another time zone': [{ label: 'Which timezone are you in?', options: ZONES, sameAs: as(502, 'CST/CDT', true) }],
    'another state': [{ label: 'Your state?', options: ['Texas', 'Ohio'], sameAs: as(507, 'Texas', true) }],
    'another country': [{ label: 'Where are you based?', options: ['USA', 'Canada'], sameAs: as(508, 'Canada', true) }],
    'a question that names another country': [{ label: 'Do you have internet at home in Canada?', options: YES_NO, sameAs: as(510, 'Yes', true) }],
    'a name for anything else': [{ label: 'Do you have a team?', options: YES_NO, sameAs: as(516, 'Yes', true) }],
    'another fact for pay': [{ label: 'Desired yearly pay', meaning: 'salaryExpectation', sameAs: as(510, undefined, true) }],
    'another fact for a place': [{ label: 'Your state?', meaning: 'state', options: ['Texas', 'Iowa', 'Other'], sameAs: as(505, 'Texas', true) }],
    'words for a number': [{ label: 'Years with internet?', options: ['0-2', '3+'], sameAs: as(510, '3+', true) }],
    'a yes where words are asked': [{ label: 'How do you get internet at home?', sameAs: as(510, undefined, true) }],
    'a form that says how to answer': [{ label: 'Internet at home? Answer yes if you have none.', options: YES_NO, sameAs: as(510, 'Yes', true) }],
    'a link that is denied': [{ label: 'Do you have a LinkedIn profile?', options: YES_NO, sameAs: as(503, 'No', true) }],
  };
  for (const [name, [over, more]] of Object.entries(cases)) {
    const result = run(field(over), { saved: SAVED, ...more });
    assert.deepEqual([result.status, result.held, result.asked.length], ['parked', [''], 1], `${name}: ${result.reasons} ${result.report}`);
  }
});

test('a saved answer is not used beyond its own country, employer, application or list', () => {
  const internet = (scope, over) => ({ ...row(510, 'question.internet', INTERNET.question, 'Yes', { scope }), ...over });
  const q = { label: 'Is there internet at your home?', options: YES_NO, sameAs: as(510, 'Yes', true) };
  assert.equal(run(field(q), { saved: [internet({ jurisdiction: 'US', recipient: ['employer-h'] })] }).status, 'prepared');
  for (const [name, saved] of Object.entries({
    'another country': internet({ jurisdiction: 'CA' }), 'another employer': internet({ recipient: ['employer-a'] }), 'another application': internet({ reuse: 'application', applicationId: ids.app.A }),
    'not answered yet': internet({}, { value: '' }), 'left blank': internet({}, { value: LEAVE_BLANK }), declined: internet({}, { value: DECLINE }),
    'a question about another employer': internet({}, { question: 'Do you have internet at home for Employer A?' }),
    'somebody else': internet({ field: 'question.somebodyElse.internet' }), 'a demographic answer': internet({ field: 'demographics.disability' }),
  })) assert.equal(run(field(q), { saved: [saved] }).status, 'parked', name);
  // Two that disagree, and a start that has passed.
  assert.equal(run(field(q), { saved: [internet({}), { ...internet({}), answerId: ids.make(511), choices: YES_NO, value: 'No' }] }).status, 'parked');
  const start = (value) => run(field({ label: 'Could you begin right away?', options: YES_NO, sameAs: as(512, 'Yes', true) }), { saved: [row(512, 'startDate', 'When can you start?', value)] }).status;
  assert.deepEqual([start('2026-01-04'), start('As soon as I am asked')], ['parked', 'prepared']);
});

test('a legal question is settled by its own answer alone, or asked once and then reused', () => {
  const visa = { label: 'Do you now or later require sponsorship?', options: [...YES_NO, 'Other'], meaning: 'sponsorshipRequired' };
  assert.deepEqual(run(field({ ...visa, sameAs: as(506, 'No') }), { saved: SAVED }).held, ['No'], 'the same topic');
  // Asked the other way round, also where the choices are the usual ones.
  for (const sameAs of [undefined, as(506, 'No', true), as(506, 'Yes', true)]) {
    const turned = { label: 'Are you authorized to work here without sponsorship?', options: YES_NO, meaning: 'sponsorshipRequired', ...(sameAs && { sameAs }) };
    const first = run(field(turned), { saved: SAVED });
    assert.deepEqual([first.status, first.held, first.asked.length], ['parked', [''], 1]);
    const then = [...SAVED, ...answered(first, 'Yes')];
    assert.deepEqual(run(field(turned), { saved: then }).held, ['Yes']);
    assert.deepEqual(run(field({ ...visa, options: YES_NO }), { saved: then }).held, ['No'], 'and it answers no other question');
  }
  // One that nobody can check is asked once, whatever is said of it, and serves the next form.
  const copy = { label: 'If so, can you share the non-compete agreement?', options: ['Yes', 'No', 'I am bound by none'], sameAs: as(509, 'I am bound by none', true) };
  const first = run(field(copy), { saved: SAVED });
  assert.deepEqual([first.status, first.asked.length, first.asked[0]?.scope.reuse, first.asked[0]?.scope.recipient], ['parked', 1, 'reusable', 'any']);
  const then = [...SAVED, ...answered(first, 'I am bound by none')];
  const second = run(field(copy), { saved: then, letter: 'F' });
  assert.deepEqual([second.status, second.held, second.asked], ['prepared', ['I am bound by none'], []]);
  assert.deepEqual(run(field({ ...copy, sameAs: undefined }), { saved: then, letter: 'F' }).held, ['I am bound by none']);
  for (const other of [{ ...copy, label: `${copy.label} In full?` }, { ...copy, options: ['Yes', 'I am bound by none'] }]) assert.equal(run(field(other), { saved: then, letter: 'F' }).status, 'parked');
  // About one employer, it serves that one.
  const here = run(field({ label: 'Do you have a conflict of interest with us?', options: YES_NO, sameAs: as(509, 'No', true) }), { saved: SAVED });
  assert.deepEqual(here.asked[0].scope.recipient, ['employer-h']);
});

test('what was chosen is checked again before anything is sent', () => {
  const result = run(field({ label: 'Is there internet at your home?', options: YES_NO, sameAs: as(510, 'Yes', true) }), { saved: SAVED });
  const now = (value) => validateManifest(result.manifest, { now: NOW, fileDigests: { 'resume.pdf': resumeDigest }, store: { ...result.store, applications: result.store.applications.map((a) => (a.applicationId === ids.app.H ? { ...a, ...result.changes } : a)), answers: result.store.answers.map((a) => (a.answerId === INTERNET.answerId ? { ...a, value } : a)) } }).ok;
  assert.deepEqual([now('Yes'), now('No')], [true, false]);
});

test('a first choice that is none is the person’s only when the page or its reader says so', () => {
  const q = { label: 'Have you used Zorblat?', options: ['No answer', ...YES_NO], value: 'No answer', canClear: false };
  const said = run(field({ ...q, placeholder: 'No answer' }));
  assert.deepEqual(said.asked.map((one) => one.choices), [YES_NO]);
  assert.deepEqual(run(field(q)).asked.map((one) => one.choices), [q.options]);
  assert.equal(run(field({ ...q, required: false, placeholder: 'No answer' })).status, 'prepared', 'and it may stay when nobody must answer');
});

test('what is named wrongly is refused by name', () => {
  for (const sameAs of ['Yes', { answerId: ids.make(510) }, { answerId: ids.make(510), option: ['Yes', 'No'] }, { option: 'Yes' }, { ...as(510, 'Yes'), only: 'yes' }]) {
    const result = run(field({ label: 'Is there internet?', options: YES_NO, sameAs }), { saved: SAVED });
    assert.deepEqual([result.status, /sameAs/.test(result.reasons.join())], ['refused', true], JSON.stringify(sameAs));
  }
});

test('one question of several forms is asked once, and each form gets its answer', () => {
  const park = (letter, over) => { const { changes, asked } = run(field(over), { letter }); return { changes, asked, letter }; };
  const shown = (over) => {
    const all = ['F', 'H'].map((letter) => park(letter, over));
    const base = records();
    return groupQuestions({ answers: all.flatMap(({ asked }) => asked), jobs: base.Jobs, applications: all.map(({ changes, letter }) => ({ ...base.Applications.find((a) => a.applicationId === ids.app[letter]), ...changes })) });
  };
  const [one, ...more] = shown({ label: 'Are you comfortable sitting for long?', options: YES_NO });
  assert.deepEqual([more.length, one.answerIds.length, one.employers, one.jobIds.length], [0, 2, ['Employer F', 'Employer H'], 2]);
  // What depends on the employer or the job is a question for each.
  for (const label of ['Have you worked for us before?', 'Why this role?', 'Do you know anyone here?']) assert.deepEqual(shown({ label }).map((q) => q.answerIds), [undefined, undefined], label);
});

const LAST = 'If you answered "Yes" to having a relative currently employed at Example Co, please share who they are and what your relation to them is.';
test('one question about a relative says nothing about the questions beside it', () => {
  const section = 'US APPLICATION QUESTIONS';
  const at = (key, label, over = {}) => field({ key, label, section, ...over });
  const fields = [
    at('pref', 'What is your preferred name?', { meaning: 'preferredName' }), at('state', 'Which state do you live in?', { meaning: 'state', options: ['Ohio', 'Texas'] }),
    at('visa', 'Will you require sponsorship?', { meaning: 'sponsorshipRequired', options: YES_NO }), at('net', 'Do you have internet?', { meaning: 'question.internet', options: YES_NO }),
    at('rel', LAST, { required: false }),
  ];
  assert.deepEqual([...aboutOthers(fields, ['Example Role', 'Example Co']).keys()].map((f) => f.key), ['rel']);
  const saved = [...SAVED, { ...INTERNET, answerId: ids.make(514), choices: YES_NO }];
  assert.deepEqual(run(fields, { saved }).held, ['Sam', 'Ohio', 'No', 'Yes', '']);
  // Asked for itself when the form insists, and its answer serves this application alone.
  const asked = run(fields.map((f) => ({ ...f, required: true })), { saved }).asked;
  assert.deepEqual(asked.map(({ scope }) => [scope.field.startsWith('question.somebodyElse.'), scope.reuse]), [[true, 'application']]);
  // Beside a short label it is still the other person whose name and phone are asked.
  const person = [at('n', 'Name', { meaning: 'fullName' }), at('p', 'Phone', { meaning: 'phone' }), at('r', 'Relationship to you'), at('visa', 'Will you require sponsorship?', { meaning: 'sponsorshipRequired', options: YES_NO })];
  assert.deepEqual([...aboutOthers(person, []).keys()].map((f) => f.key), ['n', 'p', 'r']);
});

test('an answer to a list that lacks some is for that list, and the plain fact is what the person states', () => {
  const some = ['Arizona', 'Tennessee', 'Texas'];
  const list = (options, over) => field({ key: 's', label: 'Where do you live?', meaning: 'state', options, ...over });
  const STATES = 'Alabama,Alaska,Arizona,Arkansas,California,Colorado,Connecticut,Delaware,Florida,Georgia,Hawaii,Idaho,Illinois,Indiana,Iowa,Kansas,Kentucky,Louisiana,Maine,Maryland,Massachusetts,Michigan,Minnesota,Mississippi,Missouri,Montana,Nebraska,Nevada,New Hampshire,New Jersey,New Mexico,New York,North Carolina,North Dakota,Ohio,Oklahoma,Oregon,Pennsylvania,Rhode Island,South Carolina,South Dakota,Tennessee,Texas,Utah,Vermont,Virginia,Washington,West Virginia,Wisconsin,Wyoming'.split(',');
  // Where they live is not known: they are asked for that, not for one of these.
  const first = run(list(some));
  assert.deepEqual(first.asked.map(({ choices, scope }) => [choices, scope.field, scope.reuse]), [[[], 'state', 'reusable']]);
  // It is not on the list, so that list is a question of its own.
  const lives = answered(first, 'Ohio');
  const second = run(list(some), { saved: lives });
  assert.deepEqual(second.asked.map(({ choices }) => choices), [some]);
  const all = [...lives, ...answered(second, 'Tennessee')];
  assert.deepEqual(run(list(some), { saved: all, letter: 'F' }).held, ['Tennessee'], 'the same list again');
  for (const options of [STATES, ['Ohio', 'Tennessee'], ['OH', 'TN']]) assert.match(run(list(options), { saved: all }).held[0], /^(Ohio|OH)$/);
  assert.deepEqual(run(field({ label: 'State', meaning: 'state' }), { saved: all }).held, ['Ohio'], 'nor in a text box');
  // Also when it is only known from the address.
  for (const [meaning, options] of [['state', some], ['country', ['Canada', 'Mexico']]]) assert.deepEqual(run(list(options, { meaning }), { saved: [row(520, 'location', 'Address', 'Springfield, Illinois, United States')] }).asked.map(({ choices }) => choices), [options], meaning);
  // One saved from such a list before is no more than that, and a list with everything is the fact.
  assert.equal(run(field({ label: 'State', meaning: 'state' }), { saved: [row(515, 'state', 'Where?', 'Texas', { choices: some })] }).status, 'parked');
  const whole = run(list(STATES));
  assert.deepEqual([whole.asked[0].choices, run(field({ label: 'State', meaning: 'state' }), { saved: answered(whole, 'Ohio') }).held], [STATES, ['Ohio']]);
  // "Other" says nothing to the next form.
  const heard = (options, saved) => run(field({ label: 'How did you hear about this job?', meaning: 'heardAbout', options }), { saved });
  const other = heard(['LinkedIn', 'Other'], []);
  assert.equal(heard(['Radio', 'Other'], answered(other, 'Other')).status, 'parked');
  assert.deepEqual(heard(['LinkedIn', 'Radio'], answered(other, 'LinkedIn')).held, ['LinkedIn']);
});

test('a town is the one offered place that goes on after it, and anything else is asked', () => {
  const HERE = 'Springfield, Illinois, United States';
  const place = (n, meaning, value) => row(n, meaning, meaning, value);
  const town = (offers, saved, over) => run(field({ label: 'Location (City)', meaning: 'city', type: 'select', drawn: 'list', search: true, canClear: true, offers, ...over }), { saved });
  const lives = [place(520, 'location', 'Springfield, Illinois')];
  const said = [place(521, 'city', 'Springfield, Illinois')];
  const apart = [place(521, 'city', 'Springfield'), place(522, 'state', 'IL')];
  for (const saved of [lives, said, apart, [...lives, place(521, 'city', 'Springfield')], [place(520, 'location', 'Springfield, IL')]]) {
    const result = town([HERE], saved);
    assert.deepEqual([result.status, result.held, result.asked], ['prepared', [HERE], []], JSON.stringify(saved.map(({ value }) => value)));
    assert.deepEqual(town(['Springfield, Ohio, United States', HERE], saved).held, [HERE], 'by its state');
    // Once chosen it is right, also when the page no longer says what it offered.
    assert.deepEqual([town(undefined, saved, { value: HERE }).status, town(undefined, saved, { value: HERE }).actions], ['prepared', []]);
    for (const offers of [[HERE, 'Springfield, Illinois, Canada'], ['Springfield, Ohio, United States'], ['Springfieldville, Illinois, United States', 'Shelbyville, Illinois, United States']]) assert.equal(town(offers, saved).status, 'parked', offers.join(' | '));
  }
  assert.equal(town(['Springfield, Ohio, United States', HERE], [place(521, 'city', 'Springfield')]).status, 'parked', 'the state is not known');
  assert.deepEqual(town([HERE], [place(521, 'city', 'Springfield')]).held, [HERE]);
});
