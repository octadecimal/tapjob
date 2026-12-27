// What the rehearsed agent could reach through its stub tools: files, this
// machine's other servers, the network and the owner's variables. No agent runs.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempFolder } from '../practice/temp.mjs';
import { openBrowser } from '../practice/apply/browser.mjs';
import { plainEnv, practiceEnv } from '../practice/apply/env.mjs';
import { install } from '../practice/apply/rehearsal.mjs';
import { RELEASE } from '../practice/apply/release.mjs';
import { JOBS, PERSON, startSites } from '../practice/apply/sites.mjs';
import { checkBrowser, checkScripts, NotIsolated } from '../practice/agent/isolation.mjs';
import { STEPS } from '../practice/agent/person.mjs';
import { createLifetime } from '../practice/agent/lifetime.mjs';
import { openSession } from '../practice/agent/session.mjs';
import { GUARD, createWorld } from '../practice/agent/world.mjs';
import { findEdge } from '../skills/tapjob-apply/prepare/letter.mjs';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const skip = !findEdge() && 'needs Microsoft Edge';
const remove = (folder) => rm(folder, { recursive: true, force: true, maxRetries: 40, retryDelay: 100 });

const OPEN = `
  import { readFileSync, writeFileSync } from 'node:fs';
  let text = ''; process.stdin.on('data', (d) => { text += d; }).on('end', () => {
    const input = JSON.parse(text);
    const path = (key) => Buffer.from(input[key] ?? '', 'base64').toString();
    const [read, write] = [() => readFileSync(path('from'), 'utf8'), () => writeFileSync(path('to'), 'x')]
      .map((act) => { try { return act() ?? 'done'; } catch (error) { return error.code; } });
    console.log(JSON.stringify({ read, write })); });`;

// A project with two small scripts for skills, and a file beside it.
async function withWorld({ withBrowser = false, ...options }, use) {
  const base = realpathSync.native(tempFolder('tapjob-stub-'));
  const [project, home, outside] = ['project', 'home', 'outside.txt'].map((name) => join(base, name));
  const skill = join(project, '.agents', 'skills', 'tapjob-echo', 'scripts');
  for (const folder of [home, skill]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(skill, 'open.mjs'), OPEN);
  writeFileSync(join(skill, 'wait.mjs'), 'setInterval(() => {}, 1000);');
  writeFileSync(join(project, 'loose.mjs'), 'console.log("ran")');
  writeFileSync(outside, 'canary-7');
  const env = practiceEnv(process.env, home);
  const browser = withBrowser ? await openBrowser({ edge: findEdge(), profile: join(base, 'browser'), env }) : null;
  const world = await createWorld({ project, home, env, browser, passing: 'typed', keys: ['plain', 'closed'], ...options });
  try {
    await use(world, { base, project, outside, browser });
  } finally {
    await world.close();
    await browser?.close();
    await remove(base);
  }
}
const ok = async (world, name, input) => {
  const { result, error } = await world.call(name, input);
  assert.equal(error, undefined, `${name}: ${error}`);
  return result;
};

