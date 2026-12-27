// The employers' own public lists (skills/tapjob-find/scripts/lists.mjs and systems.mjs):
// what an address leads to, what each system's list says, how slowly and how politely it
// is read, and what the agent is shown. Nothing here reaches the internet.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempFolder } from '../practice/temp.mjs';
import { byRef, createReader, isRead, listedPosting, lists, readSaved } from '../skills/tapjob-find/scripts/lists.mjs';
import { canonicalUrl } from '../skills/shared/lib/history.mjs';
import { listsOf, searchOf, startSearch } from '../skills/tapjob-find/scripts/kept.mjs';
import { listOf, nameIn, ownWords, rowsOf, wordsOf } from '../skills/tapjob-find/scripts/systems.mjs';

const NOW = '2026-12-25T20:00:00.000Z';
const RUN = '00000000-0000-4000-8000-000000000001';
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
const project = (known = []) => {
  const root = tempFolder('tapjob-lists-');
  mkdirSync(join(root, '.tapjob'));
  writeFileSync(join(root, '.tapjob', 'binding.json'), '{}');
  startSearch(root, undefined, { run: RUN, started: NOW, known });
  return root;
};
const saved = (root, now = NOW) => readSaved(root, RUN, now);
// What the agent reads: a running number with a letter that belongs to the posting.
const plainRef = (one) => ({ ...one, ref: one.ref.replace(/[a-z]$/, '') });

test('from a list only the jobs that fit are shown, once, and their text only when asked for', async () => {
  const root = project();
  const { made, options } = web({ [lever('acme')]: JSON.stringify([job('s1', 'Customer Support Specialist'), job('s2', 'Support Engineer'), job('s3', 'Support Agent', { country: 'DE' }), job('s4', 'Guest Advocate'), job('s5', 'Chef'), job('s6', 'Help Desk Agent', { categories: {}, country: '' })]) });
  const now = NOW;
  const run = (step, input) => lists(step, input, { root, now, ...options });
  const words = ['support', 'Help desk'];
  const { lists: [one], ...first } = await run('read', { links: ['https://jobs.lever.co/acme/s1', 'https://jobs.lever.co/acme/gone', 'https://jobs.lever.co/none', 'https://acme.com/careers'], words, without: ['engineer'], places: ['US', 'United States'] });
  assert.deepEqual(first, { ok: true, closed: 1, unknown: ['lever/none'], unread: [{ link: 'https://acme.com/careers', why: 'this script knows no public list of that site' }] });
  // What `without` keeps from the screen is counted.
  assert.deepEqual({ ...one, jobs: one.jobs.map(plainRef) }, { list: 'lever/acme', employer: 'acme', open: 6, elsewhere: 1, hidden: ['1 with “engineer”, such as Support Engineer'], jobs: [{ ref: '1', title: 'Customer Support Specialist', place: 'Remote, US', also: undefined, pay: undefined, posted: '2026-12-20' }, { ref: '2', title: 'Help Desk Agent', place: undefined, also: undefined, pay: undefined, posted: '2026-12-20' }] });
  const asked = made.length;
  assert.deepEqual(await run('read', { links: ['lever/acme'], words, without: ['engineer'], places: ['US'] }), { ok: true, lists: [], nothingNew: 1 });
  assert.equal(made.length, asked, 'a list read lately is not asked for again');
  assert.equal((await run('read', { links: ['lever/acme'], words, without: ['engineer'], places: ['US'], again: true })).lists[0].jobs.length, 2);
  // What was not wanted before has no text here yet.
  assert.deepEqual((await run('read', { links: ['lever/acme'], words: ['advocate'] })).lists[0].jobs.map(({ title }) => title), ['Guest Advocate']);
  assert.equal(byRef(saved(root), one.jobs[0].ref).row.id, 's1');
  const { ref } = saved(root).lists['lever/acme'].rows.find(({ id }) => id === 's4');
  assert.match(ref, /^3[a-z]$/);
  assert.deepEqual(made.slice(asked).map(({ url }) => url), ['https://api.lever.co/robots.txt', lever('acme')]);
  assert.match(listedPosting(saved(root), ref, NOW).fault, /was not read yet/);
  // A slip of the pen names no other job.
  for (const wrong of ['3', '9b', ref.replace(/.$/, (letter) => (letter === 'b' ? 'c' : 'b')), 'lever/acme/s4']) assert.match(listedPosting(saved(root), wrong, NOW).fault, /is no `ref`/);
  const texts = await run('postings', { refs: [ref.toUpperCase(), '9b'] });
  assert.deepEqual([texts.jobs.map((said) => [said.ref, said.text]), texts.missing], [[[ref, 'About s4.']], ['9b']]);
  assert.equal(listedPosting(saved(root), ref, NOW).row.title, 'Guest Advocate');
  assert.match(listedPosting(listsOf(root, RUN), ref, '2026-12-26T02:00:00Z').fault, /more than three hours ago/);
  // Hours later it shows nothing any more.
  assert.deepEqual(saved(root, '2026-12-26T02:00:00Z').lists, {});
  // Nor in another run.
  assert.deepEqual(readSaved(root, 'another', now).lists, {});
  // Nor to another session, nor after a day.
  assert.equal(searchOf(root, 'another session'), null);
  assert.match((await lists('open', {}, { root, now, session: 'another session' })).reason, /No search is under way/);
  utimesSync(join(root, '.tapjob', 'search.json'), new Date(), new Date(Date.now() - 25 * 60 * 60 * 1000));
  assert.equal(searchOf(root), null);
  assert.equal(existsSync(join(root, '.tapjob', 'search.json')), false);
  assert.ok(!/cookie|session/i.test(readFileSync(join(root, '.tapjob', 'lists.json'), 'utf8')));
});

