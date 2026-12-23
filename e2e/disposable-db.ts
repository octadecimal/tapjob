import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative } from 'node:path';

const OWNED_DB_DIR_PREFIX = 'tapjob-e2e-';
const OWNER_MARKER_FILENAME = '.tapjob-e2e-owner';
const DB_FILENAME = 'e2e.sqlite';
const STOP_FILENAME = 'stop.signal';

declare global {
  var tapjobE2eOwnedDisposableDb: OwnedDisposableDb | undefined;
}

export interface OwnedDisposableDb {
  readonly dir: string;
  readonly dbPath: string;
  readonly stopFile: string;
  readonly ownerFile: string;
  readonly ownerPid: number;
  readonly token: string;
}

export interface PreparedE2eDatabase {
  readonly dbPath: string;
  readonly stopFile?: string;
  readonly owned?: OwnedDisposableDb;
}

export function getRegisteredOwnedDisposableDb(): OwnedDisposableDb | undefined {
  const registered = globalThis.tapjobE2eOwnedDisposableDb;
  if (registered?.ownerPid !== process.pid) {
    return undefined;
  }
  return registered;
}

export function clearRegisteredOwnedDisposableDb(): void {
  globalThis.tapjobE2eOwnedDisposableDb = undefined;
}

function isDirectChildOfTempRoot(targetDir: string, tempRoot: string = tmpdir()): boolean {
  try {
    const targetStats = lstatSync(targetDir);
    if (targetStats.isSymbolicLink() || !targetStats.isDirectory()) {
      return false;
    }

    const realRoot = realpathSync(tempRoot);
    const realTarget = realpathSync(targetDir);
    const rel = relative(realRoot, realTarget);
    if (
      rel.length === 0 ||
      rel === '.' ||
      rel === '..' ||
      isAbsolute(rel) ||
      rel.includes('/') ||
      rel.includes('\\')
    ) {
      return false;
    }

    return basename(realTarget).startsWith(OWNED_DB_DIR_PREFIX);
  } catch {
    return false;
  }
}

function verifyOwnerMarker(handle: OwnedDisposableDb): boolean {
  try {
    const markerStats = lstatSync(handle.ownerFile);
    if (markerStats.isSymbolicLink() || !markerStats.isFile()) {
      return false;
    }
    const content = readFileSync(handle.ownerFile, 'utf8');
    return content === `${String(handle.ownerPid)}:${handle.token}`;
  } catch {
    return false;
  }
}

function tryUnlinkRegularFile(filePath: string): 'removed' | 'missing' | 'retry' | 'unsafe' {
  try {
    const stats = lstatSync(filePath);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      return 'unsafe';
    }
    unlinkSync(filePath);
    return 'removed';
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : '';
    if (code === 'ENOENT') {
      return 'missing';
    }
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
      return 'retry';
    }
    return 'unsafe';
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export function prepareE2eDatabase(env: NodeJS.ProcessEnv = process.env): PreparedE2eDatabase {
  // Never adopt an inherited or caller-provided TAPJOB_E2E_OWNED_DB_DIR env var.
  const callerDbPath = env.TAPJOB_E2E_DB_PATH?.trim();
  if (callerDbPath !== undefined && callerDbPath.length > 0) {
    clearRegisteredOwnedDisposableDb();
    return { dbPath: callerDbPath };
  }

  // Playwright worker processes re-import playwright.config.ts but never launch webServer
  // or run globalTeardown; avoid creating orphan temp directories in workers.
  if (env.TEST_WORKER_INDEX !== undefined) {
    return { dbPath: ':memory:' };
  }

  const existing = getRegisteredOwnedDisposableDb();
  if (existing !== undefined && isDirectChildOfTempRoot(existing.dir) && verifyOwnerMarker(existing)) {
    return {
      dbPath: existing.dbPath,
      stopFile: existing.stopFile,
      owned: existing,
    };
  }

  const tempRoot = realpathSync(tmpdir());
  const dir = mkdtempSync(join(tempRoot, OWNED_DB_DIR_PREFIX));
  const token = randomBytes(16).toString('hex');
  const ownerFile = join(dir, OWNER_MARKER_FILENAME);
  writeFileSync(ownerFile, `${String(process.pid)}:${token}`, { flag: 'wx' });

  const owned: OwnedDisposableDb = {
    dir,
    dbPath: join(dir, DB_FILENAME),
    stopFile: join(dir, STOP_FILENAME),
    ownerFile,
    ownerPid: process.pid,
    token,
  };

  globalThis.tapjobE2eOwnedDisposableDb = owned;
  return {
    dbPath: owned.dbPath,
    stopFile: owned.stopFile,
    owned,
  };
}

export async function cleanupOwnedDisposableDb(
  handle: OwnedDisposableDb | undefined,
  options?: { readonly timeoutMs?: number },
): Promise<boolean> {
  if (handle === undefined) {
    return false;
  }

  const registered = getRegisteredOwnedDisposableDb();
  if (registered?.dir === handle.dir && registered.token === handle.token) {
    clearRegisteredOwnedDisposableDb();
  }

  if (handle.ownerPid !== process.pid) {
    return false;
  }

  if (!existsSync(handle.dir) || !isDirectChildOfTempRoot(handle.dir)) {
    return false;
  }

  if (!verifyOwnerMarker(handle)) {
    return false;
  }

  // Signal the harness server to close SQLite cleanly so Windows releases file locks.
  try {
    writeFileSync(handle.stopFile, 'stop');
  } catch {
    // Ignore if already signaled or inaccessible
  }

  const dbFiles = [handle.dbPath, `${handle.dbPath}-wal`, `${handle.dbPath}-shm`] as const;
  const controlFiles = [handle.stopFile, handle.ownerFile] as const;

  const deadline = Date.now() + (options?.timeoutMs ?? 5000);
  while (Date.now() <= deadline) {
    let dbFilesPending = false;
    for (const filePath of dbFiles) {
      const outcome = tryUnlinkRegularFile(filePath);
      if (outcome === 'retry') {
        dbFilesPending = true;
      }
    }

    if (!dbFilesPending) {
      let controlPending = false;
      for (const filePath of controlFiles) {
        const outcome = tryUnlinkRegularFile(filePath);
        if (outcome === 'retry') {
          controlPending = true;
        }
      }

      if (!controlPending) {
        try {
          // Non-recursive removal: succeeds only when directory is completely empty.
          rmdirSync(handle.dir);
          return true;
        } catch (error) {
          const code = error instanceof Error && 'code' in error ? String(error.code) : '';
          if (code === 'ENOENT') {
            return true;
          }
          if (code === 'ENOTEMPTY' || code === 'EEXIST') {
            return false;
          }
          if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES') {
            return false;
          }
        }
      }
    }

    await sleep(100);
  }

  return false;
}