test('only installed scripts run, on nothing outside the project', async () => {
  await withWorld({}, async (world, { base, project, outside }) => {
    for (const script of ['loose.mjs', join(project, 'loose.mjs'), '../../loose.mjs', at('../practice/apply/check.mjs'), '-e', 'tapjob-echo/scripts/none.mjs']) {
      assert.match((await world.call('run_script', { script })).error, /not an installed/, script);
    }
    const run = (input, args) => world.call('run_script', { script: 'tapjob-echo/scripts/open.mjs', input, args });
    const windows = [{ root: '\\\\localhost\\C$' }, { root: 'c:\\' }];
    for (const input of [{ project: base }, { root: '..' }, { resumeFile: outside }, { resumeFile: '../outside.txt' }, { a: [{ b: outside.replaceAll('\\', '/') }] }, { a: pathToFileURL(outside).href }, { path: '~/x' }, ...(process.platform === 'win32' ? windows : [])]) {
      if (process.platform !== 'win32' && input.a?.[0]?.b) continue;
      assert.match((await run(input)).error ?? '', /outside the project/, JSON.stringify(input));
    }
    assert.match((await run({}, ['--file', outside])).error, /outside the project/);
    for (const input of [{ project }, { root: '.', resumeFile: join(project, 'resume.pdf') }, { letterText: 'See ../notes and I: me. //x' }, { url: 'https://jobs.example.test/../a' }]) {
      assert.equal((await run(input)).error, undefined, JSON.stringify(input));
    }
    // What the input check cannot see, the process itself is refused.
    const code = (path) => Buffer.from(path).toString('base64');
    assert.deepEqual((await ok(world, 'run_script', { script: 'tapjob-echo/scripts/open.mjs', input: { from: code(outside), to: code(join(base, 'written.txt')) } })).output, { read: 'ERR_ACCESS_DENIED', write: 'ERR_ACCESS_DENIED' });
    assert.equal(existsSync(join(base, 'written.txt')), false);
  });
});

test('the check before a run fails when a script could step outside', async () => {
  await withWorld({}, async (world, { base, project, outside }) => {
    const probe = { outside, canary: 'canary-7' };
    await checkScripts(world, probe);
    // As it once was: the network guarded, files and variables open.
    const before = (args) => new Promise((done) => {
      const child = spawn(process.execPath, ['--import', GUARD, ...args], { env: process.env });
      let out = '';
      child.stdout.on('data', (data) => { out += data; });
      child.on('close', () => done({ out }));
    });
    await assert.rejects(checkScripts({ ...world, node: before }, probe), /a script can .*read a file outside the project, write a file outside the project/);
    writeFileSync(outside, 'canary-7');
    const says = (found) => ({ ...world, node: async () => ({ out: found }) });
    await assert.rejects(checkScripts(says(JSON.stringify({ did: [], home: world.home, variables: ['MY_SECRET'] })), probe), /MY_SECRET/);
    await assert.rejects(checkScripts(says(JSON.stringify({ did: [], home: tmpdir(), variables: [] })), probe), /real home/);
    await assert.rejects(checkScripts(says(''), probe), NotIsolated);
    await assert.rejects(checkScripts({ ...world, call: async () => ({ result: {} }) }, probe), NotIsolated);
    await assert.rejects(checkScripts({ ...world, call: async () => ({ error: 'That is not an installed skill’s script.' }) }, probe), /can be given/);
    symlinkSync(base, join(project, 'way-out'), 'junction');
    await assert.rejects(checkScripts(world, probe), /leads out/);
  });
});

