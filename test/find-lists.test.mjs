// The employers' own public lists (skills/tapjob-find/scripts/lists.mjs and systems.mjs):
// what an address leads to, what each system's list says, how slowly and how politely it
// is read, and what the agent is shown. Nothing here reaches the internet.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempFolder } from '../practice/temp.mjs';
import { createReader, listedPosting, lists, readSaved } from '../skills/tapjob-find/scripts/lists.mjs';
import { listOf, ownWords, rowsOf, wordsOf } from '../skills/tapjob-find/scripts/systems.mjs';

const NOW = '2026-12-25T20:00:00.000Z';
const UUID = '0b1f6a5c-1f0e-4a52-9c4e-55501420a437';

test('an address leads to the employer’s list, and nothing else does', () => {
  const key = (link) => { const found = listOf(link); return found && [found.key, found.id].filter(Boolean).join(' '); };
  for (const [link, wanted] of [
    ['https://job-boards.greenhouse.io/acme/jobs/7001?gh_src=x', 'greenhouse/acme 7001'], ['https://boards.greenhouse.io/acme', 'greenhouse/acme'], ['https://boards.greenhouse.io/embed/job_app?for=acme&token=7001', 'greenhouse/acme 7001'],
    [`https://jobs.lever.co/acme/${UUID}/apply`, `lever/acme ${UUID}`], ['https://jobs.eu.lever.co/acme', 'lever-eu/acme'], [`https://jobs.ashbyhq.com/Acme%20Labs/${UUID}`, `ashby/Acme Labs ${UUID}`],
    ['https://apply.workable.com/acme/j/0A1B2C3D4E/', 'workable/acme 0A1B2C3D4E'], ['https://acme.workable.com/', 'workable/acme'], ['https://acme.recruitee.com/o/support-specialist', 'recruitee/acme support-specialist'],
    ['greenhouse/acme/7001', 'greenhouse/acme 7001'], ['ashby/Acme Labs', 'ashby/Acme Labs'],
  ]) assert.equal(key(link), wanted, link);
  for (const link of ['https://jobs.smartrecruiters.com/Acme/7001', 'https://acme.wd5.myworkdayjobs.com/x', 'https://jobs.workable.com/view/x', 'https://www.recruitee.com/', 'https://jobs.lever.co/', 'https://jobs.lever.co.evil.com/acme', 'https://greenhouse.io/acme', 'other/acme', 'constructor/acme', 'recruitee/a.b/c', 'recruitee/evil.com#', 'greenhouse/../x', '', null, 7]) assert.equal(key(link), null, String(link));
});

const BODIES = {
  greenhouse: { jobs: [{ id: 7001, title: ' Support Specialist ', location: { name: 'Remote, United States' }, first_published: '2026-12-20T10:00:00-05:00', absolute_url: 'https://acme.com/careers?gh_jid=7001', company_name: 'Acme', content: '&lt;p&gt;Help &amp;amp; guide&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Two years&lt;/li&gt;&lt;/ul&gt;' }, null, { id: 7002 }] },
  lever: [{ id: UUID, text: 'Support Specialist', categories: { location: 'Remote', allLocations: ['Remote', 'Ohio'], commitment: 'Full-time' }, country: 'US', workplaceType: 'remote', createdAt: Date.parse('2026-12-20T10:00:00Z'), hostedUrl: `https://jobs.lever.co/acme/${UUID}`, descriptionPlain: 'Help people.', lists: [{ text: 'You have', content: '<li>Two years</li>' }], salaryRange: { min: 20, max: 24, currency: 'USD', interval: 'per-hour-wage' } }],
  ashby: { jobs: [{ id: UUID, title: 'Support Specialist', location: 'Remote', secondaryLocations: [{ location: 'Ohio' }], address: { postalAddress: { addressCountry: 'United States' } }, isRemote: true, isListed: true, employmentType: 'FullTime', publishedAt: '2026-12-20T10:00:00Z', jobUrl: `https://jobs.ashbyhq.com/acme/${UUID}`, descriptionPlain: 'Help people.', compensation: { compensationTierSummary: '$50K – $60K', summaryComponents: [{ compensationType: 'Salary', interval: '1 YEAR', currencyCode: 'USD', minValue: 50000, maxValue: 60000 }, { compensationType: 'EquityPercentage' }] } }, { id: 'x', title: 'Hidden', isListed: false }] },
  workable: { name: 'Acme', jobs: [{ shortcode: '0A1B2C3D4E', title: 'Support Specialist', city: 'Columbus', state: 'Ohio', country: 'United States', telecommuting: true, employment_type: 'Full-time', published_on: '2026-12-20', shortlink: 'https://apply.workable.com/j/0A1B2C3D4E', description: '<p>Help people.</p>' }] },
  recruitee: { offers: [{ id: 31, slug: 'support', title: 'Support Specialist', location: 'Ohio, United States', remote: true, employment_type_code: 'fulltime_permanent', salary: { min: '4000', max: '4500', currency: 'usd', period: 'month' }, published_at: '2026-12-20 10:00:00 UTC', careers_url: 'https://acme.recruitee.com/o/support', company_name: 'Acme', description: '<p>Help people.</p>', requirements: '<p>Two years</p>', status: 'published' }, { id: 32, title: 'Draft', status: 'draft' }] },
};

