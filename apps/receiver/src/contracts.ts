import { z } from 'zod';

export const POSTING_STATES = ['open', 'closed', 'changed'] as const;
export type PostingState = (typeof POSTING_STATES)[number];
export const postingStateSchema = z.enum(POSTING_STATES);

export const WORKPLACE_TYPES = ['in_person', 'hybrid', 'remote'] as const;
export type WorkplaceType = (typeof WORKPLACE_TYPES)[number];
export const workplaceTypeSchema = z.enum(WORKPLACE_TYPES);

export const ORDINARY_FIELD_NAMES = [
  'fullName',
  'email',
  'phone',
  'location',
  'workAuthorization',
  'saturdayAvailability',
] as const;

export type OrdinaryFieldName = (typeof ORDINARY_FIELD_NAMES)[number];

export const ATTEMPT_STATUSES = [
  'pending',
  'submitted',
  'completed',
  'cancelled',
  'superseded',
  'expired',
] as const;

export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];
export const attemptStatusSchema = z.enum(ATTEMPT_STATUSES);

export const MAX_PDF_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_MULTIPART_BYTES = MAX_PDF_BYTES + 256 * 1024;
export const DEFAULT_ATTEMPT_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const MIN_ATTEMPT_TTL_MS = 1_000;
export const MAX_ATTEMPT_TTL_MS = 30 * 60 * 1000; // 30 minutes

const identifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

export const sha256HexSchema = z
  .string()
  .trim()
  .regex(/^[a-f0-9]{64}$/, 'Expected lowercase 64-character SHA-256 hex digest');

export const ordinaryFieldsSchema = z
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

export type OrdinaryFields = z.infer<typeof ordinaryFieldsSchema>;

export const postingFactsSchema = z.object({
  hourlyPayMin: z.number().nonnegative(),
  hourlyPayMax: z.number().nonnegative(),
  workplaceType: workplaceTypeSchema,
  schedule: z.string().trim().min(1).max(80),
  overnightShifts: z.boolean(),
  sundayShifts: z.boolean(),
  relocationRequired: z.boolean(),
});

export type PostingFacts = z.infer<typeof postingFactsSchema>;

export const controlledPostingSchema = z.object({
  postingId: identifierSchema,
  postingVersion: identifierSchema,
  state: postingStateSchema,
  title: z.string().trim().min(1).max(160),
  employer: z.string().trim().min(1).max(160),
  location: z.string().trim().min(1).max(160),
  paySummary: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(2000),
  facts: postingFactsSchema,
  updatedAt: z.iso.datetime(),
  syntheticOnly: z.literal(true),
  formPath: z.string().min(1),
  allowedFields: z.array(z.enum(ORDINARY_FIELD_NAMES)),
});

export type ControlledPosting = z.infer<typeof controlledPostingSchema>;

export const updatePostingStateInputSchema = z
  .object({
    state: postingStateSchema,
    postingVersion: identifierSchema.optional(),
    title: z.string().trim().min(1).max(160).optional(),
    employer: z.string().trim().min(1).max(160).optional(),
    location: z.string().trim().min(1).max(160).optional(),
    paySummary: z.string().trim().min(1).max(160).optional(),
    description: z.string().trim().min(1).max(2000).optional(),
    facts: postingFactsSchema.partial().optional(),
    resetToBaseline: z.boolean().optional(),
  })
  .strict();

export type UpdatePostingStateInput = z.infer<typeof updatePostingStateInputSchema>;

export const createAttemptInputSchema = z
  .object({
    postingId: identifierSchema,
    expectedPostingVersion: identifierSchema.optional(),
    ttlMs: z.number().int().min(MIN_ATTEMPT_TTL_MS).max(MAX_ATTEMPT_TTL_MS).optional(),
    expectedFields: ordinaryFieldsSchema.optional(),
    expectedPdfSha256: sha256HexSchema.optional(),
    expectedPdfByteLength: z.number().int().positive().max(MAX_PDF_BYTES).optional(),
    expectedPdfFilename: z.string().trim().min(1).max(180).optional(),
    supersedesAttemptRef: identifierSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasHash = data.expectedPdfSha256 !== undefined;
    const hasLen = data.expectedPdfByteLength !== undefined;
    if (hasHash !== hasLen) {
      ctx.addIssue({
        code: 'custom',
        path: ['expectedPdfSha256'],
        message: 'expectedPdfSha256 and expectedPdfByteLength must be provided together',
      });
    }
  });

export type CreateAttemptInput = z.infer<typeof createAttemptInputSchema>;

