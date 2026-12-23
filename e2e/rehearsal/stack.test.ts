import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertStackDir,
  launch,
  loadState,
  startStack,
  stopStack,
  waitForReady,
  type StackState,
} from './stack';

const temp = realpathSync(tmpdir());

async function listen(port: number): Promise<Server> {
  const server = createServer();
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', done);
  });
  return server;
}

const close = (server: Server): Promise<void> =>
  new Promise((done) => {
    server.close(() => {
      done();
    });
  });

function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('No port');
  }
  return address.port;
}

const stackDirs = (): string[] =>
  readdirSync(temp).filter((name) => name.startsWith('tapjob-rehearsal-'));

function fakeState(dir: string, pid: number): StackState {
  return {
    dir,
    dbPath: join(dir, 'tapjob.sqlite'),
    tracePath: join(dir, 'server-trace.jsonl'),
    channelToken: 'synthetic',
    apiUrl: 'http://127.0.0.1:1',
    apiPort: 1,
    apiPid: pid,
    generation: 1,
    receiverPublicUrl: 'http://127.0.0.1:1',
    receiverChannelUrl: 'http://127.0.0.1:1',
    receiverPid: null,
  };
}

describe('rehearsal stack lifecycle', () => {
  it('accepts only its own directories directly inside temp', () => {
    const other = mkdtempSync(join(temp, 'tapjob-other-'));
    try {
      expect(() => {
        assertStackDir(other);
      }).toThrow('Not a rehearsal directory');
      expect(() => {
        assertStackDir(resolve('.'));
      }).toThrow('Not a rehearsal directory');
    } finally {
      rmSync(other, { recursive: true });
    }
  });

  it('keeps state and signals nothing when a recorded PID is not its own child', async () => {
    const dir = mkdtempSync(join(temp, 'tapjob-rehearsal-'));
    try {
      // This test runner stands for an unrelated program that now has the PID.
      await expect(stopStack(fakeState(dir, process.pid), { timeoutMs: 100 })).rejects.toThrow(
        'was not killed',
      );
      expect(existsSync(dir)).toBe(true);

      writeFileSync(join(dir, 'state.json'), JSON.stringify(fakeState(dir, -1)));
      expect(() => loadState(dir)).toThrow();
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it('reports a child that exits before it is ready', async () => {
    const dir = mkdtempSync(join(temp, 'tapjob-rehearsal-'));
    try {
      const log = join(dir, 'child.log');
      const pid = launch(['-e', "console.log('boom'); process.exit(3)"], process.env, log);
      await expect(waitForReady('The child', pid, () => undefined, log)).rejects.toThrow(
        /exited early[\s\S]*boom/,
      );
    } finally {
      rmSync(dir, { recursive: true, maxRetries: 20, retryDelay: 100 });
    }
  });

  it('ends the receiver and removes its data when the API cannot start', async () => {
    const taken = await listen(0);
    const reserved = await listen(0);
    const receiverPort = portOf(reserved);
    await close(reserved);
    const before = stackDirs();
    try {
      await expect(startStack({ api: portOf(taken), receiver: receiverPort })).rejects.toThrow(
        'The Tapjob API exited early',
      );
      // The receiver has exited: its port is free again and its directory is gone.
      await close(await listen(receiverPort));
      expect(stackDirs().filter((name) => !before.includes(name))).toEqual([]);
    } finally {
      await close(taken);
    }
  }, 30_000);
});
