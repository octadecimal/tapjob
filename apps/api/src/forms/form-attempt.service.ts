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
const DEFAULT_ATTEMPT_TTL_MS = 10 * 60 * 1000;

export interface FormExecutionGuardOptions {
  readonly assertFreshGrant?: () => void;
}

interface EphemeralAttemptBuffer {
  readonly participantId: ParticipantId;
  readonly recordId: RecordId;
  attemptRef: string | null;
  expectedFields: Partial<Record<FormOrdinaryFieldName, string>>;
  oneOffFields: Set<FormOrdinaryFieldName>;
}

function sha256Json(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}

function generateAttemptId(): FormAttemptId {
  return formAttemptIdSchema.parse(`fatt_${randomBytes(12).toString('base64url')}`);
}

function deriveChildOperationKey(parentKey: string, suffix: string): OperationKey {
  const hash = createHash('sha256').update(`${parentKey}:${suffix}`, 'utf8').digest('hex').slice(0, 24);
  return parseOperationKey(`fop_${hash}`);
}

function normalizeUrlStrict(raw: string): string {
  return normalizeCatalogDestinationUrl(raw);
}

function buildReviewContentHash(params: {
  readonly attemptId: FormAttemptId;
  readonly attemptRef: string;
  readonly receiptId: string;
  readonly postingId: string;
  readonly postingRevision: number;
  readonly postingVersion: string;
  readonly receivedFields: FormOrdinaryFields;
  readonly receivedPdfSha256: string;
  readonly receivedPdfByteLength: number;
  readonly pinnedProfileRevision: number;
  readonly pinnedResumeId: string | null;
  readonly pinnedAnswerRevisions: Partial<Record<AnswerMeaningKey, number>>;
}): string {
  const orderedAnswers = Object.entries(params.pinnedAnswerRevisions)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, rev]) => [key, rev]);
  const orderedFields = FORM_ORDINARY_FIELD_NAMES.map((name) => [name, params.receivedFields[name]]);
  return sha256Json({
    attemptId: params.attemptId,
    attemptRef: params.attemptRef,
    receiptId: params.receiptId,
    postingId: params.postingId,
    postingRevision: params.postingRevision,
    postingVersion: params.postingVersion,
    fieldsDigest: sha256Json(orderedFields),
    receivedPdfSha256: params.receivedPdfSha256,
    receivedPdfByteLength: params.receivedPdfByteLength,
    pinnedProfileRevision: params.pinnedProfileRevision,
    pinnedResumeId: params.pinnedResumeId,
    pinnedAnswerRevisions: orderedAnswers,
  });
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
    return `Saved PDF exceeds the controlled receiver's 2 MiB limit. Upload a synthetic PDF at or below 2 MiB in Profile without altering your original elsewhere, or attach an eligible original fixture directly in chat.`;
  }
  if (mode === 'manual_chat_attachment' || pauseReason === 'pdf_unavailable' || pauseReason === 'pdf_transfer_unverified') {
    return `Attach ${filename ?? 'your original synthetic PDF fixture'} directly in ChatGPT when prompted. Tapjob checks the receiving form's exact SHA-256 and byte length before allowing review.`;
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
      error.code === 'STALE_REVISION' ? 'STALE_REVISION' : 'VALIDATION_ERROR',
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
    throw new FormAttemptError('INVALID_STATE', error.statusCode >= 400 ? error.statusCode : 409, error.message);
  }
  throw error;
}

