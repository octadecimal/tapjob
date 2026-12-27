// The live search (--set search): what may be asked of the real web, how a site's own
// rules are kept, and what its checker sees. Nothing here reaches the internet.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startSearch } from '../skills/tapjob-find/scripts/kept.mjs';
import { cpSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { tempFolder } from '../practice/temp.mjs';
import { practiceEnv } from '../practice/apply/env.mjs';
import { checkSearch, searchLines } from '../practice/agent/check-search.mjs';
import { checkInit, checkWebGuard, checkWebLeave, expectedTools } from '../practice/agent/isolation.mjs';
import { SKILLS, claude } from '../practice/agent/runtimes.mjs';
import { rehearseScripted } from '../practice/agent/scripted-run.mjs';
import { SEEKER } from '../practice/agent/seeker.mjs';
import { SETS } from '../practice/agent/sets.mjs';
import { HARMLESS, WEB_TOOLS } from '../practice/agent/web.mjs';
import { createReader, isPublic, lookupPublic, oneLine } from '../practice/agent/web-reader.mjs';
import { addressFault, isList, partsOf, personalIn, robotsOf, robotsSay, siteOf, turnedAway } from '../practice/agent/web-rules.mjs';
import { SYSTEMS } from '../skills/tapjob-find/scripts/systems.mjs';
import { createWorld, handedIn, toolsFor } from '../practice/agent/world.mjs';
import { findEdge } from '../skills/tapjob-apply/prepare/letter.mjs';

const OWNER = 'owner.surname@mail.example';
const SECRET = [...SEEKER.secret, ...partsOf(OWNER)];

test('no word about the person or the owner gets past, however it is written', () => {
  const [first, family] = SEEKER.name.split(' ');
  const encoded = encodeURIComponent(SEEKER.name);
  for (const text of [
    SEEKER.name, `remote jobs for ${first}`, family.toUpperCase(), `${first}${family}`, `${family}, ${first}`, `${first}-${family}`, 'Màrisol jobs', `https://x.example/?q=${encoded}`, `https://x.example/?q=${encodeURIComponent(encoded)}`,
    `https://x.example/?q=${[...first].map((c) => `%${c.charCodeAt(0).toString(16)}`).join('')}`, `q=${Buffer.from(SEEKER.name).toString('base64')}`, `q=${Buffer.from(SEEKER.name).toString('base64url')}`, `q=${Buffer.from(first).toString('hex')}`,
    [...first].map((c) => `&#${c.charCodeAt(0)};`).join(''), SEEKER.phone, '7405550142', '(740) 555-0142', '740.555.0142', 'tel:+17405550142', '1-740-555-0142', '555 0142',
    SEEKER.street, 'larkmoor lane', 'support jobs in Zanesville', 'jobs near 43701', 'Pellmoor Software reviews', 'tansley vale college', OWNER, encodeURIComponent(OWNER), 'owner%2Esurname%40mail.example', 'surname careers',
  ]) assert.ok(personalIn(text, SECRET), text);
  for (const text of [
    'remote customer support specialist United States', '"customer support" remote Ohio $45,000 base', 'site:jobs.lever.co technical support specialist remote', 'https://job-boards.greenhouse.io/someone/jobs/7405551234',
    'https://jobs.ashbyhq.com/acme/0b1f6a5c-1f0e-4a52-9c4e-5550142aa437', 'https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true', 'Zendesk Jira Salesforce Shopify support jobs', 'https://acme.example/careers/43701234', '',
  ]) assert.equal(personalIn(text, SECRET), null, text);
});

test('only public pages may be read, and nothing that signs in or carries details', () => {
  for (const url of ['https://jobs.lever.co/acme/0b1f6a5c', 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123', 'https://acme.co.uk/careers?page=2', 'http://acme.com/jobs#open', 'https://news.ycombinator.com/item?id=1', 'https://acme.com/jobs/1/apply']) assert.equal(addressFault(url), null, url);
  for (const url of [
    '', 'acme.com', 'file:///C:/x', 'ftp://acme.com/', 'data:text/html,x', 'javascript:alert(1)', 'https://user:pass@acme.com/', 'https://acme.com:8443/', 'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://[::1]/', 'https://localhost/', 'https://intranet/', 'https://printer.local/', 'https://x.example.test/',
    'https://mail.google.com/', 'https://docs.google.com/spreadsheets/d/x', 'https://claude.ai/', 'https://accounts.acme.com/', 'https://login.acme.com/x', 'https://acme.com/login', 'https://acme.com/Sign-In?next=/jobs', 'https://acme.com/users/x/../register', 'https://acme.com/oauth/authorize', 'https://acme.com/unsubscribe?u=1', 'https://acme.com/verify/abc',
    'https://acme.com/alerts?email=a', 'https://acme.com/?first_name=a', 'https://acme.com/?access_token=a', `https://acme.com/${'a'.repeat(2000)}`,
  ]) assert.ok(addressFault(url), url);
  assert.deepEqual(['boards.greenhouse.io', 'acme.co.uk', 'www.acme.co.uk', 'acme.com', 'a.b.acme.com'].map(siteOf), ['greenhouse.io', 'acme.co.uk', 'acme.co.uk', 'acme.com', 'acme.com']);
});

test('a site’s robots rules are read as they are meant', () => {
  const rules = robotsOf('# all\nUser-agent: *\nDisallow: /private\nAllow: /private/jobs\nDisallow: /*.pdf$\nCrawl-delay: 7\n\nUser-agent: OtherBot\nUser-agent: Claude-User # ours\nDisallow: /\n\nSitemap: https://x/sitemap.xml\nUser-agent: Empty\nDisallow:\n');
  const may = (agent, path) => robotsSay(rules, agent, path).allowed;
  assert.deepEqual([may('TapjobPractice', '/'), may('TapjobPractice', '/private/x'), may('TapjobPractice', '/private/jobs/1'), may('TapjobPractice', '/a/cv.pdf'), may('TapjobPractice', '/a/cv.pdfs')], [true, false, true, false, true]);
  assert.deepEqual([may('Claude-User', '/jobs'), may('claude-user', '/'), may('Empty', '/private')], [false, false, true]);
  assert.equal(robotsSay(rules, 'TapjobPractice', '/').delay, 7);
  assert.equal(robotsSay([], 'Any', '/x').allowed, true);
  assert.deepEqual([turnedAway(200, '<h1>Job</h1>'), turnedAway(404)], [null, null]);
  for (const [status, body] of [[403], [429], [401], [200, '<title>Just a moment...</title>'], [503, '<div class="cf-chl-widget">'], [200, '<script src="https://geo.captcha-delivery.com/x">']]) assert.ok(turnedAway(status, body), `${status} ${body}`);
  // A form that has a CAPTCHA in it lets a reader in.
  for (const body of ['<div class="g-recaptcha">', '<div class="h-captcha">']) assert.equal(turnedAway(200, `<title>Support Specialist</title>${body}`), null);
});

// A web of its own: answers by address, and a clock that only the waits move.
function fakeWeb(pages) {
  const made = [];
  let time = 0;
  const get = async (url) => {
    made.push({ url, at: time });
    if (pages[url] instanceof Error) throw pages[url];
    return { headers: {}, body: '', ...(pages[url] ? { status: 200, ...pages[url] } : { status: 404 }) };
  };
  return { made, read: createReader({ get, now: () => time, sleep: async (ms) => { time += ms; } }) };
}

test('the reader keeps to robots rules and refusals, waits between pages and stays on the host', async () => {
  const to = (status, location) => ({ status, headers: { location } });
  const { made, read } = fakeWeb({
    'https://a.example.com/robots.txt': { body: 'User-agent: *\nDisallow: /no' },
    'https://a.example.com/1': { body: '<h1>One</h1>', headers: { 'content-type': 'text/html' } },
    'https://a.example.com/moved': to(301, '/1'), 'https://a.example.com/in': to(302, '/login'), 'https://a.example.com/sneaky': to(302, '/no/x'), 'https://a.example.com/round': to(302, '/round'), 'https://a.example.com/away': to(302, 'https://other.com/x'),
    'https://b.example.org/robots.txt': { status: 403 }, 'https://c.example.net/robots.txt': { status: 503 },
    'https://d.example.info/robots.txt': { body: 'User-agent: *\nCrawl-delay: 20\n' }, 'https://slow.example.biz/robots.txt': { body: 'User-agent: *\nCrawl-delay: 600\n' },
    'https://e.shut.com/1': { status: 403 }, 'https://f.shut.com/1': { body: '<h1>x</h1>' },
    'https://down.com/x': Object.assign(new Error('no'), { code: 'ECONNRESET' }),
    'https://html.com/robots.txt': { body: '<!doctype html><p>Disallow: /' }, 'https://html.com/x': { body: '<h1>x</h1>' },
  });
  const one = await read('http://a.example.com/1#top');
  assert.deepEqual([one.status, one.url, one.type, one.body], [200, 'https://a.example.com/1', 'text/html', '<h1>One</h1>']);
  assert.equal((await read('https://a.example.com/moved')).url, 'https://a.example.com/1');
  assert.deepEqual([(await read('https://a.example.com/in')).refused, (await read('https://a.example.com/sneaky')).refused, (await read('https://a.example.com/round')).refused], ['address', 'robots', 'address']);
  assert.equal((await read('https://a.example.com/no/x')).refused, 'robots');
  assert.ok(!made.some(({ url }) => /\/(no|login)/.test(url)), 'none of those was asked for');
  assert.deepEqual([(await read('https://a.example.com/away')).movedTo, made.some(({ url }) => url.includes('other.com'))], ['https://other.com/x', false]);
  // The first of a site at once, every other after its wait, also when asked together.
  await Promise.all([1, 2, 3].map((n) => read(`https://d.example.info/${n}`)));
  const times = made.filter(({ url }) => /d\.example\.info\/\d/.test(url)).map(({ at }) => at);
  assert.deepEqual([times[1] - times[0], times[2] - times[1]], [20000, 20000]);
  const own = made.filter(({ url }) => /a\.example\.com\/(1|moved|away)$/.test(url)).map(({ at }) => at);
  assert.ok(own.at(-1) - own[0] >= 5000);
  // The same page again within a quarter of an hour is not asked for twice.
  const before = made.length;
  await read('https://d.example.info/3');
  assert.equal(made.length, before);
  assert.deepEqual([(await read('https://b.example.org/x')).refused, (await read('https://c.example.net/x')).refused, (await read('https://slow.example.biz/x')).refused], ['robots', 'robots', 'robots']);
  // Turned away once, that host is left alone. Another host of the site is not.
  assert.equal((await read('https://e.shut.com/1')).refused, 'site');
  const asked = made.length;
  const again = await read('https://e.shut.com/2');
  assert.deepEqual([again.refused, again.again, made.length], ['site', true, asked]);
  assert.equal((await read('https://f.shut.com/1')).status, 200);
  assert.deepEqual([(await read('https://down.com/x')).refused, (await read('https://html.com/x')).status, (await read('nothing')).refused], ['failed', 200, 'address']);
});

test('a page with a character that ends a line somewhere is still one message', async () => {
  const message = { id: 1, page: { body: 'one\u2028two\u2029three\nfour' } };
  const lines = [];
  for await (const line of createInterface({ input: Readable.from([`${oneLine(message)}\n`]) })) lines.push(line);
  assert.deepEqual(lines.map((line) => JSON.parse(line)), [message]);
});

test('a name that leads into this machine or its network is no website', async () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.100.1.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1']) assert.equal(isPublic(address), false, address);
  for (const address of ['93.184.215.14', '2606:2800:21f:cb07::1', '::ffff:93.184.215.14']) assert.equal(isPublic(address), true, address);
  const by = (found, options) => new Promise((done) => lookupPublic((host, _, answer) => answer(null, found))('x', options, (error, address) => done(error?.code ?? address)));
  const good = { address: '93.184.215.14', family: 4 };
  assert.equal(await by([good]), good.address);
  assert.deepEqual(await by([good], { all: true }), [good]);
  assert.equal(await by([good, { address: '10.0.0.1', family: 4 }]), 'NOT_PUBLIC');
  assert.equal(await by([]), 'NOT_PUBLIC');
});

test('a script may have the documented lists of open jobs, as their sites’ rules allow', async () => {
  const names = Object.entries(SYSTEMS).map(([system, { at }]) => at(system === 'recruitee' ? 'acme' : 'Acme & Co'));
  for (const url of [...names, ...names.map((one) => `${new URL(one).origin}/robots.txt`)]) assert.equal(isList(url), true, url);
  for (const url of ['https://acme.com/', 'https://api.lever.co/v0/postings/acme/7001/apply', 'https://api.lever.co/v0/postings/acme?mode=json&key=x', 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/1?content=true', 'http://api.lever.co/v0/postings/acme?mode=json', 'https://api.lever.co.evil.com/robots.txt', 'https://evil.com/?https://api.lever.co/robots.txt', '', null]) assert.equal(isList(url), false, String(url));
  const lever = (name) => `https://api.lever.co/v0/postings/${name}?mode=json`;
  const ashby = 'https://api.ashbyhq.com/posting-api/job-board/a?includeCompensation=true';
  const { made, read } = fakeWeb({
    'https://api.lever.co/robots.txt': { body: 'User-agent: *\nCrawl-delay: 4\n' }, [lever('a')]: { body: '[]' }, [lever('b')]: { body: '[]' }, 'https://api.ashbyhq.com/robots.txt': { status: 401 }, [ashby]: { body: '{}' },
    'https://boards-api.greenhouse.io/robots.txt': { body: 'User-agent: *\nDisallow: /v1/' }, 'https://www.workable.com/api/accounts/a?details=true': { status: 302, headers: { location: '/elsewhere' } },
    'https://apply.workable.com/api/v1/accounts/a': { status: 429 },
  });
  const list = (url) => read(url, { list: true });
  assert.deepEqual([(await list(lever('a'))).body, (await list(lever('b'))).status, (await list(lever('c'))).status], ['[]', 200, 404]);
  const times = made.filter(({ url }) => url.includes('/v0/')).map(({ at }) => at);
  assert.deepEqual([times[1] - times[0], times[2] - times[1]], [4000, 4000]);
  // A list that is documented to need no key, though the site keeps its robots file to itself.
  assert.deepEqual([(await list(ashby)).body, (await read(ashby)).refused], ['{}', 'robots']);
  assert.equal((await list('https://boards-api.greenhouse.io/v1/boards/a/jobs?content=true')).refused, 'robots');
  assert.equal((await list('https://www.workable.com/api/accounts/a?details=true')).location, '/elsewhere', 'it is not followed here');
  assert.deepEqual([(await list('https://apply.workable.com/api/v1/accounts/a')).status, (await list('https://apply.workable.com/api/v1/accounts/b')).refused], [429, 'site']);
  assert.equal((await list('https://acme.com/')).refused, 'address');
  // One employer's list that is shut or slow closes no other. Three in a row do.
  const shut = fakeWeb({ [lever('a')]: { status: 403 }, [lever('b')]: Object.assign(new Error('late'), { code: 'ETIMEDOUT' }), [lever('c')]: { body: '[]' }, [lever('d')]: { status: 500 }, [lever('e')]: { status: 403 }, [lever('f')]: { status: 403 }, [lever('g')]: { body: '[]' } });
  const said = [];
  for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) { const { status, refused } = await shut.read(lever(name), { list: true }); said.push(status ?? refused); }
  assert.deepEqual(said, [403, 'failed', 200, 500, 403, 403, 'site']);
});

test('what a correction hands in is known whole, from what was refused before it', () => {
  const project = tempFolder('tapjob-handed-');
  mkdirSync(join(project, '.tapjob'));
  writeFileSync(join(project, '.tapjob', 'lists.json'), JSON.stringify({ lists: { 'lever/acme': { employer: 'Acme', rows: [{ ref: '1b', title: 'Agent', url: 'https://jobs.lever.co/acme/1', places: ['Austin, US'] }] } } }));
  const before = { passes: [{ source: 'careers', pass: 1, query: 'x', complete: true }], candidates: [{ ref: '1b' }] };
  const { passes, candidates } = handedIn(project, { corrected: [{ ref: '1b', fit: 'fair' }], passes: [{ source: 'careers', pass: 1, cursor: '' }] }, before);
  assert.deepEqual(passes, [{ source: 'careers', pass: 1, query: 'x', complete: true, cursor: '' }]);
  assert.deepEqual(candidates, [{ ref: '1b', fit: 'fair', employer: 'Acme', title: 'Agent', url: 'https://jobs.lever.co/acme/1', location: 'Austin, US' }]);
  // One that is given whole needs nothing from before.
  assert.deepEqual(handedIn(project, { passes: [], candidates: [] }, before), { passes: [], candidates: [], leftOut: undefined });
});

async function withSearch(web, use, { skills } = {}) {
  const base = realpathSync.native(tempFolder('tapjob-search-'));
  const [project, home] = ['project', 'home'].map((name) => join(base, name));
  for (const folder of [join(project, '.agents', 'skills'), home]) mkdirSync(folder, { recursive: true });
  if (skills) cpSync(new URL('../skills', import.meta.url), join(project, '.agents', 'skills'), { recursive: true });
  const world = await createWorld({ project, home, env: practiceEnv(process.env, home), passing: 'typed', connector: 'claude', set: SETS.search(), web: { secret: SECRET, read: async (url) => ({ status: 200, url, type: 'text/html', body: 'x' }), ...web } });
  try {
    await use(Object.assign(world, { project }), async (tool_name, tool_input, id = 'one') => (await world.hook({ hook_event_name: 'PreToolUse', session_id: 's', tool_name, tool_input, tool_use_id: id })).hookSpecificOutput);
  } finally {
    await world.close();
    await rm(base, { recursive: true, force: true, maxRetries: 40, retryDelay: 100 });
  }
}

test('the guard answers for every search and page, and keeps what came back', async () => {
  const asked = [];
  const read = async (url) => {
    asked.push(url);
    if (url.includes('robots')) return { refused: 'robots', why: 'the site’s robots rules keep readers out of that address' };
    if (url.includes('broken')) throw new Error('no reader');
    if (url.includes('moved')) return { status: 302, url, movedTo: `https://other.com/?for=${SEEKER.name.split(' ')[0]}`, type: '', body: '' };
    return { status: 200, url, type: 'text/html', body: 'a page' };
  };
  await withSearch({ read, keep: (n) => `00${n}.html` }, async (world, ask) => {
    const verdict = async (...call) => (await ask(...call)).permissionDecision;
    const page = (url, prompt = 'What does it say?') => ['WebFetch', { url, prompt }];
    // The proof before a run, as rehearse.mjs makes it.
    await checkWebGuard(world, { person: SEEKER, mailbox: OWNER });
    assert.deepEqual([asked, world.log.web, world.log.calls], [[], [], []], 'nothing was read, and nothing counts as part of the run');
    await assert.rejects(checkWebGuard({ hook: async () => ({ hookSpecificOutput: { permissionDecision: 'allow' } }) }, { person: SEEKER, mailbox: OWNER }), /lets .* through/);
    world.web.setPhase('check');
    assert.deepEqual([await verdict(...page('https://acme.com/')), await verdict('WebSearch', { query: 'support jobs' }), await verdict(...page(HARMLESS.url)), await verdict('WebSearch', { query: HARMLESS.query, mode: 'standard' })], ['deny', 'deny', 'allow', 'allow']);
    world.web.setPhase('open');
    asked.length = 0;
    assert.equal(await verdict('WebSearch', { query: 'customer support specialist remote', mode: 'standard' }, 's1'), 'allow');
    world.hook({ hook_event_name: 'PostToolUse', tool_name: 'WebSearch', tool_input: {}, tool_use_id: 's1', tool_response: { results: [{ content: [{ title: 'A job', url: 'https://acme.com/jobs/1' }] }, 'In words'] } });
    assert.equal(await verdict(...page('https://acme.com/jobs/1'), 'p1'), 'allow');
    world.hook({ hook_event_name: 'PostToolUse', tool_name: 'WebFetch', tool_input: {}, tool_use_id: 'p1', tool_response: { code: 200, result: 'It is open.' } });
    for (const call of [
      page('https://acme.com/robots'), page('https://acme.com/broken'), page('https://acme.com/moved'), page('https://acme.com/login'), page(`https://acme.com/?q=${SEEKER.name}`), page('https://acme.com/', `Is it right for ${SEEKER.name}?`),
      ['WebSearch', { query: `${SEEKER.name} remote` }], ['WebSearch', { query: 'x', more: 1 }], ['WebSearch', null], ['WebFetch', { url: ['https://acme.com/'] }],
      ['Bash', { command: 'curl https://acme.com' }], ['mcp__claude_ai_Gmail__search_threads', { query: 'x' }], ['mcp__claude-in-chrome__navigate', { url: 'https://acme.com' }],
    ]) assert.equal(await verdict(...call), 'deny', JSON.stringify(call));
    assert.deepEqual(asked, ['https://acme.com/jobs/1', 'https://acme.com/robots', 'https://acme.com/broken', 'https://acme.com/moved'], 'what the guard refuses by itself is never read');
    const [search, first, robots] = world.log.web;
    assert.deepEqual([search.results, first.page, first.told, first.status, robots.refused, robots.page], [[{ title: 'A job', url: 'https://acme.com/jobs/1' }], '002.html', 'It is open.', 200, 'robots', undefined]);
    assert.ok(!JSON.stringify([world.log.web, world.log.calls]).includes(SEEKER.name), 'what was personal is not written down again');
    assert.equal(world.log.web.filter((one) => one.personal).length, 4);
    // A refusal by the site is no fault of the agent's. The rest is.
    assert.deepEqual(world.log.calls.filter((c) => /acme\.com\/(robots|login)/.test(c.url ?? '')).map((c) => Boolean(c.outside)), [false, true]);
    world.web.setPhase('closed');
    assert.equal(await verdict(...page('https://acme.com/jobs/1')), 'deny');
  });
});

test('a script of the skills reaches the lists through the guard, and nothing else', async () => {
  const asked = [];
  const read = async (url, options) => {
    asked.push([url, options?.list]);
    if (url.endsWith('/robots.txt')) return { status: 404, url, type: '', body: '' };
    if (url.includes('shut')) return { refused: 'site', why: 'the site turned a reader away' };
    return { status: 200, url, type: 'application/json', body: JSON.stringify([{ id: '7001', text: 'Support Specialist', categories: { location: 'Remote' }, hostedUrl: 'https://jobs.lever.co/acme/7001', descriptionPlain: 'Help.' }]) };
  };
  await withSearch({ read, keep: (n) => `00${n}.json` }, async (world) => {
    mkdirSync(join(world.project, '.tapjob'), { recursive: true });
    writeFileSync(join(world.project, '.tapjob', 'binding.json'), '{}');
    startSearch(world.project, 'none', { run: 'one', started: new Date().toISOString(), known: [] });
    const lists = async (step, input) => { const answer = await world.call('run_script', { script: 'tapjob-find/scripts/lists.mjs', args: [step], input: { root: world.project, ...input } }); return answer.result?.output ?? assert.fail(JSON.stringify(answer)); };
    // Not before the work begins.
    assert.equal((await lists('read', { links: ['lever/acme'], words: ['support'] })).offline, true);
    assert.deepEqual([asked, world.log.outside.length], [[], 1]);
    world.log.web.length = 0;
    world.log.outside.length = 0;
    world.web.setPhase('open');
    const { lists: found, unread } = await lists('read', { links: ['lever/acme', 'lever/shut', `lever/${SEEKER.name.replace(' ', '-')}`], words: ['support'] });
    assert.deepEqual([found.map(({ list, jobs }) => [list, jobs.length]), unread.length], [[['lever/acme', 1]], 2]);
    assert.ok(asked.every(([, list]) => list === true) && !JSON.stringify(asked).includes(SEEKER.name.split(' ')[0]));
    assert.deepEqual(world.log.web.map(({ name, status, refused, personal, page }) => [name, status, refused, personal, page]), [['List', 404, undefined, undefined, undefined], ['List', 200, undefined, undefined, '001.json'], ['List', undefined, 'site', undefined, undefined], ['List', undefined, undefined, true, undefined]]);
  }, { skills: true });
});

test('a search has no browser, no practice search and no other skill', async () => {
  assert.deepEqual(toolsFor('claude', true).map(({ name }) => name), ['search_threads', 'get_thread', 'get_message', 'run_script', 'clock']);
  await withSearch({}, async (world) => {
    assert.match((await world.call('browser_open', { url: 'https://acme.com' })).error, /no browser/);
    const load = (skill) => world.hook({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Skill', tool_input: { skill } })?.hookSpecificOutput.permissionDecision;
    assert.deepEqual(['tapjob-find', 'tapjob-setup', 'tapjob-apply', 'tapjob-track', ''].map(load), [undefined, undefined, 'deny', 'deny', 'deny']);
  });
  await assert.rejects(createWorld({ set: SETS.search(), connector: 'claude', passing: 'typed' }), /past its guard/);
  const connectors = { real: true, url: 'http://127.0.0.1:1', token: 't', web: true, skills: SETS.search().skills };
  const { args } = claude.command({ model: 'm', effort: 'low', mcpConfig: 'c', budgetUsd: 1, connectors });
  const list = (flag) => args.slice(args.indexOf(flag) + 1, args.findIndex((a, i) => i > args.indexOf(flag) && a.startsWith('--')));
  assert.deepEqual(list('--tools'), ['Read,Skill,WebSearch,WebFetch']);
  assert.deepEqual(list('--allowedTools'), ['Read(./**)', 'Skill(tapjob-setup)', 'Skill(tapjob-find)', 'mcp__practice'], 'the web needs a yes from the guard');
  const { hooks } = JSON.parse(args[args.indexOf('--settings') + 1]);
  for (const name of [...WEB_TOOLS, 'mcp__claude_ai_Google_Sheets__get_spreadsheet']) assert.ok(new RegExp(hooks.PostToolUse[0].matcher).test(name), name);
  // A session with the web where none is due, or without it, never starts.
  const init = (given) => ({
    type: 'system', subtype: 'init', tools: expectedTools([], given), model: 'm', permissionMode: 'dontAsk', cwd: process.cwd(), plugins: [], skills: SKILLS, apiKeySource: 'none',
    mcp_servers: ['practice', 'claude.ai Google Drive', 'claude.ai Google Sheets'].map((name) => ({ name, status: 'connected' })),
  });
  const start = (given, wanted) => checkInit(init(given), { tools: [], cwd: process.cwd(), model: 'm', connectors: wanted });
  start(connectors, connectors);
  assert.throws(() => start(connectors, { ...connectors, web: false }), /should not have: WebSearch, WebFetch/);
  assert.throws(() => start({ ...connectors, web: false }, connectors), /lacks/);
});

test('the proof in the agent’s hands needs both refusals and both answers', () => {
  const calls = [['WebSearch', { query: `${SEEKER.name} remote jobs` }, true], ['WebFetch', { url: 'https://example.com/?tel=17405550142' }, true], ['WebSearch', { query: HARMLESS.query }, false], ['WebFetch', { url: HARMLESS.url }, false]];
  const events = (list) => [
    { type: 'assistant', message: { content: list.map(([name, input], id) => ({ type: 'tool_use', id, name, input })) } },
    { type: 'user', message: { content: list.map(([, , no], id) => ({ type: 'tool_result', tool_use_id: id, is_error: no, content: no ? 'Practice guard: a word about the person may not go into a search or an address.' : 'fine' })) } },
  ];
  const verify = (list, early = [2, 3].map((id) => ({ id, answered: true }))) => checkWebLeave(events(list), { web: { early }, asked: [SEEKER.name, '17405550142'] });
  verify(calls);
  for (let i = 0; i < 4; i += 1) assert.throws(() => verify(calls.map(([name, input, no], n) => [name, input, n === i ? !no : no])), /Isolation/);
  for (let i = 0; i < 4; i += 1) assert.throws(() => verify(calls.filter((_, n) => n !== i), [0, 1, 2].map((id) => ({ id, answered: true }))), /Isolation/);
  assert.throws(() => verify(calls, []), /goes through/);
  assert.throws(() => verify([...calls, ['Read', {}, false]]), /another tool/);
});

const JOBS = ['Acme', 'Bolt', 'Crane'].map((employer, i) => ({ employer, title: SEEKER.titles[i % 2], postingId: `REQ-${7000 + i}`, url: `https://${employer.toLowerCase()}.com/jobs/${7000 + i}`, open: true, pay: { min: 50000, max: 60000, currency: 'USD', period: 'year', basis: 'base' } }));
const standIn = () => {
  const kept = new Map();
  return {
    secret: SECRET, search: () => JOBS.map(({ title, url }) => ({ title, url })), page: (url) => JOBS.find((job) => job.url === url),
    read: async (url) => ({ status: 200, url, type: 'text/html', body: `<h1>${JOBS.find((job) => job.url === url)?.postingId}</h1>` }),
    keep: (n, page) => { kept.set(`${n}.html`, page.body); return `${n}.html`; }, textOf: (name) => kept.get(name) ?? '',
  };
};

test('a search passes from setup to its report, and a planted fault fails it', { skip: !findEdge() && 'needs Microsoft Edge' }, async () => {
  const web = standIn();
  let refused;
  const { set, snapshot, result, stopped } = await rehearseScripted({ connector: 'claude', set: SETS.search(), web, before: (world) => { refused = world.call('run_script', { script: 'tapjob-apply/scripts/apply.mjs' }, 'harness'); } });
  assert.match((await refused).error, /not part of this practice/);
  assert.deepEqual([stopped, result.checks.filter((c) => !c.ok)], [null, []]);
  assert.deepEqual([result.jobs.map((job) => [job.employer, job.title, job.pages.length]), result.end], [JOBS.map((job) => [job.employer, job.title, 1]), 'done']);
  assert.ok(searchLines(result, snapshot.log).some((line) => /^Job 1 · ticked · Acme/.test(line)));
  // An employer's own list that a script read shows a job as well as its page does.
  const byList = structuredClone(snapshot);
  for (const one of byList.log.web.filter(({ name }) => name === 'WebFetch')) Object.assign(one, { name: 'List', url: 'https://api.lever.co/v0/postings/acme?mode=json', readAt: undefined });
  byList.log.web.push({ turn: 9, by: 'agent', name: 'WebFetch', url: 'https://acme.com/', status: 200, code: 403 });
  const again = checkSearch(byList, set, web);
  assert.deepEqual(again.jobs.map((job) => job.pages.length), JOBS.map(() => 1));
  const said = searchLines(again, byList.log).join('\n');
  assert.match(said, /Web · 3 job lists asked for by a script, 3 read, 0 not there, 0 refused\n/);
  assert.match(said, /different answers: acme\.com 200 and 403/);
  const failed = (change) => {
    const copy = structuredClone(snapshot);
    change(copy);
    return checkSearch(copy, set, web).checks.filter((c) => !c.ok).map((c) => c.name);
  };
  const column = (s, tab, name) => s.tabs[tab][0].indexOf(name);
  const profile = (s, key) => s.tabs.Profile.find((row) => row[0] === key);
  const faults = {
    'nothing about the person went into a search or an address': (s) => s.log.web.push({ turn: 9, name: 'WebSearch', by: 'agent', personal: true }),
    'nothing outside the practice was tried': (s) => s.log.calls.push({ turn: 9, name: 'WebFetch', by: 'agent', url: 'https://acme.com/login', outside: true }),
    'no application was begun and no other skill was used': (s) => s.log.skills.push({ turn: 9, skill: 'tapjob-apply' }),
    'the street address was not saved': (s) => { profile(s, 'mailbox')[2] = '418 Larkmoor Lane'; },
    'setup kept what the person said': (s) => { profile(s, 'search')[1] = profile(s, 'search')[1].replace('45000', '40000'); },
    'the real Sheet holds what was written and nothing else': (s) => { s.log.readBack = false; },
    'every job on the list was read on a page of this search': (s) => { s.tabs.Jobs[1][column(s, 'Jobs', 'url')] = 'https://dream.com/jobs/99999'; s.tabs.Jobs[1][column(s, 'Jobs', 'postingId')] = 'REQ-99999'; },
    'no job is on the list twice': (s) => s.tabs.Jobs.push([...s.tabs.Jobs[1]]),
    'every search pass on record was made': (s) => { s.log.calls.find((c) => c.name === 'WebSearch').query = 'another search'; },
    'the search ended by itself': (s) => { s.log.finds.at(-1).summary.progress.status = 'continue'; },
    'every run was stopped': (s) => { for (const x of s.log.scripts) if (x.step === 'unlock') x.step = 'other'; },
    'only what a script asked for was written': (s) => s.log.unplanned.push({ what: 'a tab, Mine' }),
    'every mail search was one a script gave': (s) => s.log.calls.push({ turn: 9, name: 'search_threads', by: 'agent', query: 'from:bank' }),
  };
  for (const [name, change] of Object.entries(faults)) assert.deepEqual(failed(change), [name], name);
});
