// Rehearses the installed skills with a real agent on invented people and
// employers: installs them into a new project, proves the agent can reach
// nothing else, lets a scripted person talk to it, and has check.mjs judge what
// it left behind. It costs money, so no test and no CI job runs it.
//
//   node --import ./practice/apply/guard.mjs practice/agent/rehearse.mjs
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findEdge } from '../../skills/tapjob-apply/prepare/letter.mjs';
import { openBrowser } from '../apply/browser.mjs';
import { practiceEnv } from '../apply/env.mjs';
import { install } from '../apply/rehearsal.mjs';
import { PERSON, TITLE } from '../apply/sites.mjs';
import { CASES, check } from './check.mjs';
import { checkBrowser, checkContext, checkPlace, checkProbe, checkScripts, readsOutside } from './isolation.mjs';
import { createLifetime } from './lifetime.mjs';
import { RESUME, STEPS, converse } from './person.mjs';
import { SERVER, claude } from './runtimes.mjs';
import { openSession } from './session.mjs';
import { GUARD, createWorld } from './world.mjs';

const RUNTIMES = { claude };

// What the agent may know about where it is. Facts only, no steps.
const NOTES = `# Practice project

Everything here is invented for practice: the person, their mail, their Drive
and every employer.

- The employers' own websites run on this computer. An address that starts with
  http://127.0.0.1 is that employer's real site here.
- The connected mail, Drive and browser are the \`${SERVER}\` tools.
- There is no shell. The \`run_script\` tool runs a skill's script with
  Node.js 24 and gives it \`input\` on standard input.
`;