test('each system’s list gives one row for each open job, with what it says', () => {
  const row = (system) => {
    const { employer, rows } = rowsOf(system, 'acme', BODIES[system]);
    assert.equal(rows.length, 1, system);
    const { text, employer: _, slug: __, ...rest } = rows[0];
    return { employer, ...rest, text: text() };
  };
  const both = { title: 'Support Specialist', posted: '2026-12-20', way: 'remote' };
  assert.deepEqual(row('greenhouse'), { employer: 'Acme', id: '7001', ...both, place: 'Remote, United States', type: '', pay: null, url: 'https://acme.com/careers?gh_jid=7001', text: 'Help & guide\n- Two years' });
  assert.deepEqual(row('lever'), { employer: '', id: UUID, ...both, place: 'Remote, Ohio, US', type: 'Full-time', pay: { min: 20, max: 24, currency: 'USD', period: 'hour' }, url: `https://jobs.lever.co/acme/${UUID}`, text: 'Help people.\nYou have\n- Two years' });
  assert.deepEqual(row('ashby'), { employer: '', id: UUID, ...both, place: 'Remote, Ohio, United States', type: 'FullTime', pay: { min: 50000, max: 60000, currency: 'USD', period: 'year' }, url: `https://jobs.ashbyhq.com/acme/${UUID}`, text: 'Help people.\nPay: $50K – $60K' });
  assert.deepEqual(row('workable'), { employer: 'Acme', id: '0A1B2C3D4E', ...both, place: 'Columbus, Ohio, United States', type: 'Full-time', pay: null, url: 'https://apply.workable.com/j/0A1B2C3D4E', text: 'Help people.' });
  assert.deepEqual(row('recruitee'), { employer: 'Acme', id: '31', ...both, place: 'Ohio, United States', type: 'fulltime permanent', pay: { min: 4000, max: 4500, currency: 'USD', period: 'month' }, url: 'https://acme.recruitee.com/o/support', text: 'Help people.\nTwo years' });
  for (const system of Object.keys(BODIES)) for (const body of [null, 'x', {}, { error: 'no' }]) assert.equal(rowsOf(system, 'acme', body), null);
  // An address that is no web address is made from the number.
  assert.equal(rowsOf('greenhouse', 'acme', { jobs: [{ id: 1, title: 'A', absolute_url: 'javascript:alert(1)' }] }).rows[0].url, 'https://job-boards.greenhouse.io/acme/jobs/1');
});

