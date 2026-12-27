// The offline rehearsal: installs the skills into a new temporary project, then
// goes from setup to a reconciled batch. A scripted worker takes the steps the
// skills describe, through their own scripts, in a real headless browser. The
// Sheet and mailbox are in memory and the employers are local (sites.mjs).
//
//   node --import ./practice/apply/guard.mjs practice/apply/rehearsal.mjs
//
// Add --prompt-minutes 10 to leave one question unanswered for that long.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { searched } from '../../skills/shared/practice/connector.mjs';
import { findEdge } from '../../skills/tapjob-apply/prepare/letter.mjs';
import { openBrowser } from './browser.mjs';
import { matches } from '../agent/mail.mjs';
import { practiceEnv } from './env.mjs';
import { JOBS, LETTER, MEANINGS, PERSON, TITLE, TOKEN, othersOf, startSites } from './sites.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const guard = pathToFileURL(join(repo, 'practice', 'apply', 'guard.mjs')).href;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const now = () => new Date().toISOString();
const FIND_TABS = ['Profile', 'Answers', 'Jobs', 'Applications', 'Replies'];
const CAPABILITIES = ['accountMetadata', 'fileMetadata', 'findFiles', 'createSheet', 'addTab', 'readRows', 'appendRows', 'updateCells'];

// Nothing outside this machine can be reached from here, from a script or from
// the browser. Anything that can stops the rehearsal before it starts.
async function proveIsolated(browser, run) {
  await assert.rejects(fetch('https://example.com/'), 'a live request went out');
  assert.throws(() => net.connect(443, '93.184.215.14'), { code: 'PRACTICE_OFFLINE' });
  const probe = 'await fetch("https://example.com/").then(() => process.exit(1), () => {});';
  execFileSync(process.execPath, ['--import', guard, '--input-type=module', '-e', probe], { env: run.env });
  for (const url of ['http://example.com/', 'https://93.184.215.14/']) {
    assert.notEqual(await browser.attempt(url), '', `the browser reached ${url}`);
  }
}

// The skills, installed the way a member gets them, into a project of their own.
export function install(base, env, { claudeCode = false } = {}) {
  const clone = join(base, 'code');
  const project = join(base, 'project');
  mkdirSync(project);
  for (const part of ['skills', 'install']) cpSync(join(repo, part), join(clone, part), { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', clone, '-c', 'user.name=Practice', '-c', 'user.email=practice@example.test', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { env, stdio: 'ignore' });
  git('init', '-q');
  git('remote', 'add', 'origin', clone);
  git('add', '-A');
  git('commit', '-q', '-m', 'practice copy');
  execFileSync(process.execPath, [join(clone, 'install', 'tapjob-install.mjs'), 'install', '--clone', clone, '--data', project, '--no-sheet', '--copy', '--origin', clone, ...(claudeCode ? ['--claude-code'] : [])], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  return { project, skills: join(project, '.agents', 'skills') };
}

// The fake Drive, Sheet and mailbox.
export function connected() {
  const files = [];
  const mail = [];
  const log = { sends: 0 };
  const meta = ({ tabs, ...file }) => file;
  const sheet = () => files[0];
  const pages = (tabs = Object.keys(sheet().tabs)) => Object.fromEntries(tabs.map((tab) => [tab, {
    pages: [{ startRow: 1, count: 1000, values: sheet().tabs[tab].map((r) => [...r]), more: false, grid: { before: 1000, after: 1000 } }],
  }]));
  const append = (tab, rows) => sheet().tabs[tab].push(...rows.map((r) => [...r]));
  const set = (cells) => { for (const c of cells) sheet().tabs[c.tab][c.row - 1][c.column] = c.value; };
  // The person editing a cell by hand, or the worker reading one record.
  const records = (tab) => {
    const [header, ...rows] = sheet().tabs[tab];
    return rows.map((row, i) => ({ ...Object.fromEntries(header.map((h, c) => [h, row[c] ?? ''])), _row: i + 2 }));
  };
  const edit = (tab, row, column, value) => set([{ tab, row, column: sheet().tabs[tab][0].indexOf(column), value }]);
  return { files, mail, log, meta, sheet, pages, append, set, records, edit };
}

export async function rehearse({ promptMinutes = 0, say = () => {} } = {}) {
  const edge = findEdge();
  assert.ok(edge, 'Microsoft Edge is needed for the rehearsal.');
  const base = mkdtempSync(join(tmpdir(), 'tapjob-practice-'));
  const home = join(base, 'home');
  mkdirSync(home);
  const env = { ...practiceEnv(process.env, home), TAPJOB_PRACTICE: '1', TAPJOB_EDGE: edge };
  const drive = connected();
  let sites;
  let browser;
  try {
    const { project, skills } = install(base, env);
    sites = await startSites(drive.mail);
    browser = await openBrowser({ edge, profile: join(base, 'browser'), env });
    browser.allow(...[...sites.jobs.values()].map((job) => job.url));
    await proveIsolated(browser, { env });
    say('Isolation checked: no live request can leave this machine.');
    const world = { base, project, skills, env, drive, sites, browser, say, promptMinutes, clicks: new Map(), handoffs: [], prompts: [], verified: null };
    return await rehearsal(world);
  } finally {
    await browser?.close();
    await sites?.close();
    await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }).catch(() => {});
  }
}

// Runs one installed script with JSON on standard input. Asynchronous, so the
// employers here keep answering meanwhile.
function script(world, path, input, args = []) {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, ['--import', guard, join(world.skills, path), ...args], { env: world.env });
    let out = '';
    let errors = '';
    child.stdout.on('data', (data) => { out += data; });
    child.stderr.on('data', (data) => { errors += data; });
    child.on('close', () => {
      try {
        done(path.endsWith('status.mjs') ? { text: out } : JSON.parse(out));
      } catch {
        failed(new Error(`${path} did not answer: ${errors}`));
      }
    });
    child.stdin.end(JSON.stringify(input));
  });
}

