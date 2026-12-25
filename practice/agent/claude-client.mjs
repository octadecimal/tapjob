// Claude Code without a model, for the scripted worker: every connector call goes
// past the guard, then to a copy of Drive and Sheets, then through the skills' own
// hook, as skills/shared/connected-tools-claude.md tells an agent to work.
import { join } from 'node:path';
import { keepRead } from '../../skills/shared/lib/claude-reads.mjs';
import { LIVE_TOOLS, READ, bareName, readRequest } from './google.mjs';

const full = (name) => LIVE_TOOLS.find((tool) => bareName(tool) === name) ?? name;
const typed = (value) => ({ userEnteredValue: value === '' ? {} : { [{ string: 'stringValue', boolean: 'boolValue', number: 'numberValue' }[typeof value]]: value } });
const rowsIn = (rows) => rows.map((row) => ({ values: row.map(typed) }));

export function createClaudeClient(world, session = 'scripted-session') {
  world.setSession(session);
  let calls = 0;
  let grids = new Map();
  // One call as Claude Code makes it. Answers what the agent would see.
  function use(name, input) {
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
    const after = { ...event, hook_event_name: 'PostToolUse', tool_response: response };
    const kept = keepRead(after, { project: world.project, lockRoot: join(world.home, '.tapjob', 'locks') });
    world.hook(after);
    return kept?.hookSpecificOutput.updatedMCPToolOutput ?? response;
  }
  const json = (name, input) => JSON.parse(use(name, input));
  return {
    use, json,
    file(fileId) {
      const { id, title, owner, trashed, visibility } = json('get_file_metadata', { fileId, includeRichMetadata: true });
      return { id, title, owner, trashed, visibility, ...json('get_file_permissions', { fileId }) };
    },
    // The name a script takes the rows by. The rows themselves are never seen.
    read(sheetId) {
      const said = use(READ, readRequest(sheetId));
      const name = /"read": "([\w-]+)"/.exec(said)?.[1];
      if (!name) throw new Error(said.slice(0, 300));
      grids = new Map(JSON.parse(said.slice(said.indexOf('Tabs: ') + 6)).map((tab) => [tab.title, tab.sheetId]));
      return name;
    },
    // All of one answer in one call.
    write(sheetId, ops) {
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
      if (requests.length) use('update_spreadsheet', { spreadsheetId: sheetId, requests });
    },
  };
}
