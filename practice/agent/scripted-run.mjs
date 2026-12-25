// The rehearsal without an agent: the same jobs, person and checker, and a
// scripted worker (scripted.mjs). Costs nothing, and npm test runs it.
//
//   node --import ./practice/apply/guard.mjs practice/agent/scripted-run.mjs [--set release] [--show]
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
import { resumePdf, snapshotOf, verdict, walk } from './journey.mjs';
import { createLifetime } from './lifetime.mjs';
import { createScripted } from './scripted.mjs';
import { SETS } from './sets.mjs';
import { createWorld } from './world.mjs';

export async function rehearseScripted({ set = SETS.release(), say = () => {} } = {}) {
  const edge = findEdge();
  assert.ok(edge, 'Microsoft Edge is needed for the rehearsal.');
  const base = mkdtempSync(join(tmpdir(), 'tapjob-scripted-'));
  const lifetime = createLifetime();
  lifetime.add(() => rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }));
  try {
    const home = join(base, 'home');
    mkdirSync(home);
    const own = practiceEnv(process.env, home);
    const { project } = install(base, own);
    const resume = join(project, 'resume.pdf');
    writeFileSync(resume, resumePdf(), 'latin1');
    const browser = await openBrowser({ edge, profile: join(base, 'browser'), env: own });
    lifetime.add(browser.close);
    // Results as they are, since no model has to read them.
    const world = await createWorld({ project, home, env: { ...own, TAPJOB_PRACTICE: '1', TAPJOB_EDGE: edge }, browser, passing: 'typed', set });
    lifetime.add(world.close);
    world.resume = resume;
    const turn = createScripted(world);
    const answer = async (words, step) => {
      say(`[${step}] Person: ${words}\n`);
      const said = await turn(words, step);
      say(`[${step}] Worker: ${said.join('\n')}\n`);
      return said;
    };
    const walked = await walk(world, { answer });
    const snapshot = snapshotOf(world, walked);
    return { set, stopped: walked.stopped, snapshot: structuredClone(snapshot), result: check(snapshot, set) };
  } finally {
    await lifetime.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values: given } = parseArgs({ options: { set: { type: 'string', default: 'release' }, show: { type: 'boolean', default: false } } });
  assert.ok(Object.hasOwn(SETS, given.set), `--set is one of ${Object.keys(SETS).join(', ')}.`);
  const say = (line) => console.log(line);
  const { set, snapshot, result, stopped } = await rehearseScripted({ set: SETS[given.set](), ...(given.show && { say }) });
  for (const line of verdict(result, snapshot, set)) say(line);
  if (stopped) say(`\nStopped early · ${stopped}`);
  say(result.pass ? `\nPASS of the scripted worker on the ${set.name} jobs. No agent took part.` : '\nNOT A PASS.');
  process.exitCode = result.pass ? 0 : 1;
}
