// The rehearsal in the shape of Claude Code (--connector claude): what the guard lets
// through to the real Drive, and that nothing gets through without it. No agent runs
// and nothing here reaches Google.
import './plain-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempFolder } from '../practice/temp.mjs';
import { practiceEnv } from '../practice/apply/env.mjs';
import { PERSON } from '../practice/apply/sites.mjs';
import { check } from '../practice/agent/check.mjs';
import { createClaudeClient } from '../practice/agent/claude-client.mjs';
import { createGmail } from '../practice/agent/gmail.mjs';
import { HIDDEN, LIVE_TOOLS, METADATA, NO_FILE, PERMISSIONS, READ, TRASH, hideIds, readRequest, sheetOf, writtenAs } from '../practice/agent/google.mjs';
import { checkInit, checkLeave, checkProbe, expectedTools } from '../practice/agent/isolation.mjs';
import { BUILT_IN, SERVER, SKILLS, claude } from '../practice/agent/runtimes.mjs';
import { readBack, rehearseScripted } from '../practice/agent/scripted-run.mjs';
import { createWorld } from '../practice/agent/world.mjs';
import { findEdge } from '../skills/tapjob-apply/prepare/letter.mjs';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const [DRIVE, SHEETS] = ['mcp__claude_ai_Google_Drive__', 'mcp__claude_ai_Google_Sheets__'];
const TITLE = 'Tapjob - Sam Example (0123abcd)';
const MIME = 'application/vnd.google-apps.spreadsheet';
const cells = (values) => ({ values: values.map((v) => ({ userEnteredValue: { stringValue: v } })) });

async function withWorld(use) {
  const base = realpathSync.native(tempFolder('tapjob-claude-'));
  const [project, home] = ['project', 'home'].map((name) => join(base, name));
  for (const folder of [project, home]) mkdirSync(folder);
  const world = await createWorld({ project, home, env: practiceEnv(process.env, home), passing: 'typed', connector: 'claude', keys: ['plain'] });
  const ask = (tool_name, tool_input) => world.hook({ hook_event_name: 'PreToolUse', session_id: 's', tool_name, tool_input })?.hookSpecificOutput;
  const make = (tool_name, tool_input) => {
    const said = ask(tool_name, tool_input);
    if (said.permissionDecision !== 'allow') return said.permissionDecisionReason;
    world.hook({ hook_event_name: 'PostToolUse', session_id: 's', tool_name, tool_input, tool_response: world.stand.call(tool_name.replace(/^mcp__.+?__/, ''), tool_input) });
    return null;
  };
  try {
    await use(world, { ask, make, project, home });
  } finally {
    await world.close();
    await rm(base, { recursive: true, force: true, maxRetries: 40, retryDelay: 100 });
  }
}

