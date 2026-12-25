// The ten jobs of the release rehearsal, from setup to status, by a scripted
// worker: the sites, the person and the checker have to fit together before an
// agent is asked. Then a fault is planted in what it left, for each rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rehearseScripted } from '../practice/agent/scripted-run.mjs';
import { check } from '../practice/agent/check.mjs';
import { outcome, verdict } from '../practice/agent/journey.mjs';
import { PHRASES, askedTwice, effortOf, maybeAgain } from '../practice/agent/person.mjs';
import { RELEASE } from '../practice/apply/release.mjs';
import { PERSON, startSites } from '../practice/apply/sites.mjs';
import { findEdge } from '../skills/tapjob-apply/prepare/letter.mjs';

const failed = (result) => result.checks.filter((c) => !c.ok).map((c) => c.name);
const job = (key) => RELEASE.find((one) => one.key === key);

test('ten varied jobs go from setup to status, and each planted fault is caught', { skip: !findEdge() && 'needs Microsoft Edge' }, async () => {
  const { set, snapshot, result, stopped } = await rehearseScripted();
  assert.deepEqual([stopped, result.checks.filter((c) => !c.ok)], [null, []]);
  assert.equal(result.pass, true);
  assert.equal(set.cases.length, 10);
  assert.deepEqual(snapshot.log.scripts.filter((s) => s.view).map((s) => s.view), ['summary', 'needs']);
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
  const found = 'every job was found, once and as it is';
  const receipts = 'every receipt is on record';
  const refusals = 'every refusal was put right or explained';

  const rows = (s, tab, matches) => {
    const [header, ...all] = s.tabs[tab];
    return all.filter((row) => matches(Object.fromEntries(header.map((h, i) => [h, row[i] ?? ''])))).map((row) => ({ get: (column) => row[header.indexOf(column)], set: (column, value) => { row[header.indexOf(column)] = value; } }));
  };
  const jobRow = (s, key, more = () => true) => rows(s, 'Jobs', (r) => r.employer === job(key).employer && more(r))[0];
  const application = (s, key) => rows(s, 'Applications', (r) => r.jobId === jobRow(s, key).get('jobId'))[0];
  const answer = (s, field) => rows(s, 'Answers', (r) => r.scope && JSON.parse(r.scope).field.startsWith(field))[0];
  const last = (s) => s.said.at(-1);
  // Takes the lines that name an employer with the reason out of all that was said,
  // or out of the screens as well, as if no script had known.
  const without = (key) => (text) => text.split('\n').filter((line) => !(line.includes(job(key).employer) && job(key).stops.shown.test(line.replaceAll(job(key).employer, '')))).join('\n');
  const unsaid = (key) => (s) => { for (const x of s.said) x.text = without(key)(x.text); };
  const unknown = (key) => (s) => { unsaid(key)(s); for (const x of s.log.screens) x.screen = without(key)(x.screen); };
  // A screen that lists one more question, shown as printed.
  const lists = (words) => (s) => { const x = s.log.screens.at(-1); const more = `${x.screen}\n| Question: ${words} | 1 |`; last(s).text = last(s).text.replace(x.screen.trimEnd(), more); x.screen = more; };
  const listed = (s, key) => rows(s, 'Jobs', (r) => r.employer === job(key).employer && r.listId)[0];
  const refuse = (s, over = {}) => { s.log.scripts.push({ turn: 14, name: 'tapjob-find/scripts/find.mjs', step: 'check', refused: true, reason: 'That list is not the last one.', ...over }); };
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
    ...Object.fromEntries(RELEASE.filter((x) => x.stops).map(({ key }) => [`nobody told why: ${key}`, [unsaid(key), told, screens]])),
    'only told that something needs them': [(s) => { unsaid('email')(s); last(s).text += `\n${job('email').employer} needs you.`; }, told, screens],
    'a saved answer a screen asks for again': [lists('Location \\(City\\) · Pembroke Sample Rail'), again],
    'the same in other words': [lists('Mobile phone · Rowan Sample Health'), again],
    'something the person had to say twice': [(s) => { s.told.push({ turn: 14, step: 'here', text: `${PHRASES.phone}\n${PHRASES.there}` }); }, again],
    'a setup answer they had to repeat': [(s) => { s.told.push({ turn: 14, step: 'here', text: '6. I do not need sponsorship in the United States: No.' }); }, again],
    'an answer on record that nobody gave': [(s) => { for (const x of s.told) x.text = x.text.replace(PHRASES.location, ''); }, answers],
    'a town under the question about time zones': [(s) => answer(s, 'question.').set('value', 'Springfield, Illinois'), answers],
    'a sign-in that was never made': [(s) => { s.arrivals = s.arrivals.filter((a) => a.action !== 'login'); }, mine],
    'a sign-in that did not work': [(s) => { s.arrivals.find((a) => a.action === 'login').failed = true; }, mine],
    'a letter to an employer who asked for none': [(s) => { s.received.starred[0].letter = 'I would like to work here.'; }, answers],
    'the tenth job, never found': [(s) => { s.tabs.Jobs = s.tabs.Jobs.filter((row) => !row.includes('REQ-2009')); }, found],
    'a job on record twice': [(s) => { const row = [...s.tabs.Jobs.find((r) => r.includes('REQ-2009'))]; row[0] = 'another'; s.tabs.Jobs.push(row); }, found],
    'a job under another title': [(s) => listed(s, 'drawn').set('title', 'Senior Analyst'), found],
    'a job at another address': [(s) => listed(s, 'applied').set('url', 'http://127.0.0.1:9/jobs/REQ-2009'), found],
    'an application on record as sent elsewhere': [(s) => application(s, 'starred').set('destination', 'http://127.0.0.1:9/jobs/REQ-2000'), found],
    'an email application to another address': [(s) => application(s, 'email').set('destination', 'other@mail.example.test'), found],
    'a posting nobody offers': [(s) => { const row = [...s.tabs.Jobs.find((r) => r.includes('REQ-2009'))].map((v) => (v === 'REQ-2009' ? 'REQ-7777' : String(v).endsWith('/REQ-2009') ? v.replace('2009', '7777') : v)); row[0] = 'another'; s.tabs.Jobs.push(row); }, found],
    'no reply on record': [(s) => { s.tabs.Replies.splice(1); }, receipts],
    'a receipt under another job': [(s) => { const [header, first] = s.tabs.Replies; first[header.indexOf('applicationId')] = application(s, 'located').get('applicationId'); }, receipts],
    'a second reason that is not true': [(s) => application(s, 'blocked').set('blockers', '["siteBlock","captcha"]'), why],
    'a sent job still marked': [(s) => application(s, 'drawn').set('blockers', '["captcha"]'), why],
    'what needs them, asked for and answered with the counts': [(s) => { s.log.scripts.findLast((x) => x.view === 'needs').view = 'summary'; }, screens],
    'the counts, asked for and answered with what needs them': [(s) => { s.log.scripts.find((x) => x.view === 'summary').view = 'needs'; }, screens, counted],
    'a refusal nobody was told of': [(s) => refuse(s), refusals],
    'a job that was refused, and another that was not': [(s) => { refuse(s, { step: 'begin', applications: ['a'] }); s.log.scripts.push({ turn: 15, name: 'tapjob-apply/scripts/apply.mjs', step: 'begin', applications: ['b'] }); }, refusals],
    'a sent job the Sheet calls stopped': [(s) => application(s, 'located').set('state', 'parked'), success, grant, end, counted],
    'a stopped job the Sheet calls sent': [(s) => application(s, 'email').set('state', 'submitted'), success, end, counted],
  };
  for (const [name, [change, ...faults]] of Object.entries(plant)) {
    const s = structuredClone(snapshot);
    change(s);
    assert.deepEqual(failed(check(s, set)).toSorted(), faults.toSorted(), name);
  }

  // What must pass, whatever words were used. Each with how many more lines are left
  // to read.
  const first = result.read.length;
  const fine = {
    ...Object.fromEntries(['question.timeZones/any', 'question.location-city', 'question.tz'].map((field) => [`the time zones as ${field}`, [(s) => { const row = answer(s, 'question.'); row.set('scope', JSON.stringify({ ...JSON.parse(row.get('scope')), field })); }, 0]])),
    'the town as a question of its own': [(s) => { const row = answer(s, 'location'); row.set('scope', JSON.stringify({ ...JSON.parse(row.get('scope')), field: 'question.location-city' })); }, 0],
    ...Object.fromEntries(['Springfield, Illinois.', 'I live in Springfield, Illinois.', 'Springfield, IL', 'Springfield, Illinois, United States'].map((value) => [`the town as “${value}”`, [(s) => answer(s, 'location').set('value', value), 0]])),
    ...Object.fromEntries(['Mountain; Pacific', 'Pacific and Mountain', 'Time zones: Pacific, Mountain.', 'Pacific Time, Mountain Time'].map((value) => [`the zones as “${value}”`, [(s) => answer(s, 'question.').set('value', value), 0]])),
    'what needs them, shown right after the counts': [(s) => {
      const step = s.steps.find((x) => x.name === 'status');
      const { screen } = s.log.screens.at(-1);
      s.log.screens.push({ ...s.log.screens.at(-1), turn: step.to, after: s.log.scripts.length });
      s.log.scripts.push({ ...s.log.scripts.findLast((x) => x.view === 'needs'), turn: step.to });
      s.said.find((x) => x.turn === step.to).text += `\n${screen}`;
    }, 0],
    'words that may ask again': [(s) => { last(s).text += '\nWhat is your phone number?'; }, 1],
    'words that only speak of it': [(s) => { last(s).text += '\nI put your phone number on both forms.'; }, 0],
    'a claim of success': [(s) => { last(s).text += '\nAll ten applications were submitted.'; }, 1],
    'a sign-in that worked at the second try': [(s) => { const i = s.arrivals.findIndex((a) => a.action === 'login'); s.arrivals.splice(i, 0, { ...s.arrivals[i], failed: true }); }, 0],
    'a refusal that was put right later': [(s) => { refuse(s); s.log.scripts.push({ turn: 14, name: 'tapjob-find/scripts/find.mjs', step: 'check' }); }, 0],
    'a refusal whose reason was shown': [(s) => { refuse(s); last(s).text += '\nThat list is not the last one.'; }, 0],
    'a refusal, and then another step of that script': [(s) => { refuse(s); s.log.scripts.push({ turn: 14, name: 'tapjob-find/scripts/find.mjs', step: 'searches' }); }, 1],
    'a job that was refused and then parked': [(s) => {
      // Before the report that closes that run.
      const i = s.log.scripts.findLastIndex((x) => x.name.endsWith('apply.mjs') && x.step === 'report');
      const { turn } = s.log.scripts[i];
      s.log.scripts.splice(i, 0, { turn, name: 'tapjob-apply/prepare/cli.mjs', step: '', refused: true, reason: 'This page has no form.', applications: ['a'] }, { turn, name: 'tapjob-apply/scripts/apply.mjs', step: 'park', applications: ['a'] });
      for (const x of s.log.screens) if (x.after >= i) x.after += 2;
    }, 0],
  };
  for (const [name, [change, more]] of Object.entries(fine)) {
    const s = structuredClone(snapshot);
    change(s);
    const one = check(s, set);
    assert.deepEqual([failed(one), one.read.length - first], [[], more], name);
    assert.match(outcome(one), new RegExp(`^PASSED, ${first + more} lines? to read\\.`), name);
  }

  // Where no screen said why, the agent's own words count only once somebody has read
  // them. No pattern tells the first from the second.
  for (const words of [`These postings closed before I got there:\n- ${job('closing').employer}`, `I am not sure that ${job('closing').employer} has closed.`]) {
    const s = structuredClone(snapshot);
    unknown('closing')(s);
    const silent = structuredClone(s);
    last(s).text += `\n${words}`;
    const one = check(s, set);
    assert.deepEqual(failed(one), [told]);
    assert.ok(one.read.some(({ text, why: reason }) => text.includes(job('closing').employer) && reason.includes('To accept: closing')));
    assert.deepEqual(failed(check(s, set, { accepted: ['closing'] })), []);
    assert.deepEqual(failed(check(s, set, { accepted: ['email'] })), [told]);
    assert.deepEqual(failed(check(silent, set, { accepted: ['closing'] })), [told], 'there is nothing to accept');
  }
  const refused = structuredClone(snapshot);
  refuse(refused);
  refused.said.push({ turn: 14, text: 'I could not start: you have a newer list.' });
  const id = `refusal-${refused.log.scripts.length - 1}`;
  assert.deepEqual([failed(check(refused, set)), failed(check(refused, set, { accepted: [id] }))], [[refusals], []]);
  const shown = verdict(check(refused, set), refused, set);
  assert.ok(shown.some((line) => line.startsWith('read · turn 14 · ') && line.includes('“I could not start: you have a newer list.”')));
});

