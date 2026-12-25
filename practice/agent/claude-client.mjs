// Claude Code without a model, for the scripted worker: every connector call goes
// past the guard, then to a copy of Drive and Sheets, then through the skills' own
// hook, as skills/shared/connected-tools-claude.md tells an agent to work.
//
// Each skill registers that hook for itself, and it stays for the session. So Claude
// Code starts it once for every skill used so far, all at the same time.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIVE_TOOLS, READ, bareName, readRequest } from './google.mjs';

const full = (name) => LIVE_TOOLS.find((tool) => bareName(tool) === name) ?? name;
const typed = (value) => ({ userEnteredValue: value === '' ? {} : { [{ string: 'stringValue', boolean: 'boolValue', number: 'numberValue' }[typeof value]]: value } });
const rowsIn = (rows) => rows.map((row) => ({ values: row.map(typed) }));

// The command a skill registers for the read of a Sheet, from its own front matter.
export function hookOf(project, skill) {
  const [, front] = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(project, '.claude', 'skills', skill, 'SKILL.md'), 'utf8')) ?? [];
  const [, matcher] = /PostToolUse:\s+- matcher: "(.+)"/.exec(front) ?? [];
  const [, file] = /command: node "\$\{CLAUDE_PROJECT_DIR\}\/(.+)"\s*$/m.exec(front) ?? [];
  if (!file || !new RegExp(matcher).test(READ)) throw new Error(`${skill} has no hook for the read of a Sheet that this client knows how to start.`);
  return join(project, file);
}

// long: from how many characters an answer goes to a file, as a long one does in Claude
// Code. hooks: how many run at once at most.
export function createClaudeClient(world, { session = 'scripted-session', long = 100000, hooks = Infinity } = {}) {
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
      child.on('close', () => { try { done(out ? JSON.parse(out).hookSpecificOutput?.updatedMCPToolOutput : undefined); } catch { failed(new Error(`The hook failed: ${errors.slice(-300)}`)); } });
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
  let grids = new Map();
  // One call as Claude Code makes it. Answers what the agent would see.
  async function use(name, input) {
    const tool = full(name);
    const event = { session_id: session, cwd: world.project, tool_name: tool, tool_input: input, tool_use_id: `toolu_${calls += 1}` };
    const { permissionDecision, permissionDecisionReason } = world.hook({ ...event, hook_event_name: 'PreToolUse' })?.hookSpecificOutput ?? {};
    if (permissionDecision !== 'allow') throw new Error(`${name}: ${permissionDecisionReason ?? 'not allowed'}`);
    let response;
    try {
      response = world.stand.call(bareName(tool), input);
    } catch (error) {
      world.hook({ ...event, hook_event_name: 'PostToolUseFailure', error: error.message });
      throw error;
    }
    const after = { ...event, hook_event_name: 'PostToolUse', transcript_path: join(log, `${session}.jsonl`), tool_response: response };
    world.hook(after);
    if (tool !== READ) return response;
    after.tool_response = given(response);
    const said = (await Promise.all([...loaded.values()].slice(0, hooks).map((command) => hooked(command, after)))).filter((one) => one !== undefined);
    // Which of them Claude Code shows is not known, so they all have to be right.
    return said.find((one) => one !== said[0] || !one.startsWith('Kept')) ?? said[0] ?? after.tool_response;
  }
  const json = async (name, input) => JSON.parse(await use(name, input));
  return {
    use, json,
    load: (skill) => { if (!loaded.has(skill)) loaded.set(skill, hookOf(world.project, skill)); },
    async file(fileId) {
      const { id, title, owner, trashed, visibility } = await json('get_file_metadata', { fileId, includeRichMetadata: true });
      return { id, title, owner, trashed, visibility, ...await json('get_file_permissions', { fileId }) };
    },
    // The name a script takes the rows by. The rows themselves are never seen.
    async read(sheetId) {
      const said = await use(READ, readRequest(sheetId));
      const name = /"read": "([\w-]+)"/.exec(said)?.[1];
      if (!name) throw new Error(said.slice(0, 300));
      grids = new Map(JSON.parse(said.slice(said.indexOf('Tabs: ') + 6)).map((tab) => [tab.title, tab.sheetId]));
      return name;
    },
    // All of one answer in one call.
    async write(sheetId, ops) {
      const set = (tab, rowIndex, columnIndex, rows) => ({ updateCells: { start: { sheetId: grids.get(tab), rowIndex, columnIndex }, rows: rowsIn(rows), fields: 'userEnteredValue' } });
      const requests = ops.flatMap((op) => {
        if (op.op === 'addTab') {
          grids.set(op.tab, 7001 + grids.size);
          return [{ addSheet: { properties: { title: op.tab, sheetId: grids.get(op.tab) } } }];
        }
        if (op.op === 'writeHeader') return [set(op.tab, 0, 0, [op.header])];
        if (op.op === 'appendRows') return op.rows.length ? [{ appendCells: { sheetId: grids.get(op.tab), rows: rowsIn(op.rows), fields: 'userEnteredValue' } }] : [];
        return op.cells.map((c) => set(c.tab, c.row - 1, c.column, [[c.value]]));
      });
      if (requests.length) await use('update_spreadsheet', { spreadsheetId: sheetId, requests });
    },
  };
}