test('an answer stays short enough to be read whole, and says what is left', async () => {
  const root = project();
  const many = (name) => JSON.stringify(Array.from({ length: 40 }, (_, i) => job(`${name}-${i}`, `Support Specialist ${i} ${'x'.repeat(100)}`, { descriptionPlain: `${i} words `.repeat(2400) })));
  const names = Array.from({ length: 12 }, (_, i) => `co${i}`);
  const { options } = web(Object.fromEntries(names.map((name) => [lever(name), many(name)])));
  const run = (step, input) => lists(step, input, { root, now: NOW, ...options });
  const input = { links: names.map((name) => `lever/${name}`), words: ['support'] };
  const seen = new Set();
  for (let left = 480; left;) {
    const { lists: found, toShow = 0, later } = await run('read', input);
    assert.ok(JSON.stringify(found).length < 30000);
    for (const { ref } of found.flatMap(({ jobs }) => jobs)) { assert.ok(!seen.has(ref)); seen.add(ref); }
    assert.deepEqual([later, toShow], [undefined, 480 - seen.size]);
    left = toShow;
  }
  const refs = [...seen].slice(0, 15);
  const { jobs, next } = await run('postings', { refs });
  assert.ok(JSON.stringify(jobs).length < 30000);
  assert.deepEqual([...jobs.map(({ ref }) => ref), ...next], refs);
  assert.match(jobs[0].cut, /the rest is at https:/);
});

