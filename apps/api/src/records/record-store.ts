import { createHash, randomBytes } from 'node:crypto';
import {
  applicationRecordEventSchema,
  applicationRecordSchema,
  canUpdatePostingFacts,
  isValidRecordTransition,
  recordStatusSchema,
  saveLeadInputSchema,
  transitionRecordInputSchema,
  type ApplicationRecord,
  type ApplicationRecordEvent,
  type DashboardCounts,
  type NormalizedSaveLeadInput,
  type NormalizedTransitionRecordInput,
  type ParticipantId,
  type PostingId,
  type RecordErrorCode,
  type RecordId,
  type RecordListFilter,
  type RecordMutationResult,
  type SaveLeadInput,
  type TransitionRecordInput,
} from '@tapjob/shared';
import type Database from 'better-sqlite3';
import { z, ZodError } from 'zod';

export class RecordStoreError extends Error {
  public readonly code: RecordErrorCode;

  public constructor(code: RecordErrorCode, message: string) {
    super(message);
    this.name = 'RecordStoreError';
    this.code = code;
  }
}

export interface RecordsPublicInterface {
  saveLead(input: SaveLeadInput): RecordMutationResult;
  transitionRecord(input: TransitionRecordInput): RecordMutationResult;
  getRecordById(participantId: ParticipantId, recordId: RecordId): ApplicationRecord | null;
  getRecordByPosting(participantId: ParticipantId, postingId: PostingId): ApplicationRecord | null;
  listRecords(participantId: ParticipantId, filter?: RecordListFilter): ApplicationRecord[];
  listEvents(participantId: ParticipantId, recordId: RecordId): ApplicationRecordEvent[];
  listRecentEvents(participantId: ParticipantId, limit?: number): ApplicationRecordEvent[];
  getDashboardCounts(participantId: ParticipantId): DashboardCounts;
}

const recordRowSchema = z.object({
  id: z.string(),
  participant_id: z.string(),
  posting_id: z.string(),
  posting_version: z.string(),
  title: z.string(),
  employer: z.string(),
  status: z.string(),
  revision: z.number().int().positive(),
  is_simulated: z.number().int(),
  fit_summary: z.string().nullable(),
  source: z.string(),
  last_checked_at: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});

const eventRowSchema = z.object({
  id: z.string(),
  record_id: z.string(),
  participant_id: z.string(),
  revision: z.number().int().positive(),
  event_type: z.string(),
  from_status: z.string().nullable(),
  to_status: z.string(),
  operation_key: z.string(),
  dedupe_key: z.string().nullable(),
  metadata_json: z.string(),
  occurred_at: z.string(),
});

const idempotencyRowSchema = z.object({
  operation_kind: z.string(),
  payload_hash: z.string(),
  response_json: z.string(),
});

const storedResponseSchema = z.object({
  record: applicationRecordSchema,
  event: applicationRecordEventSchema,
});

const statusCountRowSchema = z.object({
  status: recordStatusSchema,
  count: z.number().int().nonnegative(),
});

function compareCodeUnits(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, entryVal]) => entryVal !== undefined)
      .sort(([a], [b]) => compareCodeUnits(a, b));
    const sorted: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      sorted[k] = canonicalize(v);
    }
    return sorted;
  }
  return value;
}

function hashPayload(value: unknown): string {
  const serialized = JSON.stringify(canonicalize(value));
  return createHash('sha256').update(serialized).digest('hex');
}

function mapRecordRow(row: unknown): ApplicationRecord {
  const parsed = recordRowSchema.parse(row);
  return applicationRecordSchema.parse({
    id: parsed.id,
    participantId: parsed.participant_id,
    postingId: parsed.posting_id,
    postingVersion: parsed.posting_version,
    title: parsed.title,
    employer: parsed.employer,
    status: parsed.status,
    revision: parsed.revision,
    isSimulated: parsed.is_simulated === 1,
    fitSummary: parsed.fit_summary,
    source: parsed.source,
    lastCheckedAt: parsed.last_checked_at,
    createdAt: parsed.created_at,
    updatedAt: parsed.updated_at,
  });
}

function mapEventRow(row: unknown): ApplicationRecordEvent {
  const parsed = eventRowSchema.parse(row);
  const metadata: unknown = JSON.parse(parsed.metadata_json);
  return applicationRecordEventSchema.parse({
    id: parsed.id,
    recordId: parsed.record_id,
    participantId: parsed.participant_id,
    revision: parsed.revision,
    eventType: parsed.event_type,
    fromStatus: parsed.from_status,
    toStatus: parsed.to_status,
    operationKey: parsed.operation_key,
    dedupeKey: parsed.dedupe_key,
    metadata,
    occurredAt: parsed.occurred_at,
  });
}

