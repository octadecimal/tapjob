import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  DEFAULT_ATTEMPT_TTL_MS,
  MAX_PDF_BYTES,
  ORDINARY_FIELD_NAMES,
  ReceiverError,
  completeAttemptInputSchema,
  createAttemptInputSchema,
  ordinaryFieldsSchema,
  updatePostingStateInputSchema,
  verifyReceiptInputSchema,
  type AttemptEvidence,
  type AttemptHandle,
  type AttemptLifecycleResult,
  type AttemptStatus,
  type CompleteAttemptResult,
  type ControlledPosting,
  type CreateAttemptInput,
  type FieldComparisonResult,
  type FileEvidence,
  type OrdinaryFieldName,
  type OrdinaryFields,
  type ReviewFailureReason,
  type SubmissionReceipt,
  type UpdatePostingStateInput,
  type VerifyReceiptInput,
  type VerifyReceiptResult,
} from './contracts.js';
import {
  SYNTHETIC_RESUME_BYTE_LENGTH,
  SYNTHETIC_RESUME_FILENAME,
  SYNTHETIC_RESUME_SHA256,
  createBaselinePosting,
  isValidPdfBuffer,
  sha256Hex,
} from './fixture.js';

export interface UploadedPdfInput {
  readonly filename: string;
  readonly contentType: string;
  readonly bytes: Buffer;
}

export interface SubmitFormInput {
  readonly postingId: string;
  readonly attemptRef: string;
  readonly fields: unknown;
  readonly file: UploadedPdfInput | undefined;
}

export interface SubmitFormResult {
  readonly receipt: SubmissionReceipt;
  readonly posting: ControlledPosting;
}

interface StoredFileMetadata {
  readonly filename: string;
  readonly contentType: string;
  readonly sha256: string;
  readonly byteLength: number;
}

interface AttemptRecord {
  readonly attemptRef: string;
  readonly postingId: string;
  readonly postingRevision: number;
  readonly postingVersion: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly expectedPdfSha256: string;
  readonly expectedPdfByteLength: number;
  readonly expectedPdfFilename?: string;
  expectedFields: OrdinaryFields | undefined;
  status: AttemptStatus;
  receipt: SubmissionReceipt | undefined;
  receivedFields: OrdinaryFields | undefined;
  fileMetadata: StoredFileMetadata | undefined;
  uploadBytes: Buffer | undefined;
}

interface PostingStateEntry {
  posting: ControlledPosting;
  revisionCounter: number;
  readonly usedVersions: Set<string>;
}

export interface ReceiverStoreOptions {
  readonly now?: () => number;
}

type PostingCurrencyEvaluation =
  | { readonly current: true }
  | {
      readonly current: false;
      readonly reason: 'POSTING_CLOSED' | 'POSTING_CHANGED';
      readonly message: string;
    };

export function constantTimeEquals(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a, 'utf8').digest();
  const hashB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(hashA, hashB);
}

/**
 * Single posting-currency rule shared across attempt issue, form availability,
 * form submission, evidence retrieval, receipt verification, and completion.
 */
function evaluatePostingCurrency(
  posting: ControlledPosting,
  bound?: { readonly postingRevision: number; readonly postingVersion: string },
): PostingCurrencyEvaluation {
  if (posting.state === 'closed') {
    return {
      current: false,
      reason: 'POSTING_CLOSED',
      message: 'This fictional job opening is closed and no longer accepts practice forms.',
    };
  }
  if (posting.state === 'changed') {
    return {
      current: false,
      reason: 'POSTING_CHANGED',
      message:
        'This fictional job opening changed and must be rechecked before starting or continuing.',
    };
  }
  if (
    bound !== undefined &&
    (bound.postingRevision !== posting.postingRevision ||
      bound.postingVersion !== posting.postingVersion)
  ) {
    return {
      current: false,
      reason: 'POSTING_CHANGED',
      message:
        'This opening changed after the attempt started. Start a fresh attempt after rechecking.',
    };
  }
  return { current: true };
}

