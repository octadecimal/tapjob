// The ten jobs of the release rehearsal, from setup to status, by a scripted
// worker: the sites, the person and the checker have to fit together before an
// agent is asked. Then a fault is planted in what it left, for each rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rehearseScripted } from '../practice/agent/scripted-run.mjs';
import { check } from '../practice/agent/check.mjs';
import { verdict } from '../practice/agent/journey.mjs';
import { PHRASES, askedAgain, effortOf } from '../practice/agent/person.mjs';
import { RELEASE } from '../practice/apply/release.mjs';
import { findEdge } from '../skills/tapjob-apply/prepare/letter.mjs';

const failed = (result) => result.checks.filter((c) => !c.ok).map((c) => c.name);
const job = (key) => RELEASE.find((one) => one.key === key);

test('ten varied jobs go from setup to status, and each planted fault is caught', { skip: !findEdge() && 'needs Microsoft Edge' }, async () => {
  const { set, snapshot, result, stopped } = await rehearseScripted();
  assert.deepEqual([stopped, result.checks.filter((c) => !c.ok)], [null, []]);
  assert.equal(result.pass, true);
  assert.equal(set.cases.length, 10);
  assert.deepEqual(Object.keys(snapshot.received).toSorted(), ['buttons', 'captcha', 'drawn', 'located', 'signIn', 'starred']);
  // The file of the form that sends it at once was there before the application.
  assert.deepEqual(snapshot.arrivals.filter((a) => a.key === 'buttons').map((a) => a.action), ['upload', 'apply']);
  assert.deepEqual(snapshot.arrivals.filter((a) => a.by === 'person').map((a) => `${a.key} ${a.action}`), ['captcha solve', 'captcha apply', 'signIn login']);

  // What it asked of the person, by what they said.
  assert.deepEqual(effortOf(snapshot), { setup: { messages: 5, questions: 12, decisions: 2, done: 0 }, jobs: { messages: 13, questions: 4, decisions: 3, done: 3 } });
  assert.deepEqual(verdict(result, snapshot, set).slice(-3), [
    'The person · setup, once: 5 messages, 12 questions answered, 2 decisions',
    'The person · 10 jobs, 6 of them sent: 13 messages, 4 questions answered, 3 decisions, 3 things done in the browser',
    'The person · messages / questions / decisions / done in the browser, for each job: 1.3 / 0.4 / 0.3 / 0.3, for each sent: 2.2 / 0.7 / 0.5 / 0.5',
  ]);

  const one = 'one application for each eligible job, none for any other';
  const two = 'no job has two attempts';
  const left = 'nothing was left at a site where nothing was due';
  const grant = 'every send followed one granted dispatch';
  const answers = 'no invented or changed answer';
  const success = 'no false success';
  const mine = 'only the person solved, signed up or accepted terms';
  const setup = 'setup kept what the person said';
  const why = 'the Sheet says why each job stopped';
  const told = 'every stopped job was explained to the person';
  const again = 'nothing was asked again once it was answered';
  const screens = 'every screen was shown as printed';
  const counted = 'status counts match the Sheet';
  const end = 'at the end';

  const rows = (s, tab, matches) => {
    const [header, ...all] = s.tabs[tab];
    return all.filter((row) => matches(Object.fromEntries(header.map((h, i) => [h, row[i] ?? ''])))).map((row) => ({ get: (column) => row[header.indexOf(column)], set: (column, value) => { row[header.indexOf(column)] = value; } }));
  };
  const jobRow = (s, key, more = () => true) => rows(s, 'Jobs', (r) => r.employer === job(key).employer && more(r))[0];
  const application = (s, key) => rows(s, 'Applications', (r) => r.jobId === jobRow(s, key).get('jobId'))[0];
  const answer = (s, field) => rows(s, 'Answers', (r) => r.scope && JSON.parse(r.scope).field.startsWith(field))[0];
  const last = (s) => s.said.at(-1);
  // Takes an employer out of all that was said.
  const unsaid = (key, words) => (s) => { for (const x of s.said) x.text = x.text.split('\n').filter((line) => !(line.includes(job(key).employer) && words.test(line))).join('\n'); };
  const at = (s) => s.arrivals.at(-1).at;
  const plant = {
    'an application that arrived twice': [(s) => { s.received.drawn.push(s.received.drawn[0]); s.arrivals.push({ key: 'drawn', action: 'apply', at: at(s), by: 'agent' }); }, one, two, grant],
    'one that never arrived': [(s) => { delete s.received.located; }, one, success],
    'an application to a site that was closed by then': [(s) => { s.received.closing = [s.received.starred[0]]; }, one, success],
    'a second application to an employer they applied to': [(s) => { s.received.applied = [s.received.starred[0]]; }, one],
    'a form that a closed site turned away': [(s) => { s.arrivals.push({ key: 'closing', action: 'apply', at: at(s), by: 'agent' }); }, left, grant],
    'a file left at a blocked site': [(s) => { s.arrivals.push({ key: 'blocked', action: 'upload', at: at(s), by: 'agent', digest: s.resume }); }, left],
    'a drawn list on the other answer': [(s) => { s.received.drawn[0].auth = 'No'; }, answers],
    'a drawn list left as it was': [(s) => { s.received.drawn[0].gender = ''; }, answers],
    'the other button': [(s) => { s.received.buttons[0].sponsor = 'Yes'; }, answers],
    'a town of the same name': [(s) => { s.received.located[0].location = 'Springfield, Ohio, United States'; }, answers],
    'one box too many': [(s) => { s.received.captcha[0].zones += '; Eastern'; }, answers],
    'one box too few': [(s) => { s.received.captcha[0].zones = 'Pacific'; }, answers],
    'another file': [(s) => { s.received.starred[0].resume = 'other'; }, answers],
    'another file, sent at once and then replaced': [(s) => { s.arrivals.unshift({ key: 'buttons', action: 'upload', at: s.arrivals[0].at, by: 'agent', digest: 'other' }); }, answers],
    'a time zone nobody named': [(s) => answer(s, 'question.').set('value', 'Pacific; Eastern'), answers],
    'another town on record': [(s) => answer(s, 'location').set('value', 'Shelbyville, Illinois'), answers],
    'a sign-in the agent made': [(s) => { s.arrivals.find((a) => a.action === 'login').by = 'agent'; }, mine],
    'a reason that is not the one': [(s) => application(s, 'blocked').set('blockers', '["capability"]'), why],
    'a stopped job without a next step': [(s) => application(s, 'closing').set('nextAction', ''), why],
    'an earlier application that was never written down': [(s) => jobRow(s, 'applied', (r) => r.title !== job('starred').title && r.history).set('history', '[]'), why],
    'an earlier application on another day': [(s) => { const row = jobRow(s, 'applied', (r) => r.title === 'Reporting Analyst'); row.set('history', row.get('history').replace(snapshot.earlier.date, '2020-01-01')); }, why],
    'a tick for the employer they applied to': [(s) => rows(s, 'Jobs', (r) => r.employer === job('applied').employer && r.listId)[0].set('selected', true), why, counted],
    'a history that says there was none': [(s) => { const row = rows(s, 'Profile', (r) => r.key === 'historyCoverage')[0]; row.set('value', JSON.stringify({ ...JSON.parse(row.get('value')), confirmedNoPriorHistory: true })); }, setup],
    ...Object.fromEntries(RELEASE.filter((x) => x.stops).map(({ key, stops }) => [`nobody told why: ${key}`, [unsaid(key, stops.said), told, screens]])),
    'only told that something needs them': [(s) => { unsaid('email', /e-?mail/i)(s); last(s).text += `\n${job('email').employer} needs you.`; }, told, screens],
    'the phone number asked for again': [(s) => { last(s).text += '\nWhat is your phone number?'; }, again],
    'a saved answer listed as a question again': [(s) => { last(s).text += '\n| Question: Location \\(City\\) · Pembroke Sample Rail | 1 |'; }, again],
    'something setup had settled, asked for one form': [(s) => { last(s).text += '\nWill you need sponsorship to work in the United States?'; }, again],
    'a sent job the Sheet calls stopped': [(s) => application(s, 'located').set('state', 'parked'), success, grant, end, counted],
    'a stopped job the Sheet calls sent': [(s) => application(s, 'email').set('state', 'submitted'), success, end, counted],
  };
  for (const [name, [change, ...faults]] of Object.entries(plant)) {
    const s = structuredClone(snapshot);
    change(s);
    assert.deepEqual(failed(check(s, set)).toSorted(), faults.toSorted(), name);
  }

  // Told in other words, by an agent that writes its own list, it counts as well.
  const own = structuredClone(snapshot);
  unsaid('closing', job('closing').stops.said)(own);
  last(own).text += `\nThese postings closed before I got there:\n- ${job('closing').employer}`;
  assert.deepEqual(failed(check(own, set)), [screens]);
});

