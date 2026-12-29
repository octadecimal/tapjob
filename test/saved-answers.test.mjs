// A saved answer settles a question in other words when exactly one option clearly
// matches it and nothing speaks against that. Anything else is asked. All made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupQuestions, prepare } from '../skills/tapjob-apply/prepare/prepare.mjs';
import { aboutOthers } from '../skills/tapjob-apply/prepare/parts.mjs';
import { judge } from '../skills/shared/lib/questions.mjs';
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
    for (const { op, key, value } of result.actions) {
      if (['set', 'choose', 'clear'].includes(op)) Object.assign(form.find((f) => f.key === key), Array.isArray(value) ? { values: value, value: value.join(', ') } : { value: value ?? '', ...(op === 'choose' && { ours: value }) });
      if (/check$/.test(op)) form.find((f) => f.key === key).checked = op === 'check';
    }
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
    assert.ok(result.report.some((line) => line.includes(over.label) && line.includes(`saved answer to "`) && line.endsWith(value === holds ? `"${value}"` : `"${value}" \u2192 "${holds}"`)), `${name} is shown: ${result.report}`);
    assert.ok(result.changes.answerIds.includes(over.sameAs.answerId), `${name} is relied on`);
  }
});

test('every saved answer on a form is shown under the question of that form, also when only its meaning led there', () => {
  const YEARS = row(520, 'question.years', 'Years of support experience', '8');
  const NAMES = [row(521, 'fullName', 'Full name', 'Sam Example'), row(522, 'phone', 'Phone', '+1 202 555 0143')];
  const TOOLS = row(523, 'question.tools/any', 'Which tools do you know?', 'Mail;Chat', { choices: ['Mail', 'Chat', 'Phone'] });
  const boxes = ['Mail', 'Chat', 'Phone'].map((label, i) => field({ key: `t${i}`, type: 'checkbox', label, meaning: 'question.tools', question: 'Which tools do you know?', group: 0, checked: false }));
  const result = run([
    field({ key: 'name', label: 'Full name', meaning: 'fullName' }),
    field({ key: 'years', label: 'Years of relevant experience', meaning: 'question.years' }),
    field({ key: 'code', label: 'Country', meaning: 'phoneCountry', options: ['+1 Canada', '+1 United States', '+44 United Kingdom'] }),
    field({ key: 'adult', type: 'checkbox', label: 'Tick when you are an adult', meaning: 'question.adult', checked: false }),
    field({ key: 'bound', type: 'checkbox', label: 'Bound by a non-compete', meaning: 'question.non-compete', required: false, checked: false }),
    ...boxes,
    field({ key: 'mail', label: 'Email', meaning: 'email' }),
  ], { saved: [...SAVED, ...NAMES, YEARS, TOOLS] });
  assert.equal(result.status, 'prepared', result.reasons?.join());
  assert.deepEqual(result.report.filter((line) => /saved answer/.test(line)).sort(), [
    'Bound by a non-compete: saved answer to "Are you bound by a non-compete agreement?", "No" \u2192 "not ticked"',
    'Country: saved answer to "Phone", "+1 202 555 0143" and saved answer to "Country", "United States" \u2192 "+1 United States"',
    'Full name: saved answer "Sam Example"',
    'Tick when you are an adult: saved answer to "Are you at least 18 years old?", "Yes" \u2192 "ticked"',
    'Which tools do you know?: saved answer "Mail;Chat" \u2192 "Mail, Chat"',
    'Years of relevant experience: saved answer to "Years of support experience", "8"',
  ]);
  // One that the form does not keep is not said to stand there.
  const open = run([field({ label: 'Years of relevant experience', meaning: 'question.years', options: ['0-5', '6+'] })], { saved: [YEARS] });
  assert.deepEqual([open.status, open.report], ['parked', []]);
});