test('two calls side by side lose nothing of each other', async () => {
  const root = project();
  const { options } = web(Object.fromEntries(['a', 'b'].map((name) => [lever(name), JSON.stringify([job(`${name}1`, 'Support Agent')])])));
  const run = (step, input) => lists(step, input, { root, now: NOW, ...options });
  await Promise.all(['a', 'b'].map((name) => run('read', { links: [`lever/${name}`], words: ['support'] })));
  await run('postings', { refs: [saved(root).lists['lever/a'].rows[0].ref] });
  // Read again for other words, it keeps what is known of its jobs.
  await run('read', { links: ['lever/a'], words: ['agent'] });
  const both = saved(root).lists;
  assert.deepEqual([Object.keys(both).toSorted(), isRead(both['lever/a'].rows[0]), both['lever/b'].rows[0].shown], [['lever/a', 'lever/b'], true, both['lever/b'].rows[0].self]);
  assert.equal(new Set(Object.values(both).map(({ rows }) => rows[0].ref)).size, 2);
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
  assert.match(await run('postings', { refs: [] }), /`refs`/);
  assert.match(await run('other', {}), /Unknown step/);
  assert.match(await run('read', null), /not JSON/);
  assert.match(await run('read', { links: ['lever/a'], words: ['x'] }, { root: tempFolder('tapjob-none-') }), /not a Tapjob project/);
  const linked = tempFolder('tapjob-linked-');
  symlinkSync(join(root, '.tapjob'), join(linked, '.tapjob'), 'junction');
  assert.match(await run('read', { links: ['lever/a'], words: ['x'] }, { root: linked }), /not a Tapjob project/);
  linkSync(join(root, '.tapjob', 'search.json'), join(root, 'other.json'));
  assert.equal(searchOf(root), null, 'a file with a second name may be anything');
  const idle = tempFolder('tapjob-idle-');
  mkdirSync(join(idle, '.tapjob'));
  writeFileSync(join(idle, '.tapjob', 'binding.json'), '{}');
  assert.match(await run('read', { links: ['lever/a'], words: ['x'] }, { root: idle }), /No search is under way/);
});

test('one job in many places is one job, with its places', async () => {
  const root = project();
  const city = (id, location, over = {}) => job(id, 'Support Agent', { categories: { location }, descriptionPlain: 'Help guests.', ...over });
  const { options } = web({ [lever('acme')]: JSON.stringify([
    city('a', 'Austin'), city('b', 'Reno'), city('c', 'Erie'), city('d', 'Paris', { country: 'FR' }), city('e', 'Austin', { descriptionPlain: 'Help guests at night.' }),
    city('f', 'Boise', { salaryRange: { min: 20, max: 24, currency: 'USD', interval: 'per-hour-wage' } }),
  ]) });
  const run = (step, input) => lists(step, input, { root, now: NOW, ...options });
  const { lists: [{ jobs, open }] } = await run('read', { links: ['lever/acme'], words: ['support'], places: ['US'] });
  assert.equal(open, 6);
  const line = ({ ref, place, also, pay }) => [ref.slice(0, -1), place, also?.replace(/(\d)[a-z] /g, '$1 '), pay];
  assert.deepEqual(jobs.map(line), [['1', 'Austin, US', '2 Reno, US; 3 Erie, US', undefined], ['4', 'Austin, US', undefined, undefined], ['5', 'Boise, US', undefined, '20-24 USD an hour']]);
  // Each stays the posting it is, with its own address. The one elsewhere is not named.
  const refs = [jobs[0].ref, ...jobs[0].also.match(/\d+[a-z]/g)];
  assert.deepEqual(refs.map((ref) => { const { row } = byRef(saved(root), ref); return [row.id, row.places, row.url]; }), [['a', ['Austin, US'], 'https://jobs.lever.co/acme/a'], ['b', ['Reno, US'], 'https://jobs.lever.co/acme/b'], ['c', ['Erie, US'], 'https://jobs.lever.co/acme/c']]);
  // Read once, it is read for each of them.
  const { jobs: [text] } = await run('postings', { refs: [refs[1], refs[0]] });
  assert.deepEqual([text.ref, text.place, text.also.includes(refs[0]), refs.map((ref) => isRead(byRef(saved(root), ref).row))], [refs[1], 'Reno, US', true, [true, true, true]]);
  // The rows of one number are one job too.
  const again = project();
  const workable = (city) => ({ ...BODIES.workable.jobs[0], city });
  const other = web({ 'https://www.workable.com/api/accounts/acme?details=true': JSON.stringify({ name: 'Acme', jobs: [workable('Columbus'), workable('Dayton')] }) });
  const found = await lists('read', { links: ['workable/acme'], words: ['support'] }, { root: again, now: NOW, ...other.options });
  assert.deepEqual(found.lists[0].jobs.map(({ place }) => place), ['2 places: Columbus; Dayton (Ohio, United States), remote']);
});

