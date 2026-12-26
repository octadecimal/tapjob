// Runs one step from JSON on standard input and prints JSON. Exit code 0 means
// the step succeeded, 2 that it was refused. The clock is always this machine's.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { alsoFile, claudeSession, forClaude, takeRead } from './claude-reads.mjs';
import { keepSave } from './claude-saves.mjs';
import { forget, needsFull, problem } from './context.mjs';
import { forgetSearch } from './late-mail.mjs';
import { isObject } from './values.mjs';

// Steps that only look at the Sheet.
const LOOKS = ['report', 'searches'];

function answer(steps, decorate) {
  const env = { now: new Date().toISOString(), session: claudeSession() };
  const refuse = (reason) => ({ ok: false, reason });
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    takeRead(null, env);
    return refuse('The input is not JSON.');
  }
  const [, , named] = process.argv;
  const twice = Boolean(named && input?.step) && input.step !== named;
  if (named && !twice && isObject(input)) input.step = named;
  if (twice || !Object.hasOwn(steps, input?.step)) {
    // No SAVE behind it sends what an earlier step left.
    takeRead({ root: input?.root }, env);
    return refuse(twice ? `The step is named twice: \`${named}\` as an argument and another in \`step\`. Name one.`
      : `Unknown step. Give it as \`step\` in the input. Use one of: ${Object.keys(steps).join(', ')}.`);
  }
  // A run that ends itself without the Sheet waits for no read, nor for its last save.
  if (input.step === 'stopped' && input.unread === true) delete input.read;
  // In Claude Code calls may stand behind this one, so any refusal there makes the next
  // step look at the file again, which stops them.
  const between = Boolean(env.session) && !needsFull(input, env);
  const refused = (result) => {
    if (!env.session || result.ok) return result;
    forget({ root: input.root, runId: input.runId }, env, { mailbox: !result.missing });
    return between ? alsoFile(result) : result;
  };
  // A look at the mail that is refused its rows has begun all the same.
  if (input.step === 'reconcile') forgetSearch(input, env);
  const taken = takeRead(input, env, { look: LOOKS.includes(input.step) });
  if (taken.refusal) return decorate(input.step, refused(taken.refusal), env, input);
  input = taken.input;
  let result;
  try {
    result = steps[input.step](input, env);
  } catch (error) {
    // The message is left out: it may hold private text.
    result = refuse(`The step stopped (${error.code ?? error.name}). Do not act. Check the result of any open attempt first.`);
  }
  // Also when what is missing is an input of the step's own.
  if (result.missing) result = problem(input) ?? result;
  if (!result.ok && !result.missing) forget(input, env);
  if (env.session) result = refused(forClaude(result, input));
  return saved(decorate(input.step, result, env, input), { ...env, project: input.root, step: input.step, taken: taken.taken });
}

// In Claude Code the hook writes it: see claude-saves.mjs.
function saved({ appends = [], updates = [], ...result }, given) {
  if (!given.session || !given.taken) return { ...result, ...(appends.length && { appends }), ...(updates.length && { updates }) };
  return keepSave(result, { appends: appends.map(({ record, ...append }) => append), updates }, given);
}

export function runCli(url, steps, decorate = (step, result) => result) {
  if (!process.argv[1] || realpathSync(process.argv[1]) !== fileURLToPath(url)) return;
  const result = answer(steps, decorate);
  // Only what is to be saved, and without the spaces: whoever reads it pays for both.
  if (result.appends) result.appends = result.appends.map(({ record, ...append }) => append);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.ok ? 0 : 2;
}