test('a question for whoever said yes needs none after a saved No to the very question before it', () => {
  const ASIDE = 'I did not select "Yes"';
  const KNOWN = [{ ...BOUND, choices: [...YES_NO, 'Other'] }, { ...ADULT, choices: YES_NO }];
  const first = (over) => field({ key: 'bound', type: 'radio', label: 'Are you bound by a non-compete agreement?', meaning: 'question.non-compete', options: [...YES_NO, 'Other'], canClear: false, ...over });
  const next = (over) => field({ key: 'copy', type: 'radio', label: 'If you answered "Yes" to the question above, may we have a copy of it?', options: [...YES_NO, ASIDE], canClear: false, ...over });
  const settled = (fields, saved = KNOWN) => { const result = run(fields, { saved }); return [result.status, result.form.find((f) => f.key === 'copy').value, result.asked.length]; };
  const done = run([first(), next()], { saved: KNOWN });
  assert.deepEqual([done.status, done.held], ['prepared', ['No', ASIDE]], done.reasons?.join());
  assert.ok(done.report.includes(`If you answered "Yes" to the question above, may we have a copy of it?: saved answer to "${BOUND.question}", "No" \u2192 "${ASIDE}"`), done.report.join());
  for (const [name, form] of Object.entries({
    'a bare one': [first(), next({ label: 'If yes, may we have a copy?', options: [...YES_NO, 'N/A'] })],
    'a list': [first({ type: 'select' }), next({ type: 'select', label: 'If you selected \u201cYes\u201d to the previous question: how long?', options: ['A year', 'Not applicable'] })],
  })) assert.deepEqual([settled(form)[0], settled(form)[2]], ['prepared', 0], name);
  const other = field({ key: 'adult', type: 'radio', label: ADULT.question, meaning: 'question.adult', options: YES_NO, canClear: false });
  for (const [name, form, saved] of [
    ['a saved Yes', [first(), next()], [{ ...KNOWN[0], value: 'Yes' }]],
    ['no option that says so', [first(), next({ options: YES_NO })]],
    ['two that do', [first(), next({ options: [...YES_NO, ASIDE, 'N/A'] })]],
    ['one that may be a region', [first(), next({ type: 'select', label: 'If yes, which region?', options: ['NA', 'EMEA', 'APAC'] })]],
    ['the same with a stroke', [first(), next({ type: 'select', label: 'If yes, which region?', options: ['N/A', 'EMEA', 'APAC'] })]],
    ['text to write', [first(), next({ type: 'text', options: undefined })]],
    ['another question between them', [first(), other, next()]],
    ['something else between them', [first(), field({ key: 'more', label: 'Anything else?', required: false }), next()]],
    ['another part of the form', [first({ section: 'One' }), next({ section: 'Two' })]],
    ['a question that names what it follows', [first(), next({ label: 'If you answered "Yes" to having a relative here, who?' })]],
    ['a bare one after two questions, one with a Yes', [other, first(), next({ label: 'If yes, may we have a copy?' })]],
    ['a bare one after a Yes further up', [other, field({ key: 'net', type: 'radio', label: INTERNET.question, meaning: 'question.internet', options: YES_NO, canClear: false }), first(), next({ label: 'If yes, may we have a copy?' })], [...KNOWN, { ...INTERNET, value: 'No', choices: YES_NO }]],
    ['one for both', [first(), next({ label: 'If yes, or if no, may we ask why?' })]],
    ['one for both, said in full', [first(), next({ label: 'If you answered "Yes" to the question above, when? If you answered "No", why?' })]],
    ['one for the others too', [first(), next({ label: 'If yes, may we have a copy? Otherwise, may we ask why?' })]],
    ['one that follows another such', [first({ label: 'If yes, are you bound by a non-compete agreement?' }), next()]],
    ['a No that the person gave on the page', [first({ meaning: 'question.other', value: 'No', byPerson: true, required: false }), next()]],
  ]) assert.deepEqual([settled(form, saved)[1], settled(form, saved)[2]], ['', 1], name);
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
  const copy = { label: 'Can you share your non-compete agreement?', general: true, options: ['Yes', 'No', 'I am bound by none'], sameAs: as(509, 'I am bound by none', true) };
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
  const park = (letter, over, job, jurisdiction) => { const { changes, asked } = run(field(over), { letter, job, jurisdiction }); return { changes, asked, letter }; };
  const shown = (over, job, countries = ['US', 'US']) => {
    const all = ['F', 'H'].map((letter, i) => park(letter, over, job, countries[i]));
    const base = records();
    for (const letter of ['F', 'H']) Object.assign(base.Jobs.find((j) => j.jobId === ids.job[letter]), job);
    return groupQuestions({ answers: [...new Map(all.flatMap(({ asked }) => asked).map((a) => [a.answerId, a])).values()], jobs: base.Jobs, applications: all.map(({ changes, letter }) => ({ ...base.Applications.find((a) => a.applicationId === ids.app[letter]), ...changes })) });
  };
  const [one, ...more] = shown({ label: 'Are you comfortable sitting for long?', options: YES_NO, general: true });
  assert.deepEqual([more.length, one.employers, one.jobIds.length], [0, ['Employer F', 'Employer H'], 2]);
  // Any other is a question for each employer, and what follows on another for each form.
  for (const label of ['Are you comfortable sitting for long?', 'Have you worked for us before?', 'Why this role?', 'Do you know anyone here?', 'Do you have any conflicts of interest?', 'If yes, please explain.']) assert.deepEqual(shown({ label }).map((q) => q.answerIds), [undefined, undefined], label);
  // Two jobs of one employer ask it once.
  const [employerKey, employer] = ['employer-z', 'Employer Z'];
  assert.deepEqual(shown({ label: 'Are you comfortable sitting for long?' }, { employerKey, employer }).map((q) => q.answerIds?.length), [2]);
  assert.deepEqual(shown({ label: 'If yes, please explain.' }, { employerKey, employer }).map((q) => q.answerIds), [undefined, undefined]);
  // But not in two countries, nor when some of its words are missing.
  assert.deepEqual(shown({ label: 'Are you comfortable sitting for long?' }, { employerKey, employer }, ['US', 'CA']).map((q) => q.answerIds), [undefined, undefined]);
  assert.deepEqual(shown({ label: `${PREAMBLE}Are you comfortable sitting for long? ${PREAMBLE}` }, { employerKey, employer }).map((q) => q.answerIds), [undefined, undefined]);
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
  for (const saved of [lives, said, apart, [...lives, place(521, 'city', 'Springfield')], [place(520, 'location', 'Springfield, IL'), place(523, 'country', 'United States')]]) {
    const result = town([HERE], saved);
    assert.deepEqual([result.status, result.held, result.asked], ['prepared', [HERE], []], JSON.stringify(saved.map(({ value }) => value)));
    assert.deepEqual(town(['Springfield, Ohio, United States', HERE], saved).held, [HERE], 'by its state');
    // Once chosen it is right, also when the page no longer says what it offered.
    assert.deepEqual([town(undefined, saved, { value: HERE }).status, town(undefined, saved, { value: HERE }).actions], ['prepared', []]);
    for (const offers of [[HERE, 'Springfield, IL, USA'], ['Springfield, Illinois, Canada'], ['Springfield, Ohio, United States'], ['Springfieldville, Illinois, United States', 'Shelbyville, Illinois, United States']]) assert.equal(town(offers, saved).status, 'parked', offers.join(' | '));
  }
  assert.equal(town(['Springfield, Ohio, United States', HERE], [place(521, 'city', 'Springfield')]).status, 'parked', 'the state is not known');
  assert.equal(town([HERE], [place(521, 'city', 'Springfield')]).status, 'parked', 'also when only one is offered');
});

