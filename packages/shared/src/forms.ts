import { z } from 'zod';
import { answerMeaningKeySchema } from './answers.js';
import {
  operationKeySchema,
  participantIdSchema,
  postingIdSchema,
  recordIdSchema,
} from './identity.js';
import { snapshotIdSchema } from './openings.js';
import { resumeIdSchema } from './profile.js';
import { canonicalUtcTimestampSchema, recordStatusSchema } from './records.js';

export const FORM_ROUTE_PATHS = {
  review: '/applications/$recordId/review',
} as const;

export const FORM_RECEIVER_MAX_PDF_BYTES = 2 * 1024 * 1024; // 2 MiB exact receiver limit

export const FORM_ORDINARY_FIELD_NAMES = [
  'fullName',
  'email',
  'phone',
  'location',
  'workAuthorization',
  'saturdayAvailability',
] as const;
export type FormOrdinaryFieldName = (typeof FORM_ORDINARY_FIELD_NAMES)[number];
export const formOrdinaryFieldNameSchema = z.enum(FORM_ORDINARY_FIELD_NAMES);

export const FORM_ATTEMPT_LIFECYCLE_STATUSES = [
  'preparing',
  'awaiting_submission',
  'paused',
  'review_ready',
  'completed_simulated',
  'cancelled',
  'superseded',
  'expired',
  'invalidated',
] as const;
export type FormAttemptLifecycleStatus = (typeof FORM_ATTEMPT_LIFECYCLE_STATUSES)[number];
export const formAttemptLifecycleStatusSchema = z.enum(FORM_ATTEMPT_LIFECYCLE_STATUSES);

export const ACTIVE_FORM_ATTEMPT_STATUSES = [
  'preparing',
  'awaiting_submission',
  'paused',
  'review_ready',
] as const satisfies readonly FormAttemptLifecycleStatus[];

export const FORM_PAUSE_REASONS = [
  'missing_ordinary_answer',
  'unexpected_question',
  'unexpected_destination',
  'posting_changed',
  'posting_closed',
  'profile_stale',
  'answer_changed',
  'pdf_unavailable',
  'pdf_transfer_unverified',
  'pdf_limit_exceeded',
  'browser_unavailable',
  'receiver_unavailable',
  'unknown_outcome',
  'unresolved_unknown_outcome',
  'verification_mismatch',
  'forged_receipt',
  'attempt_expired',
] as const;
export type FormPauseReason = (typeof FORM_PAUSE_REASONS)[number];
export const formPauseReasonSchema = z.enum(FORM_PAUSE_REASONS);

/** Pause reasons a web or MCP caller may supply directly (excludes system-only unresolved_unknown_outcome). */
export const CALLER_FORM_PAUSE_REASONS = [
  'missing_ordinary_answer',
  'unexpected_question',
  'unexpected_destination',
  'posting_changed',
  'posting_closed',
  'profile_stale',
  'answer_changed',
  'pdf_unavailable',
  'pdf_transfer_unverified',
  'pdf_limit_exceeded',
  'browser_unavailable',
  'receiver_unavailable',
  'unknown_outcome',
  'verification_mismatch',
  'forged_receipt',
  'attempt_expired',
] as const satisfies readonly FormPauseReason[];
export type CallerFormPauseReason = (typeof CALLER_FORM_PAUSE_REASONS)[number];
export const callerFormPauseReasonSchema = z.enum(CALLER_FORM_PAUSE_REASONS);

export const FORM_PDF_TRANSFER_MODES = [
  'restricted_original_transfer',
  'manual_chat_attachment',
  'unavailable',
] as const;
export type FormPdfTransferMode = (typeof FORM_PDF_TRANSFER_MODES)[number];
export const formPdfTransferModeSchema = z.enum(FORM_PDF_TRANSFER_MODES);

export const FORM_ERROR_CODES = [
  'NOT_FOUND',
  'FORBIDDEN',
  'VALIDATION_ERROR',
  'STALE_REVISION',
  'INVALID_STATE',
  'IDEMPOTENCY_CONFLICT',
  'ACTIVE_ATTEMPT_EXISTS',
  'SNAPSHOT_INVALID',
  'POSTING_CHANGED',
  'POSTING_CLOSED',
  'UNEXPECTED_DESTINATION',
  'PDF_UNAVAILABLE',
  'PDF_LIMIT_EXCEEDED',
  'PDF_VERSION_MISMATCH',
  'RECEIVER_UNAVAILABLE',
  'VERIFICATION_FAILED',
  'FORGED_RECEIPT',
  'ATTEMPT_EXPIRED',
  'ATTEMPT_SUPERSEDED',
  'REVIEW_INVALIDATED',
  'CONTENT_MISMATCH',
  'WEB_APPROVAL_REQUIRED',
] as const;
export type FormErrorCode = (typeof FORM_ERROR_CODES)[number];