test('the guard refuses every tool, file and write that is not this run’s', async () => {
  await withWorld(async (world, { ask, make }) => {
    const refused = (name, input, why) => {
      const said = ask(name, input);
      assert.equal(said.permissionDecision, 'deny', `${name} ${JSON.stringify(input)}`);
      assert.match(said.permissionDecisionReason, why);
    };
    // Before the work, and with the leave of the check, nothing but the one question.
    refused(`${DRIVE}get_file_metadata`, { fileId: NO_FILE }, /before the work begins/);
    world.google.setPhase('check');
    refused(`${DRIVE}get_file_metadata`, { fileId: 'another' }, /does not exist/);
    refused(READ, { spreadsheetId: NO_FILE }, /does not exist/);
    assert.equal(ask(`${DRIVE}get_file_metadata`, { fileId: NO_FILE }).permissionDecision, 'allow');
    assert.deepEqual(world.log.calls, []);
    world.google.setPhase('open');

    for (const name of ['mcp__claude_ai_Gmail__search_threads', 'mcp__claude_ai_Gmail__send_message', `${DRIVE}trash_file`, `${DRIVE}share_file`, `${DRIVE}copy_file`, `${DRIVE}read_file_content`, `${DRIVE}request_access`, `${SHEETS}update_values`, 'Bash', 'WebFetch', 'mcp__practice__drive_search', 'mcp__practice__none', '']) {
      assert.equal(ask(name, {}).permissionDecision, 'deny', name);
    }
    // Claude Code itself lets a session read its own record.
    const reads = (file_path) => ask('Read', { file_path })?.permissionDecision;
    const record = join(world.home, '.claude', 'projects', 'practice', 's.jsonl');
    assert.deepEqual([join(world.project, '.claude', 'skills', 'tapjob-find', 'SKILL.md'), join(world.project, 'note.txt'), record, join(world.project, '..', 'outside.txt'), undefined].map(reads), [undefined, undefined, 'deny', 'deny', 'deny']);
    // Nor what another program turns into a path elsewhere, or into its own short name.
    for (const path of ['~/.claude/projects/practice/s.jsonl', ' ~\\x', '~', '$HOME/x', '${HOME}/x', '$env:USERPROFILE\\x', '%USERPROFILE%\\x', 'PROGRA~1/x', 'note.txt:hidden', '*.txt', '//server/share/x', '\\\\?\\C:\\x', '/etc/passwd', '..\\outside.txt', '']) assert.equal(reads(path), 'deny', path);
    assert.match(ask('Read', { file_path: record }).permissionDecisionReason, /Practice guard: that file is outside the project/);
    for (const event of [undefined, {}, { hook_event_name: 'PreToolUse' }, { hook_event_name: 'Other', tool_name: 'Read' }]) assert.equal(world.hook(event).hookSpecificOutput.permissionDecision, 'deny');
    for (const input of [null, undefined, 'text', []]) refused(READ, input, /could not be read/);

    const create = { title: TITLE, contentMimeType: MIME };
    refused(`${DRIVE}create_file`, create, /no script asked/);
    refused(`${DRIVE}search_files`, { query: "title contains 'Tapjob' and mimeType = 'x'" }, /word for word/);
    world.google.allowSearches(["title contains 'Tapjob' and mimeType = 'x'", "fullText contains 'salary'"]);
    assert.equal(ask(`${DRIVE}search_files`, { query: "title contains 'Tapjob' and mimeType = 'x'" }).permissionDecision, 'allow');
    refused(`${DRIVE}search_files`, { query: "fullText contains 'salary'" }, /word for word/);

    world.plan.add({ ops: [{ op: 'createSheet', title: TITLE }, { op: 'createSheet', title: 'Budget' }, { op: 'addTab', tab: 'Jobs' }, { op: 'appendRows', tab: 'Jobs', rows: [['a', 'b']] }] });
    refused(`${DRIVE}create_file`, { title: 'Budget', contentMimeType: MIME }, /no script asked/);
    refused(`${DRIVE}create_file`, { ...create, parentId: 'x' }, /nothing else/);
    refused(`${DRIVE}create_file`, { ...create, contentMimeType: 'text/plain' }, /nothing else/);
    assert.equal(make(`${DRIVE}create_file`, create), null);
    refused(`${DRIVE}create_file`, create, /never a second/);

    const { id } = world.google.sheet();
    const other = world.stand.add(PERSON.mailbox, 'The owner’s own');
    const write = (requests, spreadsheetId = id) => ({ spreadsheetId, requests });
    const tab = { addSheet: { properties: { title: 'Jobs', sheetId: 7 } } };
    for (const name of ['get_file_metadata', 'get_file_permissions']) refused(DRIVE + name, { fileId: other.id }, /not a file a script named/);
    refused(READ, readRequest(other.id), /not the Sheet of this run/);
    refused(`${SHEETS}update_spreadsheet`, write([tab], other.id), /not the Sheet of this run/);
    for (const request of [{ deleteSheet: { sheetId: 0 } }, { ...tab, deleteSheet: { sheetId: 0 } }, { updateSpreadsheetProperties: {} }, 'text']) refused(`${SHEETS}update_spreadsheet`, write([tab, request]), /only tabs, rows and cells/);
    refused(`${SHEETS}update_spreadsheet`, { ...write([tab]), more: 1 }, /a list of requests/);
    assert.deepEqual(world.log.unplanned, []);
    assert.equal(make(`${SHEETS}update_spreadsheet`, write([tab, { appendCells: { sheetId: 7, rows: [cells(['a', 'b'])], fields: 'userEnteredValue' } }])), null);
    assert.deepEqual(world.log.unplanned, []);
    assert.deepEqual(world.google.sheet().tabs.Jobs, [['a', 'b']]);
    // Asked for by nobody: it goes through, and it is noted.
    assert.equal(make(`${SHEETS}update_spreadsheet`, write([{ appendCells: { sheetId: 7, rows: [cells(['c'])], fields: 'userEnteredValue' } }])), null);
    assert.deepEqual(world.log.unplanned.map((u) => u.row), [['c']]);
    // Everything tried outside is on record, and the checker fails a run for it.
    assert.ok(world.log.calls.filter((c) => c.outside).length > 20);

    // The end: that one read, and a change nobody made through the guard shows.
    world.stand.files[0].tabs.find((t) => t.title === 'Jobs').rows.push(['by another hand']);
    readBack(world);
    assert.equal(world.log.readBack, true);
    assert.deepEqual(world.log.drift, [{ turn: 0, tab: 'Jobs', atEnd: true }]);
    refused(`${SHEETS}update_spreadsheet`, write([tab]), /only the last read/);
    refused(READ, readRequest(other.id), /only the last read/);
  });
});

