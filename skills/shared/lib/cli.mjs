// Runs one step from JSON on standard input and prints JSON. Exit code 0 means
// the step succeeded, 2 that it was refused. The clock is always this machine's.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { problem } from './context.mjs';

function answer(steps, decorate) {
  const env = { now: new Date().toISOString() };
  const refuse = (reason) => ({ ok: false, reason });
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return refuse('The input is not JSON.');
  }
  if (!Object.hasOwn(steps, input?.step)) return refuse(`Unknown step. Use one of: ${Object.keys(steps).join(', ')}.`);
  let result;
  try {
    result = steps[input.step](input, env);
  } catch (error) {
    // The message is left out: it may hold private text.
    result = refuse(`The step stopped (${error.code ?? error.name}). Do not act. Check the result of any open attempt first.`);
  }
  // Also when what is missing is an input of the step's own.
  if (result.missing) result = problem(input) ?? result;
  return decorate(input.step, result, env, input);
}

export function runCli(url, steps, decorate = (step, result) => result) {
  if (!process.argv[1] || realpathSync(process.argv[1]) !== fileURLToPath(url)) return;
  const result = answer(steps, decorate);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.ok ? 0 : 2;
}
