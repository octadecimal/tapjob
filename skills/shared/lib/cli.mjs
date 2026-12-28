// Runs one step from JSON on standard input and prints JSON. Exit code 0 means
// the step succeeded, 2 that it was refused. The clock is always this machine's.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { alsoFile, claudeSession, forClaude, takeRead } from './claude-reads.mjs';
import { keepSave, retirePendingSave } from './claude-saves.mjs';
import { copyFolderFault, forget, misused, needsFull, problem, readBinding, refuse } from './context.mjs';
import { forgetSearch } from './late-mail.mjs';
import { isLockBlock, lockErrorReason, resolveLockRoot } from './local-lock.mjs';
import { isObject } from './values.mjs';

// Steps that only look at the Sheet.
const LOOKS = ['report', 'searches'];

function answer(steps, decorate) {
  const env = { now: new Date().toISOString(), session: claudeSession() };
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    const copyFault = copyFolderFault(null);
    if (copyFault) return decorate(undefined, refuse(copyFault), env, {});
    retirePendingSave(undefined, env.session);
    return misused('The input is not JSON.');
  }
  const [, , named] = process.argv;
  const twice = Boolean(named && input?.step) && input.step !== named;
  if (named && !twice && isObject(input)) input.step = named;
  const copyFault = copyFolderFault(input);
  if (copyFault) return decorate(input?.step, refuse(copyFault), env, isObject(input) ? input : {});
  const resolved = resolveLockRoot(input?.root);
  retirePendingSave(resolved.project, env.session);
  if (resolved.ok) env.lockRoot = resolved.lockRoot;
  if (twice || !Object.hasOwn(steps, input?.step)) {
    return misused(twice ? `The step is named twice: \`${named}\` as an argument and another in \`step\`. Name one.`
      : `Unknown step. Give it as \`step\` in the input. Use one of: ${Object.keys(steps).join(', ')}.`);
  }
  if (isLockBlock(resolved)) return decorate(input.step, refuse(resolved.reason), env, input);
  if (!resolved.ok && typeof input?.root === 'string' && input.root.trim()) {
    if (resolved.code === 'NO_ROOT') return decorate(input.step, refuse(resolved.reason), env, input);
    const bound = readBinding(input.root);
    return decorate(input.step, bound.ok ? refuse(resolved.reason) : bound, env, input);
  }
  // A run that ends itself without the Sheet waits for no read, nor for its last save.
  if (input.step === 'stopped' && input.unread === true) delete input.read;
  // In Claude Code calls may stand behind this one, so any refusal there makes the next
  // step look at the file again, which stops them.
  const between = resolved.ok && Boolean(env.session) && !needsFull(input, env);
  const refused = (result) => {
    if (!env.session || result.ok) return result;
    if (resolved.ok) forget({ root: input.root, runId: input.runId }, env, { mailbox: !result.missing });
    return between ? alsoFile(result) : result;
  };
  // A look at the mail that is refused its rows has begun all the same.
  if (resolved.ok && input.step === 'reconcile') forgetSearch(input, env);
  const taken = resolved.ok ? takeRead(input, env, { project: resolved.project, look: LOOKS.includes(input.step) }) : { input };
  if (taken.refusal) return decorate(input.step, refused(taken.refusal), env, input);
  input = taken.input;
  let result;
  try {
    result = steps[input.step](input, env);
  } catch (error) {
    // The message is left out: it may hold private text.
    result = refuse(lockErrorReason(error) ?? `The step stopped (${error.code ?? error.name}). Do not act. Check the result of any open attempt first.`);
  }
  // Also when what is missing is an input of the step's own.
  if (result.missing) result = problem(input) ?? result;
  if (resolved.ok && !result.ok && !result.missing) forget(input, env);
  if (env.session) result = refused(forClaude(result, input));
  return saved(decorate(input.step, result, env, input), { ...env, project: resolved.project, step: input.step, taken: taken.taken });
}

// In Claude Code the hook writes it: see claude-saves.mjs.
function saved({ before = [], appends = [], updates = [], ...result }, given) {
  if (!given.session || !given.taken) {
    return {
      ...result,
      ...(before.length && { before }),
      ...(appends.length && { appends }),
      ...(updates.length && { updates }),
    };
  }
  return keepSave(result, { before, appends: appends.map(({ record, ...append }) => append), updates }, given);
}

export function runCli(url, steps, decorate = (step, result) => result) {
  if (!process.argv[1] || realpathSync(process.argv[1]) !== fileURLToPath(url)) return;
  const { misused: own, ...result } = answer(steps, decorate);
  // Only what is to be saved, and without the spaces: whoever reads it pays for both.
  if (result.appends) result.appends = result.appends.map(({ record, ...append }) => append);
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = result.ok ? 0 : 2;
}