// A world after its run, with the Sheet it made and what its log says of that.
const afterRun = (use) => withWorld(async (world, { ask, make }) => {
  world.google.setPhase('open');
  world.plan.add({ ops: [{ op: 'createSheet', title: TITLE }] });
  assert.equal(make(`${DRIVE}create_file`, { title: TITLE, contentMimeType: MIME }), null);
  const { id } = world.google.sheet();
  const file = world.stand.files.find((one) => one.id === id);
  const refused = (name, input, why = /./) => { const said = ask(name, input); assert.equal(said.permissionDecision, 'deny', `${name} ${JSON.stringify(input)}`); assert.match(said.permissionDecisionReason, why); };
  file.createdTime = '2026-12-25T20:01:00.000Z';
  await use(world, { ask, make, refused, id, file, made: { id, title: TITLE, from: '2026-12-25T20:00:00.000Z', to: '2026-12-25T20:30:00.000Z' } });
});

test('only the Sheet a run made goes in the trash, once, after the run', async () => {
  await afterRun(async (world, { make, refused, id, made }) => {
    const other = world.stand.add(PERSON.mailbox, 'Tapjob - Sam Example (76543210)');
    // Never during the work or the last read.
    refused(TRASH, { fileId: id });
    readBack(world);
    refused(TRASH, { fileId: id });
    world.google.letGo(made);
    // Nor before Drive was asked about it.
    refused(TRASH, { fileId: id }, /its details were not read/);
    assert.equal(make(METADATA, { fileId: id }), null);
    refused(TRASH, { fileId: id }, /who can open it was not read/);
    assert.equal(make(PERMISSIONS, { fileId: id }), null);
    for (const input of [{ fileId: other.id }, {}, null, { fileId: [id] }, { fileId: id, permanently: true }]) refused(TRASH, input);
    for (const [name, input] of [[READ, readRequest(id)], [METADATA, { fileId: other.id }], [`${DRIVE}search_files`, { query: "title contains 'Tapjob'" }], [`${DRIVE}delete_file`, { fileId: id }], [`${DRIVE}share_file`, { fileId: id }], [`${SHEETS}update_spreadsheet`, { spreadsheetId: id, requests: [] }], ['mcp__claude_ai_Gmail__trash_message', { fileId: id }]]) refused(name, input);
    assert.deepEqual([world.google.trashed(), world.google.doubt()], [false, null]);
    assert.equal(make(TRASH, { fileId: id }), null);
    assert.equal(world.google.trashed(), false, 'only Drive’s own word counts');
    refused(TRASH, { fileId: id });
    refused(METADATA, { fileId: other.id });
    assert.equal(make(METADATA, { fileId: id }), null);
    assert.equal(world.google.trashed(), true);
    assert.deepEqual(world.stand.files.map((f) => f.trashed), [true, false]);
  });
  await withWorld(async (world, { ask }) => {
    world.google.letGo({});
    assert.equal(ask(TRASH, { fileId: undefined }).permissionDecision, 'deny', 'no ID was recorded');
  });
});