function generateId(prefix: 'rec' | 'evt'): string {
  return `${prefix}_${randomBytes(12).toString('hex')}`;
}

export class SqliteRecordStore implements RecordsPublicInterface {
  public constructor(private readonly db: Database.Database) {}

  public saveLead(input: SaveLeadInput): RecordMutationResult {
    let validated: NormalizedSaveLeadInput;
    try {
      validated = saveLeadInputSchema.parse(input);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new RecordStoreError('VALIDATION_ERROR', error.message);
      }
      throw error;
    }

    const payloadHash = hashPayload({
      participantId: validated.participantId,
      postingId: validated.postingId,
      postingVersion: validated.postingVersion,
      title: validated.title,
      employer: validated.employer,
      status: validated.status,
      source: validated.source,
      fitSummary: validated.fitSummary,
      lastCheckedAt: validated.lastCheckedAt,
      metadata: validated.metadata,
    });

    const runTx = this.db.transaction((): RecordMutationResult => {
      const existingOp = this.findIdempotencyRecord(
        validated.participantId,
        validated.operationKey,
        'save_lead',
        payloadHash,
      );
      if (existingOp !== null) {
        return existingOp;
      }

      const duplicatePosting = this.db
        .prepare(
          `SELECT id FROM application_records WHERE participant_id = ? AND posting_id = ?`,
        )
        .get(validated.participantId, validated.postingId);
      if (duplicatePosting !== undefined) {
        throw new RecordStoreError(
          'DUPLICATE_POSTING',
          `A record already exists for posting ${validated.postingId}`,
        );
      }

      const now = new Date().toISOString();
      const checkedAt = validated.lastCheckedAt ?? now;
      const recordId = generateId('rec');
      const eventId = generateId('evt');
      const metadata = validated.metadata ?? {};
      const fitSummary = validated.fitSummary ?? null;

      this.db
        .prepare(
          `INSERT INTO application_records (
            id, participant_id, posting_id, posting_version, title, employer,
            status, revision, is_simulated, fit_summary, source,
            last_checked_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          recordId,
          validated.participantId,
          validated.postingId,
          validated.postingVersion,
          validated.title,
          validated.employer,
          validated.status,
          1,
          0,
          fitSummary,
          validated.source,
          checkedAt,
          now,
          now,
        );

      this.db
        .prepare(
          `INSERT INTO application_record_events (
            id, record_id, participant_id, revision, event_type, from_status,
            to_status, operation_key, dedupe_key, metadata_json, occurred_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          eventId,
          recordId,
          validated.participantId,
          1,
          'lead_saved',
          null,
          validated.status,
          validated.operationKey,
          null,
          JSON.stringify(metadata),
          now,
        );

      const recordRow = this.db
        .prepare(`SELECT * FROM application_records WHERE id = ? AND participant_id = ?`)
        .get(recordId, validated.participantId);
      const eventRow = this.db
        .prepare(`SELECT * FROM application_record_events WHERE id = ? AND participant_id = ?`)
        .get(eventId, validated.participantId);

      const record = mapRecordRow(recordRow);
      const event = mapEventRow(eventRow);

      this.db
        .prepare(
          `INSERT INTO application_record_idempotency (
            participant_id, operation_key, operation_kind, payload_hash,
            record_id, event_id, response_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          validated.participantId,
          validated.operationKey,
          'save_lead',
          payloadHash,
          record.id,
          event.id,
          JSON.stringify({ record, event }),
          now,
        );

      return { record, event, replayed: false };
    });

    return this.db.inTransaction ? runTx() : runTx.immediate();
  }

  public transitionRecord(input: TransitionRecordInput): RecordMutationResult {
    let validated: NormalizedTransitionRecordInput;
    try {
      validated = transitionRecordInputSchema.parse(input);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new RecordStoreError('VALIDATION_ERROR', error.message);
      }
      throw error;
    }

    const payloadHash = hashPayload({
      participantId: validated.participantId,
      recordId: validated.recordId,
      expectedRevision: validated.expectedRevision,
      eventType: validated.eventType,
      toStatus: validated.toStatus,
      dedupeKey: validated.dedupeKey,
      postingVersion: validated.postingVersion,
      title: validated.title,
      employer: validated.employer,
      fitSummary: validated.fitSummary,
      lastCheckedAt: validated.lastCheckedAt,
      occurredAt: validated.occurredAt,
      metadata: validated.metadata,
    });

    const runTx = this.db.transaction((): RecordMutationResult => {
      const existingOp = this.findIdempotencyRecord(
        validated.participantId,
        validated.operationKey,
        'transition_record',
        payloadHash,
      );
      if (existingOp !== null) {
        return existingOp;
      }

      const existingRow = this.db
        .prepare(`SELECT * FROM application_records WHERE id = ? AND participant_id = ?`)
        .get(validated.recordId, validated.participantId);

      if (existingRow === undefined) {
        throw new RecordStoreError(
          'NOT_FOUND',
          `Record ${validated.recordId} was not found for this participant`,
        );
      }

      const existing = mapRecordRow(existingRow);

      if (existing.revision !== validated.expectedRevision) {
        throw new RecordStoreError(
          'STALE_REVISION',
          `Expected revision ${String(validated.expectedRevision)}, found ${String(existing.revision)}`,
        );
      }

      if (!isValidRecordTransition(existing.status, validated.eventType, validated.toStatus)) {
        throw new RecordStoreError(
          'INVALID_TRANSITION',
          `Cannot apply ${validated.eventType} from ${existing.status} to ${validated.toStatus}`,
        );
      }

      if (validated.dedupeKey !== undefined) {
        const duplicateEvent = this.db
          .prepare(
            `SELECT id FROM application_record_events
             WHERE participant_id = ? AND record_id = ? AND dedupe_key = ?`,
          )
          .get(validated.participantId, validated.recordId, validated.dedupeKey);
        if (duplicateEvent !== undefined) {
          throw new RecordStoreError(
            'DUPLICATE_EVENT_DEDUPE_KEY',
            `An event with dedupe key ${validated.dedupeKey} already exists on record ${validated.recordId}`,
          );
        }
      }

      const now = new Date().toISOString();
      const occurredAt = validated.occurredAt ?? now;
      const nextRevision = existing.revision + 1;
      const nextIsSimulated =
        existing.isSimulated || validated.eventType === 'simulation_completed';
      const allowPostingUpdates = canUpdatePostingFacts(validated.eventType);
      const nextPostingVersion =
        allowPostingUpdates && validated.postingVersion !== undefined
          ? validated.postingVersion
          : existing.postingVersion;
      const nextTitle =
        allowPostingUpdates && validated.title !== undefined ? validated.title : existing.title;
      const nextEmployer =
        allowPostingUpdates && validated.employer !== undefined
          ? validated.employer
          : existing.employer;
      const nextFitSummary =
        allowPostingUpdates && validated.fitSummary !== undefined
          ? validated.fitSummary
          : existing.fitSummary;
      const nextLastCheckedAt =
        allowPostingUpdates && validated.lastCheckedAt !== undefined
          ? validated.lastCheckedAt
          : existing.lastCheckedAt;
      const eventId = generateId('evt');
      const metadata = validated.metadata ?? {};

      const updateResult = this.db
        .prepare(
          `UPDATE application_records
           SET posting_version = ?,
               title = ?,
               employer = ?,
               status = ?,
               revision = ?,
               is_simulated = ?,
               fit_summary = ?,
               last_checked_at = ?,
               updated_at = ?
           WHERE id = ? AND participant_id = ? AND revision = ?`,
        )
        .run(
          nextPostingVersion,
          nextTitle,
          nextEmployer,
          validated.toStatus,
          nextRevision,
          nextIsSimulated ? 1 : 0,
          nextFitSummary,
          nextLastCheckedAt,
          now,
          validated.recordId,
          validated.participantId,
          existing.revision,
        );

      if (updateResult.changes !== 1) {
        throw new RecordStoreError(
          'STALE_REVISION',
          `Concurrent update detected on record ${validated.recordId}`,
        );
      }

      this.db
        .prepare(
          `INSERT INTO application_record_events (
            id, record_id, participant_id, revision, event_type, from_status,
            to_status, operation_key, dedupe_key, metadata_json, occurred_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          eventId,
          validated.recordId,
          validated.participantId,
          nextRevision,
          validated.eventType,
          existing.status,
          validated.toStatus,
          validated.operationKey,
          validated.dedupeKey ?? null,
          JSON.stringify(metadata),
          occurredAt,
        );

      const updatedRecordRow = this.db
        .prepare(`SELECT * FROM application_records WHERE id = ? AND participant_id = ?`)
        .get(validated.recordId, validated.participantId);
      const insertedEventRow = this.db
        .prepare(`SELECT * FROM application_record_events WHERE id = ? AND participant_id = ?`)
        .get(eventId, validated.participantId);

      const record = mapRecordRow(updatedRecordRow);
      const event = mapEventRow(insertedEventRow);

      this.db
        .prepare(
          `INSERT INTO application_record_idempotency (
            participant_id, operation_key, operation_kind, payload_hash,
            record_id, event_id, response_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          validated.participantId,
          validated.operationKey,
          'transition_record',
          payloadHash,
          record.id,
          event.id,
          JSON.stringify({ record, event }),
          now,
        );

      return { record, event, replayed: false };
    });

    return this.db.inTransaction ? runTx() : runTx.immediate();
  }

  public getRecordById(participantId: ParticipantId, recordId: RecordId): ApplicationRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM application_records WHERE participant_id = ? AND id = ?`)
      .get(participantId, recordId);
    return row === undefined ? null : mapRecordRow(row);
  }

  public getRecordByPosting(
    participantId: ParticipantId,
    postingId: PostingId,
  ): ApplicationRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM application_records WHERE participant_id = ? AND posting_id = ?`)
      .get(participantId, postingId);
    return row === undefined ? null : mapRecordRow(row);
  }

  public listRecords(participantId: ParticipantId, filter?: RecordListFilter): ApplicationRecord[] {
    const conditions: string[] = ['participant_id = ?'];
    const params: unknown[] = [participantId];

    if (filter?.statuses !== undefined && filter.statuses.length > 0) {
      const placeholders = filter.statuses.map(() => '?').join(', ');
      conditions.push(`status IN (${placeholders})`);
      params.push(...filter.statuses);
    } else if (filter?.includeDismissed === false) {
      conditions.push(`status != ?`);
      params.push('dismissed');
    }

    const sql = `SELECT * FROM application_records WHERE ${conditions.join(' AND ')} ORDER BY updated_at DESC, id ASC`;
    const rows = this.db.prepare(sql).all(...params);
    return rows.map(mapRecordRow);
  }

  public listEvents(participantId: ParticipantId, recordId: RecordId): ApplicationRecordEvent[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM application_record_events
         WHERE participant_id = ? AND record_id = ?
         ORDER BY revision ASC`,
      )
      .all(participantId, recordId);
    return rows.map(mapEventRow);
  }

  public listRecentEvents(participantId: ParticipantId, limit = 50): ApplicationRecordEvent[] {
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
    const rows = this.db
      .prepare(
        `SELECT * FROM application_record_events
         WHERE participant_id = ?
         ORDER BY occurred_at DESC, revision DESC
         LIMIT ?`,
      )
      .all(participantId, safeLimit);
    return rows.map(mapEventRow);
  }

  public getDashboardCounts(participantId: ParticipantId): DashboardCounts {
    const rows = this.db
      .prepare(
        `SELECT status, COUNT(*) AS count
         FROM application_records
         WHERE participant_id = ?
         GROUP BY status`,
      )
      .all(participantId);

    const counts = {
      total: 0,
      checkFirst: 0,
      ready: 0,
      dismissed: 0,
      filling: 0,
      needsYou: 0,
      readyForReview: 0,
      simulated: 0,
    };

    for (const rawRow of rows) {
      const parsed = statusCountRowSchema.parse(rawRow);
      counts.total += parsed.count;
      switch (parsed.status) {
        case 'check_first':
          counts.checkFirst = parsed.count;
          break;
        case 'ready':
          counts.ready = parsed.count;
          break;
        case 'dismissed':
          counts.dismissed = parsed.count;
          break;
        case 'filling':
          counts.filling = parsed.count;
          break;
        case 'needs_you':
          counts.needsYou = parsed.count;
          break;
        case 'ready_for_review':
          counts.readyForReview = parsed.count;
          break;
        case 'simulated':
          counts.simulated = parsed.count;
          break;
      }
    }

    return counts;
  }

  private findIdempotencyRecord(
    participantId: ParticipantId,
    operationKey: string,
    expectedKind: 'save_lead' | 'transition_record',
    expectedHash: string,
  ): RecordMutationResult | null {
    const row = this.db
      .prepare(
        `SELECT operation_kind, payload_hash, response_json
         FROM application_record_idempotency
         WHERE participant_id = ? AND operation_key = ?`,
      )
      .get(participantId, operationKey);

    if (row === undefined) {
      return null;
    }

    const parsed = idempotencyRowSchema.parse(row);
    if (parsed.operation_kind !== expectedKind || parsed.payload_hash !== expectedHash) {
      throw new RecordStoreError(
        'IDEMPOTENCY_CONFLICT',
        `Operation key ${operationKey} was already used with a different payload`,
      );
    }

    const stored: unknown = JSON.parse(parsed.response_json);
    const response = storedResponseSchema.parse(stored);
    return {
      record: response.record,
      event: response.event,
      replayed: true,
    };
  }
}
