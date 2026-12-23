import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';

export type SqliteDatabase = Database.Database;

export interface SqliteMigration {
  readonly version: number;
  readonly name: string;
  readonly up: (db: Database.Database) => void;
}

export interface MigrationRunOptions {
  readonly targetVersion?: number;
  readonly afterMigrationStep?: (version: number, db: Database.Database) => void;
  readonly migrations?: readonly SqliteMigration[];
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

const appliedMigrationRowSchema = z.object({
  version: z.number().int().positive(),
  name: z.string(),
});

const pingRowSchema = z.object({
  ok: z.literal(1),
});

export interface WalCheckpointOutcome {
  readonly attempted: boolean;
  readonly busy: boolean;
  readonly logFrames: number;
  readonly checkpointedFrames: number;
}

const walCheckpointRowSchema = z.object({
  busy: z.number().int(),
  log: z.number().int(),
  checkpointed: z.number().int(),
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
  {
    version: 3,
    name: '003_identity_accounts_invitations_sessions',
    up: (db) => {
      db.exec(`
        CREATE TABLE accounts (
          participant_id TEXT PRIMARY KEY,
          auth_provider TEXT NOT NULL CHECK (auth_provider IN ('google', 'fake')),
          google_sub TEXT NOT NULL,
          email TEXT NOT NULL,
          display_name TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('participant', 'operator')),
          status TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
          invited_by_participant_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_sign_in_at TEXT,
          UNIQUE(auth_provider, google_sub),
          FOREIGN KEY (invited_by_participant_id) REFERENCES accounts(participant_id) ON DELETE RESTRICT
        );

        CREATE TABLE invitations (
          id TEXT PRIMARY KEY,
          auth_provider TEXT NOT NULL CHECK (auth_provider IN ('google', 'fake')),
          token_hash TEXT NOT NULL UNIQUE,
          operation_key TEXT,
          label TEXT,
          created_by_participant_id TEXT NOT NULL,
          redeemed_by_participant_id TEXT,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          redeemed_at TEXT,
          revoked_at TEXT,
          FOREIGN KEY (created_by_participant_id) REFERENCES accounts(participant_id) ON DELETE RESTRICT,
          FOREIGN KEY (redeemed_by_participant_id) REFERENCES accounts(participant_id) ON DELETE RESTRICT
        );

        CREATE TABLE web_sessions (
          id TEXT PRIMARY KEY,
          auth_provider TEXT NOT NULL CHECK (auth_provider IN ('google', 'fake')),
          token_hash TEXT NOT NULL UNIQUE,
          csrf_token TEXT NOT NULL,
          participant_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          last_seen_at TEXT NOT NULL,
          revoked_at TEXT,
          FOREIGN KEY (participant_id) REFERENCES accounts(participant_id) ON DELETE RESTRICT
        );

        CREATE TABLE oauth_transactions (
          state_hash TEXT PRIMARY KEY,
          auth_provider TEXT NOT NULL CHECK (auth_provider IN ('google', 'fake')),
          tx_cookie_hash TEXT NOT NULL,
          nonce TEXT NOT NULL,
          code_verifier TEXT NOT NULL,
          flow TEXT NOT NULL CHECK (flow IN ('signin', 'redeem')),
          invitation_token_hash TEXT,
          return_to TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          consumed_at TEXT
        );

        CREATE TABLE invite_resumes (
          handle_hash TEXT PRIMARY KEY,
          auth_provider TEXT NOT NULL CHECK (auth_provider IN ('google', 'fake')),
          invitation_token_hash TEXT NOT NULL,
          return_to TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        );

        CREATE INDEX idx_invitations_created_by
          ON invitations(auth_provider, created_by_participant_id, created_at DESC);

        CREATE UNIQUE INDEX idx_invitations_owner_operation_key
          ON invitations(auth_provider, created_by_participant_id, operation_key)
          WHERE operation_key IS NOT NULL;

        CREATE INDEX idx_web_sessions_participant
          ON web_sessions(auth_provider, participant_id, revoked_at, expires_at);

        CREATE INDEX idx_oauth_transactions_expires
          ON oauth_transactions(expires_at);

        CREATE INDEX idx_invite_resumes_expires
          ON invite_resumes(expires_at);
      `);
    },
  },
  {
    version: 4,
    name: '004_participant_profiles_and_resumes',
    up: (db) => {
      db.exec(`
        CREATE TABLE participant_profiles (
          participant_id TEXT PRIMARY KEY,
          first_name TEXT NOT NULL DEFAULT '',
          experience_summary TEXT NOT NULL DEFAULT '',
          desired_roles TEXT NOT NULL DEFAULT '',
          location TEXT NOT NULL DEFAULT '',
          workplace_modes_json TEXT NOT NULL DEFAULT '[]',
          relocation TEXT CHECK (relocation IS NULL OR relocation IN ('no', 'maybe', 'yes')),
          must_haves_json TEXT NOT NULL DEFAULT '[]',
          current_step TEXT NOT NULL DEFAULT 'name',
          completed_steps_json TEXT NOT NULL DEFAULT '[]',
          setup_completed_at TEXT,
          revision INTEGER NOT NULL CHECK (revision >= 1),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE participant_resume_metadata (
          id TEXT PRIMARY KEY,
          participant_id TEXT NOT NULL UNIQUE,
          file_name TEXT NOT NULL,
          content_type TEXT NOT NULL CHECK (content_type = 'application/pdf'),
          byte_size INTEGER NOT NULL CHECK (byte_size > 0),
          sha256 TEXT NOT NULL,
          uploaded_at TEXT NOT NULL,
          FOREIGN KEY (participant_id) REFERENCES participant_profiles(participant_id) ON DELETE RESTRICT
        );

        CREATE TABLE participant_resume_blobs (
          resume_id TEXT PRIMARY KEY,
          participant_id TEXT NOT NULL UNIQUE,
          pdf_bytes BLOB NOT NULL,
          FOREIGN KEY (resume_id) REFERENCES participant_resume_metadata(id) ON DELETE CASCADE,
          FOREIGN KEY (participant_id) REFERENCES participant_profiles(participant_id) ON DELETE RESTRICT
        );

        CREATE TABLE profile_operation_idempotency (
          participant_id TEXT NOT NULL,
          operation_key TEXT NOT NULL,
          operation_kind TEXT NOT NULL,
          payload_hash TEXT NOT NULL,
          response_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (participant_id, operation_key)
        );
      `);
    },
  },
  {
    version: 5,
    name: '005_saved_answers',
    up: (db) => {
      db.exec(`
        CREATE TABLE saved_answers (
          participant_id TEXT NOT NULL,
          meaning_key TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('active', 'deleted')),
          value TEXT,
          revision INTEGER NOT NULL CHECK (revision >= 1),
          used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
          last_confirmed_at TEXT,
          deleted_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (participant_id, meaning_key),
          CHECK (
            (status = 'active' AND value IS NOT NULL AND length(trim(value)) > 0 AND deleted_at IS NULL AND last_confirmed_at IS NOT NULL)
            OR
            (status = 'deleted' AND value IS NULL AND deleted_at IS NOT NULL AND last_confirmed_at IS NULL)
          )
        );

        CREATE INDEX idx_saved_answers_owner_status_updated
          ON saved_answers(participant_id, status, updated_at DESC);

        CREATE TABLE saved_answer_idempotency (
          participant_id TEXT NOT NULL,
          operation_key TEXT NOT NULL,
          meaning_key TEXT NOT NULL,
          operation_kind TEXT NOT NULL CHECK (operation_kind IN ('save', 'edit', 'delete', 'usage')),
          payload_hash TEXT NOT NULL,
          result_revision INTEGER NOT NULL CHECK (result_revision >= 1),
          invalidated_record_ids_json TEXT NOT NULL DEFAULT '[]',
          redacted INTEGER NOT NULL DEFAULT 0 CHECK (redacted IN (0, 1)),
          created_at TEXT NOT NULL,
          PRIMARY KEY (participant_id, operation_key)
        );

        CREATE INDEX idx_saved_answer_idempotency_owner_meaning
          ON saved_answer_idempotency(participant_id, meaning_key);
      `);
    },
  },
  {
    version: 6,
    name: '006_openings_and_ready_set_snapshots',
    up: (db) => {
      db.exec(`
        CREATE TABLE opening_evaluations (
          record_id TEXT PRIMARY KEY,
          participant_id TEXT NOT NULL,
          posting_id TEXT NOT NULL,
          posting_version TEXT NOT NULL,
          profile_version TEXT NOT NULL,
          source TEXT NOT NULL,
          site_display TEXT NOT NULL,
          destination_url TEXT NOT NULL,
          posting_state TEXT NOT NULL,
          freshness TEXT NOT NULL,
          is_verified_opening INTEGER NOT NULL CHECK (is_verified_opening IN (0, 1)),
          pay_summary TEXT NOT NULL,
          location TEXT NOT NULL,
          schedule TEXT NOT NULL,
          fit_summary TEXT NOT NULL,
          fit_reasons_json TEXT NOT NULL,
          rule_checks_json TEXT NOT NULL,
          check_first_reasons_json TEXT NOT NULL,
          dismissed_at TEXT,
          dismissed_reason TEXT,
          checked_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (record_id) REFERENCES application_records(id) ON DELETE RESTRICT,
          UNIQUE(participant_id, posting_id)
        );

        CREATE INDEX idx_opening_evaluations_owner_updated
          ON opening_evaluations(participant_id, updated_at DESC);

        CREATE TABLE opening_search_runs (
          id TEXT PRIMARY KEY,
          participant_id TEXT NOT NULL,
          operation_key TEXT NOT NULL,
          payload_hash TEXT NOT NULL,
          profile_version TEXT NOT NULL,
          searched_at TEXT NOT NULL,
          response_json TEXT NOT NULL,
          UNIQUE(participant_id, operation_key)
        );

        CREATE INDEX idx_opening_search_runs_owner_time
          ON opening_search_runs(participant_id, searched_at DESC);

        CREATE TABLE ready_set_snapshots (
          id TEXT PRIMARY KEY,
          participant_id TEXT NOT NULL,
          scope TEXT NOT NULL CHECK (scope IN ('batch', 'single')),
          version INTEGER NOT NULL CHECK (version >= 1),
          status TEXT NOT NULL CHECK (status IN ('draft', 'reviewed', 'superseded')),
          profile_version TEXT NOT NULL,
          selection_hash TEXT NOT NULL,
          authorizes_completion INTEGER NOT NULL DEFAULT 0 CHECK (authorizes_completion = 0),
          handoff_prompt TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          reviewed_at TEXT
        );

        CREATE INDEX idx_ready_set_snapshots_owner_updated
          ON ready_set_snapshots(participant_id, updated_at DESC);

        CREATE TABLE ready_set_snapshot_items (
          snapshot_id TEXT NOT NULL,
          participant_id TEXT NOT NULL,
          record_id TEXT NOT NULL,
          posting_id TEXT NOT NULL,
          posting_version TEXT NOT NULL,
          record_revision INTEGER NOT NULL CHECK (record_revision >= 1),
          title TEXT NOT NULL,
          employer TEXT NOT NULL,
          pay_summary TEXT NOT NULL,
          location TEXT NOT NULL,
          schedule TEXT NOT NULL,
          disposition TEXT NOT NULL,
          original_disposition TEXT NOT NULL,
          reason TEXT NOT NULL,
          checked_at TEXT NOT NULL,
          position INTEGER NOT NULL,
          PRIMARY KEY (snapshot_id, record_id),
          FOREIGN KEY (snapshot_id) REFERENCES ready_set_snapshots(id) ON DELETE CASCADE,
          FOREIGN KEY (record_id) REFERENCES application_records(id) ON DELETE RESTRICT
        );

        CREATE INDEX idx_ready_set_snapshot_items_owner_pos
          ON ready_set_snapshot_items(snapshot_id, participant_id, position ASC);

        CREATE TABLE ready_set_snapshot_idempotency (
          participant_id TEXT NOT NULL,
          operation_key TEXT NOT NULL,
          operation_kind TEXT NOT NULL,
          payload_hash TEXT NOT NULL,
          snapshot_id TEXT NOT NULL,
          response_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (participant_id, operation_key)
        );
      `);
    },
  },
  {
    version: 7,
    name: '007_mcp_private_connection',
    up: (db) => {
      db.exec(`
        CREATE TABLE mcp_oauth_clients (
          auth_provider TEXT NOT NULL CHECK (auth_provider IN ('google', 'fake')),
          client_id TEXT NOT NULL,
          client_name TEXT NOT NULL,
          client_secret_hash TEXT,
          redirect_uris_json TEXT NOT NULL,
          allowed_scopes_json TEXT NOT NULL,
          allow_loopback_any_port INTEGER NOT NULL DEFAULT 0 CHECK (allow_loopback_any_port IN (0, 1)),
          is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (auth_provider, client_id)
        );

        CREATE TABLE mcp_consent_requests (
          resume_hash TEXT PRIMARY KEY,
          auth_provider TEXT NOT NULL CHECK (auth_provider IN ('google', 'fake')),
          client_id TEXT NOT NULL,
          redirect_uri TEXT NOT NULL,
          state TEXT,
          code_challenge TEXT NOT NULL,
          code_challenge_method TEXT NOT NULL CHECK (code_challenge_method = 'S256'),
          scopes_json TEXT NOT NULL,
          resource TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          consumed_at TEXT,
          decision TEXT CHECK (decision IN ('allow', 'deny')),
          participant_id TEXT,
          FOREIGN KEY (auth_provider, client_id) REFERENCES mcp_oauth_clients(auth_provider, client_id) ON DELETE RESTRICT,
          FOREIGN KEY (participant_id) REFERENCES accounts(participant_id) ON DELETE RESTRICT
        );

        CREATE TABLE mcp_grants (
          id TEXT PRIMARY KEY,
          auth_provider TEXT NOT NULL CHECK (auth_provider IN ('google', 'fake')),
          participant_id TEXT NOT NULL,
          client_id TEXT NOT NULL,
          resource TEXT NOT NULL,
          scopes_json TEXT NOT NULL,
          access_token_hash TEXT NOT NULL UNIQUE,
          access_expires_at TEXT NOT NULL,
          refresh_token_hash TEXT UNIQUE,
          refresh_expires_at TEXT,
          guidance_read_version INTEGER,
          last_used_at TEXT,
          last_readback_at TEXT,
          created_at TEXT NOT NULL,
          revoked_at TEXT,
          revocation_reason TEXT,
          FOREIGN KEY (participant_id) REFERENCES accounts(participant_id) ON DELETE RESTRICT,
          FOREIGN KEY (auth_provider, client_id) REFERENCES mcp_oauth_clients(auth_provider, client_id) ON DELETE RESTRICT
        );

        CREATE TABLE mcp_authorization_codes (
          code_hash TEXT PRIMARY KEY,
          auth_provider TEXT NOT NULL CHECK (auth_provider IN ('google', 'fake')),
          client_id TEXT NOT NULL,
          participant_id TEXT NOT NULL,
          redirect_uri TEXT NOT NULL,
          code_challenge TEXT NOT NULL,
          code_challenge_method TEXT NOT NULL CHECK (code_challenge_method = 'S256'),
          scopes_json TEXT NOT NULL,
          resource TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          consumed_at TEXT,
          issued_grant_id TEXT,
          FOREIGN KEY (auth_provider, client_id) REFERENCES mcp_oauth_clients(auth_provider, client_id) ON DELETE RESTRICT,
          FOREIGN KEY (participant_id) REFERENCES accounts(participant_id) ON DELETE RESTRICT,
          FOREIGN KEY (issued_grant_id) REFERENCES mcp_grants(id) ON DELETE RESTRICT
        );

        CREATE TABLE mcp_consumed_refresh_tokens (
          token_hash TEXT PRIMARY KEY,
          grant_id TEXT NOT NULL,
          auth_provider TEXT NOT NULL CHECK (auth_provider IN ('google', 'fake')),
          consumed_at TEXT NOT NULL,
          FOREIGN KEY (grant_id) REFERENCES mcp_grants(id) ON DELETE CASCADE
        );

        CREATE TABLE mcp_connection_preferences (
          participant_id TEXT PRIMARY KEY,
          auth_provider TEXT NOT NULL CHECK (auth_provider IN ('google', 'fake')),
          skipped_at TEXT,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (participant_id) REFERENCES accounts(participant_id) ON DELETE RESTRICT
        );

        CREATE TABLE mcp_runtime_guidance (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          version INTEGER NOT NULL CHECK (version >= 1),
          code_revision INTEGER NOT NULL DEFAULT 1 CHECK (code_revision >= 1),
          source_kind TEXT NOT NULL DEFAULT 'code_default' CHECK (source_kind IN ('code_default', 'runtime_override')),
          summary TEXT NOT NULL,
          instructions_json TEXT NOT NULL,
          outage_guidance TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          updated_by_participant_id TEXT
        );

        CREATE INDEX idx_mcp_grants_participant
          ON mcp_grants(auth_provider, participant_id, revoked_at, created_at DESC);

        CREATE INDEX idx_mcp_consent_requests_expires
          ON mcp_consent_requests(expires_at);

        CREATE INDEX idx_mcp_authorization_codes_expires
          ON mcp_authorization_codes(expires_at);
      `);
    },
  },
  {
    version: 8,
    name: '008_form_attempts',
    up: (db) => {
      db.exec(`
        CREATE TABLE form_attempts (
          id TEXT PRIMARY KEY,
          participant_id TEXT NOT NULL,
          record_id TEXT NOT NULL,
          snapshot_id TEXT NOT NULL,
          snapshot_version INTEGER NOT NULL CHECK (snapshot_version >= 1),
          posting_id TEXT NOT NULL,
          posting_version TEXT NOT NULL,
          posting_revision INTEGER NOT NULL CHECK (posting_revision >= 1),
          destination_url TEXT NOT NULL,
          attempt_ref TEXT UNIQUE,
          receipt_id TEXT UNIQUE,
          status TEXT NOT NULL CHECK (
            status IN (
              'preparing',
              'awaiting_submission',
              'paused',
              'review_ready',
              'completed_simulated',
              'cancelled',
              'superseded',
              'expired',
              'invalidated'
            )
          ),
          pause_reason TEXT,
          pause_message TEXT,
          missing_question_prompt TEXT,
          pdf_transfer_mode TEXT NOT NULL CHECK (
            pdf_transfer_mode IN (
              'restricted_original_transfer',
              'manual_chat_attachment',
              'unavailable'
            )
          ),
          pinned_profile_revision INTEGER NOT NULL CHECK (pinned_profile_revision >= 1),
          pinned_resume_id TEXT,
          pinned_resume_sha256 TEXT,
          pinned_resume_byte_length INTEGER CHECK (
            pinned_resume_byte_length IS NULL OR pinned_resume_byte_length > 0
          ),
          pinned_resume_filename TEXT,
          pinned_answer_revisions_json TEXT NOT NULL DEFAULT '{}',
          used_one_off_fields_json TEXT NOT NULL DEFAULT '[]',
          review_content_hash TEXT,
          fields_matched INTEGER CHECK (fields_matched IS NULL OR fields_matched IN (0, 1)),
          mismatched_fields_json TEXT NOT NULL DEFAULT '[]',
          pdf_bytes_matched INTEGER CHECK (pdf_bytes_matched IS NULL OR pdf_bytes_matched IN (0, 1)),
          pdf_filename_matched INTEGER CHECK (pdf_filename_matched IS NULL OR pdf_filename_matched IN (0, 1)),
          received_pdf_sha256 TEXT,
          received_pdf_byte_length INTEGER CHECK (
            received_pdf_byte_length IS NULL OR received_pdf_byte_length > 0
          ),
          supersedes_attempt_id TEXT,
          completion_intent_op_key TEXT,
          completion_intent_record_rev INTEGER CHECK (
            completion_intent_record_rev IS NULL OR completion_intent_record_rev >= 1
          ),
          completion_intent_content_hash TEXT,
          completion_intent_at TEXT,
          expires_at TEXT,
          verified_at TEXT,
          completed_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (record_id) REFERENCES application_records(id) ON DELETE RESTRICT,
          FOREIGN KEY (snapshot_id) REFERENCES ready_set_snapshots(id) ON DELETE RESTRICT,
          FOREIGN KEY (supersedes_attempt_id) REFERENCES form_attempts(id) ON DELETE RESTRICT
        );

        CREATE INDEX idx_form_attempts_owner_record
          ON form_attempts(participant_id, record_id, created_at DESC);

        CREATE INDEX idx_form_attempts_owner_status
          ON form_attempts(participant_id, status, updated_at DESC);

        CREATE UNIQUE INDEX idx_form_attempts_one_active_per_record
          ON form_attempts(participant_id, record_id)
          WHERE status IN ('preparing', 'awaiting_submission', 'paused', 'review_ready');

        CREATE TABLE form_attempt_idempotency (
          participant_id TEXT NOT NULL,
          operation_key TEXT NOT NULL,
          operation_kind TEXT NOT NULL CHECK (
            operation_kind IN (
              'start',
              'submit_verify',
              'pause',
              'resume',
              'restart',
              'cancel',
              'complete_simulation'
            )
          ),
          payload_hash TEXT NOT NULL,
          attempt_id TEXT NOT NULL,
          record_id TEXT NOT NULL,
          response_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (participant_id, operation_key)
        );

        CREATE INDEX idx_form_attempt_idempotency_owner_record
          ON form_attempt_idempotency(participant_id, record_id);
      `);
    },
  },
] as const;

function validateMigrationDefinitions(migrations: readonly SqliteMigration[]): void {
  if (migrations.length === 0) {
    throw new Error('SQLite migrations list must not be empty.');
  }
  const seenNames = new Set<string>();
  for (let i = 0; i < migrations.length; i += 1) {
    const migration = migrations[i];
    if (migration === undefined) {
      continue;
    }
    const expectedVersion = i + 1;
    if (!Number.isInteger(migration.version) || migration.version !== expectedVersion) {
      throw new Error(
        `SQLite migrations must have contiguous 1-based versions (expected v${String(expectedVersion)}, found v${String(migration.version)}).`,
      );
    }
    const trimmedName = migration.name.trim();
    if (trimmedName.length === 0) {
      throw new Error(`Migration v${String(migration.version)} must have a non-empty name.`);
    }
    if (seenNames.has(trimmedName)) {
      throw new Error(`Duplicate SQLite migration name: ${trimmedName}`);
    }
    seenNames.add(trimmedName);
  }
}

function verifyAppliedMigrations(
  db: Database.Database,
  migrations: readonly SqliteMigration[],
): number {
  const tableExists = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`,
    )
    .get();
  if (!tableExists) {
    return 0;
  }

  const rows = db
    .prepare(`SELECT version, name FROM schema_migrations ORDER BY version ASC`)
    .all();
  if (rows.length > migrations.length) {
    throw new Error(
      `Database records ${String(rows.length)} applied migrations, exceeding the ${String(migrations.length)} migrations defined in code.`,
    );
  }

  for (let i = 0; i < rows.length; i += 1) {
    const applied = appliedMigrationRowSchema.parse(rows[i]);
    const expected = migrations[i];
    if (expected === undefined) {
      throw new Error(
        `Database records unknown migration v${String(applied.version)} ("${applied.name}"); refusing to silently skip.`,
      );
    }
    if (applied.version !== expected.version) {
      throw new Error(
        `Persisted migration history gap or mismatch at position ${String(i + 1)}: expected v${String(expected.version)} ("${expected.name}"), found v${String(applied.version)} ("${applied.name}").`,
      );
    }
    if (applied.name !== expected.name) {
      throw new Error(
        `Migration version collision at v${String(applied.version)}: database recorded "${applied.name}" but code defines "${expected.name}".`,
      );
    }
  }

  return rows.length;
}

function configurePragmas(db: Database.Database, dbPath: string): void {
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('secure_delete = ON');
  if (dbPath !== ':memory:') {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }
}

/**
 * Best-effort post-commit WAL truncation for live-file hygiene after sensitive
 * deletion/redaction. Never runs inside an active transaction, never fails a
 * committed write when a concurrent reader pins an older snapshot, and does not
 * make OS/SSD wear-leveling or external backup erasure guarantees.
 */
export function tryCheckpointWalAfterScrub(
  db: Database.Database,
  dbPath: string,
): WalCheckpointOutcome {
  if (dbPath === ':memory:' || !db.open || db.inTransaction) {
    return {
      attempted: false,
      busy: false,
      logFrames: 0,
      checkpointedFrames: 0,
    };
  }

  try {
    const raw: unknown = db.pragma('wal_checkpoint(TRUNCATE)');
    const first: unknown = Array.isArray(raw) ? raw[0] : raw;
    const parsed = walCheckpointRowSchema.safeParse(first);
    if (!parsed.success) {
      return {
        attempted: true,
        busy: false,
        logFrames: 0,
        checkpointedFrames: 0,
      };
    }
    return {
      attempted: true,
      busy: parsed.data.busy !== 0,
      logFrames: parsed.data.log,
      checkpointedFrames: parsed.data.checkpointed,
    };
  } catch {
    return {
      attempted: true,
      busy: true,
      logFrames: 0,
      checkpointedFrames: 0,
    };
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
  const migrations = options?.migrations ?? SQLITE_MIGRATIONS;
  validateMigrationDefinitions(migrations);

  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  const latestAvailable = migrations[migrations.length - 1]?.version ?? 0;
  const targetVersion = options?.targetVersion ?? latestAvailable;
  let currentVersion = verifyAppliedMigrations(db, migrations);

  for (const migration of migrations) {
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
