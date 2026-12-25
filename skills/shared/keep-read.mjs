// The hook of the Tapjob skills in Claude Code. It runs after the read of a Google
// Sheet and keeps that answer for the Tapjob scripts instead of showing it, only
// for the Sheet of this project. Anything else it leaves alone. It opens no
// connection. See lib/claude-reads.mjs. It runs only for that one tool, so whatever
// it cannot make sense of may hold rows and is not shown.
import { readFileSync } from 'node:fs';
import { keepRead, withheld } from './lib/claude-reads.mjs';
import { isObject } from './lib/values.mjs';

let answer;
try {
  const event = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  answer = isObject(event) ? keepRead(event, { project: process.env.CLAUDE_PROJECT_DIR || event.cwd }) : withheld('Claude Code did not say what was read.');
} catch (error) {
  answer = withheld(`the hook failed (${error.code ?? error.name}).`);
}
if (answer) process.stdout.write(JSON.stringify(answer));