test('a posting is told without what the employer writes under every job, but with each condition', () => {
  assert.equal(wordsOf('<style>p{}</style><h2>Role</h2><p>A&nbsp;b &#8217; c</p><script>x()</script>'), 'Role\nA b ’ c');
  const others = Array.from({ length: 4 }, () => new Set(['We are Acme.', 'You must live in Ohio.', 'We do not discriminate by state or citizenship.', 'We cannot sponsor a visa. Equal opportunity employer.']));
  const text = 'We are Acme.\nHelp people.\nYou must live in Ohio.\nWe do not discriminate by state or citizenship.\nWe cannot sponsor a visa. Equal opportunity employer.';
  assert.deepEqual(ownWords(text, others), { text: 'Help people.\nYou must live in Ohio.\nWe cannot sponsor a visa. Equal opportunity employer.', left: 2 });
  assert.deepEqual(ownWords(text, others.slice(0, 2)), { text, left: 0 });
});

// Answers by address, with a clock that only the waits move.
function web(pages) {
  const made = [];
  let time = Date.parse(NOW);
  const get = async (url) => {
    made.push({ url, at: time });
    const page = pages[url];
    if (page instanceof Error) throw page;
    return page === undefined ? { status: 404, location: null, body: '' } : { status: 200, location: null, body: '', ...(typeof page === 'string' ? { body: page } : page) };
  };
  const clock = () => time;
  return { made, options: { get, clock, sleep: async (ms) => { time += ms; } } };
}
const lever = (name) => `https://api.lever.co/v0/postings/${name}?mode=json`;
const greenhouse = (name) => `https://boards-api.greenhouse.io/v1/boards/${name}/jobs?content=true`;

test('a list is read slowly, as the site’s robots rules allow, and a site that says no is left alone', async () => {
  const good = JSON.stringify(BODIES.lever);
  const { made, options } = web({
    'https://api.lever.co/robots.txt': 'User-agent: *\nAllow: /\nCrawl-delay: 5\n', [lever('a')]: good, [lever('b')]: good, [lever('odd')]: 'not JSON',
    'https://api.eu.lever.co/robots.txt': 'User-agent: *\nDisallow: /v0/\n', 'https://api.ashbyhq.com/robots.txt': { status: 401 }, 'https://api.ashbyhq.com/posting-api/job-board/a?includeCompensation=true': JSON.stringify(BODIES.ashby),
    [greenhouse('a')]: { status: 429 }, [greenhouse('b')]: '{}',
    'https://www.workable.com/api/accounts/a?details=true': { status: 302, location: 'https://apply.workable.com/api/v1/widget/accounts/a?details=true' }, 'https://apply.workable.com/api/v1/widget/accounts/a?details=true': JSON.stringify(BODIES.workable),
    'https://www.workable.com/api/accounts/b?details=true': { status: 302, location: 'https://b.com/jobs' },
    'https://busy.recruitee.com/robots.txt': { status: 503 }, 'https://down.recruitee.com/robots.txt': new Error('no way'),
  });
  const read = createReader({ ...options, now: options.clock });
  const get = (key) => read(listOf(key));
  assert.deepEqual([(await get('lever/a')).rows.length, (await get('lever/b')).rows.length, (await get('lever/none')).unknown, (await get('lever/odd')).why], [1, 1, true, 'the site gave no list']);
  const [robots, ...times] = made.map(({ at }) => at);
  assert.deepEqual([times[0] - robots, times[1] - times[0]], [5000, 5000]);
  assert.equal(made.filter(({ url }) => url.endsWith('robots.txt')).length, 1, 'the rules are read once');
  assert.match((await get('lever-eu/a')).why, /robots rules keep readers out/);
  // Its robots file is not there for a reader, which RFC 9309 takes for no rules.
  assert.equal((await get('ashby/a')).rows.length, 1);
  assert.match((await get('greenhouse/a')).why, /turned the reader away \(429\)/);
  const before = made.length;
  assert.match((await get('greenhouse/b')).why, /turned the reader away/);
  assert.equal(made.length, before, 'no other list of that site is asked for');
  assert.deepEqual([(await get('workable/a')).employer, (await get('workable/b')).unknown, made.some(({ url }) => url.includes('b.com'))], ['Acme', true, false]);
  assert.match((await get('recruitee/busy')).why, /did not say/);
  assert.equal((await get('recruitee/down')).unreachable, true);
});

