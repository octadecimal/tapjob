/**
 * Owns one disposable loopback stack: the production API build and the isolated
 * controlled receiver, run as detached processes so they stay up between steps.
 * Used by the rehearsal journey and by the operator CLI.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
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
const REPO_ROOT = resolve(__dirname, '../..');
const EXIT_TIMEOUT_MS = 10_000;
/** Owner read and write only. POSIX honors it; Windows relies on the user's temp ACL. */
const PRIVATE = 0o600;

export const OPERATOR = {
  sub: 'fake-sub-operator-dana',
  email: 'dana.whitfield@example.com',
  name: 'Dana Whitfield',
} as const;

const pidSchema = z.number().int().positive();

export const stackStateSchema = z.object({
  dir: z.string(),
  dbPath: z.string(),
  tracePath: z.string(),
  channelToken: z.string(),
  apiUrl: z.string(),
  apiPort: z.number().int().nonnegative(),
  /** `null` once that process is confirmed to have exited. */
  apiPid: pidSchema.nullable(),
  generation: z.number().int().nonnegative(),
  receiverPublicUrl: z.string(),
  receiverChannelUrl: z.string(),
  receiverPid: pidSchema.nullable(),
});
export type StackState = z.infer<typeof stackStateSchema>;

export interface StackPorts {
  readonly api?: number;
  readonly receiver?: number;
  readonly channel?: number;
}

export interface StopOptions {
  readonly timeoutMs?: number;
}

/** Children this process spawned, so their identity and exit are certain. */
const owned = new Map<number, ChildProcess>();

/** Throws unless `dir` is a real stack directory of this user, directly in temp. */
export function assertStackDir(dir: string): void {
  const stats = lstatSync(dir);
  const uid = process.getuid?.();
  if (
    !stats.isDirectory() ||
    dirname(dir) !== realpathSync(tmpdir()) ||
    !basename(dir).startsWith(DIR_PREFIX) ||
    realpathSync(dir) !== dir ||
    (uid !== undefined && stats.uid !== uid)
  ) {
    throw new Error(`Not a rehearsal directory of this user: ${dir}`);
  }
}

const stateFile = (dir: string): string => join(dir, 'state.json');

function save(state: StackState): StackState {
  writeFileSync(stateFile(state.dir), `${JSON.stringify(state, null, 2)}\n`, { mode: PRIVATE });
  return state;
}

export function loadState(dir: string): StackState {
  assertStackDir(dir);
  const state = stackStateSchema.parse(JSON.parse(readFileSync(stateFile(dir), 'utf8')));
  if (
    state.dir !== dir ||
    state.dbPath !== join(dir, 'tapjob.sqlite') ||
    state.tracePath !== join(dir, 'server-trace.jsonl')
  ) {
    throw new Error(`State in ${dir} points outside its own directory.`);
  }
  return state;
}

/** The child must not inherit real provider or database settings from this shell. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(
    ([name]) => !/^(TAPJOB_|RECEIVER_|GOOGLE_|NODE_OPTIONS$)/i.test(name),
  );
  return { ...Object.fromEntries(inherited), ...extra };
}

/** Only "no such process" means gone; a permission error means something is there. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
  }
}

const hasExited = (child: ChildProcess): boolean =>
  child.exitCode !== null || child.signalCode !== null;

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const child = owned.get(pid);
  const gone = (): boolean => (child === undefined ? !isAlive(pid) : hasExited(child));
  const deadline = Date.now() + timeoutMs;
  while (!gone() && Date.now() < deadline) {
    await pause(50);
  }
  return gone();
}

/**
 * Returns only after the process has exited. It asks through the stop file, then
 * kills only a child this process spawned. A PID read from disk is never
 * signalled: it may belong to another program by now.
 */
async function halt(
  role: string,
  pid: number,
  stopFile: string,
  timeoutMs: number = EXIT_TIMEOUT_MS,
): Promise<void> {
  writeFileSync(stopFile, 'stop', { mode: PRIVATE });
  if (await waitForExit(pid, timeoutMs)) {
    return;
  }
  const child = owned.get(pid);
  if (child !== undefined) {
    child.kill('SIGKILL');
    if (await waitForExit(pid, timeoutMs)) {
      return;
    }
    throw new Error(`The ${role} process ${String(pid)} survived a forced kill. State is kept.`);
  }
  throw new Error(
    `The ${role} process ${String(pid)} has not exited, and this command did not start it, ` +
      `so it was not killed. State is kept in ${dirname(stopFile)}. If PID ${String(pid)} is ` +
      'the rehearsal process, end it yourself and retry. If it is now an unrelated program, ' +
      'run `pnpm rehearsal forget` and delete that directory.',
  );
}

export async function waitForReady<T>(
  what: string,
  pid: number,
  probe: () => T | undefined,
  log: string,
): Promise<T> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const value = probe();
    if (value !== undefined) {
      return value;
    }
    const child = owned.get(pid);
    const exited = child !== undefined && hasExited(child);
    if (exited || Date.now() > deadline) {
      const output = existsSync(log) ? readFileSync(log, 'utf8') : '';
      throw new Error(`${what} ${exited ? 'exited early' : 'did not start in time'}.\n${output}`);
    }
    await pause(50);
  }
}