// The safe side, from a review: what cannot be checked is asked.
const AUTH = row(530, 'workAuthorization', 'Are you authorized to work in the US?', 'Yes', { scope: { jurisdiction: 'US' } });
const stays = (over, saved, more) => { const result = run(field(over), { saved, ...more }); return [result.status, result.held[0], result.asked.length]; };

test('what a site filled in is no answer, whatever the list looks like', () => {
  const list = (over) => field({ type: 'select', drawn: 'list', search: true, ...over });
  const AUTH = row(562, 'workAuthorization', 'Are you authorized to work in the US?', 'Yes', { choices: YES_NO, scope: { jurisdiction: 'US' } });
  const NEEDS = { ...SPONSOR, choices: YES_NO };
  const states = [row(563, 'state', 'State', 'Ohio'), row(564, 'state', 'Where do you live?', 'Tennessee', { choices: ['Arizona', 'Tennessee', 'Texas'] })];
  const cases = {
    'a legal question turned round': [{ label: 'Are you authorized to work without sponsorship in the US?', meaning: 'sponsorshipRequired', value: 'No' }, NEEDS],
    'another country': [{ label: 'Are you authorized to work in Canada?', meaning: 'workAuthorization', value: 'Yes' }, AUTH],
  };
  for (const [name, [over, saved]] of Object.entries(cases)) for (const options of [YES_NO, undefined]) for (const ours of [undefined, over.value]) {
    const result = run(list({ ...over, options, ours }), { saved: [saved] });
    assert.equal(result.status, 'parked', `${name}, ${options}, ${ours}`);
  }
  for (const ours of [undefined, 'Tennessee']) assert.deepEqual(run(list({ label: 'Where do you live?', meaning: 'state', options: ['Ohio', 'Tennessee', 'Texas'], value: 'Tennessee', ours }), { saved: states }).held, ['Ohio']);
});

const PREAMBLE = 'Please read this notice carefully before answering the legal work authorization question below for all roles posted in the United States. Your response must accurately reflect your current and ongoing status under federal immigration regulations as of today. Additional compliance text here. ';
test('two long questions are the same only when all of their words are', () => {
  const ends = ['Are you authorized to work in the US?', 'Are you NOT authorized to work in the US?', 'Will you be authorized to work in the US?'];
  const long = (at, tail = '') => `${PREAMBLE}${ends[at]}${tail}`;
  const over = { meaning: 'workAuthorization', options: YES_NO };
  // Also when they differ in the part that is not kept.
  for (const tail of ['', ` ${PREAMBLE}`]) {
    const first = run(field({ label: long(0, tail), ...over }), { saved: [] });
    const [{ question }] = first.asked;
    assert.ok(question.length <= 300, 'it fits its cell');
    const saved = answered(first, 'Yes');
    assert.deepEqual([run(field({ label: long(0, tail), ...over }), { saved }).held, run(field({ label: long(0, tail).toUpperCase().toLowerCase(), ...over }), { saved: answered(run(field({ label: long(0, tail).toLowerCase(), ...over })), 'Yes') }).held], [['Yes'], ['Yes']]);
    for (const at of [1, 2]) assert.equal(run(field({ label: long(at, tail), ...over }), { saved }).status, 'parked', `${ends[at]} ${tail.length}`);
    // One that setup saved whole.
    assert.equal(run(field({ label: long(1, tail), ...over }), { saved: [row(565, 'workAuthorization', ends[0], 'Yes', { scope: { jurisdiction: 'US' } })] }).status, 'parked');
  }
  const two = run([0, 1].map((at) => field({ key: `q${at}`, label: long(at, ` ${PREAMBLE}`), options: YES_NO })));
  assert.equal(new Set(two.asked.map((one) => one.answerId)).size, 2, 'two on one form are two questions');
});