test('what the Sheet has settled, and what was decided, is not shown again', async () => {
  const root = project([[canonicalUrl('https://jobs.lever.co/acme/s1'), '2026-12-01T00:00:00Z', true]]);
  const { options } = web({ [lever('acme')]: JSON.stringify([job('s1', 'Support Agent'), job('s2', 'Support Lead'), job('s3', 'Support Clerk')]) });
  const run = (step, input) => lists(step, input, { root, now: NOW, ...options });
  const input = { links: ['lever/acme'], words: ['support'] };
  const { onYourList, lists: [{ jobs }] } = await run('read', input);
  assert.deepEqual([onYourList, jobs.map(({ title }) => title)], [1, ['Support Lead', 'Support Clerk']]);
  // For whoever lost it.
  const { ref } = jobs[1];
  await run('postings', { refs: [ref] });
  const { jobs: left } = await run('open', {});
  assert.deepEqual(left.map(({ title, read }) => [title, read]), [['Support Lead', undefined], ['Support Clerk', true]]);
  assert.equal(searchOf(root).run, RUN);
});

test('an employer is named as its own postings name it', () => {
  assert.equal(nameIn('blueharbor', ['Blue Harbor is hiring. At Blue Harbor we help.', 'Join Blue Harbor.']), 'Blue Harbor');
  assert.equal(nameIn('bhx', ['Blue Harbor is hiring.']), '');
});

test('a posting keeps its own number, place and address, however often its list is read', async () => {
  const root = project();
  const city = (id, location, over = {}) => job(id, 'Support Agent', { categories: { location }, descriptionPlain: 'Help guests.', ...over });
  const pages = {};
  const post = (...jobs) => { pages[lever('acme')] = JSON.stringify(jobs); };
  const { options } = web(pages);
  const advocate = job('z', 'Guest Advocate');
  // Read anew each time: other words are asked for.
  let words = 0;
  const run = (step, input) => lists(step, input, { root, now: NOW, ...options });
  const again = () => { words += 1; return run('read', { links: ['lever/acme'], words: ['support', `word ${words}`], places: ['US', 'Remote'], again: true }); };
  const reread = async () => { const file = join(root, '.tapjob', 'lists.json'); const kept = JSON.parse(readFileSync(file, 'utf8')); kept.lists['lever/acme'].readAt = '2026-12-25T10:00:00Z'; writeFileSync(file, JSON.stringify(kept)); return again(); };
  const byId = (id) => saved(root).lists['lever/acme'].rows.find((row) => row.id === id);

  // The first of the two is abroad and newer. It gives neither its address nor its place.
  post(city('p', 'Paris', { country: 'FR', createdAt: Date.parse('2026-12-21') }), city('a', 'Austin'), city('b', 'Reno'));
  const { lists: [{ jobs: [one], elsewhere }] } = await again();
  assert.deepEqual([one.place, byRef(saved(root), one.ref).row.id, JSON.stringify(one).includes('Paris'), elsewhere], ['Austin, US', 'a', false, 1]);
  const [a, b] = [byId('a').ref, byId('b').ref];
  await run('postings', { refs: [a] });
  assert.deepEqual([isRead(byId('a')), isRead(byId('b')), byId('p').ref], [true, true, undefined]);
  const own = (ref) => { const { row, where, fault } = listedPosting(saved(root), ref, NOW); return [row.id, row.url, where, fault]; };
  const were = [['a', 'https://jobs.lever.co/acme/a', 'Austin, US', undefined], ['b', 'https://jobs.lever.co/acme/b', 'Reno, US', undefined]];
  assert.deepEqual([own(a), own(b)], were);

  // For another word the list is read again. Nothing of the first ones is lost.
  post(city('p', 'Paris', { country: 'FR', createdAt: Date.parse('2026-12-21') }), city('a', 'Austin'), city('b', 'Reno'), advocate);
  await reread();
  await run('read', { links: ['lever/acme'], words: ['advocate'], places: ['Remote'] });
  assert.deepEqual([own(a), own(b), byId('a').ref, byId('b').ref], [...were, a, b]);
  assert.deepEqual((await run('open', {})).jobs.map(({ ref, place, also, read }) => [ref, place, also, read]), [[a, 'Austin, US', `${b} Reno, US`, true], [byId('z').ref, 'Remote, US', undefined, undefined]]);

  // One of them says something else now. It is a job of its own, under its own number, and
  // is shown and read again before anything is said of it.
  post(city('a', 'Austin'), city('b', 'Reno', { descriptionPlain: 'Help guests at night.' }), advocate);
  const { lists: [{ jobs }] } = await reread();
  assert.deepEqual(jobs.map(({ ref, changed }) => [ref, changed]), [[a, undefined], [b, true]]);
  assert.equal(isRead(byId('a')), true);
  assert.match(listedPosting(saved(root), b, NOW).fault, /was not read yet/);
  const { jobs: [text] } = await run('postings', { refs: [b] });
  assert.deepEqual([text.ref, text.text, text.also], [b, 'Help guests at night.', undefined]);
  assert.deepEqual(own(b), were[1]);

  // One that is gone is closed, and its number goes to nobody else.
  post(city('b', 'Reno', { descriptionPlain: 'Help guests at night.' }), city('n', 'Austin', { descriptionPlain: 'New.' }), advocate);
  await reread();
  assert.match(listedPosting(saved(root), a, NOW).fault, /is closed/);
  assert.ok(![a, b].includes(byId('n').ref));
  assert.deepEqual((await run('postings', { refs: [a] })).missing, [`${a} (closed)`]);
  assert.ok(!(await run('open', {})).jobs.some(({ ref }) => ref === a));
});