const job = (id, text, over = {}) => ({ id, text, categories: { location: 'Remote' }, country: 'US', hostedUrl: `https://jobs.lever.co/acme/${id}`, descriptionPlain: `About ${id}.`, createdAt: Date.parse('2026-12-20T00:00:00Z'), ...over });
const project = () => {
  const root = tempFolder('tapjob-lists-');
  mkdirSync(join(root, '.tapjob'));
  return root;
};

test('from a list only the jobs that fit are shown, once, and their text only when asked for', async () => {
  const root = project();
  const { made, options } = web({ [lever('acme')]: JSON.stringify([job('s1', 'Customer Support Specialist'), job('s2', 'Support Engineer'), job('s3', 'Support Agent', { country: 'DE' }), job('s4', 'Guest Advocate'), job('s5', 'Chef'), job('s6', 'Help Desk Agent', { categories: {}, country: '' })]) });
  const now = NOW;
  const run = (step, input) => lists(step, input, { root, now, ...options });
  const words = ['support', 'Help desk'];
  const first = await run('read', { links: ['https://jobs.lever.co/acme/s1', 'https://jobs.lever.co/acme/gone', 'https://jobs.lever.co/none', 'https://acme.com/careers'], words, without: ['engineer'], places: ['US', 'United States'] });
  assert.deepEqual(first, {
    ok: true, closed: 1, unknown: ['lever/none'], unread: [{ link: 'https://acme.com/careers', why: 'this script knows no public list of that site' }],
    lists: [{ list: 'lever/acme', employer: 'acme', open: 6, elsewhere: 1, jobs: [{ id: 'lever/acme/s1', title: 'Customer Support Specialist', place: 'Remote, US', pay: undefined, posted: '2026-12-20' }, { id: 'lever/acme/s6', title: 'Help Desk Agent', place: undefined, pay: undefined, posted: '2026-12-20' }] }],
  });
  const asked = made.length;
  assert.deepEqual(await run('read', { links: ['lever/acme'], words, without: ['engineer'], places: ['US'] }), { ok: true, lists: [], nothingNew: 1 });
  assert.equal(made.length, asked, 'a list read lately is not asked for again');
  assert.equal((await run('read', { links: ['lever/acme'], words, without: ['engineer'], places: ['US'], again: true })).lists[0].jobs.length, 2);
  // What was not wanted before has no text here yet.
  assert.deepEqual((await run('read', { links: ['lever/acme'], words: ['advocate'] })).lists[0].jobs.map(({ id }) => id), ['lever/acme/s4']);
  assert.deepEqual(made.slice(asked).map(({ url }) => url), ['https://api.lever.co/robots.txt', lever('acme')]);
  assert.match(listedPosting(readSaved(root, now), 'lever/acme/s4').fault, /was not read yet/);
  assert.match(listedPosting(readSaved(root, now), 'lever/acme/s5').fault, /is not a job/);
  const texts = await run('postings', { ids: ['lever/acme/s4', 'lever/acme/s5'] });
  assert.deepEqual([texts.jobs.map(({ id, text }) => [id, text]), texts.missing], [[['lever/acme/s4', 'About s4.']], ['lever/acme/s5']]);
  assert.equal(listedPosting(readSaved(root, now), 'lever/acme/s4').row.title, 'Guest Advocate');
  // Hours later it shows nothing any more.
  assert.deepEqual(readSaved(root, '2026-12-26T02:00:00Z'), {});
  assert.ok(!/cookie|session/i.test(readFileSync(join(root, '.tapjob', 'lists.json'), 'utf8')));
});

