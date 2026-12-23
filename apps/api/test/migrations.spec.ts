import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  openSqliteDatabase,
  runSqliteMigrations,
  SQLITE_MIGRATIONS,
} from '../src/database/index.js';

const schemaObjectRowSchema = z.object({
  type: z.string(),
  name: z.string(),
});

const tableInfoRowSchema = z.object({
  name: z.string(),
});

const versionRowSchema = z.object({
  version: z.number().int(),
});

const preservedRecordRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  revision: z.number().int(),
});

function listSchemaObjects(db: Database.Database) {
  const rows = db
    .prepare(
      `SELECT type, name FROM sqlite_master
       WHERE name NOT LIKE 'sqlite_%'
       ORDER BY type, name`,
    )
    .all();
  return z.array(schemaObjectRowSchema).parse(rows);
}

function listColumns(db: Database.Database, tableName: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all();
  return z.array(tableInfoRowSchema).parse(rows).map((row) => row.name);
}

function getRecordedVersions(db: Database.Database): number[] {
  const tableExists = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`,
    )
    .get();
  if (!tableExists) {
    return [];
  }
  const rows = db
    .prepare(`SELECT version FROM schema_migrations ORDER BY version ASC`)
    .all();
  return z.array(versionRowSchema).parse(rows).map((row) => row.version);
}

describe('SQLite transactional versioned migrations', () => {
  const tempDirs: string[] = [];

  function createTempDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'tapjob-migrations-'));
    tempDirs.push(dir);
    return join(dir, 'test.sqlite');
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('installs a fresh database cleanly and is idempotent on rerun', () => {
    expect(SQLITE_MIGRATIONS.length).toBeGreaterThanOrEqual(2);

    const dbPath = createTempDbPath();
    const conn = openSqliteDatabase(dbPath);
    try {
      const latestVersion = SQLITE_MIGRATIONS[SQLITE_MIGRATIONS.length - 1]?.version ?? 0;
      expect(conn.getSchemaVersion()).toBe(latestVersion);
      expect(conn.checkHealth()).toEqual({ ok: true, schemaVersion: latestVersion });

      const rerunVersion = runSqliteMigrations(conn.db);
      expect(rerunVersion).toBe(latestVersion);
      expect(getRecordedVersions(conn.db)).toEqual(SQLITE_MIGRATIONS.map((m) => m.version));
    } finally {
      conn.close();
    }
  });

  it('upgrades from the previous schema version while preserving existing data', () => {
    const dbPath = createTempDbPath();
    const rawDb = new Database(dbPath);
    try {
      const prevVersion = SQLITE_MIGRATIONS[SQLITE_MIGRATIONS.length - 2]?.version;
      expect(prevVersion).toBeDefined();
      if (prevVersion === undefined) {
        throw new Error('Expected at least two migrations');
      }

      const applied = runSqliteMigrations(rawDb, { targetVersion: prevVersion });
      expect(applied).toBe(prevVersion);

      rawDb
        .prepare(
          `INSERT INTO application_records (
            id, participant_id, posting_id, posting_version, title, employer,
            status, revision, is_simulated, fit_summary, source,
            last_checked_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'rec_upgrade_1',
          'part_1',
          'post_1',
          'v1',
          'Support Coordinator',
          'Northwind Health',
          'ready',
          1,
          0,
          'Strong schedule match',
          'controlled_catalog',
          '2026-12-22T20:00:00.000Z',
          '2026-12-22T20:00:00.000Z',
          '2026-12-22T20:00:00.000Z',
        );

      rawDb
        .prepare(
          `INSERT INTO accounts (
            participant_id, auth_provider, google_sub, email, display_name,
            role, status, invited_by_participant_id, created_at, updated_at, last_sign_in_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL)`,
        )
        .run(
          'part_upgrade_1',
          'fake',
          'sub_upgrade_1',
          'renee.upgrade@example.com',
          'Renee Upgrade',
          'participant',
          'active',
          '2026-12-22T20:00:00.000Z',
          '2026-12-22T20:00:00.000Z',
        );

      rawDb
        .prepare(
          `INSERT INTO participant_profiles (
            participant_id, first_name, experience_summary, desired_roles,
            location, workplace_modes_json, relocation, must_haves_json,
            current_step, completed_steps_json, setup_completed_at,
            revision, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'part_upgrade_1',
          'Renee',
          'Stocking and receiving',
          'Warehouse associate',
          'Spokane, WA',
          '["in_person"]',
          'no',
          '["No Sundays"]',
          'done',
          '["name","resume","experience","roles","location","musts"]',
          '2026-12-22T20:10:00.000Z',
          3,
          '2026-12-22T20:00:00.000Z',
          '2026-12-22T20:10:00.000Z',
        );

      rawDb
        .prepare(
          `INSERT INTO saved_answers (
            participant_id, meaning_key, status, value, revision, used_count,
            last_confirmed_at, deleted_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          'part_upgrade_1',
          'saturday_availability',
          'active',
          'Yes, daytime only',
          2,
          1,
          '2026-12-22T20:12:00.000Z',
          '2026-12-22T20:05:00.000Z',
          '2026-12-22T20:12:00.000Z',
        );

      const latestVersion = runSqliteMigrations(rawDb);
      const expectedLatest = SQLITE_MIGRATIONS[SQLITE_MIGRATIONS.length - 1]?.version ?? 0;
      expect(latestVersion).toBe(expectedLatest);
      expect(expectedLatest).toBe(6);

      const preservedAccount = rawDb
        .prepare(`SELECT participant_id, email FROM accounts WHERE participant_id = ?`)
        .get('part_upgrade_1');
      expect(
        z.object({ participant_id: z.string(), email: z.string() }).parse(preservedAccount),
      ).toEqual({
        participant_id: 'part_upgrade_1',
        email: 'renee.upgrade@example.com',
      });

      const preservedProfile = rawDb
        .prepare(`SELECT participant_id, first_name, revision FROM participant_profiles WHERE participant_id = ?`)
        .get('part_upgrade_1');
      expect(
        z.object({ participant_id: z.string(), first_name: z.string(), revision: z.number() }).parse(preservedProfile),
      ).toEqual({
        participant_id: 'part_upgrade_1',
        first_name: 'Renee',
        revision: 3,
      });

      const preservedAnswer = rawDb
        .prepare(`SELECT participant_id, meaning_key, value, revision FROM saved_answers WHERE participant_id = ? AND meaning_key = ?`)
        .get('part_upgrade_1', 'saturday_availability');
      expect(
        z
          .object({
            participant_id: z.string(),
            meaning_key: z.string(),
            value: z.string(),
            revision: z.number(),
          })
          .parse(preservedAnswer),
      ).toEqual({
        participant_id: 'part_upgrade_1',
        meaning_key: 'saturday_availability',
        value: 'Yes, daytime only',
        revision: 2,
      });

      const preservedRow = rawDb
        .prepare(`SELECT id, title, revision FROM application_records WHERE id = ?`)
        .get('rec_upgrade_1');
      expect(preservedRecordRowSchema.parse(preservedRow)).toEqual({
        id: 'rec_upgrade_1',
        title: 'Support Coordinator',
        revision: 1,
      });

      expect(listColumns(rawDb, 'application_record_events')).toContain('dedupe_key');
      const tables = listSchemaObjects(rawDb)
        .filter((obj) => obj.type === 'table')
        .map((obj) => obj.name);
      expect(tables).toContain('accounts');
      expect(tables).toContain('invitations');
      expect(tables).toContain('web_sessions');
      expect(tables).toContain('oauth_transactions');
      expect(tables).toContain('invite_resumes');
      expect(tables).toContain('participant_profiles');
      expect(tables).toContain('participant_resume_metadata');
      expect(tables).toContain('participant_resume_blobs');
      expect(tables).toContain('profile_operation_idempotency');
      expect(tables).toContain('saved_answers');
      expect(tables).toContain('saved_answer_idempotency');
      expect(tables).toContain('opening_evaluations');
      expect(tables).toContain('opening_search_runs');
      expect(tables).toContain('ready_set_snapshots');
      expect(tables).toContain('ready_set_snapshot_items');
      expect(tables).toContain('ready_set_snapshot_idempotency');
    } finally {
      rawDb.close();
    }
  });

  it('fails closed on duplicate, unsorted, or gapped migration definitions and non-prefix/colliding persisted history', () => {
    const dbPath = createTempDbPath();
    const rawDb = new Database(dbPath);
    try {
      // Duplicate version fails immediately
      expect(() =>
        runSqliteMigrations(rawDb, {
          migrations: [
            { version: 1, name: '001_a', up: () => undefined },
            { version: 1, name: '001_b', up: () => undefined },
          ],
        }),
      ).toThrow(/contiguous 1-based/i);

      // Unsorted versions fail immediately
      expect(() =>
        runSqliteMigrations(rawDb, {
          migrations: [
            { version: 2, name: '002_b', up: () => undefined },
            { version: 1, name: '001_a', up: () => undefined },
          ],
        }),
      ).toThrow(/contiguous 1-based/i);

      // Gap in definitions (e.g. [1, 3]) fails immediately
      expect(() =>
        runSqliteMigrations(rawDb, {
          migrations: [
            { version: 1, name: '001_a', up: () => undefined },
            { version: 3, name: '003_c', up: () => undefined },
          ],
        }),
      ).toThrow(/contiguous 1-based/i);

      // Stored migration name collision at version 3 fails instead of silently skipping
      runSqliteMigrations(rawDb);
      rawDb
        .prepare(`UPDATE schema_migrations SET name = ? WHERE version = 3`)
        .run('003_conflicting_slice_migration');
      expect(() => runSqliteMigrations(rawDb)).toThrow(/collision|mismatch/i);

      // Restore v3 name, then verify v4 collision also fails closed
      rawDb
        .prepare(`UPDATE schema_migrations SET name = ? WHERE version = 3`)
        .run('003_identity_accounts_invitations_sessions');
      rawDb
        .prepare(`UPDATE schema_migrations SET name = ? WHERE version = 4`)
        .run('004_conflicting_profile_migration');
      expect(() => runSqliteMigrations(rawDb)).toThrow(/collision|mismatch/i);

      // Restore v4 name, then verify v5 collision also fails closed
      rawDb
        .prepare(`UPDATE schema_migrations SET name = ? WHERE version = 4`)
        .run('004_participant_profiles_and_resumes');
      rawDb
        .prepare(`UPDATE schema_migrations SET name = ? WHERE version = 5`)
        .run('005_conflicting_answers_migration');
      expect(() => runSqliteMigrations(rawDb)).toThrow(/collision|mismatch/i);

      // Restore v5 name, then verify v6 collision also fails closed
      rawDb
        .prepare(`UPDATE schema_migrations SET name = ? WHERE version = 5`)
        .run('005_saved_answers');
      rawDb
        .prepare(`UPDATE schema_migrations SET name = ? WHERE version = 6`)
        .run('006_conflicting_openings_migration');
      expect(() => runSqliteMigrations(rawDb)).toThrow(/collision|mismatch/i);

      // Restore v6 name, then create a gap in persisted history (v1, v3..v6 recorded, v2 missing):
      // runner must fail closed before writing rather than silently skipping v2.
      rawDb
        .prepare(`UPDATE schema_migrations SET name = ? WHERE version = 6`)
        .run('006_openings_and_ready_set_snapshots');
      rawDb.prepare(`DELETE FROM schema_migrations WHERE version = 2`).run();
      const versionsBeforeGapCheck = getRecordedVersions(rawDb);
      expect(() => runSqliteMigrations(rawDb)).toThrow(/history gap|mismatch/i);
      expect(getRecordedVersions(rawDb)).toEqual(versionsBeforeGapCheck);
    } finally {
      rawDb.close();
    }
  });

  it('rolls back both schema changes and version update on failure for every migration', () => {
    expect(SQLITE_MIGRATIONS.length).toBeGreaterThanOrEqual(2);
    for (const migration of SQLITE_MIGRATIONS) {
      const dbPath = createTempDbPath();
      const rawDb = new Database(dbPath);
      try {
        const priorVersion = migration.version - 1;
        if (priorVersion > 0) {
          runSqliteMigrations(rawDb, { targetVersion: priorVersion });
        }

        const objectsBefore = listSchemaObjects(rawDb);
        const versionsBefore = getRecordedVersions(rawDb);
        const eventColsBefore = objectsBefore.some(
          (o) => o.type === 'table' && o.name === 'application_record_events',
        )
          ? listColumns(rawDb, 'application_record_events')
          : [];

        expect(() =>
          runSqliteMigrations(rawDb, {
            targetVersion: migration.version,
            afterMigrationStep: (version) => {
              if (version === migration.version) {
                throw new Error(`Simulated failure during migration ${String(version)}`);
              }
            },
          }),
        ).toThrow(`Simulated failure during migration ${String(migration.version)}`);

        expect(getRecordedVersions(rawDb)).toEqual(versionsBefore);
        expect(listSchemaObjects(rawDb)).toEqual(objectsBefore);
        if (eventColsBefore.length > 0) {
          expect(listColumns(rawDb, 'application_record_events')).toEqual(eventColsBefore);
        }
      } finally {
        rawDb.close();
      }
    }
  });
});