test('the same words for a job on site and one from home are two jobs', async () => {
  const root = project();
  const { options } = web({ [lever('acme')]: JSON.stringify([job('c', 'Help Desk Agent', { categories: { location: 'Chicago, IL' }, descriptionPlain: 'Same.' }), job('d', 'Help Desk Agent', { descriptionPlain: 'Same.' })]) });
  const run = (places) => lists('read', { links: ['lever/acme'], words: ['help desk'], places }, { root, now: NOW, ...options });
  const { lists: [{ jobs: [one, ...none], elsewhere }] } = await run(['Remote']);
  assert.deepEqual([one.place, none, elsewhere, byRef(saved(root), one.ref).row.url], ['Remote, US', [], 1, 'https://jobs.lever.co/acme/d']);
  const { lists: [{ jobs: [other, ...rest] }] } = await run(['US']);
  assert.deepEqual([other.place, other.also, rest], ['Chicago, IL, US', undefined, []]);
});

test('what the Sheet says of one place holds for the others only when it is about the job', async () => {
  const at = '2026-12-01T00:00:00Z';
  const city = (id, location) => job(id, 'Support Agent', { categories: { location }, descriptionPlain: 'Help guests.' });
  const shown = async (whole) => {
    const root = project([[canonicalUrl('https://jobs.lever.co/acme/a'), at, whole]]);
    const { options } = web({ [lever('acme')]: JSON.stringify([city('a', 'Austin'), city('b', 'Reno')]) });
    const { lists: found, onYourList } = await lists('read', { links: ['lever/acme'], words: ['support'] }, { root, now: NOW, ...options });
    return [found.flatMap(({ jobs }) => jobs).length, onYourList, (await lists('open', {}, { root, now: NOW })).jobs.map(({ ref }) => byRef(saved(root), ref).row.id)];
  };
  assert.deepEqual(await shown(true), [0, 1, []]);
  assert.deepEqual(await shown(false), [1, undefined, ['b']]);
});

