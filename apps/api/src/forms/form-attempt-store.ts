import {
  answerMeaningKeySchema,
  formAttemptIdSchema,
  formAttemptLifecycleStatusSchema,
  formOrdinaryFieldNameSchema,
  formPauseReasonSchema,
  formPdfTransferModeSchema,
  parseParticipantId,
  parsePostingId,
  parseRecordId,
  parseResumeId,
  parseSnapshotId,
  type AnswerMeaningKey,
  type FormAttemptId,
  type FormAttemptLifecycleStatus,
  type FormOrdinaryFieldName,
  type FormPauseReason,
  type FormPdfTransferMode,
  type OperationKey,
  type ParticipantId,
  type PostingId,
  type RecordId,
  type ResumeId,
  type SnapshotId,
} from '@tapjob/shared';
import { z } from 'zod';
import { tryCheckpointWalAfterScrub, type SqliteDatabase } from '../database/index.js';
import { FormAttemptError } from './forms.types.js';

export type FormOperationKind =
  | 'start'
  | 'submit_verify'
  | 'pause'
  | 'resume'
  | 'restart'
  | 'cancel'
  | 'complete_simulation';

export interface StoredCompletionIntent {
  readonly operationKey: OperationKey;
  readonly expectedRecordRevision: number;
  readonly contentHash: string;
  readonly recordedAt: string;
}