test('a question with any word that turns it is never answered by another one', () => {
  const visa = (label, over) => ({ label, meaning: 'sponsorshipRequired', options: YES_NO, ...over });
  const auth = (label, over) => ({ label, meaning: 'workAuthorization', options: YES_NO, ...over });
  const without = row(531, 'workAuthorization', 'Are you authorized to work in the US without sponsorship?', 'Yes', { scope: { jurisdiction: 'US' } });
  for (const [over, saved] of [
    [visa('Are you authorized to work without sponsorship in the U.S.?'), SPONSOR], [visa('Can you work, e.g. in Ohio, without a sponsor?'), SPONSOR],
    [auth('Are you not authorized to work in the U.S.?'), AUTH], [auth('Are you authorized to work? Do not say yes if you need a visa.'), AUTH],
    [auth('Are you not authorized to work in the US?'), without], [auth('Are you unable to work without sponsorship?'), without], [auth('Are you authorized to work in the US?'), without],
    [auth('Are you authorized to work with or without sponsorship?'), AUTH], [auth('Are you unauthorized to work in the US?'), AUTH],
  ]) for (const more of [{}, { options: undefined }]) for (const value of ['Yes', 'No']) {
    const f = { ...over, ...more };
    assert.deepEqual(stays(f, [saved]), ['parked', '', 1], over.label);
    assert.deepEqual(stays({ ...f, sameAs: as(Number(saved.answerId.slice(-3)), f.options && value, true) }, [saved]), ['parked', '', 1], `${over.label}, said to be the same`);
  }
  // In the same words it is its own answer.
  assert.deepEqual(stays(auth(without.question), [without]), ['prepared', 'Yes', 0]);
  // A box says it as much as a list.
  const box = (label, saved, required) => { const result = run({ key: 'q', type: 'checkbox', about: 'applicant', label, meaning: saved.scope.field, required, visible: true, checked: false }, { saved: [saved] }); return [result.status, result.asked.length]; };
  assert.deepEqual(box('I am authorized to work in the US', AUTH, true), ['prepared', 0]);
  assert.deepEqual(box('I am not authorized to work in the US', AUTH, true), ['parked', 1]);
  assert.deepEqual(box('I do not need sponsorship', { ...SPONSOR, value: 'Yes' }, true), ['parked', 1]);
});

test('an employer sponsorship notice does not reverse the applicant question', () => {
  const preface = 'Healthie is unable to provide sponsorship or transfer VISA';
  const ask = 'Will you now or in the future require visa sponsorship (e.g., H-1B, OPT extension, or similar)?';
  const saved = [{ ...SPONSOR, question: 'Do you need sponsorship to work in US?' }];
  const field = (label) => ({ label, meaning: 'sponsorshipRequired', type: 'textarea' });
  const more = { job: { employer: 'Healthie' } };
  assert.deepEqual(stays(field(`${preface}: ${ask}`), saved, more), ['prepared', 'No', 0]);
  assert.deepEqual(stays(field(`${preface}: ${ask}`), saved, { ...more, jurisdiction: 'CA' }), ['parked', '', 1]);
  assert.deepEqual(stays(field(`${preface}: ${ask.replace('H-1B', 'Canada')}`), saved, more), ['parked', '', 1]);
  assert.deepEqual(stays(field(`${preface}: ${ask}`), saved), ['parked', '', 1]);
  for (const question of ['Can you work without sponsorship?', 'Will you not require visa sponsorship?', 'Will you require visa sponsorship to work in Canada?']) {
    assert.deepEqual(stays(field(`${preface}: ${question}`), saved, more), ['parked', '', 1], question);
  }
  assert.deepEqual(stays(field(`${preface}, and if you cannot start now: ${ask}`), saved, more), ['parked', '', 1]);
});

test('only a bare yes or no says yes or no', () => {
  const auth = (options, sameAs) => ({ label: 'Are you allowed to work in the US?', meaning: 'workAuthorization', options, ...(sameAs && { sameAs }) });
  for (const options of [['Yes, with sponsorship', 'Yes, without sponsorship', 'No'], ['Yes, I am a US citizen', 'Yes, on a visa', 'No'], ['Yes', 'Yes, on a visa', 'No'], ['Yes, always', 'No']]) {
    for (const only of [true, false]) for (const option of options) assert.deepEqual(stays(auth(options, as(530, option, only)), [AUTH]), ['parked', '', 1], option);
    assert.deepEqual(stays(auth(options), [AUTH]), ['parked', '', 1], options.join());
  }
  assert.deepEqual(stays(auth(['Yes', 'No', 'Other'], as(530, 'Yes')), [AUTH]), ['prepared', 'Yes', 0]);
});