const safeIdentifierSchema = z
  .string()
  .trim()
  .min(1, 'Identifier must not be empty')
  .max(128, 'Identifier must be at most 128 characters')
  .regex(/^[A-Za-z0-9._:-]+$/, 'Identifier contains invalid characters');

export const formAttemptIdSchema = safeIdentifierSchema.brand<'FormAttemptId'>();
export type FormAttemptId = z.infer<typeof formAttemptIdSchema>;

export const sha256HexDigestSchema = z
  .string()
  .trim()
  .regex(/^[a-f0-9]{64}$/, 'Expected lowercase 64-character SHA-256 hex digest');

export const formOrdinaryFieldsSchema = z
  .object({
    fullName: z.string().trim().min(1, 'Enter your full name.').max(120),
    email: z.email('Enter a valid email address.').trim().max(160),
    phone: z
      .string()
      .trim()
      .min(7, 'Enter a phone number.')
      .max(32)
      .regex(/^[0-9()+.\-\s]+$/, 'Enter a valid phone number.'),
    location: z.string().trim().min(1, 'Enter your city and state.').max(120),
    workAuthorization: z
      .string()
      .trim()
      .min(1, 'Answer the work authorization question.')
      .max(120),
    saturdayAvailability: z
      .string()
      .trim()
      .min(1, 'Answer the Saturday availability question.')
      .max(120),
  })
  .strict();
export type FormOrdinaryFields = z.infer<typeof formOrdinaryFieldsSchema>;

export const formPdfPlanSchema = z.object({
  mode: formPdfTransferModeSchema,
  hasSavedResume: z.boolean(),
  resumeId: resumeIdSchema.nullable(),
  filename: z.string().trim().min(1).max(255).nullable(),
  byteSize: z.number().int().positive().nullable(),
  sha256: sha256HexDigestSchema.nullable(),
  withinReceiverLimit: z.boolean(),
  maxReceiverPdfBytes: z.literal(FORM_RECEIVER_MAX_PDF_BYTES),
  manualAttachmentInstructions: z.string().trim().min(1).max(600).nullable(),
});
export type FormPdfPlan = z.infer<typeof formPdfPlanSchema>;

export const formReviewFileSummarySchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(120),
  filenameMatch: z.boolean(),
  receivedSha256: sha256HexDigestSchema,
  expectedSha256: sha256HexDigestSchema,
  receivedByteLength: z.number().int().positive(),
  expectedByteLength: z.number().int().positive(),
  exactBytesMatch: z.boolean(),
});
export type FormReviewFileSummary = z.infer<typeof formReviewFileSummarySchema>;

export const formReviewEvidenceSchema = z.object({
  verifiedAt: canonicalUtcTimestampSchema,
  contentHash: sha256HexDigestSchema,
  postingStillCurrent: z.boolean(),
  fieldsMatched: z.boolean(),
  mismatchedFields: z.array(formOrdinaryFieldNameSchema),
  exactPdfBytesMatched: z.boolean(),
  filenameMatched: z.boolean(),
  receivedFields: formOrdinaryFieldsSchema.nullable(),
  oneOffFieldNames: z.array(formOrdinaryFieldNameSchema),
  fileSummary: formReviewFileSummarySchema.nullable(),
  pinnedProfileRevision: z.number().int().positive(),
  pinnedResumeId: resumeIdSchema.nullable(),
  pinnedResumeSha256: sha256HexDigestSchema.nullable(),
  pinnedAnswerRevisions: z.partialRecord(answerMeaningKeySchema, z.number().int().positive()),
});
export type FormReviewEvidence = z.infer<typeof formReviewEvidenceSchema>;

