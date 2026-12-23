import {
  formOrdinaryFieldNameSchema,
  formOrdinaryFieldsSchema,
  sha256HexDigestSchema,
  type FormErrorCode,
  type FormOrdinaryFields,
} from '@tapjob/shared';
import { z } from 'zod';

export const FORMS_RECEIVER_CLIENT = Symbol('FORMS_RECEIVER_CLIENT');
export const FORMS_CLOCK = Symbol('FORMS_CLOCK');
export const FORMS_MODULE_OPTIONS = Symbol('FORMS_MODULE_OPTIONS');

export class FormAttemptError extends Error {
  public readonly code: FormErrorCode;
  public readonly httpStatus: number;
  public readonly details?: Record<string, unknown>;

  public constructor(
    code: FormErrorCode,
    httpStatus: number,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'FormAttemptError';
    this.code = code;
    this.httpStatus = httpStatus;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export interface FormsClockPort {
  now(): Date;
}

export class SystemFormsClock implements FormsClockPort {
  public now(): Date {
    return new Date();
  }
}

export const receiverPostingStateSchema = z.enum(['open', 'closed', 'changed']);
export type ReceiverPostingState = z.infer<typeof receiverPostingStateSchema>;

export const receiverPostingFactsSchema = z.object({
  hourlyPayMin: z.number().nonnegative(),
  hourlyPayMax: z.number().nonnegative(),
  workplaceType: z.enum(['in_person', 'hybrid', 'remote']),
  schedule: z.string().trim().min(1).max(80),
  overnightShifts: z.boolean(),
  sundayShifts: z.boolean(),
  relocationRequired: z.boolean(),
});

export const receiverControlledPostingSchema = z.object({
  postingId: z.string().trim().min(1).max(128),
  postingRevision: z.number().int().positive(),
  postingVersion: z.string().trim().min(1).max(128),
  state: receiverPostingStateSchema,
  title: z.string().trim().min(1).max(160),
  employer: z.string().trim().min(1).max(160),
  location: z.string().trim().min(1).max(160),
  paySummary: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(2000),
  facts: receiverPostingFactsSchema,
  updatedAt: z.iso.datetime(),
  syntheticOnly: z.literal(true),
  formPath: z.string().min(1),
  allowedFields: z.array(formOrdinaryFieldNameSchema),
});
export type ReceiverControlledPosting = z.infer<typeof receiverControlledPostingSchema>;

export const receiverAttemptHandleSchema = z.object({
  attemptRef: z.string().trim().min(1).max(128),
  postingId: z.string().trim().min(1).max(128),
  postingRevision: z.number().int().positive(),
  postingVersion: z.string().trim().min(1).max(128),
  formPath: z.string().min(1),
  expiresAt: z.iso.datetime(),
  expectedPdfSha256: sha256HexDigestSchema,
  expectedPdfByteLength: z.number().int().positive(),
  syntheticOnly: z.literal(true),
  replacedAttemptRef: z.string().trim().min(1).max(128).optional(),
  replacedAttemptPriorStatus: z.string().trim().min(1).max(64).optional(),
});
export type ReceiverAttemptHandle = z.infer<typeof receiverAttemptHandleSchema>;

export const receiverSubmissionReceiptSchema = z.object({
  receiptId: z.string().trim().min(1).max(128),
  attemptRef: z.string().trim().min(1).max(128),
  postingId: z.string().trim().min(1).max(128),
  postingRevision: z.number().int().positive(),
  postingVersion: z.string().trim().min(1).max(128),
  receivedAt: z.iso.datetime(),
  simulatedOnly: z.literal(true),
  outboundDeliverySent: z.literal(false),
});
export type ReceiverSubmissionReceipt = z.infer<typeof receiverSubmissionReceiptSchema>;

export const receiverFieldComparisonSchema = z.object({
  evaluated: z.literal(true),
  comparisonMode: z.literal('exact_trimmed_string'),
  matched: z.boolean(),
  mismatchedFields: z.array(formOrdinaryFieldNameSchema),
});

export const receiverFileEvidenceSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(120),
  filenameMatch: z.boolean(),
  receivedSha256: sha256HexDigestSchema,
  expectedSha256: sha256HexDigestSchema,
  receivedByteLength: z.number().int().positive(),
  expectedByteLength: z.number().int().positive(),
  exactBytesMatch: z.boolean(),
});

export const receiverReviewFailureReasonSchema = z.enum([
  'POSTING_CLOSED',
  'POSTING_CHANGED',
  'FIELDS_MISMATCH',
  'PDF_BYTES_MISMATCH',
  'RECEIPT_MISMATCH',
]);
export type ReceiverReviewFailureReason = z.infer<typeof receiverReviewFailureReasonSchema>;