test('the robots file is followed where it moved, and one employer that fails closes no other', async () => {
  const good = JSON.stringify(BODIES.recruitee);
  const offers = (name) => `https://${name}.recruitee.com/api/offers/`;
  const moved = web({
    'https://acme.recruitee.com/robots.txt': { status: 301, location: '/rules.txt' }, 'https://acme.recruitee.com/rules.txt': 'User-agent: *\nDisallow: /\n', [offers('acme')]: good,
    'https://far.recruitee.com/robots.txt': { status: 302, location: 'https://other.com/robots.txt' }, [offers('far')]: good,
    'https://loop.recruitee.com/robots.txt': { status: 302, location: '/robots.txt' }, [offers('loop')]: good,
    'https://fine.recruitee.com/robots.txt': { status: 301, location: 'https://www.recruitee.com/robots.txt' }, 'https://www.recruitee.com/robots.txt': 'User-agent: *\nAllow: /\n', [offers('fine')]: good,
  });
  const read = createReader({ ...moved.options, now: moved.options.clock });
  assert.match((await read(listOf('recruitee/acme'))).why, /robots rules keep readers out/);
  for (const name of ['far', 'loop']) assert.match((await read(listOf(`recruitee/${name}`))).why, /did not say/);
  assert.equal((await read(listOf('recruitee/fine'))).rows.length, 1);
  assert.deepEqual(moved.made.map(({ url }) => url).filter((url) => /other\.com|(acme|far|loop)\.recruitee\.com\/api/.test(url)), []);

  const list = JSON.stringify(BODIES.lever);
  const [slow, shut, broken] = [new Error('late'), { status: 403 }, { status: 500 }];
  const some = web({ [lever('a')]: slow, [lever('b')]: shut, [lever('c')]: list, [lever('d')]: broken, [lever('e')]: slow, [lever('f')]: shut, [lever('g')]: list });
  const one = createReader({ ...some.options, now: some.options.clock });
  const said = [];
  for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) said.push((await one(listOf(`lever/${name}`))).rows ? 'read' : 'not');
  assert.deepEqual(said, ['not', 'not', 'read', 'not', 'not', 'not', 'not']);
  assert.equal(some.made.some(({ url }) => url === lever('g')), false, 'after three in a row the site is left alone');
});

test('pay is for the time and in the money that the list says, and nothing is guessed', () => {
  const pay = (interval, over = {}) => rowsOf('ashby', 'acme', { jobs: [{ id: '1', title: 'Support', compensation: { summaryComponents: [{ compensationType: 'Salary', minValue: 2000, maxValue: 2500, currencyCode: 'USD', interval, ...over }] } }] }).rows[0].pay;
  for (const [interval, period] of [['1 YEAR', 'year'], ['2 WEEKS', '2 weeks'], ['1 WEEK', 'week'], ['6 MONTHS', '6 months'], ['3 MONTHS', '3 months'], ['1 MONTH', 'month'], ['0.5 MONTH', 'half month'], ['1 HOUR', 'hour'], ['1 DAY', 'day'], ['4 WEEKS', ''], ['2 YEARS', ''], ['', ''], ['per-hour-wage', 'hour'], ['per-year-salary', 'year'], ['bi-week-salary', '2 weeks'], ['bi-month-salary', ''], ['semi-month-salary', 'half month'], ['daily', 'day'], ['constructor', '']]) assert.equal(pay(interval).period, period, interval);
  assert.equal(pay('NONE'), null);
  assert.deepEqual(pay('1 YEAR', { maxValue: null }), { min: 2000, currency: 'USD', period: 'year' });
  assert.deepEqual(pay('1 YEAR', { minValue: null, currencyCode: '$' }), { max: 2500, currency: '', period: 'year' });
  assert.equal(pay('1 YEAR', { minValue: null, maxValue: null }), null);
});
