import { createHash } from 'node:crypto';
import {
  answerMeaningKeySchema,
  AUTO_SAVE_EXPLANATION,
  classifyAnswerQuestion,
  deleteSavedAnswerInputSchema,
  detectSensitiveAnswerValue,
  editSavedAnswerInputSchema,
  operationKeySchema,
  ORDINARY_ANSWER_MEANINGS,
  recordAnswerUsageInputSchema,
  recordIdSchema,
  resolveAnswerInputSchema,
  savedAnswerSchema,
  submitAnswerInputSchema,
  type AnswerErrorCode,
  type AnswerMeaningKey,
  type AnswerOperationStatusResponse,
  type AnswerRevisionPin,
  type DeleteSavedAnswerInput,
  type EditSavedAnswerInput,
  type ListSavedAnswersResponse,
  type NormalizedSubmitAnswerInput,
  type OperationKey,
  type ParticipantId,
  type RecordAnswerUsageInput,
  type RecordId,
  type ResolveAnswerInput,
  type ResolveAnswerResponse,
  type SavedAnswer,
  type SubmitAnswerInput,
} from '@tapjob/shared';
import { z, ZodError } from 'zod';
import {
  tryCheckpointWalAfterScrub,
  type DatabaseConnection,
  type WalCheckpointOutcome,
} from '../database/index.js';

type SqliteDb = DatabaseConnection['db'];

export class AnswerStoreError extends Error {
  public readonly code: AnswerErrorCode;

  public constructor(code: AnswerErrorCode, message: string) {
    super(message);
    this.name = 'AnswerStoreError';
    this.code = code;
  }
}

export interface StoredSaveOutcome {
  readonly outcome: 'saved';
  readonly persisted: true;
  readonly answer: SavedAnswer;
  readonly replayed: boolean;
  readonly updatedExistingActive: boolean;
  readonly invalidatedRecordIds: readonly RecordId[];
}

export interface EphemeralAcceptOutcome {
  readonly outcome: 'accepted_once';
  readonly persisted: false;
  readonly meaningKey: AnswerMeaningKey | null;
  readonly canonicalQuestion: string | null;
  readonly shortLabel: string | null;
  readonly question: string;
  readonly value: string;
  readonly replayed: false;
}

export type StoreSubmitOutcome = StoredSaveOutcome | EphemeralAcceptOutcome;

export interface StoreEditOutcome {
  readonly answer: SavedAnswer;
  readonly replayed: boolean;
  readonly invalidatedRecordIds: readonly RecordId[];
}

export interface StoreDeleteOutcome {
  readonly meaningKey: AnswerMeaningKey;
  readonly deletedAt: string;
  readonly revision: number;
  readonly replayed: boolean;
  readonly invalidatedRecordIds: readonly RecordId[];
}

export interface AnswerSnapshotVerification {
  readonly valid: boolean;
  readonly staleMeanings: readonly AnswerMeaningKey[];
}

