import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';

export interface SqliteMigration {
  readonly version: number;
  readonly name: string;
  readonly up: (db: Database.Database) => void;
}

export interface MigrationRunOptions {
  readonly targetVersion?: number;
  readonly afterMigrationStep?: (version: number, db: Database.Database) => void;
}

export interface DatabaseConnection {
  readonly db: Database.Database;
  readonly path: string;
  getSchemaVersion(): number;
  checkHealth(): { ok: boolean; schemaVersion: number };
  close(): void;
}

const maxVersionRowSchema = z.object({
  version: z.number().int().nonnegative().nullable(),
});

const pingRowSchema = z.object({
  ok: z.literal(1),
});

export const SQLITE_MIGRATIONS: readonly SqliteMigration[] = [
  {
    version: 1,
    name: '001_initial_records',
    up: (db) => {
      db.exec(`
        CREATE TABLE application_records (
          id TEXT PRIMARY KEY,
          participant_id TEXT NOT NULL,
          posting_id TEXT NOT NULL,
          posting_version TEXT NOT NULL,
          title TEXT NOT NULL,
          employer TEXT NOT NULL,
          status TEXT NOT NULL,
          revision INTEGER NOT NULL CHECK (revision >= 1),
          is_simulated INTEGER NOT NULL DEFAULT 0 CHECK (is_simulated IN (0, 1)),
          fit_summary TEXT,
          source TEXT NOT NULL,
          last_checked_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(participant_id, posting_id)
        );

        CREATE TABLE application_record_events (
          id TEXT PRIMARY KEY,
          record_id TEXT NOT NULL,
          participant_id TEXT NOT NULL,
          revision INTEGER NOT NULL CHECK (revision >= 1),
          event_type TEXT NOT NULL,
          from_status TEXT,
          to_status TEXT NOT NULL,
          operation_key TEXT NOT NULL,
          metadata_json TEXT NOT NULL,
          occurred_at TEXT NOT NULL,
          FOREIGN KEY (record_id) REFERENCES application_records(id) ON DELETE RESTRICT,
          UNIQUE(record_id, revision)
        );

        CREATE TABLE application_record_idempotency (
          participant_id TEXT NOT NULL,
          operation_key TEXT NOT NULL,
          operation_kind TEXT NOT NULL,
          payload_hash TEXT NOT NULL,
          record_id TEXT NOT NULL,
          event_id TEXT NOT NULL,
          response_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (participant_id, operation_key)
        );
      `);
    },
  },
  {
    version: 2,
    name: '002_event_dedupe_and_query_indexes',
    up: (db) => {
      db.exec(`
        ALTER TABLE application_record_events ADD COLUMN dedupe_key TEXT;

        CREATE UNIQUE INDEX idx_record_events_owner_dedupe
          ON application_record_events(participant_id, record_id, dedupe_key)
          WHERE dedupe_key IS NOT NULL;

        CREATE INDEX idx_records_owner_status_updated
          ON application_records(participant_id, status, updated_at DESC);

        CREATE INDEX idx_record_events_owner_occurred
          ON application_record_events(participant_id, occurred_at DESC, revision DESC);
      `);
    },
  },
] as const;

function configurePragmas(db: Database.Database, dbPath: string): void {
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  if (dbPath !== ':memory:') {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }
}

export function getSqliteSchemaVersion(db: Database.Database): number {
  const tableExists = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`,
    )
    .get();
  if (!tableExists) {
    return 0;
  }

  const row = db.prepare(`SELECT MAX(version) AS version FROM schema_migrations`).get();
  const parsed = maxVersionRowSchema.parse(row);
  return parsed.version ?? 0;
}

export function runSqliteMigrations(
  db: Database.Database,
  options?: MigrationRunOptions,
): number {
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  const latestAvailable = SQLITE_MIGRATIONS[SQLITE_MIGRATIONS.length - 1]?.version ?? 0;
  const targetVersion = options?.targetVersion ?? latestAvailable;
  let currentVersion = getSqliteSchemaVersion(db);

  for (const migration of SQLITE_MIGRATIONS) {
    if (migration.version <= currentVersion) {
      continue;
    }
    if (migration.version > targetVersion) {
      break;
    }

    const applyMigration = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      migration.up(db);
      db.prepare(
        `INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`,
      ).run(migration.version, migration.name, new Date().toISOString());
      options?.afterMigrationStep?.(migration.version, db);
    });

    applyMigration.immediate();
    currentVersion = migration.version;
  }

  return currentVersion;
}

export function openSqliteDatabase(dbPath: string): DatabaseConnection {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  try {
    configurePragmas(db, dbPath);
    runSqliteMigrations(db);
  } catch (error) {
    db.close();
    throw error;
  }

  return {
    db,
    path: dbPath,
    getSchemaVersion(): number {
      return getSqliteSchemaVersion(db);
    },
    checkHealth(): { ok: boolean; schemaVersion: number } {
      try {
        const ping = db.prepare('SELECT 1 AS ok').get();
        pingRowSchema.parse(ping);
        return {
          ok: true,
          schemaVersion: getSqliteSchemaVersion(db),
        };
      } catch {
        return {
          ok: false,
          schemaVersion: 0,
        };
      }
    },
    close(): void {
      if (db.open) {
        db.close();
      }
    },
  };
}