export const formAttemptViewSchema = z.object({
  attemptId: formAttemptIdSchema,
  participantId: participantIdSchema,
  recordId: recordIdSchema,
  recordRevision: z.number().int().positive(),
  recordStatus: recordStatusSchema,
  snapshotId: snapshotIdSchema,
  snapshotVersion: z.number().int().positive(),
  postingId: postingIdSchema,
  postingVersion: z.string().trim().min(1).max(128),
  postingRevision: z.number().int().positive(),
  title: z.string().trim().min(1).max(240),
  employer: z.string().trim().min(1).max(240),
  destinationUrl: z.string().trim().min(1).max(2048),
  formUrl: z.string().trim().min(1).max(2048).nullable(),
  status: formAttemptLifecycleStatusSchema,
  attemptRef: safeIdentifierSchema.nullable(),
  receiptId: safeIdentifierSchema.nullable(),
  expiresAt: canonicalUtcTimestampSchema.nullable(),
  pauseReason: formPauseReasonSchema.nullable(),
  pauseMessage: z.string().trim().min(1).max(600).nullable(),
  missingQuestionPrompt: z.string().trim().min(1).max(280).nullable(),
  copyablePrompt: z.string().trim().min(1).max(1200),
  pdfPlan: formPdfPlanSchema,
  review: formReviewEvidenceSchema.nullable(),
  supersedesAttemptId: formAttemptIdSchema.nullable(),
  canResume: z.boolean(),
  canRestart: z.boolean(),
  canCompleteSimulation: z.boolean(),
  canCancel: z.boolean(),
  simulatedOnly: z.literal(true),
  outboundDeliverySent: z.literal(false),
  createdAt: canonicalUtcTimestampSchema,
  updatedAt: canonicalUtcTimestampSchema,
  completedAt: canonicalUtcTimestampSchema.nullable(),
});
export type FormAttemptView = z.infer<typeof formAttemptViewSchema>;

export const recordFormStatusResponseSchema = z.object({
  recordId: recordIdSchema,
  recordRevision: z.number().int().positive(),
  recordStatus: recordStatusSchema,
  title: z.string().trim().min(1).max(240),
  employer: z.string().trim().min(1).max(240),
  postingId: postingIdSchema,
  postingVersion: z.string().trim().min(1).max(128),
  isSimulated: z.boolean(),
  attempt: formAttemptViewSchema.nullable(),
  previousAttemptCount: z.number().int().nonnegative(),
  fetchedAt: canonicalUtcTimestampSchema,
});
export type RecordFormStatusResponse = z.infer<typeof recordFormStatusResponseSchema>;

export const startFormAttemptInputSchema = z
  .object({
    snapshotId: snapshotIdSchema,
    snapshotVersion: z.number().int().positive(),
    operationKey: operationKeySchema,
    expectedDestinationUrl: z.string().trim().min(1).max(2048).optional(),
    fullName: z.string().trim().min(1).max(120).optional(),
    phone: z
      .string()
      .trim()
      .min(7)
      .max(32)
      .regex(/^[0-9()+.\-\s]+$/)
      .optional(),
    workAuthorization: z.string().trim().min(1).max(120).optional(),
    saturdayAvailability: z.string().trim().min(1).max(120).optional(),
    saveSaturdayAvailability: z.boolean().optional(),
    allowManualPdfFallback: z.boolean().optional(),
  })
  .strict();
export type StartFormAttemptInput = z.input<typeof startFormAttemptInputSchema>;
export type NormalizedStartFormAttemptInput = z.output<typeof startFormAttemptInputSchema>;

export const pauseFormAttemptInputSchema = z
  .object({
    reason: callerFormPauseReasonSchema,
    message: z.string().trim().min(1).max(500).optional(),
    operationKey: operationKeySchema,
    questionPrompt: z.string().trim().min(1).max(280).optional(),
  })
  .strict();
export type PauseFormAttemptInput = z.input<typeof pauseFormAttemptInputSchema>;

export const resumeFormAttemptInputSchema = z
  .object({
    expectedRecordRevision: z.number().int().positive(),
    operationKey: operationKeySchema,
    answerText: z.string().trim().min(1).max(500).optional(),
    saveAnswer: z.boolean().optional(),
    expectedAnswerRevision: z.number().int().nonnegative().optional(),
  })
  .strict();
export type ResumeFormAttemptInput = z.input<typeof resumeFormAttemptInputSchema>;

export const verifyFormReceiptInputSchema = z
  .object({
    attemptRef: safeIdentifierSchema,
    receiptId: safeIdentifierSchema,
    operationKey: operationKeySchema,
  })
  .strict();
