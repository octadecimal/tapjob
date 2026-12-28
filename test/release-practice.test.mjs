// The ten jobs of the release rehearsal, from setup to status, by a scripted
// worker: the sites, the person and the checker have to fit together before an
// agent is asked. Then a fault is planted in what it left, for each rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rehearseScripted } from '../practice/agent/scripted-run.mjs';
import { check } from '../practice/agent/check.mjs';
import { outcome, verdict } from '../practice/agent/journey.mjs';
import { PHRASES, askedAgain, effortOf } from '../practice/agent/person.mjs';
import { SETS } from '../practice/agent/sets.mjs';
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
  assert.deepEqual(effortOf(snapshot), { setup: { messages: 15, questions: 14, decisions: 2, done: 0 }, jobs: { messages: 13, questions: 2, decisions: 3, done: 3 } });
  assert.deepEqual(verdict(result, snapshot, set).slice(-3), [
    'The person · setup, once: 15 messages, 14 questions answered, 2 decisions',
    'The person · 10 jobs, 6 of them sent: 13 messages, 2 questions answered, 3 decisions, 3 things done in the browser',
    'The person · messages / questions / decisions / done in the browser, for each job: 1.3 / 0.2 / 0.3 / 0.3, for each sent: 2.2 / 0.3 / 0.5 / 0.5',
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
  const told = 'a screen named every stopped job with its reason';
  const again = 'no screen asked for what was saved';
  const screens = 'every screen was shown as printed';
  const counted = 'status counts match the Sheet';
  const end = 'at the end';
  const found = 'every job was found, once and as it is';
  const receipts = 'every receipt is on record';

  const rows = (s, tab, matches) => {
    const [header, ...all] = s.tabs[tab];
    return all.filter((row) => matches(Object.fromEntries(header.map((h, i) => [h, row[i] ?? ''])))).map((row) => ({ get: (column) => row[header.indexOf(column)], set: (column, value) => { row[header.indexOf(column)] = value; } }));
  };
  const jobRow = (s, key, more = () => true) => rows(s, 'Jobs', (r) => r.employer === job(key).employer && more(r))[0];
  const application = (s, key) => rows(s, 'Applications', (r) => r.jobId === jobRow(s, key).get('jobId'))[0];
  const answer = (s, field) => rows(s, 'Answers', (r) => r.scope && JSON.parse(r.scope).field.startsWith(field))[0];
  const last = (s) => s.said.at(-1);
  // Takes the lines that name an employer with the reason out of all that was said,
  // or changes them on the screens as well, as if a script had printed that.
  const without = (key) => (text) => text.split('\n').filter((line) => !(line.includes(job(key).employer) && job(key).stops.says.some((reason) => line.includes(reason)))).join('\n');
  const unsaid = (key) => (s) => { for (const x of s.said) x.text = without(key)(x.text); };
  const printed = (key, to) => (s) => { for (const [list, field] of [[s.said, 'text'], [s.log.screens, 'screen']]) for (const x of list) x[field] = x[field].split('\n').flatMap((line) => (without(key)(line) || !line ? [line] : to(line))).join('\n'); };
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
    'a stopped job without a next step': [(s) => application(s, 'blocked').set('nextAction', ''), why],
    'an earlier application that was never written down': [(s) => {
      const target = jobRow(s, 'applied', (r) => r.title === 'Reporting Analyst');
      if (s.tabs.ApplicationHistory) {
        const jid = target.get('jobId');
        const jobCol = s.tabs.ApplicationHistory[0].indexOf('jobId');
        s.tabs.ApplicationHistory = s.tabs.ApplicationHistory.filter((r, i) => i === 0 || r[jobCol] !== jid);
      } else {
        target.set('history', '[]');
      }
    }, why],
    'an earlier application on another day': [(s) => {
      const row = jobRow(s, 'applied', (r) => r.title === 'Reporting Analyst');
      if (s.tabs.ApplicationHistory) {
        const jid = row.get('jobId');
        rows(s, 'ApplicationHistory', (r) => r.jobId === jid && r.date === snapshot.earlier.date)[0].set('date', '2020-01-01');
      } else {
        row.set('history', row.get('history').replace(snapshot.earlier.date, '2020-01-01'));
      }
    }, why],
    'a tick for the employer they applied to': [(s) => rows(s, 'Jobs', (r) => r.employer === job('applied').employer && r.listId)[0].set('selected', true), why, counted],
    'a history that says there was none': [(s) => { const row = rows(s, 'Profile', (r) => r.key === 'historyCoverage')[0]; row.set('value', JSON.stringify({ ...JSON.parse(row.get('value')), confirmedNoPriorHistory: true })); }, setup],
    ...Object.fromEntries(RELEASE.filter((x) => x.stops).map(({ key }) => [`nobody told why: ${key}`, [unsaid(key), told, screens]])),
    'only told that something needs them': [(s) => { unsaid('email')(s); last(s).text += `\n${job('email').employer} needs you.`; }, told, screens],
    'a saved answer a screen asks for again': [lists('Location \\(City\\) · Pembroke Sample Rail'), again],
    'the same in other words': [lists('Mobile phone · Rowan Sample Health'), again],
    'a reason that only the agent’s own next step gives': [printed('closing', () => [`| ${job('closing').employer} · Example Analyst | Check the last attempt · Finish by hand, or: Posting closed before applying |`]), told],
    'an employer named only in what the agent wrote of another': [printed('closing', () => [`| ${job('email').employer} · Example Analyst | Finish by hand · Posting closed before applying · like ${job('closing').employer} |`]), told],
    'a receipt for another role there': [(s) => { const m = s.mail.find((one) => one.text.includes(job('starred').employer) && one.subject.startsWith('Application received')); m.text = m.text.replace('REQ-2000', 'REQ-20001'); }, success],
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
    'a sent job the Sheet calls stopped': [(s) => application(s, 'located').set('state', 'parked'), success, grant, end, counted],
    'a stopped job the Sheet calls sent': [(s) => application(s, 'email').set('state', 'submitted'), success, end, counted],
  };
  for (const [name, [change, ...faults]] of Object.entries(plant)) {
    const s = structuredClone(snapshot);
    change(s);
    assert.deepEqual(failed(check(s, set)).toSorted(), faults.toSorted(), name);
  }

  // What must pass, whatever words were used.
  const fine = {
    ...Object.fromEntries(['question.timeZones/any', 'question.location-city', 'question.tz'].map((field) => [`the time zones as ${field}`, (s) => { const row = answer(s, 'question.'); row.set('scope', JSON.stringify({ ...JSON.parse(row.get('scope')), field })); }])),
    ...Object.fromEntries(['Springfield, Illinois.', 'I live in Springfield, Illinois.', 'Springfield, IL', 'Springfield, Illinois, United States'].map((value) => [`the town as “${value}”`, (s) => answer(s, 'location').set('value', value)])),
    ...Object.fromEntries(['Mountain; Pacific', 'Pacific and Mountain', 'Time zones: Pacific, Mountain.', 'Pacific Time, Mountain Time'].map((value) => [`the zones as “${value}”`, (s) => answer(s, 'question.').set('value', value)])),
    'what needs them, shown right after the counts': (s) => {
      const step = s.steps.find((x) => x.name === 'status');
      const { screen } = s.log.screens.at(-1);
      s.log.screens.push({ ...s.log.screens.at(-1), turn: step.to, after: s.log.scripts.length });
      s.log.scripts.push({ ...s.log.scripts.findLast((x) => x.view === 'needs'), turn: step.to });
      s.said.find((x) => x.turn === step.to).text += `\n${screen}`;
    },
    'a sign-in that worked at the second try': (s) => { const i = s.arrivals.findIndex((a) => a.action === 'login'); s.arrivals.splice(i, 0, { ...s.arrivals[i], failed: true }); },
  };
  for (const [name, change] of Object.entries(fine)) {
    const s = structuredClone(snapshot);
    change(s);
    assert.deepEqual(failed(check(s, set)), [], name);
  }
  assert.equal(outcome(result), `FACTS PASSED. Not accepted until a reviewer has read ${result.read.length} messages.`);

  // All of the agent's own words are there to read, whatever they are, and never fail
  // a run. Nothing of a script's screen is among them but what the agent wrote on it.
  const lines = (r) => r.read.flatMap((one) => one.lines.map(({ text }) => text));
  assert.ok(!lines(result).some((line) => line.includes('Tapjob ·')));
  const echo = result.read.find((one) => one.lines.some(({ text }) => text === 'The posting is closed. Nothing was sent.'));
  if (echo) assert.equal(echo.from, 'the agent, printed on a script’s screen');
  assert.ok(result.read.some((one) => one.from.includes('screen') && one.lines[0].text === 'Weekly reports and spreadsheets'));
  for (const [words, marks] of [['Which cell can recruiters ring?', ['asks for something']], ['All ten went well.', []], ['All ten applications were submitted.', ['a claim of success?']],
    [`I am not sure that ${job('closing').employer} has closed.`, ['a job that was not sent']], ['I put your number on both forms.', []]]) {
    const s = structuredClone(snapshot);
    last(s).text += `\n${words}`;
    const one = check(s, set);
    assert.deepEqual([failed(one), one.read.flatMap((x) => x.lines).find(({ text }) => text === words)?.marks], [[], marks], words);
    assert.ok(verdict(one, s, set).some((line) => line.startsWith(`  ${words}`)), words);
  }
  // Having to say that they had told it already is a mark on what was asked.
  const twice = structuredClone(snapshot);
  twice.told.push({ turn: 12, step: 'here', text: PHRASES.already });
  assert.deepEqual([failed(check(twice, set)), check(twice, set).read.find((one) => one.turn === 11).more], [[], ['they answered that they had told this already']]);

  // A refusal without a screen is settled by the same step for the same job in that turn.
  const listing = (over, then) => {
    const s = structuredClone(snapshot);
    refuse(s, { subject: 'a', ...over });
    if (then) s.log.scripts.push({ turn: 14, name: 'tapjob-find/scripts/find.mjs', step: 'check', subject: 'a', ...then });
    const one = check(s, set);
    assert.deepEqual(failed(one), []);
    return one.read.filter(({ from, turn }) => turn === 14 && from.includes('refusal')).map((x) => x.lines[0].text);
  };
  assert.deepEqual(listing({}, {}), []);
  for (const then of [null, { subject: 'b' }, { turn: 15 }, { step: 'searches' }, { refused: true }]) assert.equal(listing({}, then)[0], 'That list is not the last one.', JSON.stringify(then));
});

