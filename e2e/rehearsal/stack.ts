/**
 * Owns one disposable loopback stack: the production API build and the isolated
 * controlled receiver, run as detached processes so they stay up between steps.
 * Used by the rehearsal journey and by the operator CLI.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const DIR_PREFIX = 'tapjob-rehearsal-';

export const OPERATOR = {
  sub: 'fake-sub-operator-dana',
  email: 'dana.whitfield@example.com',
  name: 'Dana Whitfield',
} as const;

export const stackStateSchema = z.object({
  dir: z.string(),
  dbPath: z.string(),
  tracePath: z.string(),
  channelToken: z.string(),
  apiUrl: z.string(),
  apiPort: z.number().int(),
  apiPid: z.number().int(),
  generation: z.number().int(),
  receiverPublicUrl: z.string(),
  receiverChannelUrl: z.string(),
  receiverPid: z.number().int(),
});
export type StackState = z.infer<typeof stackStateSchema>;

export interface StackPorts {
  readonly api?: number;
  readonly receiver?: number;
  readonly channel?: number;
}

const stateFile = (dir: string): string => join(dir, 'state.json');

function save(state: StackState): StackState {
  writeFileSync(stateFile(state.dir), `${JSON.stringify(state, null, 2)}\n`);
  return state;
}

export function loadState(dir: string): StackState {
  return stackStateSchema.parse(JSON.parse(readFileSync(stateFile(dir), 'utf8')));
}

/** The child must not inherit real provider or database settings from this shell. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(
    ([name]) => !/^(TAPJOB_|RECEIVER_|GOOGLE_|NODE_OPTIONS$)/i.test(name),
  );
  return { ...Object.fromEntries(inherited), ...extra };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor<T>(what: string, probe: () => T | undefined, log: string): Promise<T> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const value = probe();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      const output = existsSync(log) ? readFileSync(log, 'utf8') : '';
      throw new Error(`Timed out waiting for ${what}.\n${output}`);
    }
    await new Promise((done) => setTimeout(done, 50));
  }
}

function launch(args: readonly string[], env: NodeJS.ProcessEnv, log: string): number {
  const out = openSync(log, 'a');
  try {
    const child = spawn(process.execPath, args, {
      env,
      stdio: ['ignore', out, out],
      detached: true,
      windowsHide: true,
    });
    child.unref();
    if (child.pid === undefined) {
      throw new Error(`Could not start ${args.join(' ')}`);
    }
    return child.pid;
  } finally {
    closeSync(out);
  }
}

/** Asks a process to close cleanly; kills it only while it still serves our URL. */
async function halt(pid: number, stopFile: string, healthUrl: string): Promise<void> {
  writeFileSync(stopFile, 'stop');
  const deadline = Date.now() + 10_000;
  while (isAlive(pid) && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 50));
  }
  if (!isAlive(pid)) {
    return;
  }
  const stillOurs = await fetch(healthUrl, { signal: AbortSignal.timeout(2_000) }).then(
    (response) => response.ok,
    () => false,
  );
  if (stillOurs) {
    process.kill(pid);
  }
}