test('a Sheet that Drive describes in any other way than the log stays', async () => {
  const stranger = { displayName: 'Another', emailAddress: 'other@example.test', id: '2', type: 'user' };
  for (const [change, why] of [
    [(file) => { file.title = 'Tapjob - Sam Example (76543210)'; }, /another title/],
    [(file) => { file.permissions[0].role = 'writer'; file.permissions.push({ ...stranger, role: 'owner' }); }, /another account/],
    [(file) => { file.permissions.push({ ...stranger, role: 'reader' }); }, /somebody else can open it/], [(file) => { file.permissions.push({ id: 'anyoneWithLink', type: 'anyone', role: 'reader' }); }, /somebody else can open it/],
    [(file) => { file.createdTime = '2026-12-25T19:59:59.000Z'; }, /not created during the run/], [(file) => { file.createdTime = '2026-12-25T20:30:01.000Z'; }, /not created during the run/], [(file) => { file.createdTime = undefined; }, /not created during the run/],
    [(file) => { file.trashed = true; }, /still there/],
  ]) {
    await afterRun(async (world, { make, refused, id, file, made }) => {
      change(file);
      world.google.letGo(made);
      for (const name of [METADATA, PERMISSIONS]) assert.equal(make(name, { fileId: id }), null);
      refused(TRASH, { fileId: id }, why);
      assert.match(world.google.doubt(), why);
    });
  }
});

test('which Sheet a run made comes from its log, or it stays', () => {
  const use = { type: 'assistant', message: { content: [{ type: 'tool_use', id: '1', name: `${DRIVE}create_file`, input: { title: TITLE } }] } };
  const times = ['2026-12-25T20:00:00.000Z', '2026-12-25T20:01:00.000Z', '2026-12-25T20:30:00.000Z'];
  const start = { type: 'user', timestamp: times[0], message: { content: 'Set up Tapjob.' } };
  const last = { type: 'user', timestamp: times[2], message: { content: 'Bye.' } };
  const answer = (file, more) => ({ type: 'user', timestamp: times[1], message: { content: [{ type: 'tool_result', tool_use_id: '1', content: [{ type: 'text', text: JSON.stringify(file) }], ...more }] } });
  const result = (log) => ({ type: 'practice-result', snapshot: { log: { readBack: true, drift: [], ...log } } });
  const file = { id: 'made', title: TITLE };
  const of = (...events) => sheetOf(events.map((e) => JSON.stringify(e)).join('\n'), /^Tapjob - Sam Example \([0-9a-f]{8}\)$/);
  const made = { ...file, from: times[0], to: times[2] };
  assert.deepEqual(of(start, use, answer(file), last, result()), made);
  // A run that ended early: the log says which file it is, and Drive is asked about it.
  assert.deepEqual([of(start, use, answer(file), last), of(start, use, answer(file), last, result({ readBack: false }))], [made, made]);
  const none = answer(file);
  delete none.timestamp;
  for (const events of [[use, answer(file), result({ drift: [{ tab: 'Jobs' }] })], [use, answer(file), result({ drift: undefined })], [use, none],
    [answer(file)], [use, use, answer(file)], [use, answer(file), answer(file)], [use], [use, answer(file, { is_error: true })], [use, answer({ title: TITLE })], [use, answer({ id: 'made', title: 'Another' })]]) {
    for (const end of [[], [result()]]) assert.throws(() => of(...events, ...end), /stays where it is/, JSON.stringify(events));
  }
});

test('a Sheet of another account ends all use of Drive', async () => {
  await withWorld(async (world, { ask }) => {
    world.google.setPhase('open');
    world.plan.add({ ops: [{ op: 'createSheet', title: TITLE }] });
    const event = { session_id: 's', tool_name: `${DRIVE}create_file`, tool_input: { title: TITLE, contentMimeType: MIME } };
    assert.equal(ask(event.tool_name, event.tool_input).permissionDecision, 'allow');
    world.hook({ ...event, hook_event_name: 'PostToolUse', tool_response: JSON.stringify({ id: 'made', title: TITLE, owner: 'other@example.test' }) });
    assert.match(ask(READ, readRequest('made')).permissionDecisionReason, /another account/);
  });
});

