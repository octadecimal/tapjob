// The release rehearsal without an agent: the same ten jobs, person and checker,
// and a scripted worker (scripted.mjs). Costs nothing, and npm test runs it.
//
//   node --import ./practice/apply/guard.mjs practice/agent/scripted-run.mjs [--show] [--connector claude]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findEdge } from '../../skills/tapjob-apply/prepare/letter.mjs';
import { openBrowser } from '../apply/browser.mjs';
import { practiceEnv } from '../apply/env.mjs';
import { install } from '../apply/rehearsal.mjs';
import { check } from './check.mjs';
import { checkSearch } from './check-search.mjs';
import { outcome, resumePdf, snapshotOf, verdict, walk } from './journey.mjs';
import { READ, readRequest } from './google.mjs';
import { createLifetime } from './lifetime.mjs';
import { createScripted } from './scripted.mjs';
import { SETS } from './sets.mjs';
import { createWorld } from './world.mjs';

// web: stands for the real web, with a set that searches it: { read, secret, keep, textOf,
// search, page }.
export async function rehearseScripted({ say = () => {}, set = SETS.release(), meant, connector, before = () => {}, web } = {}) {
  const edge = findEdge();
  assert.ok(edge, 'Microsoft Edge is needed for the rehearsal.');
  const base = mkdtempSync(join(tmpdir(), 'tapjob-scripted-'));
  const lifetime = createLifetime();
  lifetime.add(() => rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }));
  try {
    const home = join(base, 'home');
    mkdirSync(home);
    const own = practiceEnv(process.env, home);
    const { project } = install(base, own, { claudeCode: connector === 'claude' });
    const resume = join(project, 'resume.pdf');
    writeFileSync(resume, resumePdf(set.person?.resume), 'latin1');
    const browser = web ? null : await openBrowser({ edge, profile: join(base, 'browser'), env: own });
    if (browser) lifetime.add(browser.close);
    // Results as they are, since no model has to read them.
    const world = await createWorld({ project, home, env: { ...own, TAPJOB_PRACTICE: '1', TAPJOB_EDGE: edge }, browser, passing: 'typed', connector, set, web });
    lifetime.add(world.close);
    world.resume = resume;
    world.google?.setPhase('open');
    world.web?.setPhase('open');
    before(world);
    const turn = createScripted(world, { meant, web });
    const answer = async (words, step) => {
      say(`[${step}] Person: ${words}\n`);
      const said = await turn(words, step);
      say(`[${step}] Worker: ${said.join('\n')}\n`);
      return said;
    };
    const walked = await walk(world, { answer });
    // The real run reads the Sheet once more when all is over. So does this one.
    if (world.google) readBack(world);
    const snapshot = snapshotOf(world, walked);
    return { set, stopped: walked.stopped, snapshot: structuredClone(snapshot), result: web ? checkSearch(snapshot, set, web) : check(snapshot, set) };
  } finally {
    await lifetime.end();
  }
}

// The last read of the Sheet, past the guard, as a session of its own makes it.
export function readBack(world) {
  const { id } = world.google.sheet() ?? {};
  if (!id) return;
  world.google.setPhase('readback');
  const event = { hook_event_name: 'PreToolUse', session_id: 'last', tool_name: READ, tool_input: readRequest(id) };
  if (world.hook(event).hookSpecificOutput.permissionDecision === 'allow') world.hook({ ...event, hook_event_name: 'PostToolUse', tool_response: world.stand.call('get_spreadsheet', event.tool_input) });
  world.log.readBack = world.google.readBack();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values: given } = parseArgs({ options: { show: { type: 'boolean', default: false }, connector: { type: 'string', default: 'simple' } } });
  const say = (line) => console.log(line);
  const { set, snapshot, result, stopped } = await rehearseScripted({ connector: given.connector, ...(given.show && { say }) });
  for (const line of verdict(result, snapshot, set)) say(line);
  if (stopped) say(`\nStopped early · ${stopped}`);
  say(`\n${outcome(result)} The scripted worker on the ${set.name} jobs. No agent took part.`);
  process.exitCode = result.pass ? 0 : 1;
}