function compareOrdinaryFields(
  received: OrdinaryFields,
  expected: OrdinaryFields,
): FieldComparisonResult {
  const mismatchedFields: OrdinaryFieldName[] = [];
  for (const key of ORDINARY_FIELD_NAMES) {
    if (received[key] !== expected[key]) {
      mismatchedFields.push(key);
    }
  }
  return {
    evaluated: true,
    comparisonMode: 'exact_trimmed_string',
    matched: mismatchedFields.length === 0,
    mismatchedFields,
  };
}

function compareFileEvidence(
  fileMetadata: StoredFileMetadata,
  expectedSha256: string,
  expectedByteLength: number,
  expectedFilename?: string,
): FileEvidence {
  const exactBytesMatch =
    fileMetadata.byteLength === expectedByteLength &&
    constantTimeEquals(fileMetadata.sha256, expectedSha256);
  const filenameMatch =
    expectedFilename !== undefined ? fileMetadata.filename === expectedFilename : true;

  return {
    filename: fileMetadata.filename,
    contentType: fileMetadata.contentType,
    filenameMatch,
    receivedSha256: fileMetadata.sha256,
    expectedSha256,
    receivedByteLength: fileMetadata.byteLength,
    expectedByteLength,
    exactBytesMatch,
  };
}

export class ReceiverStore {
  private readonly nowFn: () => number;
  private readonly postings = new Map<string, PostingStateEntry>();
  private readonly attempts = new Map<string, AttemptRecord>();

  public constructor(options?: ReceiverStoreOptions) {
    this.nowFn = options?.now ?? (() => Date.now());
    const baseline = createBaselinePosting(this.nowIso(), 1);
    this.postings.set(baseline.postingId, {
      posting: baseline,
      revisionCounter: 1,
      usedVersions: new Set<string>([baseline.postingVersion]),
    });
  }