export type VerifyFormReceiptInput = z.input<typeof verifyFormReceiptInputSchema>;

export const completeSimulationInputSchema = z
  .object({
    expectedRecordRevision: z.number().int().positive(),
    contentHash: sha256HexDigestSchema,
    operationKey: operationKeySchema,
  })
  .strict();
export type CompleteSimulationInput = z.input<typeof completeSimulationInputSchema>;

export const restartFormAttemptInputSchema = z
  .object({
    expectedRecordRevision: z.number().int().positive(),
    operationKey: operationKeySchema,
    snapshotId: snapshotIdSchema.optional(),
    snapshotVersion: z.number().int().positive().optional(),
    expectedDestinationUrl: z.string().trim().min(1).max(2048).optional(),
    fullName: z.string().trim().min(1).max(120).optional(),
    phone: z
      .string()
      .trim()
      .min(7)
      .max(32)
      .regex(/^[0-9()+.\-\s]+$/)
      .optional(),
    workAuthorization: z.string().trim().min(1).max(120).optional(),
    saturdayAvailability: z.string().trim().min(1).max(120).optional(),
    saveSaturdayAvailability: z.boolean().optional(),
    allowManualPdfFallback: z.boolean().optional(),
  })
  .strict();
export type RestartFormAttemptInput = z.input<typeof restartFormAttemptInputSchema>;

export const cancelFormAttemptInputSchema = z
  .object({
    expectedRecordRevision: z.number().int().positive(),
    operationKey: operationKeySchema,
  })
  .strict();
export type CancelFormAttemptInput = z.input<typeof cancelFormAttemptInputSchema>;

export const formAttemptMutationResponseSchema = z.object({
  attempt: formAttemptViewSchema,
  replayed: z.boolean(),
});
export type FormAttemptMutationResponse = z.infer<typeof formAttemptMutationResponseSchema>;

export const formsApiErrorPayloadSchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
});
export type FormsApiErrorPayload = z.infer<typeof formsApiErrorPayloadSchema>;

export function parseFormAttemptId(value: unknown): FormAttemptId {
  return formAttemptIdSchema.parse(value);
}

export function buildFormHandoffPrompt(params: {
  readonly title: string;
  readonly employer: string;
  readonly recordId: string;
  readonly attemptId: string;
  readonly attemptRef: string | null;
  readonly formUrl: string | null;
  readonly pdfMode: FormPdfTransferMode;
  readonly resumeFilename: string | null;
  readonly pauseReason: FormPauseReason | null;
  readonly missingQuestionPrompt: string | null;
}): string {
  if (params.pauseReason === 'missing_ordinary_answer' && params.missingQuestionPrompt !== null) {
    return `Resume my Tapjob practice form for ${params.title} at ${params.employer} (attempt ${params.attemptId}) after I answer: "${params.missingQuestionPrompt}"`;
  }
  if (params.pauseReason === 'pdf_unavailable' || params.pauseReason === 'pdf_transfer_unverified') {
    const fileNote = params.resumeFilename ?? 'my original synthetic PDF resume';
    return `Continue my Tapjob practice form for ${params.title} at ${params.employer} (attempt ${params.attemptId}). I am attaching ${fileNote} directly in this chat. Do not submit or complete simulation from chat.`;
  }
  if (params.pauseReason === 'unresolved_unknown_outcome') {
    return `My Tapjob practice form for ${params.title} at ${params.employer} (record ${params.recordId}) has an unresolved simulation outcome after a controlled receiver reset. Do not start a duplicate submission.`;
  }
  if (params.pauseReason === 'unknown_outcome') {
    return `Check the latest status of my Tapjob practice form for ${params.title} at ${params.employer} (record ${params.recordId}) before taking any retry action.`;
  }
  const pdfNote =
    params.pdfMode === 'manual_chat_attachment'
      ? ` Ask me to attach ${params.resumeFilename ?? 'my original synthetic PDF fixture'} directly in chat.`
      : '';
  const refNote = params.attemptRef !== null ? ` using single-use ref ${params.attemptRef}` : '';
  return `Fill the controlled Tapjob practice form for ${params.title} at ${params.employer} (attempt ${params.attemptId}${refNote}).${pdfNote} Stop and verify the receipt in Tapjob — never submit or complete simulation without my approval in Tapjob.`;
}
