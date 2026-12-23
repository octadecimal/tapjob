import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  cleanupOwnedDisposableDb,
  clearRegisteredOwnedDisposableDb,
  getRegisteredOwnedDisposableDb,
  prepareE2eDatabase,
} from './disposable-db';

describe('E2E disposable database ownership and safe teardown', () => {
  const fixtureDirs: string[] = [];

  function createFixtureDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    fixtureDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    clearRegisteredOwnedDisposableDb();
    for (const dir of fixtureDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores stale/inherited TAPJOB_E2E_OWNED_DB_DIR when no caller DB is provided and cleans only newly created harness files', async () => {
    const sentinelDir = createFixtureDir('tapjob-sentinel-');
    const sentinelFile = join(sentinelDir, 'sentinel.txt');
    writeFileSync(sentinelFile, 'must-not-be-deleted');

    const prepared = prepareE2eDatabase({
      TAPJOB_E2E_OWNED_DB_DIR: sentinelDir,
    });

    expect(prepared.owned).toBeDefined();
    expect(prepared.owned?.dir).not.toBe(sentinelDir);
    expect(getRegisteredOwnedDisposableDb()).toEqual(prepared.owned);

    // Simulate harness creating SQLite + WAL + SHM files in the owned directory
    writeFileSync(prepared.dbPath, 'sqlite-bytes');
    writeFileSync(`${prepared.dbPath}-wal`, 'wal-bytes');
    writeFileSync(`${prepared.dbPath}-shm`, 'shm-bytes');

    const removed = await cleanupOwnedDisposableDb(getRegisteredOwnedDisposableDb(), {
      timeoutMs: 500,
    });
    expect(removed).toBe(true);
    expect(prepared.owned !== undefined && existsSync(prepared.owned.dir)).toBe(false);

    // Stale inherited env sentinel directory and file must be completely untouched
    expect(existsSync(sentinelDir)).toBe(true);
    expect(existsSync(sentinelFile)).toBe(true);
  });

  it('ignores stale/inherited TAPJOB_E2E_OWNED_DB_DIR when caller-supplied TAPJOB_E2E_DB_PATH is provided', async () => {
    const sentinelDir = createFixtureDir('tapjob-sentinel-');
    const sentinelFile = join(sentinelDir, 'sentinel.txt');
    writeFileSync(sentinelFile, 'must-not-be-deleted');

    const callerDir = createFixtureDir('tapjob-caller-db-');
    const callerDb = join(callerDir, 'caller.sqlite');
    writeFileSync(callerDb, 'caller-data');

    const prepared = prepareE2eDatabase({
      TAPJOB_E2E_DB_PATH: callerDb,
      TAPJOB_E2E_OWNED_DB_DIR: sentinelDir,
    });

    expect(prepared.dbPath).toBe(callerDb);
    expect(prepared.owned).toBeUndefined();
    expect(prepared.stopFile).toBeUndefined();
    expect(getRegisteredOwnedDisposableDb()).toBeUndefined();

    const removed = await cleanupOwnedDisposableDb(getRegisteredOwnedDisposableDb(), {
      timeoutMs: 500,
    });
    expect(removed).toBe(false);

    // Both caller DB and inherited sentinel directory must remain untouched
    expect(existsSync(callerDb)).toBe(true);
    expect(existsSync(sentinelDir)).toBe(true);
    expect(existsSync(sentinelFile)).toBe(true);
  });

  it('never deletes unexpected files or non-empty directories (no recursive deletion)', async () => {
    const prepared = prepareE2eDatabase({});
    expect(prepared.owned).toBeDefined();
    if (prepared.owned === undefined) {
      throw new Error('Expected owned disposable DB');
    }

    const extraFile = join(prepared.owned.dir, 'extra-user-file.txt');
    writeFileSync(prepared.dbPath, 'sqlite-bytes');
    writeFileSync(extraFile, 'do-not-delete');

    const removedDir = await cleanupOwnedDisposableDb(prepared.owned, { timeoutMs: 500 });
    expect(removedDir).toBe(false);

    // Harness DB file was removed, but extra file and non-empty directory were preserved
    expect(existsSync(prepared.dbPath)).toBe(false);
    expect(existsSync(extraFile)).toBe(true);
    expect(existsSync(prepared.owned.dir)).toBe(true);

    // Clean up our test fixture afterward
    fixtureDirs.push(prepared.owned.dir);
  });

  it('refuses cleanup when ownership marker or containment fails', async () => {
    const sentinelDir = createFixtureDir('tapjob-sentinel-outside-');
    const sentinelFile = join(sentinelDir, 'e2e.sqlite');
    writeFileSync(sentinelFile, 'keep-me');

    const forged = {
      dir: sentinelDir,
      dbPath: sentinelFile,
      stopFile: join(sentinelDir, 'stop.signal'),
      ownerFile: join(sentinelDir, '.tapjob-e2e-owner'),
      ownerPid: process.pid,
      token: 'forged-token',
    };

    const removed = await cleanupOwnedDisposableDb(forged, { timeoutMs: 500 });
    expect(removed).toBe(false);
    expect(existsSync(sentinelFile)).toBe(true);
    expect(existsSync(sentinelDir)).toBe(true);
  });
});
