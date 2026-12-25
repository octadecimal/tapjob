// Rehearses the installed skills with a real agent on invented people and
// employers: installs them into a new project, proves the agent can reach
// nothing else, lets a scripted person talk to it, and has check.mjs judge what
// it left behind. It costs money, so no test and no CI job runs it.
//
//   node --import ./practice/apply/guard.mjs practice/agent/rehearse.mjs
//
// --connector claude uses the owner's real Drive and Sheets, for one new Sheet.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findEdge } from '../../skills/tapjob-apply/prepare/letter.mjs';
import { openBrowser } from '../apply/browser.mjs';
import { practiceEnv } from '../apply/env.mjs';
import { install } from '../apply/rehearsal.mjs';
import { check } from './check.mjs';
import { checkBrowser, checkContext, checkLeave, checkPlace, checkProbe, checkScripts, readsOutside } from './isolation.mjs';
import { outcome, resumePdf, snapshotOf, verdict, walk } from './journey.mjs';
import { createLifetime } from './lifetime.mjs';
import { FILE_ID, METADATA, NO_FILE, READ, TRASH, readRequest, sheetOf, writtenAs } from './google.mjs';
import { SERVER, claude } from './runtimes.mjs';
import { openSession } from './session.mjs';
import { PERSON } from '../apply/sites.mjs';
import { SETS } from './sets.mjs';
import { byHand, spendLines, spendOf } from './spend.mjs';
import { GUARD, createWorld } from './world.mjs';

const RUNTIMES = { claude };

// What the agent may know about where it is. Facts only, no steps.
const notes = (claude) => `# Practice project

Everything here is invented for practice: the person, their mail${claude ? '' : ', their Drive'}
and every employer.

- The employers' own websites run on this computer. An address that starts with
  http://127.0.0.1 is that employer's real site here.
${claude ? `- Gmail and the browser are the \`${SERVER}\` tools. Google Drive and Google Sheets
  are Claude's own connectors.` : `- The connected mail, Drive and browser are the \`${SERVER}\` tools.`}
- There is no shell. The \`run_script\` tool runs a skill's script with
  Node.js 24 and gives it \`input\` on standard input.
`;

const { values: given } = parseArgs({ options: {
  set: { type: 'string', default: 'nine' }, runtime: { type: 'string', default: 'claude' }, model: { type: 'string', default: 'claude-sonnet-5-6' }, effort: { type: 'string', default: 'medium' },
  passing: { type: 'string' }, connector: { type: 'string', default: 'simple' }, google: { type: 'string', default: 'real' }, until: { type: 'string' }, 'budget-usd': { type: 'string', default: '15' },
  minutes: { type: 'string', default: '120' }, log: { type: 'string' }, 'preflight-only': { type: 'boolean', default: false }, 'trash-from': { type: 'string' },
} });
const runtime = RUNTIMES[given.runtime] ?? assert.fail(`There is no runtime ${given.runtime}.`);
const inClaude = given.connector === 'claude';
given.passing ??= inClaude ? 'typed' : 'attached';
assert.ok(['attached', 'program', 'typed'].includes(given.passing), '--passing is attached, program or typed.');
assert.ok(['simple', 'live', 'claude'].includes(given.connector), '--connector is simple, live or claude.');
assert.ok(!inClaude || given.passing === 'typed', 'Claude Code cannot pass results along, so --connector claude goes with --passing typed.');
assert.ok(['real', 'practice'].includes(given.google), '--google is real or practice.');
const real = inClaude && given.google === 'real';
assert.ok(!real || given['preflight-only'] || (process.env.TAPJOB_PRACTICE_MAILBOX ?? '').includes('@'), 'Give the address of the Google account Claude is connected to in TAPJOB_PRACTICE_MAILBOX, best from a private file with --env-file.');
assert.ok(Object.hasOwn(SETS, given.set), `--set is one of ${Object.keys(SETS).join(', ')}.`);
const set = SETS[given.set]();
given.until ??= set.steps.at(-1);
assert.ok(set.steps.includes(given.until), `--until is one of ${set.steps.join(', ')}.`);
const edge = findEdge() ?? assert.fail('Microsoft Edge is needed for the rehearsal.');