  private nowMs(): number {
    return this.nowFn();
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  private clonePosting(posting: ControlledPosting): ControlledPosting {
    return {
      ...posting,
      facts: { ...posting.facts },
      allowedFields: [...posting.allowedFields],
    };
  }

  private purgeAttemptPayload(attempt: AttemptRecord): void {
    if (attempt.uploadBytes !== undefined) {
      attempt.uploadBytes.fill(0);
      attempt.uploadBytes = undefined;
    }
    attempt.receivedFields = undefined;
    attempt.fileMetadata = undefined;
    attempt.expectedFields = undefined;
  }

  private expireIfNeeded(attempt: AttemptRecord): void {
    if (
      (attempt.status === 'pending' || attempt.status === 'submitted') &&
      this.nowMs() >= attempt.expiresAtMs
    ) {
      this.purgeAttemptPayload(attempt);
      attempt.status = 'expired';
    }
  }

  public purgeExpired(): number {
    let purgedCount = 0;
    for (const attempt of this.attempts.values()) {
      const before = attempt.status;
      this.expireIfNeeded(attempt);
      if (before !== attempt.status && attempt.status === 'expired') {
        purgedCount += 1;
      }
    }
    return purgedCount;
  }

  public disposeAll(): void {
    for (const attempt of this.attempts.values()) {
      this.purgeAttemptPayload(attempt);
    }
    this.attempts.clear();
  }

  public hasRetainedPayload(attemptRef: string): boolean {
    const attempt = this.attempts.get(attemptRef);
    if (attempt === undefined) {
      return false;
    }
    this.expireIfNeeded(attempt);
    return (
      attempt.receivedFields !== undefined ||
      attempt.uploadBytes !== undefined ||
      attempt.fileMetadata !== undefined
    );
  }

  public listPostings(): readonly ControlledPosting[] {
    return Array.from(this.postings.values(), (entry) => this.clonePosting(entry.posting));
  }

  public getPosting(postingId: string): ControlledPosting | undefined {
    const entry = this.postings.get(postingId);
    if (entry === undefined) {
      return undefined;
    }
    return this.clonePosting(entry.posting);
  }

  private allocateFreshVersion(entry: PostingStateEntry, requested?: string): {
    readonly nextRevision: number;
    readonly nextVersion: string;
  } {
    const nextRevision = entry.revisionCounter + 1;
    if (requested !== undefined) {
      if (entry.usedVersions.has(requested)) {
        throw new ReceiverError(
          'POSTING_VERSION_CONFLICT',
          409,
          `Posting version ${requested} was already used and cannot be reused.`,
        );
      }
      return { nextRevision, nextVersion: requested };
    }

    let candidateNum = nextRevision;
    let candidate = `v${String(candidateNum)}`;
    while (entry.usedVersions.has(candidate)) {
      candidateNum += 1;
      candidate = `v${String(candidateNum)}`;
    }
    return { nextRevision, nextVersion: candidate };
  }

  public updatePostingState(postingId: string, rawInput: unknown): ControlledPosting {
    const entry = this.postings.get(postingId);
    if (entry === undefined) {
      throw new ReceiverError('NOT_FOUND', 404, `Unknown controlled posting: ${postingId}`);
    }

    const parsed = updatePostingStateInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ReceiverError('VALIDATION_ERROR', 400, 'Invalid posting state update.', {
        details: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      });
    }

    const input: UpdatePostingStateInput = parsed.data;
    const { nextRevision, nextVersion } = this.allocateFreshVersion(entry, input.postingVersion);

    let updated: ControlledPosting;
    if (input.resetToBaseline) {
      const baseline = createBaselinePosting(this.nowIso(), nextRevision, nextVersion);
      updated = {
        ...baseline,
        postingId: entry.posting.postingId,
        formPath: entry.posting.formPath,
        state: input.state,
        title: input.title ?? baseline.title,
        employer: input.employer ?? baseline.employer,
        location: input.location ?? baseline.location,
        paySummary: input.paySummary ?? baseline.paySummary,
        description: input.description ?? baseline.description,
        facts: {
          hourlyPayMin: input.facts?.hourlyPayMin ?? baseline.facts.hourlyPayMin,
          hourlyPayMax: input.facts?.hourlyPayMax ?? baseline.facts.hourlyPayMax,
          workplaceType: input.facts?.workplaceType ?? baseline.facts.workplaceType,
          schedule: input.facts?.schedule ?? baseline.facts.schedule,
          overnightShifts: input.facts?.overnightShifts ?? baseline.facts.overnightShifts,
          sundayShifts: input.facts?.sundayShifts ?? baseline.facts.sundayShifts,
          relocationRequired: input.facts?.relocationRequired ?? baseline.facts.relocationRequired,
        },
      };
    } else {
      const existing = entry.posting;
      updated = {
        ...existing,
        postingRevision: nextRevision,
        postingVersion: nextVersion,
        state: input.state,
        title: input.title ?? existing.title,
        employer: input.employer ?? existing.employer,
        location: input.location ?? existing.location,
        paySummary: input.paySummary ?? existing.paySummary,
        description: input.description ?? existing.description,
        facts: {
          hourlyPayMin: input.facts?.hourlyPayMin ?? existing.facts.hourlyPayMin,
          hourlyPayMax: input.facts?.hourlyPayMax ?? existing.facts.hourlyPayMax,
          workplaceType: input.facts?.workplaceType ?? existing.facts.workplaceType,
          schedule: input.facts?.schedule ?? existing.facts.schedule,
          overnightShifts: input.facts?.overnightShifts ?? existing.facts.overnightShifts,
          sundayShifts: input.facts?.sundayShifts ?? existing.facts.sundayShifts,
          relocationRequired: input.facts?.relocationRequired ?? existing.facts.relocationRequired,
        },
        updatedAt: this.nowIso(),
      };
    }

    entry.revisionCounter = nextRevision;
    entry.usedVersions.add(nextVersion);
    entry.posting = updated;
    return this.clonePosting(updated);
  }

  public createAttempt(rawInput: unknown): AttemptHandle {
    this.purgeExpired();

    const parsed = createAttemptInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ReceiverError('VALIDATION_ERROR', 400, 'Invalid attempt creation payload.', {
        details: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      });
    }