export const receiverAttemptEvidenceSchema = z.object({
  attemptRef: z.string().trim().min(1).max(128),
  status: z.literal('submitted'),
  postingId: z.string().trim().min(1).max(128),
  attemptPostingRevision: z.number().int().positive(),
  currentPostingRevision: z.number().int().positive(),
  attemptPostingVersion: z.string().trim().min(1).max(128),
  currentPostingVersion: z.string().trim().min(1).max(128),
  postingState: receiverPostingStateSchema,
  postingStillCurrent: z.boolean(),
  expiresAt: z.iso.datetime(),
  receipt: receiverSubmissionReceiptSchema,
  receivedFields: formOrdinaryFieldsSchema,
  fieldComparison: receiverFieldComparisonSchema,
  fileEvidence: receiverFileEvidenceSchema,
  validForReview: z.boolean(),
  failureReasons: z.array(receiverReviewFailureReasonSchema),
  outboundDeliverySent: z.literal(false),
});
export type ReceiverAttemptEvidence = z.infer<typeof receiverAttemptEvidenceSchema>;

export const receiverVerifyReceiptResultSchema = z.object({
  attemptRef: z.string().trim().min(1).max(128),
  receiptId: z.string().trim().min(1).max(128),
  verified: z.boolean(),
  postingStillCurrent: z.boolean(),
  fieldComparison: receiverFieldComparisonSchema,
  fileEvidence: receiverFileEvidenceSchema,
  failureReasons: z.array(receiverReviewFailureReasonSchema),
  outboundDeliverySent: z.literal(false),
});
export type ReceiverVerifyReceiptResult = z.infer<typeof receiverVerifyReceiptResultSchema>;

export const receiverCompleteAttemptResultSchema = z.object({
  attemptRef: z.string().trim().min(1).max(128),
  receiptId: z.string().trim().min(1).max(128),
  status: z.literal('completed'),
  simulatedOnly: z.literal(true),
  purged: z.literal(true),
  outboundDeliverySent: z.literal(false),
});
export type ReceiverCompleteAttemptResult = z.infer<typeof receiverCompleteAttemptResultSchema>;

export const receiverAttemptLifecycleResultSchema = z.object({
  attemptRef: z.string().trim().min(1).max(128),
  status: z.enum(['cancelled', 'superseded']),
  replayed: z.boolean(),
  purged: z.literal(true),
  outboundDeliverySent: z.literal(false),
});
export type ReceiverAttemptLifecycleResult = z.infer<typeof receiverAttemptLifecycleResultSchema>;

export interface ReceiverCreateAttemptInput {
  readonly postingId: string;
  readonly expectedPostingVersion?: string;
  readonly ttlMs?: number;
  readonly expectedFields: FormOrdinaryFields;
  readonly expectedPdfSha256?: string;
  readonly expectedPdfByteLength?: number;
  readonly expectedPdfFilename?: string;
  readonly supersedesAttemptRef?: string;
}

export class ReceiverClientError extends Error {
  public readonly receiverCode: string;
  public readonly statusCode: number;
  public readonly isTransportFailure: boolean;
  public readonly failureReasons?: readonly ReceiverReviewFailureReason[];

  public constructor(
    receiverCode: string,
    statusCode: number,
    message: string,
    options?: {
      readonly isTransportFailure?: boolean;
      readonly failureReasons?: readonly ReceiverReviewFailureReason[];
    },
  ) {
    super(message);
    this.name = 'ReceiverClientError';
    this.receiverCode = receiverCode;
    this.statusCode = statusCode;
    this.isTransportFailure = options?.isTransportFailure === true;
    if (options?.failureReasons !== undefined) {
      this.failureReasons = options.failureReasons;
    }
  }
}

export interface ControlledReceiverPort {
  readonly isConfigured: boolean;
  getPublicOrigin(): string;
  getPosting(postingId: string): Promise<ReceiverControlledPosting | null>;
  createAttempt(input: ReceiverCreateAttemptInput): Promise<ReceiverAttemptHandle>;
  getEvidence(attemptRef: string): Promise<ReceiverAttemptEvidence>;
  verifyReceipt(attemptRef: string, receiptId: string): Promise<ReceiverVerifyReceiptResult>;
  completeAttempt(attemptRef: string, receiptId: string): Promise<ReceiverCompleteAttemptResult>;
  cancelAttempt(attemptRef: string): Promise<ReceiverAttemptLifecycleResult>;
  supersedeAttempt(attemptRef: string): Promise<ReceiverAttemptLifecycleResult>;
}

export interface HttpReceiverConfig {
  readonly publicUrl: string;
  readonly channelUrl: string;
  readonly channelToken: string;
  readonly timeoutMs?: number;
}

export interface FormsModuleOptions {
  readonly receiver?: HttpReceiverConfig;
  readonly receiverClient?: ControlledReceiverPort;
  readonly clock?: FormsClockPort;
  readonly defaultAttemptTtlMs?: number;
}
