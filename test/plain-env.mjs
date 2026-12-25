// Scripts that these tests start act as in Codex, also when the tests are run from
// Claude Code. What differs there is in claude.test.mjs.
delete process.env.CLAUDECODE;
delete process.env.CLAUDE_CODE_SESSION_ID;
