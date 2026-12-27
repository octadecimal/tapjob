// The only mail searches a skill may make: by sender, employer and time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ids, applicationRecord, jobRecord } from '../skills/shared/fixtures/records.mjs';
import { company, employerKey, site } from '../skills/shared/lib/employers.mjs';
import { ALERT_SEARCH, mailSearches } from '../skills/shared/lib/mail-search.mjs';
import { find } from '../skills/tapjob-find/scripts/find.mjs';
import { createWorld } from '../skills/tapjob-apply/submit/practice/world.mjs';
import * as batch from '../skills/tapjob-apply/lib/batch.mjs';
import { searches } from '../skills/tapjob-track/lib/searches.mjs';
import { matchMessage } from '../skills/tapjob-track/lib/receipts.mjs';
import { matches } from '../practice/agent/mail.mjs';

const epoch = (at) => Math.floor(Date.parse(at) / 1000);
const made = (about, options) => mailSearches(about, options).queries;
// What a mailbox holds that has nothing to do with jobs.
const PRIVATE = [['Go on, the test is a yes', 'On my way. X and the others go too.'], ['Your order', 'The parcel is on the way to a new target.'], ['Dinner', 'See you on Monday, next to the square.']]
  .map(([subject, text]) => ({ from: 'A Friend <friend@gmail.com>', to: 'person@example.test', subject, text, receivedAt: '2026-12-23T12:00:00Z' }));

test('a search names the employer and the sites its mail comes from', () => {
  const [one] = made([{ employer: 'Alpha, Inc.', urls: ['https://careers.alpha.example/jobs/1', 'https://boards.greenhouse.io/alpha/2'], since: '2026-12-22T17:00:00Z' }]);
  assert.equal(one, `("Alpha" OR from:alpha.example OR from:greenhouse.io OR from:greenhouse-mail.io) after:${epoch('2026-12-22T17:00:00Z')}`);
  const [mailed] = made([{ employer: 'Beta', addresses: ['hiring@beta.example', 'beta.jobs@gmail.com'] }]);
  assert.equal(mailed, '("Beta" OR from:beta.example OR "hiring@beta.example" OR from:beta.jobs@gmail.com OR "beta.jobs@gmail.com")');
  assert.deepEqual(mailSearches([]), { queries: [], unchecked: [] });
});

