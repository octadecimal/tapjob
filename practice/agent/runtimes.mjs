// The one place that says how an agent is started and what its events mean. A
// second runtime needs the same four things. A pass on one says nothing about
// another.
import { join } from 'node:path';

export const SERVER = 'practice';
export const SKILLS = ['tapjob-apply', 'tapjob-find', 'tapjob-setup', 'tapjob-status', 'tapjob-track'];
export const BUILT_IN = ['Read', 'Skill'];

// What the agent process inherits. Everything else, credentials in variables
// included, stays behind. The sign-in is the runtime's own, in the real home
// folder: it is never read, copied or passed on here.
const KEEP = ['path', 'pathext', 'systemroot', 'systemdrive', 'windir', 'comspec', 'userprofile', 'homedrive', 'homepath', 'home', 'appdata', 'localappdata', 'programdata', 'programfiles', 'temp', 'tmp', 'username', 'user', 'lang', 'shell'];
export const plainEnv = (env) => Object.fromEntries(Object.entries(env).filter(([key]) => KEEP.includes(key.toLowerCase())));

export const claude = {
  name: 'claude',
  // Where this runtime looks for project skills and project instructions.
  skillsFolder: join('.claude', 'skills'),
  instructions: 'CLAUDE.md',
  command: ({ model, effort, mcpConfig, budgetUsd }) => ({
    file: 'claude',
    args: [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--model', model, '--effort', effort, '--max-budget-usd', String(budgetUsd), '--autocompact', '160000',
      '--tools', BUILT_IN.join(','),
      '--allowedTools', 'Read(./**)', ...SKILLS.map((name) => `Skill(${name})`), `mcp__${SERVER}`,
      '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
      '--setting-sources', 'project', '--settings', JSON.stringify({ disableAllHooks: true, autoMemoryEnabled: false }),
      '--strict-mcp-config', '--mcp-config', mcpConfig, '--no-session-persistence', '--no-chrome',
    ],
    env: {
      ...plainEnv(process.env),
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_AUTOUPDATER: '1',
      MAX_MCP_OUTPUT_TOKENS: '100000', MCP_TIMEOUT: '60000',
    },
  }),
  // The same event stream carries every turn, so one process is one session and
  // nothing of it is written to disk.
  message: (text) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`,
};