@Injectable()
export class FormAttemptService implements OnModuleInit, OnModuleDestroy {
  private readonly store: SqliteFormAttemptStore;
  private readonly ephemeralBuffers = new Map<FormAttemptId, EphemeralAttemptBuffer>();
  private readonly defaultAttemptTtlMs: number;
  private unregisterAnswerListener: (() => void) | null = null;
  private unregisterAccountDisableHook: (() => void) | null = null;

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
  }

  public onModuleDestroy(): void {
    if (this.unregisterAnswerListener !== null) {
      this.unregisterAnswerListener();
      this.unregisterAnswerListener = null;
    }
    if (this.unregisterAccountDisableHook !== null) {
      this.unregisterAccountDisableHook();
      this.unregisterAccountDisableHook = null;
    }
    for (const attemptId of [...this.ephemeralBuffers.keys()]) {
      this.purgeEphemeralBuffer(attemptId);
    }
  }

  /** Test/observability inspection helper verifying zero retained ephemeral data. */
  public hasEphemeralBuffer(attemptId: FormAttemptId): boolean {
    return this.ephemeralBuffers.has(attemptId);
  }

  /**
   * Stores an ephemeral one-off answer strictly in memory for an active owner-bound attempt.
   * Never writes the raw value to SQLite, record events, or replay rows.
   */
  public bindEphemeralOneOffAnswer(
    participant: AuthenticatedParticipant,
    attemptId: FormAttemptId,
    fieldName: FormOrdinaryFieldName,
    value: string,
  ): void {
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
    const existing = this.ephemeralBuffers.get(attemptId) ?? {
      participantId: participant.participantId,
      recordId: row.recordId,
      attemptRef: row.attemptRef,
      expectedFields: {},
      oneOffFields: new Set<FormOrdinaryFieldName>(),
    };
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
    const record = this.records.getRecordById(participant.participantId, recordId);
    if (record === null) {
      throw new FormAttemptError('NOT_FOUND', 404, `Application ${recordId} was not found.`);
    }

    const latestRow = this.store.findLatestByRecord(participant.participantId, recordId);
    const totalAttempts = this.store.countByRecord(participant.participantId, recordId);
    let view: FormAttemptView | null = null;

    if (latestRow !== null) {
      const reconciled = await this.reconcileAndBuildAttemptView(participant, latestRow, record);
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
    const row = this.store.findById(participant.participantId, attemptId);
    if (row === null) {
      throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
    }
    const record = this.records.getRecordById(participant.participantId, row.recordId);
    if (record === null) {
      throw new FormAttemptError('NOT_FOUND', 404, `Application ${row.recordId} was not found.`);
    }
    const reconciled = await this.reconcileAndBuildAttemptView(participant, row, record);
    return reconciled.view;
  }

  public async startAttempt(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    rawInput: StartFormAttemptInput,
    options?: FormExecutionGuardOptions,
  ): Promise<FormAttemptMutationResponse> {
    try {
      const input = startFormAttemptInputSchema.parse(rawInput);
      const opKey = parseOperationKey(input.operationKey);
      const payloadHash = sha256Json({
        participantId: participant.participantId,
        recordId,
        snapshotId: input.snapshotId,
        snapshotVersion: input.snapshotVersion,
        expectedDestinationUrl: input.expectedDestinationUrl ?? null,
        fullName: input.fullName ?? null,
        phone: input.phone ?? null,
        workAuthorization: input.workAuthorization ?? null,
        saturdayAvailabilityHash:
          input.saturdayAvailability !== undefined
            ? sha256Json(input.saturdayAvailability)
            : null,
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
        return formAttemptMutationResponseSchema.parse({
          attempt: replay.payload,
          replayed: true,
        });
      }

      options?.assertFreshGrant?.();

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
      const activeAccount = this.identity.getActiveAccountContactByParticipantId(
        participant.participantId,
      );
      if (activeAccount === null) {
        throw new FormAttemptError('FORBIDDEN', 403, 'Active Tapjob account is required.');
      }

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
      const nowIso = this.nowIso();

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
        const pausedView = this.store.runInTransaction((): FormAttemptView => {
          options?.assertFreshGrant?.();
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
              detail: prepared.pauseMessage ?? 'Paused waiting for required information.',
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
            pauseMessage: prepared.pauseMessage,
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
            expiresAt: null,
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

      // Recheck active grant immediately after await before committing SQLite state!
      try {
        options?.assertFreshGrant?.();
      } catch (grantError) {
        await this.bestEffortCancelReceiverAttempt(handle.attemptRef);
        throw grantError;
      }

      let view: FormAttemptView;
      try {
        view = this.store.runInTransaction((): FormAttemptView => {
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
      options?.assertFreshGrant?.();

      const row = this.store.findById(participant.participantId, attemptId);
      if (row === null) {
        throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
      }
      if (row.participantId !== participant.participantId) {
        throw new FormAttemptError('FORBIDDEN', 403, 'You may only access your own original PDF.');
      }
      if (row.status !== 'awaiting_submission' || row.attemptRef === null) {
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

      // Immediately recheck active grant AND re-read persisted attempt row after await!
      options?.assertFreshGrant?.();
      const freshRow = this.store.findById(participant.participantId, attemptId);
      if (
        freshRow?.status !== 'awaiting_submission' ||
        freshRow.attemptRef !== row.attemptRef ||
        freshRow.pinnedResumeId === null ||
        freshRow.pinnedResumeSha256 === null ||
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
        await this.invalidateAttemptForPostingChange(participant.participantId, freshRow, livePosting?.state ?? 'changed');
        throw new FormAttemptError(
          livePosting?.state === 'closed' ? 'POSTING_CLOSED' : 'POSTING_CHANGED',
          409,
          'The controlled posting changed or closed before PDF release. Start a fresh review.',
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
    options?.assertFreshGrant?.();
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
      const input = pauseFormAttemptInputSchema.parse(rawInput);
      const opKey = parseOperationKey(input.operationKey);
      const payloadHash = sha256Json({
        participantId: participant.participantId,
        attemptId,
        reason: input.reason,
        message: input.message,
        questionPrompt: input.questionPrompt ?? null,
      });

      const replay = this.store.findIdempotency(
        participant.participantId,
        opKey,
        'pause',
        payloadHash,
        formAttemptViewSchema,
      );
      if (replay !== null) {
        return formAttemptMutationResponseSchema.parse({
          attempt: replay.payload,
          replayed: true,
        });
      }

      options?.assertFreshGrant?.();
      const nowIso = this.nowIso();

      const view = this.store.runInTransaction((): FormAttemptView => {
        const row = this.store.findById(participant.participantId, attemptId);
        if (row === null) {
          throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
        }
        if (
          row.status !== 'preparing' &&
          row.status !== 'awaiting_submission' &&
          row.status !== 'paused' &&
          row.status !== 'review_ready'
        ) {
          throw new FormAttemptError(
            'INVALID_STATE',
            409,
            `Cannot pause form attempt in status ${row.status}.`,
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
          missingQuestionPrompt: input.questionPrompt ?? null,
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
              detail: input.message,
              whereToContinue:
                input.reason === 'missing_ordinary_answer' || input.reason === 'unknown_outcome'
                  ? 'here'
                  : 'chatgpt',
              ...(input.questionPrompt !== undefined ? { questionPrompt: input.questionPrompt } : {}),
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
              detail: input.message,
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
          pauseMessage: input.message,
          missingQuestionPrompt: input.questionPrompt ?? null,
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
      const input = resumeFormAttemptInputSchema.parse(rawInput);
      const opKey = parseOperationKey(input.operationKey);
      const payloadHash = sha256Json({
        participantId: participant.participantId,
        attemptId,
        expectedRecordRevision: input.expectedRecordRevision,
        answerHash: input.answerText !== undefined ? sha256Json(input.answerText) : null,
        saveAnswer: input.saveAnswer ?? true,
      });

      const replay = this.store.findIdempotency(
        participant.participantId,
        opKey,
        'resume',
        payloadHash,
        formAttemptViewSchema,
      );
      if (replay !== null) {
        return formAttemptMutationResponseSchema.parse({
          attempt: replay.payload,
          replayed: true,
        });
      }

      options?.assertFreshGrant?.();

      const row = this.store.findById(participant.participantId, attemptId);
      if (row === null) {
        throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
      }
      if (row.status !== 'paused') {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          `Only a paused form attempt can be resumed (current status: ${row.status}).`,
        );
      }
      if (row.expiresAt !== null && this.isRowExpired(row)) {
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

      const profile = this.requireScopedProfile(participant);
      if (profile.revision !== row.pinnedProfileRevision) {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          'Your profile changed while this attempt was paused. Start a fresh attempt to recheck.',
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

      const buffer = this.ephemeralBuffers.get(attemptId) ?? {
        participantId: participant.participantId,
        recordId: row.recordId,
        attemptRef: row.attemptRef,
        expectedFields: {},
        oneOffFields: new Set<FormOrdinaryFieldName>(row.usedOneOffFields),
      };

      const nextPinnedAnswers: Partial<Record<AnswerMeaningKey, number>> = {
        ...row.pinnedAnswerRevisions,
      };
      const nextOneOff = new Set<FormOrdinaryFieldName>(row.usedOneOffFields);

      if (row.pauseReason === 'missing_ordinary_answer') {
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
          const answerResult = this.scopedAnswers.submitAnswerForAttempt(
            { participant, grantedScopes: ['answers:read', 'answers:write'] },
            {
              question: SATURDAY_QUESTION,
              value: trimmed,
              save,
              operationKey: deriveChildOperationKey(opKey, 'resume_answer'),
            },
          );
          if (answerResult.outcome === 'saved') {
            nextPinnedAnswers.saturday_availability = answerResult.answer.revision;
            nextOneOff.delete('saturdayAvailability');
          } else {
            nextOneOff.add('saturdayAvailability');
            buffer.oneOffFields.add('saturdayAvailability');
          }
          buffer.expectedFields.saturdayAvailability = trimmed;
        } else if (row.missingQuestionPrompt === PHONE_QUESTION) {
          buffer.expectedFields.phone = trimmed;
          nextOneOff.add('phone');
          buffer.oneOffFields.add('phone');
        } else if (row.missingQuestionPrompt === WORK_AUTH_QUESTION) {
          buffer.expectedFields.workAuthorization = trimmed;
          nextOneOff.add('workAuthorization');
          buffer.oneOffFields.add('workAuthorization');
        }
      }

      const nowIso = this.nowIso();
      let activeAttemptRef = row.attemptRef;
      let activeExpiresAt = row.expiresAt;

      if (activeAttemptRef === null) {
        const parsedFields = formOrdinaryFieldsSchema.safeParse(buffer.expectedFields);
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
        } catch (grantError) {
          await this.bestEffortCancelReceiverAttempt(handle.attemptRef);
          throw grantError;
        }
        activeAttemptRef = handle.attemptRef;
        activeExpiresAt = handle.expiresAt;
        buffer.attemptRef = handle.attemptRef;
      }

      let view: FormAttemptView;
      try {
        view = this.store.runInTransaction((): FormAttemptView => {
          const freshRecord = this.records.getRecordById(participant.participantId, row.recordId);
          if (freshRecord?.revision !== input.expectedRecordRevision) {
            throw new FormAttemptError(
              'STALE_REVISION',
              409,
              'Record revision changed before resume committed.',
            );
          }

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
                attemptId: row.id,
                attemptRef: activeAttemptRef,
                resolution:
                  row.pauseReason === 'missing_ordinary_answer'
                    ? 'answer_provided'
                    : 'resumed_attempt',
                optedOutOfSaving: input.saveAnswer === false,
              },
            }).record;
          }

          const updatedRow = this.store.updateAttempt({
            participantId: participant.participantId,
            attemptId: row.id,
            status: 'awaiting_submission',
            attemptRef: activeAttemptRef,
            expiresAt: activeExpiresAt,
            pauseReason: null,
            pauseMessage: null,
            missingQuestionPrompt: null,
            pinnedAnswerRevisions: nextPinnedAnswers,
            usedOneOffFields: [...nextOneOff],
            updatedAt: nowIso,
          });

          const built = this.buildAttemptView(updatedRow, updatedRecord, null);
          this.store.saveIdempotency({
            participantId: participant.participantId,
            operationKey: opKey,
            operationKind: 'resume',
            payloadHash,
            attemptId: row.id,
            recordId: row.recordId,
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

      this.ephemeralBuffers.set(attemptId, buffer);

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
        return formAttemptMutationResponseSchema.parse({
          attempt: replay.payload,
          replayed: true,
        });
      }

      options?.assertFreshGrant?.();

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
      if (row.status === 'cancelled' || row.status === 'completed_simulated' || row.status === 'invalidated') {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          `Cannot verify a receipt for an attempt in status ${row.status}.`,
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
            'unknown_outcome',
            'Could not reach the controlled receiver to inspect the submission. Kept paused until inspected.',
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
            'The supplied receipt ID does not match the controlled receiver evidence for this attempt.',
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
            'unknown_outcome',
            'Receiver became unreachable during receipt verification. Kept paused until inspected.',
          );
        }
        throw err;
      }

      // Immediately recheck active grant after receiver awaits before committing!
      options?.assertFreshGrant?.();

      if (evidence.receipt.receiptId !== input.receiptId) {
        this.pauseAttemptForReason(
          participant.participantId,
          row,
          'forged_receipt',
          'Receipt ID does not match the controlled receiver submission.',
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

      // Independent server-side comparison against in-memory expected fields (including one-off answers!)
      const buffer = this.ephemeralBuffers.get(attemptId);
      const localMismatches: FormOrdinaryFieldName[] = [];
      if (buffer !== undefined) {
        for (const field of FORM_ORDINARY_FIELD_NAMES) {
          const expectedValue = buffer.expectedFields[field];
          if (expectedValue !== undefined && evidence.receivedFields[field] !== expectedValue) {
            localMismatches.push(field);
          }
        }
      }

      const combinedMismatches = Array.from(
        new Set<FormOrdinaryFieldName>([
          ...evidence.fieldComparison.mismatchedFields,
          ...verifyResult.fieldComparison.mismatchedFields,
          ...localMismatches,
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

      const answerPins = buildPinnedAnswerList(row.pinnedAnswerRevisions);
      const answersVerification = this.scopedAnswers.verifyPinnedRevisions(
        { participant, grantedScopes: ['answers:read'] },
        answerPins,
      );

      const nowIso = this.nowIso();

      if (!profileStillValid || !answersVerification.valid) {
        const reason: FormPauseReason = !answersVerification.valid
          ? 'answer_changed'
          : 'profile_stale';
        const message = !answersVerification.valid
          ? 'A saved answer changed or was deleted after this form started. Review and start a fresh attempt.'
          : 'Your profile or résumé changed after this form started. Start a fresh attempt.';
        this.pauseAttemptForReason(participant.participantId, row, reason, message);
        throw new FormAttemptError('REVIEW_INVALIDATED', 409, message);
      }

      if (!verifyResult.verified || !evidence.validForReview || !fieldsMatched || !exactPdfBytesMatched) {
        const failureMessage = !fieldsMatched
          ? `Receiver fields did not match expected inputs (${combinedMismatches.join(', ')}).`
          : 'Receiver PDF bytes did not match the expected original PDF SHA-256 and byte length.';

        this.store.runInTransaction(() => {
          const currentRecord = this.records.getRecordById(participant.participantId, row.recordId);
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
                attemptId: row.id,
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
            attemptId: row.id,
            status: 'paused',
            receiptId: input.receiptId,
            pauseReason: 'verification_mismatch',
            pauseMessage: failureMessage,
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

      const contentHash = buildReviewContentHash({
        attemptId: row.id,
        attemptRef: input.attemptRef,
        receiptId: input.receiptId,
        postingId: row.postingId,
        postingRevision: row.postingRevision,
        postingVersion: row.postingVersion,
        receivedFields: evidence.receivedFields,
        receivedPdfSha256: evidence.fileEvidence.receivedSha256,
        receivedPdfByteLength: evidence.fileEvidence.receivedByteLength,
        pinnedProfileRevision: row.pinnedProfileRevision,
        pinnedResumeId: row.pinnedResumeId,
        pinnedAnswerRevisions: row.pinnedAnswerRevisions,
      });

      const view = this.store.runInTransaction((): FormAttemptView => {
        const freshRow = this.store.findById(participant.participantId, row.id);
        if (
          freshRow === null ||
          (freshRow.status !== 'awaiting_submission' && freshRow.status !== 'paused')
        ) {
          throw new FormAttemptError(
            'INVALID_STATE',
            409,
            'Form attempt changed concurrently before verification could commit.',
          );
        }

        const currentRecord = this.records.getRecordById(participant.participantId, row.recordId);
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
            attemptId: row.id,
            attemptRef: input.attemptRef,
            receiptId: input.receiptId,
            reviewContentHash: contentHash,
            fieldsMatched: true,
            exactPdfBytesMatched: true,
            answerRevisions: row.pinnedAnswerRevisions,
            usedAnswerMeanings: Object.keys(row.pinnedAnswerRevisions),
            whereToContinue: 'here',
            detail:
              'Controlled form receipt verified. Review exact fields and PDF match in Tapjob web before completing simulation.',
          },
        }).record;

        const updatedRow = this.store.updateAttempt({
          participantId: participant.participantId,
          attemptId: row.id,
          status: 'review_ready',
          receiptId: input.receiptId,
          pauseReason: null,
          pauseMessage: null,
          missingQuestionPrompt: null,
          reviewContentHash: contentHash,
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

  public async completeSimulation(
    participant: AuthenticatedParticipant,
    attemptId: FormAttemptId,
    rawInput: CompleteSimulationInput,
  ): Promise<FormAttemptMutationResponse> {
    try {
      // Strictly web-session only! MCP tools can NEVER supply consent or complete simulation.
      if (participant.authSource !== 'web_session') {
        throw new FormAttemptError(
          'WEB_APPROVAL_REQUIRED',
          403,
          'Explicit simulation completion requires a signed-in web session. MCP tools cannot supply consent or mark a simulation complete.',
        );
      }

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
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          'This simulation was already completed.',
        );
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

      // Re-verify profile revision, pinned resume, and pinned saved answers BEFORE releasing completion!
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

      const answerPins = buildPinnedAnswerList(row.pinnedAnswerRevisions);
      const answersVerification = this.scopedAnswers.verifyPinnedRevisions(
        { participant, grantedScopes: ['answers:read'] },
        answerPins,
      );

      if (!profileStillValid || !answersVerification.valid) {
        const reason: FormPauseReason = !answersVerification.valid
          ? 'answer_changed'
          : 'profile_stale';
        const message = !answersVerification.valid
          ? 'A saved answer changed or was deleted, invalidating this review. Start a fresh attempt.'
          : 'Your profile or résumé changed, invalidating this review. Start a fresh attempt.';
        await this.invalidateReviewAndPurge(participant.participantId, row, reason, message);
        throw new FormAttemptError('REVIEW_INVALIDATED', 409, message);
      }

      // Receiver independently revalidates posting currency, active attempt, bound receipt,
      // exact ordinary fields, and exact PDF bytes, marks simulated completion, and zeroes memory.
      try {
        await this.receiver.completeAttempt(row.attemptRef, row.receiptId);
      } catch (err) {
        if (err instanceof ReceiverClientError && err.isTransportFailure) {
          this.pauseAttemptForReason(
            participant.participantId,
            row,
            'unknown_outcome',
            'Lost connection to the controlled receiver while completing simulation. Kept paused until inspected — do not retry blindly.',
          );
          throw new FormAttemptError(
            'RECEIVER_UNAVAILABLE',
            503,
            'Could not confirm receiver completion. Attempt is paused with an unknown outcome until inspected.',
          );
        }
        if (
          err instanceof ReceiverClientError &&
          (err.receiverCode === 'POSTING_CHANGED' || err.receiverCode === 'POSTING_CLOSED')
        ) {
          await this.invalidateAttemptForPostingChange(
            participant.participantId,
            row,
            err.receiverCode === 'POSTING_CLOSED' ? 'closed' : 'changed',
          );
        } else if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_EXPIRED') {
          await this.markAttemptExpired(participant.participantId, row);
        }
        throw err;
      }

      const nowIso = this.nowIso();

      const view = this.store.runInTransaction((): FormAttemptView => {
        const freshRecord = this.records.getRecordById(participant.participantId, row.recordId);
        if (
          freshRecord?.status !== 'ready_for_review' ||
          freshRecord.revision !== input.expectedRecordRevision
        ) {
          throw new FormAttemptError(
            'STALE_REVISION',
            409,
            'Record state changed concurrently before simulation completion committed.',
          );
        }

        const simulatedRecord = this.records.transitionRecord({
          participantId: participant.participantId,
          recordId: freshRecord.id,
          expectedRevision: freshRecord.revision,
          eventType: 'simulation_completed',
          toStatus: 'simulated',
          operationKey: deriveChildOperationKey(opKey, 'record_simulate'),
          occurredAt: nowIso,
          metadata: {
            attemptId: row.id,
            attemptRef: row.attemptRef,
            receiptId: row.receiptId,
            reviewContentHash: row.reviewContentHash,
            fieldsMatched: true,
            exactPdfBytesMatched: true,
            simulatedOnly: true,
            outboundDeliverySent: false,
            approvedVia: 'web_session',
          },
        }).record;

        // Increment usage count ONLY for persisted saved answers (never one-off answers).
        for (const pin of answerPins) {
          this.scopedAnswers.recordUsageForCompletedSimulation(
            { participant, grantedScopes: ['answers:write'] },
            {
              meaningKey: pin.meaningKey,
              expectedRevision: pin.revision,
              operationKey: deriveChildOperationKey(opKey, `ans_use_${pin.meaningKey}`),
            },
          );
        }

        const completedRow = this.store.updateAttempt({
          participantId: participant.participantId,
          attemptId: row.id,
          status: 'completed_simulated',
          pauseReason: null,
          pauseMessage: null,
          missingQuestionPrompt: null,
          completedAt: nowIso,
          updatedAt: nowIso,
        });

        const built = this.buildAttemptView(completedRow, simulatedRecord, null);
        this.store.saveIdempotency({
          participantId: participant.participantId,
          operationKey: opKey,
          operationKind: 'complete_simulation',
          payloadHash,
          attemptId: row.id,
          recordId: row.recordId,
          response: sanitizeViewForReplay(built),
          createdAt: nowIso,
        });
        return built;
      });

      // Immediately clear server in-memory copy and run WAL hygiene.
      this.purgeEphemeralBuffer(row.id);
      this.store.runPostCommitWalHygiene();

      return formAttemptMutationResponseSchema.parse({
        attempt: view,
        replayed: false,
      });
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
      const input = restartFormAttemptInputSchema.parse(rawInput);
      const opKey = parseOperationKey(input.operationKey);
      const payloadHash = sha256Json({
        participantId: participant.participantId,
        previousAttemptId,
        expectedRecordRevision: input.expectedRecordRevision,
        snapshotId: input.snapshotId ?? null,
        snapshotVersion: input.snapshotVersion ?? null,
        expectedDestinationUrl: input.expectedDestinationUrl ?? null,
        fullName: input.fullName ?? null,
        phone: input.phone ?? null,
        workAuthorization: input.workAuthorization ?? null,
        saturdayAvailabilityHash:
          input.saturdayAvailability !== undefined
            ? sha256Json(input.saturdayAvailability)
            : null,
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
        return formAttemptMutationResponseSchema.parse({
          attempt: replay.payload,
          replayed: true,
        });
      }

      options?.assertFreshGrant?.();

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
      const profile = this.requireScopedProfile(participant);
      const activeAccount = this.identity.getActiveAccountContactByParticipantId(
        participant.participantId,
      );
      if (activeAccount === null) {
        throw new FormAttemptError('FORBIDDEN', 403, 'Active Tapjob account is required.');
      }

      // Recheck live receiver posting and hard rules against latest profile!
      const livePosting = await this.fetchAndValidateLiveReceiverPosting({
        participant,
        postingId: previousRow.postingId,
        ...(input.expectedDestinationUrl !== undefined
          ? { expectedDestinationUrl: input.expectedDestinationUrl }
          : {}),
        ...(options?.assertFreshGrant !== undefined
          ? { assertFreshGrant: options.assertFreshGrant }
          : {}),
      });

      // Preserve prior in-memory non-sensitive fields only if caller didn't supply replacements,
      // then immediately purge the old attempt's buffer after extracting needed fields.
      const prevBuffer = this.ephemeralBuffers.get(previousRow.id);
      const mergedInput: StartFormAttemptInput = {
        snapshotId: targetSnapshotId,
        snapshotVersion: targetSnapshotVersion,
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
      const nowIso = this.nowIso();

      // Always invalidate previous reference on receiver BEFORE or DURING creating new attempt!
      let newHandle: {
        readonly attemptRef: string;
        readonly postingRevision: number;
        readonly postingVersion: string;
        readonly expiresAt: string;
        readonly expectedPdfSha256: string;
        readonly expectedPdfByteLength: number;
      } | null = null;

      if (prepared.pauseReason !== null) {
        if (previousRow.attemptRef !== null) {
          await this.bestEffortSupersedeOrCancelReceiverAttempt(previousRow.attemptRef);
        }
        options?.assertFreshGrant?.();
      } else {
        const expectedFields = formOrdinaryFieldsSchema.parse(prepared.partialFields);
        newHandle = await this.receiver.createAttempt({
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
          ...(previousRow.attemptRef !== null
            ? { supersedesAttemptRef: previousRow.attemptRef }
            : {}),
        });
        try {
          options?.assertFreshGrant?.();
        } catch (grantError) {
          await this.bestEffortCancelReceiverAttempt(newHandle.attemptRef);
          throw grantError;
        }
      }

      let view: FormAttemptView;
      try {
        view = this.store.runInTransaction((): FormAttemptView => {
          const committedPins = this.commitPendingSavedAnswerInTx(
            participant,
            prepared.pendingSavedAnswer,
            prepared.pinnedAnswerRevisions,
            opKey,
          );
          const freshPrev = this.store.findById(participant.participantId, previousRow.id);
          if (freshPrev === null || freshPrev.status === 'superseded' || freshPrev.status === 'completed_simulated') {
            throw new FormAttemptError(
              'INVALID_STATE',
              409,
              'Previous attempt can no longer be restarted.',
            );
          }

          // Mark previous active/paused/review_ready attempt as superseded so the partial unique
          // active-attempt index opens atomically for the fresh attempt.
          if (
            freshPrev.status === 'preparing' ||
            freshPrev.status === 'awaiting_submission' ||
            freshPrev.status === 'paused' ||
            freshPrev.status === 'review_ready'
          ) {
            this.store.updateAttempt({
              participantId: participant.participantId,
              attemptId: freshPrev.id,
              status: 'superseded',
              updatedAt: nowIso,
            });
          }

          const freshRecord = this.records.getRecordById(participant.participantId, previousRow.recordId);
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

          if (prepared.pauseReason !== null) {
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
                detail: prepared.pauseMessage ?? 'Paused waiting for required information.',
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
            snapshotId: targetSnapshotId,
            snapshotVersion: targetSnapshotVersion,
            postingId: previousRow.postingId,
            postingVersion: newHandle?.postingVersion ?? livePosting.postingVersion,
            postingRevision: newHandle?.postingRevision ?? livePosting.postingRevision,
            destinationUrl,
            attemptRef: newHandle?.attemptRef ?? null,
            status: insertedStatus,
            pauseReason: prepared.pauseReason,
            pauseMessage: prepared.pauseMessage,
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
            expiresAt: newHandle?.expiresAt ?? null,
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
        return formAttemptMutationResponseSchema.parse({
          attempt: replay.payload,
          replayed: true,
        });
      }

      options?.assertFreshGrant?.();

      const row = this.store.findById(participant.participantId, attemptId);
      if (row === null) {
        throw new FormAttemptError('NOT_FOUND', 404, `Form attempt ${attemptId} was not found.`);
      }
      if (row.status === 'completed_simulated') {
        throw new FormAttemptError(
          'INVALID_STATE',
          409,
          'A completed simulation cannot be cancelled.',
        );
      }

      if (row.attemptRef !== null) {
        await this.bestEffortCancelReceiverAttempt(row.attemptRef);
      }

      options?.assertFreshGrant?.();

      const nowIso = this.nowIso();
      const view = this.store.runInTransaction((): FormAttemptView => {
        const currentRecord = this.records.getRecordById(participant.participantId, row.recordId);
        if (currentRecord === null) {
          throw new FormAttemptError('NOT_FOUND', 404, `Application ${row.recordId} was not found.`);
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
              attemptId: row.id,
              attemptRef: row.attemptRef,
              reason: 'participant_cancelled',
            },
          }).record;
        }

        const cancelledRow = this.store.updateAttempt({
          participantId: participant.participantId,
          attemptId: row.id,
          status: 'cancelled',
          pauseReason: null,
          pauseMessage: null,
          missingQuestionPrompt: null,
          updatedAt: nowIso,
        });

        const built = this.buildAttemptView(cancelledRow, updatedRecord, null);
        this.store.saveIdempotency({
          participantId: participant.participantId,
          operationKey: opKey,
          operationKind: 'cancel',
          payloadHash,
          attemptId: row.id,
          recordId: row.recordId,
          response: sanitizeViewForReplay(built),
          createdAt: nowIso,
        });
        return built;
      });

      this.purgeEphemeralBuffer(row.id);
      this.store.runPostCommitWalHygiene();

      return formAttemptMutationResponseSchema.parse({
        attempt: view,
        replayed: false,
      });
    } catch (error) {
      mapDownstreamError(error);
    }
  }

  private nowIso(): string {
    return this.clock.now().toISOString();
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

  private async fetchAndValidateLiveReceiverPosting(params: {
    readonly participant: AuthenticatedParticipant;
    readonly postingId: string;
    readonly expectedPostingVersion?: string;
    readonly expectedDestinationUrl?: string;
    readonly assertFreshGrant?: () => void;
  }): Promise<ReceiverControlledPosting> {
    const livePosting = await this.receiver.getPosting(params.postingId);
    params.assertFreshGrant?.();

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

    // Re-evaluate participant's latest hard rules against live receiver posting facts!
    const matchingProfile = this.matchingProfileReader.getLatestProfile(params.participant);
    if (matchingProfile === null) {
      throw new FormAttemptError(
        'VALIDATION_ERROR',
        422,
        'Complete your profile before releasing form data.',
      );
    }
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

    return livePosting;
  }

  private commitPendingSavedAnswerInTx(
    participant: AuthenticatedParticipant,
    pending: { readonly value: string; readonly expectedRevision?: number } | null,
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
    readonly pendingSavedAnswer: { readonly value: string; readonly expectedRevision?: number } | null;
    readonly oneOffFields: Set<FormOrdinaryFieldName>;
    readonly pdfTransferMode: FormPdfTransferMode;
    readonly pinnedResumeId: StoredFormAttemptRow['pinnedResumeId'];
    readonly pinnedResumeSha256: string | null;
    readonly pinnedResumeByteLength: number | null;
    readonly pinnedResumeFilename: string | null;
    readonly pauseReason: FormPauseReason | null;
    readonly pauseMessage: string | null;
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
    let pendingSavedAnswer: { readonly value: string; readonly expectedRevision?: number } | null =
      null;
    const oneOffFields = new Set<FormOrdinaryFieldName>();

    // Resolve Saturday availability through ScopedAnswersConsumer (Decision 13).
    // Defer any persistent write until inside the post-await atomic SQLite transaction so
    // mid-flight grant revocation or receiver failure leaves zero persisted side effects.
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
        // Validate non-sensitive value and capture existing revision without mutating SQLite yet.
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

    // Check résumé PDF plan without ever transforming bytes.
    let pdfTransferMode: FormPdfTransferMode;
    let pinnedResumeId: StoredFormAttemptRow['pinnedResumeId'] = null;
    let pinnedResumeSha256: string | null = null;
    let pinnedResumeByteLength: number | null = null;
    let pinnedResumeFilename: string | null = null;
    let pauseReason: FormPauseReason | null = null;
    let pauseMessage: string | null = null;
    let missingQuestionPrompt: string | null = null;

    if (params.profile.resume !== null) {
      pinnedResumeId = params.profile.resume.id;
      pinnedResumeSha256 = params.profile.resume.sha256;
      pinnedResumeByteLength = params.profile.resume.byteSize;
      pinnedResumeFilename = params.profile.resume.fileName;

      if (params.profile.resume.byteSize > FORM_RECEIVER_MAX_PDF_BYTES) {
        pdfTransferMode = 'unavailable';
        pauseReason = 'pdf_limit_exceeded';
        pauseMessage = `Saved résumé "${params.profile.resume.fileName}" is ${String(params.profile.resume.byteSize)} bytes, exceeding the controlled receiver's 2 MiB limit.`;
      } else {
        params.assertFreshGrant?.();
        // Verify pinned original PDF integrity right now, then zero the temporary buffer immediately.
        const verifiedOriginal = this.profiles.readPinnedOriginalResumePdf({
          actor: params.participant,
          targetParticipantId: params.participant.participantId,
          expectedResumeId: params.profile.resume.id,
          expectedSha256: params.profile.resume.sha256,
          purpose: 'verified_form_attempt_attachment',
        });
        try {
          pdfTransferMode =
            params.input.allowManualPdfFallback === true
              ? 'manual_chat_attachment'
              : 'restricted_original_transfer';
        } finally {
          verifiedOriginal.bytes.fill(0);
        }
      }
    } else {
      pdfTransferMode = 'manual_chat_attachment';
    }

    if (pauseReason === null) {
      if (partialFields.saturdayAvailability === undefined) {
        pauseReason = 'missing_ordinary_answer';
        missingQuestionPrompt = SATURDAY_QUESTION;
        pauseMessage =
          'Paused because Tapjob does not have your answer to "Are you available to work Saturdays?" yet.';
      } else if (partialFields.phone === undefined) {
        pauseReason = 'missing_ordinary_answer';
        missingQuestionPrompt = PHONE_QUESTION;
        pauseMessage =
          'Paused because the controlled practice form requires a phone number.';
      } else if (partialFields.workAuthorization === undefined) {
        pauseReason = 'missing_ordinary_answer';
        missingQuestionPrompt = WORK_AUTH_QUESTION;
        pauseMessage =
          'Paused because the controlled practice form requires your work authorization answer.';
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
      pauseMessage,
      missingQuestionPrompt,
    };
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

    if (record.status === 'check_first') {
      const verified = this.records.transitionRecord({
        participantId,
        recordId: record.id,
        expectedRevision: record.revision,
        eventType: 'lead_verified',
        toStatus: 'ready',
        operationKey: deriveChildOperationKey(opKey, 'record_restart_verify'),
        postingVersion: livePosting.postingVersion,
        title: livePosting.title,
        employer: livePosting.employer,
        lastCheckedAt: nowIso,
        occurredAt: nowIso,
        metadata: {
          source: 'controlled_receiver',
          postingRevision: livePosting.postingRevision,
        },
      }).record;

      return this.records.transitionRecord({
        participantId,
        recordId: verified.id,
        expectedRevision: verified.revision,
        eventType: 'attempt_started',
        toStatus: 'filling',
        operationKey: deriveChildOperationKey(opKey, 'record_restart_start_after_check'),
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

    if (
      (activeRow.status === 'awaiting_submission' ||
        activeRow.status === 'paused' ||
        activeRow.status === 'review_ready') &&
      this.isRowExpired(activeRow)
    ) {
      await this.markAttemptExpired(participant.participantId, activeRow);
      activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
      activeRecord = this.records.getRecordById(participant.participantId, activeRow.recordId) ?? activeRecord;
      return { row: activeRow, view: this.buildAttemptView(activeRow, activeRecord, null) };
    }

    let liveEvidence: ReceiverAttemptEvidence | null = null;
    if (activeRow.status === 'review_ready' && activeRow.attemptRef !== null) {
      // Detect any drift in record, profile, saved answers, or receiver evidence live on read!
      const currentProfile = this.profiles.readScopedProfile({
        actor: participant,
        targetParticipantId: participant.participantId,
        purpose: 'form_preparation',
      });
      const profileStillValid =
        currentProfile?.revision === activeRow.pinnedProfileRevision &&
        (activeRow.pinnedResumeId === null ||
          (currentProfile.resume?.id === activeRow.pinnedResumeId &&
            currentProfile.resume.sha256 === activeRow.pinnedResumeSha256));

      const answerPins = buildPinnedAnswerList(activeRow.pinnedAnswerRevisions);
      const answersCheck = this.scopedAnswers.verifyPinnedRevisions(
        { participant, grantedScopes: ['answers:read'] },
        answerPins,
      );

      if (activeRecord.status !== 'ready_for_review' || !profileStillValid || !answersCheck.valid) {
        const reason: FormPauseReason = !answersCheck.valid ? 'answer_changed' : 'profile_stale';
        const message = !answersCheck.valid
          ? 'A saved answer changed or was deleted after verification. Start a fresh attempt.'
          : 'Your profile or résumé changed after verification. Start a fresh attempt.';
        await this.invalidateReviewAndPurge(participant.participantId, activeRow, reason, message);
        activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
        activeRecord =
          this.records.getRecordById(participant.participantId, activeRow.recordId) ?? activeRecord;
      } else if (this.receiver.isConfigured) {
        try {
          const fetched = await this.receiver.getEvidence(activeRow.attemptRef);
          if (
            !fetched.postingStillCurrent ||
            fetched.currentPostingRevision !== activeRow.postingRevision ||
            fetched.currentPostingVersion !== activeRow.postingVersion
          ) {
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
            liveEvidence = fetched;
          }
        } catch (err) {
          if (err instanceof ReceiverClientError && err.receiverCode === 'ATTEMPT_EXPIRED') {
            await this.markAttemptExpired(participant.participantId, activeRow);
            activeRow = this.store.findById(participant.participantId, activeRow.id) ?? activeRow;
            activeRecord =
              this.records.getRecordById(participant.participantId, activeRow.recordId) ??
              activeRecord;
          }
        }
      }
    }

    return {
      row: activeRow,
      view: this.buildAttemptView(activeRow, activeRecord, liveEvidence),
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

    const review: FormReviewEvidence | null =
      row.verifiedAt !== null && row.reviewContentHash !== null
        ? {
            verifiedAt: row.verifiedAt,
            contentHash: row.reviewContentHash,
            postingStillCurrent:
              liveEvidence !== null ? liveEvidence.postingStillCurrent : row.status === 'review_ready' || row.status === 'completed_simulated',
            fieldsMatched: row.fieldsMatched === true,
            mismatchedFields: [...row.mismatchedFields],
            exactPdfBytesMatched: row.pdfBytesMatched === true,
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

    const canResume = row.status === 'paused' && (row.expiresAt === null || !this.isRowExpired(row));
    const canRestart =
      row.status === 'expired' ||
      row.status === 'cancelled' ||
      row.status === 'invalidated' ||
      row.status === 'paused' ||
      row.status === 'review_ready' ||
      row.status === 'awaiting_submission';
    const canCompleteSimulation =
      row.status === 'review_ready' &&
      record.status === 'ready_for_review' &&
      row.reviewContentHash !== null &&
      !this.isRowExpired(row);
    const canCancel =
      row.status === 'preparing' ||
      row.status === 'awaiting_submission' ||
      row.status === 'paused' ||
      row.status === 'review_ready';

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

    for (const row of activeAttempts) {
      const pinned = row.pinnedAnswerRevisions[event.meaningKey];
      if (pinned === undefined) {
        continue;
      }

      this.purgeEphemeralBuffer(row.id);

      if (row.status === 'review_ready' || row.status === 'awaiting_submission') {
        this.store.updateAttempt({
          participantId: event.participantId,
          attemptId: row.id,
          status: 'paused',
          pauseReason: 'answer_changed',
          pauseMessage:
            event.action === 'deleted'
              ? 'A saved answer used by this form was deleted. Start a fresh attempt.'
              : 'A saved answer used by this form was edited. Start a fresh attempt.',
          updatedAt: nowIso,
        });
      }

      if (row.attemptRef !== null && this.receiver.isConfigured) {
        void this.bestEffortCancelReceiverAttempt(row.attemptRef);
      }
    }
  }

  private async markAttemptExpired(
    participantId: ParticipantId,
    row: StoredFormAttemptRow,
  ): Promise<void> {
    this.purgeEphemeralBuffer(row.id);
    if (row.attemptRef !== null) {
      await this.bestEffortCancelReceiverAttempt(row.attemptRef);
    }
    const nowIso = this.nowIso();
    this.store.runInTransaction(() => {
      const currentRecord = this.records.getRecordById(participantId, row.recordId);
      if (currentRecord !== null) {
        if (currentRecord.status === 'filling') {
          this.records.transitionRecord({
            participantId,
            recordId: currentRecord.id,
            expectedRevision: currentRecord.revision,
            eventType: 'attempt_paused',
            toStatus: 'needs_you',
            operationKey: parseOperationKey(`exp_${row.id}`.slice(0, 120)),
            occurredAt: nowIso,
            metadata: {
              attemptId: row.id,
              pauseReason: 'attempt_expired',
              detail: 'Form attempt expired. Start an explicit fresh restart after rechecking.',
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
            operationKey: parseOperationKey(`exp_rev_${row.id}`.slice(0, 120)),
            occurredAt: nowIso,
            metadata: {
              attemptId: row.id,
              reason: 'attempt_expired',
              detail: 'Form review expired. Start an explicit fresh restart after rechecking.',
              whereToContinue: 'here',
            },
          });
        }
      }

      this.store.updateAttempt({
        participantId,
        attemptId: row.id,
        status: 'expired',
        pauseReason: 'attempt_expired',
        pauseMessage: 'Form attempt expired and temporary data was cleared. Start a fresh attempt.',
        updatedAt: nowIso,
      });
    });
  }

  private async invalidateAttemptForPostingChange(
    participantId: ParticipantId,
    row: StoredFormAttemptRow,
    postingState: string,
  ): Promise<void> {
    this.purgeEphemeralBuffer(row.id);
    if (row.attemptRef !== null) {
      await this.bestEffortCancelReceiverAttempt(row.attemptRef);
    }
    const nowIso = this.nowIso();
    const reason: FormPauseReason =
      postingState === 'closed' ? 'posting_closed' : 'posting_changed';
    const message =
      postingState === 'closed'
        ? 'The controlled posting closed on the receiver.'
        : 'The controlled posting changed on the receiver. Recheck before starting a fresh attempt.';

    this.store.runInTransaction(() => {
      const currentRecord = this.records.getRecordById(participantId, row.recordId);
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
          operationKey: parseOperationKey(`inv_post_${row.id}_${String(currentRecord.revision)}`.slice(0, 120)),
          occurredAt: nowIso,
          metadata: {
            attemptId: row.id,
            reason,
            detail: message,
          },
        });
      }

      this.store.updateAttempt({
        participantId,
        attemptId: row.id,
        status: 'invalidated',
        pauseReason: reason,
        pauseMessage: message,
        updatedAt: nowIso,
      });
    });
  }

  private async invalidateReviewAndPurge(
    participantId: ParticipantId,
    row: StoredFormAttemptRow,
    reason: FormPauseReason,
    message: string,
  ): Promise<void> {
    this.purgeEphemeralBuffer(row.id);
    if (row.attemptRef !== null) {
      await this.bestEffortCancelReceiverAttempt(row.attemptRef);
    }
    const nowIso = this.nowIso();
    this.store.runInTransaction(() => {
      const currentRecord = this.records.getRecordById(participantId, row.recordId);
      if (currentRecord?.status === 'ready_for_review') {
        this.records.transitionRecord({
          participantId,
          recordId: currentRecord.id,
          expectedRevision: currentRecord.revision,
          eventType: 'review_invalidated',
          toStatus: 'needs_you',
          operationKey: parseOperationKey(`inv_rev_${row.id}_${String(currentRecord.revision)}`.slice(0, 120)),
          occurredAt: nowIso,
          metadata: {
            attemptId: row.id,
            reason,
            detail: message,
            whereToContinue: 'here',
          },
        });
      }

      this.store.updateAttempt({
        participantId,
        attemptId: row.id,
        status: 'paused',
        pauseReason: reason,
        pauseMessage: message,
        updatedAt: nowIso,
      });
    });
  }

  private pauseAttemptForReason(
    participantId: ParticipantId,
    row: StoredFormAttemptRow,
    reason: FormPauseReason,
    message: string,
  ): void {
    const nowIso = this.nowIso();
    this.store.runInTransaction(() => {
      const currentRecord = this.records.getRecordById(participantId, row.recordId);
      if (currentRecord !== null) {
        if (currentRecord.status === 'filling') {
          this.records.transitionRecord({
            participantId,
            recordId: currentRecord.id,
            expectedRevision: currentRecord.revision,
            eventType: 'attempt_paused',
            toStatus: 'needs_you',
            operationKey: parseOperationKey(`pause_${row.id}_${reason}_${String(currentRecord.revision)}`.slice(0, 120)),
            occurredAt: nowIso,
            metadata: {
              attemptId: row.id,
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
            operationKey: parseOperationKey(`inv_pause_${row.id}_${reason}_${String(currentRecord.revision)}`.slice(0, 120)),
            occurredAt: nowIso,
            metadata: {
              attemptId: row.id,
              reason,
              detail: message,
              whereToContinue: 'here',
            },
          });
        }
      }

      this.store.updateAttempt({
        participantId,
        attemptId: row.id,
        status: 'paused',
        pauseReason: reason,
        pauseMessage: message,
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