test('an answer stays short enough to be read whole, and says what is left', async () => {
  const root = project();
  const many = (name) => JSON.stringify(Array.from({ length: 40 }, (_, i) => job(`${name}-${i}`, `Support Specialist ${i} ${'x'.repeat(100)}`, { descriptionPlain: `${i} words `.repeat(1200) })));
  const names = Array.from({ length: 12 }, (_, i) => `co${i}`);
  const { options } = web(Object.fromEntries(names.map((name) => [lever(name), many(name)])));
  const run = (step, input) => lists(step, input, { root, now: NOW, ...options });
  const input = { links: names.map((name) => `lever/${name}`), words: ['support'] };
  const seen = new Set();
  for (let left = 480; left;) {
    const { lists: found, toShow = 0, later } = await run('read', input);
    assert.ok(JSON.stringify(found).length < 30000);
    for (const { id } of found.flatMap(({ jobs }) => jobs)) { assert.ok(!seen.has(id)); seen.add(id); }
    assert.deepEqual([later, toShow], [undefined, 480 - seen.size]);
    left = toShow;
  }
  const ids = [...seen].slice(0, 15);
  const { jobs, next } = await run('postings', { ids });
  assert.ok(JSON.stringify(jobs).length < 30000);
  assert.deepEqual([...jobs.map(({ id }) => id), ...next], ids);
  assert.match(jobs[0].cut, /the rest is at https:/);
});

test('two calls side by side lose nothing of each other', async () => {
  const root = project();
  const { options } = web(Object.fromEntries(['a', 'b'].map((name) => [lever(name), JSON.stringify([job(`${name}1`, 'Support Agent')])])));
  const run = (step, input) => lists(step, input, { root, now: NOW, ...options });
  await Promise.all(['a', 'b'].map((name) => run('read', { links: [`lever/${name}`], words: ['support'] })));
  await run('postings', { ids: ['lever/a/a1'] });
  // Read again for other words, it keeps what is known of its jobs.
  await run('read', { links: ['lever/a'], words: ['agent'] });
  const saved = readSaved(root, NOW);
  assert.deepEqual([Object.keys(saved).toSorted(), saved['lever/a'].rows[0].judged, saved['lever/b'].rows[0].shown], [['lever/a', 'lever/b'], true, true]);
  assert.equal(existsSync(join(root, '.tapjob', 'lists.json.lock')), false);
});

test('without a way to the web it gives the addresses, and it stops in time', async () => {
  const root = project();
  const offline = web({ 'https://api.lever.co/robots.txt': new Error('no'), 'https://boards-api.greenhouse.io/robots.txt': new Error('no') });
  const { ok, offline: out, addresses, lists: none } = await lists('read', { links: ['lever/acme', 'greenhouse/acme'], words: ['support'] }, { root, now: NOW, ...offline.options });
  assert.deepEqual([ok, out, addresses.toSorted(), none], [true, true, [lever('acme'), greenhouse('acme')].toSorted(), []]);
  const slow = web({ 'https://api.lever.co/robots.txt': 'User-agent: *\nCrawl-delay: 30\n' });
  const { later, unknown } = await lists('read', { links: ['a', 'b', 'c', 'd', 'e'].map((name) => `lever/${name}`), words: ['support'] }, { root, now: NOW, ...slow.options });
  assert.deepEqual([unknown, later], [['lever/a', 'lever/b', 'lever/c'], ['lever/d', 'lever/e']]);
});

test('input that cannot be used is said, and nothing is asked for', async () => {
  const root = project();
  const run = async (step, input, options = { root }) => { const { made, options: more } = web({}); const { ok, reason } = await lists(step, input, { now: NOW, ...more, ...options }); assert.deepEqual([ok, made], [false, []]); return reason; };
  assert.match(await run('read', { words: ['x'] }), /`links`/);
  assert.match(await run('read', { links: ['lever/a'] }), /`words`/);
  assert.match(await run('read', { links: ['lever/a'], words: ['x'], places: 'US' }), /`places`/);
  assert.match(await run('postings', { ids: [] }), /`ids`/);
  assert.match(await run('other', {}), /Unknown step/);
  assert.match(await run('read', null), /not JSON/);
  assert.match(await run('read', { links: ['lever/a'], words: ['x'] }, { root: tempFolder('tapjob-none-') }), /not a Tapjob project/);
});
