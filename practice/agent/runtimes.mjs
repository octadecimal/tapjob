// The one place that says how an agent is started and what its events mean. A
// second runtime needs the same four things. A pass on one says nothing about
// another.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { plainEnv } from '../apply/env.mjs';
import { HIDDEN, TRASH } from './google.mjs';
import { WEB_TOOLS } from './web.mjs';

export const SERVER = 'practice';
export const SKILLS = ['tapjob-apply', 'tapjob-find', 'tapjob-setup', 'tapjob-status', 'tapjob-track'];
export const BUILT_IN = ['Read', 'Skill'];

const own = (name) => new URL(name, import.meta.url);
const GUARD_HOOK = { type: 'command', command: `node "${fileURLToPath(own('live-hook.mjs')).replaceAll('\\', '/')}"`, timeout: 180 };
// With Claude's connectors: the guard before and after every tool, and what its hooks
// need. The connector tools are on no list of allowed ones, so that only a yes from the
// guard lets one through. Without --strict-mcp-config, because that leaves them out.
// Their answers keep Claude Code's own limit, above which it puts one in a file: the
// owner has it too. The practice tools ask for more room themselves (stub-server.mjs).
// And Claude Code keeps its log of the session. Without one it puts that file in the
// folder of another session, where the skills' hook rightly does not take it.
// trash: for the session after a run that puts its Sheet away. web: Claude Code's own two
// tools for the web, which like the connectors need a yes from the guard. skills: only
// these may be used.
const withConnectors = ({ real, url, token, home, trash = false }) => ({
  hooks: Object.fromEntries(['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].map((when) => [when, [{ matcher: when === 'PreToolUse' ? '*' : '^(mcp__claude_ai_.*|WebSearch|WebFetch)$', hooks: [GUARD_HOOK] }]])),
  args: ['--disallowedTools', ...HIDDEN.filter((name) => !trash || name !== TRASH), ...(real ? [] : ['--strict-mcp-config'])],
  env: {
    ENABLE_CLAUDEAI_MCP_SERVERS: String(real), ENABLE_TOOL_SEARCH: 'false', MCP_CONNECTION_NONBLOCKING: 'false',
    TAPJOB_WORLD_URL: url, TAPJOB_HOOK_TOKEN: token, TAPJOB_HOOK_HOME: home, NODE_OPTIONS: `--import ${own('hook-home.mjs').href}`,
  },
});

export const claude = {
  name: 'claude',
  // Where this runtime looks for project skills and project instructions.
  skillsFolder: join('.claude', 'skills'),
  instructions: 'CLAUDE.md',
  // connectors: { real, url, token, home, web, skills }, in a run with Claude's own Drive and Sheets.
  command: ({ model, effort, mcpConfig, budgetUsd, connectors }) => {
    const more = connectors ? withConnectors(connectors) : { hooks: undefined, args: ['--strict-mcp-config', '--no-session-persistence'], env: { MAX_MCP_OUTPUT_TOKENS: '100000' } };
    return {
    file: 'claude',
    args: [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--model', model, '--effort', effort, '--max-budget-usd', String(budgetUsd), '--autocompact', '160000',
      '--tools', [...BUILT_IN, ...(connectors?.web ? WEB_TOOLS : [])].join(','),
      '--allowedTools', 'Read(./**)', ...(connectors?.skills ?? SKILLS).map((name) => `Skill(${name})`), `mcp__${SERVER}`,
      '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
      '--setting-sources', 'project', '--settings', JSON.stringify({ ...(connectors ? { hooks: more.hooks } : { disableAllHooks: true }), autoMemoryEnabled: false }),
      ...more.args, '--mcp-config', mcpConfig, '--no-chrome',
    ],
    // The sign-in is the runtime's own, in the real home folder: it is never
    // read, copied or passed on here.
    env: {
      ...plainEnv(process.env),
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_AUTOUPDATER: '1',
      MCP_TIMEOUT: '60000', ...more.env,
    },
    };
  },
  // Why an event says that this run is no longer covered by the plan the owner
  // signed in with, or null.
  paidFor: (event) => {
    if (event.type === 'system' && event.subtype === 'init' && ![undefined, 'none'].includes(event.apiKeySource)) return 'This agent does not use the plan of the sign-in.';
    if (event.type !== 'rate_limit_event') return null;
    if (event.rate_limit_info?.isUsingOverage === true) return 'The plan’s included allowance ran out, and this would be paid for.';
    return event.rate_limit_info?.status === 'rejected' ? 'The plan’s included allowance ran out.' : null;
  },
  // The same event stream carries every turn, so one process is one session.
  message: (text) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`,
};