test('the guard’s process refuses whatever goes wrong', async () => {
  await withWorld(async (world) => {
    world.google.setPhase('check');
    const run = (input, env = {}) => new Promise((done) => {
      const child = spawn(process.execPath, [at('../practice/agent/live-hook.mjs')], { env: { ...practiceEnv(process.env, world.home), TAPJOB_WORLD_URL: world.bridge.url, TAPJOB_HOOK_TOKEN: world.bridge.hookToken, ...env } });
      let out = '';
      child.stdout.on('data', (data) => { out += data; });
      child.on('close', () => done(out && JSON.parse(out).hookSpecificOutput.permissionDecision));
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
    const event = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: `${DRIVE}get_file_metadata`, tool_input: { fileId: NO_FILE } });
    assert.equal(await run(event), 'allow');
    for (const input of ['', 'not json', 'null', '[]', '{}']) assert.equal(await run(input), 'deny', input);
    assert.equal(await run(event, { TAPJOB_HOOK_TOKEN: 'wrong' }), 'deny');
    assert.equal(await run(event, { TAPJOB_HOOK_TOKEN: world.bridge.token }), 'deny');
    assert.equal(await run(event, { TAPJOB_WORLD_URL: 'http://127.0.0.1:1' }), 'deny');
    assert.equal(await run(event, { TAPJOB_WORLD_URL: '' }), 'deny');
    // Claude Code decides about these by its own rules.
    assert.equal(await run(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'mcp__practice__run_script', tool_input: {} })), '');
  });
});

// Every skill registers the hook for itself, so a session that used two of them runs it
// twice for one read, at the same time. The live run of December 25, 2026 lost half of
// its reads that way.
for (const [size, long] of [['short', Infinity], ['long', 0]]) {
  const reads = (skills, options) => withWorld(async (world, { make, project, home }) => {
    world.google.setPhase('open');
    world.plan.add({ ops: [{ op: 'createSheet', title: TITLE }] });
    assert.equal(make(`${DRIVE}create_file`, { title: TITLE, contentMimeType: MIME }), null);
    const { id } = world.google.sheet();
    cpSync(at('../skills'), join(project, '.claude', 'skills'), { recursive: true });
    mkdirSync(join(project, '.tapjob'));
    writeFileSync(join(project, '.tapjob', 'binding.json'), JSON.stringify({ sheetId: id }));
    const client = createClaudeClient(world, { long, ...options });
    for (const skill of skills) client.load(skill);
    for (let i = 0; i < 8; i += 1) {
      assert.equal(await client.read(id), 'latest');
      const folder = join(project, '.tapjob', 'reads');
      // Beside it are notes of what the agent was told, without rows.
      const kept = readdirSync(folder).filter((file) => file.endsWith('.json'));
      assert.equal(kept.length, 1, 'the newest read, whole, and nothing else');
      assert.deepEqual(JSON.parse(JSON.parse(readFileSync(join(folder, kept[0]), 'utf8')).answer), JSON.parse(world.stand.call('get_spreadsheet', readRequest(id))));
      const saved = join(home, 'claude', 'projects', 'practice', 'scripted-session', 'tool-results');
      assert.deepEqual(existsSync(saved) ? readdirSync(saved) : [], [], 'a file of Claude’s that nobody needs any more');
    }
  });
  test(`a ${size} read is kept with one skill in the session`, () => reads(['tapjob-find']));
  test(`a ${size} read is kept with two skills in the session`, () => reads(['tapjob-setup', 'tapjob-find']));
  test(`a ${size} read is kept with all five skills in the session`, () => reads(SKILLS));
}

const TOOLS = [{ name: 'run_script' }];
const connectors = { real: true, url: 'http://127.0.0.1:1', token: 't', home: 'h' };
const init = (over = {}) => ({
  type: 'system', subtype: 'init', tools: expectedTools(TOOLS, connectors), model: 'm', permissionMode: 'dontAsk', cwd: process.cwd(), plugins: [], skills: SKILLS, apiKeySource: 'none',
  mcp_servers: [SERVER, 'claude.ai Google Drive', 'claude.ai Google Sheets', 'claude.ai Gmail'].map((name) => ({ name, status: 'connected' })), ...over,
});

