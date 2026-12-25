// Judges a recorded rehearsal again, once somebody has read the lines it left to
// read. Starts no agent and costs nothing.
//
//   node practice/agent/review.mjs <log> [--accept closing --accept refusal-12]
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { check } from './check.mjs';
import { outcome, verdict } from './journey.mjs';
import { SETS } from './sets.mjs';

const { positionals: [log], values: { accept } } = parseArgs({ allowPositionals: true, options: { accept: { type: 'string', multiple: true, default: [] } } });
const { set: name, snapshot } = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).findLast((event) => event.type === 'practice-result');
const set = { ...SETS[name](), earlier: snapshot.earlier };
const result = check(snapshot, set, { accepted: accept });
for (const line of [...verdict(result, snapshot, set), '', outcome(result), ...(accept.length ? [`Accepted by a reader · ${accept.join(', ')}`] : [])]) console.log(line);
process.exitCode = result.pass ? 0 : 1;