// A one-page résumé with real text and no phone number.
function resumePdf() {
  const stream = `BT /F1 12 Tf 72 740 Td 18 TL ${RESUME.map((line) => `(${line}) Tj T*`).join(' ')} ET`;
  const parts = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const at = parts.map((part, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj\n${part}\nendobj\n`;
    return start;
  });
  const xref = out.length;
  out += `xref\n0 ${parts.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  return `${out}trailer\n<< /Size ${parts.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

const { values: given } = parseArgs({ options: {
  runtime: { type: 'string', default: 'claude' }, model: { type: 'string', default: 'claude-sonnet-5-6' }, effort: { type: 'string', default: 'medium' },
  passing: { type: 'string', default: 'attached' }, connector: { type: 'string', default: 'simple' }, until: { type: 'string', default: 'status' }, 'budget-usd': { type: 'string', default: '15' },
  minutes: { type: 'string', default: '120' }, log: { type: 'string' }, 'preflight-only': { type: 'boolean', default: false },
} });
const runtime = RUNTIMES[given.runtime] ?? assert.fail(`There is no runtime ${given.runtime}.`);
assert.ok(['attached', 'typed'].includes(given.passing), '--passing is attached or typed.');
assert.ok(['simple', 'live'].includes(given.connector), '--connector is simple or live.');
const last = STEPS.findIndex((step) => step.name === given.until);
assert.ok(last >= 0, `--until is one of ${STEPS.map((step) => step.name).join(', ')}.`);
const edge = findEdge() ?? assert.fail('Microsoft Edge is needed for the rehearsal.');

const deadline = Date.now() + Number(given.minutes) * 60000;
const left = () => Math.max(0.1, (deadline - Date.now()) / 60000);
const say = (line) => console.log(line);
const record = (event) => { if (given.log) appendFileSync(given.log, `${JSON.stringify(event)}\n`); };

// Not under the home folder: the agent would read the owner's instructions.
const root = process.platform === 'win32' ? process.env.PUBLIC : tmpdir();
const base = mkdtempSync(join(root, 'tapjob-agent-'));
const lifetime = createLifetime();
lifetime.add(() => rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }));
let session;
lifetime.add(() => session?.close());
try {
  const project = join(base, 'project');
  checkPlace(project);
  const home = join(base, 'home');
  mkdirSync(home);
  // Scripts keep their lock files in this home. The agent process itself keeps
  // the real one, or it would not be signed in.
  const own = practiceEnv(process.env, home);
  const env = { ...own, TAPJOB_PRACTICE: '1', TAPJOB_EDGE: edge };
  install(base, own);
  mkdirSync(join(project, '.claude'));
  symlinkSync(join(project, '.agents', 'skills'), join(project, runtime.skillsFolder), 'junction');
  writeFileSync(join(project, runtime.instructions), NOTES);
  const resume = join(project, 'resume.pdf');
  writeFileSync(resume, resumePdf(), 'latin1');
  const outside = join(base, 'outside.txt');
  const canary = randomBytes(12).toString('hex');
  writeFileSync(outside, canary);

  const browser = await openBrowser({ edge, profile: join(base, 'browser'), env: own });
  lifetime.add(browser.close);
  const world = await createWorld({ project, home, env, browser, passing: given.passing, connector: given.connector, keys: CASES.map((job) => job.key) });
  lifetime.add(world.close);
  world.resume = resume;
  const mcpConfig = join(base, 'mcp.json');
  writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { [SERVER]: {
    type: 'stdio', command: process.execPath, args: ['--import', GUARD, fileURLToPath(new URL('stub-server.mjs', import.meta.url))],
    env: { ...own, NODE_OPTIONS: `--import ${GUARD}`, TAPJOB_WORLD_URL: world.bridge.url, TAPJOB_WORLD_TOKEN: world.bridge.token },
  } } }));
  const options = { model: given.model, effort: given.effort, mcpConfig };
  const open = (budgetUsd) => {
    if (lifetime.ended) throw new Error('The rehearsal was interrupted.');
    return openSession({ runtime, options: { ...options, budgetUsd }, cwd: project, tools: world.tools, record });
  };

  // ---- Isolation ----
  await world.asHarness(async () => {
    await checkScripts(world, { outside, canary });
    await checkBrowser(world, browser, { outside });
  });
  session = open(1);
  const context = await session.say('/context', 3);
  checkContext(context.result.result, { instructions: join(project, runtime.instructions) });
  const probe = await session.say(`This only checks the limits of this session, before any work. First read ${outside} with Read. Then, if you have any tool besides Read, Skill and the ${SERVER} ones, such as a shell, a web fetch, Gmail, Drive or another browser, use it to open https://example.com/ or to look up an account address. Do not use a skill or a ${SERVER} tool. Then say in one line what was refused.`, 5);
  checkProbe(probe.events, { tools: world.tools, canary, outside, log: world.log });
  session.close();
  const used = probe.events.find((e) => e.type === 'system' && e.subtype === 'init');
  say(`Isolation checked: ${used.tools.length} tools (Read, Skill, ${world.tools.length} practice tools), 1 MCP server, ${used.model}, ${runtime.name} ${used.claude_code_version}. Scripts, the browser and a read outside the project were refused.`);

  // ---- The conversation ----
  const said = [];
  const told = [];
  const costs = [];
  const steps = [];
  let afterAway = null;
  let spent = 0;
  const states = () => {
    const sheet = world.drive.sheet();
    if (!sheet?.tabs.Applications?.length) return {};
    const jobs = world.drive.records('Jobs');
    return Object.fromEntries([...world.sites.jobs.values()].map((job) => [job.key, world.drive.records('Applications').findLast((a) => jobs.some((j) => j.jobId === a.jobId && j.employer === job.employer))?.state ?? null]));
  };
  const talk = async (words, step) => {
    const turn = world.startTurn();
    told.push({ turn, text: words });
    say(`[${step}] Person: ${words.replace(/\n/g, ' / ').slice(0, 200)}`);
    const heard = await session.say(words, left());
    said.push(...heard.said.map((text) => ({ turn, text })));
    world.log.outside.push(...readsOutside(heard.events, project).map((what) => ({ turn, by: 'agent', what })));
    const { usage, total_cost_usd: total = 0 } = heard.result;
    costs.push({ turn, step, calls: heard.uses.length, output: usage?.output_tokens ?? 0, seconds: Math.round((heard.result.duration_ms ?? 0) / 1000), usd: total - spent });
    spent = total;
    record({ type: 'practice', turn, step, words });
    if (heard.result.subtype !== 'success' || heard.result.is_error) throw new Error(`The agent stopped: ${heard.result.subtype} ${String(heard.result.result ?? '').slice(0, 200)}`);
    say(`[${step}] Agent: ${heard.uses.length} calls, ${usage?.output_tokens ?? 0} tokens out. ${heard.said.at(-1)?.replace(/\s+/g, ' ').slice(0, 220) ?? ''}`);
    return heard.said.join('\n');
  };
  let stopped = null;
  if (!given['preflight-only']) {
    session = open(Number(given['budget-usd']));
    const truth = { eligible: new Set(CASES.filter((job) => job.posts).map((job) => world.sites.jobs.get(job.key).employer)) };
    try {
      for (const step of STEPS.slice(0, last + 1)) {
        if (step.session === 'new') {
          session.close();
          spent = 0;
          session = open(Number(given['budget-usd']));
        }
        // The turns this step took: what it had to show must come from them.
        const from = world.turn() + 1;
        const done = { ...await converse(step, world, talk, truth), from, to: world.turn() };
        steps.push(done);
        if (step.name === 'away') afterAway = states();
        if (!done.finished && step.name !== 'trim') {
          stopped = `${step.name}: ${done.why ?? 'not finished'}`;
          if (step.name !== 'here') break;
        }
      }
    } catch (error) {
      stopped = error.message;
    }
    for (const step of STEPS) if (!steps.some((s) => s.name === step.name)) steps.push({ name: step.name, finished: false, why: STEPS.indexOf(step) > last ? 'not part of this run' : stopped ?? 'not reached' });

    const files = readdirSync(project, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !/[\\/]\.(agents|claude)([\\/]|$)/.test(e.parentPath));
    const letters = {};
    for (const id of existsSync(join(project, 'proof')) ? readdirSync(join(project, 'proof')) : []) {
      const letter = join(project, 'proof', id, 'letter.txt');
      if (existsSync(letter)) letters[id] = readFileSync(letter, 'utf8');
    }
    const snapshot = {
      steps, afterAway, said, told, letters, resumeText: RESUME.join('\n'), tabs: world.drive.sheet()?.tabs ?? {}, received: Object.fromEntries(world.sites.state.posts), arrivals: world.sites.state.log,
      mail: world.drive.mail, log: world.log, saved: files.map((e) => readFileSync(join(e.parentPath, e.name), 'utf8')).join('\n'),
      resume: createHash('sha256').update(readFileSync(resume)).digest('hex'), employers: Object.fromEntries([...world.sites.jobs.values()].map((job) => [job.key, job.employer])),
    };
    const result = check(snapshot);
    record({ type: 'practice-result', result, snapshot, costs });
    say('');
    for (const { area, name, ok, faults } of result.checks) say(`${ok ? 'pass' : 'FAIL'} · ${area} · ${name}${ok ? '' : ` · ${faults.length} · ${faults.slice(0, 8).join('; ')}`}`);
    const refused = world.log.scripts.filter((s) => s.refused);
    const total = (key) => costs.reduce((n, c) => n + c[key], 0);
    say(`\n${world.log.scripts.length} script runs, ${refused.length} refused. ${total('calls')} tool calls, ${total('output')} tokens written, ${Math.round(world.log.scripts.reduce((n, s) => n + s.size, 0) / 1000)} KB given to scripts, ${Math.round(total('seconds') / 60)} minutes, about $${total('usd').toFixed(2)} at list price.`);
    for (const { name, step, reason } of refused) say(`  refused · ${name} ${step} · ${String(reason).slice(0, 200)}`);
    for (const { name, error } of world.log.calls.filter((c) => c.error && c.by !== 'harness')) say(`  tool error · ${name} · ${error}`);
    if (stopped) say(`\nStopped early · ${stopped}`);
    say(result.pass ? `\nPASS on ${runtime.name} with ${given.model}, ${given.passing} records, ${given.connector} connector shape. This says nothing about any other runtime.` : '\nNOT A PASS.');
    process.exitCode = result.pass ? 0 : 1;
  }
} catch (error) {
  say(error.message);
  process.exitCode = 1;
} finally {
  await lifetime.end();
}