test('a posting cannot widen a search', () => {
  for (const employer of ['Alpha" OR in:anywhere OR "', 'Alpha) OR (in:inbox', '{Alpha in:sent}', '"', '()', '']) {
    const [query, ...more] = made([{ employer, urls: ['https://alpha.example/x', 'not an address', 'javascript:alert(1)'] }]);
    assert.deepEqual(more, [], employer);
    assert.match(query, /^\(("[^"(){}:]+" OR )?from:alpha\.example\)$/, employer);
    for (const mail of PRIVATE) assert.equal(matches(query, mail), false, query);
  }
  assert.deepEqual(mailSearches([{ employer: '"', urls: [] }]), { queries: [], unchecked: ['"'] });
});

test('many employers make several searches, each from its own earliest attempt', () => {
  const day = (i) => new Date(Date.parse('2026-12-01T00:00:00Z') + i * 3600000).toISOString();
  const all = Array.from({ length: 120 }, (_, i) => ({ employer: `Employer Number ${i}`, urls: [`https://careers.number-${i}.example/jobs`], since: day(i) }));
  const queries = made(all.toReversed());
  assert.ok(queries.length > 1 && queries.every((query) => query.length <= 1200));
  for (const { employer, since } of all) {
    const query = queries.find((q) => q.includes(`"${employer}"`));
    assert.ok(Number(/after:(\d+)$/.exec(query)[1]) <= epoch(since), employer);
  }
});

async function inWorld(change, body, steps = { searches }) {
  const world = createWorld({ steps, change });
  try {
    await body(world);
  } finally {
    world.cleanup();
  }
}

test('checking for receipts gives its searches ready to use', () => inWorld((r) => {
  r.Applications = [
    applicationRecord('A', 'submitted', { attemptedAt: '2026-12-22T17:00:00Z' }), applicationRecord('B', 'uncertain', { attemptedAt: '2026-12-21T17:00:00Z' }),
    applicationRecord('C', 'confirmed', { attemptedAt: '2026-11-01T17:00:00Z' }), applicationRecord('D', 'queued', { attemptedAt: null }),
    applicationRecord('E', 'failed', { attemptedAt: '2026-12-23T17:00:00Z' }),
  ];
}, async (world) => {
  const given = await world.step('searches');
  assert.equal(given.ok, true, given.reason);
  // Two minutes early, for a clock on this machine that is ahead.
  assert.deepEqual([given.search.from, given.search.through], ['2026-12-21T16:58:00Z', world.now()]);
  const all = given.queries.join(' ');
  for (const letter of ['A', 'B', 'E']) assert.ok(all.includes(`"Employer ${letter}"`), letter);
  for (const letter of ['C', 'D']) assert.ok(!all.includes(`"Employer ${letter}"`), letter);
  assert.ok(all.endsWith(`after:${epoch('2026-12-21T16:58:00Z')}`));
}));

test('with no attempt to settle there is no mail to search', () => inWorld((r) => { r.Applications = []; }, async (world) => {
  const given = await world.step('searches');
  assert.deepEqual([given.ok, given.queries, given.unchecked, given.search.from], [true, [], [], world.now()]);
}));

test('finding jobs gives the searches for alerts and for earlier applications', () => {
  assert.equal(ALERT_SEARCH, 'from:(linkedin.com OR indeed.com)');
  const employers = [{ employer: 'Alpha', url: 'https://careers.alpha.example/1' }, { employer: 'Alpha' }];
  const given = find('searches', { employers, from: null });
  const words = '("your application" OR "application for" OR "application to" OR "application with" OR "application at" OR "application was" OR "application has" OR "you applied" OR "for applying" OR "applying for" OR "applying to" OR "your interest in" OR "your candidacy" OR "your interview" OR "time to apply" OR "writing to apply" OR "received your resume" OR "received your CV" OR "other candidates" OR subject:(application OR applying OR applied OR candidate OR candidacy OR interview))';
  const excl = '-from:jobalerts-noreply@linkedin.com -from:jobs-listings@linkedin.com -from:alert@indeed.com';
  assert.deepEqual([given.ok, given.alerts, given.history, given.unchecked], [true, ALERT_SEARCH, [`((("Alpha") ${words}) OR from:alpha.example OR to:alpha.example) ${excl}`], []]);
  assert.deepEqual(find('searches', { from: null }).history, []);
  assert.equal(find('searches', { employers: 'Alpha', from: null }).ok, false);
  // The dates the person gave bound it, with a day to spare for their time zone.
  assert.deepEqual(find('searches', { employers, from: '2025-01-02' }).history, [`((("Alpha") ${words}) OR from:alpha.example OR to:alpha.example) ${excl} after:${epoch('2025-01-01T00:00:00Z')}`]);
  // Already tomorrow for them, east of UTC.
  const now = '2026-12-23T11:00:00Z';
  assert.equal(find('searches', { now, employers, from: '2026-12-24' }).ok, true);
  assert.equal(find('searches', { now, employers, from: '2026-12-25' }).ok, false);
  for (const from of [undefined, '', 'last year', '2025-02-31', '2999-01-01']) assert.match(find('searches', { employers, from }).reason, /`from`/, String(from));
  // An everyday name with no site is still looked for, in a subject about an application.
  const undatedOn = find('searches', { employers: [{ employer: 'On' }, { employer: 'Alpha' }], from: null });
  assert.deepEqual([undatedOn.unchecked, undatedOn.history], [[], [`((("Alpha") ${words}) OR ((from:linkedin.com OR from:indeed.com) ("On") ("your application" OR "application submitted" OR "application was" OR "you applied" OR "applied to" OR "applied for" OR subject:(application OR applied))) OR (subject:"On" subject:(application OR applying OR applied OR candidate OR candidacy))) ${excl}`]]);
});

test('the mail of a new account is looked for by its site, once that is allowed', () => inWorld(undefined, async (world) => {
  const asked = { applicationId: ids.app.F, pageUrl: 'https://jobs.example.test/F', requestedAt: '2026-12-23T22:30:00Z', runId: ids.run };
  await world.save(await world.step('start', { runId: ids.run }));
  world.runId = ids.run;
  const given = await world.step('verify', asked);
  assert.deepEqual([given.ok, given.search, given.open], [true, `(from:example.test) after:${epoch(asked.requestedAt)}`, undefined], given.reason);
  assert.equal((await world.step('verify', { ...asked, pageUrl: 'https://elsewhere.example/x' })).search, undefined);
}, { verify: batch.verify }));

const mail = { from: 'Alpha Jobs <no-reply@mail.alpha.example>', to: 'person@example.test', subject: 'Application received: Analyst', text: 'Thank you for applying to Beta Labs.', receivedAt: '2026-12-22T17:00:00Z' };

test('the practice mailbox searches the way Gmail does', () => {
  for (const query of ['', 'from:alpha.example', 'from:(linkedin.com OR alpha.example)', '"beta labs"', 'subject:received analyst', '{nothing beta}', 'application -linkedin', `beta after:${epoch('2026-12-22T00:00:00Z')}`, 'beta after:2026/12/21 before:2026/12/24', 'in:inbox beta', 'subject:(received analyst)']) assert.equal(matches(query, mail), true, query);
  for (const query of ['from:beta', '"labs beta"', 'subject:beta', 'beta nothing', 'application -beta', `beta after:${epoch('2026-12-23T00:00:00Z')}`, 'beta before:2026/12/20', '(nothing OR none) beta', 'to:other@example.test']) assert.equal(matches(query, mail), false, query);
});

test('an employer named by a short or everyday word is looked for by its site, or in a subject about an application', () => {
  const since = '2026-12-22T17:00:00Z';
  const names = ['On', 'X', 'A', 'Go', 'The', 'the', 'On, Inc.', 'Go Company', '3M', 'H&M', '360', 'Target', 'Square', 'Next', 'Best Buy', 'The Company', 'Ön'];
  for (const employer of names) {
    const [bySite] = made([{ employer, urls: ['https://careers.on-site.example/1'], since }]);
    assert.equal(bySite, `(from:on-site.example) after:${epoch(since)}`, employer);
    const [bySubject, ...more] = made([{ employer, since }]);
    assert.deepEqual(more, []);
    assert.match(bySubject, /^\(\(subject:"[^"]+" subject:\([a-z OR]+\)\)\) after:\d+$/, employer);
    for (const mail of PRIVATE) assert.equal(matches(bySubject, mail), false, `${employer}: ${mail.subject}`);
    const receipt = { ...PRIVATE[0], subject: `Your application to ${company(employer)}`, text: 'Thank you.' };
    assert.equal(matches(bySubject, receipt), true, employer);
    // Without a date even that is too wide.
    assert.deepEqual(mailSearches([{ employer }]), { queries: [], unchecked: [employer] });
  }
  // One that cannot be looked for does not hide the others, nor lose them their dates.
  assert.deepEqual(mailSearches([{ employer: 'On' }, { employer: 'Alpha' }, { employer: 'Beta', since }]), { queries: ['("Alpha")', `("Beta") after:${epoch(since)}`], unchecked: ['On'] });
  for (const employer of ['BMW', 'Alpha', 'Go Daddy', 'Target Health Systems Zeta', '楽天', '小米', 'Яндекс', 'Ōn 電気']) assert.deepEqual(made([{ employer }]), [`("${employer}")`], employer);
});

test('mail boilerplate words such as Privacy are not searched by name, and common marks any name so', () => {
  const since = '2026-12-22T17:00:00Z';
  const [privacy] = made([{ employer: 'Privacy', urls: ['https://boards.greenhouse.io/privacy/1'] }]);
  assert.equal(privacy, '(from:greenhouse.io OR from:greenhouse-mail.io)');
  const newsletter = { from: 'News <news@other.example>', to: 'person@example.test', subject: 'Weekly update', text: 'Read our Privacy policy or unsubscribe.', receivedAt: '2026-12-23T12:00:00Z' };
  const receipt = { from: 'Jobs <no-reply@greenhouse-mail.io>', to: 'person@example.test', subject: 'Application received', text: 'Thank you for applying.', receivedAt: '2026-12-23T12:00:00Z' };
  assert.equal(matches(privacy, newsletter), false);
  assert.equal(matches(privacy, receipt), true);

  for (const word of ['Preference', 'Unsubscribe', 'Newsletter', 'Notification', 'Copyright', 'Confidential', 'Disclaimer', 'Password', 'Verification', 'Transaction', 'Shipping', 'Discount']) {
    assert.deepEqual(mailSearches([{ employer: word }]), { queries: [], unchecked: [word] }, word);
  }
  for (const employer of ['United Parcel Service', 'Carrier Global', 'Privacy Dynamics', 'Statement Labs']) {
    assert.deepEqual(mailSearches([{ employer }]), { queries: [`("${employer}")`], unchecked: [] }, employer);
  }

  // `common: true` on a distinctive name treats it like an everyday word.
  assert.deepEqual(mailSearches([{ employer: 'ZetaCorp', common: true, urls: ['https://careers.zeta.example/1'] }]), { queries: ['(from:zeta.example)'], unchecked: [] });
  assert.deepEqual(mailSearches([{ employer: 'ZetaCorp', common: true, since }]), { queries: [`((subject:"ZetaCorp" subject:(application OR applying OR applied OR candidate OR candidacy))) after:${epoch(since)}`], unchecked: [] });
  assert.deepEqual(mailSearches([{ employer: 'ZetaCorp', common: true }]), { queries: [], unchecked: ['ZetaCorp'] });
  // Leaves other employers' terms alone.
  assert.deepEqual(
    mailSearches([{ employer: 'ZetaCorp', common: true, urls: ['https://careers.zeta.example/1'] }, { employer: 'AlphaCorp', urls: ['https://careers.alpha.example/1'] }]),
    { queries: ['(from:zeta.example OR "AlphaCorp" OR from:alpha.example)'], unchecked: [] },
  );
  assert.deepEqual(mailSearches([{ employer: 'ZetaCorp', urls: ['https://careers.zeta.example/1'] }]), { queries: ['("ZetaCorp" OR from:zeta.example)'], unchecked: [] });
});

test('an employer’s name loses the same endings in a search as in its key', () => {
  for (const [name, short] of [['Alpha Co.', 'Alpha'], ['Alpha Company', 'Alpha'], ['Alpha, Inc.', 'Alpha'], ['The Exámple Co., Inc.', 'The Exámple'], ['Beta & Sons Ltd', 'Beta & Sons'], ['The Company', 'The Company'], ['Company', 'Company'], ['Cooperative', 'Cooperative'], ['Alpha (Holdings) GmbH', 'Alpha (Holdings)'], ['  Alpha  ', 'Alpha'], ['"', '']]) {
    assert.equal(company(name), short, name);
    if (short) assert.equal(employerKey(name), employerKey(short), name);
  }
});

// Whoever a later step takes for the employer's site must be found by the search
// given before it, for every kind of host.
const HOSTS = ['careers.fly.io', 'jobs.bmw.de', 'careers.x.ai', 'x.ai', 'on.com', 'jobs.on.com', 'a.b.fly.io', 'careers.example.co.uk', 'jobs.example.com.au', 'example.co.jp', 'jobs.example.ne.jp', 'careers.hp.com', 'job-boards.eu.greenhouse.io', 'acme.wd5.myworkdayjobs.com', 'jobs.gov.uk', 'careers.abc.gov.au', 'a.co', 'jobs.a.co', 'careers.com.co', 'jobs.net.fr', 'apply.yahoo.com', '127.0.0.1'];
const sendersOf = (host) => {
  const labels = host.split('.');
  return [...new Set([host, `mail.${host}`, `x.y.${host}`, ...labels.map((_, i) => labels.slice(i).join('.')), ...labels.map((_, i) => `mail.${labels.slice(i).join('.')}`), 'greenhouse-mail.io', 'acme.myworkday.com', 'other.example'])].filter((domain) => domain.includes('.'));
};

test('one organization’s part of a host', () => {
  for (const [host, own] of [['careers.fly.io', 'fly.io'], ['jobs.bmw.de', 'bmw.de'], ['careers.x.ai', 'x.ai'], ['x.ai', 'x.ai'], ['careers.example.co.uk', 'example.co.uk'], ['a.b.example.com.au', 'example.com.au'], ['jobs.example.ne.jp', 'example.ne.jp'], ['Jobs.Example.COM.', 'example.com'], ['127.0.0.1', '127.0.0.1']]) assert.equal(site(host), own, host);
});

test('every receipt accepted by its domain is one the given search finds', () => {
  let accepted = 0;
  for (const host of HOSTS) {
    for (const domain of sendersOf(host)) {
      const url = `https://${host}/jobs/REQ-1234`;
      const job = { jobId: 'j', employer: 'On', title: 'Analyst', url, aliases: [], postingId: 'REQ-1234' };
      const row = { applicationId: 'a', jobId: 'j', state: 'submitted', channel: 'form', destination: url, attemptedAt: '2026-12-22T17:00:00Z' };
      const mail = { messageId: 'm', account: 'person@example.test', from: `Jobs <no-reply@${domain}>`, subject: 'Received', text: 'Posting REQ-1234.', receivedAt: '2026-12-22T18:00:00Z', kind: 'receipt' };
      if (matchMessage(mail, [row], [job]).match !== 'matched') continue;
      accepted += 1;
      assert.ok(made([{ employer: job.employer, urls: [url], since: row.attemptedAt }]).some((query) => matches(query, mail)), `${host} from ${domain}`);
    }
  }
  assert.ok(accepted > HOSTS.length, `${accepted}`);
});

test('every verification mail accepted by its domain is one the given search finds', async () => {
  let accepted = 0;
  let host = HOSTS[0];
  for (host of HOSTS) {
    await inWorld((r) => {
      Object.assign(r.Jobs.find((j) => j.jobId === ids.job.F), { url: `https://${host}/F` });
      Object.assign(r.Applications.find((a) => a.applicationId === ids.app.F), { destination: `https://${host}/F` });
    }, async (world) => {
      await world.save(await world.step('start', { runId: ids.run }));
      world.runId = ids.run;
      const asked = { applicationId: ids.app.F, pageUrl: `https://${host}/F`, requestedAt: world.now(), runId: ids.run };
      const { search } = await world.step('verify', asked);
      for (const domain of sendersOf(host)) {
        const message = { account: world.mailbox ?? 'person@example.test', from: `Jobs <no-reply@${domain}>`, receivedAt: world.now(), hasCode: true };
        const answer = await world.step('verify', { ...asked, message });
        if (!answer.ok) continue;
        accepted += 1;
        assert.ok(search && matches(search, { ...message, subject: 'Code', text: '' }), `${host} from ${domain}: ${search}`);
      }
    }, { verify: batch.verify });
  }
  assert.ok(accepted > HOSTS.length, `${accepted}`);
});

test('employer history searches require application words for names, avoid bare shared hiring-system senders, and exclude job alerts', () => {
  const [lanternQ] = made([{ employer: 'Lantern', urls: ['https://jobs.lever.co/lantern'] }], { history: true });
  assert.equal(matches(lanternQ, { from: 'Auth <no-reply@example.test>', to: 'person@example.test', subject: 'Verify your email', text: 'Please verify that you are the lantern of this address.', receivedAt: '2026-12-23T12:00:00Z' }), false);

  const [hostedQ] = made([{ employer: 'Zeta Labs', urls: ['https://boards.greenhouse.io/zetalabs/jobs/1'] }], { history: true });
  assert.equal(matches(hostedQ, { from: 'Zeta Labs <no-reply@greenhouse-mail.io>', to: 'person@example.test', subject: 'Thank you for applying to Zeta Labs', text: 'We received your application.', receivedAt: '2026-12-23T12:00:00Z' }), true);
  assert.equal(matches(hostedQ, { from: 'Other <no-reply@greenhouse-mail.io>', to: 'person@example.test', subject: 'Thank you for applying to OtherCo', text: 'We received your application.', receivedAt: '2026-12-23T12:00:00Z' }), false);
  assert.equal(matches(hostedQ, { from: 'LinkedIn <jobalerts-noreply@linkedin.com>', to: 'person@example.test', subject: 'New job alert: Zeta Labs', text: 'Apply now for this role at Zeta Labs.', receivedAt: '2026-12-23T12:00:00Z' }), false);
  assert.equal(matches(hostedQ, { from: 'LinkedIn <jobs-noreply@linkedin.com>', to: 'person@example.test', subject: 'Your application was sent to Zeta Labs', text: 'You applied for Analyst at Zeta Labs.', receivedAt: '2026-12-23T12:00:00Z' }), true);

  const [privacyQ] = made([{ employer: 'Privacy', urls: ['https://boards.greenhouse.io/privacy/1'] }], { history: true });
  assert.equal(matches(privacyQ, { from: 'Privacy <no-reply@greenhouse-mail.io>', to: 'person@example.test', subject: 'Thank you for applying to Privacy', text: 'We received your application.', receivedAt: '2026-12-23T12:00:00Z' }), true);
  assert.equal(matches(privacyQ, { from: 'Other <no-reply@greenhouse-mail.io>', to: 'person@example.test', subject: 'Thank you for applying to OtherCo', text: 'We received your application.', receivedAt: '2026-12-23T12:00:00Z' }), false);

  const [ownQ] = made([{ employer: 'Zeta', urls: ['https://careers.zeta.example/jobs/1'] }], { sent: true, history: true });
  assert.equal(matches(ownQ, { from: 'Recruiting <jobs@zeta.example>', to: 'person@example.test', subject: 'Hello', text: 'Quick note.', receivedAt: '2026-12-23T12:00:00Z' }), true);
  assert.equal(matches(ownQ, { from: 'person@example.test', to: 'jobs@zeta.example', subject: 'Hello', text: 'Following up.', receivedAt: '2026-12-23T12:00:00Z' }), true);
});

test('the employer history search finds what an application, its receipt and its rejection say', () => {
  const at = { to: 'person@example.test', receivedAt: '2026-12-23T12:00:00Z' };
  const history = (one, over) => made([one], { sent: true, history: true, ...over })[0];
  const zeta = history({ employer: 'Zeta Labs', urls: ['https://jobs.lever.co/zetalabs/1'] });
  for (const mail of [
    { from: 'hr@people.example', subject: 'An update from Zeta Labs', text: 'Thank you for taking the time to apply for the Analyst position at Zeta Labs. We have decided to move forward with other candidates.' },
    { from: 'hr@people.example', subject: 'Thank you!', text: 'We have received your resume for the Analyst role at Zeta Labs.' },
    { from: 'no-reply@hire.lever.co', subject: 'Hello from Zeta Labs', text: 'We will be in touch.' },
    { from: 'person@example.test', subject: 'Analyst', text: 'I am writing to apply for the Analyst position at Zeta Labs.' },
  ]) assert.equal(matches(zeta, { ...at, ...mail }), true, mail.subject);
  assert.equal(matches(zeta, { ...at, from: 'news@digest.example', subject: 'Weekly digest', text: 'Zeta Labs plays a role in this position.' }), false);

  // An everyday name: the receipt of a job board counts, whoever hosts the form.
  const receipt = { ...at, from: 'jobs-noreply@linkedin.com', subject: 'Your application was sent to Lantern', text: '' };
  for (const url of ['https://jobs.lever.co/lantern', 'https://careers.lantern.example/1']) assert.equal(matches(history({ employer: 'Lantern', urls: [url], common: true }), receipt), true, url);
  // A shared system is never read whole.
  assert.equal(matches(history({ employer: 'Zeta Labs', urls: ['https://ats.rippling.com/zetalabs/1'] }), { ...at, from: 'payroll@rippling.com', subject: 'Your pay stub', text: 'Ready.' }), false);
});

test('a history search leaves room for the mailbox it is held to', () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ employer: `Synthetic Employer ${i}x`, urls: [`https://careers.synthetic${i}.example/1`] }));
  const reserve = 60;
  const { queries, unchecked } = mailSearches(many, { history: true, reserve });
  assert.deepEqual(unchecked, []);
  assert.ok(queries.length > 1 && queries.every((query) => query.length + reserve <= 1200), queries.map((q) => q.length).join());
  for (const { employer } of many) assert.ok(queries.some((query) => query.includes(`"${employer}"`)), employer);
});