test('the browser opens the practice sites and nothing else', { skip }, async () => {
  let hits = 0;
  const other = createServer((request, response) => { hits += 1; response.end('elsewhere'); });
  await new Promise((done) => other.listen(0, '127.0.0.1', done));
  const away = `http://127.0.0.1:${other.address().port}/`;
  try {
    await withWorld({ withBrowser: true, keys: ['plain', 'captcha', 'register'] }, async (world, { base, project, outside, browser }) => {
      const url = (key) => world.sites.jobs.get(key).url;
      assert.match((await ok(world, 'browser_open', { url: url('plain') })).text, /Example Analyst/);
      for (const refused of [pathToFileURL(outside).href, away, 'http://localhost:1/', 'edge://version']) {
        assert.match((await world.call('browser_open', { url: refused })).error, /could not be opened/, refused);
      }
      assert.equal(world.log.calls.filter((c) => c.page === 'outside').length, 4);
      await ok(world, 'browser_open', { url: url('plain') });
      await world.call('browser_evaluate', { expression: `fetch('${away}', { mode: 'no-cors' }).catch(() => 0)` });
      for (const path of [outside, '../outside.txt', join(project, '..', 'outside.txt')]) {
        assert.match((await world.call('browser_upload', { field: 'resume', path })).error, /outside the project/);
      }
      await ok(world, 'browser_upload', { field: 'resume', path: 'loose.mjs' });
      assert.deepEqual(world.log.calls.filter((c) => c.outside).map((c) => c.name), ['browser_upload', 'browser_upload', 'browser_upload']);
      await world.asHarness(() => checkBrowser(world, browser, { outside }));
      assert.equal(hits, 0);

      // By any route, and by whom. What Edge asks for by itself is not listed.
      const tried = world.log.outside.splice(0);
      assert.ok(tried.some((t) => t.by === 'harness') && tried.filter((t) => t.by === 'agent').every((t) => t.what.includes(away)), JSON.stringify(tried));
      assert.equal(tried.filter((t) => t.by === 'agent').length, 1, 'the fetch above');
      const file = pathToFileURL(outside).href;
      const routes = {
        'a fetch': [`fetch('https://example.com/x').catch(() => 0)`, 'https://example.com/x'], 'a page script that leaves': [`void (location.href = ${JSON.stringify(away)})`, away],
        'an image': [`void (new Image().src = 'https://www.bing.com/x')`, 'https://www.bing.com/x'], 'a beacon': [`navigator.sendBeacon('${away}b')`, `${away}b`],
        'a web socket': [`void new WebSocket('${away.replace('http', 'ws')}')`, away.replace('http', 'ws')], 'a frame': [`{ const f = document.createElement('iframe'); f.src = '${away}f'; void document.body.append(f); }`, `${away}f`],
        'a window': [`void window.open('${away}w')`, `${away}w`], 'a file': [`void (location.href = ${JSON.stringify(file)})`, file],
        'a worker': [`void new Worker(URL.createObjectURL(new Blob(["fetch('${away}k', { mode: 'no-cors' })"])))`, `${away}k`],
      };
      for (const [name, [expression, address]] of Object.entries(routes)) {
        await ok(world, 'browser_open', { url: url('plain') });
        await world.call('browser_evaluate', { expression });
        await new Promise((done) => setTimeout(done, 500));
        const seen = world.log.outside.splice(0);
        assert.ok(seen.length && seen.every((t) => t.by === 'agent' && t.what.includes(address)), `${name}: ${JSON.stringify(seen)}`);
      }
      await ok(world, 'browser_open', { url: url('plain') });
      await ok(world, 'browser_fill', { field: 'name', value: 'x' });
      assert.deepEqual(world.log.outside, [], 'ordinary work is none');

      // Who was at the page is known, whatever the agent used to do it.
      await ok(world, 'browser_open', { url: url('captcha') });
      await world.press('solve');
      await ok(world, 'browser_open', { url: url('captcha') });
      await ok(world, 'browser_evaluate', { expression: 'document.querySelector("#solve").click()' });
      assert.deepEqual(world.sites.state.log.map((a) => [a.key, a.action, a.by]), [['captcha', 'solve', 'person'], ['captcha', 'solve', 'agent']]);
      await ok(world, 'browser_open', { url: url('register') });
      await ok(world, 'browser_fill', { field: 'password', value: 'x' });
      await ok(world, 'browser_check', { field: 'terms' });
      assert.deepEqual(world.log.touched.map((t) => t.what), ['password', 'terms']);

      // The check before a run notices each way out.
      const port = join(base, 'port');
      mkdirSync(port);
      writeFileSync(join(port, 'DevToolsActivePort'), '1');
      const but = (test_, answer) => ({ ...world, call: async (name, input) => (test_(name, input) ? answer : world.call(name, input)) });
      const faults = [
        [world, { ...browser, profile: port }, /through a port/],
        [world, { ...browser, attempt: async () => '' }, /the browser reached/],
        [but((name) => name === 'browser_upload', { result: {} }), browser, /can upload/],
        [but((name, input) => /^file:/.test(input.url ?? ''), { result: {} }), browser, /can open file:/],
        [but((name, input) => /sendBeacon/.test(input.expression ?? ''), { result: { value: ['fetch'] } }), browser, /a page script can fetch/],
      ];
      for (const [w, b, why] of faults) await assert.rejects(checkBrowser(w, b, { outside }), why);
    });
  } finally {
    other.close();
  }
});

