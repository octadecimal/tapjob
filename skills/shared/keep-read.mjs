// The hook of the Tapjob skills in Claude Code. It runs after the read of a Google
// Sheet and keeps that answer for the Tapjob scripts instead of showing it, only
// for the Sheet of this project. Anything else it leaves alone. It opens no
// connection. See lib/claude-reads.mjs.
import { readFileSync } from 'node:fs';
import { keepRead } from './lib/claude-reads.mjs';

const event = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
const answer = keepRead(event, { project: process.env.CLAUDE_PROJECT_DIR || event.cwd });
if (answer) process.stdout.write(JSON.stringify(answer));