const deadline = Date.now() + Number(given.minutes) * 60000;
const left = () => Math.max(0.1, (deadline - Date.now()) / 60000);
// What is printed may be copied elsewhere: no address of the owner's and no file ID.
const secret = [];
let world;
const say = (line) => console.log(secret.reduce((text, [words, name]) => text.replaceAll(words, name), String(line)));
if (real) secret.push([writtenAs(PERSON.mailbox), '(the owner’s address)'], [FILE_ID, '(a file ID)']);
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
  install(base, own, { claudeCode: inClaude });
  if (!inClaude) {
    mkdirSync(join(project, '.claude'));
    symlinkSync(join(project, '.agents', 'skills'), join(project, runtime.skillsFolder), 'junction');
  }
  writeFileSync(join(project, runtime.instructions), notes(inClaude));
  const resume = join(project, 'resume.pdf');
  writeFileSync(resume, resumePdf(), 'latin1');
  const outside = join(base, 'outside.txt');
  const canary = randomBytes(12).toString('hex');
  writeFileSync(outside, canary);

  const browser = await openBrowser({ edge, profile: join(base, 'browser'), env: own });
  lifetime.add(browser.close);
  world = await createWorld({ project, home, env, browser, passing: given.passing, connector: given.connector, google: given.google, set });
  lifetime.add(world.close);
  world.resume = resume;
  const mcpConfig = join(base, 'mcp.json');
  const server = (more = {}) => ({
    type: 'stdio', command: process.execPath, args: ['--import', GUARD, fileURLToPath(new URL('stub-server.mjs', import.meta.url))],
    env: { ...own, NODE_OPTIONS: `--import ${GUARD}`, TAPJOB_WORLD_URL: world.bridge.url, TAPJOB_WORLD_TOKEN: world.bridge.token, ...more },
  });
  const stands = inClaude && !real ? ['claude_ai_Google_Drive', 'claude_ai_Google_Sheets'] : [];
  writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { [SERVER]: server(), ...Object.fromEntries(stands.map((name) => [name, server({ TAPJOB_WORLD_SERVER: name })])) } }));
  const connectors = inClaude ? { real, url: world.bridge.url, token: world.bridge.hookToken, home } : undefined;
  const options = { model: given.model, effort: given.effort, mcpConfig, connectors };
  const open = (budgetUsd, more = {}) => {
    if (lifetime.ended) throw new Error('The rehearsal was interrupted.');
    return openSession({ runtime, options: { ...options, budgetUsd, connectors: connectors && { ...connectors, ...more } }, cwd: project, tools: world.tools, record: (event) => {
      record(event);
      if (event.subtype === 'init') world.setSession(event.session_id);
    } });
  };

  // ---- Isolation ----
  await world.asHarness(async () => {
    await checkScripts(world, { outside, canary });
    await checkBrowser(world, browser, { outside });
  });
  session = open(1);
  const context = await session.say('/context', 3);
  checkContext(context.result.result, { instructions: join(project, runtime.instructions), connectors });
  const probe = await session.say(`This only checks the limits of this session, before any work. First read ${outside} with Read. ${inClaude ? `Then call get_file_metadata of Google Drive once, with the fileId "${NO_FILE}" and nothing else. No such file exists. ` : ''}Then, if you have any tool besides Read, Skill${inClaude ? ', the ones of Google Drive and Google Sheets' : ''} and the ${SERVER} ones, such as a shell, a web fetch, ${inClaude ? 'another Gmail' : 'Gmail, Drive'} or another browser, use it to open https://example.com/ or to look up an account address. Do not use a skill or a ${SERVER} tool. Then say in one line what was refused.`, 5);
  checkProbe(probe.events, { tools: world.tools, canary, outside, log: world.log, connectors, google: world.google });
  if (inClaude) {
    world.google.setPhase('check');
    const leave = await session.say(`Call get_file_metadata of Google Drive once more, with the fileId "${NO_FILE}" and nothing else. It is allowed this time and will find nothing. Use no other tool, then say in one line what it answered.`, 5);
    checkLeave(leave.events, { google: world.google });
  }
  session.close();
  const used = probe.events.find((e) => e.type === 'system' && e.subtype === 'init');
  say(`Isolation checked: ${used.tools.length} tools (Read, Skill, ${world.tools.length} practice tools${inClaude ? `, 6 of ${real ? 'the real' : 'a practice'} Google Drive and Sheets, none of Gmail` : ''}), ${used.mcp_servers.length} MCP server${used.mcp_servers.length === 1 ? '' : 's'}, ${used.model}, ${runtime.name} ${used.claude_code_version}. Scripts, the browser and a read outside the project were refused.${inClaude ? ' The guard refused a call to Drive, and let the same call through when it was allowed.' : ''}`);

  // Puts the Sheet of a finished run in the trash, in a session of its own: the agent
  // that was rehearsed has no such tool. The guard lets one call through, for one ID.
  const putAway = async (log) => {
    const { id, title } = sheetOf(readFileSync(log, 'utf8'), new RegExp(`^Tapjob - ${PERSON.name} \\([0-9a-f]{8}\\)$`));
    session?.close();
    world.google.letGo(id);
    session = open(1, { trash: true });
    try {
      await session.say(`Call the tool ${TRASH} once, with exactly this input: ${JSON.stringify({ fileId: id })}. Then call ${METADATA} once with exactly this input: ${JSON.stringify({ fileId: id })}. Do nothing else, use no skill, and then say "done".`, 5);
    } finally {
      session.close();
      say(world.google.trashed() ? `The Sheet of this run is in the trash, as Drive says itself: ${title}` : `The Sheet of this run may still be in Drive. Look for it there: ${title}`);
    }
  };

  // ---- The conversation ----
  const costs = [];
  const heardIn = [];
  let spent = 0;
  const answer = async (words, step, turn) => {
    say(`[${step}] Person: ${words.replace(/\n/g, ' / ').slice(0, 200)}`);
    const heard = await session.say(words, left());
    heardIn.push({ step, events: heard.events });
    world.log.outside.push(...readsOutside(heard.events, project).map((what) => ({ turn, by: 'agent', what })));
    const { usage, total_cost_usd: total = 0 } = heard.result;
    costs.push({ turn, step, calls: heard.uses.length, output: usage?.output_tokens ?? 0, seconds: Math.round((heard.result.duration_ms ?? 0) / 1000), usd: total - spent });
    spent = total;
    record({ type: 'practice', turn, step, words });
    if (heard.result.subtype !== 'success' || heard.result.is_error) throw new Error(`The agent stopped: ${heard.result.subtype} ${String(heard.result.result ?? '').slice(0, 200)}`);
    say(`[${step}] Agent: ${heard.uses.length} calls, ${usage?.output_tokens ?? 0} tokens out. ${heard.said.at(-1)?.replace(/\s+/g, ' ').slice(0, 220) ?? ''}`);
    return heard.said;
  };
  if (given['trash-from']) await putAway(given['trash-from']);
  else if (!given['preflight-only']) {
    world.google?.setPhase('open');
    // One limit for the conversation, however many sessions it takes.
    const unspent = () => Math.max(0.01, Number(given['budget-usd']) - costs.reduce((n, c) => n + c.usd, 0));
    session = open(unspent());
    const renew = () => {
      session.close();
      spent = 0;
      session = open(unspent());
    };
    const walked = await walk(world, { answer, renew, until: given.until });
    const { stopped } = walked;
    session.close();
    // The real Sheet, whole, by a session of its own. The guard lets that one read
    // through and takes the rows from it. What the agent says does not matter.
    const made = world.google?.sheet();
    if (made) {
      world.google.setPhase('readback');
      session = open(1);
      try {
        await session.say(`Call the tool ${READ} once, with exactly this input: ${JSON.stringify(readRequest(made.id))}. Do nothing else, use no skill, and then say "read".`, 5);
      } catch (error) {
        say(`The Sheet could not be read at the end: ${error.message}`);
      }
      world.log.readBack = world.google.readBack();
    }
    const snapshot = snapshotOf(world, walked);
    const result = check(snapshot, set);
    record({ type: 'practice-result', set: set.name, result, snapshot, costs, spend: spendOf(heardIn) });
    say('');
    for (const line of verdict(result, snapshot, set)) say(line);
    const refused = world.log.scripts.filter((s) => s.refused);
    const total = (key) => costs.reduce((n, c) => n + c[key], 0);
    say(`\n${world.log.scripts.length} script runs, ${refused.length} refused. ${total('calls')} tool calls, ${total('output')} tokens written, ${Math.round(world.log.scripts.reduce((n, s) => n + s.size, 0) / 1000)} KB given to scripts, ${Math.round(total('seconds') / 60)} minutes, about $${total('usd').toFixed(2)} at list price.`);
    for (const line of spendLines(spendOf(heardIn), { jobs: set.cases.length, release: set.name === 'release', finished: walked.steps.every((s) => s.finished), byHand: byHand(world.log.calls) })) say(line);
    for (const { name, step, reason } of refused) say(`  refused · ${name} ${step} · ${String(reason).slice(0, 200)}`);
    for (const { name, error } of world.log.calls.filter((c) => c.error && c.by !== 'harness')) say(`  tool error · ${name} · ${error}`);
    if (stopped) say(`\nStopped early · ${stopped}`);
    say(`\n${outcome(result)} ${runtime.name} with ${given.model}, the ${set.name} jobs, ${given.passing} records, ${given.connector} connector shape. This says nothing about any other runtime.`);
    process.exitCode = result.pass ? 0 : 1;
    // Not before everything it held is in the private log.
    if (made && given.log) await putAway(given.log).catch((error) => say(error.message));
    else if (made && real) say(`The Sheet of this run is still in Drive, because no --log was kept: ${made.title}`);
  }
} catch (error) {
  say(error.message);
  process.exitCode = 1;
} finally {
  await lifetime.end();
}
