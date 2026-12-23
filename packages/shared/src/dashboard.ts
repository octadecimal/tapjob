import { z } from 'zod';
import { answerMeaningKeySchema } from './answers.js';
import {
  operationKeySchema,
  participantIdSchema,
  participantRoleSchema,
  recordIdSchema,
} from './identity.js';
import {
  applicationRecordEventSchema,
  applicationRecordSchema,
  canonicalUtcTimestampSchema,
  recordEventTypeSchema,
  recordStatusSchema,
} from './records.js';

export const SYNTHETIC_FIXTURE_PARTICIPANT_ID_RAW = 'part_fixture_renee' as const;

export const WHERE_TO_CONTINUE = ['here', 'chatgpt'] as const;
export type WhereToContinue = (typeof WHERE_TO_CONTINUE)[number];
export const whereToContinueSchema = z.enum(WHERE_TO_CONTINUE);

export const NEEDS_YOU_RESOLUTIONS = [
  'answer_provided',
  'continue_in_chatgpt',
  'return_to_openings',
] as const;
export type NeedsYouResolution = (typeof NEEDS_YOU_RESOLUTIONS)[number];
export const needsYouResolutionSchema = z.enum(NEEDS_YOU_RESOLUTIONS);

export const dashboardParticipantSchema = z.object({
  id: participantIdSchema,
  displayName: z.string().trim().min(1).max(160),
  role: participantRoleSchema,
});
export type DashboardParticipant = z.infer<typeof dashboardParticipantSchema>;

export const dashboardCountsSchema = z.object({
  total: z.number().int().nonnegative(),
  checkFirst: z.number().int().nonnegative(),
  ready: z.number().int().nonnegative(),
  dismissed: z.number().int().nonnegative(),
  filling: z.number().int().nonnegative(),
  needsYou: z.number().int().nonnegative(),
  readyForReview: z.number().int().nonnegative(),
  simulated: z.number().int().nonnegative(),
});

export const dashboardProgressSummarySchema = z.object({
  openingsSaved: z.number().int().nonnegative(),
  inProgress: z.number().int().nonnegative(),
  simulated: z.number().int().nonnegative(),
  needsYou: z.number().int().nonnegative(),
  receiptsTracked: z.number().int().nonnegative(),
});
export type DashboardProgressSummary = z.infer<typeof dashboardProgressSummarySchema>;

export const needsYouItemSchema = z.object({
  recordId: recordIdSchema,
  revision: z.number().int().positive(),
  title: z.string().trim().min(1).max(240),
  employer: z.string().trim().min(1).max(240),
  status: z.enum(['needs_you', 'ready_for_review']),
  headline: z.string().trim().min(1).max(280),
  detail: z.string().trim().min(1).max(600),
  whereToContinue: whereToContinueSchema,
  canResolveInline: z.boolean(),
  inlineUnavailableReason: z.string().trim().min(1).max(320).nullable(),
  questionPrompt: z.string().trim().min(1).max(280).nullable(),
  handoffPrompt: z.string().trim().min(1).max(400).nullable(),
  answerRevision: z.number().int().nonnegative().nullable().optional(),
  hasExistingSavedAnswer: z.boolean().optional(),
  answerMeaningKey: answerMeaningKeySchema.nullable().optional(),
  supportsOneOffAnswer: z.boolean().optional(),
  canMarkReady: z.boolean().optional(),
  canReturnToOpenings: z.boolean().optional(),
  canRestartForm: z.boolean().optional(),
  formAttemptStatus: z.string().trim().min(1).max(64).nullable().optional(),
  isSimulated: z.boolean(),
  lastCheckedAt: canonicalUtcTimestampSchema,
  isStale: z.boolean(),
});
export type NeedsYouItem = z.infer<typeof needsYouItemSchema>;

export const activityItemSchema = z.object({
  eventId: z.string().trim().min(1).max(128),
  recordId: recordIdSchema,
  title: z.string().trim().min(1).max(240),
  employer: z.string().trim().min(1).max(240),
  eventType: recordEventTypeSchema,
  summary: z.string().trim().min(1).max(320),
  isSimulated: z.boolean(),
  occurredAt: canonicalUtcTimestampSchema,
});
export type ActivityItem = z.infer<typeof activityItemSchema>;

