/** `pnpm rehearsal up|status|restart|stop-api|down` for a local, loopback-only stack. */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSyntheticPdf } from '../synthetic-pdf';
import {
  loadState,
  startApi,
  startStack,
  stopApi,
  stopStack,
  type StackState,
} from './stack';

const pointer = join(tmpdir(), 'tapjob-rehearsal-current.txt');

function current(): StackState {
  if (!existsSync(pointer)) {
    throw new Error('No rehearsal stack is recorded. Run `pnpm rehearsal up` first.');
  }
  return loadState(readFileSync(pointer, 'utf8'));
}

async function describe(state: StackState): Promise<void> {
  const up = await fetch(`${state.apiUrl}/api/health`).then(
    (response) => response.ok,
    () => false,
  );
  console.log(`Tapjob web and API  ${state.apiUrl}/  (${up ? 'up' : 'DOWN'})`);
  console.log(`Tapjob MCP          ${state.apiUrl}/mcp`);
  console.log(`Controlled opening  ${state.receiverPublicUrl}/jobs/northgate-receiving-clerk`);
  console.log(`Private channel     ${state.receiverChannelUrl} (loopback only, Bearer token)`);
  console.log(`State, logs, trace  ${state.dir}`);
}

async function main(command: string | undefined): Promise<void> {
  switch (command) {
    case 'up': {
      if (existsSync(pointer)) {
        throw new Error('A rehearsal stack is already recorded. Run `pnpm rehearsal down` first.');
      }
      const state = await startStack();
      writeFileSync(pointer, state.dir);
      writeFileSync(
        join(state.dir, 'synthetic-resume.pdf'),
        buildSyntheticPdf('Renee Calloway - Synthetic Practice Resume'),
      );
      await describe(state);
      return;
    }
    case 'status':
      await describe(current());
      return;
    case 'stop-api':
      await stopApi(current());
      await describe(current());
      return;
    case 'restart': {
      const state = current();
      await stopApi(state);
      await describe(await startApi(state));
      return;
    }
    case 'down': {
      await stopStack(current());
      rmSync(pointer, { force: true });
      console.log('Rehearsal stack stopped and its disposable data removed.');
      return;
    }
    default:
      throw new Error('Usage: pnpm rehearsal up|status|stop-api|restart|down');
  }
}

main(process.argv[2]).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