export function launch(args: readonly string[], env: NodeJS.ProcessEnv, log: string): number {
  const out = openSync(log, 'w', PRIVATE);
  try {
    const child = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', out, out],
      detached: true,
      windowsHide: true,
    });
    // A failed spawn also leaves no PID, which is reported below.
    child.once('error', () => undefined);
    child.unref();
    if (child.pid === undefined) {
      throw new Error(`Could not start ${args.join(' ')}`);
    }
    owned.set(child.pid, child);
    return child.pid;
  } finally {
    closeSync(out);
  }
}

export async function startApi(state: StackState): Promise<StackState> {
  assertStackDir(state.dir);
  if (state.apiPid !== null) {
    throw new Error('Stop the Tapjob API before starting it again.');
  }
  const generation = state.generation + 1;
  const stopFile = join(state.dir, 'api-stop.signal');
  rmSync(stopFile, { force: true });
  // SQLite gives its WAL files the permissions of the database file.
  closeSync(openSync(state.dbPath, 'a', PRIVATE));
  closeSync(openSync(state.tracePath, 'a', PRIVATE));
  const log = join(state.dir, `api-${String(generation)}.log`);
  const pid = launch(
    [
      '--import',
      pathToFileURL(join(REPO_ROOT, 'e2e/rehearsal/server-trace.ts')).href,
      join(REPO_ROOT, 'apps/api/dist/main.js'),
    ],
    cleanEnv({
      HOST: '127.0.0.1',
      PORT: String(state.apiPort),
      TAPJOB_DB_PATH: state.dbPath,
      TAPJOB_WEB_DIST_DIR: join(REPO_ROOT, 'apps/web/dist'),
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
  try {
    const apiUrl = await waitForReady(
      'The Tapjob API',
      pid,
      () => /Tapjob API listening on (http:\/\/\S+?)\/?\s/.exec(readFileSync(log, 'utf8'))?.[1],
      log,
    );
    return save({
      ...state,
      apiUrl,
      apiPort: Number(new URL(apiUrl).port),
      apiPid: pid,
      generation,
    });
  } catch (error) {
    await halt('Tapjob API', pid, stopFile, 1_000);
    throw error;
  }
}

export async function stopApi(state: StackState, options: StopOptions = {}): Promise<StackState> {
  assertStackDir(state.dir);
  if (state.apiPid === null) {
    return state;
  }
  await halt('Tapjob API', state.apiPid, join(state.dir, 'api-stop.signal'), options.timeoutMs);
  return save({ ...state, apiPid: null });
}

const readySchema = z.object({ publicUrl: z.string(), channelUrl: z.string() });

export async function startStack(ports: StackPorts = {}): Promise<StackState> {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), DIR_PREFIX));
  const channelToken = randomBytes(24).toString('base64url');
  const readyFile = join(dir, 'receiver-ready.json');
  const receiverStopFile = join(dir, 'receiver-stop.signal');
  const log = join(dir, 'receiver.log');
  let receiverPid: number | undefined;
  try {
    receiverPid = launch(
      [join(REPO_ROOT, 'apps/receiver/dist/main.js')],
      cleanEnv({
        RECEIVER_HOST: '127.0.0.1',
        RECEIVER_PORT: String(ports.receiver ?? 0),
        RECEIVER_CHANNEL_HOST: '127.0.0.1',
        RECEIVER_CHANNEL_PORT: String(ports.channel ?? 0),
        TAPJOB_RECEIVER_CHANNEL_TOKEN: channelToken,
        TAPJOB_RECEIVER_READY_FILE: readyFile,
        TAPJOB_RECEIVER_STOP_FILE: receiverStopFile,
        TAPJOB_RECEIVER_REVISION: 'rehearsal',
      }),
      log,
    );
    const receiver = await waitForReady(
      'The controlled receiver',
      receiverPid,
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
    return await startApi(
      save({
        dir,
        dbPath: join(dir, 'tapjob.sqlite'),
        tracePath: join(dir, 'server-trace.jsonl'),
        channelToken,
        apiUrl: '',
        apiPort: ports.api ?? 0,
        apiPid: null,
        generation: 0,
        receiverPublicUrl: receiver.publicUrl,
        receiverChannelUrl: receiver.channelUrl,
        receiverPid,
      }),
    );
  } catch (error) {
    // startApi has already ended its own child. The error carries the log.
    if (receiverPid !== undefined) {
      await halt('controlled receiver', receiverPid, receiverStopFile, 1_000);
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    throw error;
  }
}

/** Stops both processes, then deletes the disposable database, logs and token. */
export async function stopStack(state: StackState, options: StopOptions = {}): Promise<void> {
  const stopped = await stopApi(state, options);
  if (stopped.receiverPid !== null) {
    await halt(
      'controlled receiver',
      stopped.receiverPid,
      join(stopped.dir, 'receiver-stop.signal'),
      options.timeoutMs,
    );
    save({ ...stopped, receiverPid: null });
  }
  rmSync(stopped.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}
