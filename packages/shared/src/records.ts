import { z } from 'zod';
import {
  operationKeySchema,
  participantIdSchema,
  postingIdSchema,
  recordIdSchema,
} from './identity.js';

export const RECORD_STATUSES = [
  'check_first',
  'ready',
  'dismissed',
  'filling',
  'needs_you',
  'ready_for_review',
  'simulated',
] as const;

export type RecordStatus = (typeof RECORD_STATUSES)[number];
export const recordStatusSchema = z.enum(RECORD_STATUSES);

export const INITIAL_RECORD_STATUSES = ['check_first', 'ready'] as const;
export type InitialRecordStatus = (typeof INITIAL_RECORD_STATUSES)[number];
export const initialRecordStatusSchema = z.enum(INITIAL_RECORD_STATUSES);

export const RECORD_EVENT_TYPES = [
  'lead_saved',
  'lead_verified',
  'lead_rechecked',
  'lead_dismissed',
  'lead_restored',
  'attempt_started',
  'attempt_paused',
  'attempt_resumed',
  'attempt_restarted',
  'attempt_cancelled',
  'attempt_invalidated',
  'review_ready',
  'review_invalidated',
  'simulation_completed',
  'receipt_recorded',
] as const;

export type RecordEventType = (typeof RECORD_EVENT_TYPES)[number];
export const recordEventTypeSchema = z.enum(RECORD_EVENT_TYPES);

export const TRANSITION_EVENT_TYPES = [
  'lead_verified',
  'lead_rechecked',
  'lead_dismissed',
  'lead_restored',
  'attempt_started',
  'attempt_paused',
  'attempt_resumed',
  'attempt_restarted',
  'attempt_cancelled',
  'attempt_invalidated',
  'review_ready',
  'review_invalidated',
  'simulation_completed',
  'receipt_recorded',
] as const;

export type TransitionEventType = (typeof TRANSITION_EVENT_TYPES)[number];
export const transitionEventTypeSchema = z.enum(TRANSITION_EVENT_TYPES);

export const POSTING_FACT_UPDATE_EVENT_TYPES = ['lead_verified', 'lead_rechecked'] as const;
export type PostingFactUpdateEventType = (typeof POSTING_FACT_UPDATE_EVENT_TYPES)[number];

export function canUpdatePostingFacts(eventType: TransitionEventType): boolean {
  return eventType === 'lead_verified' || eventType === 'lead_rechecked';
}

export const canonicalUtcTimestampSchema = z.iso.datetime();

