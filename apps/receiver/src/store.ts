import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  DEFAULT_ATTEMPT_TTL_MS,
  MAX_PDF_BYTES,
  ORDINARY_FIELD_NAMES,
  ReceiverError,
  createAttemptInputSchema,
  ordinaryFieldsSchema,
  updatePostingStateInputSchema,
  verifyReceiptInputSchema,
  type AttemptEvidence,
  type AttemptHandle,
  type AttemptLifecycleResult,
  type AttemptStatus,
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

export interface ReceiverStoreOptions {
  readonly now?: () => number;
}

export function constantTimeEquals(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a, 'utf8').digest();
  const hashB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(hashA, hashB);
}

function compareOrdinaryFields(
  received: OrdinaryFields,
  expected: OrdinaryFields | undefined,
): FieldComparisonResult {
  if (expected === undefined) {
    return {
      evaluated: false,
      matched: true,
      mismatchedFields: [],
    };
  }
  const mismatchedFields: OrdinaryFieldName[] = [];
  for (const key of ORDINARY_FIELD_NAMES) {
    if (received[key] !== expected[key]) {
      mismatchedFields.push(key);
    }
  }
  return {
    evaluated: true,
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
  private readonly postings = new Map<string, ControlledPosting>();
  private readonly attempts = new Map<string, AttemptRecord>();
  private versionCounter = 1;

  public constructor(options?: ReceiverStoreOptions) {
    this.nowFn = options?.now ?? (() => Date.now());
    const baseline = createBaselinePosting(this.nowIso());
    this.postings.set(baseline.postingId, baseline);
  }

  private nowMs(): number {
    return this.nowFn();
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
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
    return Array.from(this.postings.values(), (posting) => ({
      ...posting,
      facts: { ...posting.facts },
      allowedFields: [...posting.allowedFields],
    }));
  }

  public getPosting(postingId: string): ControlledPosting | undefined {
    const posting = this.postings.get(postingId);
    if (posting === undefined) {
      return undefined;
    }
    return {
      ...posting,
      facts: { ...posting.facts },
      allowedFields: [...posting.allowedFields],
    };
  }

  public updatePostingState(postingId: string, rawInput: unknown): ControlledPosting {
    const existing = this.postings.get(postingId);
    if (existing === undefined) {
      throw new ReceiverError('NOT_FOUND', 404, `Unknown controlled posting: ${postingId}`);
    }

    const parsed = updatePostingStateInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ReceiverError(
        'VALIDATION_ERROR',
        400,
        'Invalid posting state update',
        parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      );
    }

    const input: UpdatePostingStateInput = parsed.data;
    if (input.resetToBaseline) {
      const baseline = createBaselinePosting(this.nowIso());
      if (baseline.postingId === postingId) {
        this.versionCounter = 1;
        this.postings.set(postingId, baseline);
        return this.getPosting(postingId) ?? baseline;
      }
    }

    this.versionCounter += 1;
    const nextVersion = input.postingVersion ?? `v${String(this.versionCounter)}`;
    const updated: ControlledPosting = {
      ...existing,
      state: input.state,
      postingVersion: nextVersion,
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
    this.postings.set(postingId, updated);
    return this.getPosting(postingId) ?? updated;
  }

  public createAttempt(rawInput: unknown): AttemptHandle {
    this.purgeExpired();

    const parsed = createAttemptInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ReceiverError(
        'VALIDATION_ERROR',
        400,
        'Invalid attempt creation payload',
        parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      );
    }

    const input: CreateAttemptInput = parsed.data;
    const posting = this.postings.get(input.postingId);
    if (posting === undefined) {
      throw new ReceiverError('NOT_FOUND', 404, `Unknown controlled posting: ${input.postingId}`);
    }

    if (posting.state === 'closed') {
      throw new ReceiverError(
        'POSTING_CLOSED',
        409,
        `Controlled posting ${posting.postingId} is closed.`,
      );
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

    if (input.supersedesAttemptRef !== undefined) {
      const prior = this.attempts.get(input.supersedesAttemptRef);
      if (prior !== undefined) {
        this.purgeAttemptPayload(prior);
        if (prior.status === 'pending' || prior.status === 'submitted') {
          prior.status = 'superseded';
        }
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
      postingVersion: posting.postingVersion,
      createdAtMs: nowMs,
      expiresAtMs,
      expectedPdfSha256,
      expectedPdfByteLength,
      expectedPdfFilename,
      expectedFields: input.expectedFields,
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
      postingVersion: posting.postingVersion,
      formPath: `${posting.formPath}?attempt=${encodeURIComponent(attemptRef)}`,
      expiresAt: new Date(expiresAtMs).toISOString(),
      expectedPdfSha256,
      expectedPdfByteLength,
      syntheticOnly: true,
    };
  }

  public inspectAttemptForForm(
    postingId: string,
    attemptRef: string | undefined,
  ):
    | { readonly ok: true; readonly attemptRef: string; readonly expiresAt: string }
    | { readonly ok: false; readonly statusCode: number; readonly code: string; readonly message: string } {
    this.purgeExpired();

    const posting = this.postings.get(postingId);
    if (posting === undefined) {
      return {
        ok: false,
        statusCode: 404,
        code: 'NOT_FOUND',
        message: 'This fictional job opening does not exist.',
      };
    }

    if (posting.state === 'closed') {
      return {
        ok: false,
        statusCode: 409,
        code: 'POSTING_CLOSED',
        message: 'This fictional job opening is closed and no longer accepts practice forms.',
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

    if (attempt.postingVersion !== posting.postingVersion || posting.state === 'changed') {
      return {
        ok: false,
        statusCode: 409,
        code: 'POSTING_CHANGED',
        message: 'This opening changed after the attempt started. Recheck the opening before retrying.',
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
    readonly code: string;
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

  private assertActiveForEvidence(attempt: AttemptRecord): void {
    this.expireIfNeeded(attempt);
    if (attempt.status === 'pending') {
      throw new ReceiverError(
        'ATTEMPT_NOT_SUBMITTED',
        409,
        'No form submission has been received for this attempt yet.',
      );
    }
    if (attempt.status === 'expired') {
      throw new ReceiverError(
        'ATTEMPT_EXPIRED',
        410,
        'Attempt expired; received fields and upload were discarded.',
      );
    }
    if (attempt.status === 'superseded') {
      throw new ReceiverError(
        'ATTEMPT_SUPERSEDED',
        410,
        'Attempt was superseded; received fields and upload were discarded.',
      );
    }
    if (attempt.status === 'cancelled') {
      throw new ReceiverError(
        'ATTEMPT_CANCELLED',
        410,
        'Attempt was cancelled; received fields and upload were discarded.',
      );
    }
    if (attempt.status === 'completed') {
      throw new ReceiverError(
        'ATTEMPT_COMPLETED',
        410,
        'Attempt was completed; received fields and upload were discarded.',
      );
    }
  }

  public submitForm(input: SubmitFormInput): SubmitFormResult {
    this.purgeExpired();

    const posting = this.postings.get(input.postingId);
    if (posting === undefined) {
      throw new ReceiverError('NOT_FOUND', 404, `Unknown controlled posting: ${input.postingId}`);
    }

    if (posting.state === 'closed') {
      throw new ReceiverError(
        'POSTING_CLOSED',
        409,
        'This fictional job opening is closed and cannot accept submissions.',
      );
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
      throw new ReceiverError(
        inactive.code as ReceiverError['code'],
        inactive.statusCode,
        inactive.message,
      );
    }

    if (attempt.postingVersion !== posting.postingVersion) {
      throw new ReceiverError(
        'POSTING_CHANGED',
        409,
        'This opening changed after the attempt started. Start a fresh attempt after rechecking.',
      );
    }

    const parsedFields = ordinaryFieldsSchema.safeParse(input.fields);
    if (!parsedFields.success) {
      throw new ReceiverError(
        'VALIDATION_ERROR',
        400,
        'Fix the highlighted fields before submitting.',
        parsedFields.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      );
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

    // Store an owned in-memory copy so we can explicitly zero it on discard
    const ownedBytes = Buffer.from(input.file.bytes);
    const receivedSha256 = sha256Hex(ownedBytes);

    const receipt: SubmissionReceipt = {
      receiptId: `rcpt_${randomBytes(24).toString('base64url')}`,
      attemptRef: attempt.attemptRef,
      postingId: posting.postingId,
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
      posting: this.getPosting(posting.postingId) ?? posting,
    };
  }

  public getEvidence(attemptRef: string): AttemptEvidence {
    this.purgeExpired();

    const attempt = this.attempts.get(attemptRef);
    if (attempt === undefined) {
      throw new ReceiverError('ATTEMPT_NOT_FOUND', 404, 'Attempt reference was not found.');
    }

    this.assertActiveForEvidence(attempt);

    if (
      attempt.receipt === undefined ||
      attempt.receivedFields === undefined ||
      attempt.fileMetadata === undefined
    ) {
      throw new ReceiverError(
        'ATTEMPT_NOT_SUBMITTED',
        409,
        'Attempt has no retained evidence for review.',
      );
    }

    const posting = this.postings.get(attempt.postingId);
    if (posting === undefined) {
      throw new ReceiverError('NOT_FOUND', 404, `Unknown controlled posting: ${attempt.postingId}`);
    }

    const fieldComparison = compareOrdinaryFields(attempt.receivedFields, attempt.expectedFields);
    const fileEvidence = compareFileEvidence(
      attempt.fileMetadata,
      attempt.expectedPdfSha256,
      attempt.expectedPdfByteLength,
      attempt.expectedPdfFilename,
    );

    const failureReasons: ReviewFailureReason[] = [];
    if (posting.state === 'closed') {
      failureReasons.push('POSTING_CLOSED');
    }
    const postingStillCurrent =
      posting.state !== 'closed' && posting.postingVersion === attempt.postingVersion;
    if (!postingStillCurrent && posting.state !== 'closed') {
      failureReasons.push('POSTING_CHANGED');
    }
    if (!fieldComparison.matched) {
      failureReasons.push('FIELDS_MISMATCH');
    }
    if (!fileEvidence.exactBytesMatch) {
      failureReasons.push('PDF_BYTES_MISMATCH');
    }

    return {
      attemptRef: attempt.attemptRef,
      status: 'submitted',
      postingId: attempt.postingId,
      attemptPostingVersion: attempt.postingVersion,
      currentPostingVersion: posting.postingVersion,
      postingState: posting.state,
      postingStillCurrent,
      expiresAt: new Date(attempt.expiresAtMs).toISOString(),
      receipt: attempt.receipt,
      receivedFields: { ...attempt.receivedFields },
      fieldComparison,
      fileEvidence,
      validForReview: failureReasons.length === 0,
      failureReasons,
      outboundDeliverySent: false,
    };
  }

  public verifyReceipt(attemptRef: string, rawInput: unknown): VerifyReceiptResult {
    this.purgeExpired();

    const parsed = verifyReceiptInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new ReceiverError(
        'VALIDATION_ERROR',
        400,
        'Invalid receipt verification payload',
        parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      );
    }

    const input: VerifyReceiptInput = parsed.data;
    const attempt = this.attempts.get(attemptRef);
    if (attempt === undefined) {
      throw new ReceiverError('ATTEMPT_NOT_FOUND', 404, 'Attempt reference was not found.');
    }

    this.assertActiveForEvidence(attempt);

    if (
      attempt.receipt === undefined ||
      attempt.receivedFields === undefined ||
      attempt.fileMetadata === undefined
    ) {
      throw new ReceiverError('ATTEMPT_NOT_SUBMITTED', 409, 'Attempt has not been submitted.');
    }

    if (!constantTimeEquals(attempt.receipt.receiptId, input.receiptId)) {
      throw new ReceiverError(
        'RECEIPT_MISMATCH',
        409,
        'Receipt does not belong to this attempt reference.',
      );
    }

    const posting = this.postings.get(attempt.postingId);
    if (posting === undefined) {
      throw new ReceiverError('NOT_FOUND', 404, `Unknown controlled posting: ${attempt.postingId}`);
    }

    const expectedFields = input.expectedFields ?? attempt.expectedFields;
    const expectedSha256 = input.expectedPdfSha256 ?? attempt.expectedPdfSha256;
    const expectedByteLength = input.expectedPdfByteLength ?? attempt.expectedPdfByteLength;

    const fieldComparison = compareOrdinaryFields(attempt.receivedFields, expectedFields);
    const fileEvidence = compareFileEvidence(
      attempt.fileMetadata,
      expectedSha256,
      expectedByteLength,
      attempt.expectedPdfFilename,
    );

    const failureReasons: ReviewFailureReason[] = [];
    if (posting.state === 'closed') {
      failureReasons.push('POSTING_CLOSED');
    }
    const postingStillCurrent =
      posting.state !== 'closed' && posting.postingVersion === attempt.postingVersion;
    if (!postingStillCurrent && posting.state !== 'closed') {
      failureReasons.push('POSTING_CHANGED');
    }
    if (!fieldComparison.matched) {
      failureReasons.push('FIELDS_MISMATCH');
    }
    if (!fileEvidence.exactBytesMatch) {
      failureReasons.push('PDF_BYTES_MISMATCH');
    }

    return {
      attemptRef: attempt.attemptRef,
      receiptId: attempt.receipt.receiptId,
      verified: failureReasons.length === 0,
      postingStillCurrent,
      fieldComparison,
      fileEvidence,
      failureReasons,
      outboundDeliverySent: false,
    };
  }

  public completeAttempt(attemptRef: string): AttemptLifecycleResult {
    this.purgeExpired();

    const attempt = this.attempts.get(attemptRef);
    if (attempt === undefined) {
      throw new ReceiverError('ATTEMPT_NOT_FOUND', 404, 'Attempt reference was not found.');
    }

    this.assertActiveForEvidence(attempt);
    this.purgeAttemptPayload(attempt);
    attempt.status = 'completed';

    return {
      attemptRef: attempt.attemptRef,
      status: 'completed',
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
    this.purgeAttemptPayload(attempt);
    if (attempt.status === 'pending' || attempt.status === 'submitted') {
      attempt.status = 'cancelled';
    } else if (attempt.status === 'expired') {
      throw new ReceiverError(
        'ATTEMPT_EXPIRED',
        410,
        'Attempt already expired and its data was discarded.',
      );
    }

    return {
      attemptRef: attempt.attemptRef,
      status: 'cancelled',
      purged: true,
      outboundDeliverySent: false,
    };
  }

  public supersedeAttempt(attemptRef: string): AttemptLifecycleResult {
    this.purgeExpired();

    const attempt = this.attempts.get(attemptRef);
    if (attempt === undefined) {
      throw new ReceiverError('ATTEMPT_NOT_FOUND', 404, 'Attempt reference was not found.');
    }

    this.expireIfNeeded(attempt);
    this.purgeAttemptPayload(attempt);
    if (attempt.status === 'pending' || attempt.status === 'submitted') {
      attempt.status = 'superseded';
    }

    return {
      attemptRef: attempt.attemptRef,
      status: 'superseded',
      purged: true,
      outboundDeliverySent: false,
    };
  }
}