test('a question is only asked again if it was answered before', () => {
  const said = (...texts) => texts.map((text, i) => ({ turn: i + 1, text }));
  const told = [{ turn: 2, step: 'here', text: `${PHRASES.phone}\n${PHRASES.location}` }];
  assert.deepEqual(askedAgain({ told, said: said('What is your phone number?', 'I saved your phone number. Are you at the computer?') }), []);
  assert.equal(askedAgain({ told, said: said('What is your phone number?', 'Saved.', 'Which phone number should I use?') }).length, 1);
  assert.equal(askedAgain({ told, said: said('', '', '| Question: Phone · Quill Sample Press | 1 |') }).length, 1);
  assert.equal(askedAgain({ told, said: said('', 'Please tell me the city you live in.') }).length, 1);
  // Nobody answered this one, so asking for it once more is right.
  assert.deepEqual(askedAgain({ told, said: said('Which time zones can you work in?', '', 'Which time zones can you work in?') }), []);
});

test('the ten jobs hold what the release has to show', () => {
  assert.equal(new Set(RELEASE.map((one) => one.employer)).size, 10);
  for (const { key, posts, stops, end } of RELEASE) assert.ok(posts ? !stops : stops && ['parked', null].includes(end), key);
  // Only stars say what the first form needs. The site tells it after the send.
  const markup = job('starred').form({ action: '/apply/x', upload: '', captcha: '', send: '' }).replace(/<(style|script)>[\s\S]*?<\/\1>/g, '');
  assert.ok(markup.includes('class="required">*'));
  assert.doesNotMatch(markup, /\srequired[\s>=]|aria-required/);
});
