import { createHash, randomBytes } from 'node:crypto';
import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  buildFormHandoffPrompt,
  cancelFormAttemptInputSchema,
  completeSimulationInputSchema,
  controlledCatalogPostingSchema,
  FORM_ORDINARY_FIELD_NAMES,
  FORM_RECEIVER_MAX_PDF_BYTES,
  formAttemptIdSchema,
  formAttemptMutationResponseSchema,
  formAttemptViewSchema,
  formOrdinaryFieldsSchema,
  parseOperationKey,
  parsePostingId,
  pauseFormAttemptInputSchema,
  recordFormStatusResponseSchema,
  restartFormAttemptInputSchema,
  resumeFormAttemptInputSchema,
  startFormAttemptInputSchema,
  verifyFormReceiptInputSchema,
  type AnswerMeaningKey,
  type AnswerRevisionPin,
  type ApplicationRecord,
  type AuthenticatedParticipant,
  type CancelFormAttemptInput,
  type CompleteSimulationInput,
  type FormAttemptId,
  type FormAttemptLifecycleStatus,
  type FormAttemptMutationResponse,
  type FormAttemptView,
  type FormOrdinaryFieldName,
  type FormOrdinaryFields,
  type FormPauseReason,
  type FormPdfTransferMode,
  type FormReviewEvidence,
  type OperationKey,
  type ParticipantId,
  type PauseFormAttemptInput,
  type RecordFormStatusResponse,
  type RecordId,
  type RecordMutationResult,
  type ResolveNeedsYouInput,
  type RestartFormAttemptInput,
  type ResumeFormAttemptInput,
  type ScopedProfileSnapshot,
  type StartFormAttemptInput,
  type VerifyFormReceiptInput,
} from '@tapjob/shared';
import { ZodError } from 'zod';
import {
  AnswersService,
  AnswerStoreError,
  ScopedAnswersConsumer,
  type AnswerInvalidationEvent,
} from '../answers/index.js';
import {
  DashboardService,
  type DashboardFormAttemptCoordinator,
  type DashboardFormAttemptInspection,
} from '../dashboard/index.js';
import { DATABASE_CONNECTION, type DatabaseConnection } from '../database/index.js';
import { IdentityService } from '../identity/index.js';
import {
  DEFAULT_FRESHNESS_WINDOW_MS,
  evaluateOpeningAgainstProfile,
  normalizeCatalogDestinationUrl,
  OpeningsError,
  OpeningsService,
  ProfileServiceProfileReader,
  type RoleMatchSource,
} from '../openings/index.js';
import {
  ProfileService,
  ProfileStoreError,
  type OriginalResumePdf,
} from '../profile/index.js';
import { RecordStoreError, RecordsService } from '../records/index.js';
import {
  SqliteFormAttemptStore,
  type StoredCompletionIntent,
  type StoredFormAttemptRow,
} from './form-attempt-store.js';
import {
  FormAttemptError,
  FORMS_CLOCK,
  FORMS_MODULE_OPTIONS,
  FORMS_RECEIVER_CLIENT,
  ReceiverClientError,
  type ControlledReceiverPort,
  type FormsClockPort,
  type FormsModuleOptions,
  type ReceiverAttemptEvidence,
  type ReceiverControlledPosting,
} from './forms.types.js';

const SATURDAY_QUESTION = 'Are you available to work Saturdays?';
const PHONE_QUESTION = 'What phone number should we enter on this practice form?';
const WORK_AUTH_QUESTION = 'Are you authorized to work in the United States?';
const KNOWN_ORDINARY_PROMPTS = new Set<string>([
  SATURDAY_QUESTION,
  PHONE_QUESTION,
  WORK_AUTH_QUESTION,
]);
const PHONE_PATTERN = /^[0-9()+.\-\s]{7,32}$/;
const DEFAULT_ATTEMPT_TTL_MS = 10 * 60 * 1000;

const RECOVERABLE_PAUSE_REASONS = new Set<FormPauseReason>([
  'missing_ordinary_answer',
  'pdf_unavailable',
  'pdf_transfer_unverified',
  'browser_unavailable',
  'receiver_unavailable',
]);

const ACTIVE_ATTEMPT_STATUSES: readonly FormAttemptLifecycleStatus[] = [
  'preparing',
  'awaiting_submission',
  'paused',
  'review_ready',
];

export interface FormExecutionGuardOptions {
  readonly assertFreshGrant?: () => void;
}

interface EphemeralAttemptBuffer {
  readonly participantId: ParticipantId;
  readonly recordId: RecordId;
  attemptRef: string | null;
  expiresAtMs: number;
  expectedFields: Partial<Record<FormOrdinaryFieldName, string>>;
  oneOffFields: Set<FormOrdinaryFieldName>;
}

interface PendingSavedAnswer {
  readonly value: string;
  readonly expectedRevision?: number;
}

function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}

function generateAttemptId(): FormAttemptId {
  return formAttemptIdSchema.parse(`fatt_${randomBytes(12).toString('base64url')}`);
}

/**
 * Generates an opaque 256-bit random review token (never derived from one-off answer text)
 * that is bound server-side to immutable receiver evidence and pinned revisions.
 */
function generateOpaqueReviewToken(): string {
  return randomBytes(32).toString('hex');
}

function sameCompletionIntent(
  a: StoredCompletionIntent | null,
  b: StoredCompletionIntent | null,
): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return (
    a.operationKey === b.operationKey &&
    a.expectedRecordRevision === b.expectedRecordRevision &&
    a.contentHash === b.contentHash &&
    a.recordedAt === b.recordedAt
  );
}

function deriveChildOperationKey(parentKey: string, suffix: string): OperationKey {
  const hash = createHash('sha256').update(`${parentKey}:${suffix}`, 'utf8').digest('hex').slice(0, 24);
  return parseOperationKey(`fop_${hash}`);
}

function normalizeUrlStrict(raw: string): string {
  return normalizeCatalogDestinationUrl(raw);
}

/**
 * Controlled server-owned pause copy so arbitrary caller/MCP text or embedded
 * one-off answers are never persisted into SQLite, record events, or logs.
 */
function controlledPauseMessage(
  reason: FormPauseReason,
  missingQuestionPrompt?: string | null,
): string {
  switch (reason) {
    case 'missing_ordinary_answer':
      if (missingQuestionPrompt === SATURDAY_QUESTION) {
        return 'Paused because Tapjob does not have your answer to "Are you available to work Saturdays?" yet.';
      }
      if (missingQuestionPrompt === PHONE_QUESTION) {
        return 'Paused because the controlled practice form requires a phone number.';
      }
      if (missingQuestionPrompt === WORK_AUTH_QUESTION) {
        return 'Paused because the controlled practice form requires your work authorization answer.';
      }
      return 'Paused waiting for an ordinary application answer.';
    case 'unexpected_question':
      return 'Paused because an unexpected question appeared on the form. Start a fresh attempt or review in ChatGPT.';
    case 'unexpected_destination':
      return 'Stopped because the form destination did not match the verified controlled receiver URL.';
    case 'posting_changed':
      return 'Stopped because the controlled posting changed on the receiver. Recheck the opening and create a new reviewed snapshot before restarting.';
    case 'posting_closed':
      return 'Stopped because the controlled posting closed on the receiver.';
    case 'profile_stale':
      return 'Review invalidated because your profile or résumé changed after this form started. Start a fresh attempt.';
    case 'answer_changed':
      return 'Review invalidated because a saved answer used by this form was edited or deleted. Start a fresh attempt.';
    case 'pdf_unavailable':
      return 'Paused because the résumé PDF was unavailable. Attach the original fixture in ChatGPT and resume when ready.';
    case 'pdf_transfer_unverified':
      return 'Paused because restricted PDF handoff could not be verified. Attach your original synthetic PDF fixture directly in ChatGPT and resume when ready.';
    case 'pdf_limit_exceeded':
      return 'Paused because your saved résumé exceeds the controlled receiver’s 2 MiB limit. Upload a synthetic PDF at or below 2 MiB in Profile before restarting.';
    case 'browser_unavailable':
      return 'Paused because browser automation was unavailable. Resume when the browser is ready.';
    case 'receiver_unavailable':
      return 'Paused because the controlled receiver was temporarily unreachable. Resume once the receiver is reachable.';
    case 'unknown_outcome':
      return 'Paused with an unknown outcome while confirming with the controlled receiver. Inspect latest status before taking any other action.';
    case 'unresolved_unknown_outcome':
      return 'Tapjob cannot confirm the final outcome of this attempt, so it stays closed to further completion to prevent a duplicate simulation.';
    case 'verification_mismatch':
      return 'Paused because the controlled receiver evidence did not match expected fields or PDF bytes. Start a fresh attempt.';
    case 'forged_receipt':
      return 'Paused because the receipt ID did not match the controlled receiver evidence for this attempt.';
    case 'attempt_expired':
      return 'Form attempt expired and temporary data was cleared. Start a fresh attempt.';
  }
}

function sanitizePauseQuestionPrompt(
  reason: FormPauseReason,
  rawPrompt: string | undefined,
): string | null {
  if (reason !== 'missing_ordinary_answer') {
    return null;
  }
  if (rawPrompt === undefined) {
    return null;
  }
  const trimmed = rawPrompt.trim();
  if (!KNOWN_ORDINARY_PROMPTS.has(trimmed)) {
    throw new FormAttemptError(
      'VALIDATION_ERROR',
      400,
      'Only known ordinary practice-form questions may be set as an inline missing-answer prompt.',
    );
  }
  return trimmed;
}

function findNextMissingOrdinaryField(
  partialFields: Partial<Record<FormOrdinaryFieldName, string>>,
): { readonly field: FormOrdinaryFieldName; readonly prompt: string } | null {
  if (partialFields.saturdayAvailability === undefined || partialFields.saturdayAvailability.trim().length === 0) {
    return { field: 'saturdayAvailability', prompt: SATURDAY_QUESTION };
  }
  if (partialFields.phone === undefined || partialFields.phone.trim().length === 0) {
    return { field: 'phone', prompt: PHONE_QUESTION };
  }
  if (partialFields.workAuthorization === undefined || partialFields.workAuthorization.trim().length === 0) {
    return { field: 'workAuthorization', prompt: WORK_AUTH_QUESTION };
  }
  return null;
}

function buildPinnedAnswerList(
  pinned: Partial<Record<AnswerMeaningKey, number>>,
): AnswerRevisionPin[] {
  const list: AnswerRevisionPin[] = [];
  for (const [meaningKey, revision] of Object.entries(pinned)) {
    if (typeof revision === 'number') {
      list.push({
        meaningKey: meaningKey as AnswerMeaningKey,
        revision,
      });
    }
  }
  return list;
}

function buildManualAttachmentNote(
  mode: FormPdfTransferMode,
  filename: string | null,
  pauseReason: FormPauseReason | null,
): string | null {
  if (pauseReason === 'pdf_limit_exceeded') {
    return 'Saved PDF exceeds the controlled receiver’s 2 MiB limit. Upload a synthetic PDF at or below 2 MiB in Profile without altering your original elsewhere, or attach an eligible original fixture directly in chat.';
  }
  if (
    mode === 'manual_chat_attachment' ||
    pauseReason === 'pdf_unavailable' ||
    pauseReason === 'pdf_transfer_unverified'
  ) {
    return `Attach ${filename ?? 'your original synthetic PDF fixture'} directly in ChatGPT when prompted. Tapjob checks the receiving form’s exact SHA-256 and byte length before allowing review.`;
  }
  return null;
}

function resolveLiveRecheckRoles(profile: {
  readonly desiredRoles: readonly string[];
  readonly desiredRolesText?: string | undefined;
  readonly workExperience: string;
}): { readonly roles: readonly string[]; readonly roleSource: RoleMatchSource } {
  if (profile.desiredRoles.length > 0) {
    return { roles: profile.desiredRoles, roleSource: 'desired' };
  }
  const tokens: string[] = [];
  const lower = profile.workExperience.toLowerCase();
  const candidates = [
    'receiving clerk',
    'receiving',
    'warehouse associate',
    'warehouse',
    'stock associate',
    'stocking',
    'cashier',
    'register',
    'grocery',
  ];
  for (const candidate of candidates) {
    if (lower.includes(candidate)) {
      tokens.push(candidate);
    }
  }
  return {
    roles: tokens.length > 0 ? tokens : ['receiving clerk'],
    roleSource: 'inferred',
  };
}

function sanitizeViewForReplay(view: FormAttemptView): FormAttemptView {
  if (view.review === null) {
    return view;
  }
  // Never persist raw receivedFields or one-off answer text in SQLite idempotency replay rows.
  return {
    ...view,
    review: {
      ...view.review,
      receivedFields: null,
    },
  };
}

function mapDownstreamError(error: unknown): never {
  if (error instanceof FormAttemptError) {
    throw error;
  }
  if (error instanceof ZodError) {
    throw new FormAttemptError(
      'VALIDATION_ERROR',
      400,
      error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '),
    );
  }
  if (error instanceof OpeningsError) {
    throw new FormAttemptError('SNAPSHOT_INVALID', error.httpStatus, error.message, error.details);
  }
  if (error instanceof ProfileStoreError) {
    const status =
      error.code === 'FORBIDDEN'
        ? 403
        : error.code === 'NOT_FOUND'
          ? 404
          : error.code === 'RESUME_VERSION_MISMATCH'
            ? 409
            : 400;
    const code =
      error.code === 'FORBIDDEN'
        ? 'FORBIDDEN'
        : error.code === 'RESUME_VERSION_MISMATCH'
          ? 'PDF_VERSION_MISMATCH'
          : 'VALIDATION_ERROR';
    throw new FormAttemptError(code, status, error.message);
  }
  if (error instanceof AnswerStoreError) {
    const status =
      error.code === 'UNAUTHORIZED'
        ? 403
        : error.code === 'STALE_REVISION' || error.code === 'IDEMPOTENCY_CONFLICT'
          ? 409
          : 400;
    throw new FormAttemptError(
      error.code === 'STALE_REVISION'
        ? 'STALE_REVISION'
        : error.code === 'IDEMPOTENCY_CONFLICT'
          ? 'IDEMPOTENCY_CONFLICT'
          : 'VALIDATION_ERROR',
      status,
      error.message,
    );
  }
  if (error instanceof RecordStoreError) {
    const status =
      error.code === 'NOT_FOUND'
        ? 404
        : error.code === 'STALE_REVISION' ||
            error.code === 'INVALID_TRANSITION' ||
            error.code === 'IDEMPOTENCY_CONFLICT'
          ? 409
          : 400;
    const code =
      error.code === 'NOT_FOUND'
        ? 'NOT_FOUND'
        : error.code === 'STALE_REVISION'
          ? 'STALE_REVISION'
          : error.code === 'IDEMPOTENCY_CONFLICT'
            ? 'IDEMPOTENCY_CONFLICT'
            : 'INVALID_STATE';
    throw new FormAttemptError(code, status, error.message);
  }
  if (error instanceof ReceiverClientError) {
    if (error.isTransportFailure || error.receiverCode === 'RECEIVER_UNAVAILABLE') {
      throw new FormAttemptError('RECEIVER_UNAVAILABLE', 503, error.message);
    }
    if (error.receiverCode === 'POSTING_CLOSED') {
      throw new FormAttemptError('POSTING_CLOSED', 409, error.message);
    }
    if (
      error.receiverCode === 'POSTING_CHANGED' ||
      error.receiverCode === 'POSTING_VERSION_MISMATCH'
    ) {
      throw new FormAttemptError('POSTING_CHANGED', 409, error.message);
    }
    if (error.receiverCode === 'ATTEMPT_EXPIRED') {
      throw new FormAttemptError('ATTEMPT_EXPIRED', 410, error.message);
    }
    if (error.receiverCode === 'ATTEMPT_SUPERSEDED') {
      throw new FormAttemptError('ATTEMPT_SUPERSEDED', 410, error.message);
    }
    if (error.receiverCode === 'RECEIPT_MISMATCH') {
      throw new FormAttemptError('FORGED_RECEIPT', 409, error.message);
    }
    if (error.receiverCode === 'REVIEW_VERIFICATION_FAILED') {
      throw new FormAttemptError('VERIFICATION_FAILED', 409, error.message, {
        ...(error.failureReasons !== undefined ? { failureReasons: error.failureReasons } : {}),
      });
    }
    throw new FormAttemptError(
      'INVALID_STATE',
      error.statusCode >= 400 ? error.statusCode : 409,
      error.message,
    );
  }
  throw error;
}

function mapFormErrorToRecordStoreError(error: unknown): never {
  if (error instanceof RecordStoreError) {
    throw error;
  }
  if (error instanceof FormAttemptError) {
    if (error.code === 'NOT_FOUND') {
      throw new RecordStoreError('NOT_FOUND', error.message);
    }
    if (error.code === 'STALE_REVISION') {
      throw new RecordStoreError('STALE_REVISION', error.message);
    }
    if (error.code === 'IDEMPOTENCY_CONFLICT') {
      throw new RecordStoreError('IDEMPOTENCY_CONFLICT', error.message);
    }
    if (error.code === 'VALIDATION_ERROR') {
      throw new RecordStoreError('VALIDATION_ERROR', error.message);
    }
    throw new RecordStoreError('INVALID_TRANSITION', error.message);
  }
  throw error;
}

@Injectable()
export class FormAttemptService implements OnModuleInit, OnModuleDestroy {
  private readonly store: SqliteFormAttemptStore;
  private readonly ephemeralBuffers = new Map<FormAttemptId, EphemeralAttemptBuffer>();
  private readonly inFlightCompletions = new Map<FormAttemptId, StoredCompletionIntent>();
  private readonly defaultAttemptTtlMs: number;
  private expiryTimer: ReturnType<typeof setInterval> | null = null;
  private unregisterAnswerListener: (() => void) | null = null;
  private unregisterAccountDisableHook: (() => void) | null = null;
  private unregisterDashboardCoordinator: (() => void) | null = null;
  private unregisterOpeningsDismissHook: (() => void) | null = null;

  public constructor(
    @Inject(DATABASE_CONNECTION)
    connection: DatabaseConnection,
    @Inject(RecordsService)
    private readonly records: RecordsService,
    @Inject(ProfileService)
    private readonly profiles: ProfileService,
    @Inject(OpeningsService)
    private readonly openings: OpeningsService,
    @Inject(ProfileServiceProfileReader)
    private readonly matchingProfileReader: ProfileServiceProfileReader,
    @Inject(AnswersService)
    private readonly answers: AnswersService,
    @Inject(ScopedAnswersConsumer)
    private readonly scopedAnswers: ScopedAnswersConsumer,
    @Inject(IdentityService)
    private readonly identity: IdentityService,
    @Inject(FORMS_RECEIVER_CLIENT)
    private readonly receiver: ControlledReceiverPort,
    @Inject(FORMS_CLOCK)
    private readonly clock: FormsClockPort,
    @Optional()
    @Inject(FORMS_MODULE_OPTIONS)
    options?: FormsModuleOptions,
    @Optional()
    @Inject(DashboardService)
    private readonly dashboard: DashboardService | null = null,
  ) {
    this.store = new SqliteFormAttemptStore(connection.db, connection.path);
    this.defaultAttemptTtlMs = options?.defaultAttemptTtlMs ?? DEFAULT_ATTEMPT_TTL_MS;
  }

  public onModuleInit(): void {
    this.unregisterAnswerListener = this.answers.registerInvalidationListener({
      onAnswerInvalidated: (event: AnswerInvalidationEvent) => {
        this.handleAnswerInvalidatedPostCommit(event);
      },
    });
    this.unregisterAccountDisableHook = this.identity.registerAccountDisabledHook(
      (participantId: ParticipantId) => {
        this.purgeAllEphemeralForParticipant(participantId);
      },
    );
    if (this.dashboard !== null) {
      const coordinator: DashboardFormAttemptCoordinator = {
        inspectNeedsYouRecord: (participant, record) =>
          this.inspectNeedsYouRecord(participant, record),
        resolveNeedsYouRecord: (participant, recordId, input) =>
          this.resolveNeedsYouRecord(participant, recordId, input),
      };
      this.unregisterDashboardCoordinator =
        this.dashboard.registerFormAttemptCoordinator(coordinator);
    }
    this.unregisterOpeningsDismissHook = this.openings.registerDismissHook({
      beforeDismissInTx: (participantId, recordId, nowIso) =>
        this.handleRecordDismissedInTx(participantId, recordId, nowIso),
    });

    // Proactively sweep expired transient one-off buffers without waiting for a subsequent read.
    const sweepIntervalMs = Math.min(30_000, Math.max(25, Math.floor(this.defaultAttemptTtlMs / 4)));
    this.expiryTimer = setInterval(() => {
      this.purgeExpiredEphemeralBuffers();
    }, sweepIntervalMs);
    this.expiryTimer.unref();
  }

  public onModuleDestroy(): void {
    if (this.expiryTimer !== null) {
      clearInterval(this.expiryTimer);
      this.expiryTimer = null;
    }
    if (this.unregisterAnswerListener !== null) {
      this.unregisterAnswerListener();
      this.unregisterAnswerListener = null;
    }
    if (this.unregisterAccountDisableHook !== null) {
      this.unregisterAccountDisableHook();
      this.unregisterAccountDisableHook = null;
    }
    if (this.unregisterDashboardCoordinator !== null) {
      this.unregisterDashboardCoordinator();
      this.unregisterDashboardCoordinator = null;
    }
    if (this.unregisterOpeningsDismissHook !== null) {
      this.unregisterOpeningsDismissHook();
      this.unregisterOpeningsDismissHook = null;
    }
    for (const attemptId of [...this.ephemeralBuffers.keys()]) {
      this.purgeEphemeralBuffer(attemptId);
    }
    this.inFlightCompletions.clear();
  }

  /** Test/observability inspection helper verifying zero retained ephemeral data. */
  public hasEphemeralBuffer(attemptId: FormAttemptId): boolean {
    return this.ephemeralBuffers.has(attemptId);
  }

  /** Proactively clears any expired in-memory buffers (including pre-receiver pauses),
   *  while protecting any attempt that holds a durable completion intent awaiting reconciliation. */
  public purgeExpiredEphemeralBuffers(): number {
    const nowMs = this.clock.now().getTime();
    let purged = 0;
    for (const [attemptId, buffer] of [...this.ephemeralBuffers.entries()]) {
      if (nowMs >= buffer.expiresAtMs) {
        const stored = this.store.findById(buffer.participantId, attemptId);
        if (stored?.completionIntent !== null && stored !== null) {
          continue;
        }
        this.purgeEphemeralBuffer(attemptId);
        purged += 1;
      }
    }
    return purged;
  }

  /** Test helper to simulate losing volatile in-memory state on server restart. */
  public clearVolatileMemoryForRestartTest(): void {
    for (const attemptId of [...this.ephemeralBuffers.keys()]) {
      this.purgeEphemeralBuffer(attemptId);
    }
    this.inFlightCompletions.clear();
  }

  /**
   * Stores an ephemeral one-off answer strictly in memory for an active owner-bound attempt.
   * Never writes the raw value or value-derived hashes to SQLite, record events, or replay rows.
   */
  public bindEphemeralOneOffAnswer(
    participant: AuthenticatedParticipant,
    attemptId: FormAttemptId,
    fieldName: FormOrdinaryFieldName,
    value: string,
  ): void {
    this.purgeExpiredEphemeralBuffers();
    this.assertActiveAccount(participant.participantId);
    const row = this.store.findById(participant.participantId, attemptId);
    if (row === null) {
      throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
    }
    if (
      row.status !== 'preparing' &&
      row.status !== 'awaiting_submission' &&
      row.status !== 'paused'
    ) {
      throw new FormAttemptError(
        'INVALID_STATE',
        409,
        `Cannot attach a one-off answer to attempt in status ${row.status}.`,
      );
    }
    if (this.isBlockedByCompletionIntentOrUnknownOutcome(row)) {
      throw new FormAttemptError(
        'INVALID_STATE',
        409,
        'Cannot modify an attempt with a pending or unresolved completion outcome. Inspect latest status first.',
      );
    }
    if (this.isRowExpired(row)) {
      throw new FormAttemptError(
        'ATTEMPT_EXPIRED',
        410,
        'Cannot attach a one-off answer to an expired attempt.',
      );
    }
    const expiresAtMs =
      row.expiresAt !== null
        ? Date.parse(row.expiresAt)
        : this.clock.now().getTime() + this.defaultAttemptTtlMs;

    const existing = this.ephemeralBuffers.get(attemptId) ?? {
      participantId: participant.participantId,
      recordId: row.recordId,
      attemptRef: row.attemptRef,
      expiresAtMs,
      expectedFields: {},
      oneOffFields: new Set<FormOrdinaryFieldName>(),
    };
    existing.expiresAtMs = expiresAtMs;
    existing.expectedFields[fieldName] = value.trim();
    existing.oneOffFields.add(fieldName);
    this.ephemeralBuffers.set(attemptId, existing);

    const nextOneOff = new Set<FormOrdinaryFieldName>(row.usedOneOffFields);
    nextOneOff.add(fieldName);
    this.store.updateAttempt({
      participantId: participant.participantId,
      attemptId,
      usedOneOffFields: [...nextOneOff],
      updatedAt: this.nowIso(),
    });
  }

  public async getRecordFormStatus(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
  ): Promise<RecordFormStatusResponse> {
    this.purgeExpiredEphemeralBuffers();
    this.assertActiveAccount(participant.participantId);
    const record = this.records.getRecordById(participant.participantId, recordId);
    if (record === null) {
      throw new FormAttemptError('NOT_FOUND', 404, `Application ${recordId} was not found.`);
    }

    const latestRow = this.store.findLatestByRecord(participant.participantId, recordId);
    const totalAttempts = this.store.countByRecord(participant.participantId, recordId);
    let view: FormAttemptView | null = null;

    if (latestRow !== null) {
      const reconciled = await this.reconcileAndBuildAttemptView(participant, latestRow, record);
      this.assertActiveAccount(participant.participantId);
      view = reconciled.view;
    }

    const refreshedRecord = this.records.getRecordById(participant.participantId, recordId) ?? record;
    return recordFormStatusResponseSchema.parse({
      recordId: refreshedRecord.id,
      recordRevision: refreshedRecord.revision,
      recordStatus: refreshedRecord.status,
      title: refreshedRecord.title,
      employer: refreshedRecord.employer,
      postingId: refreshedRecord.postingId,
      postingVersion: refreshedRecord.postingVersion,
      isSimulated: refreshedRecord.isSimulated,
      attempt: view,
      previousAttemptCount: Math.max(0, totalAttempts - (view !== null ? 1 : 0)),
      fetchedAt: this.nowIso(),
    });
  }

