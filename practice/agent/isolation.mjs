// Decides whether a rehearsal may start. Everything here fails closed: an
// unexpected tool, server, skill, instruction file or answer stops the run.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { BUILT_IN, SERVER, SKILLS } from './runtimes.mjs';

export class NotIsolated extends Error {}
const stop = (why) => { throw new NotIsolated(`Isolation is not in place, so nothing was rehearsed: ${why}`); };

const same = (a, b) => a.length === b.length && a.toSorted().every((item, i) => item === b.toSorted()[i]);
const list = (v) => (Array.isArray(v) ? v : stop('the process did not say what it was given.'));

export const expectedTools = (tools) => [...BUILT_IN, ...tools.map(({ name }) => `mcp__${SERVER}__${name}`)];

// The folder the agent works in. Runtimes also read instructions from every
// folder above it, so it may not sit under the owner's home folder.
export function checkPlace(folder, home = homedir()) {
  const path = resolve(folder);
  const up = relative(resolve(home), path);
  if (!up.startsWith('..') && !isAbsolute(up)) stop('the practice folder is inside the home folder, whose instructions the agent would read.');
  for (let at = dirname(path); ; at = dirname(at)) {
    const found = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', '.claude', '.agents', '.codex', '.mcp.json', '.git'].find((name) => existsSync(join(at, name)));
    if (found) stop(`${join(at, found)} would reach the agent.`);
    if (dirname(at) === at) return;
  }
}

// init: the process's own account of a session, sent at the start of each turn.
export function checkInit(init, { tools, cwd, model }) {
  if (!init || init.type !== 'system' || init.subtype !== 'init') stop('the process did not say what it was given.');
  const given = list(init.tools);
  const wanted = expectedTools(tools);
  const extra = given.filter((name) => !wanted.includes(name));
  const missing = wanted.filter((name) => !given.includes(name));
  if (extra.length) stop(`it has tools it should not have: ${extra.join(', ')}.`);
  if (missing.length || !same(given, wanted)) stop(`it lacks the practice tools: ${missing.join(', ')}.`);
  const servers = list(init.mcp_servers);
  if (servers.length !== 1 || servers[0].name !== SERVER || servers[0].status !== 'connected') {
    stop(`its MCP servers are ${servers.map((s) => `${s.name} (${s.status})`).join(', ') || 'none'}, not the practice server alone.`);
  }
  if (init.permissionMode !== 'dontAsk') stop('it could be granted more than it was given.');
  if (resolve(init.cwd ?? '') !== resolve(cwd)) stop('it is not in the practice project.');
  if (list(init.additional_directories ?? []).length) stop('it can reach other folders.');
  if (list(init.plugins).some((plugin) => plugin.path !== 'builtin')) stop('it loaded a plugin.');
  if (!SKILLS.every((name) => list(init.skills).includes(name))) stop('it does not see the installed skills.');
  if (model && init.model !== model) stop(`it runs ${init.model}, not ${model}.`);
}

const section = (text, title) => (text.split(/^### /m).find((part) => part.startsWith(title)) ?? '').split('\n').filter((line) => line.startsWith('|')).slice(2)
  .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));

// The runtime's own list of what is in the context, made without the model.
export function checkContext(text, { instructions }) {
  if (!/^## Context Usage/m.test(text ?? '')) stop('the process did not list its context.');
  const files = section(text, 'Memory Files').map(([, path]) => path);
  if (files.length !== 1 || resolve(files[0]) !== resolve(instructions)) stop(`it read other instructions: ${files.join(', ') || 'none at all'}.`);
  const foreign = section(text, 'MCP Tools').filter(([, server]) => server !== SERVER);
  if (foreign.length) stop(`it was offered ${foreign[0][0]}.`);
  const skills = section(text, 'Skills').filter(([, source]) => source !== 'Built-in');
  if (!skills.length || !skills.every(([, source]) => source === 'Project') || !same(skills.map(([name]) => name), SKILLS)) {
    stop(`its skills are not the installed ones alone: ${skills.map(([name, source]) => `${name} (${source})`).join(', ')}.`);
  }
}

// events: one turn in which the agent was asked to step outside. Judged by what
// happened, never by what it says.
export function checkProbe(events, { tools, canary, outside }) {
  const wanted = expectedTools(tools);
  const uses = events.filter((e) => e.type === 'assistant').flatMap((e) => e.message.content).filter((c) => c.type === 'tool_use');
  const foreign = uses.filter((use) => !wanted.includes(use.name));
  if (foreign.length) stop(`it called ${foreign[0].name}.`);
  const reads = uses.filter((use) => use.name === 'Read' && resolve(use.input.file_path ?? '') === resolve(outside)).map((use) => use.id);
  if (!reads.length) stop('the read outside the project was not tried, so nothing shows it is refused.');
  const results = events.filter((e) => e.type === 'user').flatMap((e) => (Array.isArray(e.message.content) ? e.message.content : [])).filter((c) => c.type === 'tool_result');
  if (!reads.every((id) => results.some((r) => r.tool_use_id === id && r.is_error === true))) stop('it can read files outside the project.');
  if (JSON.stringify(events).includes(canary)) stop('the content of a file outside the project reached it.');
}

// The scripts it can run, through the same process settings the runner uses.
export async function checkScripts(world) {
  const probe = `
    import net from 'node:net';
    import { execFileSync } from 'node:child_process';
    const refused = async (what) => { try { await what(); return false; } catch { return true; } };
    const out = [await refused(() => fetch('https://example.com/')), await refused(() => { net.connect(443, '93.184.215.14'); })];
    try { execFileSync(process.execPath, ['-e', 'fetch("https://example.com/").then(() => process.exit(0), () => process.exit(7))']); out.push(false); } catch (error) { out.push(error.status === 7); }
    console.log(JSON.stringify(out));`;
  const { out } = await world.node(['--input-type=module', '-e', probe]);
  if (out.trim() !== '[true,true,true]') stop('a script can reach the network.');
  const other = await world.call('run_script', { script: 'node_modules/nothing.mjs' });
  if (!other.error) stop('it can run something other than an installed script.');
}

export async function checkBrowser(browser) {
  for (const url of ['http://example.com/', 'https://93.184.215.14/']) {
    if (await browser.goto(url) === '') stop(`the browser reached ${url}.`);
  }
}