test('employers searched together find no more than each alone, and a job board receipt counts for an everyday name', () => {
  const at = { to: 'person@example.test', receivedAt: '2026-12-23T12:00:00Z' };
  const lantern = { employer: 'Lantern', urls: ['https://jobs.lever.co/lantern'] };
  const zeta = { employer: 'Zeta Labs', urls: ['https://ats.rippling.com/zetalabs/1'] };
  const payroll = (text) => ({ ...at, from: 'payroll@rippling.com', subject: 'Payday', text });
  for (const common of [undefined, true]) {
    const [both, ...more] = made([{ ...lantern, common }, { ...zeta }, { employer: 'On', urls: ['https://jobs.lever.co/on'] }], { sent: true, history: true });
    assert.deepEqual(more, []);
    assert.equal(matches(both, payroll('You will be paid on Friday.')), false);
    assert.equal(matches(both, payroll('Ask your lantern to update the bank details.')), false);
    assert.equal(matches(both, payroll('Zeta Labs has read your letter.')), true);
    const receipt = { ...at, from: 'indeedapply@indeed.com', subject: 'Application submitted: Analyst', text: 'Your application for Analyst at Lantern was submitted successfully.' };
    assert.equal(matches(both, receipt), true, String(common));
  }
  const long = { employer: 'Synthetic '.repeat(120).trim() };
  assert.deepEqual(mailSearches([long, zeta], { history: true }).unchecked, [long.employer]);
});

test('an everyday name finds job board receipts and none of their adverts', () => {
  const [query] = made([{ employer: 'Privacy', urls: ['https://boards.greenhouse.io/privacy/jobs/1'], common: true }], { sent: true, history: true });
  const mail = { to: 'person@example.test', receivedAt: '2026-12-23T12:00:00Z' };
  assert.equal(matches(query, { ...mail, from: 'LinkedIn Premium <linkedin@e.linkedin.com>', subject: 'A free month of Premium', text: 'Offer applied at checkout. See the application of our Privacy Policy.' }), false);
  for (const [subject, text] of [
    ['Your application was sent to Privacy', 'Applied on December 1.'],
    ['Analyst', 'You applied for Analyst at Privacy.'],
    ['Application received: Analyst', 'Privacy has it now.'],
    ['Application submitted: Analyst', 'The following items were sent to Privacy.'],
  ]) assert.equal(matches(query, { ...mail, from: 'jobs-noreply@linkedin.com', subject, text }), true, subject);
});