export const dashboardOverviewResponseSchema = z.object({
  participant: dashboardParticipantSchema,
  counts: dashboardCountsSchema,
  summary: dashboardProgressSummarySchema,
  needsYou: z.array(needsYouItemSchema),
  recentActivity: z.array(activityItemSchema),
  lastCheckedAt: canonicalUtcTimestampSchema.nullable(),
  oldestCheckedAt: canonicalUtcTimestampSchema.nullable(),
  staleCount: z.number().int().nonnegative(),
  isStale: z.boolean(),
  fetchedAt: canonicalUtcTimestampSchema,
});
export type DashboardOverviewResponse = z.infer<typeof dashboardOverviewResponseSchema>;

export const applicationSummaryItemSchema = z.object({
  recordId: recordIdSchema,
  revision: z.number().int().positive(),
  title: z.string().trim().min(1).max(240),
  employer: z.string().trim().min(1).max(240),
  status: recordStatusSchema,
  isSimulated: z.boolean(),
  summaryLine: z.string().trim().min(1).max(400),
  receiptCount: z.number().int().nonnegative(),
  lastCheckedAt: canonicalUtcTimestampSchema,
  updatedAt: canonicalUtcTimestampSchema,
  isStale: z.boolean(),
});
export type ApplicationSummaryItem = z.infer<typeof applicationSummaryItemSchema>;

export const applicationsListResponseSchema = z.object({
  participant: dashboardParticipantSchema,
  counts: dashboardCountsSchema,
  needsYouCount: z.number().int().nonnegative(),
  applications: z.array(applicationSummaryItemSchema),
  lastCheckedAt: canonicalUtcTimestampSchema.nullable(),
  oldestCheckedAt: canonicalUtcTimestampSchema.nullable(),
  staleCount: z.number().int().nonnegative(),
  isStale: z.boolean(),
  fetchedAt: canonicalUtcTimestampSchema,
});
export type ApplicationsListResponse = z.infer<typeof applicationsListResponseSchema>;

export const applicationTimelineItemSchema = z.object({
  event: applicationRecordEventSchema,
  label: z.string().trim().min(1).max(320),
  receiptKind: z.string().trim().min(1).max(120).nullable(),
});
export type ApplicationTimelineItem = z.infer<typeof applicationTimelineItemSchema>;

export const applicationDetailResponseSchema = z.object({
  record: applicationRecordSchema,
  isStale: z.boolean(),
  summaryLine: z.string().trim().min(1).max(400),
  whereToContinue: whereToContinueSchema.nullable(),
  receiptCount: z.number().int().nonnegative(),
  timeline: z.array(applicationTimelineItemSchema),
  fetchedAt: canonicalUtcTimestampSchema,
});
export type ApplicationDetailResponse = z.infer<typeof applicationDetailResponseSchema>;

export const resolveNeedsYouInputSchema = z
  .object({
    expectedRevision: z.number().int().positive(),
    expectedAnswerRevision: z.number().int().nonnegative().optional(),
    operationKey: operationKeySchema,
    resolution: needsYouResolutionSchema,
    answerText: z.string().trim().min(1).max(500).optional(),
    saveAnswer: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.resolution === 'answer_provided' && data.answerText === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['answerText'],
        message: 'Enter your answer before saving.',
      });
    }
  });

export type ResolveNeedsYouInput = z.input<typeof resolveNeedsYouInputSchema>;
export type NormalizedResolveNeedsYouInput = z.output<typeof resolveNeedsYouInputSchema>;

export const resolveNeedsYouResponseSchema = z.object({
  record: applicationRecordSchema,
  event: applicationRecordEventSchema,
  replayed: z.boolean(),
});
export type ResolveNeedsYouResponse = z.infer<typeof resolveNeedsYouResponseSchema>;

export function parseDashboardOverviewResponse(value: unknown): DashboardOverviewResponse {
  return dashboardOverviewResponseSchema.parse(value);
}

export function parseApplicationsListResponse(value: unknown): ApplicationsListResponse {
  return applicationsListResponseSchema.parse(value);
}

export function parseApplicationDetailResponse(value: unknown): ApplicationDetailResponse {
  return applicationDetailResponseSchema.parse(value);
}

export function parseResolveNeedsYouResponse(value: unknown): ResolveNeedsYouResponse {
  return resolveNeedsYouResponseSchema.parse(value);
}