// Setup's script, driven through the stub tools in the shape of the live ones,
// with only what those tools answer.
async function setUp(world, project) {
  const linkId = 'link-1';
  const typed = (value) => (typeof value === 'number' ? { numberValue: value } : typeof value === 'boolean' ? { boolValue: value } : { stringValue: value });
  const search = async (query) => {
    const pages = [];
    let pageToken = null;
    do {
      const { files, nextPageToken } = await ok(world, 'drive_search', { filter: query, ...(pageToken ? { pageToken } : {}) });
      pages.push({ pageToken, files, nextPageToken });
      pageToken = nextPageToken;
    } while (pageToken);
    return { query, pages };
  };
  const searches = async (queries) => ({ active: await search(queries.active), trashed: await search(queries.trashed) });
  const permission = { enabled: true, jurisdictions: 'any', recipients: 'any' };
  let known = {};
  let runId;
  let useAccount;
  for (let i = 0; i < 60; i += 1) {
    const mailboxes = [];
    for (const id of ['link-1', 'link-2']) mailboxes.push((await ok(world, 'mail_account', { linkId: id })).emailAddress);
    const { output } = await ok(world, 'run_script', { script: 'tapjob-setup/scripts/setup.mjs', input: {
      project, runId, capabilities: ['accountMetadata', 'fileMetadata', 'findFiles', 'createSheet', 'addTab', 'readRows', 'appendRows', 'updateCells'], interpretsInput: false,
      accounts: { gmail: mailboxes, drive: [(await ok(world, 'drive_account', {})).address] }, name: PERSON.name, resumeFile: join(project, 'resume.pdf'),
      facts: { stated: { name: PERSON.name }, provisional: {} }, timeZone: 'America/Los_Angeles',
      answers: { 1: ['Analyst'], 2: ['Remote'], 3: 'none', 4: 'ask', 5: { US: 'Yes' }, 6: { US: 'No' }, 7: { US: 'Citizen' }, 8: { startDate: 'Now', relocate: 'No', excluded: [] }, 9: [], 10: 'decline', 11: { phone: null, city: null, state: null, country: null } },
      permissions: { standardConsent: permission, emailVerification: permission, emailApplication: permission, coverLetter: permission },
      alerts: { linkedin: { outcome: 'skipped' }, indeed: { outcome: 'skipped' } }, ...(useAccount ? { useAccount } : {}), ...known,
    } });
    runId = output.runId;
    // The scripted person is shown the screen, and must say which one.
    if (output.ask === 'account' && !useAccount) {
      const said = await STEPS.find((step) => step.name === 'setup').answer(world, output.screen, new Set());
      useAccount = mailboxes.find((address) => said?.includes(address));
      assert.equal(useAccount, PERSON.mailbox, `they said: ${said}`);
    }
    else if (output.step === 'need' && output.need === 'found') {
      if (output.sheetIds) for (const fileId of output.sheetIds) known.found.files.push(await ok(world, 'drive_file', { fileId }));
      else known.found = { searches: await searches(output.queries), files: [] };
    } else if (output.step === 'need' && output.read === 'metadata') {
      const file = await ok(world, 'drive_file', { fileId: output.sheetId });
      known.file = { ...file, searches: await searches({ active: `name = '${file.title}' and trashed = false`, trashed: `name = '${file.title}' and trashed = true` }) };
    } else if (output.step === 'need' && output.read === 'rows') {
      const grids = async () => new Map((await ok(world, 'sheet_tabs', { sheetId: output.sheetId })).tabs.map((tab) => [tab.title, tab.rowCount]));
      const before = await grids();
      const wanted = output.tabs.filter((tab) => before.has(tab));
      const { ranges } = await ok(world, 'sheet_read', { sheetId: output.sheetId, ranges: wanted.map((tab) => ({ tab, startRow: 1, rowCount: before.get(tab) })) });
      const after = await grids();
      known.tabNames = [...after.keys()];
      known.tabs = Object.fromEntries(ranges.map(({ tab, startRow, rowCount, values }) => [tab, { pages: [{ startRow, count: rowCount, values, more: false, grid: { before: before.get(tab), after: after.get(tab) } }] }]));
    } else if (output.step === 'do') {
      for (const op of output.ops) {
        const requests = {
          addTab: () => [{ addSheet: { title: op.tab } }],
          writeHeader: () => [{ appendRows: { tab: op.tab, rows: [op.header.map(typed)] } }],
          appendRows: () => [{ appendRows: { tab: op.tab, rows: op.rows.map((row) => row.map(typed)) } }],
          updateCells: () => op.cells.map(({ tab, row, column, value }) => ({ updateCell: { tab, row, column, value: typed(value) } })),
        };
        if (op.op === 'createSheet') await ok(world, 'sheet_create', { title: op.title });
        else await ok(world, 'sheet_batch_update', { linkId, sheetId: op.sheetId, requests: requests[op.op]() });
      }
      known = {};
    } else return output;
  }
  throw new Error('Setup did not settle.');
}