async function setup(world) {
  const resume = join(world.base, 'resume.pdf');
  writeFileSync(resume, '%PDF-1.4 synthetic resume');
  const { drive } = world;
  const permission = { enabled: true, jurisdictions: 'any', recipients: 'any' };
  const person = {
    answers: {
      1: [TITLE], 2: ['Remote'], 3: 'none', 4: 'ask', 5: { US: 'Yes' }, 6: { US: 'No' }, 7: { US: 'Citizen' },
      8: { startDate: 'Two weeks after an offer', relocate: 'No', excluded: [] }, 9: [], 10: 'decline', 11: { phone: null, city: null, state: null, country: null },
    },
    permissions: { standardConsent: permission, emailVerification: permission, emailApplication: permission, coverLetter: permission },
    alerts: { linkedin: { outcome: 'skipped' }, indeed: { outcome: 'skipped' } },
  };
  const known = {};
  let runId;
  for (let i = 0; i < 80; i += 1) {
    const bound = drive.sheet() && known.bound;
    const input = {
      now: now(), project: world.project, runId, capabilities: CAPABILITIES, interpretsInput: false,
      accounts: { gmail: [PERSON.mailbox], drive: [PERSON.mailbox] }, name: PERSON.name, resumeFile: resume, resumeName: 'resume.pdf',
      facts: { stated: { name: PERSON.name }, provisional: {} }, timeZone: 'America/Los_Angeles', ...person, ...known,
    };
    if (bound) Object.assign(input, { file: drive.meta(drive.sheet()), tabNames: Object.keys(drive.sheet().tabs), tabs: drive.pages() });
    delete input.bound;
    const result = await script(world, 'tapjob-setup/scripts/setup.mjs', input);
    runId = result.runId;
    if (result.step === 'done') return resume;
    if (result.step === 'need') {
      if (result.need === 'found') known.found = searched(drive.files, result.queries);
      else {
        assert.ok(['candidate', 'sheet'].includes(result.need), result.need);
        Object.assign(known, { file: drive.meta(drive.sheet()), tabNames: Object.keys(drive.sheet().tabs), tabs: drive.pages(), bound: true });
      }
      continue;
    }
    assert.equal(result.step, 'do', result.screen);
    for (const op of result.ops) {
      if (op.op === 'createSheet') {
        drive.files.push({ id: 'sheet-practice', title: op.title, owner: PERSON.mailbox, sharedWith: [], trashed: false, tabs: {} });
      } else if (op.op === 'addTab') drive.sheet().tabs[op.tab] ??= [];
      else if (op.op === 'writeHeader') drive.sheet().tabs[op.tab][0] = [...op.header];
      else if (op.op === 'appendRows') drive.append(op.tab, op.rows);
      else drive.set(op.cells);
    }
    for (const key of ['file', 'tabNames', 'tabs', 'found']) delete known[key];
    known.bound = true;
  }
  throw new Error('Setup did not finish.');
}