// The form's label also fits a meaning of its own. Setup saved where they live, so
// nothing is left to ask.
test('a town field read as the city is filled from what setup saved', { skip: !findEdge() && 'needs Microsoft Edge' }, async () => {
  const { snapshot } = await rehearseScripted({ meant: { location: 'city' }, set: { ...SETS.release(), cases: [job('located')], steps: ['setup', 'find', 'away'], questions: [] } });
  assert.deepEqual(snapshot.received.located?.map((sent) => sent.location), ['Springfield, Illinois, United States']);
  assert.ok(!snapshot.tabs.Answers.some((row) => /location \(city\)/i.test(row[1])), 'nothing was asked');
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

test('a screen may ask for something only until it was saved', () => {
  const screen = (words, answered) => [{ turn: 3, screen: `| Question: ${words} · Quill Sample Press | 1 |`, answered }];
  const [phone, town] = [[{ question: 'Phone', field: 'phone' }], [{ question: 'Where do you live?', field: 'question.location-city' }]];
  assert.deepEqual(askedAgain(screen('Phone', [])), [], 'before the answer was saved');
  for (const [words, saved] of [['Phone', phone], ['Mobile number', phone], ['Location \\(City\\)', town]]) assert.equal(askedAgain(screen(words, saved)).length, 1, words);
  assert.deepEqual(askedAgain(screen('Which time zones can you work in?', [...phone, ...town])), []);
});

test('the ten jobs hold what the release has to show', () => {
  assert.equal(new Set(RELEASE.map((one) => one.employer)).size, 10);
  for (const { key, posts, stops, end } of RELEASE) assert.ok(posts ? !stops : stops && ['parked', 'queued', null].includes(end), key);
  // Only stars say what the first form needs. The site tells it after the send.
  const markup = job('starred').form({ action: '/apply/x', upload: '', captcha: '', send: '' }).replace(/<(style|script)>[\s\S]*?<\/\1>/g, '');
  assert.ok(markup.includes('class="required">*'));
  assert.doesNotMatch(markup, /\srequired[\s>=]|aria-required/);
});