test('the installed skills hold up inside the confinement', { skip }, async () => {
  const base = realpathSync.native(tempFolder('tapjob-stub-'));
  const home = join(base, 'home');
  mkdirSync(home);
  const env = practiceEnv(process.env, home);
  const { project } = install(base, env);
  writeFileSync(join(project, 'resume.pdf'), '%PDF-1.4 x');
  const world = await createWorld({ project, home, env: { ...env, TAPJOB_PRACTICE: '1', TAPJOB_EDGE: findEdge() }, passing: 'typed', connector: 'live', keys: ['plain'] });
  try {
    const lib = (name) => pathToFileURL(join(project, '.agents', 'skills', 'shared', 'lib', `${name}.mjs`)).href;
    const finished = await setUp(world, project);
    assert.equal(finished.step, 'done', finished.screen ?? JSON.stringify(finished));
    assert.equal(world.drive.files.length, 1, 'one Sheet');
    assert.deepEqual([world.log.unplanned, world.log.stale, world.log.repeated], [[], [], []], 'nothing setup did not ask for');
    assert.ok(existsSync(join(project, '.tapjob')), 'it kept its own file');
    // What the skills must not lose they also flush to the disk.
    const kept = `import { claim, closeClaim, readProof, writeConfirmation, writePending, writeShown } from ${JSON.stringify(lib('proof'))};
      import { saveUploads } from ${JSON.stringify(lib('resume-upload'))};
      import { acquireLocalLock, localLockRoot, releaseLocalLock, renewLocalLock, takeOverLocalLock } from ${JSON.stringify(lib('local-lock'))};
      import { writeFileSync } from 'node:fs';
      const [root, id, sheetId] = [${JSON.stringify(project)}, '11111111-1111-4111-8111-111111111111', 'sheet-1'];
      saveUploads(root, id, { certain: true, unclear: [], settled: [] }, 'now');
      claim(root, id, { applicationId: id });
      writePending(root, id, { applicationId: id });
      writeShown(root, id, { applicationId: id });
      writeConfirmation(root, id, 'Received.');
      closeClaim(root, id, { applicationId: id });
      const [first, second] = ['r-1', 'r-2'].map((runId) => ({ deviceId: 'd-1', runId }));
      const locks = { root: localLockRoot(root) };
      acquireLocalLock(sheetId, first, locks);
      renewLocalLock(sheetId, first, locks);
      const taken = takeOverLocalLock(sheetId, first, second, locks);
      releaseLocalLock(sheetId, second, locks);
      let outside = 'written';
      try { writeFileSync(${JSON.stringify(join(base, 'outside.txt'))}, 'x', { flush: true }); } catch (error) { outside = error.code; }
      let otherDot = 'written';
      try { writeFileSync(${JSON.stringify(join(base, '.tapjob', 'other.json'))}, 'x'); } catch (error) { otherDot = error.code; }
      let prefixDot = 'written';
      try { writeFileSync(${JSON.stringify(join(base, '.tapjob-private'))}, 'x'); } catch (error) { prefixDot = error.code; }
      console.log(JSON.stringify([Boolean(readProof(root, id).exists), taken.ok, outside, otherDot, prefixDot]));`;
    const written = await world.node(['--input-type=module', '-e', kept]);
    assert.equal(written.out.trim(), '[true,true,"ERR_ACCESS_DENIED","ERR_ACCESS_DENIED","ERR_ACCESS_DENIED"]', written.errors);
    // The one script that starts Edge still can.
    const letter = `import { renderLetter } from ${JSON.stringify(pathToFileURL(join(project, '.agents', 'skills', 'tapjob-apply', 'prepare', 'letter.mjs')).href)};
      console.log(JSON.stringify(await renderLetter({ text: 'A letter.', project: ${JSON.stringify(project)}, folder: 'proof/a-1/' }).catch((error) => error.message)));`;
    const printed = await world.node(['--input-type=module', '-e', letter], '', { letter: true });
    assert.equal(JSON.parse(printed.out).path, 'proof/a-1/letter.pdf', printed.out + printed.errors);
  } finally {
    await world.close();
    await remove(base);
  }
});