export interface AttemptHandle {
  readonly attemptRef: string;
  readonly postingId: string;
  readonly postingVersion: string;
  readonly formPath: string;
  readonly expiresAt: string;
  readonly expectedPdfSha256: string;
  readonly expectedPdfByteLength: number;
  readonly syntheticOnly: true;
}

export interface SubmissionReceipt {
  readonly receiptId: string;
  readonly attemptRef: string;
  readonly postingId: string;
  readonly postingVersion: string;
  readonly receivedAt: string;
  readonly simulatedOnly: true;
  readonly outboundDeliverySent: false;
}

export interface FieldComparisonResult {
  readonly evaluated: boolean;
  readonly matched: boolean;
  readonly mismatchedFields: readonly OrdinaryFieldName[];
}

export interface FileEvidence {
  readonly filename: string;
  readonly contentType: string;
  readonly filenameMatch: boolean;
  readonly receivedSha256: string;
  readonly expectedSha256: string;
  readonly receivedByteLength: number;
  readonly expectedByteLength: number;
  readonly exactBytesMatch: boolean;
}

export type ReviewFailureReason =
  | 'POSTING_CLOSED'
  | 'POSTING_CHANGED'
  | 'FIELDS_MISMATCH'
  | 'PDF_BYTES_MISMATCH'
  | 'RECEIPT_MISMATCH';

export interface AttemptEvidence {
  readonly attemptRef: string;
  readonly status: 'submitted';
  readonly postingId: string;
  readonly attemptPostingVersion: string;
  readonly currentPostingVersion: string;
  readonly postingState: PostingState;
  readonly postingStillCurrent: boolean;
  readonly expiresAt: string;
  readonly receipt: SubmissionReceipt;
  readonly receivedFields: OrdinaryFields;
  readonly fieldComparison: FieldComparisonResult;
  readonly fileEvidence: FileEvidence;
  readonly validForReview: boolean;
  readonly failureReasons: readonly ReviewFailureReason[];
  readonly outboundDeliverySent: false;
}

export const verifyReceiptInputSchema = z
  .object({
    receiptId: identifierSchema,
    expectedFields: ordinaryFieldsSchema.optional(),
    expectedPdfSha256: sha256HexSchema.optional(),
    expectedPdfByteLength: z.number().int().positive().max(MAX_PDF_BYTES).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasHash = data.expectedPdfSha256 !== undefined;
    const hasLen = data.expectedPdfByteLength !== undefined;
    if (hasHash !== hasLen) {
      ctx.addIssue({
        code: 'custom',
        path: ['expectedPdfSha256'],
        message: 'expectedPdfSha256 and expectedPdfByteLength must be provided together',
      });
    }
  });

export type VerifyReceiptInput = z.infer<typeof verifyReceiptInputSchema>;

export interface VerifyReceiptResult {
  readonly attemptRef: string;
  readonly receiptId: string;
  readonly verified: boolean;
  readonly postingStillCurrent: boolean;
  readonly fieldComparison: FieldComparisonResult;
  readonly fileEvidence: FileEvidence;
  readonly failureReasons: readonly ReviewFailureReason[];
  readonly outboundDeliverySent: false;
}

export interface AttemptLifecycleResult {
  readonly attemptRef: string;
  readonly status: 'completed' | 'cancelled' | 'superseded';
  readonly purged: true;
  readonly outboundDeliverySent: false;
}

export type ReceiverErrorCode =
  | 'UNAUTHORIZED'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'INVALID_CONTENT_TYPE'
  | 'DUPLICATE_FIELD'
  | 'UNEXPECTED_FIELD'
  | 'MISSING_FILE'
  | 'INVALID_PDF'
  | 'FILE_TOO_LARGE'
  | 'POSTING_CLOSED'
  | 'POSTING_CHANGED'
  | 'POSTING_VERSION_MISMATCH'
  | 'ATTEMPT_NOT_FOUND'
  | 'ATTEMPT_WRONG_POSTING'
  | 'ATTEMPT_ALREADY_USED'
  | 'ATTEMPT_NOT_SUBMITTED'
  | 'ATTEMPT_EXPIRED'
  | 'ATTEMPT_SUPERSEDED'
  | 'ATTEMPT_CANCELLED'
  | 'ATTEMPT_COMPLETED'
  | 'RECEIPT_MISMATCH';

export class ReceiverError extends Error {
  public readonly code: ReceiverErrorCode;
  public readonly statusCode: number;
  public readonly details?: readonly string[];

  public constructor(
    code: ReceiverErrorCode,
    statusCode: number,
    message: string,
    details?: readonly string[],
  ) {
    super(message);
    this.name = 'ReceiverError';
    this.code = code;
    this.statusCode = statusCode;
    if (details !== undefined) {
      this.details = details;
    }
  }
}
