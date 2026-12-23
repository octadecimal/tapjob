/** `pnpm rehearsal up|status|stop-api|restart|down|adopt <dir>|forget`, loopback only. */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildSyntheticPdf } from '../synthetic-pdf';
import { loadState, startApi, startStack, stopApi, stopStack, type StackState } from './stack';

/** In the user's home, so accounts on one machine never share or plant a pointer. */
const pointer =
  process.env.TAPJOB_REHEARSAL_POINTER ?? join(homedir(), '.tapjob-rehearsal-current');

function forget(): void {
  rmSync(pointer, { force: true });
}

function remember(dir: string): void {
  writeFileSync(pointer, dir, { mode: 0o600, flag: 'wx' });
}

/** The recorded stack, or `undefined` after dropping a pointer that leads nowhere. */
function recorded(): StackState | undefined {
  if (!existsSync(pointer)) {
    return undefined;
  }
  const dir = readFileSync(pointer, 'utf8').trim();
  try {
    return loadState(dir);
  } catch (error) {
    forget();
    console.warn(
      `Dropped a stale pointer to ${dir}. Nothing there was changed or stopped. ` +
        (error instanceof Error ? error.message : ''),
    );
    return undefined;
  }
}

function current(): StackState {
  const state = recorded();
  if (state === undefined) {
    throw new Error(
      'No rehearsal stack is recorded. Run `pnpm rehearsal up`, or `pnpm rehearsal adopt <dir>` ' +
        'with the directory `up` printed.',
    );
  }
  return state;
}

async function healthy(url: string): Promise<boolean> {
  return await fetch(url, { signal: AbortSignal.timeout(2_000) }).then(
    (response) => response.ok,
    () => false,
  );
}

async function describe(state: StackState): Promise<void> {
  const label = (up: boolean): string => (up ? 'up' : 'DOWN');
  const api = label(await healthy(`${state.apiUrl}/api/health`));
  const receiver = label(await healthy(`${state.receiverPublicUrl}/health`));
  console.log(`Tapjob web and API  ${state.apiUrl}/  (${api})`);
  console.log(`Tapjob MCP          ${state.apiUrl}/mcp`);
  console.log(
    `Controlled opening  ${state.receiverPublicUrl}/jobs/northgate-receiving-clerk  (${receiver})`,
  );
  console.log(`Private channel     ${state.receiverChannelUrl} (loopback only, Bearer token)`);
  console.log(`State, logs, trace  ${state.dir}`);
}

async function main(command: string | undefined, argument: string | undefined): Promise<void> {
  switch (command) {
    case 'up': {
      const existing = recorded();
      if (existing !== undefined) {
        throw new Error(
          `A rehearsal stack is already recorded at ${existing.dir}. Run \`pnpm rehearsal down\` first.`,
        );
      }
      const state = await startStack();
      try {
        remember(state.dir);
      } catch (error) {
        // Another `up` recorded its stack first, so this one must not linger.
        await stopStack(state);
        throw error;
      }
      writeFileSync(
        join(state.dir, 'synthetic-resume.pdf'),
        buildSyntheticPdf('Renee Calloway - Synthetic Practice Resume'),
        { mode: 0o600 },
      );
      await describe(state);
      return;
    }
    case 'status':
      await describe(current());
      return;
    case 'stop-api':
      await describe(await stopApi(current()));
      return;
    case 'restart':
      await describe(await startApi(await stopApi(current())));
      return;
    case 'down':
      await stopStack(current());
      forget();
      console.log('Rehearsal stack stopped and its disposable data removed.');
      return;
    case 'adopt': {
      if (argument === undefined || recorded() !== undefined) {
        throw new Error('Usage: pnpm rehearsal adopt <dir>, when no stack is recorded.');
      }
      const state = loadState(resolve(argument));
      remember(state.dir);
      await describe(state);
      return;
    }
    case 'forget':
      forget();
      console.log('Pointer removed. No process or file of the stack was touched.');
      return;
    default:
      throw new Error('Usage: pnpm rehearsal up|status|stop-api|restart|down|adopt <dir>|forget');
  }
}

main(process.argv[2], process.argv[3]).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