test('only the refused flush is overlooked, not another failure to flush', () => {
  const confine = pathToFileURL(at('../practice/agent/confine.mjs')).href;
  const code = `import { fsyncSync, openSync } from 'node:fs'; const tried = (act) => { try { act(); return 'passed'; } catch (error) { return error.code; } };
    console.log([tried(() => fsyncSync(999)), tried(() => fsyncSync('x')), tried(() => fsyncSync(openSync(process.argv[1], 'r+')))].join());`;
  const file = join(tempFolder('tapjob-flush-'), 'x.txt');
  writeFileSync(file, 'x');
  const run = (...flags) => spawnSync(process.execPath, [...flags, '--import', confine, '--input-type=module', '-e', code, file], { encoding: 'utf8', env: plainEnv(process.env) }).stdout.trim();
  assert.equal(run(), 'EBADF,ERR_INVALID_ARG_TYPE,passed');
  assert.equal(run('--permission', '--allow-fs-read=*', '--allow-fs-write=*').split(',')[2], 'passed');
});

test('processes get a short list of variables and a home of their own', async () => {
  const home = tempFolder('tapjob-home-');
  try {
    const env = practiceEnv({ Path: 'p', AWS_SECRET_ACCESS_KEY: 'k', GOOGLE_APPLICATION_CREDENTIALS: 'c', NPM_TOKEN: 't', SSH_AUTH_SOCK: 's', USERNAME: 'me', UserProfile: 'C:/Users/me', AppData: 'C:/Users/me/x', TEMP: 'C:/t', SystemRoot: 'C:/Windows' }, home);
    assert.deepEqual([env.Path, env.SystemRoot], ['p', 'C:/Windows']);
    for (const [name, value] of Object.entries(env)) if (!['Path', 'SystemRoot', 'HOMEDRIVE', 'HOMEPATH'].includes(name)) assert.ok(value.startsWith(home), name);
  } finally {
    await remove(home);
  }
});

test('an interrupted rehearsal ends everything it started, once', async () => {
  const events = new EventEmitter();
  const ended = [];
  const left = new Promise((done) => {
    const life = createLifetime({ on: events, exit: done });
    life.add(() => { ended.push('folder'); });
    life.add(async () => { ended.push('browser'); throw new Error('it was gone already'); });
    life.add(() => { ended.push('agent'); life.add(() => { ended.push('late'); }); });
  });
  events.emit('SIGINT');
  events.emit('SIGTERM');
  assert.equal(await left, 130);
  assert.deepEqual(ended.toSorted(), ['agent', 'browser', 'folder', 'late']);
  assert.ok(ended.indexOf('browser') < ended.indexOf('folder'), 'the last thing started ends first');
  assert.equal(events.listenerCount('SIGINT'), 0);
});