  public async getAttemptView(
    participant: AuthenticatedParticipant,
    attemptId: FormAttemptId,
  ): Promise<FormAttemptView> {
    this.purgeExpiredEphemeralBuffers();
    this.assertActiveAccount(participant.participantId);
    const row = this.store.findById(participant.participantId, attemptId);
    if (row === null) {
      throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
    }
    const record = this.records.getRecordById(participant.participantId, row.recordId);
    if (record === null) {
      throw new FormAttemptError('NOT_FOUND', 404, `Application ${row.recordId} was not found.`);
    }
    const reconciled = await this.reconcileAndBuildAttemptView(participant, row, record);
    this.assertActiveAccount(participant.participantId);
    return reconciled.view;
  }

  public async startAttempt(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    rawInput: StartFormAttemptInput,
    options?: FormExecutionGuardOptions,
  ): Promise<FormAttemptMutationResponse> {
    try {
      this.purgeExpiredEphemeralBuffers();
      const input = startFormAttemptInputSchema.parse(rawInput);
      const opKey = parseOperationKey(input.operationKey);
      // Structural metadata hash ONLY — never store raw one-off values or value-derived hashes in SQLite.
      const payloadHash = sha256Json({
        participantId: participant.participantId,
        recordId,
        snapshotId: input.snapshotId,
        snapshotVersion: input.snapshotVersion,
        expectedDestinationUrl: input.expectedDestinationUrl ?? null,
        hasFullName: input.fullName !== undefined,
        hasPhone: input.phone !== undefined,
        hasWorkAuthorization: input.workAuthorization !== undefined,
        hasSaturdayAvailability: input.saturdayAvailability !== undefined,
        saveSaturdayAvailability: input.saveSaturdayAvailability ?? true,
        allowManualPdfFallback: input.allowManualPdfFallback ?? false,
      });

      const replay = this.store.findIdempotency(
        participant.participantId,
        opKey,
        'start',
        payloadHash,
        formAttemptViewSchema,
      );
      if (replay !== null) {
        this.assertActiveAccount(participant.participantId);
        return formAttemptMutationResponseSchema.parse({
          attempt: replay.payload,
          replayed: true,
        });
      }

      options?.assertFreshGrant?.();
      const activeAccount = this.assertActiveAccount(participant.participantId);

      const snapshot = this.openings.getReviewedSnapshotForHandoff(
        participant,
        input.snapshotId,
        input.snapshotVersion,
      );
      const snapshotItem = snapshot.included.find((item) => item.recordId === recordId);
      if (snapshotItem === undefined) {
        throw new FormAttemptError(
          'SNAPSHOT_INVALID',
          409,
          `Opening ${recordId} is not included in reviewed snapshot ${snapshot.id} v${String(snapshot.version)}.`,
        );
      }

      const existingActive = this.store.findActiveByRecord(participant.participantId, recordId);
      if (existingActive !== null) {
        throw new FormAttemptError(
          'ACTIVE_ATTEMPT_EXISTS',
          409,
          `Opening ${recordId} already has an active form attempt (${existingActive.id}).`,
        );
      }

      const profile = this.requireScopedProfile(participant);

      const livePosting = await this.fetchAndValidateLiveReceiverPosting({
        participant,
        postingId: snapshotItem.postingId,
        expectedPostingVersion: snapshotItem.postingVersion,
        ...(input.expectedDestinationUrl !== undefined
          ? { expectedDestinationUrl: input.expectedDestinationUrl }
          : {}),
        ...(options?.assertFreshGrant !== undefined
          ? { assertFreshGrant: options.assertFreshGrant }
          : {}),
      });

      const destinationUrl = `${this.receiver.getPublicOrigin()}${livePosting.formPath}`;
      const attemptId = generateAttemptId();
      const nowMs = this.clock.now().getTime();
      const nowIso = new Date(nowMs).toISOString();

      const prepared = this.prepareInputsAndPdfPlan({
        participant,
        profile,
        accountEmail: activeAccount.email,
        accountDisplayName: activeAccount.displayName || profile.firstName,
        parentOperationKey: opKey,
        input,
        ...(options?.assertFreshGrant !== undefined
          ? { assertFreshGrant: options.assertFreshGrant }
          : {}),
      });

      if (prepared.pauseReason !== null) {
        const preReceiverExpiresAtMs = nowMs + this.defaultAttemptTtlMs;
        const preReceiverExpiresAtIso = new Date(preReceiverExpiresAtMs).toISOString();
        const safePauseMsg = controlledPauseMessage(
          prepared.pauseReason,
          prepared.missingQuestionPrompt,
        );

        const pausedView = this.store.runInTransaction((): FormAttemptView => {
          options?.assertFreshGrant?.();
          this.assertActiveAccount(participant.participantId);
          const committedPins = this.commitPendingSavedAnswerInTx(
            participant,
            prepared.pendingSavedAnswer,
            prepared.pinnedAnswerRevisions,
            opKey,
          );
          const currentRecord = this.records.getRecordById(participant.participantId, recordId);
          if (currentRecord?.status !== 'ready') {
            throw new FormAttemptError(
              'INVALID_STATE',
              409,
              'Opening is no longer in Ready status.',
            );
          }

          const startedRec = this.records.transitionRecord({
            participantId: participant.participantId,
            recordId,
            expectedRevision: currentRecord.revision,
            eventType: 'attempt_started',
            toStatus: 'filling',
            operationKey: deriveChildOperationKey(opKey, 'record_start'),
            occurredAt: nowIso,
            metadata: {
              attemptId,
              snapshotId: snapshot.id,
              snapshotVersion: snapshot.version,
              postingRevision: livePosting.postingRevision,
              pdfTransferMode: prepared.pdfTransferMode,
            },
          }).record;

          const prompt = buildFormHandoffPrompt({
            title: startedRec.title,
            employer: startedRec.employer,
            recordId: startedRec.id,
            attemptId,
            attemptRef: null,
            formUrl: null,
            pdfMode: prepared.pdfTransferMode,
            resumeFilename: prepared.pinnedResumeFilename,
            pauseReason: prepared.pauseReason,
            missingQuestionPrompt: prepared.missingQuestionPrompt,
          });

          const pausedRec = this.records.transitionRecord({
            participantId: participant.participantId,
            recordId,
            expectedRevision: startedRec.revision,
            eventType: 'attempt_paused',
            toStatus: 'needs_you',
            operationKey: deriveChildOperationKey(opKey, 'record_pause'),
            occurredAt: nowIso,
            metadata: {
              attemptId,
              pauseReason: prepared.pauseReason,
              detail: safePauseMsg,
              whereToContinue:
                prepared.pauseReason === 'missing_ordinary_answer' ? 'here' : 'chatgpt',
              ...(prepared.missingQuestionPrompt !== null
                ? { questionPrompt: prepared.missingQuestionPrompt }
                : {}),
              handoffPrompt: prompt,
            },
          }).record;

          const row = this.store.insertAttempt({
            id: attemptId,
            participantId: participant.participantId,
            recordId,
            snapshotId: snapshot.id,
            snapshotVersion: snapshot.version,
            postingId: snapshotItem.postingId,
            postingVersion: livePosting.postingVersion,
            postingRevision: livePosting.postingRevision,
            destinationUrl,
            attemptRef: null,
            status: 'paused',
            pauseReason: prepared.pauseReason,
            pauseMessage: safePauseMsg,
            missingQuestionPrompt: prepared.missingQuestionPrompt,
            pdfTransferMode: prepared.pdfTransferMode,
            pinnedProfileRevision: profile.revision,
            pinnedResumeId: prepared.pinnedResumeId,
            pinnedResumeSha256: prepared.pinnedResumeSha256,
            pinnedResumeByteLength: prepared.pinnedResumeByteLength,
            pinnedResumeFilename: prepared.pinnedResumeFilename,
            pinnedAnswerRevisions: committedPins,
            usedOneOffFields: [...prepared.oneOffFields],
            supersedesAttemptId: null,
            expiresAt: preReceiverExpiresAtIso,
            nowIso,
          });

          const view = this.buildAttemptView(row, pausedRec, null);
          this.store.saveIdempotency({
            participantId: participant.participantId,
            operationKey: opKey,
            operationKind: 'start',
            payloadHash,
            attemptId,
            recordId,
            response: sanitizeViewForReplay(view),
            createdAt: nowIso,
          });
          return view;
        });

        this.ephemeralBuffers.set(attemptId, {
          participantId: participant.participantId,
          recordId,
          attemptRef: null,
          expiresAtMs: preReceiverExpiresAtMs,
          expectedFields: { ...prepared.partialFields },
          oneOffFields: new Set(prepared.oneOffFields),
        });

        return formAttemptMutationResponseSchema.parse({
          attempt: pausedView,
          replayed: false,
        });
      }

      const expectedFields = formOrdinaryFieldsSchema.parse(prepared.partialFields);
      const handle = await this.receiver.createAttempt({
        postingId: livePosting.postingId,
        expectedPostingVersion: livePosting.postingVersion,
        ttlMs: this.defaultAttemptTtlMs,
        expectedFields,
        ...(prepared.pinnedResumeSha256 !== null && prepared.pinnedResumeByteLength !== null
          ? {
              expectedPdfSha256: prepared.pinnedResumeSha256,
              expectedPdfByteLength: prepared.pinnedResumeByteLength,
              ...(prepared.pinnedResumeFilename !== null
                ? { expectedPdfFilename: prepared.pinnedResumeFilename }
                : {}),
            }
          : {}),
      });

      // Immediately recheck active grant and active account after await before committing SQLite state.
      try {
        options?.assertFreshGrant?.();
        this.assertActiveAccount(participant.participantId);
      } catch (guardError) {
        await this.bestEffortCancelReceiverAttempt(handle.attemptRef);
        throw guardError;
      }

      let view: FormAttemptView;
      try {
        view = this.store.runInTransaction((): FormAttemptView => {
          options?.assertFreshGrant?.();
          this.assertActiveAccount(participant.participantId);
          const committedPins = this.commitPendingSavedAnswerInTx(
            participant,
            prepared.pendingSavedAnswer,
            prepared.pinnedAnswerRevisions,
            opKey,
          );
          const currentRecord = this.records.getRecordById(participant.participantId, recordId);
          if (currentRecord?.status !== 'ready') {
            throw new FormAttemptError(
              'INVALID_STATE',
              409,
              'Opening is no longer in Ready status.',
            );
          }

          const startedRec = this.records.transitionRecord({
            participantId: participant.participantId,
            recordId,
            expectedRevision: currentRecord.revision,
            eventType: 'attempt_started',
            toStatus: 'filling',
            operationKey: deriveChildOperationKey(opKey, 'record_start'),
            occurredAt: nowIso,
            metadata: {
              attemptId,
              attemptRef: handle.attemptRef,
              snapshotId: snapshot.id,
              snapshotVersion: snapshot.version,
              postingRevision: handle.postingRevision,
              pdfTransferMode: prepared.pdfTransferMode,
            },
          }).record;

          const row = this.store.insertAttempt({
            id: attemptId,
            participantId: participant.participantId,
            recordId,
            snapshotId: snapshot.id,
            snapshotVersion: snapshot.version,
            postingId: snapshotItem.postingId,
            postingVersion: handle.postingVersion,
            postingRevision: handle.postingRevision,
            destinationUrl,
            attemptRef: handle.attemptRef,
            status: 'awaiting_submission',
            pauseReason: null,
            pauseMessage: null,
            missingQuestionPrompt: null,
            pdfTransferMode: prepared.pdfTransferMode,
            pinnedProfileRevision: profile.revision,
            pinnedResumeId: prepared.pinnedResumeId,
            pinnedResumeSha256: prepared.pinnedResumeSha256 ?? handle.expectedPdfSha256,
            pinnedResumeByteLength:
              prepared.pinnedResumeByteLength ?? handle.expectedPdfByteLength,
            pinnedResumeFilename: prepared.pinnedResumeFilename,
            pinnedAnswerRevisions: committedPins,
            usedOneOffFields: [...prepared.oneOffFields],
            supersedesAttemptId: null,
            expiresAt: handle.expiresAt,
            nowIso,
          });

          const built = this.buildAttemptView(row, startedRec, null);
          this.store.saveIdempotency({
            participantId: participant.participantId,
            operationKey: opKey,
            operationKind: 'start',
            payloadHash,
            attemptId,
            recordId,
            response: sanitizeViewForReplay(built),
            createdAt: nowIso,
          });
          return built;
        });
      } catch (txError) {
        await this.bestEffortCancelReceiverAttempt(handle.attemptRef);
        throw txError;
      }

      this.ephemeralBuffers.set(attemptId, {
        participantId: participant.participantId,
        recordId,
        attemptRef: handle.attemptRef,
        expiresAtMs: Date.parse(handle.expiresAt),
        expectedFields: { ...expectedFields },
        oneOffFields: new Set(prepared.oneOffFields),
      });

      return formAttemptMutationResponseSchema.parse({
        attempt: view,
        replayed: false,
      });
    } catch (error) {
      mapDownstreamError(error);
    }
  }

  public async releasePinnedOriginalPdfForAttempt(
    participant: AuthenticatedParticipant,
    attemptId: FormAttemptId,
    options?: FormExecutionGuardOptions,
  ): Promise<OriginalResumePdf> {
    try {
      this.purgeExpiredEphemeralBuffers();
      options?.assertFreshGrant?.();
      this.assertActiveAccount(participant.participantId);

      const row = this.store.findById(participant.participantId, attemptId);
      if (row === null) {
        throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
      }
      if (row.participantId !== participant.participantId) {
        throw new FormAttemptError('FORBIDDEN', 403, 'You may only access your own original PDF.');
      }
      if (row.status !== 'awaiting_submission' || row.attemptRef === null || row.completionIntent !== null) {
        throw new FormAttemptError(
          row.status === 'expired'
            ? 'ATTEMPT_EXPIRED'
            : row.status === 'superseded'
              ? 'ATTEMPT_SUPERSEDED'
              : 'INVALID_STATE',
          row.status === 'expired' || row.status === 'superseded' ? 410 : 409,
          `Original PDF release is only allowed for an active awaiting_submission attempt (current status: ${row.status}).`,
        );
      }
      if (this.isRowExpired(row)) {
        await this.markAttemptExpired(participant.participantId, row);
        throw new FormAttemptError(
          'ATTEMPT_EXPIRED',
          410,
          'This form attempt expired. Start a fresh attempt before accessing your résumé PDF.',
        );
      }
      if (row.pinnedResumeId === null || row.pinnedResumeSha256 === null) {
        throw new FormAttemptError(
          'PDF_UNAVAILABLE',
          409,
          'No saved original PDF is pinned to this attempt. Attach your original fixture manually in chat.',
        );
      }

      const livePosting = await this.receiver.getPosting(row.postingId);

      // Immediately recheck grant, active account, active attempt ownership, live posting,
      // hard rules, pinned profile/resume revisions, and pinned saved answers AFTER await.
      options?.assertFreshGrant?.();
      this.assertActiveAccount(participant.participantId);

      const freshRow = this.store.findById(participant.participantId, attemptId);
      const activeForRecord =
        freshRow !== null
          ? this.store.findActiveByRecord(participant.participantId, freshRow.recordId)
          : null;
      if (
        freshRow?.status !== 'awaiting_submission' ||
        freshRow.attemptRef !== row.attemptRef ||
        freshRow.completionIntent !== null ||
        freshRow.pinnedResumeId === null ||
        freshRow.pinnedResumeSha256 === null ||
        activeForRecord?.id !== freshRow.id ||
        this.isRowExpired(freshRow)
      ) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          'Form attempt is no longer active for PDF release.',
        );
      }

      if (
        livePosting?.state !== 'open' ||
        livePosting.postingRevision !== freshRow.postingRevision ||
        livePosting.postingVersion !== freshRow.postingVersion
      ) {
        await this.invalidateAttemptForPostingChange(
          participant.participantId,
          freshRow,
          livePosting?.state ?? 'changed',
        );
        throw new FormAttemptError(
          livePosting?.state === 'closed' ? 'POSTING_CLOSED' : 'POSTING_CHANGED',
          409,
          'The controlled posting changed or closed before PDF release. Start a fresh review.',
        );
      }

      // Recheck current hard rules against live posting facts immediately before PDF release.
      this.assertLivePostingPassesHardRules(participant, livePosting);

      // Recheck pinned profile/resume revision and pinned saved-answer revisions immediately before release.
      const pinCheck = this.verifyPinnedProfileAndAnswers(participant, freshRow);
      if (!pinCheck.valid) {
        await this.invalidateReviewAndPurge(
          participant.participantId,
          freshRow,
          pinCheck.reason,
          controlledPauseMessage(pinCheck.reason),
        );
        throw new FormAttemptError(
          'REVIEW_INVALIDATED',
          409,
          controlledPauseMessage(pinCheck.reason),
        );
      }

      const pdf = this.profiles.readPinnedOriginalResumePdf({
        actor: participant,
        targetParticipantId: participant.participantId,
        expectedResumeId: freshRow.pinnedResumeId,
        expectedSha256: freshRow.pinnedResumeSha256,
        purpose: 'verified_form_attempt_attachment',
      });

      if (pdf.bytes.byteLength > FORM_RECEIVER_MAX_PDF_BYTES) {
        pdf.bytes.fill(0);
        throw new FormAttemptError(
          'PDF_LIMIT_EXCEEDED',
          422,
          `Original PDF exceeds the controlled receiver's ${String(FORM_RECEIVER_MAX_PDF_BYTES)} byte limit.`,
        );
      }