    const input: CreateAttemptInput = parsed.data;
    const entry = this.postings.get(input.postingId);
    if (entry === undefined) {
      throw new ReceiverError('NOT_FOUND', 404, `Unknown controlled posting: ${input.postingId}`);
    }

    const posting = entry.posting;
    const currency = evaluatePostingCurrency(posting);
    if (!currency.current) {
      throw new ReceiverError(currency.reason, 409, currency.message);
    }

    if (
      input.expectedPostingVersion !== undefined &&
      input.expectedPostingVersion !== posting.postingVersion
    ) {
      throw new ReceiverError(
        'POSTING_VERSION_MISMATCH',
        409,
        `Posting version mismatch: expected ${input.expectedPostingVersion}, current is ${posting.postingVersion}.`,
      );
    }

    let replacedAttemptRef: string | undefined;
    let replacedAttemptPriorStatus: AttemptStatus | undefined;

    if (input.supersedesAttemptRef !== undefined) {
      const prior = this.attempts.get(input.supersedesAttemptRef);
      if (prior === undefined) {
        throw new ReceiverError(
          'ATTEMPT_NOT_FOUND',
          404,
          'Replacement attempt reference was not found.',
        );
      }
      if (prior.postingId !== posting.postingId) {
        throw new ReceiverError(
          'ATTEMPT_WRONG_POSTING',
          409,
          'Replacement attempt reference belongs to a different posting.',
        );
      }
      this.expireIfNeeded(prior);
      if (prior.status === 'completed') {
        throw new ReceiverError(
          'ATTEMPT_COMPLETED',
          410,
          'Completed attempt cannot be superseded or restarted.',
        );
      }
      if (prior.status === 'superseded') {
        throw new ReceiverError(
          'ATTEMPT_SUPERSEDED',
          410,
          'Attempt reference was already superseded.',
        );
      }

      replacedAttemptRef = prior.attemptRef;
      replacedAttemptPriorStatus = prior.status;
      this.purgeAttemptPayload(prior);
      // Pending/submitted prior attempts transition to superseded; expired/cancelled attempts
      // keep their truthful terminal status while permitting an explicit fresh restart.
      if (prior.status === 'pending' || prior.status === 'submitted') {
        prior.status = 'superseded';
      }
    }

    const nowMs = this.nowMs();
    const ttlMs = input.ttlMs ?? DEFAULT_ATTEMPT_TTL_MS;
    const expiresAtMs = nowMs + ttlMs;
    const attemptRef = `att_${randomBytes(24).toString('base64url')}`;
    const expectedPdfSha256 = input.expectedPdfSha256 ?? SYNTHETIC_RESUME_SHA256;
    const expectedPdfByteLength = input.expectedPdfByteLength ?? SYNTHETIC_RESUME_BYTE_LENGTH;
    const expectedPdfFilename = input.expectedPdfFilename ?? SYNTHETIC_RESUME_FILENAME;

    const record: AttemptRecord = {
      attemptRef,
      postingId: posting.postingId,
      postingRevision: posting.postingRevision,
      postingVersion: posting.postingVersion,
      createdAtMs: nowMs,
      expiresAtMs,
      expectedPdfSha256,
      expectedPdfByteLength,
      expectedPdfFilename,
      expectedFields: { ...input.expectedFields },
      status: 'pending',
      receipt: undefined,
      receivedFields: undefined,
      fileMetadata: undefined,
      uploadBytes: undefined,
    };

    this.attempts.set(attemptRef, record);