export function normalizeIsoTimestamp(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid ISO timestamp: ${value}`);
  }
  const normalized = parsed.toISOString();
  const checked = canonicalUtcTimestampSchema.safeParse(normalized);
  if (!checked.success) {
    throw new Error(`Normalized UTC timestamp is outside four-digit year range: ${normalized}`);
  }
  return checked.data;
}

export const isoTimestampInputSchema = z.iso
  .datetime({ offset: true })
  .transform((value) => {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
  })
  .pipe(canonicalUtcTimestampSchema);

export const RECORD_ERROR_CODES = [
  'NOT_FOUND',
  'DUPLICATE_POSTING',
  'STALE_REVISION',
  'INVALID_TRANSITION',
  'IDEMPOTENCY_CONFLICT',
  'DUPLICATE_EVENT_DEDUPE_KEY',
  'VALIDATION_ERROR',
] as const;

export type RecordErrorCode = (typeof RECORD_ERROR_CODES)[number];

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export interface JsonObject {
  [key: string]: JsonValue;
}

const jsonPrimitiveSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([jsonPrimitiveSchema, z.array(jsonValueSchema), z.record(z.string(), jsonValueSchema)]),
);
export const recordMetadataSchema: z.ZodType<JsonObject> = z.record(z.string(), jsonValueSchema);

export interface AllowedTransition {
  readonly from: RecordStatus;
  readonly eventType: TransitionEventType;
  readonly to: RecordStatus;
}

export const ALLOWED_RECORD_TRANSITIONS: readonly AllowedTransition[] = [
  { from: 'check_first', eventType: 'lead_verified', to: 'ready' },
  { from: 'check_first', eventType: 'lead_rechecked', to: 'check_first' },
  { from: 'check_first', eventType: 'lead_dismissed', to: 'dismissed' },

  { from: 'ready', eventType: 'lead_rechecked', to: 'ready' },
  { from: 'ready', eventType: 'lead_rechecked', to: 'check_first' },
  { from: 'ready', eventType: 'lead_dismissed', to: 'dismissed' },
  { from: 'ready', eventType: 'attempt_started', to: 'filling' },

  { from: 'dismissed', eventType: 'lead_restored', to: 'check_first' },

  { from: 'filling', eventType: 'attempt_paused', to: 'needs_you' },
  { from: 'filling', eventType: 'review_ready', to: 'ready_for_review' },
  { from: 'filling', eventType: 'attempt_cancelled', to: 'ready' },
  { from: 'filling', eventType: 'attempt_invalidated', to: 'check_first' },

  { from: 'needs_you', eventType: 'attempt_resumed', to: 'filling' },
  { from: 'needs_you', eventType: 'review_ready', to: 'ready_for_review' },
  { from: 'needs_you', eventType: 'attempt_cancelled', to: 'ready' },
  { from: 'needs_you', eventType: 'attempt_invalidated', to: 'check_first' },
  { from: 'needs_you', eventType: 'lead_dismissed', to: 'dismissed' },

  { from: 'ready_for_review', eventType: 'simulation_completed', to: 'simulated' },
  { from: 'ready_for_review', eventType: 'review_invalidated', to: 'needs_you' },
  { from: 'ready_for_review', eventType: 'attempt_restarted', to: 'filling' },
  { from: 'ready_for_review', eventType: 'attempt_cancelled', to: 'ready' },
  { from: 'ready_for_review', eventType: 'attempt_invalidated', to: 'check_first' },

  { from: 'simulated', eventType: 'receipt_recorded', to: 'simulated' },
] as const;

export function isValidRecordTransition(
  from: RecordStatus,
  eventType: TransitionEventType,
  to: RecordStatus,
): boolean {
  return ALLOWED_RECORD_TRANSITIONS.some(
    (rule) => rule.from === from && rule.eventType === eventType && rule.to === to,
  );
}

export const applicationRecordSchema = z.object({
  id: recordIdSchema,
  participantId: participantIdSchema,
  postingId: postingIdSchema,
  postingVersion: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(240),
  employer: z.string().trim().min(1).max(240),
  status: recordStatusSchema,
  revision: z.number().int().positive(),
  isSimulated: z.boolean(),
  fitSummary: z.string().trim().max(1000).nullable(),
  source: z.string().trim().min(1).max(128),
  lastCheckedAt: canonicalUtcTimestampSchema,
  createdAt: canonicalUtcTimestampSchema,
  updatedAt: canonicalUtcTimestampSchema,
});

export type ApplicationRecord = z.infer<typeof applicationRecordSchema>;

export const applicationRecordEventSchema = z.object({
  id: z.string().trim().min(1).max(128),
  recordId: recordIdSchema,
  participantId: participantIdSchema,
  revision: z.number().int().positive(),
  eventType: recordEventTypeSchema,
  fromStatus: recordStatusSchema.nullable(),
  toStatus: recordStatusSchema,
  operationKey: operationKeySchema,
  dedupeKey: z.string().trim().min(1).max(160).nullable(),
  metadata: recordMetadataSchema,
  occurredAt: canonicalUtcTimestampSchema,
});

export type ApplicationRecordEvent = z.infer<typeof applicationRecordEventSchema>;

export const saveLeadInputSchema = z.object({
  participantId: participantIdSchema,
  postingId: postingIdSchema,
  postingVersion: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(240),
  employer: z.string().trim().min(1).max(240),
  status: initialRecordStatusSchema,
  source: z.string().trim().min(1).max(128),
  operationKey: operationKeySchema,
  fitSummary: z.string().trim().max(1000).nullable().optional(),
  lastCheckedAt: isoTimestampInputSchema.optional(),
  metadata: recordMetadataSchema.optional(),
});

export type SaveLeadInput = z.input<typeof saveLeadInputSchema>;
export type NormalizedSaveLeadInput = z.output<typeof saveLeadInputSchema>;

export const transitionRecordInputSchema = z
  .object({
    participantId: participantIdSchema,
    recordId: recordIdSchema,
    expectedRevision: z.number().int().positive(),
    eventType: transitionEventTypeSchema,
    toStatus: recordStatusSchema,
    operationKey: operationKeySchema,
    dedupeKey: z.string().trim().min(1).max(160).optional(),
    postingVersion: z.string().trim().min(1).max(128).optional(),
    title: z.string().trim().min(1).max(240).optional(),
    employer: z.string().trim().min(1).max(240).optional(),
    fitSummary: z.string().trim().max(1000).nullable().optional(),
    lastCheckedAt: isoTimestampInputSchema.optional(),
    occurredAt: isoTimestampInputSchema.optional(),
    metadata: recordMetadataSchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (canUpdatePostingFacts(data.eventType)) {
      return;
    }

    const forbiddenFields = [
      'postingVersion',
      'title',
      'employer',
      'fitSummary',
      'lastCheckedAt',
    ] as const;

    for (const field of forbiddenFields) {
      if (data[field] !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: `Event ${data.eventType} cannot override checked posting field ${field}`,
        });
      }
    }
  });

export type TransitionRecordInput = z.input<typeof transitionRecordInputSchema>;
export type NormalizedTransitionRecordInput = z.output<typeof transitionRecordInputSchema>;

export interface RecordMutationResult {
  readonly record: ApplicationRecord;
  readonly event: ApplicationRecordEvent;
  readonly replayed: boolean;
}

export interface RecordListFilter {
  readonly statuses?: readonly RecordStatus[];
  readonly includeDismissed?: boolean;
}

export interface DashboardCounts {
  readonly total: number;
  readonly checkFirst: number;
  readonly ready: number;
  readonly dismissed: number;
  readonly filling: number;
  readonly needsYou: number;
  readonly readyForReview: number;
  readonly simulated: number;
}