export async function startApi(state: StackState): Promise<StackState> {
  const generation = state.generation + 1;
  const stopFile = join(state.dir, 'api-stop.signal');
  rmSync(stopFile, { force: true });
  const log = join(state.dir, `api-${String(generation)}.log`);
  const pid = launch(
    [
      '--import',
      pathToFileURL(resolve('e2e/rehearsal/server-trace.ts')).href,
      resolve('apps/api/dist/main.js'),
    ],
    cleanEnv({
      HOST: '127.0.0.1',
      PORT: String(state.apiPort),
      TAPJOB_DB_PATH: state.dbPath,
      TAPJOB_WEB_DIST_DIR: resolve('apps/web/dist'),
      TAPJOB_AUTH_PROVIDER: 'fake',
      TAPJOB_ALLOW_FAKE_AUTH: 'true',
      TAPJOB_OPERATOR_GOOGLE_SUB: OPERATOR.sub,
      TAPJOB_OPERATOR_EMAIL: OPERATOR.email,
      TAPJOB_OPERATOR_NAME: OPERATOR.name,
      TAPJOB_RECEIVER_PUBLIC_URL: state.receiverPublicUrl,
      TAPJOB_RECEIVER_CHANNEL_URL: state.receiverChannelUrl,
      TAPJOB_RECEIVER_CHANNEL_TOKEN: state.channelToken,
      TAPJOB_STOP_FILE: stopFile,
      TAPJOB_REHEARSAL_TRACE_FILE: state.tracePath,
    }),
    log,
  );
  const apiUrl = await waitFor(
    'the Tapjob API',
    () =>
      /Tapjob API listening on (http:\/\/\S+?)\/?\s/.exec(readFileSync(log, 'utf8'))?.[1],
    log,
  );
  return save({
    ...state,
    apiUrl,
    apiPort: Number(new URL(apiUrl).port),
    apiPid: pid,
    generation,
  });
}

export async function stopApi(state: StackState): Promise<void> {
  await halt(state.apiPid, join(state.dir, 'api-stop.signal'), `${state.apiUrl}/api/health`);
}

export async function startStack(ports: StackPorts = {}): Promise<StackState> {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), DIR_PREFIX));
  const channelToken = randomBytes(24).toString('base64url');
  const readyFile = join(dir, 'receiver-ready.json');
  const log = join(dir, 'receiver.log');
  const receiverPid = launch(
    [resolve('apps/receiver/dist/main.js')],
    cleanEnv({
      RECEIVER_HOST: '127.0.0.1',
      RECEIVER_PORT: String(ports.receiver ?? 0),
      RECEIVER_CHANNEL_HOST: '127.0.0.1',
      RECEIVER_CHANNEL_PORT: String(ports.channel ?? 0),
      TAPJOB_RECEIVER_CHANNEL_TOKEN: channelToken,
      TAPJOB_RECEIVER_READY_FILE: readyFile,
      TAPJOB_RECEIVER_STOP_FILE: join(dir, 'receiver-stop.signal'),
      TAPJOB_RECEIVER_REVISION: 'rehearsal',
    }),
    log,
  );
  const readySchema = z.object({ publicUrl: z.string(), channelUrl: z.string() });
  try {
    const receiver = await waitFor(
      'the controlled receiver',
      () => {
        if (!existsSync(readyFile)) {
          return undefined;
        }
        try {
          return readySchema.parse(JSON.parse(readFileSync(readyFile, 'utf8')));
        } catch {
          return undefined; // Still being written.
        }
      },
      log,
    );
    return await startApi({
      dir,
      dbPath: join(dir, 'tapjob.sqlite'),
      tracePath: join(dir, 'server-trace.jsonl'),
      channelToken,
      apiUrl: '',
      apiPort: ports.api ?? 0,
      apiPid: 0,
      generation: 0,
      receiverPublicUrl: receiver.publicUrl,
      receiverChannelUrl: receiver.channelUrl,
      receiverPid,
    });
  } catch (error) {
    // The directory keeps the logs; the receiver honors its stop file.
    writeFileSync(join(dir, 'receiver-stop.signal'), 'stop');
    throw error;
  }
}

/** Stops both processes and deletes the disposable database, logs and token. */
export async function stopStack(state: StackState): Promise<void> {
  if (dirname(state.dir) !== realpathSync(tmpdir()) || !basename(state.dir).startsWith(DIR_PREFIX)) {
    throw new Error(`Refusing to remove a directory this stack does not own: ${state.dir}`);
  }
  await stopApi(state);
  await halt(
    state.receiverPid,
    join(state.dir, 'receiver-stop.signal'),
    `${state.receiverPublicUrl}/health`,
  );
  rmSync(state.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