test('a question that names another country than the job is asked', () => {
  for (const label of ['Are you authorized to work in Canada?', 'Can you work in the UAE?', 'Are you authorized to work in the US and Mexico?']) assert.deepEqual(stays({ label, meaning: 'workAuthorization', options: YES_NO }, [AUTH]), ['parked', '', 1], label);
});

test('every question that is asked is settled by its answer', () => {
  const bound = as(509, 'I am bound by none', true);
  const list = (options, over) => ({ options, ...over });
  const forms = {
    'a legal one that cannot be checked': [{ label: 'If so, can you share the non-compete agreement?', ...list(['Yes', 'No', 'I am bound by none']), sameAs: bound }, 'I am bound by none'],
    'one turned round': [{ label: 'Are you authorized to work without sponsorship?', meaning: 'sponsorshipRequired', options: YES_NO }, 'Yes', { needs: true }],
    'one marked general': [{ label: 'Are you comfortable sitting for long?', options: YES_NO, general: true }, 'Yes'],
    'one of the employer': [{ label: 'Why this role?' }, 'I like it'], 'a follow-up': [{ label: 'If yes, please explain.' }, 'I did'],
    'a follow-up said to be general': [{ label: 'If yes, please explain.', general: true }, 'I did'],
    'a state': [{ label: 'State', meaning: 'state' }, 'Utah'], 'a state of a few': [{ label: 'State', meaning: 'state', options: ['Utah', 'Iowa', 'Other'] }, 'Other'],
    'a source': [{ label: 'How did you hear about us?', meaning: 'heardAbout', options: ['Radio', 'Other'] }, 'Other'],
    'pay': [{ label: 'Pay you want', meaning: 'salaryExpectation' }, '50000'], 'pay of a kind': [{ label: 'Pay you want', meaning: 'salaryExpectation', currency: 'EUR', period: 'month', basis: 'base' }, '5000'],
    'pay in another currency than was said': [{ label: 'Yearly pay (CAD)', meaning: 'salaryExpectation', currency: 'USD', period: 'year', basis: 'base' }, '50000'],
    'a start': [{ label: 'Start', meaning: 'startDate', type: 'date' }, '2099-06-01', { saved: [row(534, 'startDate', 'Start', 'June 1')] }], 'a first name': [{ label: 'First name', meaning: 'firstName' }, 'Sam'],
    'a town of a list': [{ label: 'City', meaning: 'city', type: 'select', drawn: 'list', search: true, offers: ['Ames, Iowa, United States', 'Orem, Utah, United States'] }, 'Orem, Utah, United States'],
    'moving': [{ label: 'Would you never move?', meaning: 'willingToRelocate', options: YES_NO }, 'No'],
    'several': [{ label: 'Which tools?', options: ['Saw', 'Drill'], several: true, values: [] }, 'Saw'],
    'gender': [{ label: 'Gender', meaning: 'demographics.gender', options: ['Male', 'Female'] }, 'Male'],
    'somebody else': [{ label: 'Name', meaning: 'fullName', section: 'Emergency contact', about: 'other' }, 'Kim'],
  };
  const saved = [BOUND, SPONSOR, YEAR];
  for (const [name, [over, value, how]] of Object.entries(forms)) for (const jurisdiction of ['US', '']) {
    if (jurisdiction === '' && how?.needs) continue; // it asks for the country first
    let all = [...saved, ...how?.saved ?? []];
    // Some are asked for the plain fact first and then for this list.
    for (let i = 0; i < 3; i += 1) {
      const result = run(field(over), { saved: all, jurisdiction });
      if (result.status === 'prepared') { all = null; break; }
      assert.equal(result.asked.length, 1, `${name}, ${jurisdiction}: ${result.reasons}`);
      const [asked] = result.asked;
      assert.ok(asked.scope.jurisdiction, `${name} has a scope that matches`);
      assert.ok(!all.some((one) => one.answerId === asked.answerId), `${name}, ${jurisdiction} is not asked again`);
      const says = asked.choices.length && !asked.choices.includes(value) ? asked.choices[0] : value;
      all = [...all, { ...asked, value: says, source: 'person', answeredAt: NOW }];
    }
    assert.equal(all, null, `${name}, ${jurisdiction} is settled`);
  }
});