    return {
      attemptRef,
      postingId: posting.postingId,
      postingRevision: posting.postingRevision,
      postingVersion: posting.postingVersion,
      formPath: `${posting.formPath}?attempt=${encodeURIComponent(attemptRef)}`,
      expiresAt: new Date(expiresAtMs).toISOString(),
      expectedPdfSha256,
      expectedPdfByteLength,
      syntheticOnly: true,
      ...(replacedAttemptRef !== undefined ? { replacedAttemptRef } : {}),
      ...(replacedAttemptPriorStatus !== undefined ? { replacedAttemptPriorStatus } : {}),
    };
  }

  public inspectAttemptForForm(
    postingId: string,
    attemptRef: string | undefined,
  ):
    | { readonly ok: true; readonly attemptRef: string; readonly expiresAt: string }
    | { readonly ok: false; readonly statusCode: number; readonly code: string; readonly message: string } {
    this.purgeExpired();

    const entry = this.postings.get(postingId);
    if (entry === undefined) {
      return {
        ok: false,
        statusCode: 404,
        code: 'NOT_FOUND',
        message: 'This fictional job opening does not exist.',
      };
    }

    const posting = entry.posting;
    const postingCurrency = evaluatePostingCurrency(posting);
    if (!postingCurrency.current) {
      return {
        ok: false,
        statusCode: 409,
        code: postingCurrency.reason,
        message: postingCurrency.message,
      };
    }

    if (attemptRef === undefined || attemptRef.trim().length === 0) {
      return {
        ok: false,
        statusCode: 400,
        code: 'ATTEMPT_NOT_FOUND',
        message:
          'A single-use attempt reference issued by Tapjob is required before submitting this practice form.',
      };
    }

    const attempt = this.attempts.get(attemptRef.trim());
    if (attempt === undefined) {
      return {
        ok: false,
        statusCode: 404,
        code: 'ATTEMPT_NOT_FOUND',
        message: 'Attempt reference was not recognized.',
      };
    }

    this.expireIfNeeded(attempt);

    if (attempt.postingId !== postingId) {
      return {
        ok: false,
        statusCode: 409,
        code: 'ATTEMPT_WRONG_POSTING',
        message: 'Attempt reference belongs to a different opening.',
      };
    }

    if (attempt.status !== 'pending') {
      return this.inactiveStatusResponse(attempt.status);
    }

    const boundCurrency = evaluatePostingCurrency(posting, attempt);
    if (!boundCurrency.current) {
      return {
        ok: false,
        statusCode: 409,
        code: boundCurrency.reason,
        message: boundCurrency.message,
      };
    }

    return {
      ok: true,
      attemptRef: attempt.attemptRef,
      expiresAt: new Date(attempt.expiresAtMs).toISOString(),
    };
  }

  private inactiveStatusResponse(status: Exclude<AttemptStatus, 'pending'>): {
    readonly ok: false;
    readonly statusCode: number;
    readonly code: ReceiverError['code'];
    readonly message: string;
  } {
    switch (status) {
      case 'submitted':
        return {
          ok: false,
          statusCode: 409,
          code: 'ATTEMPT_ALREADY_USED',
          message: 'This single-use attempt reference was already submitted.',
        };
      case 'expired':
        return {
          ok: false,
          statusCode: 410,
          code: 'ATTEMPT_EXPIRED',
          message: 'This attempt reference expired and any held data was discarded.',
        };
      case 'superseded':
        return {
          ok: false,
          statusCode: 410,
          code: 'ATTEMPT_SUPERSEDED',
          message: 'This attempt reference was superseded by a newer attempt.',
        };
      case 'cancelled':
        return {
          ok: false,
          statusCode: 410,
          code: 'ATTEMPT_CANCELLED',
          message: 'This attempt reference was cancelled and its data was discarded.',
        };
      case 'completed':
        return {
          ok: false,
          statusCode: 410,
          code: 'ATTEMPT_COMPLETED',
          message: 'This attempt was already completed and its held data was discarded.',
        };
    }
  }

  private assertActiveSubmittedForEvidence(attempt: AttemptRecord): {
    readonly receipt: SubmissionReceipt;
    readonly receivedFields: OrdinaryFields;
    readonly expectedFields: OrdinaryFields;
    readonly fileMetadata: StoredFileMetadata;
  } {
    this.expireIfNeeded(attempt);
    if (attempt.status === 'pending') {
      throw new ReceiverError(
        'ATTEMPT_NOT_SUBMITTED',
        409,
        'No form submission has been received for this attempt yet.',
      );
    }
    if (attempt.status !== 'submitted') {
      const inactive = this.inactiveStatusResponse(attempt.status);
      throw new ReceiverError(inactive.code, inactive.statusCode, inactive.message);
    }
    if (
      attempt.receipt === undefined ||
      attempt.receivedFields === undefined ||
      attempt.expectedFields === undefined ||
      attempt.fileMetadata === undefined
    ) {
      throw new ReceiverError(
        'ATTEMPT_NOT_SUBMITTED',
        409,
        'Attempt has no retained evidence for review.',
      );
    }

    return {
      receipt: attempt.receipt,
      receivedFields: attempt.receivedFields,
      expectedFields: attempt.expectedFields,
      fileMetadata: attempt.fileMetadata,
    };
  }

  public submitForm(input: SubmitFormInput): SubmitFormResult {
    this.purgeExpired();

    const entry = this.postings.get(input.postingId);
    if (entry === undefined) {
      throw new ReceiverError('NOT_FOUND', 404, `Unknown controlled posting: ${input.postingId}`);
    }

    const posting = entry.posting;
    const postingCurrency = evaluatePostingCurrency(posting);
    if (!postingCurrency.current) {
      throw new ReceiverError(postingCurrency.reason, 409, postingCurrency.message);
    }

    const attempt = this.attempts.get(input.attemptRef);
    if (attempt === undefined) {
      throw new ReceiverError('ATTEMPT_NOT_FOUND', 404, 'Attempt reference was not recognized.');
    }

    this.expireIfNeeded(attempt);

    if (attempt.postingId !== posting.postingId) {
      throw new ReceiverError(
        'ATTEMPT_WRONG_POSTING',
        409,
        'Attempt reference does not match this job opening.',
      );
    }

    if (attempt.status !== 'pending') {
      const inactive = this.inactiveStatusResponse(attempt.status);
      throw new ReceiverError(inactive.code, inactive.statusCode, inactive.message);
    }

    const boundCurrency = evaluatePostingCurrency(posting, attempt);
    if (!boundCurrency.current) {
      throw new ReceiverError(boundCurrency.reason, 409, boundCurrency.message);
    }

    const parsedFields = ordinaryFieldsSchema.safeParse(input.fields);
    if (!parsedFields.success) {
      throw new ReceiverError('VALIDATION_ERROR', 400, 'Fix the highlighted fields before submitting.', {
        details: parsedFields.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      });
    }

    if (input.file === undefined || input.file.bytes.byteLength === 0) {
      throw new ReceiverError('MISSING_FILE', 400, 'Attach the synthetic PDF resume file.');
    }

    if (input.file.bytes.byteLength > MAX_PDF_BYTES) {
      throw new ReceiverError(
        'FILE_TOO_LARGE',
        413,
        `PDF upload exceeds the ${String(MAX_PDF_BYTES)} byte limit.`,
      );
    }

    if (!isValidPdfBuffer(input.file.bytes)) {
      throw new ReceiverError(
        'INVALID_PDF',
        400,
        'Uploaded file must be a valid synthetic PDF document.',
      );
    }

    // Store an owned in-memory copy so parser buffers can be zeroed immediately and
    // retained bytes are independently wiped on completion, cancellation, supersession, or expiry.
    const ownedBytes = Buffer.from(input.file.bytes);
    const receivedSha256 = sha256Hex(ownedBytes);

    const receipt: SubmissionReceipt = {
      receiptId: `rcpt_${randomBytes(24).toString('base64url')}`,
      attemptRef: attempt.attemptRef,
      postingId: posting.postingId,
      postingRevision: posting.postingRevision,
      postingVersion: posting.postingVersion,
      receivedAt: this.nowIso(),
      simulatedOnly: true,
      outboundDeliverySent: false,
    };

    attempt.status = 'submitted';
    attempt.receipt = receipt;
    attempt.receivedFields = { ...parsedFields.data };
    attempt.fileMetadata = {
      filename: input.file.filename,
      contentType: input.file.contentType,
      sha256: receivedSha256,
      byteLength: ownedBytes.byteLength,
    };
    attempt.uploadBytes = ownedBytes;

    return {
      receipt,
      posting: this.clonePosting(posting),
    };
  }

  private evaluateSubmittedAttempt(attempt: AttemptRecord): {
    readonly posting: ControlledPosting;
    readonly receipt: SubmissionReceipt;
    readonly receivedFields: OrdinaryFields;
    readonly fieldComparison: FieldComparisonResult;
    readonly fileEvidence: FileEvidence;
    readonly postingCurrency: PostingCurrencyEvaluation;
    readonly failureReasons: readonly ReviewFailureReason[];
  } {
    const active = this.assertActiveSubmittedForEvidence(attempt);
    const entry = this.postings.get(attempt.postingId);
    if (entry === undefined) {
      throw new ReceiverError('NOT_FOUND', 404, `Unknown controlled posting: ${attempt.postingId}`);
    }

    const posting = entry.posting;
    const postingCurrency = evaluatePostingCurrency(posting, attempt);
    const fieldComparison = compareOrdinaryFields(active.receivedFields, active.expectedFields);
    const fileEvidence = compareFileEvidence(
      active.fileMetadata,
      attempt.expectedPdfSha256,
      attempt.expectedPdfByteLength,
      attempt.expectedPdfFilename,
    );

    const failureReasons: ReviewFailureReason[] = [];
    if (!postingCurrency.current) {
      failureReasons.push(postingCurrency.reason);
    }
    if (!fieldComparison.matched) {
      failureReasons.push('FIELDS_MISMATCH');
    }
    if (!fileEvidence.exactBytesMatch) {
      failureReasons.push('PDF_BYTES_MISMATCH');
    }

    return {
      posting,
      receipt: active.receipt,
      receivedFields: active.receivedFields,
      fieldComparison,
      fileEvidence,
      postingCurrency,
      failureReasons,
    };
  }

  public getEvidence(attemptRef: string): AttemptEvidence {
    this.purgeExpired();

    const attempt = this.attempts.get(attemptRef);
    if (attempt === undefined) {
      throw new ReceiverError('ATTEMPT_NOT_FOUND', 404, 'Attempt reference was not found.');
    }

    const evaluation = this.evaluateSubmittedAttempt(attempt);

    return {
      attemptRef: attempt.attemptRef,
      status: 'submitted',
      postingId: attempt.postingId,
      attemptPostingRevision: attempt.postingRevision,
      currentPostingRevision: evaluation.posting.postingRevision,
      attemptPostingVersion: attempt.postingVersion,
      currentPostingVersion: evaluation.posting.postingVersion,
      postingState: evaluation.posting.state,
      postingStillCurrent: evaluation.postingCurrency.current,
      expiresAt: new Date(attempt.expiresAtMs).toISOString(),
      receipt: evaluation.receipt,
      receivedFields: { ...evaluation.receivedFields },
      fieldComparison: evaluation.fieldComparison,
      fileEvidence: evaluation.fileEvidence,
      validForReview: evaluation.failureReasons.length === 0,
      failureReasons: evaluation.failureReasons,
      outboundDeliverySent: false,
    };
  }

  public verifyReceipt(attemptRef: string, rawInput: unknown): VerifyReceiptResult {
    this.purgeExpired();

    const parsed = verifyReceiptInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ReceiverError('VALIDATION_ERROR', 400, 'Invalid receipt verification payload.', {
        details: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      });
    }

    const input: VerifyReceiptInput = parsed.data;
    const attempt = this.attempts.get(attemptRef);
    if (attempt === undefined) {
      throw new ReceiverError('ATTEMPT_NOT_FOUND', 404, 'Attempt reference was not found.');
    }

    const evaluation = this.evaluateSubmittedAttempt(attempt);

    if (!constantTimeEquals(evaluation.receipt.receiptId, input.receiptId)) {
      throw new ReceiverError(
        'RECEIPT_MISMATCH',
        409,
        'Receipt does not belong to this attempt reference.',
        { failureReasons: ['RECEIPT_MISMATCH'] },
      );
    }

    return {
      attemptRef: attempt.attemptRef,
      receiptId: evaluation.receipt.receiptId,
      verified: evaluation.failureReasons.length === 0,
      postingStillCurrent: evaluation.postingCurrency.current,
      fieldComparison: evaluation.fieldComparison,
      fileEvidence: evaluation.fileEvidence,
      failureReasons: evaluation.failureReasons,
      outboundDeliverySent: false,
    };
  }

  public completeAttempt(attemptRef: string, rawInput: unknown): CompleteAttemptResult {
    this.purgeExpired();

    const parsed = completeAttemptInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ReceiverError('VALIDATION_ERROR', 400, 'Completion requires the bound receiptId.', {
        details: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      });
    }

    const attempt = this.attempts.get(attemptRef);
    if (attempt === undefined) {
      throw new ReceiverError('ATTEMPT_NOT_FOUND', 404, 'Attempt reference was not found.');
    }

    const evaluation = this.evaluateSubmittedAttempt(attempt);

    if (!constantTimeEquals(evaluation.receipt.receiptId, parsed.data.receiptId)) {
      throw new ReceiverError(
        'RECEIPT_MISMATCH',
        409,
        'Receipt does not belong to this attempt reference.',
        { failureReasons: ['RECEIPT_MISMATCH'] },
      );
    }

    if (!evaluation.postingCurrency.current) {
      throw new ReceiverError(
        evaluation.postingCurrency.reason,
        409,
        evaluation.postingCurrency.message,
        { failureReasons: evaluation.failureReasons },
      );
    }

    if (evaluation.failureReasons.length > 0) {
      throw new ReceiverError(
        'REVIEW_VERIFICATION_FAILED',
        409,
        'Cannot complete simulation because received fields or PDF bytes did not match bound expectations.',
        { failureReasons: evaluation.failureReasons },
      );
    }

    this.purgeAttemptPayload(attempt);
    attempt.status = 'completed';

    return {
      attemptRef: attempt.attemptRef,
      receiptId: evaluation.receipt.receiptId,
      status: 'completed',
      simulatedOnly: true,
      purged: true,
      outboundDeliverySent: false,
    };
  }

  public cancelAttempt(attemptRef: string): AttemptLifecycleResult {
    this.purgeExpired();

    const attempt = this.attempts.get(attemptRef);
    if (attempt === undefined) {
      throw new ReceiverError('ATTEMPT_NOT_FOUND', 404, 'Attempt reference was not found.');
    }

    this.expireIfNeeded(attempt);

    if (attempt.status === 'cancelled') {
      this.purgeAttemptPayload(attempt);
      return {
        attemptRef: attempt.attemptRef,
        status: 'cancelled',
        replayed: true,
        purged: true,
        outboundDeliverySent: false,
      };
    }

    if (attempt.status === 'pending' || attempt.status === 'submitted') {
      this.purgeAttemptPayload(attempt);
      attempt.status = 'cancelled';
      return {
        attemptRef: attempt.attemptRef,
        status: 'cancelled',
        replayed: false,
        purged: true,
        outboundDeliverySent: false,
      };
    }

    const inactive = this.inactiveStatusResponse(attempt.status);
    throw new ReceiverError(inactive.code, inactive.statusCode, inactive.message);
  }

  public supersedeAttempt(attemptRef: string): AttemptLifecycleResult {
    this.purgeExpired();

    const attempt = this.attempts.get(attemptRef);
    if (attempt === undefined) {
      throw new ReceiverError('ATTEMPT_NOT_FOUND', 404, 'Attempt reference was not found.');
    }

    this.expireIfNeeded(attempt);

    if (attempt.status === 'superseded') {
      this.purgeAttemptPayload(attempt);
      return {
        attemptRef: attempt.attemptRef,
        status: 'superseded',
        replayed: true,
        purged: true,
        outboundDeliverySent: false,
      };
    }

    if (attempt.status === 'pending' || attempt.status === 'submitted') {
      this.purgeAttemptPayload(attempt);
      attempt.status = 'superseded';
      return {
        attemptRef: attempt.attemptRef,
        status: 'superseded',
        replayed: false,
        purged: true,
        outboundDeliverySent: false,
      };
    }

    const inactive = this.inactiveStatusResponse(attempt.status);
    throw new ReceiverError(inactive.code, inactive.statusCode, inactive.message);
  }
}