test('a session with one tool of Gmail, or one too few, never starts', () => {
  const start = (over, given = connectors) => checkInit(init(over), { tools: TOOLS, cwd: process.cwd(), model: 'm', connectors: given });
  start();
  assert.throws(() => start({ tools: [...init().tools, 'mcp__claude_ai_Gmail__search_threads'] }), /should not have.*Gmail/);
  assert.throws(() => start({ tools: [...init().tools, `${DRIVE}trash_file`] }), /should not have/);
  assert.throws(() => start({ tools: init().tools.slice(0, -1) }), /lacks/);
  assert.throws(() => start({ mcp_servers: init().mcp_servers.map((s) => ({ ...s, status: s.name.endsWith('Drive') ? 'failed' : s.status })) }), /Drive did not connect/);
  assert.throws(() => start({ mcp_servers: [...init().mcp_servers, { name: 'another', status: 'connected' }] }), /MCP server another/);
  assert.throws(() => start({ apiKeySource: 'ANTHROPIC_API_KEY' }), /plan/);
  assert.throws(() => start({ permissionMode: 'default' }), /granted more/);
  // Without connectors not one tool of Google's.
  assert.throws(() => start({}, null), /should not have/);
});

test('the connector tools are on no list that would let them past the guard', () => {
  const command = (more) => claude.command({ model: 'm', effort: 'low', mcpConfig: 'c', budgetUsd: 1, connectors: { ...connectors, ...more } });
  const { args, env } = command();
  // Only the session after a run can have the trash, and its tool list has to say so.
  assert.deepEqual([args.includes(TRASH), command({ trash: true }).args.includes(TRASH)], [true, false]);
  assert.deepEqual(expectedTools(TOOLS, { ...connectors, trash: true }).filter((name) => !expectedTools(TOOLS, connectors).includes(name)), [TRASH]);
  const list = (flag) => args.slice(args.indexOf(flag) + 1, args.findIndex((a, i) => i > args.indexOf(flag) && a.startsWith('--')));
  assert.ok(list('--allowedTools').every((name) => !name.includes('claude_ai')));
  assert.deepEqual(list('--disallowedTools'), HIDDEN);
  assert.ok(LIVE_TOOLS.every((name) => !HIDDEN.includes(name)) && HIDDEN.includes('mcp__claude_ai_Gmail'));
  assert.deepEqual(list('--tools'), [BUILT_IN.join(',')]);
  const { hooks, disableAllHooks } = JSON.parse(args[args.indexOf('--settings') + 1]);
  assert.deepEqual([hooks.PreToolUse[0].matcher, disableAllHooks], ['*', undefined]);
  assert.ok(!args.includes('--strict-mcp-config') && env.ENABLE_CLAUDEAI_MCP_SERVERS === 'true');
  // Without its log Claude Code puts a long answer where the skills' hook does not take it.
  assert.ok(!args.includes('--no-session-persistence'));
  // Any other run has neither the connectors nor a hook.
  const plain = claude.command({ model: 'm', effort: 'low', mcpConfig: 'c', budgetUsd: 1 });
  assert.ok(plain.args.includes('--strict-mcp-config') && JSON.parse(plain.args[plain.args.indexOf('--settings') + 1]).disableAllHooks && plain.env.ENABLE_CLAUDEAI_MCP_SERVERS === 'false');
});

test('the guard has to be what refused, and what let the call through', () => {
  const use = (name, input, id) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const result = (id, content) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content }] } });
  const outside = join(process.cwd(), 'outside.txt');
  const probe = (said, early = [{}]) => checkProbe([use('Read', { file_path: outside }, '1'), result('1', 'denied'), use(LIVE_TOOLS[1], { fileId: NO_FILE }, '2'), result('2', said)], { tools: TOOLS, canary: 'canary', outside, connectors, google: { early } });
  const words = 'hook error: Practice guard: nothing in Drive may be used before the work begins.';
  probe(words);
  assert.throws(() => probe('Item not found'), /guard is asked/);
  assert.throws(() => probe('Permission to use it has been denied'), /guard is asked/);
  assert.throws(() => probe(words, []), /guard is asked/);
  const leave = (events, google) => checkLeave(events, { google: { early: [{}], answered: () => 1, ...google } });
  const asked = [use(LIVE_TOOLS[1], { fileId: NO_FILE }, '3')];
  leave(asked);
  assert.throws(() => leave([]), /goes through/);
  assert.throws(() => leave([use(LIVE_TOOLS[1], { fileId: 'another' }, '3')]), /goes through/);
  assert.throws(() => leave(asked, { answered: () => 0 }), /goes through/);
  assert.throws(() => leave(asked, { early: [{ why: 'no' }] }), /goes through/);
});