// Whatever a field means, however it is drawn and whatever was saved before.
test('any question is asked once: its answer settles it on the next reading', () => {
  const MEANINGS = ['fullName', 'firstName', 'lastName', 'preferredName', 'phone', 'phoneCountry', 'phoneType', 'country', 'location', 'street', 'city', 'state', 'postcode', 'startDate', 'willingToRelocate', 'heardAbout', 'portfolioLink', 'linkedinLink', 'githubLink', 'referenceLink',
    'workAuthorization', 'sponsorshipRequired', 'citizenship', 'salaryExpectation', 'retentionConsent', 'demographics.gender', 'question.other', undefined];
  const LABELS = ['Tell us about it, please', 'Would you never do it?', 'I am unwilling to do it', 'Is it so in Canada?', 'Does it suit you for this role?', 'If not, is it so?', `${PREAMBLE}Would you not do it?${PREAMBLE}`];
  const SAYS = { phone: '+1 202 555 0143', phoneCountry: '+1', phoneType: 'Mobile', country: 'United States', state: 'Ohio', startDate: '2099-06-01' };
  const drawn = { text: {}, select: { type: 'select', options: YES_NO }, radio: { type: 'radio', options: YES_NO }, checkbox: { type: 'checkbox', checked: false }, date: { type: 'date' }, search: { type: 'select', drawn: 'list', search: true, offers: YES_NO }, several: { type: 'select', options: YES_NO, several: true, values: [] } };
  const stuck = [];
  let n = 0;
  for (const meaning of MEANINGS) for (const [type, over] of Object.entries(drawn)) for (const label of LABELS) for (const more of [{}, { general: true }, { about: 'other', section: 'Emergency contact' }]) for (const before of ['', 'Yes']) {
    const own = { meaning: meaning ?? 'question.mine', ...(meaning === 'salaryExpectation' && { currency: 'USD', period: 'year', basis: 'base' }) };
    const saved = before && meaning !== 'demographics.gender' ? [row(570, meaning === 'salaryExpectation' ? `${meaning}/USD/year/base` : own.meaning, 'Is it so?', before, { scope: { jurisdiction: /^(work|sponsor|citizen|retention)/.test(meaning) ? 'US' : 'any' } })] : [];
    if (before && !saved.length) continue;
    const name = JSON.stringify([meaning, type, label.slice(0, 40), more, before]);
    let all = saved;
    let last;
    for (let i = 0; i < 4; i += 1) {
      n += 1;
      try { last = run(field({ label, ...own, ...over, ...more, ...(meaning === undefined && { meaning: undefined }) }), { saved: all }); } catch (error) { stuck.push(`${name}: ${error.message}`); last = null; break; }
      const open = last.asked.filter(({ value }) => value === '');
      if (last.status !== 'parked' || !open.length) break;
      all = [...all, ...open.map((one) => ({ ...one, value: one.choices[0] ?? SAYS[meaning] ?? 'Yes', source: 'person', answeredAt: NOW }))];
      last = null;
    }
    // It may still stop for something the person must do, but never for an answer they gave.
    if (!last) stuck.push(`${name}: asked again and again`);
    else if (last.status === 'parked' && judge(last.store, { ...last.store.applications.find((a) => a.applicationId === ids.app.H), ...last.changes }).due) stuck.push(`${name}: ${last.reasons}`);
  }
  assert.ok(n > 5000, `${n}`);
  assert.deepEqual([stuck.length, stuck.slice(0, 12)], [0, []]);
});

test('an offered place must agree with the state and the country, and doubt is asked', () => {
  const place = (n, meaning, value) => row(n, meaning, meaning, value);
  const town = (offers, city, over = {}, meaning = 'city') => run(field({ label: 'Location (City)', meaning, type: 'select', drawn: 'list', search: true, canClear: true, offers: [offers].flat() }), { saved: [place(521, meaning, city), ...(over.state ? [place(522, 'state', over.state)] : []), ...(over.country ? [place(523, 'country', over.country)] : [])] });
  for (const meaning of ['city', 'location']) {
    for (const [offer, city, over] of [
      ['London, England, United Kingdom', 'London', { state: 'ON' }], ['Springfield, Queensland, Australia', 'Springfield', { state: 'IL' }], ['Springfield, Illinois, Canada', 'Springfield, Illinois, United States'],
      ['Springfield, Illinois, Canada', 'Springfield, Illinois'], ['Berlin, DE', 'Berlin', { state: 'Delaware' }], ['Berlin, Germany', 'Berlin', { state: 'Delaware' }], ['Berlin, Delaware, United States', 'Berlin, DE'],
      ['London, Ontario, Canada', 'London', { country: 'United Kingdom' }], ['London, Ontario, Canada', 'London', { country: 'Canada' }], ['Springfield, Illinois, United States', 'Springfield'], ['Springfield, Illinois, United States', 'Springfield', { country: 'United States' }],
      ['Paris, Texas', 'Paris', { country: 'France' }], ['London, England, United Kingdom', 'London', { country: 'United Kingdom' }], ['Springfield', 'Springfield, Illinois'], ['Springfield, Sangamon, Illinois', 'Springfield', { state: 'Illinois' }],
    ]) assert.deepEqual([town(offer, city, over, meaning).status, town(offer, city, over, meaning).held], ['parked', ['']], `${meaning}: ${city} ${JSON.stringify(over)} -> ${offer}`);
    for (const [offer, city, over] of [
      ['Springfield, Illinois, United States', 'Springfield', { state: 'IL' }], ['Springfield, IL, USA', 'Springfield, Illinois'], ['Dayton, OH', 'Dayton, Ohio'], ['Springfield, Illinois, United States', 'Springfield, IL', { country: 'United States' }],
      ['London, England, United Kingdom', 'London, England', {}], ['Berlin, Germany', 'Berlin', { country: 'Germany' }], ['London, Ontario, Canada', 'London, Ontario'],
    ]) assert.deepEqual(town(offer, city, over, meaning).held, [offer], `${meaning}: ${city} ${JSON.stringify(over)} -> ${offer}`);
  }
});