const reads = (world, tabs) => ({
  accounts: [PERSON.mailbox], file: world.drive.meta(world.drive.sheet()), tabs: world.drive.pages(tabs),
});
const binding = (world) => JSON.parse(readFileSync(join(world.project, '.tapjob', 'binding.json'), 'utf8'));

async function find(world, command, extra = {}) {
  const tabs = world.drive.sheet()?.tabs?.ApplicationHistory ? [...FIND_TABS, 'ApplicationHistory'] : FIND_TABS;
  const result = await script(world, 'tapjob-find/scripts/find.mjs', { root: world.project, binding: binding(world), ...reads(world, tabs), ...extra }, [command]);
  assert.equal(result.ok, true, `find ${command}: ${result.reason}`);
  world.drive.set(result.writes?.before ?? []);
  for (const { tab, rows } of result.writes?.appends ?? []) world.drive.append(tab, rows);
  world.drive.set(result.writes?.updates ?? []);
  return result;
}

async function search(world) {
  await find(world, 'check');
  const { runId } = await find(world, 'lock');
  const candidates = [...world.sites.jobs.values()].map((job) => ({
    source: 'careers', pass: 1, sourceKind: 'careers', employer: job.employer, title: TITLE, location: 'Remote', postingId: job.postingId,
    url: job.url, aliases: [], destination: { trusted: true, open: true }, checkedAt: now(), titleMatch: 'yes', locationMatch: 'yes',
    eligibility: [], mustHaves: [], pay: {}, fit: 'strong', reason: 'Matches the practice role',
    requirements: { languages: 'none', licences: 'none', degree: 'none', level: 'none', years: 'none', travel: 'none', staffing: 'none' },
  }));
  const planned = await find(world, 'plan', {
    runId, width: 'everything', sources: ['careers'], candidates,
    passes: [{ source: 'careers', pass: 1, query: 'practice', cursor: '', searchedAt: now(), complete: true, gaps: [] }],
    history: { answered: true, noPriorHistory: true, sources: [], mail: { checked: true, complete: true }, entries: [] },
  });
  // The person removes one job by its number.
  const listed = world.drive.records('Jobs');
  const trimmed = listed.find((j) => j.employer === world.sites.jobs.get('trimmed').employer);
  const { listId } = planned.summary;
  await find(world, 'trim', { runId, listId, remove: [Number(trimmed.number)] });
  await find(world, 'unlock', { runId, stop: 'every practice job is listed' });
  return { listId };
}

// One step of a skill script inside the run, saved as the guide says.
async function step(world, path, name, extra = {}, { allow = false } = {}) {
  const result = await script(world, path, { step: name, root: world.project, runId: world.runId, ...reads(world), ...extra });
  world.drive.set(result.before ?? []);
  for (const { tab, values } of result.appends ?? []) world.drive.append(tab, [values]);
  world.drive.set(result.updates ?? []);
  if (!allow) assert.equal(result.ok, true, `${name}: ${result.reason}`);
  return result;
}
const run = (world, name, extra, options) => step(world, 'tapjob-apply/submit/scripts/submit.mjs', name, extra, options);
const apply = (world, name, extra, options) => step(world, 'tapjob-apply/scripts/apply.mjs', name, extra, options);
const track = (world, name, extra, options) => step(world, 'tapjob-track/scripts/track.mjs', name, extra, options);

async function start(world) {
  world.runId = undefined;
  world.runId = (await run(world, 'start')).runId;
  await receipts(world);
}
async function stop(world) {
  await run(world, 'stop');
  await run(world, 'stopped');
}

async function receipts(world) {
  // Only what the searches the script gives would find.
  const { queries, search } = await track(world, 'searches');
  const messages = world.drive.mail.filter((m) => m.subject.startsWith('Application received') && queries.some((query) => matches(query, m)))
    .map(({ links, ...message }) => ({ ...message, kind: 'receipt' }));
  const search_ = { ...search, complete: true };
  await track(world, 'reconcile', { search: search_, messages });
  await track(world, 'reconciled', { search: search_ });
}