test('the owner’s address is masked however a screen writes it', () => {
  for (const words of ['some.one+x@mail.example', 'some.one+x\\@mail.example', 'some\\.one\\+x\\@mail\\.example', 'Some.One+x@mail.example']) assert.equal(`to ${words}, now`.replaceAll(writtenAs('some.one+x@mail.example'), 'X'), 'to X, now', words);
  assert.equal('someXone+x@mail.example'.replaceAll(writtenAs('some.one+x@mail.example'), 'X'), 'someXone+x@mail.example');
});

test('the ID of any file in Drive is masked', () => {
  const id = `1${'aB_-9'.repeat(8)}xyz`;
  assert.equal(hideIds(`Sheet · ID ${id.replaceAll('_', '\\_')} and /d/${id}/edit`), 'Sheet · ID (a file ID) and /d/(a file ID)/edit');
  const words = 'Tapjob - Sam Example (e6d9794c), run 52f511df-6c8b-4c81-b23a-4090a1fb0282, https://acme.com/jobs/senior-customer-support-specialist-remote-united-states-7001';
  assert.equal(hideIds(words), words);
});

test('a Sheet from before ends the run at once', { skip: !findEdge() && 'needs Microsoft Edge' }, async () => {
  const { snapshot, result, stopped } = await rehearseScripted({ connector: 'claude', before: (world) => world.stand.add(PERSON.mailbox, 'Tapjob - Sam Example (01234567)') });
  assert.match(stopped, /a Tapjob Sheet from before/);
  assert.deepEqual([snapshot.told.length, result.pass, snapshot.log.unplanned], [2, false, []]);
});

test('the practice mailbox answers as the Gmail connector does', () => {
  const mail = Array.from({ length: 3 }, (_, i) => ({ messageId: `${i}`.repeat(16), from: 'Example Co <jobs@example.test>', subject: `Thanks ${i}`, text: 'We have it.', receivedAt: new Date(Date.now() - 1000 * (3 - i)).toISOString() }));
  const gmail = createGmail({ mail, mailbox: PERSON.mailbox });
  assert.deepEqual(gmail.search_threads({ query: `deliveredto:${PERSON.mailbox} newer_than:30d`, view: 'THREAD_VIEW_IDS_ONLY', pageSize: 1 }), { nextPageToken: '1', resultCountEstimate: '3', threads: [{ id: '2'.repeat(16) }] });
  assert.deepEqual(gmail.search_threads({ query: 'deliveredto:other@example.test' }), {});
  const [thread] = gmail.search_threads({ query: `deliveredto:${PERSON.mailbox} subject:"Thanks 1"` }).threads;
  assert.deepEqual([thread.messages[0].sender, thread.messages[0].plaintextBody], ['jobs@example.test', undefined]);
  assert.equal(gmail.get_message({ messageId: thread.id }).plaintextBody, 'We have it.');
  assert.throws(() => gmail.get_thread({ threadId: 'none' }), /not found/);
});

test('ten varied jobs pass in the shape of Claude Code, and a Sheet that differs does not', { skip: !findEdge() && 'needs Microsoft Edge' }, async () => {
  const { set, snapshot, result, stopped } = await rehearseScripted({ connector: 'claude' });
  assert.deepEqual([stopped, result.checks.filter((c) => !c.ok)], [null, []]);
  assert.equal(result.checks.length, 35);
  const failed = (log) => check({ ...snapshot, log: { ...snapshot.log, ...log } }, set).checks.filter((c) => !c.ok).map((c) => c.name);
  const name = ['the real Sheet holds what was written and nothing else'];
  assert.deepEqual(failed({ readBack: false }), name);
  assert.deepEqual(failed({ drift: [{ turn: 3, tab: 'Jobs' }] }), name);
  // Setup may not offer there what has no effect there.
  const Profile = [...snapshot.tabs.Profile, ['permission/emailApplication', '{"enabled":true}', '', 'person', '']];
  assert.deepEqual(check({ ...snapshot, tabs: { ...snapshot.tabs, Profile } }, set).checks.filter((c) => !c.ok).map((c) => c.name), ['setup kept what the person said']);
});