      return pdf;
    } catch (error) {
      mapDownstreamError(error);
    }
  }

  public async checkPdfHandoffReadiness(
    participant: AuthenticatedParticipant,
    attemptId: FormAttemptId,
    options?: FormExecutionGuardOptions,
  ): Promise<{
    readonly attemptId: FormAttemptId;
    readonly attemptRef: string | null;
    readonly verified: boolean;
    readonly transferMode: FormPdfTransferMode;
    readonly resumeId: string | null;
    readonly filename: string | null;
    readonly byteSize: number | null;
    readonly sha256: string | null;
    readonly withinReceiverLimit: boolean;
    readonly manualAttachmentInstructions: string | null;
  }> {
    this.purgeExpiredEphemeralBuffers();
    options?.assertFreshGrant?.();
    this.assertActiveAccount(participant.participantId);
    const row = this.store.findById(participant.participantId, attemptId);
    if (row === null) {
      throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
    }
    if (row.pinnedResumeId === null || row.pinnedResumeSha256 === null) {
      return {
        attemptId: row.id,
        attemptRef: row.attemptRef,
        verified: false,
        transferMode: 'manual_chat_attachment',
        resumeId: null,
        filename: row.pinnedResumeFilename,
        byteSize: row.pinnedResumeByteLength,
        sha256: row.pinnedResumeSha256,
        withinReceiverLimit: true,
        manualAttachmentInstructions: buildManualAttachmentNote(
          'manual_chat_attachment',
          row.pinnedResumeFilename,
          row.pauseReason,
        ),
      };
    }

    const pdf = await this.releasePinnedOriginalPdfForAttempt(participant, attemptId, options);
    try {
      return {
        attemptId: row.id,
        attemptRef: row.attemptRef,
        verified: true,
        transferMode: row.pdfTransferMode,
        resumeId: pdf.metadata.id,
        filename: pdf.metadata.fileName,
        byteSize: pdf.metadata.byteSize,
        sha256: pdf.metadata.sha256,
        withinReceiverLimit: pdf.bytes.byteLength <= FORM_RECEIVER_MAX_PDF_BYTES,
        manualAttachmentInstructions: buildManualAttachmentNote(
          row.pdfTransferMode,
          pdf.metadata.fileName,
          row.pauseReason,
        ),
      };
    } finally {
      pdf.bytes.fill(0);
    }
  }

  public pauseAttempt(
    participant: AuthenticatedParticipant,
    attemptId: FormAttemptId,
    rawInput: PauseFormAttemptInput,
    options?: FormExecutionGuardOptions,
  ): FormAttemptMutationResponse {
    try {
      this.purgeExpiredEphemeralBuffers();
      const input = pauseFormAttemptInputSchema.parse(rawInput);
      const opKey = parseOperationKey(input.operationKey);
      const safePrompt = sanitizePauseQuestionPrompt(input.reason, input.questionPrompt);
      const safeMessage = controlledPauseMessage(input.reason, safePrompt);

      // Never hash arbitrary free-text caller messages into SQLite idempotency rows.
      const payloadHash = sha256Json({
        participantId: participant.participantId,
        attemptId,
        reason: input.reason,
        questionPrompt: safePrompt,
      });

      const replay = this.store.findIdempotency(
        participant.participantId,
        opKey,
        'pause',
        payloadHash,
        formAttemptViewSchema,
      );
      if (replay !== null) {
        this.assertActiveAccount(participant.participantId);
        return formAttemptMutationResponseSchema.parse({
          attempt: replay.payload,
          replayed: true,
        });
      }

      options?.assertFreshGrant?.();
      this.assertActiveAccount(participant.participantId);
      const nowIso = this.nowIso();

      const view = this.store.runInTransaction((): FormAttemptView => {
        options?.assertFreshGrant?.();
        this.assertActiveAccount(participant.participantId);
        const row = this.store.findById(participant.participantId, attemptId);
        if (row === null) {
          throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
        }
        if (row.status === 'superseded') {
          throw new FormAttemptError(
            'ATTEMPT_SUPERSEDED',
            410,
            'Cannot pause a superseded attempt.',
          );
        }
        if (row.status === 'expired') {
          throw new FormAttemptError('ATTEMPT_EXPIRED', 410, 'Cannot pause an expired attempt.');
        }
        if (!ACTIVE_ATTEMPT_STATUSES.includes(row.status)) {
          throw new FormAttemptError(
            'INVALID_STATE',
            409,
            `Cannot pause form attempt in status ${row.status}.`,
          );
        }
        if (this.isBlockedByCompletionIntentOrUnknownOutcome(row)) {
          throw new FormAttemptError(
            'INVALID_STATE',
            409,
            'Attempt has a pending or unresolved completion outcome. Inspect status before modifying it.',
          );
        }
        if (input.reason === 'unknown_outcome' && row.attemptRef === null) {
          throw new FormAttemptError(
            'INVALID_STATE',
            409,
            'Cannot pause as unknown_outcome before a controlled receiver attempt reference has been issued.',
          );
        }

        const activeForRecord = this.store.findActiveByRecord(
          participant.participantId,
          row.recordId,
        );
        if (activeForRecord?.id !== row.id) {
          throw new FormAttemptError(
            'ATTEMPT_SUPERSEDED',
            410,
            'Attempt is no longer the active attempt for this application.',
          );
        }

        const record = this.records.getRecordById(participant.participantId, row.recordId);
        if (record === null) {
          throw new FormAttemptError('NOT_FOUND', 404, `Application ${row.recordId} was not found.`);
        }

        const nextPrompt = buildFormHandoffPrompt({
          title: record.title,
          employer: record.employer,
          recordId: record.id,
          attemptId: row.id,
          attemptRef: row.attemptRef,
          formUrl:
            row.attemptRef !== null
              ? `${row.destinationUrl}?attempt=${encodeURIComponent(row.attemptRef)}`
              : null,
          pdfMode:
            input.reason === 'pdf_unavailable' || input.reason === 'pdf_transfer_unverified'
              ? 'manual_chat_attachment'
              : row.pdfTransferMode,
          resumeFilename: row.pinnedResumeFilename,
          pauseReason: input.reason,
          missingQuestionPrompt: safePrompt,
        });

        let updatedRecord = record;
        if (record.status === 'filling') {
          updatedRecord = this.records.transitionRecord({
            participantId: participant.participantId,
            recordId: record.id,
            expectedRevision: record.revision,
            eventType: 'attempt_paused',
            toStatus: 'needs_you',
            operationKey: deriveChildOperationKey(opKey, 'record_pause'),
            occurredAt: nowIso,
            metadata: {
              attemptId: row.id,
              pauseReason: input.reason,
              detail: safeMessage,
              whereToContinue:
                input.reason === 'missing_ordinary_answer' || input.reason === 'unknown_outcome'
                  ? 'here'
                  : 'chatgpt',
              ...(safePrompt !== null ? { questionPrompt: safePrompt } : {}),
              handoffPrompt: nextPrompt,
            },
          }).record;
        } else if (record.status === 'ready_for_review') {
          updatedRecord = this.records.transitionRecord({
            participantId: participant.participantId,
            recordId: record.id,
            expectedRevision: record.revision,
            eventType: 'review_invalidated',
            toStatus: 'needs_you',
            operationKey: deriveChildOperationKey(opKey, 'record_invalidate_review'),
            occurredAt: nowIso,
            metadata: {
              attemptId: row.id,
              reason: input.reason,
              detail: safeMessage,
              whereToContinue: 'here',
              handoffPrompt: nextPrompt,
            },
          }).record;
        }

        const updatedRow = this.store.updateAttempt({
          participantId: participant.participantId,
          attemptId: row.id,
          status: 'paused',
          pauseReason: input.reason,
          pauseMessage: safeMessage,
          missingQuestionPrompt: safePrompt,
          ...(row.status === 'review_ready' && input.reason !== 'unknown_outcome'
            ? { reviewContentHash: null }
            : {}),
          ...(input.reason === 'pdf_unavailable' || input.reason === 'pdf_transfer_unverified'
            ? { pdfTransferMode: 'manual_chat_attachment' as const }
            : {}),
          updatedAt: nowIso,
        });

        const built = this.buildAttemptView(updatedRow, updatedRecord, null);
        this.store.saveIdempotency({
          participantId: participant.participantId,
          operationKey: opKey,
          operationKind: 'pause',
          payloadHash,
          attemptId: row.id,
          recordId: row.recordId,
          response: sanitizeViewForReplay(built),
          createdAt: nowIso,
        });
        return built;
      });

      return formAttemptMutationResponseSchema.parse({
        attempt: view,
        replayed: false,
      });
    } catch (error) {
      mapDownstreamError(error);
    }
  }

  public async resumePausedAttempt(
    participant: AuthenticatedParticipant,
    attemptId: FormAttemptId,
    rawInput: ResumeFormAttemptInput,
    options?: FormExecutionGuardOptions,
  ): Promise<FormAttemptMutationResponse> {
    try {
      this.purgeExpiredEphemeralBuffers();
      const input = resumeFormAttemptInputSchema.parse(rawInput);
      const opKey = parseOperationKey(input.operationKey);
      // Structural metadata hash ONLY — never store raw answer text or value-derived hash in SQLite.
      const payloadHash = sha256Json({
        participantId: participant.participantId,
        attemptId,
        expectedRecordRevision: input.expectedRecordRevision,
        hasAnswerText: input.answerText !== undefined,
        saveAnswer: input.saveAnswer ?? true,
        expectedAnswerRevision: input.expectedAnswerRevision ?? null,
      });

      const replay = this.store.findIdempotency(
        participant.participantId,
        opKey,
        'resume',
        payloadHash,
        formAttemptViewSchema,
      );
      if (replay !== null) {
        this.assertActiveAccount(participant.participantId);
        return formAttemptMutationResponseSchema.parse({
          attempt: replay.payload,
          replayed: true,
        });
      }

      options?.assertFreshGrant?.();
      this.assertActiveAccount(participant.participantId);

      const row = this.store.findById(participant.participantId, attemptId);
      if (row === null) {
        throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
      }
      if (row.status === 'superseded') {
        throw new FormAttemptError('ATTEMPT_SUPERSEDED', 410, 'This attempt was superseded.');
      }
      if (row.status === 'expired') {
        throw new FormAttemptError(
          'ATTEMPT_EXPIRED',
          410,
          'This attempt expired. Start an explicit fresh restart instead.',
        );
      }
      if (this.isBlockedByCompletionIntentOrUnknownOutcome(row)) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          'Cannot resume while submission outcome is pending or unresolved. Inspect latest status first.',
        );
      }
      if (row.status !== 'paused') {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          `Only a paused form attempt can be resumed (current status: ${row.status}).`,
        );
      }
      if (row.pauseReason === null || !RECOVERABLE_PAUSE_REASONS.has(row.pauseReason)) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          `Pause reason "${String(row.pauseReason)}" cannot be resumed directly. Start a fresh attempt instead.`,
        );
      }
      if (this.isRowExpired(row)) {
        await this.markAttemptExpired(participant.participantId, row);
        throw new FormAttemptError(
          'ATTEMPT_EXPIRED',
          410,
          'This attempt expired. Start an explicit fresh restart instead.',
        );
      }

      const record = this.records.getRecordById(participant.participantId, row.recordId);
      if (record === null) {
        throw new FormAttemptError('NOT_FOUND', 404, `Application ${row.recordId} was not found.`);
      }
      if (record.revision !== input.expectedRecordRevision) {
        throw new FormAttemptError(
          'STALE_REVISION',
          409,
          `Expected record revision ${String(input.expectedRecordRevision)}, found ${String(record.revision)}.`,
        );
      }

      const pinCheck = this.verifyPinnedProfileAndAnswers(participant, row);
      if (!pinCheck.valid) {
        throw new FormAttemptError(
          'REVIEW_INVALIDATED',
          409,
          controlledPauseMessage(pinCheck.reason),
        );
      }

      const livePosting = await this.fetchAndValidateLiveReceiverPosting({
        participant,
        postingId: row.postingId,
        expectedPostingVersion: row.postingVersion,
        expectedDestinationUrl: row.destinationUrl,
        ...(options?.assertFreshGrant !== undefined
          ? { assertFreshGrant: options.assertFreshGrant }
          : {}),
      });

      const existingBuffer = this.ephemeralBuffers.get(attemptId);
      if (existingBuffer === undefined) {
        throw new FormAttemptError(
          'REVIEW_INVALIDATED',
          409,
          'Temporary in-memory form inputs are no longer available. Start a fresh attempt.',
        );
      }

      // Work on a cloned staging copy so failures never mutate the live buffer!
      const stagedFields: Partial<Record<FormOrdinaryFieldName, string>> = {
        ...existingBuffer.expectedFields,
      };
      const stagedOneOff = new Set<FormOrdinaryFieldName>(row.usedOneOffFields);
      const nextPinnedAnswers: Partial<Record<AnswerMeaningKey, number>> = {
        ...row.pinnedAnswerRevisions,
      };
      let pendingSavedAnswer: PendingSavedAnswer | null = null;
      let persistedToSavedAnswers = false;

      if (row.pauseReason === 'missing_ordinary_answer') {
        if (
          row.missingQuestionPrompt === null ||
          !KNOWN_ORDINARY_PROMPTS.has(row.missingQuestionPrompt)
        ) {
          throw new FormAttemptError(
            'VALIDATION_ERROR',
            400,
            'This paused question prompt is unrecognized and cannot be answered inline.',
          );
        }
        if (input.answerText === undefined || input.answerText.trim().length === 0) {
          throw new FormAttemptError(
            'VALIDATION_ERROR',
            400,
            'Enter your answer before resuming this attempt.',
          );
        }
        const trimmed = input.answerText.trim();
        if (row.missingQuestionPrompt === SATURDAY_QUESTION) {
          const save = input.saveAnswer !== false;
          if (!save) {
            // Validate non-sensitive value in memory without writing to SQLite.
            const ephemeral = this.scopedAnswers.submitAnswerForAttempt(
              { participant, grantedScopes: ['answers:read', 'answers:write'] },
              {
                question: SATURDAY_QUESTION,
                value: trimmed,
                save: false,
                operationKey: deriveChildOperationKey(opKey, 'resume_saturday_optout'),
              },
            );
            if (ephemeral.outcome !== 'accepted_once') {
              throw new FormAttemptError(
                'VALIDATION_ERROR',
                400,
                'Expected ephemeral one-off answer.',
              );
            }
            stagedFields.saturdayAvailability = ephemeral.value;
            stagedOneOff.add('saturdayAvailability');
          } else {
            // Check expectedAnswerRevision early and defer persistent SQLite write into final atomic tx!
            const resolved = this.scopedAnswers.resolveQuestionForAttempt(
              { participant, grantedScopes: ['answers:read'] },
              { question: SATURDAY_QUESTION },
            );
            const currentRev =
              resolved.outcome === 'reused'
                ? resolved.answer.revision
                : resolved.outcome === 'ask_user' && resolved.currentRevision !== undefined
                  ? resolved.currentRevision
                  : 0;
            if (
              input.expectedAnswerRevision !== undefined &&
              input.expectedAnswerRevision !== currentRev
            ) {
              throw new FormAttemptError(
                'STALE_REVISION',
                409,
                `Expected saved answer revision ${String(input.expectedAnswerRevision)}, found ${String(currentRev)}.`,
              );
            }
            stagedFields.saturdayAvailability = trimmed;
            stagedOneOff.delete('saturdayAvailability');
            pendingSavedAnswer = {
              value: trimmed,
              ...(input.expectedAnswerRevision !== undefined
                ? { expectedRevision: input.expectedAnswerRevision }
                : currentRev > 0
                  ? { expectedRevision: currentRev }
                  : {}),
            };
            persistedToSavedAnswers = true;
          }
        } else if (row.missingQuestionPrompt === PHONE_QUESTION) {
          if (!PHONE_PATTERN.test(trimmed)) {
            throw new FormAttemptError('VALIDATION_ERROR', 400, 'Enter a valid phone number.');
          }
          stagedFields.phone = trimmed;
          stagedOneOff.add('phone');
        } else if (row.missingQuestionPrompt === WORK_AUTH_QUESTION) {
          if (trimmed.length > 120) {
            throw new FormAttemptError(
              'VALIDATION_ERROR',
              400,
              'Work authorization answer must be 120 characters or fewer.',
            );
          }
          stagedFields.workAuthorization = trimmed;
          stagedOneOff.add('workAuthorization');
        }
      }

      const nowIso = this.nowIso();

      // Check if additional ordinary fields are still missing (multiple missing fields!).
      const nextMissing =
        row.attemptRef === null ? findNextMissingOrdinaryField(stagedFields) : null;

      if (nextMissing !== null) {
        const nextPauseMsg = controlledPauseMessage('missing_ordinary_answer', nextMissing.prompt);
        const view = this.store.runInTransaction((): FormAttemptView => {
          options?.assertFreshGrant?.();
          const freshRow = this.assertOwnedActiveAttemptInTx(participant.participantId, row, [
            'paused',
          ]);
          if (this.isBlockedByCompletionIntentOrUnknownOutcome(freshRow)) {
            throw new FormAttemptError(
              'INVALID_STATE',
              409,
              'Attempt has a pending or unresolved completion outcome. Inspect latest status first.',
            );
          }
          const freshRecord = this.records.getRecordById(participant.participantId, row.recordId);
          if (freshRecord?.revision !== input.expectedRecordRevision) {
            throw new FormAttemptError(
              'STALE_REVISION',
              409,
              'Record revision changed before answer committed.',
            );
          }
          const committedPins = this.commitPendingSavedAnswerInTx(
            participant,
            pendingSavedAnswer,
            nextPinnedAnswers,
            opKey,
          );

          // Advance record cleanly through needs_you -> filling -> needs_you for the next missing field.
          let updatedRecord = freshRecord;
          if (freshRecord.status === 'needs_you') {
            const resumed = this.records.transitionRecord({
              participantId: participant.participantId,
              recordId: freshRecord.id,
              expectedRevision: freshRecord.revision,
              eventType: 'attempt_resumed',
              toStatus: 'filling',
              operationKey: deriveChildOperationKey(opKey, 'record_resume_partial'),
              occurredAt: nowIso,
              metadata: {
                attemptId: freshRow.id,
                resolution: 'answer_provided',
                optedOutOfSaving: !persistedToSavedAnswers,
                persistedToSavedAnswers,
              },
            }).record;

            const nextPrompt = buildFormHandoffPrompt({
              title: resumed.title,
              employer: resumed.employer,
              recordId: resumed.id,
              attemptId: freshRow.id,
              attemptRef: null,
              formUrl: null,
              pdfMode: freshRow.pdfTransferMode,
              resumeFilename: freshRow.pinnedResumeFilename,
              pauseReason: 'missing_ordinary_answer',
              missingQuestionPrompt: nextMissing.prompt,
            });

            updatedRecord = this.records.transitionRecord({
              participantId: participant.participantId,
              recordId: resumed.id,
              expectedRevision: resumed.revision,
              eventType: 'attempt_paused',
              toStatus: 'needs_you',
              operationKey: deriveChildOperationKey(opKey, 'record_pause_next_field'),
              occurredAt: nowIso,
              metadata: {
                attemptId: freshRow.id,
                pauseReason: 'missing_ordinary_answer',
                detail: nextPauseMsg,
                whereToContinue: 'here',
                questionPrompt: nextMissing.prompt,
                handoffPrompt: nextPrompt,
              },
            }).record;
          }

          const updatedRow = this.store.updateAttempt({
            participantId: participant.participantId,
            attemptId: freshRow.id,
            status: 'paused',
            pauseReason: 'missing_ordinary_answer',
            pauseMessage: nextPauseMsg,
            missingQuestionPrompt: nextMissing.prompt,
            pinnedAnswerRevisions: committedPins,
            usedOneOffFields: [...stagedOneOff],
            updatedAt: nowIso,
          });

          const built = this.buildAttemptView(updatedRow, updatedRecord, null);
          this.store.saveIdempotency({
            participantId: participant.participantId,
            operationKey: opKey,
            operationKind: 'resume',
            payloadHash,
            attemptId: freshRow.id,
            recordId: freshRow.recordId,
            response: sanitizeViewForReplay(built),
            createdAt: nowIso,
          });
          return built;
        });

        // Commit staged fields into volatile buffer ONLY after SQLite transaction succeeded!
        existingBuffer.expectedFields = { ...stagedFields };
        existingBuffer.oneOffFields = new Set(stagedOneOff);

        return formAttemptMutationResponseSchema.parse({
          attempt: view,
          replayed: false,
        });
      }

      let activeAttemptRef = row.attemptRef;
      let activeExpiresAt = row.expiresAt;

      if (activeAttemptRef === null) {
        const parsedFields = formOrdinaryFieldsSchema.safeParse(stagedFields);
        if (!parsedFields.success) {
          throw new FormAttemptError(
            'VALIDATION_ERROR',
            400,
            'Required ordinary form fields are still missing. Start a fresh attempt with complete fields.',
          );
        }
        const handle = await this.receiver.createAttempt({
          postingId: livePosting.postingId,
          expectedPostingVersion: livePosting.postingVersion,
          ttlMs: this.defaultAttemptTtlMs,
          expectedFields: parsedFields.data,
          ...(row.pinnedResumeSha256 !== null && row.pinnedResumeByteLength !== null
            ? {
                expectedPdfSha256: row.pinnedResumeSha256,
                expectedPdfByteLength: row.pinnedResumeByteLength,
                ...(row.pinnedResumeFilename !== null
                  ? { expectedPdfFilename: row.pinnedResumeFilename }
                  : {}),
              }
            : {}),
        });
        try {
          options?.assertFreshGrant?.();
          this.assertActiveAccount(participant.participantId);
        } catch (guardError) {
          await this.bestEffortCancelReceiverAttempt(handle.attemptRef);
          throw guardError;
        }
        activeAttemptRef = handle.attemptRef;
        activeExpiresAt = handle.expiresAt;
      }

      let view: FormAttemptView;
      try {
        view = this.store.runInTransaction((): FormAttemptView => {
          options?.assertFreshGrant?.();
          const freshRow = this.assertOwnedActiveAttemptInTx(participant.participantId, row, [
            'paused',
          ]);
          if (this.isBlockedByCompletionIntentOrUnknownOutcome(freshRow)) {
            throw new FormAttemptError(
              'INVALID_STATE',
              409,
              'Attempt has a pending or unresolved completion outcome. Inspect latest status first.',
            );
          }
          const freshRecord = this.records.getRecordById(participant.participantId, row.recordId);
          if (freshRecord?.revision !== input.expectedRecordRevision) {
            throw new FormAttemptError(
              'STALE_REVISION',
              409,
              'Record revision changed before resume committed.',
            );
          }

          const committedPins = this.commitPendingSavedAnswerInTx(
            participant,
            pendingSavedAnswer,
            nextPinnedAnswers,
            opKey,
          );

          let updatedRecord = freshRecord;
          if (freshRecord.status === 'needs_you') {
            updatedRecord = this.records.transitionRecord({
              participantId: participant.participantId,
              recordId: freshRecord.id,
              expectedRevision: freshRecord.revision,
              eventType: 'attempt_resumed',
              toStatus: 'filling',
              operationKey: deriveChildOperationKey(opKey, 'record_resume'),
              occurredAt: nowIso,
              metadata: {
                attemptId: freshRow.id,
                attemptRef: activeAttemptRef,
                resolution:
                  freshRow.pauseReason === 'missing_ordinary_answer'
                    ? 'answer_provided'
                    : 'resumed_attempt',
                optedOutOfSaving: !persistedToSavedAnswers,
                persistedToSavedAnswers,
              },
            }).record;
          }

          const updatedRow = this.store.updateAttempt({
            participantId: participant.participantId,
            attemptId: freshRow.id,
            status: 'awaiting_submission',
            attemptRef: activeAttemptRef,
            expiresAt: activeExpiresAt,
            pauseReason: null,
            pauseMessage: null,
            missingQuestionPrompt: null,
            pinnedAnswerRevisions: committedPins,
            usedOneOffFields: [...stagedOneOff],
            updatedAt: nowIso,
          });

          const built = this.buildAttemptView(updatedRow, updatedRecord, null);
          this.store.saveIdempotency({
            participantId: participant.participantId,
            operationKey: opKey,
            operationKind: 'resume',
            payloadHash,
            attemptId: freshRow.id,
            recordId: freshRow.recordId,
            response: sanitizeViewForReplay(built),
            createdAt: nowIso,
          });
          return built;
        });
      } catch (txError) {
        if (row.attemptRef === null) {
          await this.bestEffortCancelReceiverAttempt(activeAttemptRef);
        }
        throw txError;
      }

      existingBuffer.attemptRef = activeAttemptRef;
      existingBuffer.expiresAtMs =
        activeExpiresAt !== null
          ? Date.parse(activeExpiresAt)
          : existingBuffer.expiresAtMs;
      existingBuffer.expectedFields = { ...stagedFields };
      existingBuffer.oneOffFields = new Set(stagedOneOff);

      return formAttemptMutationResponseSchema.parse({
        attempt: view,
        replayed: false,
      });
    } catch (error) {
      mapDownstreamError(error);
    }
  }

  public async verifyReceipt(
    participant: AuthenticatedParticipant,
    attemptId: FormAttemptId,
    rawInput: VerifyFormReceiptInput,
    options?: FormExecutionGuardOptions,
  ): Promise<FormAttemptMutationResponse> {
    try {
      this.purgeExpiredEphemeralBuffers();
      const input = verifyFormReceiptInputSchema.parse(rawInput);
      const opKey = parseOperationKey(input.operationKey);
      const payloadHash = sha256Json({
        participantId: participant.participantId,
        attemptId,
        attemptRef: input.attemptRef,
        receiptId: input.receiptId,
      });

      const replay = this.store.findIdempotency(
        participant.participantId,
        opKey,
        'submit_verify',
        payloadHash,
        formAttemptViewSchema,
      );
      if (replay !== null) {
        this.assertActiveAccount(participant.participantId);
        return formAttemptMutationResponseSchema.parse({
          attempt: replay.payload,
          replayed: true,
        });
      }

      options?.assertFreshGrant?.();
      this.assertActiveAccount(participant.participantId);

      const row = this.store.findById(participant.participantId, attemptId);
      if (row === null) {
        throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
      }
      if (row.status === 'superseded') {
        throw new FormAttemptError(
          'ATTEMPT_SUPERSEDED',
          410,
          'This attempt reference was superseded by a newer attempt and can no longer be verified.',
        );
      }
      if (row.status === 'expired') {
        throw new FormAttemptError(
          'ATTEMPT_EXPIRED',
          410,
          'This attempt reference expired. Start an explicit fresh restart.',
        );
      }
      if (
        row.status === 'cancelled' ||
        row.status === 'completed_simulated' ||
        row.status === 'invalidated' ||
        row.status === 'review_ready'
      ) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          `Cannot verify a receipt for an attempt in status ${row.status}.`,
        );
      }
      if (this.isBlockedByCompletionIntentOrUnknownOutcome(row)) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          'This attempt has a pending or unresolved completion outcome. Inspect latest status before taking any other action.',
        );
      }
      if (
        row.status === 'paused' &&
        (row.pauseReason === null ||
          (!RECOVERABLE_PAUSE_REASONS.has(row.pauseReason) &&
            row.pauseReason !== 'forged_receipt'))
      ) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          `Cannot verify a receipt for a non-recoverable paused attempt (${String(row.pauseReason)}). Start a fresh attempt instead.`,
        );
      }
      if (row.attemptRef === null || row.attemptRef !== input.attemptRef) {
        throw new FormAttemptError(
          'FORGED_RECEIPT',
          409,
          'Submitted attempt reference does not match this active attempt.',
        );
      }
      if (this.isRowExpired(row)) {
        await this.markAttemptExpired(participant.participantId, row);
        throw new FormAttemptError(
          'ATTEMPT_EXPIRED',
          410,
          'This attempt expired before verification completed.',
        );
      }

      let evidence: ReceiverAttemptEvidence;
      try {
        evidence = await this.receiver.getEvidence(input.attemptRef);
      } catch (err) {
        if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_EXPIRED') {
          await this.markAttemptExpired(participant.participantId, row);
          throw new FormAttemptError(
            'ATTEMPT_EXPIRED',
            410,
            'This attempt expired on the controlled receiver. Start an explicit fresh restart.',
          );
        }
        if (err instanceof ReceiverClientError && err.isTransportFailure) {
          this.pauseAttemptForReason(
            participant.participantId,
            row,
            'receiver_unavailable',
            controlledPauseMessage('receiver_unavailable'),
          );
        }
        throw err;
      }

      let verifyResult;
      try {
        verifyResult = await this.receiver.verifyReceipt(input.attemptRef, input.receiptId);
      } catch (err) {
        if (err instanceof ReceiverClientError && err.receiverCode === 'RECEIPT_MISMATCH') {
          this.pauseAttemptForReason(
            participant.participantId,
            row,
            'forged_receipt',
            controlledPauseMessage('forged_receipt'),
          );
          throw new FormAttemptError(
            'FORGED_RECEIPT',
            409,
            'Receipt ID does not match the controlled receiver submission.',
          );
        }
        if (err instanceof ReceiverClientError && err.isTransportFailure) {
          this.pauseAttemptForReason(
            participant.participantId,
            row,
            'receiver_unavailable',
            controlledPauseMessage('receiver_unavailable'),
          );
        }
        throw err;
      }

      // Immediately recheck active grant and active account after receiver awaits before committing!
      options?.assertFreshGrant?.();
      this.assertActiveAccount(participant.participantId);

      if (evidence.receipt.receiptId !== input.receiptId) {
        this.pauseAttemptForReason(
          participant.participantId,
          row,
          'forged_receipt',
          controlledPauseMessage('forged_receipt'),
        );
        throw new FormAttemptError(
          'FORGED_RECEIPT',
          409,
          'Receipt ID does not match the controlled receiver submission.',
        );
      }

      if (
        !evidence.postingStillCurrent ||
        !verifyResult.postingStillCurrent ||
        evidence.currentPostingRevision !== row.postingRevision ||
        evidence.currentPostingVersion !== row.postingVersion
      ) {
        await this.invalidateAttemptForPostingChange(
          participant.participantId,
          row,
          evidence.postingState,
        );
        throw new FormAttemptError(
          evidence.postingState === 'closed' ? 'POSTING_CLOSED' : 'POSTING_CHANGED',
          409,
          'The controlled posting changed or closed. Start a fresh review.',
        );
      }

      // Independent server-side comparison against in-memory expected fields — FAIL CLOSED if
      // volatile buffer was lost on server restart and cannot perform exact local verification!
      const localCheck = this.verifyLocalExpectedFields(row, evidence.receivedFields);
      if (localCheck.lostEphemeral) {
        await this.invalidateReviewAndPurge(
          participant.participantId,
          row,
          'verification_mismatch',
          'Exact local field verification could not be completed after a server restart. Start a fresh attempt.',
        );
        throw new FormAttemptError(
          'REVIEW_INVALIDATED',
          409,
          'Exact local field verification could not be completed after a server restart. Start a fresh attempt.',
        );
      }

      const combinedMismatches = Array.from(
        new Set<FormOrdinaryFieldName>([
          ...evidence.fieldComparison.mismatchedFields,
          ...verifyResult.fieldComparison.mismatchedFields,
          ...localCheck.mismatchedFields,
        ]),
      );
      const fieldsMatched =
        evidence.fieldComparison.matched &&
        verifyResult.fieldComparison.matched &&
        combinedMismatches.length === 0;

      const pinnedPdfMatches =
        (row.pinnedResumeSha256 === null ||
          evidence.fileEvidence.receivedSha256 === row.pinnedResumeSha256) &&
        (row.pinnedResumeByteLength === null ||
          evidence.fileEvidence.receivedByteLength === row.pinnedResumeByteLength);
      const exactPdfBytesMatched =
        evidence.fileEvidence.exactBytesMatch &&
        verifyResult.fileEvidence.exactBytesMatch &&
        pinnedPdfMatches;

      // Verify profile revision and pinned answers have not drifted since attempt start.
      const pinCheck = this.verifyPinnedProfileAndAnswers(participant, row);
      const nowIso = this.nowIso();

      if (!pinCheck.valid) {
        const message = controlledPauseMessage(pinCheck.reason);
        this.pauseAttemptForReason(participant.participantId, row, pinCheck.reason, message);
        throw new FormAttemptError('REVIEW_INVALIDATED', 409, message);
      }

      if (
        !verifyResult.verified ||
        !evidence.validForReview ||
        !fieldsMatched ||
        !exactPdfBytesMatched
      ) {
        const failureMessage = controlledPauseMessage('verification_mismatch');

        this.store.runInTransaction(() => {
          const freshRow = this.assertOwnedActiveAttemptInTx(participant.participantId, row, [
            'awaiting_submission',
            'paused',
          ]);
          if (this.isBlockedByCompletionIntentOrUnknownOutcome(freshRow)) {
            throw new FormAttemptError(
              'INVALID_STATE',
              409,
              'Attempt has a pending or unresolved completion outcome. Inspect latest status first.',
            );
          }
          const currentRecord = this.records.getRecordById(
            participant.participantId,
            freshRow.recordId,
          );
          if (currentRecord?.status === 'filling') {
            this.records.transitionRecord({
              participantId: participant.participantId,
              recordId: currentRecord.id,
              expectedRevision: currentRecord.revision,
              eventType: 'attempt_paused',
              toStatus: 'needs_you',
              operationKey: deriveChildOperationKey(opKey, 'record_mismatch_pause'),
              occurredAt: nowIso,
              metadata: {
                attemptId: freshRow.id,
                pauseReason: 'verification_mismatch',
                fieldsMatched,
                mismatchedFields: combinedMismatches,
                exactPdfBytesMatched,
                detail: failureMessage,
                whereToContinue: 'here',
              },
            });
          }

          this.store.updateAttempt({
            participantId: participant.participantId,
            attemptId: freshRow.id,
            status: 'paused',
            receiptId: input.receiptId,
            pauseReason: 'verification_mismatch',
            pauseMessage: failureMessage,
            reviewContentHash: null,
            fieldsMatched,
            mismatchedFields: combinedMismatches,
            pdfBytesMatched: exactPdfBytesMatched,
            pdfFilenameMatched: evidence.fileEvidence.filenameMatch,
            receivedPdfSha256: evidence.fileEvidence.receivedSha256,
            receivedPdfByteLength: evidence.fileEvidence.receivedByteLength,
            verifiedAt: nowIso,
            updatedAt: nowIso,
          });
        });

        throw new FormAttemptError('VERIFICATION_FAILED', 409, failureMessage, {
          fieldsMatched,
          mismatchedFields: combinedMismatches,
          exactPdfBytesMatched,
        });
      }

      // Generate an opaque random review token bound to immutable receiver evidence
      // (never derived from one-off answer text!).
      const opaqueReviewToken = generateOpaqueReviewToken();

      const view = this.store.runInTransaction((): FormAttemptView => {
        options?.assertFreshGrant?.();
        const freshRow = this.assertOwnedActiveAttemptInTx(participant.participantId, row, [
          'awaiting_submission',
          'paused',
        ]);
        if (this.isBlockedByCompletionIntentOrUnknownOutcome(freshRow)) {
          throw new FormAttemptError(
            'INVALID_STATE',
            409,
            'Attempt has a pending or unresolved completion outcome. Inspect latest status first.',
          );
        }

        const currentRecord = this.records.getRecordById(
          participant.participantId,
          freshRow.recordId,
        );
        if (
          currentRecord === null ||
          (currentRecord.status !== 'filling' && currentRecord.status !== 'needs_you')
        ) {
          throw new FormAttemptError(
            'INVALID_STATE',
            409,
            'Application record is no longer eligible to enter review.',
          );
        }

        const reviewRecord = this.records.transitionRecord({
          participantId: participant.participantId,
          recordId: currentRecord.id,
          expectedRevision: currentRecord.revision,
          eventType: 'review_ready',
          toStatus: 'ready_for_review',
          operationKey: deriveChildOperationKey(opKey, 'record_review_ready'),
          occurredAt: nowIso,
          metadata: {
            attemptId: freshRow.id,
            attemptRef: input.attemptRef,
            receiptId: input.receiptId,
            reviewContentHash: opaqueReviewToken,
            fieldsMatched: true,
            exactPdfBytesMatched: true,
            answerRevisions: freshRow.pinnedAnswerRevisions,
            usedAnswerMeanings: Object.keys(freshRow.pinnedAnswerRevisions),
            whereToContinue: 'here',
            detail:
              'Controlled form receipt verified. Review exact fields and PDF match in Tapjob web before completing simulation.',
          },
        }).record;

        const updatedRow = this.store.updateAttempt({
          participantId: participant.participantId,
          attemptId: freshRow.id,
          status: 'review_ready',
          receiptId: input.receiptId,
          pauseReason: null,
          pauseMessage: null,
          missingQuestionPrompt: null,
          reviewContentHash: opaqueReviewToken,
          fieldsMatched: true,
          mismatchedFields: [],
          pdfBytesMatched: true,
          pdfFilenameMatched: evidence.fileEvidence.filenameMatch,
          receivedPdfSha256: evidence.fileEvidence.receivedSha256,
          receivedPdfByteLength: evidence.fileEvidence.receivedByteLength,
          verifiedAt: nowIso,
          updatedAt: nowIso,
        });

        const built = this.buildAttemptView(updatedRow, reviewRecord, evidence);
        this.store.saveIdempotency({
          participantId: participant.participantId,
          operationKey: opKey,
          operationKind: 'submit_verify',
          payloadHash,
          attemptId: freshRow.id,
          recordId: freshRow.recordId,
          response: sanitizeViewForReplay(built),
          createdAt: nowIso,
        });
        return built;
      });

      return formAttemptMutationResponseSchema.parse({
        attempt: view,
        replayed: false,
      });
    } catch (error) {
      mapDownstreamError(error);
    }
  }

  public async completeSimulation(
    participant: AuthenticatedParticipant,
    attemptId: FormAttemptId,
    rawInput: CompleteSimulationInput,
  ): Promise<FormAttemptMutationResponse> {
    try {
      this.purgeExpiredEphemeralBuffers();
      // Strictly web-session only! MCP tools can NEVER supply consent or complete simulation.
      if (participant.authSource !== 'web_session') {
        throw new FormAttemptError(
          'WEB_APPROVAL_REQUIRED',
          403,
          'Explicit simulation completion requires a signed-in web session. MCP tools cannot supply consent or mark a simulation complete.',
        );
      }

      this.assertActiveAccount(participant.participantId);

      const input = completeSimulationInputSchema.parse(rawInput);
      const opKey = parseOperationKey(input.operationKey);
      const payloadHash = sha256Json({
        participantId: participant.participantId,
        attemptId,
        expectedRecordRevision: input.expectedRecordRevision,
        contentHash: input.contentHash,
      });

      const replay = this.store.findIdempotency(
        participant.participantId,
        opKey,
        'complete_simulation',
        payloadHash,
        formAttemptViewSchema,
      );
      if (replay !== null) {
        return formAttemptMutationResponseSchema.parse({
          attempt: replay.payload,
          replayed: true,
        });
      }

      const row = this.store.findById(participant.participantId, attemptId);
      if (row === null) {
        throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
      }
      if (row.status === 'completed_simulated') {
        throw new FormAttemptError('INVALID_STATE', 409, 'This simulation was already completed.');
      }
      if (row.status === 'expired') {
        throw new FormAttemptError(
          'ATTEMPT_EXPIRED',
          410,
          'This review expired. Start a fresh attempt after rechecking the opening.',
        );
      }
      if (row.status === 'superseded') {
        throw new FormAttemptError(
          'ATTEMPT_SUPERSEDED',
          410,
          'This attempt was superseded by a newer attempt.',
        );
      }
      if (this.isBlockedByCompletionIntentOrUnknownOutcome(row)) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          'A completion request for this attempt is already pending or unresolved. Inspect latest status before retrying.',
        );
      }
      if (
        row.status !== 'review_ready' ||
        row.attemptRef === null ||
        row.receiptId === null ||
        row.reviewContentHash === null
      ) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          `Attempt ${attemptId} is not ready for explicit simulation completion (status: ${row.status}).`,
        );
      }
      if (this.isRowExpired(row)) {
        await this.markAttemptExpired(participant.participantId, row);
        throw new FormAttemptError(
          'ATTEMPT_EXPIRED',
          410,
          'This review expired before simulation completion.',
        );
      }
      if (row.reviewContentHash !== input.contentHash) {
        throw new FormAttemptError(
          'CONTENT_MISMATCH',
          409,
          'Review content changed and no longer matches the approved review snapshot. Reload and review again.',
        );
      }

      const record = this.records.getRecordById(participant.participantId, row.recordId);
      if (record === null) {
        throw new FormAttemptError('NOT_FOUND', 404, `Application ${row.recordId} was not found.`);
      }
      if (record.status !== 'ready_for_review') {
        throw new FormAttemptError(
          'REVIEW_INVALIDATED',
          409,
          `Application is no longer in review (status: ${record.status}).`,
        );
      }
      if (record.revision !== input.expectedRecordRevision) {
        throw new FormAttemptError(
          'STALE_REVISION',
          409,
          `Expected record revision ${String(input.expectedRecordRevision)}, found ${String(record.revision)}.`,
        );
      }

      // Re-verify pinned profile/resume and pinned saved answers BEFORE checking receiver evidence.
      const pinCheck = this.verifyPinnedProfileAndAnswers(participant, row);
      if (!pinCheck.valid) {
        const message = controlledPauseMessage(pinCheck.reason);
        await this.invalidateReviewAndPurge(
          participant.participantId,
          row,
          pinCheck.reason,
          message,
        );
        throw new FormAttemptError('REVIEW_INVALIDATED', 409, message);
      }

      // Require available, matching live exact review evidence BEFORE persisting completion intent!
      let liveEvidence: ReceiverAttemptEvidence;
      try {
        liveEvidence = await this.receiver.getEvidence(row.attemptRef);
      } catch (err) {
        if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_EXPIRED') {
          await this.markAttemptExpired(participant.participantId, row);
          throw new FormAttemptError(
            'ATTEMPT_EXPIRED',
            410,
            'This review expired on the controlled receiver.',
          );
        }
        if (err instanceof ReceiverClientError && err.isTransportFailure) {
          throw new FormAttemptError(
            'RECEIVER_UNAVAILABLE',
            503,
            'Exact review evidence is temporarily unavailable from the controlled receiver. Inspect status before approving.',
          );
        }
        if (
          err instanceof ReceiverClientError &&
          (err.receiverCode === 'ATTEMPT_CANCELLED' ||
            err.receiverCode === 'ATTEMPT_SUPERSEDED' ||
            err.receiverCode === 'ATTEMPT_NOT_FOUND')
        ) {
          await this.invalidateReviewAndPurge(
            participant.participantId,
            row,
            'verification_mismatch',
            'Controlled receiver review evidence is no longer available. Start a fresh attempt.',
          );
          throw new FormAttemptError(
            'REVIEW_INVALIDATED',
            409,
            'Controlled receiver review evidence is no longer available. Start a fresh attempt.',
          );
        }
        throw err;
      }

      this.assertActiveAccount(participant.participantId);

      const localCheck = this.verifyLocalExpectedFields(row, liveEvidence.receivedFields);
      const evidenceMatches = this.doesLiveEvidenceMatchRow(row, liveEvidence) && localCheck.ok;
      if (!liveEvidence.postingStillCurrent) {
        await this.invalidateAttemptForPostingChange(
          participant.participantId,
          row,
          liveEvidence.postingState,
        );
        throw new FormAttemptError(
          liveEvidence.postingState === 'closed' ? 'POSTING_CLOSED' : 'POSTING_CHANGED',
          409,
          'The controlled posting changed or closed before simulation completion.',
        );
      }
      if (!evidenceMatches) {
        const message = localCheck.lostEphemeral
          ? 'Exact local field verification could not be completed after a server restart. Start a fresh attempt.'
          : controlledPauseMessage('verification_mismatch');
        await this.invalidateReviewAndPurge(
          participant.participantId,
          row,
          'verification_mismatch',
          message,
        );
        throw new FormAttemptError('REVIEW_INVALIDATED', 409, message);
      }

      // Persist explicit web approval completion intent BEFORE calling receiver.completeAttempt!
      const intentIso = this.nowIso();
      const completionIntent: StoredCompletionIntent = {
        operationKey: opKey,
        expectedRecordRevision: input.expectedRecordRevision,
        contentHash: input.contentHash,
        recordedAt: intentIso,
      };

      this.store.runInTransaction(() => {
        const freshRow = this.assertOwnedActiveAttemptInTx(participant.participantId, row, [
          'review_ready',
        ]);
        if (this.isBlockedByCompletionIntentOrUnknownOutcome(freshRow)) {
          throw new FormAttemptError(
            'INVALID_STATE',
            409,
            'A completion request for this attempt is already pending or unresolved. Inspect latest status first.',
          );
        }
        if (freshRow.reviewContentHash !== input.contentHash) {
          throw new FormAttemptError(
            'CONTENT_MISMATCH',
            409,
            'Review content changed before completion intent could be recorded.',
          );
        }
        const freshRecord = this.records.getRecordById(
          participant.participantId,
          freshRow.recordId,
        );
        if (
          freshRecord?.status !== 'ready_for_review' ||
          freshRecord.revision !== input.expectedRecordRevision
        ) {
          throw new FormAttemptError(
            'STALE_REVISION',
            409,
            'Application record changed concurrently before approval could be recorded.',
          );
        }
        this.store.updateAttempt({
          participantId: participant.participantId,
          attemptId: freshRow.id,
          completionIntent,
          updatedAt: intentIso,
        });
      });

      // Mark this exact completionIntent in-flight so overlapping Inspect calls return pending
      // without querying/cancelling the receiver or clearing the durable intent.
      this.inFlightCompletions.set(row.id, completionIntent);
      try {
        // Receiver independently revalidates posting currency, active attempt, bound receipt,
        // exact ordinary fields, and exact PDF bytes, marks simulated completion, and zeroes memory.
        try {
          await this.receiver.completeAttempt(row.attemptRef, row.receiptId);
        } catch (err) {
          if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_COMPLETED') {
            // Receiver already completed this exact attempt after we persisted completionIntent -> reconcile!
          } else if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_NOT_FOUND') {
            // Receiver lost volatile attempt state (e.g. receiver restarted) after completionIntent was persisted.
            // Preserve uncertainty honestly without re-enabling duplicate completion.
            this.markUnresolvedUnknownOutcomeInTx(participant.participantId, row, completionIntent);
            throw new FormAttemptError(
              'INVALID_STATE',
              409,
              controlledPauseMessage('unresolved_unknown_outcome'),
            );
          } else if (
            err instanceof ReceiverClientError &&
            (err.receiverCode === 'ATTEMPT_CANCELLED' ||
              err.receiverCode === 'ATTEMPT_SUPERSEDED')
          ) {
            // Controlled receiver confirmed terminal non-completion -> resolve cleanly without permanent lock.
            this.resolveConfirmedNoCompletionInTx(
              participant.participantId,
              row,
              err.receiverCode,
              completionIntent,
            );
            throw err;
          } else if (
            err instanceof ReceiverClientError &&
            (err.receiverCode === 'POSTING_CHANGED' || err.receiverCode === 'POSTING_CLOSED')
          ) {
            await this.invalidateAttemptForPostingChange(
              participant.participantId,
              row,
              err.receiverCode === 'POSTING_CLOSED' ? 'closed' : 'changed',
              { expectedCompletionIntent: completionIntent },
            );
            throw err;
          } else if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_EXPIRED') {
            await this.markAttemptExpired(participant.participantId, row, {
              expectedCompletionIntent: completionIntent,
            });
            throw err;
          } else if (
            err instanceof ReceiverClientError &&
            (err.receiverCode === 'RECEIPT_MISMATCH' ||
              err.receiverCode === 'REVIEW_VERIFICATION_FAILED' ||
              err.receiverCode === 'ATTEMPT_NOT_SUBMITTED')
          ) {
            // Explicit definitive receiver refusal before completion -> safe to clear this exact intent.
            this.clearCompletionIntentInTx(participant.participantId, row, completionIntent);
            throw err;
          } else {
            // Transport failure, timeout, 5xx, malformed JSON/schema, or any ambiguous error:
            // preserve exact completionIntent and pause in unknown_outcome until Inspect settles it!
            this.pauseAttemptForReason(
              participant.participantId,
              row,
              'unknown_outcome',
              controlledPauseMessage('unknown_outcome'),
              { preserveCompletionIntent: true, expectedCompletionIntent: completionIntent },
            );
            throw new FormAttemptError(
              'RECEIVER_UNAVAILABLE',
              503,
              'Could not confirm receiver completion. Attempt is paused with an unknown outcome until inspected.',
            );
          }
        }

        // Receiver confirmed completion! Finalize locally; if the local transaction fails,
        // keep completionIntent + pause as unknown_outcome so Inspect reconciles cleanly.
        try {
          const finalized = this.finalizeCompletedSimulationInTx(
            participant,
            row,
            completionIntent,
          );
          return formAttemptMutationResponseSchema.parse({
            attempt: finalized,
            replayed: false,
          });
        } catch (localTxError) {
          try {
            this.pauseAttemptForReason(
              participant.participantId,
              row,
              'unknown_outcome',
              controlledPauseMessage('unknown_outcome'),
              { preserveCompletionIntent: true, expectedCompletionIntent: completionIntent },
            );
          } catch {
            // Preserve persisted completionIntent even if secondary pause write also failed.
          }
          throw localTxError;
        }
      } finally {
        const currentInFlight = this.inFlightCompletions.get(row.id) ?? null;
        if (sameCompletionIntent(currentInFlight, completionIntent)) {
          this.inFlightCompletions.delete(row.id);
        }
      }
    } catch (error) {
      mapDownstreamError(error);
    }
  }

  public async restartAttempt(
    participant: AuthenticatedParticipant,
    previousAttemptId: FormAttemptId,
    rawInput: RestartFormAttemptInput,
    options?: FormExecutionGuardOptions,
  ): Promise<FormAttemptMutationResponse> {
    try {
      this.purgeExpiredEphemeralBuffers();
      const input = restartFormAttemptInputSchema.parse(rawInput);
      const opKey = parseOperationKey(input.operationKey);
      // Structural metadata hash ONLY — never store raw one-off values or value-derived hashes in SQLite.
      const payloadHash = sha256Json({
        participantId: participant.participantId,
        previousAttemptId,
        expectedRecordRevision: input.expectedRecordRevision,
        snapshotId: input.snapshotId ?? null,
        snapshotVersion: input.snapshotVersion ?? null,
        expectedDestinationUrl: input.expectedDestinationUrl ?? null,
        hasFullName: input.fullName !== undefined,
        hasPhone: input.phone !== undefined,
        hasWorkAuthorization: input.workAuthorization !== undefined,
        hasSaturdayAvailability: input.saturdayAvailability !== undefined,
        saveSaturdayAvailability: input.saveSaturdayAvailability ?? true,
        allowManualPdfFallback: input.allowManualPdfFallback ?? false,
      });

      const replay = this.store.findIdempotency(
        participant.participantId,
        opKey,
        'restart',
        payloadHash,
        formAttemptViewSchema,
      );
      if (replay !== null) {
        this.assertActiveAccount(participant.participantId);
        return formAttemptMutationResponseSchema.parse({
          attempt: replay.payload,
          replayed: true,
        });
      }

      options?.assertFreshGrant?.();
      const activeAccount = this.assertActiveAccount(participant.participantId);

      const previousRow = this.store.findById(participant.participantId, previousAttemptId);
      if (previousRow === null) {
        throw new FormAttemptError(
          'NOT_FOUND',
          404,
          `Previous attempt ${previousAttemptId} was not found.`,
        );
      }
      if (previousRow.status === 'completed_simulated') {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          'A completed simulation cannot be restarted.',
        );
      }
      if (previousRow.status === 'superseded') {
        throw new FormAttemptError(
          'ATTEMPT_SUPERSEDED',
          410,
          'This attempt was already superseded by a newer attempt.',
        );
      }
      if (this.isBlockedByCompletionIntentOrUnknownOutcome(previousRow)) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          'Cannot restart while the previous submission has a pending or unresolved outcome. Inspect latest status first.',
        );
      }

      // Prevent a terminal/older attempt from restarting while a newer active attempt owns the record!
      const currentActive = this.store.findActiveByRecord(
        participant.participantId,
        previousRow.recordId,
      );
      if (currentActive !== null && currentActive.id !== previousRow.id) {
        throw new FormAttemptError(
          'ACTIVE_ATTEMPT_EXISTS',
          409,
          `A newer active attempt (${currentActive.id}) already exists for this application.`,
        );
      }

      const record = this.records.getRecordById(participant.participantId, previousRow.recordId);
      if (record === null) {
        throw new FormAttemptError(
          'NOT_FOUND',
          404,
          `Application ${previousRow.recordId} was not found.`,
        );
      }
      if (record.revision !== input.expectedRecordRevision) {
        throw new FormAttemptError(
          'STALE_REVISION',
          409,
          `Expected record revision ${String(input.expectedRecordRevision)}, found ${String(record.revision)}.`,
        );
      }

      const targetSnapshotId = input.snapshotId ?? previousRow.snapshotId;
      const targetSnapshotVersion = input.snapshotVersion ?? previousRow.snapshotVersion;
      const requireFreshReadyReview =
        previousRow.pauseReason === 'posting_changed' ||
        previousRow.pauseReason === 'posting_closed' ||
        previousRow.status === 'invalidated' ||
        record.status === 'check_first';

      // Always validate owned reviewed snapshot, winning version, job membership, and posting alignment!
      const { snapshot, item: snapshotItem } = this.openings.validateReviewedSnapshotForRestart(
        participant,
        targetSnapshotId,
        targetSnapshotVersion,
        previousRow.recordId,
        {
          allowedRecordStatuses: ['ready', 'filling', 'needs_you', 'ready_for_review'],
          requireFreshReadyReview,
        },
      );
      if (snapshotItem.postingId !== previousRow.postingId) {
        throw new FormAttemptError(
          'SNAPSHOT_INVALID',
          409,
          'Reviewed snapshot does not match this application’s posting.',
        );
      }

      const profile = this.requireScopedProfile(participant);

      // Recheck live receiver posting against the reviewed snapshot's postingVersion AND latest hard rules!
      // If the receiver posting changed since the snapshot, this rejects with POSTING_CHANGED so a new
      // reviewed snapshot is required before restarting.
      const livePosting = await this.fetchAndValidateLiveReceiverPosting({
        participant,
        postingId: previousRow.postingId,
        expectedPostingVersion: snapshotItem.postingVersion,
        ...(input.expectedDestinationUrl !== undefined
          ? { expectedDestinationUrl: input.expectedDestinationUrl }
          : {}),
        ...(options?.assertFreshGrant !== undefined
          ? { assertFreshGrant: options.assertFreshGrant }
          : {}),
      });

      // Preserve prior in-memory non-sensitive fields only if caller didn't supply replacements,
      // then immediately purge the old attempt's buffer after commit.
      const prevBuffer = this.ephemeralBuffers.get(previousRow.id);
      const mergedInput: StartFormAttemptInput = {
        snapshotId: snapshot.id,
        snapshotVersion: snapshot.version,
        operationKey: opKey,
        ...(input.expectedDestinationUrl !== undefined
          ? { expectedDestinationUrl: input.expectedDestinationUrl }
          : {}),
        ...(input.fullName !== undefined
          ? { fullName: input.fullName }
          : prevBuffer?.expectedFields.fullName !== undefined
            ? { fullName: prevBuffer.expectedFields.fullName }
            : {}),
        ...(input.phone !== undefined
          ? { phone: input.phone }
          : prevBuffer?.expectedFields.phone !== undefined
            ? { phone: prevBuffer.expectedFields.phone }
            : {}),
        ...(input.workAuthorization !== undefined
          ? { workAuthorization: input.workAuthorization }
          : prevBuffer?.expectedFields.workAuthorization !== undefined
            ? { workAuthorization: prevBuffer.expectedFields.workAuthorization }
            : {}),
        ...(input.saturdayAvailability !== undefined
          ? { saturdayAvailability: input.saturdayAvailability }
          : {}),
        ...(input.saveSaturdayAvailability !== undefined
          ? { saveSaturdayAvailability: input.saveSaturdayAvailability }
          : {}),
        ...(input.allowManualPdfFallback !== undefined
          ? { allowManualPdfFallback: input.allowManualPdfFallback }
          : {}),
      };

      const prepared = this.prepareInputsAndPdfPlan({
        participant,
        profile,
        accountEmail: activeAccount.email,
        accountDisplayName: activeAccount.displayName || profile.firstName,
        parentOperationKey: opKey,
        input: mergedInput,
        ...(options?.assertFreshGrant !== undefined
          ? { assertFreshGrant: options.assertFreshGrant }
          : {}),
      });

      const destinationUrl = `${this.receiver.getPublicOrigin()}${livePosting.formPath}`;
      const newAttemptId = generateAttemptId();
      const nowMs = this.clock.now().getTime();
      const nowIso = new Date(nowMs).toISOString();

      let newHandle: {
        readonly attemptRef: string;
        readonly postingRevision: number;
        readonly postingVersion: string;
        readonly expiresAt: string;
        readonly expectedPdfSha256: string;
        readonly expectedPdfByteLength: number;
      } | null = null;

      // Recheck latest attempt & record revision AFTER network await and BEFORE any destructive receiver call!
      const preReceiverPrev = this.store.findById(participant.participantId, previousRow.id);
      const preReceiverActive = this.store.findActiveByRecord(
        participant.participantId,
        previousRow.recordId,
      );
      const preReceiverRecord = this.records.getRecordById(
        participant.participantId,
        previousRow.recordId,
      );
      if (
        preReceiverPrev === null ||
        preReceiverPrev.status === 'superseded' ||
        preReceiverPrev.status === 'completed_simulated' ||
        this.isBlockedByCompletionIntentOrUnknownOutcome(preReceiverPrev) ||
        preReceiverPrev.attemptRef !== previousRow.attemptRef ||
        (preReceiverActive !== null && preReceiverActive.id !== preReceiverPrev.id)
      ) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          'Previous attempt changed concurrently and can no longer be restarted.',
        );
      }
      if (preReceiverRecord?.revision !== input.expectedRecordRevision) {
        throw new FormAttemptError(
          'STALE_REVISION',
          409,
          `Expected record revision ${String(input.expectedRecordRevision)}, found ${String(preReceiverRecord?.revision ?? 'none')}.`,
        );
      }

      if (prepared.pauseReason !== null) {
        if (previousRow.attemptRef !== null) {
          await this.bestEffortSupersedeOrCancelReceiverAttempt(previousRow.attemptRef);
        }
        options?.assertFreshGrant?.();
        this.assertActiveAccount(participant.participantId);
      } else {
        const expectedFields = formOrdinaryFieldsSchema.parse(prepared.partialFields);
        const createPayload = {
          postingId: livePosting.postingId,
          expectedPostingVersion: livePosting.postingVersion,
          ttlMs: this.defaultAttemptTtlMs,
          expectedFields,
          ...(prepared.pinnedResumeSha256 !== null && prepared.pinnedResumeByteLength !== null
            ? {
                expectedPdfSha256: prepared.pinnedResumeSha256,
                expectedPdfByteLength: prepared.pinnedResumeByteLength,
                ...(prepared.pinnedResumeFilename !== null
                  ? { expectedPdfFilename: prepared.pinnedResumeFilename }
                  : {}),
              }
            : {}),
        };
        try {
          newHandle = await this.receiver.createAttempt({
            ...createPayload,
            ...(previousRow.attemptRef !== null
              ? { supersedesAttemptRef: previousRow.attemptRef }
              : {}),
          });
        } catch (createErr) {
          if (
            createErr instanceof ReceiverClientError &&
            createErr.receiverCode === 'ATTEMPT_NOT_FOUND' &&
            previousRow.attemptRef !== null &&
            !ACTIVE_ATTEMPT_STATUSES.includes(previousRow.status) &&
            previousRow.completionIntent === null
          ) {
            // Prior pre-approval attempt is already terminal locally and its volatile receiver
            // state is gone (e.g. after a receiver restart); issue a clean fresh attempt handle.
            newHandle = await this.receiver.createAttempt(createPayload);
          } else {
            throw createErr;
          }
        }
        try {
          options?.assertFreshGrant?.();
          this.assertActiveAccount(participant.participantId);
        } catch (guardError) {
          await this.bestEffortCancelReceiverAttempt(newHandle.attemptRef);
          throw guardError;
        }
      }

      const preReceiverExpiresAtMs = nowMs + this.defaultAttemptTtlMs;
      const preReceiverExpiresAtIso = new Date(preReceiverExpiresAtMs).toISOString();
      const safePauseMsg =
        prepared.pauseReason !== null
          ? controlledPauseMessage(prepared.pauseReason, prepared.missingQuestionPrompt)
          : null;

      let view: FormAttemptView;
      try {
        view = this.store.runInTransaction((): FormAttemptView => {
          options?.assertFreshGrant?.();
          this.assertActiveAccount(participant.participantId);
          const committedPins = this.commitPendingSavedAnswerInTx(
            participant,
            prepared.pendingSavedAnswer,
            prepared.pinnedAnswerRevisions,
            opKey,
          );
          const freshPrev = this.store.findById(participant.participantId, previousRow.id);
          if (
            freshPrev === null ||
            freshPrev.status === 'superseded' ||
            freshPrev.status === 'completed_simulated' ||
            this.isBlockedByCompletionIntentOrUnknownOutcome(freshPrev) ||
            freshPrev.attemptRef !== previousRow.attemptRef
          ) {
            throw new FormAttemptError(
              'INVALID_STATE',
              409,
              'Previous attempt can no longer be restarted.',
            );
          }

          const activeNow = this.store.findActiveByRecord(
            participant.participantId,
            previousRow.recordId,
          );
          if (activeNow !== null && activeNow.id !== freshPrev.id) {
            throw new FormAttemptError(
              'ACTIVE_ATTEMPT_EXISTS',
              409,
              'A newer active attempt already exists for this application.',
            );
          }

          if (ACTIVE_ATTEMPT_STATUSES.includes(freshPrev.status)) {
            this.store.updateAttempt({
              participantId: participant.participantId,
              attemptId: freshPrev.id,
              status: 'superseded',
              reviewContentHash: null,
              updatedAt: nowIso,
            });
          }

          const freshRecord = this.records.getRecordById(
            participant.participantId,
            previousRow.recordId,
          );
          if (freshRecord?.revision !== input.expectedRecordRevision) {
            throw new FormAttemptError(
              'STALE_REVISION',
              409,
              'Record revision changed before restart committed.',
            );
          }

          const fillingRecord = this.transitionRecordToFillingForRestart(
            participant.participantId,
            freshRecord,
            opKey,
            nowIso,
            newAttemptId,
            previousRow.id,
            previousRow.attemptRef,
            newHandle?.attemptRef ?? null,
            livePosting,
          );

          let finalRecord = fillingRecord;
          let insertedStatus: FormAttemptLifecycleStatus = 'awaiting_submission';

          if (prepared.pauseReason !== null && safePauseMsg !== null) {
            insertedStatus = 'paused';
            const prompt = buildFormHandoffPrompt({
              title: fillingRecord.title,
              employer: fillingRecord.employer,
              recordId: fillingRecord.id,
              attemptId: newAttemptId,
              attemptRef: null,
              formUrl: null,
              pdfMode: prepared.pdfTransferMode,
              resumeFilename: prepared.pinnedResumeFilename,
              pauseReason: prepared.pauseReason,
              missingQuestionPrompt: prepared.missingQuestionPrompt,
            });
            finalRecord = this.records.transitionRecord({
              participantId: participant.participantId,
              recordId: fillingRecord.id,
              expectedRevision: fillingRecord.revision,
              eventType: 'attempt_paused',
              toStatus: 'needs_you',
              operationKey: deriveChildOperationKey(opKey, 'record_restart_pause'),
              occurredAt: nowIso,
              metadata: {
                attemptId: newAttemptId,
                pauseReason: prepared.pauseReason,
                detail: safePauseMsg,
                whereToContinue:
                  prepared.pauseReason === 'missing_ordinary_answer' ? 'here' : 'chatgpt',
                ...(prepared.missingQuestionPrompt !== null
                  ? { questionPrompt: prepared.missingQuestionPrompt }
                  : {}),
                handoffPrompt: prompt,
              },
            }).record;
          }

          const newRow = this.store.insertAttempt({
            id: newAttemptId,
            participantId: participant.participantId,
            recordId: previousRow.recordId,
            snapshotId: snapshot.id,
            snapshotVersion: snapshot.version,
            postingId: previousRow.postingId,
            postingVersion: newHandle?.postingVersion ?? livePosting.postingVersion,
            postingRevision: newHandle?.postingRevision ?? livePosting.postingRevision,
            destinationUrl,
            attemptRef: newHandle?.attemptRef ?? null,
            status: insertedStatus,
            pauseReason: prepared.pauseReason,
            pauseMessage: safePauseMsg,
            missingQuestionPrompt: prepared.missingQuestionPrompt,
            pdfTransferMode: prepared.pdfTransferMode,
            pinnedProfileRevision: profile.revision,
            pinnedResumeId: prepared.pinnedResumeId,
            pinnedResumeSha256: prepared.pinnedResumeSha256 ?? newHandle?.expectedPdfSha256 ?? null,
            pinnedResumeByteLength:
              prepared.pinnedResumeByteLength ?? newHandle?.expectedPdfByteLength ?? null,
            pinnedResumeFilename: prepared.pinnedResumeFilename,
            pinnedAnswerRevisions: committedPins,
            usedOneOffFields: [...prepared.oneOffFields],
            supersedesAttemptId: previousRow.id,
            expiresAt: newHandle?.expiresAt ?? preReceiverExpiresAtIso,
            nowIso,
          });

          const built = this.buildAttemptView(newRow, finalRecord, null);
          this.store.saveIdempotency({
            participantId: participant.participantId,
            operationKey: opKey,
            operationKind: 'restart',
            payloadHash,
            attemptId: newAttemptId,
            recordId: previousRow.recordId,
            response: sanitizeViewForReplay(built),
            createdAt: nowIso,
          });
          return built;
        });
      } catch (txError) {
        if (newHandle !== null) {
          await this.bestEffortCancelReceiverAttempt(newHandle.attemptRef);
        }
        throw txError;
      }

      // Immediately purge old attempt's ephemeral buffer and bind fresh buffer to new attempt.
      this.purgeEphemeralBuffer(previousRow.id);
      this.ephemeralBuffers.set(newAttemptId, {
        participantId: participant.participantId,
        recordId: previousRow.recordId,
        attemptRef: newHandle?.attemptRef ?? null,
        expiresAtMs:
          newHandle !== null ? Date.parse(newHandle.expiresAt) : preReceiverExpiresAtMs,
        expectedFields: { ...prepared.partialFields },
        oneOffFields: new Set(prepared.oneOffFields),
      });

      return formAttemptMutationResponseSchema.parse({
        attempt: view,
        replayed: false,
      });
    } catch (error) {
      mapDownstreamError(error);
    }
  }

  public async cancelAttempt(
    participant: AuthenticatedParticipant,
    attemptId: FormAttemptId,
    rawInput: CancelFormAttemptInput,
    options?: FormExecutionGuardOptions,
  ): Promise<FormAttemptMutationResponse> {
    try {
      this.purgeExpiredEphemeralBuffers();
      const input = cancelFormAttemptInputSchema.parse(rawInput);
      const opKey = parseOperationKey(input.operationKey);
      const payloadHash = sha256Json({
        participantId: participant.participantId,
        attemptId,
        expectedRecordRevision: input.expectedRecordRevision,
      });

      const replay = this.store.findIdempotency(
        participant.participantId,
        opKey,
        'cancel',
        payloadHash,
        formAttemptViewSchema,
      );
      if (replay !== null) {
        this.assertActiveAccount(participant.participantId);
        return formAttemptMutationResponseSchema.parse({
          attempt: replay.payload,
          replayed: true,
        });
      }

      options?.assertFreshGrant?.();
      this.assertActiveAccount(participant.participantId);

      const row = this.store.findById(participant.participantId, attemptId);
      if (row === null) {
        throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
      }
      if (row.status === 'superseded') {
        throw new FormAttemptError(
          'ATTEMPT_SUPERSEDED',
          410,
          'Cannot cancel an attempt that was already superseded by a newer attempt.',
        );
      }
      if (row.status === 'expired') {
        throw new FormAttemptError(
          'ATTEMPT_EXPIRED',
          410,
          'Cannot cancel an attempt that has already expired.',
        );
      }
      if (!ACTIVE_ATTEMPT_STATUSES.includes(row.status)) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          `Cannot cancel an attempt in terminal status ${row.status}.`,
        );
      }
      if (this.isBlockedByCompletionIntentOrUnknownOutcome(row)) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          'Cannot cancel while submission outcome is pending or unresolved. Inspect latest status first.',
        );
      }

      // Check revision and commit cancellation atomically in SQLite BEFORE any destructive receiver call!
      // This guarantees stale revisions or concurrent completion intents NEVER cancel a live receiver attempt.
      const nowIso = this.nowIso();
      const { view, attemptRefToCancel } = this.store.runInTransaction((): {
        readonly view: FormAttemptView;
        readonly attemptRefToCancel: string | null;
      } => {
        options?.assertFreshGrant?.();
        const freshRow = this.assertOwnedActiveAttemptInTx(
          participant.participantId,
          row,
          ACTIVE_ATTEMPT_STATUSES,
        );
        if (this.isBlockedByCompletionIntentOrUnknownOutcome(freshRow)) {
          throw new FormAttemptError(
            'INVALID_STATE',
            409,
            'Cannot cancel while submission outcome is pending or unresolved. Inspect latest status first.',
          );
        }

        const currentRecord = this.records.getRecordById(
          participant.participantId,
          freshRow.recordId,
        );
        if (currentRecord === null) {
          throw new FormAttemptError(
            'NOT_FOUND',
            404,
            `Application ${freshRow.recordId} was not found.`,
          );
        }
        if (currentRecord.revision !== input.expectedRecordRevision) {
          throw new FormAttemptError(
            'STALE_REVISION',
            409,
            `Expected record revision ${String(input.expectedRecordRevision)}, found ${String(currentRecord.revision)}.`,
          );
        }

        let updatedRecord = currentRecord;
        if (
          currentRecord.status === 'filling' ||
          currentRecord.status === 'needs_you' ||
          currentRecord.status === 'ready_for_review'
        ) {
          updatedRecord = this.records.transitionRecord({
            participantId: participant.participantId,
            recordId: currentRecord.id,
            expectedRevision: currentRecord.revision,
            eventType: 'attempt_cancelled',
            toStatus: 'ready',
            operationKey: deriveChildOperationKey(opKey, 'record_cancel'),
            occurredAt: nowIso,
            metadata: {
              attemptId: freshRow.id,
              attemptRef: freshRow.attemptRef,
              reason: 'participant_cancelled',
            },
          }).record;
        }

        const cancelledRow = this.store.updateAttempt({
          participantId: participant.participantId,
          attemptId: freshRow.id,
          status: 'cancelled',
          pauseReason: null,
          pauseMessage: null,
          missingQuestionPrompt: null,
          reviewContentHash: null,
          completionIntent: null,
          updatedAt: nowIso,
        });

        const built = this.buildAttemptView(cancelledRow, updatedRecord, null);
        this.store.saveIdempotency({
          participantId: participant.participantId,
          operationKey: opKey,
          operationKind: 'cancel',
          payloadHash,
          attemptId: freshRow.id,
          recordId: freshRow.recordId,
          response: sanitizeViewForReplay(built),
          createdAt: nowIso,
        });
        return { view: built, attemptRefToCancel: freshRow.attemptRef };
      });

      this.purgeEphemeralBuffer(row.id);
      this.store.runPostCommitWalHygiene();
      if (attemptRefToCancel !== null) {
        await this.bestEffortCancelReceiverAttempt(attemptRefToCancel);
      }

      return formAttemptMutationResponseSchema.parse({
        attempt: view,
        replayed: false,
      });
    } catch (error) {
      mapDownstreamError(error);
    }
  }

  private inspectNeedsYouRecord(
    participant: AuthenticatedParticipant,
    record: ApplicationRecord,
  ): DashboardFormAttemptInspection | null {
    // Distinguish records WITHOUT any form history (return null -> legacy Needs You)
    // from records WITH an active, expired, or finished latest form attempt!
    const latestRow = this.store.findLatestByRecord(participant.participantId, record.id);
    if (latestRow === null) {
      return null;
    }

    const prompt = buildFormHandoffPrompt({
      title: record.title,
      employer: record.employer,
      recordId: record.id,
      attemptId: latestRow.id,
      attemptRef: latestRow.attemptRef,
      formUrl:
        latestRow.attemptRef !== null
          ? `${latestRow.destinationUrl}?attempt=${encodeURIComponent(latestRow.attemptRef)}`
          : null,
      pdfMode: latestRow.pdfTransferMode,
      resumeFilename: latestRow.pinnedResumeFilename,
      pauseReason: latestRow.pauseReason,
      missingQuestionPrompt: latestRow.missingQuestionPrompt,
    });

    // 1. Protect any durable completionIntent or unknown/unresolved outcome regardless of row status!
    if (this.isBlockedByCompletionIntentOrUnknownOutcome(latestRow)) {
      const isUnresolved = latestRow.pauseReason === 'unresolved_unknown_outcome';
      const detail = isUnresolved
        ? (latestRow.pauseMessage ?? controlledPauseMessage('unresolved_unknown_outcome'))
        : controlledPauseMessage('unknown_outcome');
      return {
        canResolveInline: false,
        inlineUnavailableReason: detail,
        questionPrompt: null,
        handoffPrompt: isUnresolved ? null : prompt,
        whereToContinue: 'here',
        detail,
        answerRevision: null,
        hasExistingSavedAnswer: false,
        answerMeaningKey: null,
        supportsOneOffAnswer: false,
        canMarkReady: false,
        canReturnToOpenings: false,
        canRestartForm: false,
        formAttemptStatus: latestRow.status,
      };
    }

    // 2. Completed simulation (guard against any stale record/view mismatch).
    if (latestRow.status === 'completed_simulated') {
      return {
        canResolveInline: false,
        inlineUnavailableReason: null,
        questionPrompt: null,
        handoffPrompt: null,
        whereToContinue: 'here',
        detail:
          'Simulation was already completed for this form attempt. Open Form Review to inspect the recorded receipt.',
        answerRevision: null,
        hasExistingSavedAnswer: false,
        answerMeaningKey: null,
        supportsOneOffAnswer: false,
        canMarkReady: false,
        canReturnToOpenings: false,
        canRestartForm: false,
        formAttemptStatus: latestRow.status,
      };
    }

    // 3. Expired attempt (either already marked expired or active attempt whose TTL passed).
    if (
      latestRow.status === 'expired' ||
      (ACTIVE_ATTEMPT_STATUSES.includes(latestRow.status) && this.isRowExpired(latestRow))
    ) {
      return {
        canResolveInline: false,
        inlineUnavailableReason: null,
        questionPrompt: null,
        handoffPrompt: prompt,
        whereToContinue: 'here',
        detail: controlledPauseMessage('attempt_expired'),
        answerRevision: null,
        hasExistingSavedAnswer: false,
        answerMeaningKey: null,
        supportsOneOffAnswer: false,
        canMarkReady: false,
        canReturnToOpenings: true,
        canRestartForm: true,
        formAttemptStatus: 'expired',
      };
    }

    // 4. Other finished/terminal non-completed attempts (cancelled / invalidated / superseded).
    if (
      latestRow.status === 'cancelled' ||
      latestRow.status === 'invalidated' ||
      latestRow.status === 'superseded'
    ) {
      return {
        canResolveInline: false,
        inlineUnavailableReason: null,
        questionPrompt: null,
        handoffPrompt: prompt,
        whereToContinue: 'here',
        detail:
          latestRow.pauseMessage ??
          'The previous form attempt ended and cannot be resumed in place. Start a fresh attempt from Form Review or return this opening to Openings.',
        answerRevision: null,
        hasExistingSavedAnswer: false,
        answerMeaningKey: null,
        supportsOneOffAnswer: false,
        canMarkReady: false,
        canReturnToOpenings: true,
        canRestartForm: true,
        formAttemptStatus: latestRow.status,
      };
    }

    // 5. Ready for exact web review before explicit simulation.
    if (latestRow.status === 'review_ready') {
      return {
        canResolveInline: false,
        inlineUnavailableReason: null,
        questionPrompt: null,
        handoffPrompt: null,
        whereToContinue: 'here',
        detail:
          'Controlled form receipt verified. Review exact fields and PDF match in Tapjob web before completing simulation.',
        answerRevision: null,
        hasExistingSavedAnswer: false,
        answerMeaningKey: null,
        supportsOneOffAnswer: false,
        canMarkReady: false,
        canReturnToOpenings: true,
        canRestartForm: false,
        formAttemptStatus: latestRow.status,
      };
    }

    const hasLiveBuffer = this.ephemeralBuffers.has(latestRow.id);

    // 6. Active paused attempt waiting for a known ordinary answer (requires live volatile buffer).
    if (
      latestRow.status === 'paused' &&
      latestRow.pauseReason === 'missing_ordinary_answer' &&
      latestRow.missingQuestionPrompt !== null
    ) {
      if (!hasLiveBuffer) {
        return {
          canResolveInline: false,
          inlineUnavailableReason:
            'Temporary form inputs were cleared after a server restart. Open Form Review to start a fresh attempt.',
          questionPrompt: null,
          handoffPrompt: prompt,
          whereToContinue: 'here',
          detail:
            'Temporary form inputs were cleared after a server restart. Start a fresh attempt from Form Review or return this opening to Openings.',
          answerRevision: null,
          hasExistingSavedAnswer: false,
          answerMeaningKey: null,
          supportsOneOffAnswer: false,
          canMarkReady: false,
          canReturnToOpenings: true,
          canRestartForm: true,
          formAttemptStatus: latestRow.status,
        };
      }

      if (!KNOWN_ORDINARY_PROMPTS.has(latestRow.missingQuestionPrompt)) {
        return {
          canResolveInline: false,
          inlineUnavailableReason:
            'This question cannot be answered inline. Open Form Review to restart or cancel.',
          questionPrompt: latestRow.missingQuestionPrompt,
          handoffPrompt: prompt,
          whereToContinue: 'here',
          detail: latestRow.pauseMessage ?? controlledPauseMessage('missing_ordinary_answer'),
          answerRevision: null,
          hasExistingSavedAnswer: false,
          answerMeaningKey: null,
          supportsOneOffAnswer: false,
          canMarkReady: false,
          canReturnToOpenings: true,
          canRestartForm: true,
          formAttemptStatus: latestRow.status,
        };
      }

      if (latestRow.missingQuestionPrompt === SATURDAY_QUESTION) {
        const resolved = this.answers.resolveAnswerForQuestion(participant.participantId, {
          question: SATURDAY_QUESTION,
        });
        const answerRevision =
          resolved.outcome === 'reused'
            ? resolved.answer.revision
            : resolved.outcome === 'ask_user' && resolved.currentRevision !== undefined
              ? resolved.currentRevision
              : 0;
        const hasExistingSavedAnswer = resolved.outcome === 'reused';
        return {
          canResolveInline: true,
          inlineUnavailableReason: null,
          questionPrompt: SATURDAY_QUESTION,
          handoffPrompt: prompt,
          whereToContinue: 'here',
          detail:
            latestRow.pauseMessage ??
            controlledPauseMessage('missing_ordinary_answer', SATURDAY_QUESTION),
          answerRevision,
          hasExistingSavedAnswer,
          answerMeaningKey: 'saturday_availability',
          supportsOneOffAnswer: true,
          canMarkReady: false,
          canReturnToOpenings: true,
          canRestartForm: false,
          formAttemptStatus: latestRow.status,
        };
      }

      // Phone / work authorization: ordinary attempt-only fields (not stored in Saved Answers).
      return {
        canResolveInline: true,
        inlineUnavailableReason: null,
        questionPrompt: latestRow.missingQuestionPrompt,
        handoffPrompt: prompt,
        whereToContinue: 'here',
        detail:
          latestRow.pauseMessage ??
          controlledPauseMessage('missing_ordinary_answer', latestRow.missingQuestionPrompt),
        answerRevision: null,
        hasExistingSavedAnswer: false,
        answerMeaningKey: null,
        supportsOneOffAnswer: true,
        canMarkReady: false,
        canReturnToOpenings: true,
        canRestartForm: false,
        formAttemptStatus: latestRow.status,
      };
    }

    // 7. Other paused / active form attempts.
    const recoverable =
      latestRow.status === 'paused' &&
      latestRow.pauseReason !== null &&
      RECOVERABLE_PAUSE_REASONS.has(latestRow.pauseReason) &&
      !this.isRowExpired(latestRow) &&
      hasLiveBuffer;

    return {
      canResolveInline: false,
      inlineUnavailableReason: null,
      questionPrompt: null,
      handoffPrompt: prompt,
      whereToContinue: recoverable ? 'chatgpt' : 'here',
      detail: latestRow.pauseMessage ?? 'Paused and waiting for you to continue.',
      answerRevision: null,
      hasExistingSavedAnswer: false,
      answerMeaningKey: null,
      supportsOneOffAnswer: false,
      canMarkReady: recoverable,
      canReturnToOpenings: true,
      canRestartForm: !recoverable,
      formAttemptStatus: latestRow.status,
    };
  }

  private async resolveNeedsYouRecord(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    input: ResolveNeedsYouInput,
  ): Promise<RecordMutationResult | null> {
    // Distinguish records WITHOUT any form history (return null -> legacy DashboardService)
    // from records WITH an active, expired, or finished latest form attempt!
    const latestRow = this.store.findLatestByRecord(participant.participantId, recordId);
    if (latestRow === null) {
      return null;
    }

    try {
      if (this.isBlockedByCompletionIntentOrUnknownOutcome(latestRow)) {
        throw new RecordStoreError(
          'INVALID_TRANSITION',
          'This application has a pending or unresolved simulation outcome. Open Form Review to inspect latest status.',
        );
      }

      if (latestRow.status === 'completed_simulated') {
        throw new RecordStoreError(
          'INVALID_TRANSITION',
          'This simulation is already completed and cannot be changed from Needs You.',
        );
      }

      const activeButExpired =
        ACTIVE_ATTEMPT_STATUSES.includes(latestRow.status) && this.isRowExpired(latestRow);
      if (activeButExpired) {
        await this.markAttemptExpired(participant.participantId, latestRow);
      }

      if (
        activeButExpired ||
        latestRow.status === 'expired' ||
        latestRow.status === 'cancelled' ||
        latestRow.status === 'invalidated' ||
        latestRow.status === 'superseded'
      ) {
        if (input.resolution === 'return_to_openings') {
          this.assertActiveAccount(participant.participantId);
          return this.records.transitionRecord({
            participantId: participant.participantId,
            recordId,
            expectedRevision: input.expectedRevision,
            eventType: 'attempt_cancelled',
            toStatus: 'ready',
            operationKey: input.operationKey,
            occurredAt: this.nowIso(),
            metadata: {
              attemptId: latestRow.id,
              resolution: 'return_to_openings',
              reason: 'returned_after_finished_attempt',
            },
          });
        }
        throw new RecordStoreError(
          'INVALID_TRANSITION',
          'The previous form attempt expired or ended and cannot be moved to In progress. Start a fresh attempt from Form Review or return this opening to Openings.',
        );
      }

      const activeRow = latestRow;
      if (input.resolution === 'return_to_openings') {
        const result = await this.cancelAttempt(participant, activeRow.id, {
          expectedRecordRevision: input.expectedRevision,
          operationKey: input.operationKey,
        });
        const latestRec = this.records.getRecordById(participant.participantId, recordId);
        const events = this.records.listEvents(participant.participantId, recordId);
        const latestEvent = events[events.length - 1];
        if (latestRec === null || latestEvent === undefined) {
          throw new RecordStoreError('NOT_FOUND', `Application ${recordId} was not found.`);
        }
        return { record: latestRec, event: latestEvent, replayed: result.replayed };
      }

      if (input.resolution === 'answer_provided') {
        if (
          activeRow.status !== 'paused' ||
          activeRow.pauseReason !== 'missing_ordinary_answer' ||
          activeRow.missingQuestionPrompt === null
        ) {
          throw new RecordStoreError(
            'INVALID_TRANSITION',
            'This step is not waiting for an inline question answer.',
          );
        }
        const result = await this.resumePausedAttempt(participant, activeRow.id, {
          expectedRecordRevision: input.expectedRevision,
          operationKey: input.operationKey,
          ...(input.answerText !== undefined ? { answerText: input.answerText } : {}),
          ...(input.saveAnswer !== undefined ? { saveAnswer: input.saveAnswer } : {}),
          ...(input.expectedAnswerRevision !== undefined
            ? { expectedAnswerRevision: input.expectedAnswerRevision }
            : {}),
        });
        const latestRec = this.records.getRecordById(participant.participantId, recordId);
        const events = this.records.listEvents(participant.participantId, recordId);
        const latestEvent = events[events.length - 1];
        if (latestRec === null || latestEvent === undefined) {
          throw new RecordStoreError('NOT_FOUND', `Application ${recordId} was not found.`);
        }
        return { record: latestRec, event: latestEvent, replayed: result.replayed };
      }

      // continue_in_chatgpt ("Mark ready to continue"): ONLY allowed for genuinely recoverable non-question pauses!
      if (
        activeRow.status !== 'paused' ||
        activeRow.pauseReason === null ||
        activeRow.pauseReason === 'missing_ordinary_answer' ||
        !RECOVERABLE_PAUSE_REASONS.has(activeRow.pauseReason)
      ) {
        throw new RecordStoreError(
          'INVALID_TRANSITION',
          'This paused form attempt cannot be marked ready to continue directly. Open Form Review to inspect or restart.',
        );
      }

      const result = await this.resumePausedAttempt(participant, activeRow.id, {
        expectedRecordRevision: input.expectedRevision,
        operationKey: input.operationKey,
      });
      const latestRec = this.records.getRecordById(participant.participantId, recordId);
      const events = this.records.listEvents(participant.participantId, recordId);
      const latestEvent = events[events.length - 1];
      if (latestRec === null || latestEvent === undefined) {
        throw new RecordStoreError('NOT_FOUND', `Application ${recordId} was not found.`);
      }
      return { record: latestRec, event: latestEvent, replayed: result.replayed };
    } catch (error) {
      mapFormErrorToRecordStoreError(error);
    }
  }

  private handleRecordDismissedInTx(
    participantId: ParticipantId,
    recordId: RecordId,
    nowIso: string,
  ): (() => void) | null {
    const activeRow = this.store.findActiveByRecord(participantId, recordId);
    if (activeRow === null) {
      return null;
    }
    if (this.isBlockedByCompletionIntentOrUnknownOutcome(activeRow)) {
      throw new OpeningsError(
        'INVALID_TRANSITION',
        'Cannot dismiss an opening while its form submission has a pending or unresolved outcome. Inspect status first.',
        409,
      );
    }
    this.store.updateAttempt({
      participantId,
      attemptId: activeRow.id,
      status: 'cancelled',
      pauseReason: null,
      pauseMessage: null,
      missingQuestionPrompt: null,
      reviewContentHash: null,
      completionIntent: null,
      updatedAt: nowIso,
    });
    return () => {
      this.purgeEphemeralBuffer(activeRow.id);
      this.store.runPostCommitWalHygiene();
      if (activeRow.attemptRef !== null) {
        void this.bestEffortCancelReceiverAttempt(activeRow.attemptRef);
      }
    };
  }

  private isBlockedByCompletionIntentOrUnknownOutcome(row: StoredFormAttemptRow): boolean {
    return (
      row.completionIntent !== null ||
      (row.status === 'paused' &&
        (row.pauseReason === 'unknown_outcome' ||
          row.pauseReason === 'unresolved_unknown_outcome'))
    );
  }

  private nowIso(): string {
    return this.clock.now().toISOString();
  }

  private assertActiveAccount(participantId: ParticipantId): {
    readonly email: string;
    readonly displayName: string;
  } {
    const active = this.identity.getActiveAccountContactByParticipantId(participantId);
    if (active === null) {
      throw new FormAttemptError('FORBIDDEN', 403, 'Active Tapjob account is required.');
    }
    return active;
  }

  private assertOwnedActiveAttemptInTx(
    participantId: ParticipantId,
    expectedRow: StoredFormAttemptRow,
    allowedStatuses: readonly FormAttemptLifecycleStatus[],
  ): StoredFormAttemptRow {
    this.assertActiveAccount(participantId);
    const freshRow = this.store.findById(participantId, expectedRow.id);
    if (freshRow === null) {
      throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${expectedRow.id} was not found.`);
    }
    if (freshRow.status === 'superseded') {
      throw new FormAttemptError(
        'ATTEMPT_SUPERSEDED',
        410,
        'Form attempt was superseded by a newer attempt.',
      );
    }
    if (freshRow.status === 'expired') {
      throw new FormAttemptError('ATTEMPT_EXPIRED', 410, 'Form attempt expired.');
    }
    if (
      !allowedStatuses.includes(freshRow.status) ||
      freshRow.attemptRef !== expectedRow.attemptRef
    ) {
      throw new FormAttemptError(
        'INVALID_STATE',
        409,
        `Form attempt changed concurrently (status: ${freshRow.status}).`,
      );
    }
    const activeForRecord = this.store.findActiveByRecord(participantId, freshRow.recordId);
    if (activeForRecord?.id !== freshRow.id) {
      throw new FormAttemptError(
        'ATTEMPT_SUPERSEDED',
        410,
        'Form attempt is no longer the active attempt for this application.',
      );
    }
    return freshRow;
  }

  private isRowExpired(row: StoredFormAttemptRow): boolean {
    if (row.expiresAt === null) {
      return false;
    }
    const expMs = Date.parse(row.expiresAt);
    return !Number.isNaN(expMs) && this.clock.now().getTime() >= expMs;
  }

  private requireScopedProfile(participant: AuthenticatedParticipant): ScopedProfileSnapshot {
    const profile = this.profiles.readScopedProfile({
      actor: participant,
      targetParticipantId: participant.participantId,
      purpose: 'form_preparation',
    });
    if (!profile?.setupCompleted) {
      throw new FormAttemptError(
        'VALIDATION_ERROR',
        422,
        'Finish setting up your profile before starting a form attempt.',
      );
    }
    return profile;
  }

  private verifyPinnedProfileAndAnswers(
    participant: AuthenticatedParticipant,
    row: StoredFormAttemptRow,
  ):
    | { readonly valid: true }
    | { readonly valid: false; readonly reason: 'profile_stale' | 'answer_changed' } {
    const currentProfile = this.profiles.readScopedProfile({
      actor: participant,
      targetParticipantId: participant.participantId,
      purpose: 'form_preparation',
    });
    const profileStillValid =
      currentProfile?.revision === row.pinnedProfileRevision &&
      (row.pinnedResumeId === null ||
        (currentProfile.resume?.id === row.pinnedResumeId &&
          currentProfile.resume.sha256 === row.pinnedResumeSha256));
    if (!profileStillValid) {
      return { valid: false, reason: 'profile_stale' };
    }

    const answerPins = buildPinnedAnswerList(row.pinnedAnswerRevisions);
    const answersVerification = this.scopedAnswers.verifyPinnedRevisions(
      { participant, grantedScopes: ['answers:read'] },
      answerPins,
    );
    if (!answersVerification.valid) {
      return { valid: false, reason: 'answer_changed' };
    }

    return { valid: true };
  }

  private verifyLocalExpectedFields(
    row: StoredFormAttemptRow,
    receivedFields: FormOrdinaryFields,
  ): {
    readonly ok: boolean;
    readonly lostEphemeral: boolean;
    readonly mismatchedFields: readonly FormOrdinaryFieldName[];
  } {
    const buffer = this.ephemeralBuffers.get(row.id);
    if (buffer === undefined) {
      // Fail closed whenever in-memory expected values (one-off or unpersisted fields) were cleared!
      return { ok: false, lostEphemeral: true, mismatchedFields: [] };
    }
    const mismatchedFields: FormOrdinaryFieldName[] = [];
    for (const field of FORM_ORDINARY_FIELD_NAMES) {
      const expectedValue = buffer.expectedFields[field];
      if (expectedValue === undefined) {
        return { ok: false, lostEphemeral: true, mismatchedFields: [] };
      }
      if (receivedFields[field] !== expectedValue) {
        mismatchedFields.push(field);
      }
    }
    return {
      ok: mismatchedFields.length === 0,
      lostEphemeral: false,
      mismatchedFields,
    };
  }

  private doesLiveEvidenceMatchRow(
    row: StoredFormAttemptRow,
    evidence: ReceiverAttemptEvidence,
  ): boolean {
    if (
      !evidence.validForReview ||
      !evidence.postingStillCurrent ||
      evidence.currentPostingRevision !== row.postingRevision ||
      evidence.currentPostingVersion !== row.postingVersion ||
      evidence.receipt.receiptId !== row.receiptId ||
      !evidence.fieldComparison.matched ||
      !evidence.fileEvidence.exactBytesMatch
    ) {
      return false;
    }
    if (
      row.pinnedResumeSha256 !== null &&
      evidence.fileEvidence.receivedSha256 !== row.pinnedResumeSha256
    ) {
      return false;
    }
    if (
      row.pinnedResumeByteLength !== null &&
      evidence.fileEvidence.receivedByteLength !== row.pinnedResumeByteLength
    ) {
      return false;
    }
    return true;
  }

  private assertLivePostingPassesHardRules(
    participant: AuthenticatedParticipant,
    livePosting: ReceiverControlledPosting,
  ): void {
    const matchingProfile = this.matchingProfileReader.getLatestProfile(participant);
    if (matchingProfile === null) {
      throw new FormAttemptError(
        'VALIDATION_ERROR',
        422,
        'Complete your profile before releasing form data.',
      );
    }
    const expectedControlledUrl = `${this.receiver.getPublicOrigin()}${livePosting.formPath}`;
    const { roles, roleSource } = resolveLiveRecheckRoles(matchingProfile);
    const catalogShapedPosting = controlledCatalogPostingSchema.parse({
      postingId: parsePostingId(livePosting.postingId),
      postingVersion: livePosting.postingVersion,
      state: livePosting.state,
      title: livePosting.title,
      employer: livePosting.employer,
      location: livePosting.location,
      paySummary: livePosting.paySummary,
      description: livePosting.description,
      roleTags: [...roles],
      siteDisplay: new URL(this.receiver.getPublicOrigin()).host,
      formPath: livePosting.formPath,
      destinationUrl: expectedControlledUrl,
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: livePosting.facts.hourlyPayMin,
        hourlyPayMax: livePosting.facts.hourlyPayMax,
        workplaceType: livePosting.facts.workplaceType,
        schedule: livePosting.facts.schedule,
        overnightShifts: livePosting.facts.overnightShifts,
        sundayShifts: livePosting.facts.sundayShifts,
        relocationRequired: livePosting.facts.relocationRequired,
      },
      updatedAt: livePosting.updatedAt,
      lastVerifiedAt: this.nowIso(),
      syntheticOnly: true,
    });

    const evalResult = evaluateOpeningAgainstProfile(
      catalogShapedPosting,
      matchingProfile,
      roles,
      this.clock.now(),
      DEFAULT_FRESHNESS_WINDOW_MS,
      roleSource,
    );
    if (evalResult.eligibility !== 'ready') {
      throw new FormAttemptError(
        'POSTING_CHANGED',
        409,
        `Live receiver posting no longer passes your must-have rules (${evalResult.mismatchReasons[0] ?? evalResult.checkFirstReasons[0] ?? 'not ready'}).`,
      );
    }
  }

  private async fetchAndValidateLiveReceiverPosting(params: {
    readonly participant: AuthenticatedParticipant;
    readonly postingId: string;
    readonly expectedPostingVersion?: string;
    readonly expectedDestinationUrl?: string;
    readonly assertFreshGrant?: () => void;
  }): Promise<ReceiverControlledPosting> {
    const livePosting = await this.receiver.getPosting(params.postingId);
    params.assertFreshGrant?.();
    this.assertActiveAccount(params.participant.participantId);

    if (livePosting === null) {
      throw new FormAttemptError(
        'POSTING_CLOSED',
        409,
        `Controlled posting "${params.postingId}" is no longer available on the receiver.`,
      );
    }

    const expectedControlledUrl = `${this.receiver.getPublicOrigin()}${livePosting.formPath}`;
    if (
      params.expectedDestinationUrl !== undefined &&
      normalizeUrlStrict(params.expectedDestinationUrl) !== normalizeUrlStrict(expectedControlledUrl)
    ) {
      throw new FormAttemptError(
        'UNEXPECTED_DESTINATION',
        422,
        'Form destination does not match the verified controlled receiver URL. Stopped before releasing data.',
      );
    }

    if (livePosting.state === 'closed') {
      throw new FormAttemptError(
        'POSTING_CLOSED',
        409,
        'The controlled posting is closed on the receiver.',
      );
    }
    if (livePosting.state === 'changed') {
      throw new FormAttemptError(
        'POSTING_CHANGED',
        409,
        'The controlled posting changed on the receiver and must be rechecked before releasing data.',
      );
    }
    if (
      params.expectedPostingVersion !== undefined &&
      livePosting.postingVersion !== params.expectedPostingVersion
    ) {
      throw new FormAttemptError(
        'POSTING_CHANGED',
        409,
        `Controlled posting version changed on the receiver (expected ${params.expectedPostingVersion}, live is ${livePosting.postingVersion}).`,
      );
    }

    this.assertLivePostingPassesHardRules(params.participant, livePosting);
    return livePosting;
  }

  private commitPendingSavedAnswerInTx(
    participant: AuthenticatedParticipant,
    pending: PendingSavedAnswer | null,
    existingPins: Partial<Record<AnswerMeaningKey, number>>,
    parentOperationKey: OperationKey,
  ): Partial<Record<AnswerMeaningKey, number>> {
    if (pending === null) {
      return existingPins;
    }
    const submitted = this.scopedAnswers.submitAnswerForAttempt(
      { participant, grantedScopes: ['answers:read', 'answers:write'] },
      {
        question: SATURDAY_QUESTION,
        value: pending.value,
        save: true,
        operationKey: deriveChildOperationKey(parentOperationKey, 'commit_saturday_ans'),
        ...(pending.expectedRevision !== undefined
          ? { expectedRevision: pending.expectedRevision }
          : {}),
      },
    );
    if (submitted.outcome === 'saved') {
      return {
        ...existingPins,
        saturday_availability: submitted.answer.revision,
      };
    }
    return existingPins;
  }

  private prepareInputsAndPdfPlan(params: {
    readonly participant: AuthenticatedParticipant;
    readonly profile: ScopedProfileSnapshot;
    readonly accountEmail: string;
    readonly accountDisplayName: string;
    readonly parentOperationKey: OperationKey;
    readonly input: StartFormAttemptInput;
    readonly assertFreshGrant?: () => void;
  }): {
    readonly partialFields: Partial<Record<FormOrdinaryFieldName, string>>;
    readonly pinnedAnswerRevisions: Partial<Record<AnswerMeaningKey, number>>;
    readonly pendingSavedAnswer: PendingSavedAnswer | null;
    readonly oneOffFields: Set<FormOrdinaryFieldName>;
    readonly pdfTransferMode: FormPdfTransferMode;
    readonly pinnedResumeId: StoredFormAttemptRow['pinnedResumeId'];
    readonly pinnedResumeSha256: string | null;
    readonly pinnedResumeByteLength: number | null;
    readonly pinnedResumeFilename: string | null;
    readonly pauseReason: FormPauseReason | null;
    readonly missingQuestionPrompt: string | null;
  } {
    const partialFields: Partial<Record<FormOrdinaryFieldName, string>> = {
      fullName: (params.input.fullName ?? params.accountDisplayName).trim(),
      email: params.accountEmail.trim(),
      location: params.profile.location.trim(),
      ...(params.input.phone !== undefined ? { phone: params.input.phone.trim() } : {}),
      ...(params.input.workAuthorization !== undefined
        ? { workAuthorization: params.input.workAuthorization.trim() }
        : {}),
    };
    const pinnedAnswerRevisions: Partial<Record<AnswerMeaningKey, number>> = {};
    let pendingSavedAnswer: PendingSavedAnswer | null = null;
    const oneOffFields = new Set<FormOrdinaryFieldName>();

    if (params.input.saturdayAvailability !== undefined) {
      const save = params.input.saveSaturdayAvailability !== false;
      const trimmedVal = params.input.saturdayAvailability.trim();
      if (!save) {
        const ephemeral = this.scopedAnswers.submitAnswerForAttempt(
          { participant: params.participant, grantedScopes: ['answers:read', 'answers:write'] },
          {
            question: SATURDAY_QUESTION,
            value: trimmedVal,
            save: false,
            operationKey: deriveChildOperationKey(params.parentOperationKey, 'start_saturday_optout'),
          },
        );
        if (ephemeral.outcome !== 'accepted_once') {
          throw new FormAttemptError('VALIDATION_ERROR', 400, 'Expected ephemeral one-off answer.');
        }
        partialFields.saturdayAvailability = ephemeral.value;
        oneOffFields.add('saturdayAvailability');
      } else {
        const existingResolved = this.scopedAnswers.resolveQuestionForAttempt(
          { participant: params.participant, grantedScopes: ['answers:read'] },
          { question: SATURDAY_QUESTION },
        );
        if (existingResolved.outcome === 'reused' && existingResolved.answer.value === trimmedVal) {
          partialFields.saturdayAvailability = existingResolved.answer.value;
          pinnedAnswerRevisions.saturday_availability = existingResolved.answer.revision;
        } else {
          const existingRev =
            existingResolved.outcome === 'reused'
              ? existingResolved.answer.revision
              : existingResolved.outcome === 'ask_user' &&
                  existingResolved.currentRevision !== undefined
                ? existingResolved.currentRevision
                : undefined;
          partialFields.saturdayAvailability = trimmedVal;
          pendingSavedAnswer = {
            value: trimmedVal,
            ...(existingRev !== undefined ? { expectedRevision: existingRev } : {}),
          };
        }
      }
    } else {
      const resolved = this.scopedAnswers.resolveQuestionForAttempt(
        { participant: params.participant, grantedScopes: ['answers:read'] },
        { question: SATURDAY_QUESTION },
      );
      if (resolved.outcome === 'reused') {
        partialFields.saturdayAvailability = resolved.answer.value;
        pinnedAnswerRevisions.saturday_availability = resolved.answer.revision;
      }
    }

    let pdfTransferMode: FormPdfTransferMode;
    let pinnedResumeId: StoredFormAttemptRow['pinnedResumeId'] = null;
    let pinnedResumeSha256: string | null = null;
    let pinnedResumeByteLength: number | null = null;
    let pinnedResumeFilename: string | null = null;
    let pauseReason: FormPauseReason | null = null;
    let missingQuestionPrompt: string | null = null;

    if (params.profile.resume !== null) {
      pinnedResumeId = params.profile.resume.id;
      pinnedResumeSha256 = params.profile.resume.sha256;
      pinnedResumeByteLength = params.profile.resume.byteSize;
      pinnedResumeFilename = params.profile.resume.fileName;

      if (params.profile.resume.byteSize > FORM_RECEIVER_MAX_PDF_BYTES) {
        pdfTransferMode = 'unavailable';
        pauseReason = 'pdf_limit_exceeded';
      } else {
        params.assertFreshGrant?.();
        const verifiedOriginal = this.profiles.readPinnedOriginalResumePdf({
          actor: params.participant,
          targetParticipantId: params.participant.participantId,
          expectedResumeId: params.profile.resume.id,
          expectedSha256: params.profile.resume.sha256,
          purpose: 'verified_form_attempt_attachment',
        });
        try {
          if (verifiedOriginal.bytes.byteLength > FORM_RECEIVER_MAX_PDF_BYTES) {
            pdfTransferMode = 'unavailable';
            pauseReason = 'pdf_limit_exceeded';
          } else {
            pdfTransferMode =
              params.input.allowManualPdfFallback === true
                ? 'manual_chat_attachment'
                : 'restricted_original_transfer';
          }
        } finally {
          verifiedOriginal.bytes.fill(0);
        }
      }
    } else {
      pdfTransferMode = 'manual_chat_attachment';
    }

    if (pauseReason === null) {
      const nextMissing = findNextMissingOrdinaryField(partialFields);
      if (nextMissing !== null) {
        pauseReason = 'missing_ordinary_answer';
        missingQuestionPrompt = nextMissing.prompt;
      }
    }

    return {
      partialFields,
      pinnedAnswerRevisions,
      pendingSavedAnswer,
      oneOffFields,
      pdfTransferMode,
      pinnedResumeId,
      pinnedResumeSha256,
      pinnedResumeByteLength,
      pinnedResumeFilename,
      pauseReason,
      missingQuestionPrompt,
    };
  }

  private finalizeCompletedSimulationInTx(
    participant: AuthenticatedParticipant,
    row: StoredFormAttemptRow,
    intent: StoredCompletionIntent,
  ): FormAttemptView {
    const nowIso = this.nowIso();
    const payloadHash = sha256Json({
      participantId: participant.participantId,
      attemptId: row.id,
      expectedRecordRevision: intent.expectedRecordRevision,
      contentHash: intent.contentHash,
    });

    const view = this.store.runInTransaction((): FormAttemptView => {
      this.assertActiveAccount(participant.participantId);
      const freshRow = this.store.findById(participant.participantId, row.id);
      if (freshRow === null) {
        throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${row.id} was not found.`);
      }
      if (freshRow.status === 'completed_simulated') {
        const currentRec = this.records.getRecordById(participant.participantId, freshRow.recordId);
        if (currentRec === null) {
          throw new FormAttemptError(
            'NOT_FOUND',
            404,
            `Application ${freshRow.recordId} was not found.`,
          );
        }
        return this.buildAttemptView(freshRow, currentRec, null);
      }

      const activeForRecord = this.store.findActiveByRecord(
        participant.participantId,
        freshRow.recordId,
      );
      if (
        activeForRecord?.id !== freshRow.id ||
        freshRow.attemptRef !== row.attemptRef ||
        !sameCompletionIntent(freshRow.completionIntent, intent)
      ) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          'Attempt state or completion intent changed before completion could finalize.',
        );
      }

      let currentRecord = this.records.getRecordById(participant.participantId, freshRow.recordId);
      if (currentRecord === null) {
        throw new FormAttemptError(
          'NOT_FOUND',
          404,
          `Application ${freshRow.recordId} was not found.`,
        );
      }

      let simulatedRecord = currentRecord;
      if (currentRecord.status !== 'simulated') {
        if (currentRecord.status === 'needs_you' || currentRecord.status === 'filling') {
          // Reconciling a persisted web approval whose record transitioned concurrently (e.g.
          // paused in unknown_outcome or invalidated by a racing saved-answer edit) after receiver completed.
          currentRecord = this.records.transitionRecord({
            participantId: participant.participantId,
            recordId: currentRecord.id,
            expectedRevision: currentRecord.revision,
            eventType: 'review_ready',
            toStatus: 'ready_for_review',
            operationKey: deriveChildOperationKey(intent.operationKey, 'reconcile_review_ready'),
            occurredAt: nowIso,
            metadata: {
              attemptId: freshRow.id,
              attemptRef: freshRow.attemptRef,
              receiptId: freshRow.receiptId,
              reviewContentHash: intent.contentHash,
              reconciledAfterReceiverCompletion: true,
            },
          }).record;
        }
        if (currentRecord.status !== 'ready_for_review') {
          throw new FormAttemptError(
            'INVALID_STATE',
            409,
            `Cannot finalize simulation when application record is in status ${currentRecord.status}.`,
          );
        }
        simulatedRecord = this.records.transitionRecord({
          participantId: participant.participantId,
          recordId: currentRecord.id,
          expectedRevision: currentRecord.revision,
          eventType: 'simulation_completed',
          toStatus: 'simulated',
          operationKey: deriveChildOperationKey(intent.operationKey, 'record_simulate'),
          occurredAt: nowIso,
          metadata: {
            attemptId: freshRow.id,
            attemptRef: freshRow.attemptRef,
            receiptId: freshRow.receiptId,
            reviewContentHash: intent.contentHash,
            fieldsMatched: true,
            exactPdfBytesMatched: true,
            simulatedOnly: true,
            outboundDeliverySent: false,
            approvedVia: 'web_session',
          },
        }).record;
      }

      // Increment usage count ONLY for persisted saved answers (never one-off answers).
      // If a saved answer was concurrently edited or deleted after receiver completion, do not
      // block finalizing the already-completed simulation.
      const answerPins = buildPinnedAnswerList(freshRow.pinnedAnswerRevisions);
      for (const pin of answerPins) {
        try {
          this.scopedAnswers.recordUsageForCompletedSimulation(
            { participant, grantedScopes: ['answers:write'] },
            {
              meaningKey: pin.meaningKey,
              expectedRevision: pin.revision,
              operationKey: deriveChildOperationKey(intent.operationKey, `ans_use_${pin.meaningKey}`),
            },
          );
        } catch (usageErr) {
          if (
            !(
              usageErr instanceof AnswerStoreError &&
              (usageErr.code === 'STALE_REVISION' || usageErr.code === 'NOT_FOUND')
            )
          ) {
            throw usageErr;
          }
        }
      }

      const completedRow = this.store.updateAttempt({
        participantId: participant.participantId,
        attemptId: freshRow.id,
        status: 'completed_simulated',
        pauseReason: null,
        pauseMessage: null,
        missingQuestionPrompt: null,
        completionIntent: null,
        completedAt: nowIso,
        updatedAt: nowIso,
      });

      const built = this.buildAttemptView(completedRow, simulatedRecord, null);
      this.store.saveIdempotency({
        participantId: participant.participantId,
        operationKey: intent.operationKey,
        operationKind: 'complete_simulation',
        payloadHash,
        attemptId: freshRow.id,
        recordId: freshRow.recordId,
        response: sanitizeViewForReplay(built),
        createdAt: nowIso,
      });
      return built;
    });

    this.purgeEphemeralBuffer(row.id);
    this.store.runPostCommitWalHygiene();
    return view;
  }

  private clearCompletionIntentInTx(
    participantId: ParticipantId,
    row: StoredFormAttemptRow,
    expectedIntent: StoredCompletionIntent,
  ): void {
    this.store.runInTransaction(() => {
      const fresh = this.store.findById(participantId, row.id);
      if (
        fresh?.attemptRef === row.attemptRef &&
        sameCompletionIntent(fresh.completionIntent, expectedIntent)
      ) {
        this.store.updateAttempt({
          participantId,
          attemptId: fresh.id,
          completionIntent: null,
          updatedAt: this.nowIso(),
        });
      }
    });
  }

  /**
   * Resolves an attempt when the controlled receiver explicitly confirms terminal
   * cancellation or supersession (confirming NO simulation completed and preventing
   * any delayed completion from succeeding), clearing ONLY the exact matching
   * completionIntent so a stale Inspect can never erase a newer intent.
   */
  private resolveConfirmedNoCompletionInTx(
    participantId: ParticipantId,
    row: StoredFormAttemptRow,
    receiverCode: 'ATTEMPT_CANCELLED' | 'ATTEMPT_SUPERSEDED',
    expectedIntent: StoredCompletionIntent | null,
  ): void {
    const nowIso = this.nowIso();
    const nextStatus: FormAttemptLifecycleStatus =
      receiverCode === 'ATTEMPT_CANCELLED' ? 'cancelled' : 'invalidated';
    const message =
      receiverCode === 'ATTEMPT_CANCELLED'
        ? 'The controlled receiver confirmed this attempt was cancelled before simulation completed. Start a fresh attempt or return this opening to Openings.'
        : 'The controlled receiver confirmed this attempt was superseded before simulation completed. Start a fresh attempt or return this opening to Openings.';

    const transitioned = this.store.runInTransaction((): boolean => {
      const freshRow = this.store.findById(participantId, row.id);
      if (
        freshRow === null ||
        !ACTIVE_ATTEMPT_STATUSES.includes(freshRow.status) ||
        freshRow.attemptRef !== row.attemptRef
      ) {
        return false;
      }
      if (expectedIntent !== null) {
        if (!sameCompletionIntent(freshRow.completionIntent, expectedIntent)) {
          return false;
        }
      } else if (
        freshRow.completionIntent !== null ||
        freshRow.pauseReason !== 'unknown_outcome'
      ) {
        return false;
      }
      const activeForRecord = this.store.findActiveByRecord(participantId, freshRow.recordId);
      if (activeForRecord?.id !== freshRow.id) {
        return false;
      }

      const currentRecord = this.records.getRecordById(participantId, freshRow.recordId);
      if (currentRecord?.status === 'ready_for_review') {
        this.records.transitionRecord({
          participantId,
          recordId: currentRecord.id,
          expectedRevision: currentRecord.revision,
          eventType: 'review_invalidated',
          toStatus: 'needs_you',
          operationKey: parseOperationKey(
            `rcvr_${nextStatus}_${freshRow.id}_${String(currentRecord.revision)}`.slice(0, 120),
          ),
          occurredAt: nowIso,
          metadata: {
            attemptId: freshRow.id,
            reason: receiverCode.toLowerCase(),
            detail: message,
            whereToContinue: 'here',
          },
        });
      } else if (currentRecord?.status === 'filling') {
        this.records.transitionRecord({
          participantId,
          recordId: currentRecord.id,
          expectedRevision: currentRecord.revision,
          eventType: 'attempt_paused',
          toStatus: 'needs_you',
          operationKey: parseOperationKey(
            `rcvr_fil_${nextStatus}_${freshRow.id}_${String(currentRecord.revision)}`.slice(0, 120),
          ),
          occurredAt: nowIso,
          metadata: {
            attemptId: freshRow.id,
            pauseReason: receiverCode.toLowerCase(),
            detail: message,
            whereToContinue: 'here',
          },
        });
      }

      this.store.updateAttempt({
        participantId,
        attemptId: freshRow.id,
        status: nextStatus,
        pauseReason: null,
        pauseMessage: message,
        missingQuestionPrompt: null,
        reviewContentHash: null,
        completionIntent: null,
        updatedAt: nowIso,
      });
      return true;
    });

    if (transitioned) {
      this.purgeEphemeralBuffer(row.id);
      this.store.runPostCommitWalHygiene();
    }
  }

  /**
   * Safely ends/invalidates a pre-approval unknown_outcome attempt (no durable completionIntent)
   * when receiver state is missing (e.g. ATTEMPT_NOT_FOUND after a receiver restart) or no
   * receiver reference was issued, allowing a fresh reviewed attempt without claiming what
   * happened to the browser submission.
   */
  private invalidatePreApprovalMissingStateInTx(
    participantId: ParticipantId,
    row: StoredFormAttemptRow,
    message: string,
  ): void {
    const nowIso = this.nowIso();

    const transitioned = this.store.runInTransaction((): boolean => {
      const freshRow = this.store.findById(participantId, row.id);
      if (
        freshRow?.status !== 'paused' ||
        freshRow.pauseReason !== 'unknown_outcome' ||
        freshRow.completionIntent !== null ||
        freshRow.attemptRef !== row.attemptRef
      ) {
        return false;
      }
      const activeForRecord = this.store.findActiveByRecord(participantId, freshRow.recordId);
      if (activeForRecord?.id !== freshRow.id) {
        return false;
      }

      const currentRecord = this.records.getRecordById(participantId, freshRow.recordId);
      if (currentRecord?.status === 'ready_for_review') {
        this.records.transitionRecord({
          participantId,
          recordId: currentRecord.id,
          expectedRevision: currentRecord.revision,
          eventType: 'review_invalidated',
          toStatus: 'needs_you',
          operationKey: parseOperationKey(
            `preapp_missing_${freshRow.id}_${String(currentRecord.revision)}`.slice(0, 120),
          ),
          occurredAt: nowIso,
          metadata: {
            attemptId: freshRow.id,
            reason: 'receiver_state_missing_pre_approval',
            detail: message,
            whereToContinue: 'here',
          },
        });
      } else if (currentRecord?.status === 'filling') {
        this.records.transitionRecord({
          participantId,
          recordId: currentRecord.id,
          expectedRevision: currentRecord.revision,
          eventType: 'attempt_paused',
          toStatus: 'needs_you',
          operationKey: parseOperationKey(
            `preapp_fil_${freshRow.id}_${String(currentRecord.revision)}`.slice(0, 120),
          ),
          occurredAt: nowIso,
          metadata: {
            attemptId: freshRow.id,
            pauseReason: 'verification_mismatch',
            detail: message,
            whereToContinue: 'here',
          },
        });
      }

      this.store.updateAttempt({
        participantId,
        attemptId: freshRow.id,
        status: 'invalidated',
        pauseReason: 'verification_mismatch',
        pauseMessage: message,
        missingQuestionPrompt: null,
        reviewContentHash: null,
        completionIntent: null,
        updatedAt: nowIso,
      });
      return true;
    });

    if (transitioned) {
      this.purgeEphemeralBuffer(row.id);
      this.store.runPostCommitWalHygiene();
    }
  }

  /**
   * Deterministically records an unresolved unknown outcome when:
   * - the controlled receiver returns ATTEMPT_NOT_FOUND (e.g. after a receiver restart)
   *   for a durable completionIntent, OR
   * - an unknown_outcome row has no usable completionIntent / attemptRef (fail closed).
   * Preserves uncertainty honestly, keeps any matching completionIntent intact so
   * duplicate completion/restart cannot be re-enabled, and leaves safe navigation available.
   */
  private markUnresolvedUnknownOutcomeInTx(
    participantId: ParticipantId,
    row: StoredFormAttemptRow,
    expectedIntent: StoredCompletionIntent | null,
    customMessage?: string,
  ): void {
    const nowIso = this.nowIso();
    const message =
      customMessage ??
      (expectedIntent !== null
        ? 'Tapjob recorded your web approval intent before the controlled receiver lost its in-memory state (for example, after a receiver restart). Tapjob cannot confirm whether simulation completed or not, so this attempt stays closed to further completion to prevent a duplicate simulation.'
        : controlledPauseMessage('unresolved_unknown_outcome'));

    const transitioned = this.store.runInTransaction((): boolean => {
      const freshRow = this.store.findById(participantId, row.id);
      if (
        freshRow === null ||
        !ACTIVE_ATTEMPT_STATUSES.includes(freshRow.status) ||
        freshRow.attemptRef !== row.attemptRef
      ) {
        return false;
      }
      if (expectedIntent !== null) {
        if (!sameCompletionIntent(freshRow.completionIntent, expectedIntent)) {
          return false;
        }
      } else if (
        freshRow.completionIntent !== null ||
        freshRow.pauseReason !== 'unknown_outcome'
      ) {
        return false;
      }
      const activeForRecord = this.store.findActiveByRecord(participantId, freshRow.recordId);
      if (activeForRecord?.id !== freshRow.id) {
        return false;
      }

      const currentRecord = this.records.getRecordById(participantId, freshRow.recordId);
      if (currentRecord?.status === 'ready_for_review') {
        this.records.transitionRecord({
          participantId,
          recordId: currentRecord.id,
          expectedRevision: currentRecord.revision,
          eventType: 'review_invalidated',
          toStatus: 'needs_you',
          operationKey: parseOperationKey(
            `unres_${freshRow.id}_${String(currentRecord.revision)}`.slice(0, 120),
          ),
          occurredAt: nowIso,
          metadata: {
            attemptId: freshRow.id,
            reason: 'unresolved_unknown_outcome',
            detail: message,
            whereToContinue: 'here',
          },
        });
      } else if (currentRecord?.status === 'filling') {
        this.records.transitionRecord({
          participantId,
          recordId: currentRecord.id,
          expectedRevision: currentRecord.revision,
          eventType: 'attempt_paused',
          toStatus: 'needs_you',
          operationKey: parseOperationKey(
            `unres_fil_${freshRow.id}_${String(currentRecord.revision)}`.slice(0, 120),
          ),
          occurredAt: nowIso,
          metadata: {
            attemptId: freshRow.id,
            pauseReason: 'unresolved_unknown_outcome',
            detail: message,
            whereToContinue: 'here',
          },
        });
      }

      this.store.updateAttempt({
        participantId,
        attemptId: freshRow.id,
        status: 'paused',
        pauseReason: 'unresolved_unknown_outcome',
        pauseMessage: message,
        missingQuestionPrompt: null,
        reviewContentHash: null,
        // Deliberately preserve any existing completionIntent so duplicate completion/restart remains blocked.
        updatedAt: nowIso,
      });
      return true;
    });

    if (transitioned) {
      this.purgeEphemeralBuffer(row.id);
      this.store.runPostCommitWalHygiene();
    }
  }

  private transitionRecordToFillingForRestart(
    participantId: ParticipantId,
    record: ApplicationRecord,
    opKey: OperationKey,
    nowIso: string,
    newAttemptId: FormAttemptId,
    previousAttemptId: FormAttemptId,
    previousAttemptRef: string | null,
    newAttemptRef: string | null,
    livePosting: ReceiverControlledPosting,
  ): ApplicationRecord {
    const commonMeta = {
      attemptId: newAttemptId,
      restartedFromAttemptId: previousAttemptId,
      invalidatedAttemptRef: previousAttemptRef,
      attemptRef: newAttemptRef,
      postingRevision: livePosting.postingRevision,
    };

    if (record.status === 'ready_for_review') {
      return this.records.transitionRecord({
        participantId,
        recordId: record.id,
        expectedRevision: record.revision,
        eventType: 'attempt_restarted',
        toStatus: 'filling',
        operationKey: deriveChildOperationKey(opKey, 'record_restart'),
        occurredAt: nowIso,
        metadata: commonMeta,
      }).record;
    }

    if (record.status === 'needs_you') {
      return this.records.transitionRecord({
        participantId,
        recordId: record.id,
        expectedRevision: record.revision,
        eventType: 'attempt_resumed',
        toStatus: 'filling',
        operationKey: deriveChildOperationKey(opKey, 'record_restart_resume'),
        occurredAt: nowIso,
        metadata: {
          ...commonMeta,
          resolution: 'explicit_restart',
        },
      }).record;
    }

    if (record.status === 'ready') {
      return this.records.transitionRecord({
        participantId,
        recordId: record.id,
        expectedRevision: record.revision,
        eventType: 'attempt_started',
        toStatus: 'filling',
        operationKey: deriveChildOperationKey(opKey, 'record_restart_start'),
        occurredAt: nowIso,
        metadata: commonMeta,
      }).record;
    }

    if (record.status === 'filling') {
      const returned = this.records.transitionRecord({
        participantId,
        recordId: record.id,
        expectedRevision: record.revision,
        eventType: 'attempt_cancelled',
        toStatus: 'ready',
        operationKey: deriveChildOperationKey(opKey, 'record_restart_cancel_old'),
        occurredAt: nowIso,
        metadata: {
          attemptId: previousAttemptId,
          attemptRef: previousAttemptRef,
          reason: 'superseded_by_restart',
        },
      }).record;

      return this.records.transitionRecord({
        participantId,
        recordId: returned.id,
        expectedRevision: returned.revision,
        eventType: 'attempt_started',
        toStatus: 'filling',
        operationKey: deriveChildOperationKey(opKey, 'record_restart_start_new'),
        occurredAt: nowIso,
        metadata: commonMeta,
      }).record;
    }

    throw new FormAttemptError(
      'INVALID_STATE',
      409,
      `Cannot restart form attempt when application record is in status ${record.status}.`,
    );
  }

  private async reconcileAndBuildAttemptView(
    participant: AuthenticatedParticipant,
    row: StoredFormAttemptRow,
    record: ApplicationRecord,
  ): Promise<{ readonly row: StoredFormAttemptRow; readonly view: FormAttemptView }> {
    let activeRow = row;
    let activeRecord = record;

    // 0a. If explicit completion is currently in flight in this process, return a pending
    //     read-only view immediately without querying/cancelling the receiver or clearing intent.
    if (this.inFlightCompletions.has(activeRow.id)) {
      return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
    }

    // 0b. Deterministic unresolved unknown outcome (e.g. receiver restarted after completionIntent,
    //     or unknown_outcome without usable intent): never expire, never overwrite, never re-enable duplicate completion.
    if (activeRow.status === 'paused' && activeRow.pauseReason === 'unresolved_unknown_outcome') {
      return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
    }

    // 1. Reconcile ANY active attempt with a durable completionIntent FIRST — regardless of
    //    whether status is 'review_ready' (e.g. API crash/restart or local finalize+pause failure)
    //    or 'paused' ('unknown_outcome') — and BEFORE expiry/snapshot/pin checks that could destroy evidence!
    //    Uses receiver.cancelAttempt() as an atomic settlement operation so "submitted" is never
    //    misinterpreted as definitive non-completion while a delayed completion could still arrive:
    //    - If completion already won on receiver -> receiver atomically returns ATTEMPT_COMPLETED -> finalize ONCE!
    //    - If cancellation wins on receiver -> receiver atomically transitions to cancelled so any late
    //      completion is rejected with ATTEMPT_CANCELLED -> resolve cleanly without permanent lock!
    if (ACTIVE_ATTEMPT_STATUSES.includes(activeRow.status) && activeRow.completionIntent !== null) {
      const pendingIntent = activeRow.completionIntent;
      if (activeRow.attemptRef === null) {
        this.markUnresolvedUnknownOutcomeInTx(participant.participantId, activeRow, pendingIntent);
        activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
        activeRecord =
          this.records.getRecordById(participant.participantId, activeRow.recordId) ?? activeRecord;
        return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
      }

      if (!this.receiver.isConfigured) {
        return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
      }

      try {
        await this.receiver.cancelAttempt(activeRow.attemptRef);
        this.assertActiveAccount(participant.participantId);
        // Guard against a completion starting concurrently while cancelAttempt was in flight.
        if (this.inFlightCompletions.has(activeRow.id)) {
          activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
          activeRecord =
            this.records.getRecordById(participant.participantId, activeRow.recordId) ??
            activeRecord;
          return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
        }
        // Receiver atomically cancelled the attempt (or confirmed already cancelled) ->
        // no completion occurred and no delayed completion can succeed. Resolve ONLY this exact intent!
        this.resolveConfirmedNoCompletionInTx(
          participant.participantId,
          activeRow,
          'ATTEMPT_CANCELLED',
          pendingIntent,
        );
        activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
        activeRecord =
          this.records.getRecordById(participant.participantId, activeRow.recordId) ?? activeRecord;
        return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
      } catch (err) {
        if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_COMPLETED') {
          this.assertActiveAccount(participant.participantId);
          if (this.inFlightCompletions.has(activeRow.id)) {
            activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
            activeRecord =
              this.records.getRecordById(participant.participantId, activeRow.recordId) ??
              activeRecord;
            return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
          }
          // Receiver confirmed our persisted web approval SUCCEEDED! Finalize ONCE for this exact intent!
          try {
            const finalizedView = this.finalizeCompletedSimulationInTx(
              participant,
              activeRow,
              pendingIntent,
            );
            activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
            return { row: activeRow, view: finalizedView };
          } catch (finalizeErr) {
            if (finalizeErr instanceof FormAttemptError && finalizeErr.code === 'INVALID_STATE') {
              // Concurrent Inspect/completion already advanced or replaced this intent; return fresh state.
              activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
              activeRecord =
                this.records.getRecordById(participant.participantId, activeRow.recordId) ??
                activeRecord;
              return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
            }
            throw finalizeErr;
          }
        }
        if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_EXPIRED') {
          this.assertActiveAccount(participant.participantId);
          await this.markAttemptExpired(participant.participantId, activeRow, {
            expectedCompletionIntent: pendingIntent,
          });
          activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
          activeRecord =
            this.records.getRecordById(participant.participantId, activeRow.recordId) ??
            activeRecord;
          return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
        }
        if (
          err instanceof ReceiverClientError &&
          (err.receiverCode === 'ATTEMPT_CANCELLED' || err.receiverCode === 'ATTEMPT_SUPERSEDED')
        ) {
          this.assertActiveAccount(participant.participantId);
          this.resolveConfirmedNoCompletionInTx(
            participant.participantId,
            activeRow,
            err.receiverCode,
            pendingIntent,
          );
          activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
          activeRecord =
            this.records.getRecordById(participant.participantId, activeRow.recordId) ??
            activeRecord;
          return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
        }
        if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_NOT_FOUND') {
          this.assertActiveAccount(participant.participantId);
          // Never infer non-completion from missing receiver state (e.g. receiver restarted)!
          this.markUnresolvedUnknownOutcomeInTx(
            participant.participantId,
            activeRow,
            pendingIntent,
          );
          activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
          activeRecord =
            this.records.getRecordById(participant.participantId, activeRow.recordId) ??
            activeRecord;
          return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
        }
        // Transport failure, timeout, 5xx, malformed response, or any ambiguous error:
        // preserve uncertainty and keep exact completionIntent intact!
        if (
          !this.inFlightCompletions.has(activeRow.id) &&
          (activeRow.status !== 'paused' || activeRow.pauseReason !== 'unknown_outcome')
        ) {
          try {
            this.pauseAttemptForReason(
              participant.participantId,
              activeRow,
              'unknown_outcome',
              controlledPauseMessage('unknown_outcome'),
              { preserveCompletionIntent: true, expectedCompletionIntent: pendingIntent },
            );
            activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
            activeRecord =
              this.records.getRecordById(participant.participantId, activeRow.recordId) ??
              activeRecord;
          } catch {
            // Preserve persisted completionIntent even if secondary pause alignment fails.
          }
        }
        return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
      }
    }

    // 1b. Pre-approval submission/receipt uncertainty (unknown_outcome WITHOUT durable completionIntent,
    //     e.g. tapjob_pause_form_attempt before web approval):
    //     Inspect verified receiver state and recover safely when confirmed pending/submitted/expired/
    //     cancelled/superseded, or end/invalidate the old pre-approval attempt on ATTEMPT_NOT_FOUND
    //     (receiver restart) / missing attemptRef so a fresh reviewed attempt is possible without
    //     claiming what happened to the browser submission. NEVER fabricate consent if receiver
    //     unexpectedly reports ATTEMPT_COMPLETED without recorded web approval.
    if (
      activeRow.status === 'paused' &&
      activeRow.pauseReason === 'unknown_outcome' &&
      activeRow.completionIntent === null
    ) {
      if (activeRow.attemptRef === null) {
        this.invalidatePreApprovalMissingStateInTx(
          participant.participantId,
          activeRow,
          'No controlled receiver reference was issued for this pre-approval attempt. No simulation was approved; start a fresh form attempt or return this opening to Openings.',
        );
        activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
        activeRecord =
          this.records.getRecordById(participant.participantId, activeRow.recordId) ?? activeRecord;
        return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
      }

      if (!this.receiver.isConfigured) {
        return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
      }

      const restoreAwaitingSubmissionInTx = (resolutionTag: string): void => {
        const restoredIso = this.nowIso();
        this.store.runInTransaction(() => {
          const freshRow = this.store.findById(participant.participantId, activeRow.id);
          if (
            freshRow?.status !== 'paused' ||
            freshRow.pauseReason !== 'unknown_outcome' ||
            freshRow.completionIntent !== null ||
            freshRow.attemptRef !== activeRow.attemptRef
          ) {
            return;
          }
          const activeForRecord = this.store.findActiveByRecord(
            participant.participantId,
            freshRow.recordId,
          );
          if (activeForRecord?.id !== freshRow.id) {
            return;
          }
          const currentRec = this.records.getRecordById(
            participant.participantId,
            freshRow.recordId,
          );
          if (currentRec?.status === 'needs_you') {
            this.records.transitionRecord({
              participantId: participant.participantId,
              recordId: currentRec.id,
              expectedRevision: currentRec.revision,
              eventType: 'attempt_resumed',
              toStatus: 'filling',
              operationKey: parseOperationKey(
                `recov_${resolutionTag}_${freshRow.id}_${String(currentRec.revision)}`.slice(0, 120),
              ),
              occurredAt: restoredIso,
              metadata: {
                attemptId: freshRow.id,
                attemptRef: freshRow.attemptRef,
                resolution: resolutionTag,
              },
            });
          }
          this.store.updateAttempt({
            participantId: participant.participantId,
            attemptId: freshRow.id,
            status: 'awaiting_submission',
            pauseReason: null,
            pauseMessage: null,
            updatedAt: restoredIso,
          });
        });
      };

      try {
        const fetched = await this.receiver.getEvidence(activeRow.attemptRef);
        this.assertActiveAccount(participant.participantId);
        if (this.isRowExpired(activeRow)) {
          await this.markAttemptExpired(participant.participantId, activeRow, {
            allowResolvePreApprovalUnknownOutcome: true,
          });
        } else if (!fetched.postingStillCurrent) {
          await this.invalidateAttemptForPostingChange(
            participant.participantId,
            activeRow,
            fetched.postingState,
            { allowResolvePreApprovalUnknownOutcome: true },
          );
        } else {
          // Receiver verified a submitted practice form awaiting receipt verification (no completion).
          restoreAwaitingSubmissionInTx('reconciled_awaiting_verification');
        }
        activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
        activeRecord =
          this.records.getRecordById(participant.participantId, activeRow.recordId) ?? activeRecord;
        return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
      } catch (err) {
        if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_NOT_SUBMITTED') {
          this.assertActiveAccount(participant.participantId);
          if (this.isRowExpired(activeRow)) {
            await this.markAttemptExpired(participant.participantId, activeRow, {
              allowResolvePreApprovalUnknownOutcome: true,
            });
          } else {
            // Receiver verified the practice form has not been submitted yet -> safe to resume handoff.
            restoreAwaitingSubmissionInTx('reconciled_pending_submission');
          }
          activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
          activeRecord =
            this.records.getRecordById(participant.participantId, activeRow.recordId) ??
            activeRecord;
          return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
        }
        if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_EXPIRED') {
          this.assertActiveAccount(participant.participantId);
          await this.markAttemptExpired(participant.participantId, activeRow, {
            allowResolvePreApprovalUnknownOutcome: true,
          });
          activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
          activeRecord =
            this.records.getRecordById(participant.participantId, activeRow.recordId) ??
            activeRecord;
          return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
        }
        if (
          err instanceof ReceiverClientError &&
          (err.receiverCode === 'ATTEMPT_CANCELLED' || err.receiverCode === 'ATTEMPT_SUPERSEDED')
        ) {
          this.assertActiveAccount(participant.participantId);
          this.resolveConfirmedNoCompletionInTx(
            participant.participantId,
            activeRow,
            err.receiverCode,
            null,
          );
          activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
          activeRecord =
            this.records.getRecordById(participant.participantId, activeRow.recordId) ??
            activeRecord;
          return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
        }
        if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_COMPLETED') {
          this.assertActiveAccount(participant.participantId);
          // Unexpected receiver completion WITHOUT any local web approval intent:
          // fail closed as unresolved and NEVER fabricate consent or record completed_simulated!
          this.markUnresolvedUnknownOutcomeInTx(
            participant.participantId,
            activeRow,
            null,
            'The controlled receiver reports this attempt completed, but Tapjob has no recorded web approval for it. Tapjob will not record a simulated completion without your web approval and keeps this attempt closed to further completion.',
          );
          activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
          activeRecord =
            this.records.getRecordById(participant.participantId, activeRow.recordId) ??
            activeRecord;
          return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
        }
        if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_NOT_FOUND') {
          this.assertActiveAccount(participant.participantId);
          // Pre-approval attempt (no durable completionIntent) whose receiver state is missing
          // (e.g. after a receiver restart): do not claim what happened to the browser submission,
          // and safely invalidate the old pre-approval attempt so a fresh reviewed attempt is possible.
          this.invalidatePreApprovalMissingStateInTx(
            participant.participantId,
            activeRow,
            'The controlled receiver no longer has state for this pre-approval attempt (for example, after a receiver restart). Tapjob cannot confirm whether your browser submission reached the receiver, and no simulation was approved. Start a fresh form attempt or return this opening to Openings.',
          );
          activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
          activeRecord =
            this.records.getRecordById(participant.participantId, activeRow.recordId) ??
            activeRecord;
          return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
        }
        // Transport failure, timeout, 5xx, or malformed response: keep paused in unknown_outcome.
        return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
      }
    }

    // 2. Check expiry for active attempts (only when NO completionIntent exists).
    if (
      ACTIVE_ATTEMPT_STATUSES.includes(activeRow.status) &&
      activeRow.completionIntent === null &&
      this.isRowExpired(activeRow)
    ) {
      await this.markAttemptExpired(participant.participantId, activeRow);
      activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
      activeRecord =
        this.records.getRecordById(participant.participantId, activeRow.recordId) ?? activeRecord;
      return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
    }

    // 3. For review_ready attempts, fetch & verify live receiver evidence + pins + local verification!
    let liveEvidence: ReceiverAttemptEvidence | null = null;
    if (activeRow.status === 'review_ready' && activeRow.attemptRef !== null) {
      const pinCheck = this.verifyPinnedProfileAndAnswers(participant, activeRow);
      if (activeRecord.status !== 'ready_for_review' || !pinCheck.valid) {
        const reason: FormPauseReason = !pinCheck.valid ? pinCheck.reason : 'profile_stale';
        await this.invalidateReviewAndPurge(
          participant.participantId,
          activeRow,
          reason,
          controlledPauseMessage(reason),
        );
        activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
        activeRecord =
          this.records.getRecordById(participant.participantId, activeRow.recordId) ?? activeRecord;
      } else if (this.receiver.isConfigured) {
        try {
          const fetched = await this.receiver.getEvidence(activeRow.attemptRef);
          this.assertActiveAccount(participant.participantId);
          if (!fetched.postingStillCurrent) {
            await this.invalidateAttemptForPostingChange(
              participant.participantId,
              activeRow,
              fetched.postingState,
            );
            activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
            activeRecord =
              this.records.getRecordById(participant.participantId, activeRow.recordId) ??
              activeRecord;
          } else {
            const localCheck = this.verifyLocalExpectedFields(activeRow, fetched.receivedFields);
            if (!this.doesLiveEvidenceMatchRow(activeRow, fetched) || !localCheck.ok) {
              await this.invalidateReviewAndPurge(
                participant.participantId,
                activeRow,
                'verification_mismatch',
                localCheck.lostEphemeral
                  ? 'Exact local field verification could not be completed after a server restart. Start a fresh attempt.'
                  : controlledPauseMessage('verification_mismatch'),
              );
              activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
              activeRecord =
                this.records.getRecordById(participant.participantId, activeRow.recordId) ??
                activeRecord;
            } else {
              liveEvidence = fetched;
            }
          }
        } catch (err) {
          if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_EXPIRED') {
            await this.markAttemptExpired(participant.participantId, activeRow);
            activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
            activeRecord =
              this.records.getRecordById(participant.participantId, activeRow.recordId) ??
              activeRecord;
          } else if (
            err instanceof ReceiverClientError &&
            (err.receiverCode === 'ATTEMPT_CANCELLED' ||
              err.receiverCode === 'ATTEMPT_SUPERSEDED' ||
              err.receiverCode === 'ATTEMPT_NOT_FOUND')
          ) {
            await this.invalidateReviewAndPurge(
              participant.participantId,
              activeRow,
              'verification_mismatch',
              'Controlled receiver review evidence is no longer available. Start a fresh attempt.',
            );
            activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
            activeRecord =
              this.records.getRecordById(participant.participantId, activeRow.recordId) ??
              activeRecord;
          }
          // On transient transport error (RECEIVER_UNAVAILABLE), liveEvidence remains null,
          // so buildAttemptView sets canCompleteSimulation = false and UI renders unavailable state.
        }
      }
    }

    // Always re-read latest row/record after any await so concurrent completion intents or
    // status transitions are reflected accurately in the returned capabilities.
    activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
    activeRecord =
      this.records.getRecordById(participant.participantId, activeRow.recordId) ?? activeRecord;
    const effectiveEvidence =
      activeRow.status === 'review_ready' &&
      activeRow.completionIntent === null &&
      !this.inFlightCompletions.has(activeRow.id)
        ? liveEvidence
        : null;

    return {
      row: activeRow,
      view: this.buildAttemptView(activeRow, activeRecord, effectiveEvidence),
    };
  }

  private buildAttemptView(
    row: StoredFormAttemptRow,
    record: ApplicationRecord,
    liveEvidence: ReceiverAttemptEvidence | null,
  ): FormAttemptView {
    const formUrl =
      row.attemptRef !== null
        ? `${row.destinationUrl}?attempt=${encodeURIComponent(row.attemptRef)}`
        : null;

    const copyablePrompt = buildFormHandoffPrompt({
      title: record.title,
      employer: record.employer,
      recordId: record.id,
      attemptId: row.id,
      attemptRef: row.attemptRef,
      formUrl,
      pdfMode: row.pdfTransferMode,
      resumeFilename: row.pinnedResumeFilename,
      pauseReason: row.pauseReason,
      missingQuestionPrompt: row.missingQuestionPrompt,
    });

    const reviewEvidenceMatched =
      liveEvidence !== null &&
      this.doesLiveEvidenceMatchRow(row, liveEvidence) &&
      this.verifyLocalExpectedFields(row, liveEvidence.receivedFields).ok;

    const review: FormReviewEvidence | null =
      row.verifiedAt !== null && row.reviewContentHash !== null
        ? {
            verifiedAt: row.verifiedAt,
            contentHash: row.reviewContentHash,
            postingStillCurrent:
              liveEvidence !== null
                ? liveEvidence.postingStillCurrent
                : row.status === 'completed_simulated',
            fieldsMatched:
              liveEvidence !== null
                ? liveEvidence.fieldComparison.matched && reviewEvidenceMatched
                : row.status === 'completed_simulated' && row.fieldsMatched === true,
            mismatchedFields: [...row.mismatchedFields],
            exactPdfBytesMatched:
              liveEvidence !== null
                ? liveEvidence.fileEvidence.exactBytesMatch && reviewEvidenceMatched
                : row.status === 'completed_simulated' && row.pdfBytesMatched === true,
            filenameMatched: row.pdfFilenameMatched === true,
            receivedFields: liveEvidence !== null ? liveEvidence.receivedFields : null,
            oneOffFieldNames: [...row.usedOneOffFields],
            fileSummary:
              liveEvidence !== null
                ? {
                    filename: liveEvidence.fileEvidence.filename,
                    contentType: liveEvidence.fileEvidence.contentType,
                    filenameMatch: liveEvidence.fileEvidence.filenameMatch,
                    receivedSha256: liveEvidence.fileEvidence.receivedSha256,
                    expectedSha256: liveEvidence.fileEvidence.expectedSha256,
                    receivedByteLength: liveEvidence.fileEvidence.receivedByteLength,
                    expectedByteLength: liveEvidence.fileEvidence.expectedByteLength,
                    exactBytesMatch: liveEvidence.fileEvidence.exactBytesMatch,
                  }
                : row.receivedPdfSha256 !== null &&
                    row.receivedPdfByteLength !== null &&
                    row.pinnedResumeSha256 !== null &&
                    row.pinnedResumeByteLength !== null
                  ? {
                      filename: row.pinnedResumeFilename ?? 'synthetic-resume.pdf',
                      contentType: 'application/pdf',
                      filenameMatch: row.pdfFilenameMatched === true,
                      receivedSha256: row.receivedPdfSha256,
                      expectedSha256: row.pinnedResumeSha256,
                      receivedByteLength: row.receivedPdfByteLength,
                      expectedByteLength: row.pinnedResumeByteLength,
                      exactBytesMatch: row.pdfBytesMatched === true,
                    }
                  : null,
            pinnedProfileRevision: row.pinnedProfileRevision,
            pinnedResumeId: row.pinnedResumeId,
            pinnedResumeSha256: row.pinnedResumeSha256,
            pinnedAnswerRevisions: { ...row.pinnedAnswerRevisions },
          }
        : null;

    const isUnknownOutcome =
      this.isBlockedByCompletionIntentOrUnknownOutcome(row) ||
      this.inFlightCompletions.has(row.id);
    const isExpired = this.isRowExpired(row);
    const hasLiveBuffer = this.ephemeralBuffers.has(row.id);

    const canResume =
      row.status === 'paused' &&
      !isExpired &&
      !isUnknownOutcome &&
      row.pauseReason !== null &&
      RECOVERABLE_PAUSE_REASONS.has(row.pauseReason) &&
      hasLiveBuffer;

    const canRestart =
      !isUnknownOutcome &&
      (row.status === 'expired' ||
        row.status === 'cancelled' ||
        row.status === 'invalidated' ||
        row.status === 'paused' ||
        row.status === 'review_ready' ||
        row.status === 'awaiting_submission');

    // Completion STRICTLY requires available matching live exact review evidence!
    const canCompleteSimulation =
      row.status === 'review_ready' &&
      record.status === 'ready_for_review' &&
      row.reviewContentHash !== null &&
      row.completionIntent === null &&
      !isExpired &&
      reviewEvidenceMatched;

    const canCancel = !isUnknownOutcome && ACTIVE_ATTEMPT_STATUSES.includes(row.status);

    return formAttemptViewSchema.parse({
      attemptId: row.id,
      participantId: row.participantId,
      recordId: row.recordId,
      recordRevision: record.revision,
      recordStatus: record.status,
      snapshotId: row.snapshotId,
      snapshotVersion: row.snapshotVersion,
      postingId: row.postingId,
      postingVersion: row.postingVersion,
      postingRevision: row.postingRevision,
      title: record.title,
      employer: record.employer,
      destinationUrl: row.destinationUrl,
      formUrl,
      status: row.status,
      attemptRef: row.attemptRef,
      receiptId: row.receiptId,
      expiresAt: row.expiresAt,
      pauseReason: row.pauseReason,
      pauseMessage: row.pauseMessage,
      missingQuestionPrompt: row.missingQuestionPrompt,
      copyablePrompt,
      pdfPlan: {
        mode: row.pdfTransferMode,
        hasSavedResume: row.pinnedResumeId !== null,
        resumeId: row.pinnedResumeId,
        filename: row.pinnedResumeFilename,
        byteSize: row.pinnedResumeByteLength,
        sha256: row.pinnedResumeSha256,
        withinReceiverLimit:
          row.pinnedResumeByteLength === null ||
          row.pinnedResumeByteLength <= FORM_RECEIVER_MAX_PDF_BYTES,
        maxReceiverPdfBytes: FORM_RECEIVER_MAX_PDF_BYTES,
        manualAttachmentInstructions: buildManualAttachmentNote(
          row.pdfTransferMode,
          row.pinnedResumeFilename,
          row.pauseReason,
        ),
      },
      review,
      supersedesAttemptId: row.supersedesAttemptId,
      canResume,
      canRestart,
      canCompleteSimulation,
      canCancel,
      simulatedOnly: true,
      outboundDeliverySent: false,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      completedAt: row.completedAt,
    });
  }

  private handleAnswerInvalidatedPostCommit(event: AnswerInvalidationEvent): void {
    const activeAttempts = this.store.listActiveByParticipant(event.participantId);
    const nowIso = this.nowIso();
    const message = controlledPauseMessage('answer_changed');

    if (event.action === 'deleted') {
      // Clear any participant idempotency replay rows and run WAL hygiene when an answer is deleted.
      this.store.scrubIdempotencyForParticipant(event.participantId);
    }

    for (const row of activeAttempts) {
      const pinned = row.pinnedAnswerRevisions[event.meaningKey];
      if (pinned === undefined) {
        continue;
      }

      // NEVER destroy a durable completionIntent or unknown/unresolved outcome when a saved answer
      // is edited/deleted concurrently! Reconciliation will finalize if receiver completed, or
      // invalidate if receiver confirmed pending.
      if (this.isBlockedByCompletionIntentOrUnknownOutcome(row)) {
        continue;
      }

      if (row.status === 'review_ready' || row.status === 'awaiting_submission') {
        const attemptRefToCancel = this.store.runInTransaction((): string | null => {
          const freshRow = this.store.findById(event.participantId, row.id);
          if (
            freshRow === null ||
            this.isBlockedByCompletionIntentOrUnknownOutcome(freshRow) ||
            (freshRow.status !== 'review_ready' && freshRow.status !== 'awaiting_submission')
          ) {
            return null;
          }
          const activeForRecord = this.store.findActiveByRecord(
            event.participantId,
            freshRow.recordId,
          );
          if (activeForRecord?.id !== freshRow.id) {
            return null;
          }
          const currentRecord = this.records.getRecordById(event.participantId, freshRow.recordId);
          if (currentRecord?.status === 'filling') {
            this.records.transitionRecord({
              participantId: event.participantId,
              recordId: currentRecord.id,
              expectedRevision: currentRecord.revision,
              eventType: 'attempt_paused',
              toStatus: 'needs_you',
              operationKey: parseOperationKey(
                `ans_inv_${freshRow.id}_${String(currentRecord.revision)}`.slice(0, 120),
              ),
              occurredAt: nowIso,
              metadata: {
                attemptId: freshRow.id,
                pauseReason: 'answer_changed',
                detail: message,
                whereToContinue: 'here',
              },
            });
          } else if (currentRecord?.status === 'ready_for_review') {
            this.records.transitionRecord({
              participantId: event.participantId,
              recordId: currentRecord.id,
              expectedRevision: currentRecord.revision,
              eventType: 'review_invalidated',
              toStatus: 'needs_you',
              operationKey: parseOperationKey(
                `ans_rev_${freshRow.id}_${String(currentRecord.revision)}`.slice(0, 120),
              ),
              occurredAt: nowIso,
              metadata: {
                attemptId: freshRow.id,
                reason: 'answer_changed',
                detail: message,
                whereToContinue: 'here',
              },
            });
          }

          this.store.updateAttempt({
            participantId: event.participantId,
            attemptId: freshRow.id,
            status: 'paused',
            pauseReason: 'answer_changed',
            pauseMessage: message,
            reviewContentHash: null,
            completionIntent: null,
            updatedAt: nowIso,
          });
          return freshRow.attemptRef;
        });

        if (attemptRefToCancel !== null) {
          this.purgeEphemeralBuffer(row.id);
          if (this.receiver.isConfigured) {
            void this.bestEffortCancelReceiverAttempt(attemptRefToCancel);
          }
        }
      } else {
        this.purgeEphemeralBuffer(row.id);
      }
    }

    if (event.action === 'deleted') {
      this.store.runPostCommitWalHygiene();
    }
  }

  private async markAttemptExpired(
    participantId: ParticipantId,
    row: StoredFormAttemptRow,
    options?: {
      readonly expectedCompletionIntent?: StoredCompletionIntent;
      readonly allowResolvePreApprovalUnknownOutcome?: boolean;
    },
  ): Promise<void> {
    const nowIso = this.nowIso();
    const transitioned = this.store.runInTransaction((): {
      readonly ok: boolean;
      readonly attemptRef: string | null;
    } => {
      const freshRow = this.store.findById(participantId, row.id);
      if (
        freshRow === null ||
        !ACTIVE_ATTEMPT_STATUSES.includes(freshRow.status) ||
        freshRow.attemptRef !== row.attemptRef
      ) {
        return { ok: false, attemptRef: null };
      }
      if (options?.expectedCompletionIntent !== undefined) {
        if (!sameCompletionIntent(freshRow.completionIntent, options.expectedCompletionIntent)) {
          return { ok: false, attemptRef: null };
        }
      } else if (options?.allowResolvePreApprovalUnknownOutcome === true) {
        if (freshRow.completionIntent !== null || freshRow.pauseReason !== 'unknown_outcome') {
          return { ok: false, attemptRef: null };
        }
      } else if (this.isBlockedByCompletionIntentOrUnknownOutcome(freshRow)) {
        return { ok: false, attemptRef: null };
      }
      const activeForRecord = this.store.findActiveByRecord(participantId, freshRow.recordId);
      if (activeForRecord?.id !== freshRow.id) {
        return { ok: false, attemptRef: null };
      }

      const currentRecord = this.records.getRecordById(participantId, freshRow.recordId);
      if (currentRecord !== null) {
        if (currentRecord.status === 'filling') {
          this.records.transitionRecord({
            participantId,
            recordId: currentRecord.id,
            expectedRevision: currentRecord.revision,
            eventType: 'attempt_paused',
            toStatus: 'needs_you',
            operationKey: parseOperationKey(`exp_${freshRow.id}`.slice(0, 120)),
            occurredAt: nowIso,
            metadata: {
              attemptId: freshRow.id,
              pauseReason: 'attempt_expired',
              detail: controlledPauseMessage('attempt_expired'),
              whereToContinue: 'here',
            },
          });
        } else if (currentRecord.status === 'ready_for_review') {
          this.records.transitionRecord({
            participantId,
            recordId: currentRecord.id,
            expectedRevision: currentRecord.revision,
            eventType: 'review_invalidated',
            toStatus: 'needs_you',
            operationKey: parseOperationKey(`exp_rev_${freshRow.id}`.slice(0, 120)),
            occurredAt: nowIso,
            metadata: {
              attemptId: freshRow.id,
              reason: 'attempt_expired',
              detail: controlledPauseMessage('attempt_expired'),
              whereToContinue: 'here',
            },
          });
        }
      }

      this.store.updateAttempt({
        participantId,
        attemptId: freshRow.id,
        status: 'expired',
        pauseReason: 'attempt_expired',
        pauseMessage: controlledPauseMessage('attempt_expired'),
        reviewContentHash: null,
        completionIntent: null,
        updatedAt: nowIso,
      });
      return { ok: true, attemptRef: freshRow.attemptRef };
    });

    if (transitioned.ok) {
      this.purgeEphemeralBuffer(row.id);
      if (transitioned.attemptRef !== null) {
        await this.bestEffortCancelReceiverAttempt(transitioned.attemptRef);
      }
    }
  }

  private async invalidateAttemptForPostingChange(
    participantId: ParticipantId,
    row: StoredFormAttemptRow,
    postingState: string,
    options?: {
      readonly expectedCompletionIntent?: StoredCompletionIntent;
      readonly allowResolvePreApprovalUnknownOutcome?: boolean;
    },
  ): Promise<void> {
    const nowIso = this.nowIso();
    const reason: FormPauseReason =
      postingState === 'closed' ? 'posting_closed' : 'posting_changed';
    const message = controlledPauseMessage(reason);

    const transitioned = this.store.runInTransaction((): {
      readonly ok: boolean;
      readonly attemptRef: string | null;
    } => {
      const freshRow = this.store.findById(participantId, row.id);
      if (
        freshRow === null ||
        !ACTIVE_ATTEMPT_STATUSES.includes(freshRow.status) ||
        freshRow.attemptRef !== row.attemptRef
      ) {
        return { ok: false, attemptRef: null };
      }
      if (options?.expectedCompletionIntent !== undefined) {
        if (!sameCompletionIntent(freshRow.completionIntent, options.expectedCompletionIntent)) {
          return { ok: false, attemptRef: null };
        }
      } else if (options?.allowResolvePreApprovalUnknownOutcome === true) {
        if (freshRow.completionIntent !== null || freshRow.pauseReason !== 'unknown_outcome') {
          return { ok: false, attemptRef: null };
        }
      } else if (this.isBlockedByCompletionIntentOrUnknownOutcome(freshRow)) {
        return { ok: false, attemptRef: null };
      }
      const activeForRecord = this.store.findActiveByRecord(participantId, freshRow.recordId);
      if (activeForRecord?.id !== freshRow.id) {
        return { ok: false, attemptRef: null };
      }

      const currentRecord = this.records.getRecordById(participantId, freshRow.recordId);
      if (
        currentRecord !== null &&
        (currentRecord.status === 'filling' ||
          currentRecord.status === 'needs_you' ||
          currentRecord.status === 'ready_for_review')
      ) {
        this.records.transitionRecord({
          participantId,
          recordId: currentRecord.id,
          expectedRevision: currentRecord.revision,
          eventType: 'attempt_invalidated',
          toStatus: 'check_first',
          operationKey: parseOperationKey(
            `inv_post_${freshRow.id}_${String(currentRecord.revision)}`.slice(0, 120),
          ),
          occurredAt: nowIso,
          metadata: {
            attemptId: freshRow.id,
            reason,
            detail: message,
          },
        });
      }

      this.store.updateAttempt({
        participantId,
        attemptId: freshRow.id,
        status: 'invalidated',
        pauseReason: reason,
        pauseMessage: message,
        reviewContentHash: null,
        completionIntent: null,
        updatedAt: nowIso,
      });
      return { ok: true, attemptRef: freshRow.attemptRef };
    });

    if (transitioned.ok) {
      this.purgeEphemeralBuffer(row.id);
      if (transitioned.attemptRef !== null) {
        await this.bestEffortCancelReceiverAttempt(transitioned.attemptRef);
      }
    }
  }

  private async invalidateReviewAndPurge(
    participantId: ParticipantId,
    row: StoredFormAttemptRow,
    reason: FormPauseReason,
    message: string,
    options?: { readonly expectedCompletionIntent?: StoredCompletionIntent },
  ): Promise<void> {
    const nowIso = this.nowIso();
    const transitioned = this.store.runInTransaction((): {
      readonly ok: boolean;
      readonly attemptRef: string | null;
    } => {
      const freshRow = this.store.findById(participantId, row.id);
      if (
        freshRow === null ||
        !ACTIVE_ATTEMPT_STATUSES.includes(freshRow.status) ||
        freshRow.attemptRef !== row.attemptRef
      ) {
        return { ok: false, attemptRef: null };
      }
      if (options?.expectedCompletionIntent !== undefined) {
        if (!sameCompletionIntent(freshRow.completionIntent, options.expectedCompletionIntent)) {
          return { ok: false, attemptRef: null };
        }
      } else if (this.isBlockedByCompletionIntentOrUnknownOutcome(freshRow)) {
        return { ok: false, attemptRef: null };
      }
      const activeForRecord = this.store.findActiveByRecord(participantId, freshRow.recordId);
      if (activeForRecord?.id !== freshRow.id) {
        return { ok: false, attemptRef: null };
      }

      const currentRecord = this.records.getRecordById(participantId, freshRow.recordId);
      if (currentRecord?.status === 'ready_for_review') {
        this.records.transitionRecord({
          participantId,
          recordId: currentRecord.id,
          expectedRevision: currentRecord.revision,
          eventType: 'review_invalidated',
          toStatus: 'needs_you',
          operationKey: parseOperationKey(
            `inv_rev_${freshRow.id}_${String(currentRecord.revision)}`.slice(0, 120),
          ),
          occurredAt: nowIso,
          metadata: {
            attemptId: freshRow.id,
            reason,
            detail: message,
            whereToContinue: 'here',
          },
        });
      } else if (currentRecord?.status === 'filling') {
        this.records.transitionRecord({
          participantId,
          recordId: currentRecord.id,
          expectedRevision: currentRecord.revision,
          eventType: 'attempt_paused',
          toStatus: 'needs_you',
          operationKey: parseOperationKey(
            `inv_fil_${freshRow.id}_${String(currentRecord.revision)}`.slice(0, 120),
          ),
          occurredAt: nowIso,
          metadata: {
            attemptId: freshRow.id,
            pauseReason: reason,
            detail: message,
            whereToContinue: 'here',
          },
        });
      }

      this.store.updateAttempt({
        participantId,
        attemptId: freshRow.id,
        status: 'paused',
        pauseReason: reason,
        pauseMessage: message,
        reviewContentHash: null,
        completionIntent: null,
        updatedAt: nowIso,
      });
      return { ok: true, attemptRef: freshRow.attemptRef };
    });

    if (transitioned.ok) {
      this.purgeEphemeralBuffer(row.id);
      if (transitioned.attemptRef !== null) {
        await this.bestEffortCancelReceiverAttempt(transitioned.attemptRef);
      }
    }
  }

  private pauseAttemptForReason(
    participantId: ParticipantId,
    row: StoredFormAttemptRow,
    reason: FormPauseReason,
    message: string,
    options?: {
      readonly preserveCompletionIntent?: boolean;
      readonly expectedCompletionIntent?: StoredCompletionIntent;
    },
  ): void {
    const nowIso = this.nowIso();
    this.store.runInTransaction(() => {
      const freshRow = this.store.findById(participantId, row.id);
      if (
        freshRow === null ||
        !ACTIVE_ATTEMPT_STATUSES.includes(freshRow.status) ||
        freshRow.attemptRef !== row.attemptRef
      ) {
        return;
      }
      if (options?.preserveCompletionIntent === true) {
        if (
          options.expectedCompletionIntent === undefined ||
          !sameCompletionIntent(freshRow.completionIntent, options.expectedCompletionIntent)
        ) {
          return;
        }
      } else if (this.isBlockedByCompletionIntentOrUnknownOutcome(freshRow)) {
        return;
      }
      const activeForRecord = this.store.findActiveByRecord(participantId, freshRow.recordId);
      if (activeForRecord?.id !== freshRow.id) {
        return;
      }

      const currentRecord = this.records.getRecordById(participantId, freshRow.recordId);
      if (currentRecord !== null) {
        if (currentRecord.status === 'filling') {
          this.records.transitionRecord({
            participantId,
            recordId: currentRecord.id,
            expectedRevision: currentRecord.revision,
            eventType: 'attempt_paused',
            toStatus: 'needs_you',
            operationKey: parseOperationKey(
              `pause_${freshRow.id}_${reason}_${String(currentRecord.revision)}`.slice(0, 120),
            ),
            occurredAt: nowIso,
            metadata: {
              attemptId: freshRow.id,
              pauseReason: reason,
              detail: message,
              whereToContinue: 'here',
            },
          });
        } else if (currentRecord.status === 'ready_for_review') {
          this.records.transitionRecord({
            participantId,
            recordId: currentRecord.id,
            expectedRevision: currentRecord.revision,
            eventType: 'review_invalidated',
            toStatus: 'needs_you',
            operationKey: parseOperationKey(
              `inv_pause_${freshRow.id}_${reason}_${String(currentRecord.revision)}`.slice(0, 120),
            ),
            occurredAt: nowIso,
            metadata: {
              attemptId: freshRow.id,
              reason,
              detail: message,
              whereToContinue: 'here',
            },
          });
        }
      }

      this.store.updateAttempt({
        participantId,
        attemptId: freshRow.id,
        status: 'paused',
        pauseReason: reason,
        pauseMessage: message,
        ...(options?.preserveCompletionIntent === true
          ? {}
          : { reviewContentHash: null, completionIntent: null }),
        updatedAt: nowIso,
      });
    });
  }

  private async bestEffortCancelReceiverAttempt(attemptRef: string): Promise<void> {
    if (!this.receiver.isConfigured) {
      return;
    }
    try {
      await this.receiver.cancelAttempt(attemptRef);
    } catch {
      // Ignore already-terminal or unreachable receiver during best-effort cleanup.
    }
  }

  private async bestEffortSupersedeOrCancelReceiverAttempt(attemptRef: string): Promise<void> {
    if (!this.receiver.isConfigured) {
      return;
    }
    try {
      await this.receiver.supersedeAttempt(attemptRef);
    } catch {
      await this.bestEffortCancelReceiverAttempt(attemptRef);
    }
  }

  private purgeEphemeralBuffer(attemptId: FormAttemptId): void {
    const buffer = this.ephemeralBuffers.get(attemptId);
    if (buffer === undefined) {
      return;
    }
    buffer.expectedFields = {};
    buffer.oneOffFields.clear();
    buffer.attemptRef = null;
    this.ephemeralBuffers.delete(attemptId);
  }

  private purgeAllEphemeralForParticipant(participantId: ParticipantId): void {
    for (const [attemptId, buffer] of this.ephemeralBuffers.entries()) {
      if (buffer.participantId === participantId) {
        this.purgeEphemeralBuffer(attemptId);
      }
    }
  }
}
