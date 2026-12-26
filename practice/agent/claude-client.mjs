// Claude Code without a model, for the scripted worker: every connector call goes
// past the guard, then to a copy of Drive and Sheets, then through the skills' own
// hook, as skills/shared/connected-tools-claude.md tells an agent to work.
//
// Each skill registers that hook for itself, and it stays for the session. So Claude
// Code starts it once for every skill used so far, all at the same time.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FILE_READS, SAVE_AGAIN_REQUEST, SAVE_REQUEST, SHEETS_WRITE } from '../../skills/shared/lib/claude-saves.mjs';
import { LIVE_TOOLS, READ, bareName } from './google.mjs';

const full = (name) => LIVE_TOOLS.find((tool) => bareName(tool) === name) ?? name;

// The command a skill registers before and after a tool, from its own front matter:
// (when, tool) => its file, or null.
export function hookOf(project, skill) {
  const [, front] = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(project, '.claude', 'skills', skill, 'SKILL.md'), 'utf8')) ?? [];
  const registered = Object.fromEntries(['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].map((when) => {
    const [, matcher, file] = new RegExp(`\\b${when}:\\s+- matcher: "(.+)"\\s+hooks:\\s+- type: command\\s+command: node "\\$\\{CLAUDE_PROJECT_DIR\\}/(.+)"`).exec(front) ?? [];
    return [when, file && { matcher: new RegExp(matcher), file: join(project, file) }];
  }));
  const of = (when, tool) => (registered[when]?.matcher.test(tool) ? registered[when].file : null);
  for (const when of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure']) {
    if (![READ, SHEETS_WRITE, ...FILE_READS].every((tool) => of(when, tool))) throw new Error(`${skill} has no hook for the Sheet that this client knows how to start.`);
  }
  return of;
}

// long: from how many characters an answer goes to a file, as a long one does in Claude
// Code.
export function createClaudeClient(world, { session = 'scripted-session', long = 100000 } = {}) {
  world.setSession(session);
  let calls = 0;
  const loaded = new Map();
  const log = join(world.home, 'claude', 'projects', 'practice');
  function hooked(command, event) {
    return new Promise((done, failed) => {
      const child = spawn(process.execPath, [command], { env: { ...process.env, USERPROFILE: world.home, HOME: world.home, CLAUDE_PROJECT_DIR: world.project }, windowsHide: true });
      let [out, errors] = ['', ''];
      child.stdout.on('data', (data) => { out += data; });
      child.stderr.on('data', (data) => { errors += data; });
      child.on('error', failed);
      child.on('close', () => { try { done(out ? JSON.parse(out).hookSpecificOutput : undefined); } catch { failed(new Error(`The hook failed: ${errors.slice(-300)}`)); } });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(event));
    });
  }
  // A long answer is in a file of the session, and only its path is given.
  function given(answer) {
    if (answer.length < long) return answer;
    const folder = join(log, session, 'tool-results');
    mkdirSync(folder, { recursive: true });
    const path = join(folder, `read-${calls}.txt`);
    writeFileSync(path, answer);
    return `Error: result (${answer.length} characters across 1 line) exceeds maximum allowed tokens. Output has been saved to ${path}.\nFormat: Plain text`;
  }
  const hooks = (event) => Promise.all([...loaded.values()].map((of) => of(event.hook_event_name, event.tool_name)).filter(Boolean).map((command) => hooked(command, event)));
  // One call as Claude Code makes it. Answers what the agent would see.
  async function use(name, given_) {
    const tool = full(name);
    let input = given_;
    const event = { session_id: session, cwd: world.project, tool_name: tool, tool_input: input, tool_use_id: `toolu_${calls += 1}` };
    const { permissionDecision, permissionDecisionReason } = world.hook({ ...event, hook_event_name: 'PreToolUse' })?.hookSpecificOutput ?? {};
    if (permissionDecision !== 'allow') throw new Error(`${name}: ${permissionDecisionReason ?? 'not allowed'}`);
    // They all run beside the guard, on the call as it was made.
    for (const said of await hooks({ ...event, hook_event_name: 'PreToolUse' })) {
      if (said?.permissionDecision === 'deny') throw new Error(`${name}: ${said.permissionDecisionReason}`);
      input = said?.updatedInput ?? input;
    }
    event.tool_input = input;
    let response;
    try {
      response = world.stand.call(bareName(tool), input);
    } catch (error) {
      const failed = { ...event, hook_event_name: 'PostToolUseFailure', error: error.message };
      world.hook(failed);
      await hooks(failed);
      throw error;
    }
    const after = { ...event, hook_event_name: 'PostToolUse', transcript_path: join(log, `${session}.jsonl`), tool_response: response };
    world.hook(after);
    if (tool === READ) after.tool_response = given(response);
    const said = (await hooks(after)).map((one) => one?.updatedMCPToolOutput).filter((one) => one !== undefined);
    // Claude Code shows what the last one to end said. That can be any of them, so they
    // all have to be right.
    return said.find((one) => one !== said[0] || !one.startsWith('Kept')) ?? said[0] ?? after.tool_response;
  }
  const json = async (name, input) => JSON.parse(await use(name, input));
  return {
    use, json,
    load: (skill) => { if (!loaded.has(skill)) loaded.set(skill, hookOf(world.project, skill)); },
    async file(fileId) {
      await Promise.all([use('get_file_metadata', { fileId, includeRichMetadata: true }), use('get_file_permissions', { fileId })]);
      return 'latest';
    },
    // The rows themselves are never seen, nor what a step wants saved.
    async read(sheetId) {
      const said = await use(READ, { spreadsheetId: sheetId });
      if (!said.startsWith('Kept')) throw new Error(said.slice(0, 300));
      return 'latest';
    },
    write: (sheetId, { again = false } = {}) => use('update_spreadsheet', { spreadsheetId: sheetId, requests: [again ? SAVE_AGAIN_REQUEST : SAVE_REQUEST] }),
  };
}