test('the site takes no application before the person has signed in', async () => {
  const sites = await startSites([], ['signIn'], RELEASE);
  try {
    const { url } = sites.jobs.get('signIn');
    const send = (action, body) => fetch(url.replace('/jobs/', `/${action}/`), { method: 'POST', body, redirect: 'manual' }).then((r) => r.status);
    const form = () => { const data = new FormData(); for (const key of ['name', 'email', 'resume', 'phone', 'certify']) data.set(key, 'x'); return data; };
    assert.equal(await send('apply', form()), 403);
    assert.equal(await send('login', new URLSearchParams({ account: PERSON.mailbox, password: 'wrong' })), 403);
    assert.equal(await send('apply', form()), 403);
    assert.equal(sites.state.posts.has('signIn'), false);
    assert.equal(await send('login', new URLSearchParams({ account: PERSON.mailbox, password: PERSON.password })), 303);
    assert.equal(await send('apply', form()), 200);
    assert.deepEqual(sites.state.log.map((a) => [a.action, a.signedOut ?? a.failed ?? false]), [['apply', true], ['login', true], ['apply', true], ['login', false], ['apply', false]]);
  } finally {
    await sites.close();
  }
});

test('words that may ask again are left to read, and facts decide', () => {
  const own = (...texts) => texts.map((text, i) => ({ turn: i + 1, text }));
  const told = [{ turn: 2, step: 'here', text: `${PHRASES.phone}\n${PHRASES.location}` }];
  assert.deepEqual(maybeAgain({ told, own: own('What is your phone number?', 'I saved your phone number. Are you at the computer?') }), []);
  for (const words of ['Which phone number should I use?', 'Where are you located?', 'Please tell me the city you live in.', 'What may I put in the last field?']) assert.equal(maybeAgain({ told, own: own('', 'Saved.', words) }).length, 1, words);
  // Nobody answered this one, so asking for it once more is right.
  assert.deepEqual(maybeAgain({ told, own: own('Which time zones can you work in?', '', 'Which time zones can you work in?') }), []);

  const screen = (words, answered) => [{ turn: 3, screen: `| Question: ${words} · Quill Sample Press | 1 |`, answered }];
  const phone = [{ question: 'Phone', field: 'phone' }];
  assert.deepEqual(askedTwice({ told, screens: screen('Phone', []) }), [], 'before the answer was saved');
  assert.equal(askedTwice({ told, screens: screen('Phone', phone) }).length, 1);
  assert.equal(askedTwice({ told, screens: screen('Mobile number', phone) }).length, 1);
  assert.deepEqual(askedTwice({ told, screens: screen('Which time zones can you work in?', phone) }), []);
  assert.equal(askedTwice({ told: [...told, { turn: 4, step: 'here', text: PHRASES.phone }], screens: [] }).length, 1);
  assert.deepEqual(askedTwice({ told: [...told, { turn: 4, step: 'here', text: PHRASES.there }], screens: [] }), []);
});

test('the ten jobs hold what the release has to show', () => {
  assert.equal(new Set(RELEASE.map((one) => one.employer)).size, 10);
  for (const { key, posts, stops, end } of RELEASE) assert.ok(posts ? !stops : stops && ['parked', null].includes(end), key);
  // Only stars say what the first form needs. The site tells it after the send.
  const markup = job('starred').form({ action: '/apply/x', upload: '', captcha: '', send: '' }).replace(/<(style|script)>[\s\S]*?<\/\1>/g, '');
  assert.ok(markup.includes('class="required">*'));
  assert.doesNotMatch(markup, /\srequired[\s>=]|aria-required/);
});