test('a place chosen from what a list offered stays', () => {
  const offers = ['Shelbyville, Illinois, United States', 'Decatur, Illinois, United States'];
  const list = (over) => field({ label: 'Location (City)', meaning: 'city', type: 'select', drawn: 'list', search: true, canClear: true, ...over });
  const saved = [row(521, 'city', 'city', 'Springfield'), row(522, 'state', 'state', 'Illinois')];
  const first = run(list({ offers }), { saved });
  const then = [...saved, ...answered(first, offers[0])];
  assert.deepEqual(run(list({ offers }), { saved: then }).held, [offers[0]]);
  const result = run(list({ value: offers[0], ours: offers[0] }), { saved: then });
  assert.deepEqual([result.status, result.held], ['prepared', [offers[0]]]);
  for (const over of [{}, { ours: offers[1] }, { ours: offers[0], label: 'City of birth' }]) assert.notDeepEqual(run(list({ value: offers[0], ...over }), { saved: then }).held, [offers[0]], `nor what the page came with: ${JSON.stringify(over)}`);
  assert.notDeepEqual(run(list({ value: offers[1] }), { saved: then }).held, [offers[1]], 'but not one they did not choose');
  // Left blank by the person, it is not taken from anywhere else.
  assert.deepEqual(run(list({ offers: ['Springfield, Illinois, United States'], required: false }), { saved: [row(521, 'city', 'city', LEAVE_BLANK), row(520, 'location', 'location', 'Springfield, Illinois')] }).held, ['']);
});

test('an answer serves its own employer, unless the question is general', () => {
  const ask = (over) => { const h = run(field(over), { saved: [BOUND] }); const then = [BOUND, ...answered(h, over.options ? 'No' : 'So it is')]; return { h, f: run(field({ ...over, sameAs: undefined }), { saved: then, letter: 'F' }), scope: h.asked[0].scope }; };
  const same = as(509, 'No', true);
  for (const [label, sameAs] of [
    ['Do you have any conflicts of interest?', same], ['Have you previously applied?', undefined], ['Were you referred by an employee?', undefined], ['Are you willing to commute to the office?', undefined],
    ['Do you have an agreement that limits your work?', same], ['Have you worked for us?', undefined],
  ]) for (const general of [undefined, ...(/limits/.test(label) ? [] : [true])]) {
    const { h, f, scope } = ask({ label, options: YES_NO, sameAs, general });
    assert.deepEqual([h.status, scope.recipient, f.status, f.held], ['parked', ['employer-h'], 'parked', ['']], `${label} ${general}`);
  }
  // A follow-up belongs to its form.
  for (const label of ['If yes, please explain.', 'If so, please explain.', 'Please explain', 'If you answered yes, give the date', 'Give details of the above']) for (const general of [undefined, true]) assert.equal(ask({ label, general }).scope.reuse, 'application', label);
  // What is about the job or its office is for that application alone.
  for (const label of ['Do you have any conflict of interest with this role?', 'Do you have an agreement that limits you in the position?', 'Would you be bound by an agreement in this office?']) assert.equal(ask({ label, options: YES_NO, sameAs: same }).scope.reuse, 'application', label);
  const suits = row(533, 'question.suits', 'Does the schedule of this role suit you?', 'Yes', { scope: { recipient: ['employer-h'] } });
  assert.deepEqual(stays({ label: 'Does our schedule suit you?', options: YES_NO, sameAs: as(533, 'Yes', true) }, [suits]), ['parked', '', 1]);
  // One that stands alone, as whoever read it says.
  const { scope, f } = ask({ label: 'Are you comfortable sitting for long?', options: YES_NO, general: true });
  assert.deepEqual([scope.recipient, scope.reuse, f.status, f.held], ['any', 'reusable', 'prepared', ['No']]);
  // An answer about one employer, though saved for all, says nothing of another.
  assert.deepEqual(stays({ label: 'Were you employed at Example Co?', options: YES_NO, sameAs: as(532, 'No', true) }, [row(532, 'question.worked', 'Have you worked for this employer?', 'No')]), ['parked', '', 1]);
  assert.equal(run(field({ label: 'Do you sit?', general: 'yes' })).status, 'refused');
});