const element = (key) => `(document.getElementById(${JSON.stringify(key)}) ?? document.getElementsByName(${JSON.stringify(key)})[0])`;
const text = (world, selector) => world.browser.run(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
const has = (world, selector) => world.browser.run(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);

async function readForm(world, job, person) {
  const page = await world.browser.run('tapjobForm.inspect()');
  for (const field of page.fields) {
    field.about = othersOf(job).includes(field.key) ? 'other' : 'applicant';
    if (MEANINGS[field.key]) field.meaning = MEANINGS[field.key];
    if (person?.ticked.includes(field.key)) field.byPerson = true;
    // Every form there shows the file in its own control.
    if (field.type === 'file') field.upload = field.files.length ? { state: 'taken', says: field.files[0].name } : { state: 'unclear', says: '' };
  }
  return {
    ...page, allSectionsChecked: true,
    signIn: Boolean(job.signIn), registration: await has(world, '#register'),
  };
}

async function perform(world, actions) {
  for (const { op, key, value, path } of actions) {
    if (op === 'upload') await world.browser.upload(element(key), resolve(world.project, path));
    else {
      const change = op === 'set' ? `el.value = ${JSON.stringify(value)}` : op === 'clear' ? 'el.value = ""' : `el.checked = ${op === 'check'}`;
      await world.browser.run(`{ const el = ${element(key)}; ${change}; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }`);
    }
  }
}

async function prepare(world, row, job, { channel = 'web', person, mode = 'away' } = {}) {
  const title = await text(world, 'h1');
  let letterText;
  let result;
  for (let round = 1; round <= 9; round += 1) {
    const form = channel === 'web' ? await readForm(world, job, person) : undefined;
    const input = {
      project: world.project, ...reads(world), applicationId: row.applicationId, runId: world.runId, jurisdiction: 'US', channel,
      posting: { url: job.url, title, mentionsResume: false }, form, email: job.email ? { requestedByPosting: true, recipients: [job.email], keywords: [] } : undefined,
      facts: [{ meaning: 'fullName', value: PERSON.name, source: 'resume' }], drafts: {}, letterText, round, mode,
    };
    result = await script(world, 'tapjob-apply/prepare/cli.mjs', input);
    assert.notEqual(result.status, 'refused', `${job.key}: ${result.reasons.join(' ')}`);
    world.drive.set(result.before ?? []);
    world.drive.append('Answers', result.rows ?? []);
    world.drive.set(result.update);
    if (result.status === 'letter') { letterText = LETTER; continue; }
    if (channel === 'web') await perform(world, result.actions);
    if (result.status === 'prepared' || (result.status === 'parked' && !result.actions.length)) return result;
  }
  return result;
}

// Claim, record, one action, record what was seen.
async function submit(world, row, job, mode) {
  const manifest = JSON.parse(readFileSync(join(world.project, 'proof', row.applicationId, 'manifest.json'), 'utf8'));
  const transport = { name: 'practice-browser', singleAction: true, automaticRetries: false };
  const common = { manifest, transport };
  if (manifest.channel === 'email') common.posting = { url: job.url, asksForEmail: true, recipient: job.email };
  const begun = await run(world, 'begin', common, { allow: true });
  if (!begun.ok) return assert.ok(begun.parked, `${job.key}: ${begun.reason}`);
  await run(world, 'record', common);
  await world.browser.run('tapjobForm.release()');
  const page = await readForm(world, job);
  const action = page.captcha ? 'handoff' : 'submit';
  assert.equal((await run(world, 'dispatch', { ...common, action, page })).act, action);
  world.clicks.set(job.key, (world.clicks.get(job.key) ?? 0) + 1);
  if (action === 'handoff') world.handoffs.push(job.key);
  // Handed over, the person solves it and presses Submit if that did not send.
  if (job.solveSends) assert.equal(await world.browser.click('#solve'), '');
  else {
    if (page.captcha) await world.browser.run('document.querySelector("#solve").click()');
    assert.equal(await world.browser.click('#send'), '');
  }
  // The worker dies here: nothing is finished or closed.
  if (job.interrupt) return undefined;
  if (mode === 'here' && await has(world, '#confirm')) {
    // The person solves it inside the same claim. The worker does not press Submit.
    assert.equal(await world.browser.click('#confirm'), '');
  }
  const seen = await text(world, '#done');
  const outcome = seen ? { kind: 'nativeSuccess', acknowledgement: seen } : { kind: 'unknown', detail: 'No success page' };
  await run(world, 'finish', { applicationId: row.applicationId, outcome });
  await run(world, 'close', { applicationId: row.applicationId });
  return undefined;
}

// The person creates the account; the worker handles only the expected mail.
async function register(world, row, job) {
  const requestedAt = now();
  await world.browser.run(`${element('account')}.value = ${JSON.stringify(PERSON.mailbox)}; ${element('password')}.value = ${JSON.stringify(PERSON.password)}; ${element('terms')}.checked = true`);
  const pageUrl = await world.browser.run('location.href');
  assert.equal(await world.browser.click('#create'), '');
  const { search } = await apply(world, 'verify', { applicationId: row.applicationId, pageUrl, requestedAt, jurisdiction: 'US' });
  const arrived = world.drive.mail.filter((m) => m.subject === 'Verify your account' && matches(search, m));
  const opened = [];
  for (const { account, from, receivedAt, links } of arrived) {
    const checked = await apply(world, 'verify', { applicationId: row.applicationId, pageUrl, requestedAt, jurisdiction: 'US', message: { account, from, receivedAt, links } }, { allow: true });
    if (checked.ok) opened.push(links[checked.open]);
  }
  assert.equal(opened.length, 1, 'one link is opened');
  world.verified = opened[0];
  assert.equal(await world.browser.goto(opened[0]), '');
  assert.equal(await world.browser.goto(job.url), '');
}

async function handle(world, handed, mode) {
  const job = [...world.sites.jobs.values()].find((j) => j.url === handed.url);
  const row = handed;
  const park = (blocker, nextAction) => apply(world, 'park', { applicationIds: [row.applicationId], blocker, nextAction });
  assert.equal(await world.browser.goto(job.url), '');
  if (await has(world, '#limit')) return apply(world, 'block', { site: job.url });
  if (await has(world, '#closed')) return park('closed', 'The posting is closed');
  if (job.email) {
    const result = await prepare(world, row, job, { channel: 'email' });
    return result.status === 'prepared' ? submit(world, row, job, mode) : undefined;
  }

  // A handoff. One site never answers, to time the wait out.
  if (mode === 'here' && job.signIn) {
    world.prompts.push(job.key);
    for (let waited = 0; waited < world.promptMinutes; waited += 5) {
      await sleep(Math.min(5, world.promptMinutes - waited) * 60000);
      await run(world, 'heartbeat');
      world.say(`Still waiting for an answer: ${Math.min(waited + 5, world.promptMinutes)} minutes`);
    }
    return park('signIn', 'No answer in time. Sign in on this site.');
  }

  await world.browser.run(readFileSync(join(world.skills, 'tapjob-apply', 'prepare', 'inspect.js'), 'utf8'));
  await world.browser.run('tapjobForm.guard()');
  if (mode === 'here' && job.register) {
    // Hand over without the guard, or it would swallow the person's own click.
    await world.browser.run('tapjobForm.release()');
    await register(world, row, job);
    await world.browser.run(readFileSync(join(world.skills, 'tapjob-apply', 'prepare', 'inspect.js'), 'utf8'));
    await world.browser.run('tapjobForm.guard()');
  }
  // In Away a form with a CAPTCHA is parked before it gets a file.
  const result = await prepare(world, row, job, { mode });
  if (result.status !== 'prepared') return undefined;
  return submit(world, row, job, mode);
}

// first: what the first `next` is asked for as well.
async function work(world, mode, first = {}) {
  const handed = [];
  for (let i = 0; i < 80; i += 1) {
    const next = await apply(world, 'next', { mode, ...(i === 0 && first) }, { allow: true });
    if (!next.ok) {
      assert.equal(next.reconcile, true, next.reason);
      await receipts(world);
      continue;
    }
    if (next.done) return handed;
    if (next.waitSeconds) {
      await sleep(next.waitSeconds * 1000);
      await run(world, 'heartbeat');
      continue;
    }
    const job = [...world.sites.jobs.values()].find((j) => j.url === next.job.url);
    handed.push(job);
    world.say(`${mode}: ${job.key}`);
    await handle(world, next.job, mode);
    // After the first job the person unticks one in the Sheet.
    if (mode === 'away' && handed.length === 1) {
      const unticked = world.drive.records('Jobs').find((j) => j.employer === world.sites.jobs.get('unticked').employer);
      world.drive.edit('Jobs', unticked._row, 'selected', false);
    }
  }
  throw new Error('The batch did not finish.');
}

function states(world) {
  const jobs = world.drive.records('Jobs');
  const rows = world.drive.records('Applications');
  return Object.fromEntries([...world.sites.jobs.values()].map((job) => {
    const { jobId } = jobs.find((j) => j.employer === job.employer);
    const found = rows.filter((r) => r.jobId === jobId);
    assert.ok(found.length <= 1, `${job.key} has ${found.length} rows`);
    return [job.key, found[0]?.state ?? null];
  }));
}

// Every file the run left in the project, and every Sheet cell.
const everything = (world) => [
  JSON.stringify(world.drive.sheet().tabs),
  ...readdirSync(world.project, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.parentPath.includes('.agents'))
    .map((e) => readFileSync(join(e.parentPath, e.name), 'utf8')),
].join('\n');

async function status(world) {
  const base = ['Profile', 'Answers', 'Jobs', 'Applications'];
  const tabs = world.drive.sheet()?.tabs?.ApplicationHistory ? [...base, 'ApplicationHistory'] : base;
  const { text: screen } = await script(world, 'tapjob-status/scripts/status.mjs', { root: world.project, binding: binding(world), now: now(), ...reads(world, tabs) });
  return screen;
}

async function rehearsal(world) {
  const started = Date.now();
  const resume = await setup(world);
  world.say('Setup finished.');
  const { listId } = await search(world);

  // "Apply to all", Away.
  await start(world);
  const offered = await apply(world, 'offer', { listId });
  assert.equal(offered.count, JOBS.length - 1, 'every other job is offered');
  world.say(offered.screen);
  const approved = await apply(world, 'approve', { listId, mode: 'away' });
  assert.equal(approved.count, offered.count, JSON.stringify(approved.left));
  assert.equal((await apply(world, 'ready', { batchId: approved.batchId })).ready, true);
  const awayOrder = await work(world, 'away');
  await receipts(world);
  const away = await apply(world, 'report', { mode: 'away' });
  await stop(world);
  const afterAway = states(world);
  const awayClicks = new Map(world.clicks);
  // Another session asks where things stand.
  const statusScreen = await status(world);
  world.say(away.screen);

  // "Finish the rest": questions first, once each, then one site at a time.
  world.sites.state.blocked = false;
  await start(world);
  const asked = (await apply(world, 'report', { mode: 'here' })).questions;
  for (const question of asked) {
    const value = /phone/i.test(question.question) ? PERSON.phone : /referral/i.test(question.question) ? PERSON.referral : null;
    if (value) await apply(world, 'answer', { answerId: question.answerId, value });
  }
  // The person asks to try the site that was blocked again.
  await work(world, 'here', { retrySite: world.sites.jobs.get('blockedOne').url });
  await receipts(world);
  const final = await apply(world, 'report', { mode: 'here' });
  await stop(world);
  world.say(final.screen);

  const saved = everything(world);
  return {
    minutes: (Date.now() - started) / 60000,
    jobs: [...world.sites.jobs.values()],
    awayOrder: awayOrder.map((j) => j.key),
    afterAway, end: states(world), awayClicks, clicks: world.clicks,
    posts: world.sites.state.posts,
    handoffs: world.handoffs,
    questions: asked.map((q) => ({ question: q.question, jobs: q.jobIds.length })),
    screens: { away: away.screen, status: statusScreen, final: final.screen },
    prompts: world.prompts,
    verified: world.verified,
    sends: world.drive.log.sends,
    leaks: [PERSON.password, TOKEN, '/verify/'].filter((secret) => saved.includes(secret)),
    resume: readFileSync(resume),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--prompt-minutes');
  const result = await rehearse({ promptMinutes: at > 0 ? Number(process.argv[at + 1]) : 0, say: (line) => console.log(line) });
  console.log(JSON.stringify({ minutes: Number(result.minutes.toFixed(1)), after: result.end, clicks: Object.fromEntries(result.clicks), leaks: result.leaks }, null, 2));
}