export interface StoredFormAttemptRow {
  readonly id: FormAttemptId;
  readonly participantId: ParticipantId;
  readonly recordId: RecordId;
  readonly snapshotId: SnapshotId;
  readonly snapshotVersion: number;
  readonly postingId: PostingId;
  readonly postingVersion: string;
  readonly postingRevision: number;
  readonly destinationUrl: string;
  readonly attemptRef: string | null;
  readonly receiptId: string | null;
  readonly status: FormAttemptLifecycleStatus;
  readonly pauseReason: FormPauseReason | null;
  readonly pauseMessage: string | null;
  readonly missingQuestionPrompt: string | null;
  readonly pdfTransferMode: FormPdfTransferMode;
  readonly pinnedProfileRevision: number;
  readonly pinnedResumeId: ResumeId | null;
  readonly pinnedResumeSha256: string | null;
  readonly pinnedResumeByteLength: number | null;
  readonly pinnedResumeFilename: string | null;
  readonly pinnedAnswerRevisions: Partial<Record<AnswerMeaningKey, number>>;
  readonly usedOneOffFields: readonly FormOrdinaryFieldName[];
  readonly reviewContentHash: string | null;
  readonly fieldsMatched: boolean | null;
  readonly mismatchedFields: readonly FormOrdinaryFieldName[];
  readonly pdfBytesMatched: boolean | null;
  readonly pdfFilenameMatched: boolean | null;
  readonly receivedPdfSha256: string | null;
  readonly receivedPdfByteLength: number | null;
  readonly supersedesAttemptId: FormAttemptId | null;
  readonly completionIntent: StoredCompletionIntent | null;
  readonly expiresAt: string | null;
  readonly verifiedAt: string | null;
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const rawFormAttemptRowSchema = z.object({
  id: z.string(),
  participant_id: z.string(),
  record_id: z.string(),
  snapshot_id: z.string(),
  snapshot_version: z.number().int().positive(),
  posting_id: z.string(),
  posting_version: z.string(),
  posting_revision: z.number().int().positive(),
  destination_url: z.string(),
  attempt_ref: z.string().nullable(),
  receipt_id: z.string().nullable(),
  status: formAttemptLifecycleStatusSchema,
  pause_reason: formPauseReasonSchema.nullable(),
  pause_message: z.string().nullable(),
  missing_question_prompt: z.string().nullable(),
  pdf_transfer_mode: formPdfTransferModeSchema,
  pinned_profile_revision: z.number().int().positive(),
  pinned_resume_id: z.string().nullable(),
  pinned_resume_sha256: z.string().nullable(),
  pinned_resume_byte_length: z.number().int().positive().nullable(),
  pinned_resume_filename: z.string().nullable(),
  pinned_answer_revisions_json: z.string(),
  used_one_off_fields_json: z.string(),
  review_content_hash: z.string().nullable(),
  fields_matched: z.number().int().nullable(),
  mismatched_fields_json: z.string(),
  pdf_bytes_matched: z.number().int().nullable(),
  pdf_filename_matched: z.number().int().nullable(),
  received_pdf_sha256: z.string().nullable(),
  received_pdf_byte_length: z.number().int().positive().nullable(),
  supersedes_attempt_id: z.string().nullable(),
  completion_intent_op_key: z.string().nullable(),
  completion_intent_record_rev: z.number().int().positive().nullable(),
  completion_intent_content_hash: z.string().nullable(),
  completion_intent_at: z.string().nullable(),
  expires_at: z.string().nullable(),
  verified_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

const idempotencyRowSchema = z.object({
  operation_kind: z.string(),
  payload_hash: z.string(),
  attempt_id: z.string(),
  record_id: z.string(),
  response_json: z.string(),
});

const countRowSchema = z.object({
  count: z.number().int().nonnegative(),
});

const pinnedAnswerRevisionsSchema = z.partialRecord(
  answerMeaningKeySchema,
  z.number().int().positive(),
);
const ordinaryFieldListSchema = z.array(formOrdinaryFieldNameSchema);

function mapAttemptRow(raw: unknown): StoredFormAttemptRow {
  const row = rawFormAttemptRowSchema.parse(raw);
  return {
    id: formAttemptIdSchema.parse(row.id),
    participantId: parseParticipantId(row.participant_id),
    recordId: parseRecordId(row.record_id),
    snapshotId: parseSnapshotId(row.snapshot_id),
    snapshotVersion: row.snapshot_version,
    postingId: parsePostingId(row.posting_id),
    postingVersion: row.posting_version,
    postingRevision: row.posting_revision,
    destinationUrl: row.destination_url,
    attemptRef: row.attempt_ref,
    receiptId: row.receipt_id,
    status: row.status,
    pauseReason: row.pause_reason,
    pauseMessage: row.pause_message,
    missingQuestionPrompt: row.missing_question_prompt,
    pdfTransferMode: row.pdf_transfer_mode,
    pinnedProfileRevision: row.pinned_profile_revision,
    pinnedResumeId: row.pinned_resume_id !== null ? parseResumeId(row.pinned_resume_id) : null,
    pinnedResumeSha256: row.pinned_resume_sha256,
    pinnedResumeByteLength: row.pinned_resume_byte_length,
    pinnedResumeFilename: row.pinned_resume_filename,
    pinnedAnswerRevisions: pinnedAnswerRevisionsSchema.parse(
      JSON.parse(row.pinned_answer_revisions_json),
    ),
    usedOneOffFields: ordinaryFieldListSchema.parse(JSON.parse(row.used_one_off_fields_json)),
    reviewContentHash: row.review_content_hash,
    fieldsMatched: row.fields_matched === null ? null : row.fields_matched === 1,
    mismatchedFields: ordinaryFieldListSchema.parse(JSON.parse(row.mismatched_fields_json)),
    pdfBytesMatched: row.pdf_bytes_matched === null ? null : row.pdf_bytes_matched === 1,
    pdfFilenameMatched: row.pdf_filename_matched === null ? null : row.pdf_filename_matched === 1,
    receivedPdfSha256: row.received_pdf_sha256,
    receivedPdfByteLength: row.received_pdf_byte_length,
    supersedesAttemptId:
      row.supersedes_attempt_id !== null
        ? formAttemptIdSchema.parse(row.supersedes_attempt_id)
        : null,
    completionIntent:
      row.completion_intent_op_key !== null &&
      row.completion_intent_record_rev !== null &&
      row.completion_intent_content_hash !== null &&
      row.completion_intent_at !== null
        ? {
            operationKey: row.completion_intent_op_key as OperationKey,
            expectedRecordRevision: row.completion_intent_record_rev,
            contentHash: row.completion_intent_content_hash,
            recordedAt: row.completion_intent_at,
          }
        : null,
    expiresAt: row.expires_at,
    verifiedAt: row.verified_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface InsertFormAttemptParams {
  readonly id: FormAttemptId;
  readonly participantId: ParticipantId;
  readonly recordId: RecordId;
  readonly snapshotId: SnapshotId;
  readonly snapshotVersion: number;
  readonly postingId: PostingId;
  readonly postingVersion: string;
  readonly postingRevision: number;
  readonly destinationUrl: string;
  readonly attemptRef: string | null;
  readonly status: FormAttemptLifecycleStatus;
  readonly pauseReason: FormPauseReason | null;
  readonly pauseMessage: string | null;
  readonly missingQuestionPrompt: string | null;
  readonly pdfTransferMode: FormPdfTransferMode;
  readonly pinnedProfileRevision: number;
  readonly pinnedResumeId: ResumeId | null;
  readonly pinnedResumeSha256: string | null;
  readonly pinnedResumeByteLength: number | null;
  readonly pinnedResumeFilename: string | null;
  readonly pinnedAnswerRevisions: Partial<Record<AnswerMeaningKey, number>>;
  readonly usedOneOffFields: readonly FormOrdinaryFieldName[];
  readonly supersedesAttemptId: FormAttemptId | null;
  readonly expiresAt: string | null;
  readonly nowIso: string;
}

export interface UpdateFormAttemptParams {
  readonly participantId: ParticipantId;
  readonly attemptId: FormAttemptId;
  readonly status?: FormAttemptLifecycleStatus;
  readonly attemptRef?: string | null;
  readonly receiptId?: string | null;
  readonly pauseReason?: FormPauseReason | null;
  readonly pauseMessage?: string | null;
  readonly missingQuestionPrompt?: string | null;
  readonly pdfTransferMode?: FormPdfTransferMode;
  readonly pinnedAnswerRevisions?: Partial<Record<AnswerMeaningKey, number>>;
  readonly usedOneOffFields?: readonly FormOrdinaryFieldName[];
  readonly reviewContentHash?: string | null;
  readonly fieldsMatched?: boolean | null;
  readonly mismatchedFields?: readonly FormOrdinaryFieldName[];
  readonly pdfBytesMatched?: boolean | null;
  readonly pdfFilenameMatched?: boolean | null;
  readonly receivedPdfSha256?: string | null;
  readonly receivedPdfByteLength?: number | null;
  readonly completionIntent?: StoredCompletionIntent | null;
  readonly expiresAt?: string | null;
  readonly verifiedAt?: string | null;
  readonly completedAt?: string | null;
  readonly updatedAt: string;
}

export class SqliteFormAttemptStore {
  public constructor(
    private readonly db: SqliteDatabase,
    private readonly dbPath: string,
  ) {}

  public runInTransaction<T>(fn: () => T): T {
    const tx = this.db.transaction(fn);
    return this.db.inTransaction ? tx() : tx.immediate();
  }

  public runPostCommitWalHygiene(): void {
    tryCheckpointWalAfterScrub(this.db, this.dbPath);
  }

  public findById(participantId: ParticipantId, attemptId: FormAttemptId): StoredFormAttemptRow | null {
    const row = this.db
      .prepare(`SELECT * FROM form_attempts WHERE participant_id = ? AND id = ?`)
      .get(participantId, attemptId);
    return row === undefined ? null : mapAttemptRow(row);
  }

  public findByAttemptRef(
    participantId: ParticipantId,
    attemptRef: string,
  ): StoredFormAttemptRow | null {
    const row = this.db
      .prepare(`SELECT * FROM form_attempts WHERE participant_id = ? AND attempt_ref = ?`)
      .get(participantId, attemptRef);
    return row === undefined ? null : mapAttemptRow(row);
  }

  public findActiveByRecord(
    participantId: ParticipantId,
    recordId: RecordId,
  ): StoredFormAttemptRow | null {
    const row = this.db
      .prepare(
        `SELECT * FROM form_attempts
         WHERE participant_id = ? AND record_id = ?
           AND status IN ('preparing', 'awaiting_submission', 'paused', 'review_ready')
         LIMIT 1`,
      )
      .get(participantId, recordId);
    return row === undefined ? null : mapAttemptRow(row);
  }

  public findLatestByRecord(
    participantId: ParticipantId,
    recordId: RecordId,
  ): StoredFormAttemptRow | null {
    const row = this.db
      .prepare(
        `SELECT * FROM form_attempts
         WHERE participant_id = ? AND record_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(participantId, recordId);
    return row === undefined ? null : mapAttemptRow(row);
  }

  public listActiveByParticipant(participantId: ParticipantId): StoredFormAttemptRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM form_attempts
         WHERE participant_id = ?
           AND status IN ('preparing', 'awaiting_submission', 'paused', 'review_ready')
         ORDER BY updated_at DESC`,
      )
      .all(participantId);
    return rows.map((row) => mapAttemptRow(row));
  }

  public countByRecord(participantId: ParticipantId, recordId: RecordId): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM form_attempts WHERE participant_id = ? AND record_id = ?`,
      )
      .get(participantId, recordId);
    return countRowSchema.parse(row).count;
  }

  public insertAttempt(params: InsertFormAttemptParams): StoredFormAttemptRow {
    try {
      this.db
        .prepare(
          `INSERT INTO form_attempts (
            id, participant_id, record_id, snapshot_id, snapshot_version,
            posting_id, posting_version, posting_revision, destination_url,
            attempt_ref, receipt_id, status, pause_reason, pause_message,
            missing_question_prompt, pdf_transfer_mode, pinned_profile_revision,
            pinned_resume_id, pinned_resume_sha256, pinned_resume_byte_length,
            pinned_resume_filename, pinned_answer_revisions_json,
            used_one_off_fields_json, review_content_hash, fields_matched,
            mismatched_fields_json, pdf_bytes_matched, pdf_filename_matched,
            received_pdf_sha256, received_pdf_byte_length, supersedes_attempt_id,
            expires_at, verified_at, completed_at, created_at, updated_at
          ) VALUES (
            ?, ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, NULL, ?, ?, ?,
            ?, ?, ?,
            ?, ?, ?,
            ?, ?,
            ?, NULL, NULL,
            '[]', NULL, NULL,
            NULL, NULL, ?,
            ?, NULL, NULL, ?, ?
          )`,
        )
        .run(
          params.id,
          params.participantId,
          params.recordId,
          params.snapshotId,
          params.snapshotVersion,
          params.postingId,
          params.postingVersion,
          params.postingRevision,
          params.destinationUrl,
          params.attemptRef,
          params.status,
          params.pauseReason,
          params.pauseMessage,
          params.missingQuestionPrompt,
          params.pdfTransferMode,
          params.pinnedProfileRevision,
          params.pinnedResumeId,
          params.pinnedResumeSha256,
          params.pinnedResumeByteLength,
          params.pinnedResumeFilename,
          JSON.stringify(params.pinnedAnswerRevisions),
          JSON.stringify(params.usedOneOffFields),
          params.supersedesAttemptId,
          params.expiresAt,
          params.nowIso,
          params.nowIso,
        );
    } catch (error) {
      const sqliteCode =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code)
          : '';
      if (
        error instanceof Error &&
        (error.message.includes('idx_form_attempts_one_active_per_record') ||
          (sqliteCode === 'SQLITE_CONSTRAINT_UNIQUE' &&
            error.message.includes('form_attempts.participant_id, form_attempts.record_id')))
      ) {
        throw new FormAttemptError(
          'ACTIVE_ATTEMPT_EXISTS',
          409,
          'An active form attempt already exists for this opening. Resume, cancel, or restart it explicitly.',
        );
      }
      throw error;
    }

    const inserted = this.findById(params.participantId, params.id);
    if (inserted === null) {
      throw new Error(`Form attempt ${params.id} disappeared immediately after insert.`);
    }
    return inserted;
  }

  public updateAttempt(params: UpdateFormAttemptParams): StoredFormAttemptRow {
    const existing = this.findById(params.participantId, params.attemptId);
    if (existing === null) {
      throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${params.attemptId} was not found.`);
    }

    const nextStatus = params.status ?? existing.status;
    const nextAttemptRef = params.attemptRef !== undefined ? params.attemptRef : existing.attemptRef;
    const nextReceiptId = params.receiptId !== undefined ? params.receiptId : existing.receiptId;
    const nextPauseReason =
      params.pauseReason !== undefined ? params.pauseReason : existing.pauseReason;
    const nextPauseMessage =
      params.pauseMessage !== undefined ? params.pauseMessage : existing.pauseMessage;
    const nextMissingPrompt =
      params.missingQuestionPrompt !== undefined
        ? params.missingQuestionPrompt
        : existing.missingQuestionPrompt;
    const nextPdfTransferMode = params.pdfTransferMode ?? existing.pdfTransferMode;
    const nextPinnedAnswers = params.pinnedAnswerRevisions ?? existing.pinnedAnswerRevisions;
    const nextOneOffFields = params.usedOneOffFields ?? existing.usedOneOffFields;
    const nextReviewHash =
      params.reviewContentHash !== undefined ? params.reviewContentHash : existing.reviewContentHash;
    const nextFieldsMatched =
      params.fieldsMatched !== undefined ? params.fieldsMatched : existing.fieldsMatched;
    const nextMismatchedFields = params.mismatchedFields ?? existing.mismatchedFields;
    const nextPdfBytesMatched =
      params.pdfBytesMatched !== undefined ? params.pdfBytesMatched : existing.pdfBytesMatched;
    const nextPdfFilenameMatched =
      params.pdfFilenameMatched !== undefined
        ? params.pdfFilenameMatched
        : existing.pdfFilenameMatched;
    const nextReceivedPdfSha =
      params.receivedPdfSha256 !== undefined ? params.receivedPdfSha256 : existing.receivedPdfSha256;
    const nextReceivedPdfLen =
      params.receivedPdfByteLength !== undefined
        ? params.receivedPdfByteLength
        : existing.receivedPdfByteLength;
    const nextCompletionIntent =
      params.completionIntent !== undefined ? params.completionIntent : existing.completionIntent;
    const nextExpiresAt = params.expiresAt !== undefined ? params.expiresAt : existing.expiresAt;
    const nextVerifiedAt = params.verifiedAt !== undefined ? params.verifiedAt : existing.verifiedAt;
    const nextCompletedAt =
      params.completedAt !== undefined ? params.completedAt : existing.completedAt;

    this.db
      .prepare(
        `UPDATE form_attempts
         SET status = ?,
             attempt_ref = ?,
             receipt_id = ?,
             pause_reason = ?,
             pause_message = ?,
             missing_question_prompt = ?,
             pdf_transfer_mode = ?,
             pinned_answer_revisions_json = ?,
             used_one_off_fields_json = ?,
             review_content_hash = ?,
             fields_matched = ?,
             mismatched_fields_json = ?,
             pdf_bytes_matched = ?,
             pdf_filename_matched = ?,
             received_pdf_sha256 = ?,
             received_pdf_byte_length = ?,
             completion_intent_op_key = ?,
             completion_intent_record_rev = ?,
             completion_intent_content_hash = ?,
             completion_intent_at = ?,
             expires_at = ?,
             verified_at = ?,
             completed_at = ?,
             updated_at = ?
         WHERE participant_id = ? AND id = ?`,
      )
      .run(
        nextStatus,
        nextAttemptRef,
        nextReceiptId,
        nextPauseReason,
        nextPauseMessage,
        nextMissingPrompt,
        nextPdfTransferMode,
        JSON.stringify(nextPinnedAnswers),
        JSON.stringify(nextOneOffFields),
        nextReviewHash,
        nextFieldsMatched === null ? null : nextFieldsMatched ? 1 : 0,
        JSON.stringify(nextMismatchedFields),
        nextPdfBytesMatched === null ? null : nextPdfBytesMatched ? 1 : 0,
        nextPdfFilenameMatched === null ? null : nextPdfFilenameMatched ? 1 : 0,
        nextReceivedPdfSha,
        nextReceivedPdfLen,
        nextCompletionIntent?.operationKey ?? null,
        nextCompletionIntent?.expectedRecordRevision ?? null,
        nextCompletionIntent?.contentHash ?? null,
        nextCompletionIntent?.recordedAt ?? null,
        nextExpiresAt,
        nextVerifiedAt,
        nextCompletedAt,
        params.updatedAt,
        params.participantId,
        params.attemptId,
      );

    const updated = this.findById(params.participantId, params.attemptId);
    if (updated === null) {
      throw new Error(`Form attempt ${params.attemptId} disappeared immediately after update.`);
    }
    return updated;
  }

  public findIdempotency<T>(
    participantId: ParticipantId,
    operationKey: OperationKey,
    expectedKind: FormOperationKind,
    expectedPayloadHash: string,
    schema: z.ZodType<T>,
  ): { readonly attemptId: FormAttemptId; readonly recordId: RecordId; readonly payload: T } | null {
    const row = this.db
      .prepare(
        `SELECT operation_kind, payload_hash, attempt_id, record_id, response_json
         FROM form_attempt_idempotency
         WHERE participant_id = ? AND operation_key = ?`,
      )
      .get(participantId, operationKey);
    if (row === undefined) {
      return null;
    }
    const parsed = idempotencyRowSchema.parse(row);
    if (parsed.operation_kind !== expectedKind || parsed.payload_hash !== expectedPayloadHash) {
      throw new FormAttemptError(
        'IDEMPOTENCY_CONFLICT',
        409,
        `Operation key ${operationKey} was already used with a different payload.`,
      );
    }
    const stored: unknown = JSON.parse(parsed.response_json);
    return {
      attemptId: formAttemptIdSchema.parse(parsed.attempt_id),
      recordId: parseRecordId(parsed.record_id),
      payload: schema.parse(stored),
    };
  }

  public saveIdempotency(params: {
    readonly participantId: ParticipantId;
    readonly operationKey: OperationKey;
    readonly operationKind: FormOperationKind;
    readonly payloadHash: string;
    readonly attemptId: FormAttemptId;
    readonly recordId: RecordId;
    readonly response: unknown;
    readonly createdAt: string;
  }): void {
    // Store ONLY sanitized metadata/match results/references (never raw one-off values or PDF bytes).
    this.db
      .prepare(
        `INSERT OR REPLACE INTO form_attempt_idempotency (
          participant_id, operation_key, operation_kind, payload_hash,
          attempt_id, record_id, response_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.participantId,
        params.operationKey,
        params.operationKind,
        params.payloadHash,
        params.attemptId,
        params.recordId,
        JSON.stringify(params.response),
        params.createdAt,
      );
  }

  public scrubIdempotencyForParticipant(participantId: ParticipantId): void {
    this.db
      .prepare(`DELETE FROM form_attempt_idempotency WHERE participant_id = ?`)
      .run(participantId);
  }
}