const savedAnswerRowSchema = z.object({
  participant_id: z.string(),
  meaning_key: answerMeaningKeySchema,
  status: z.enum(['active', 'deleted']),
  value: z.string().nullable(),
  revision: z.number().int().positive(),
  used_count: z.number().int().nonnegative(),
  last_confirmed_at: z.string().nullable(),
  deleted_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

type SavedAnswerRow = z.infer<typeof savedAnswerRowSchema>;

const idempotencyRowSchema = z.object({
  meaning_key: answerMeaningKeySchema,
  operation_kind: z.enum(['save', 'edit', 'delete', 'usage']),
  payload_hash: z.string(),
  result_revision: z.number().int().positive(),
  invalidated_record_ids_json: z.string(),
  redacted: z.number().int().min(0).max(1),
});

const recordIdArraySchema = z.array(recordIdSchema);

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
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

function parseInvalidatedRecordIds(rawJson: string): RecordId[] {
  const parsed: unknown = JSON.parse(rawJson);
  return recordIdArraySchema.parse(parsed);
}

function mapActiveRow(row: SavedAnswerRow): SavedAnswer {
  if (row.status !== 'active' || row.value === null || row.last_confirmed_at === null) {
    throw new AnswerStoreError('NOT_FOUND', 'Saved answer is not active.');
  }
  const def = ORDINARY_ANSWER_MEANINGS[row.meaning_key];
  return savedAnswerSchema.parse({
    meaningKey: row.meaning_key,
    canonicalQuestion: def.canonicalQuestion,
    shortLabel: def.shortLabel,
    value: row.value,
    revision: row.revision,
    usedCount: row.used_count,
    lastConfirmedAt: row.last_confirmed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export class SqliteAnswerStore {
  private readonly dbPath: string;

  public constructor(
    private readonly db: SqliteDb,
    dbPath = ':memory:',
  ) {
    this.dbPath = dbPath;
  }

  public runInTransaction<T>(fn: () => T): T {
    if (this.db.inTransaction) {
      return this.db.transaction(fn)();
    }
    return this.db.transaction(fn).immediate();
  }

  public runPostCommitWalHygiene(): WalCheckpointOutcome {
    return tryCheckpointWalAfterScrub(this.db, this.dbPath);
  }

  public setOperationInvalidatedRecordIds(
    participantId: ParticipantId,
    operationKey: OperationKey,
    invalidatedRecordIds: readonly RecordId[],
  ): void {
    this.db
      .prepare(
        `UPDATE saved_answer_idempotency
         SET invalidated_record_ids_json = ?
         WHERE participant_id = ? AND operation_key = ?`,
      )
      .run(JSON.stringify(invalidatedRecordIds), participantId, operationKey);
  }

  public listActiveAnswers(participantId: ParticipantId): ListSavedAnswersResponse {
    const rows = this.db
      .prepare(
        `SELECT * FROM saved_answers
         WHERE participant_id = ? AND status = 'active'
         ORDER BY updated_at DESC, meaning_key ASC`,
      )
      .all(participantId);

    return {
      answers: rows.map((raw) => mapActiveRow(savedAnswerRowSchema.parse(raw))),
      savingNotice: AUTO_SAVE_EXPLANATION,
    };
  }

  public getActiveAnswer(
    participantId: ParticipantId,
    meaningKey: AnswerMeaningKey,
  ): SavedAnswer | null {
    const raw = this.db
      .prepare(
        `SELECT * FROM saved_answers
         WHERE participant_id = ? AND meaning_key = ? AND status = 'active'`,
      )
      .get(participantId, meaningKey);
    if (raw === undefined) {
      return null;
    }
    return mapActiveRow(savedAnswerRowSchema.parse(raw));
  }

  public getOperationStatus(
    participantId: ParticipantId,
    rawOperationKey: string,
  ): AnswerOperationStatusResponse {
    const parsedKey = operationKeySchema.safeParse(rawOperationKey);
    if (!parsedKey.success) {
      throw new AnswerStoreError('VALIDATION_ERROR', 'Invalid operation key.');
    }

    const idempRow = this.getIdempotencyRow(participantId, parsedKey.data);
    if (idempRow === null) {
      return { status: 'not_found' };
    }

    const existing = this.getRow(participantId, idempRow.meaning_key);
    if (existing === null) {
      return { status: 'not_found' };
    }

    if (idempRow.redacted === 1 || existing.revision !== idempRow.result_revision) {
      return {
        status: 'superseded',
        operationKind: idempRow.operation_kind,
        meaningKey: idempRow.meaning_key,
        currentStatus: existing.status,
        currentRevision: existing.revision,
      };
    }

    return {
      status: 'committed',
      operationKind: idempRow.operation_kind,
      meaningKey: idempRow.meaning_key,
      revision: existing.revision,
      answer: existing.status === 'active' ? mapActiveRow(existing) : null,
      invalidatedRecordIds: parseInvalidatedRecordIds(idempRow.invalidated_record_ids_json),
    };
  }

  public verifyAnswerSnapshot(
    participantId: ParticipantId,
    pinnedRevisions: readonly AnswerRevisionPin[],
  ): AnswerSnapshotVerification {
    const staleMeanings: AnswerMeaningKey[] = [];
    for (const pin of pinnedRevisions) {
      const row = this.getRow(participantId, pin.meaningKey);
      if (row?.status !== 'active' || row.revision !== pin.revision) {
        staleMeanings.push(pin.meaningKey);
      }
    }
    return {
      valid: staleMeanings.length === 0,
      staleMeanings,
    };
  }

  public resolveAnswerForQuestion(
    participantId: ParticipantId,
    input: ResolveAnswerInput,
  ): ResolveAnswerResponse {
    let validated: ResolveAnswerInput;
    try {
      validated = resolveAnswerInputSchema.parse(input);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new AnswerStoreError('VALIDATION_ERROR', 'Provide a valid question.');
      }
      throw error;
    }

    const classification = classifyAnswerQuestion(validated.question, validated.context);
    if (classification.kind === 'rejected_sensitive') {
      return {
        outcome: 'rejected_sensitive',
        category: classification.category,
        message: classification.message,
      };
    }

    if (classification.kind === 'ask_user') {
      return {
        outcome: 'ask_user',
        reason: classification.reason,
        savingNotice: AUTO_SAVE_EXPLANATION,
        message: classification.message,
      };
    }

    const existing = this.getRow(participantId, classification.meaningKey);
    if (existing?.status === 'active') {
      return {
        outcome: 'reused',
        meaningKey: classification.meaningKey,
        canonicalQuestion: classification.canonicalQuestion,
        shortLabel: classification.shortLabel,
        answer: mapActiveRow(existing),
        savingNotice: AUTO_SAVE_EXPLANATION,
      };
    }

    return {
      outcome: 'ask_user',
      reason: 'not_saved',
      meaningKey: classification.meaningKey,
      canonicalQuestion: classification.canonicalQuestion,
      shortLabel: classification.shortLabel,
      currentRevision: existing?.revision ?? 0,
      savingNotice: AUTO_SAVE_EXPLANATION,
      message: 'No saved answer yet. Ask the participant and honor “Don’t save” before storing.',
    };
  }

  public submitAnswer(
    participantId: ParticipantId,
    input: SubmitAnswerInput,
  ): StoreSubmitOutcome {
    let validated: NormalizedSubmitAnswerInput;
    try {
      validated = submitAnswerInputSchema.parse(input);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new AnswerStoreError('VALIDATION_ERROR', 'Provide a valid question and answer.');
      }
      throw error;
    }

    const classification = classifyAnswerQuestion(validated.question, validated.context);
    if (classification.kind === 'rejected_sensitive') {
      throw new AnswerStoreError('SENSITIVE_REJECTED', classification.message);
    }

    const sensitiveValueCategory = detectSensitiveAnswerValue(validated.value);
    if (sensitiveValueCategory !== null) {
      throw new AnswerStoreError(
        'SENSITIVE_REJECTED',
        "Tapjob doesn't accept sensitive values in saved answers during this trial.",
      );
    }

    // Opt-out ("Don't save"): never write to durable storage, events, or idempotency tables.
    if (!validated.save) {
      if (classification.kind === 'matched') {
        if (validated.meaningKey !== undefined && validated.meaningKey !== classification.meaningKey) {
          throw new AnswerStoreError(
            'VALIDATION_ERROR',
            'Provided meaningKey does not match the classified question meaning.',
          );
        }
        return {
          outcome: 'accepted_once',
          persisted: false,
          meaningKey: classification.meaningKey,
          canonicalQuestion: classification.canonicalQuestion,
          shortLabel: classification.shortLabel,
          question: validated.question,
          value: validated.value,
          replayed: false,
        };
      }

      // Non-sensitive unmatched or changed question accepted explicitly one-off in memory,
      // with NO persistence and NO fabricated meaningKey.
      if (validated.meaningKey !== undefined) {
        throw new AnswerStoreError(
          'VALIDATION_ERROR',
          'Cannot attach a saved meaningKey to an unmatched or changed-condition question.',
        );
      }

      return {
        outcome: 'accepted_once',
        persisted: false,
        meaningKey: null,
        canonicalQuestion: null,
        shortLabel: null,
        question: validated.question,
        value: validated.value,
        replayed: false,
      };
    }

    // Persistent save requires an allowlisted ordinary meaning.
    if (classification.kind !== 'matched') {
      throw new AnswerStoreError('QUESTION_REQUIRES_CLARIFICATION', classification.message);
    }

    if (validated.meaningKey !== undefined && validated.meaningKey !== classification.meaningKey) {
      throw new AnswerStoreError(
        'VALIDATION_ERROR',
        'Provided meaningKey does not match the classified question meaning.',
      );
    }

    const meaningKey = classification.meaningKey;
    const payloadHash = hashPayload({
      meaningKey,
      value: validated.value,
      expectedRevision: validated.expectedRevision,
    });

    return this.runInTransaction((): StoredSaveOutcome => {
      const idempRow = this.getIdempotencyRow(participantId, validated.operationKey);
      const existing = this.getRow(participantId, meaningKey);

      if (idempRow !== null) {
        if (idempRow.redacted === 1) {
          throw new AnswerStoreError(
            'STALE_REPLAY',
            'This save operation was superseded by a newer edit or deletion and cannot be replayed.',
          );
        }
        if (
          idempRow.meaning_key !== meaningKey ||
          idempRow.operation_kind !== 'save' ||
          idempRow.payload_hash !== payloadHash
        ) {
          throw new AnswerStoreError(
            'IDEMPOTENCY_CONFLICT',
            'This operation key was already used with a different request.',
          );
        }
        if (existing?.status !== 'active' || existing.revision !== idempRow.result_revision) {
          throw new AnswerStoreError(
            'STALE_REPLAY',
            'This save operation is stale and cannot restore an earlier answer.',
          );
        }
        return {
          outcome: 'saved',
          persisted: true,
          answer: mapActiveRow(existing),
          replayed: true,
          updatedExistingActive: false,
          invalidatedRecordIds: parseInvalidatedRecordIds(idempRow.invalidated_record_ids_json),
        };
      }

      // Require explicit matching expectedRevision whenever a row already exists
      // (active OR deleted tombstone) so stale writes without a revision cannot
      // overwrite an active value or resurrect a deleted answer.
      if (existing !== null) {
        if (validated.expectedRevision === undefined) {
          throw new AnswerStoreError(
            'STALE_REVISION',
            'This answer already exists or was previously deleted. Refresh to obtain its current revision before saving.',
          );
        }
        if (validated.expectedRevision !== existing.revision) {
          throw new AnswerStoreError(
            'STALE_REVISION',
            `Expected revision ${String(validated.expectedRevision)}, found ${String(existing.revision)}.`,
          );
        }
      } else if (validated.expectedRevision !== undefined && validated.expectedRevision !== 0) {
        throw new AnswerStoreError(
          'STALE_REVISION',
          `Expected revision ${String(validated.expectedRevision)}, found 0.`,
        );
      }

      if (
        validated.observedAt !== undefined &&
        existing !== null &&
        existing.updated_at > validated.observedAt
      ) {
        throw new AnswerStoreError(
          'STALE_REPLAY',
          'This answer changed or was deleted after it was read.',
        );
      }

      const now = new Date().toISOString();
      const nextRevision = (existing?.revision ?? 0) + 1;
      const updatedExistingActive = existing?.status === 'active';

      if (existing === null) {
        this.db
          .prepare(
            `INSERT INTO saved_answers (
              participant_id, meaning_key, status, value, revision, used_count,
              last_confirmed_at, deleted_at, created_at, updated_at
            ) VALUES (?, ?, 'active', ?, ?, 0, ?, NULL, ?, ?)`,
          )
          .run(participantId, meaningKey, validated.value, nextRevision, now, now, now);
      } else {
        const nextUsedCount = existing.status === 'active' ? existing.used_count : 0;
        const updateRes = this.db
          .prepare(
            `UPDATE saved_answers
             SET status = 'active',
                 value = ?,
                 revision = ?,
                 used_count = ?,
                 last_confirmed_at = ?,
                 deleted_at = NULL,
                 updated_at = ?
             WHERE participant_id = ? AND meaning_key = ? AND revision = ?`,
          )
          .run(
            validated.value,
            nextRevision,
            nextUsedCount,
            now,
            now,
            participantId,
            meaningKey,
            existing.revision,
          );
        if (updateRes.changes !== 1) {
          throw new AnswerStoreError('STALE_REVISION', 'Concurrent update detected on saved answer.');
        }
      }

      this.redactPriorIdempotency(participantId, meaningKey);
      this.insertIdempotencyRow(
        participantId,
        validated.operationKey,
        meaningKey,
        'save',
        payloadHash,
        nextRevision,
        now,
      );

      const savedRow = this.getRow(participantId, meaningKey);
      if (savedRow === null) {
        throw new AnswerStoreError('NOT_FOUND', 'Saved answer row missing after commit.');
      }

      return {
        outcome: 'saved',
        persisted: true,
        answer: mapActiveRow(savedRow),
        replayed: false,
        updatedExistingActive,
        invalidatedRecordIds: [],
      };
    });
  }

  public editSavedAnswer(
    participantId: ParticipantId,
    meaningKey: AnswerMeaningKey,
    input: EditSavedAnswerInput,
  ): StoreEditOutcome {
    let validated: EditSavedAnswerInput;
    try {
      answerMeaningKeySchema.parse(meaningKey);
      validated = editSavedAnswerInputSchema.parse(input);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new AnswerStoreError('VALIDATION_ERROR', 'Enter a valid answer of 500 characters or fewer.');
      }
      throw error;
    }

    const sensitiveValueCategory = detectSensitiveAnswerValue(validated.value);
    if (sensitiveValueCategory !== null) {
      throw new AnswerStoreError(
        'SENSITIVE_REJECTED',
        "Tapjob doesn't accept sensitive values in saved answers during this trial.",
      );
    }

    const payloadHash = hashPayload({
      meaningKey,
      value: validated.value,
      expectedRevision: validated.expectedRevision,
    });

    return this.runInTransaction((): StoreEditOutcome => {
      const idempRow = this.getIdempotencyRow(participantId, validated.operationKey);
      const existing = this.getRow(participantId, meaningKey);

      if (idempRow !== null) {
        if (idempRow.redacted === 1) {
          throw new AnswerStoreError(
            'STALE_REPLAY',
            'This edit operation was superseded by a newer change or deletion and cannot be replayed.',
          );
        }
        if (
          idempRow.meaning_key !== meaningKey ||
          idempRow.operation_kind !== 'edit' ||
          idempRow.payload_hash !== payloadHash
        ) {
          throw new AnswerStoreError(
            'IDEMPOTENCY_CONFLICT',
            'This operation key was already used with a different request.',
          );
        }
        if (existing?.status !== 'active' || existing.revision !== idempRow.result_revision) {
          throw new AnswerStoreError(
            'STALE_REPLAY',
            'This edit operation is stale and cannot restore an earlier answer.',
          );
        }
        return {
          answer: mapActiveRow(existing),
          replayed: true,
          invalidatedRecordIds: parseInvalidatedRecordIds(idempRow.invalidated_record_ids_json),
        };
      }

      if (existing?.status !== 'active') {
        throw new AnswerStoreError('NOT_FOUND', 'Saved answer was not found.');
      }

      if (existing.revision !== validated.expectedRevision) {
        throw new AnswerStoreError(
          'STALE_REVISION',
          `Expected revision ${String(validated.expectedRevision)}, found ${String(existing.revision)}.`,
        );
      }

      const now = new Date().toISOString();
      const nextRevision = existing.revision + 1;
      const updateResult = this.db
        .prepare(
          `UPDATE saved_answers
           SET value = ?,
               revision = ?,
               last_confirmed_at = ?,
               updated_at = ?
           WHERE participant_id = ? AND meaning_key = ? AND status = 'active' AND revision = ?`,
        )
        .run(
          validated.value,
          nextRevision,
          now,
          now,
          participantId,
          meaningKey,
          existing.revision,
        );

      if (updateResult.changes !== 1) {
        throw new AnswerStoreError('STALE_REVISION', 'Concurrent update detected on saved answer.');
      }

      this.redactPriorIdempotency(participantId, meaningKey);
      this.insertIdempotencyRow(
        participantId,
        validated.operationKey,
        meaningKey,
        'edit',
        payloadHash,
        nextRevision,
        now,
      );

      const updatedRow = this.getRow(participantId, meaningKey);
      if (updatedRow === null) {
        throw new AnswerStoreError('NOT_FOUND', 'Saved answer missing after update.');
      }

      return {
        answer: mapActiveRow(updatedRow),
        replayed: false,
        invalidatedRecordIds: [],
      };
    });
  }

  public deleteSavedAnswer(
    participantId: ParticipantId,
    meaningKey: AnswerMeaningKey,
    input: DeleteSavedAnswerInput,
  ): StoreDeleteOutcome {
    let validated: DeleteSavedAnswerInput;
    try {
      answerMeaningKeySchema.parse(meaningKey);
      validated = deleteSavedAnswerInputSchema.parse(input);
    } catch (error) {
      if (error instanceof ZodError) {
        const missingConfirm = error.issues.some((issue) => issue.path.includes('confirmed'));
        throw new AnswerStoreError(
          missingConfirm ? 'CONFIRMATION_REQUIRED' : 'VALIDATION_ERROR',
          missingConfirm
            ? 'Confirm deletion before removing a saved answer.'
            : 'Invalid deletion request.',
        );
      }
      throw error;
    }

    const payloadHash = hashPayload({
      meaningKey,
      expectedRevision: validated.expectedRevision,
      confirmed: true,
    });

    return this.runInTransaction((): StoreDeleteOutcome => {
      const idempRow = this.getIdempotencyRow(participantId, validated.operationKey);
      const existing = this.getRow(participantId, meaningKey);

      if (idempRow !== null) {
        if (idempRow.redacted === 1) {
          throw new AnswerStoreError(
            'STALE_REPLAY',
            'This deletion was superseded by a newer saved answer.',
          );
        }
        if (
          idempRow.meaning_key !== meaningKey ||
          idempRow.operation_kind !== 'delete' ||
          idempRow.payload_hash !== payloadHash
        ) {
          throw new AnswerStoreError(
            'IDEMPOTENCY_CONFLICT',
            'This operation key was already used with a different request.',
          );
        }
        if (
          existing?.status !== 'deleted' ||
          existing.deleted_at === null ||
          existing.revision !== idempRow.result_revision
        ) {
          throw new AnswerStoreError(
            'STALE_REPLAY',
            'This deletion is stale relative to the current answer revision.',
          );
        }
        return {
          meaningKey,
          deletedAt: existing.deleted_at,
          revision: existing.revision,
          replayed: true,
          invalidatedRecordIds: parseInvalidatedRecordIds(idempRow.invalidated_record_ids_json),
        };
      }

      if (existing?.status !== 'active') {
        throw new AnswerStoreError('NOT_FOUND', 'Saved answer was not found.');
      }

      if (existing.revision !== validated.expectedRevision) {
        throw new AnswerStoreError(
          'STALE_REVISION',
          `Expected revision ${String(validated.expectedRevision)}, found ${String(existing.revision)}.`,
        );
      }

      const now = new Date().toISOString();
      const nextRevision = existing.revision + 1;
      const updateResult = this.db
        .prepare(
          `UPDATE saved_answers
           SET status = 'deleted',
               value = NULL,
               used_count = 0,
               last_confirmed_at = NULL,
               deleted_at = ?,
               revision = ?,
               updated_at = ?
           WHERE participant_id = ? AND meaning_key = ? AND status = 'active' AND revision = ?`,
        )
        .run(now, nextRevision, now, participantId, meaningKey, existing.revision);

      if (updateResult.changes !== 1) {
        throw new AnswerStoreError('STALE_REVISION', 'Concurrent update detected during deletion.');
      }

      // Scrub all prior save/edit idempotency hashes so neither values nor hashes survive deletion.
      this.redactPriorIdempotency(participantId, meaningKey);
      this.insertIdempotencyRow(
        participantId,
        validated.operationKey,
        meaningKey,
        'delete',
        payloadHash,
        nextRevision,
        now,
      );

      return {
        meaningKey,
        deletedAt: now,
        revision: nextRevision,
        replayed: false,
        invalidatedRecordIds: [],
      };
    });
  }

  public recordUsage(
    participantId: ParticipantId,
    input: RecordAnswerUsageInput,
  ): { readonly answer: SavedAnswer; readonly replayed: boolean } {
    let validated: RecordAnswerUsageInput;
    try {
      validated = recordAnswerUsageInputSchema.parse(input);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new AnswerStoreError('VALIDATION_ERROR', 'Invalid usage update.');
      }
      throw error;
    }

    const payloadHash = hashPayload({
      meaningKey: validated.meaningKey,
      expectedRevision: validated.expectedRevision,
    });

    return this.runInTransaction(() => {
      const idempRow = this.getIdempotencyRow(participantId, validated.operationKey);
      const existing = this.getRow(participantId, validated.meaningKey);

      if (idempRow !== null) {
        if (idempRow.redacted === 1) {
          throw new AnswerStoreError('STALE_REPLAY', 'This usage update is stale.');
        }
        if (
          idempRow.meaning_key !== validated.meaningKey ||
          idempRow.operation_kind !== 'usage' ||
          idempRow.payload_hash !== payloadHash
        ) {
          throw new AnswerStoreError('IDEMPOTENCY_CONFLICT', 'Operation key payload conflict.');
        }
        if (existing?.status !== 'active') {
          throw new AnswerStoreError('STALE_REPLAY', 'Saved answer is no longer active.');
        }
        return { answer: mapActiveRow(existing), replayed: true };
      }

      if (existing?.status !== 'active') {
        throw new AnswerStoreError('NOT_FOUND', 'Saved answer was not found.');
      }
      if (existing.revision !== validated.expectedRevision) {
        throw new AnswerStoreError(
          'STALE_REVISION',
          `Expected revision ${String(validated.expectedRevision)}, found ${String(existing.revision)}.`,
        );
      }

      const now = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE saved_answers
           SET used_count = used_count + 1,
               updated_at = ?
           WHERE participant_id = ? AND meaning_key = ? AND status = 'active' AND revision = ?`,
        )
        .run(now, participantId, validated.meaningKey, existing.revision);

      this.insertIdempotencyRow(
        participantId,
        validated.operationKey,
        validated.meaningKey,
        'usage',
        payloadHash,
        existing.revision,
        now,
      );

      const updated = this.getRow(participantId, validated.meaningKey);
      if (updated === null) {
        throw new AnswerStoreError('NOT_FOUND', 'Saved answer missing after usage update.');
      }
      return { answer: mapActiveRow(updated), replayed: false };
    });
  }

  private getRow(
    participantId: ParticipantId,
    meaningKey: AnswerMeaningKey,
  ): SavedAnswerRow | null {
    const raw = this.db
      .prepare(`SELECT * FROM saved_answers WHERE participant_id = ? AND meaning_key = ?`)
      .get(participantId, meaningKey);
    if (raw === undefined) {
      return null;
    }
    return savedAnswerRowSchema.parse(raw);
  }

  private getIdempotencyRow(participantId: ParticipantId, operationKey: string) {
    const raw = this.db
      .prepare(
        `SELECT meaning_key, operation_kind, payload_hash, result_revision, invalidated_record_ids_json, redacted
         FROM saved_answer_idempotency
         WHERE participant_id = ? AND operation_key = ?`,
      )
      .get(participantId, operationKey);
    if (raw === undefined) {
      return null;
    }
    return idempotencyRowSchema.parse(raw);
  }

  private redactPriorIdempotency(
    participantId: ParticipantId,
    meaningKey: AnswerMeaningKey,
  ): void {
    this.db
      .prepare(
        `UPDATE saved_answer_idempotency
         SET payload_hash = 'REDACTED',
             redacted = 1
         WHERE participant_id = ? AND meaning_key = ?`,
      )
      .run(participantId, meaningKey);
  }

  private insertIdempotencyRow(
    participantId: ParticipantId,
    operationKey: string,
    meaningKey: AnswerMeaningKey,
    operationKind: 'save' | 'edit' | 'delete' | 'usage',
    payloadHash: string,
    resultRevision: number,
    createdAt: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO saved_answer_idempotency (
          participant_id, operation_key, meaning_key, operation_kind,
          payload_hash, result_revision, invalidated_record_ids_json, redacted, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, '[]', 0, ?)`,
      )
      .run(
        participantId,
        operationKey,
        meaningKey,
        operationKind,
        payloadHash,
        resultRevision,
        createdAt,
      );
  }
}