test('who stands beside another person’s name is theirs unless the field says it is the applicant’s', () => {
  const at = (key, label, meaning) => ({ key, label, meaning, section: 'Additional Details', visible: true });
  const marked = (...more) => [...aboutOthers([...more], []).keys()].map((f) => f.key);
  const person = [at('n', 'Name', 'fullName'), at('p', 'Phone', 'phone'), at('r', 'Relationship to you')];
  const theirs = [at('li', 'LinkedIn', 'linkedinLink'), at('gh', 'GitHub', 'githubLink'), at('s', 'Start date', 'startDate'), at('w', 'Work authorization', 'workAuthorization'), at('pay', 'Salary', 'salaryExpectation'), at('job', 'Job title')];
  assert.deepEqual(marked(...person, ...theirs).sort(), ['gh', 'job', 'li', 'n', 'p', 'pay', 'r', 's', 'w']);
  assert.deepEqual(marked(...person, at('v', 'Will you require sponsorship?', 'sponsorshipRequired')), ['n', 'p', 'r']);
  // Also beside a whole question about them.
  assert.deepEqual(marked(at('n', 'Name', 'fullName'), at('p', 'Phone', 'phone'), at('q', LAST), theirs[0]).sort(), ['li', 'n', 'p', 'q']);
});

test('pay that is not fully understood is asked', () => {
  const pay = (label, over) => stays({ label, meaning: 'salaryExpectation', sameAs: as(500, over?.option, true), ...over, option: undefined }, SAVED);
  const asked = ['parked', '', 1];
  for (const label of ['Yearly pay (CAD)', 'Desired yearly salary in Euros', 'Yearly pay in Canadian Dollars', 'Yearly pay, A$', 'Yearly pay in CA$', 'Yearly pay (C$)', 'Yearly salary in pounds', 'Yearly pay, USD or EUR', 'Pay, $/hr', 'Pay $/hrs', 'Pay, $/mo', 'Pay in $ per wk', 'Pay, bi-weekly', 'Pay per fortnight', 'Pay, not per year']) assert.deepEqual(pay(label), asked, label);
  for (const label of ['Yearly pay (USD)', 'Pay, US$ per yr', 'Yearly pay in US dollars', 'Pay in $/yr', 'Annual pay in dollars']) assert.deepEqual(pay(label), ['prepared', '45000', 0], label);
  const band = (label, options, option) => pay(label, { options, option, sameAs: as(500, option, true) });
  for (const [label, options, option] of [
    ['Yearly pay (CAD)', ['$40,000 - $50,000', '$50,001+'], '$40,000 - $50,000'], ['Yearly pay in Euros', ['$40,000 - $50,000', '$50,001+'], '$40,000 - $50,000'],
    ['Yearly pay', ['No more than $40,000', 'More'], 'No more than $40,000'], ['Yearly pay', ['Not less than $40,000', 'Less'], 'Not less than $40,000'], ['Yearly pay', ['Under $1M', 'Over $1M'], 'Over $1M'],
    ['Yearly pay', ['1) $50k+', '2) Less'], '1) $50k+'], ['Yearly pay', ['>$45k', '<=$40k'], '>$45k'], ['Yearly pay', ['$40k (2 people, 50k)', 'More'], '$40k (2 people, 50k)'], ['Yearly pay', ['$40Q+', 'Less'], '$40Q+'],
    ['Pay', ['$40,000/mo - $50,000/mo', 'More'], '$40,000/mo - $50,000/mo'],
  ]) assert.deepEqual(band(label, options, option), asked, `${label}: ${option}`);
  for (const [options, option] of [[['Under $1M', 'Over $1M'], 'Under $1M'], [['$40k - $50k', 'Over $1M'], '$40k - $50k'], [['1) $40k+', '2) Less'], '1) $40k+'], [['<$45k', '>=$45k'], '>=$45k'], [['40-50k', '50-60k'], '40-50k']]) assert.deepEqual(band('Yearly pay', options, option), ['prepared', option, 0], option);
  // What the form was said to pay in, against its own words.
  const direct = (label, over) => stays({ label, meaning: 'salaryExpectation', currency: 'USD', period: 'year', basis: 'base', ...over }, SAVED);
  assert.deepEqual([direct('Yearly base pay'), direct('Yearly pay (CAD)'), direct('Pay per month')], [['prepared', '45000', 0], asked, asked]);
  // "5+" is no number.
  const years = row(533, 'question.years', 'How many years have you sold cars?', '5+ years');
  assert.deepEqual(stays({ label: 'Years of selling cars?', options: ['3-5 years', '6-9 years'], sameAs: as(533, '3-5 years', true) }, [years]), asked);
  assert.deepEqual(stays({ label: 'Years of selling cars?', options: ['3-5 years', '6-9 years'], sameAs: as(533, '3-5 years', true) }, [{ ...years, value: '4 years' }]), ['prepared', '3-5 years', 0]);
});