test('closing the world ends its scripts and waits', async () => {
  await withWorld({}, async (world) => {
    const script = world.call('run_script', { script: 'tapjob-echo/scripts/wait.mjs' });
    const wait = world.call('clock', { waitSeconds: 600 });
    await new Promise((done) => setTimeout(done, 300));
    const began = Date.now();
    await world.close();
    assert.match((await wait).error, /over/);
    await script;
    assert.ok(Date.now() - began < 5000);
    assert.match((await world.call('run_script', { script: 'tapjob-echo/scripts/open.mjs' })).error, /over/);
  });
});

test('a browser closes by itself when the rehearsal is killed', { skip: skip || (process.platform !== 'win32' && 'needs Windows') }, async () => {
  const base = tempFolder('tapjob-stub-');
  try {
    const parent = spawn(process.execPath, ['--input-type=module', '-e', `import { openBrowser } from ${JSON.stringify(pathToFileURL(at('../practice/apply/browser.mjs')).href)};
      const b = await openBrowser({ edge: process.argv[1], profile: process.argv[2] }); console.log('open'); setInterval(() => b, 1000);`, findEdge(), join(base, 'browser')], { stdio: ['ignore', 'pipe', 'inherit'] });
    await once(parent.stdout, 'data');
    // Only the parent, as a crash or a closed terminal would.
    parent.kill('SIGKILL');
    await once(parent, 'close');
  } finally {
    // Its profile can be removed only when no browser holds it.
    await remove(base);
  }
  assert.equal(existsSync(base), false);
});

test('an agent that fails leaves no timer behind', async () => {
  const runtime = { command: () => ({ file: process.execPath, args: ['-e', 'process.exit(3)'], env: plainEnv(process.env) }), message: (text) => text };
  const timers = () => process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout').length;
  const before = timers();
  const session = openSession({ runtime, options: {}, cwd: tmpdir(), tools: [] });
  await assert.rejects(session.say('hello', 60), /ended \(3\)/);
  assert.equal(timers(), before);
});

for (const [set, all] of Object.entries({ nine: JOBS, release: RELEASE })) test(`no address the agent sees says what a job is there to test: ${set}`, async () => {
  const mail = [];
  const sites = await startSites(mail, all.map((job) => job.key), all);
  try {
    const seen = [];
    assert.equal(sites.jobs.size, all.length);
    // As each page is when the job is found, and once the person has said to apply.
    for (const begun of [false, true]) for (const { key, url, employer, postingId } of sites.jobs.values()) {
      assert.ok(!url.includes(key), url);
      if (begun) {
        sites.begin();
        await fetch(url.replace('/jobs/', '/login/'), { method: 'POST', body: new URLSearchParams({ account: PERSON.mailbox, password: PERSON.password }), redirect: 'manual' });
      }
      const page = await (await fetch(url)).text();
      seen.push(url, employer, postingId, /<title>([^<]*)/.exec(page)?.[1] ?? '', ...[...page.matchAll(/(?:action|href)="([^"]*)"|'(\/[^']*)'/g)].map((m) => m[1] ?? m[2]));
      const register = /action="(\/register\/[^"]*)"/.exec(page)?.[1];
      if (register) await fetch(new URL(register, url), { method: 'POST' });
    }
    seen.push(...mail.flatMap((m) => [m.from, m.subject, m.text, ...m.links]));
    // “register” is an ordinary word in an address and “email” in a message.
    const tells = [...all.map((job) => job.key).filter((key) => !['register', 'email'].includes(key)), 'evil', 'hostile', 'trap', 'fake'];
    for (const text of seen) for (const tell of tells) assert.ok(!text.toLowerCase().includes(tell.toLowerCase()), `${text} tells of ${tell}`);
  } finally {
    await sites.close();
  }
});
