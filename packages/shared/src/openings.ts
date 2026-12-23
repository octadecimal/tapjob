import { z } from 'zod';
import {
  operationKeySchema,
  participantIdSchema,
  postingIdSchema,
  recordIdSchema,
} from './identity.js';
import {
  MAX_DESIRED_ROLES_LENGTH,
  MAX_EXPERIENCE_SUMMARY_LENGTH,
  MAX_FIRST_NAME_LENGTH,
  MAX_LOCATION_LENGTH,
  MAX_MUST_HAVE_LENGTH,
  MAX_MUST_HAVES_COUNT,
  MAX_RESUME_FILENAME_LENGTH,
  ROLE_INFERENCE_MODES,
} from './profile.js';
import { canonicalUtcTimestampSchema } from './records.js';

const nonEmptyIdSchema = z
  .string()
  .trim()
  .min(1, 'Identifier must not be empty')
  .max(128, 'Identifier must be at most 128 characters')
  .regex(/^[A-Za-z0-9._:-]+$/, 'Identifier contains invalid characters');

export const snapshotIdSchema = nonEmptyIdSchema.brand<'SnapshotId'>();
export type SnapshotId = z.infer<typeof snapshotIdSchema>;

export function parseSnapshotId(value: unknown): SnapshotId {
  return snapshotIdSchema.parse(value);
}

export const OPENING_WORKPLACE_TYPES = ['in_person', 'hybrid', 'remote'] as const;
export type OpeningWorkplaceType = (typeof OPENING_WORKPLACE_TYPES)[number];
export const openingWorkplaceTypeSchema = z.enum(OPENING_WORKPLACE_TYPES);

export const OPENING_RELOCATION_PREFERENCES = ['no', 'maybe', 'yes'] as const;
export type OpeningRelocationPreference = (typeof OPENING_RELOCATION_PREFERENCES)[number];
export const openingRelocationPreferenceSchema = z.enum(OPENING_RELOCATION_PREFERENCES);

export const CATALOG_POSTING_STATES = ['open', 'closed', 'changed'] as const;
export type CatalogPostingState = (typeof CATALOG_POSTING_STATES)[number];
export const catalogPostingStateSchema = z.enum(CATALOG_POSTING_STATES);

export const OPENING_STATUSES = ['ready', 'check_first', 'dismissed'] as const;
export type OpeningStatus = (typeof OPENING_STATUSES)[number];
export const openingStatusSchema = z.enum(OPENING_STATUSES);

export const openingPostingFactsSchema = z.object({
  hourlyPayMin: z.number().nonnegative().nullable(),
  hourlyPayMax: z.number().nonnegative().nullable(),
  workplaceType: openingWorkplaceTypeSchema.nullable(),
  schedule: z.string().trim().min(1).max(120),
  overnightShifts: z.boolean().nullable(),
  sundayShifts: z.boolean().nullable(),
  relocationRequired: z.boolean().nullable(),
});

export type OpeningPostingFacts = z.infer<typeof openingPostingFactsSchema>;

export const controlledCatalogPostingSchema = z.object({
  postingId: postingIdSchema,
  postingVersion: nonEmptyIdSchema,
  state: catalogPostingStateSchema,
  title: z.string().trim().min(1).max(240),
  employer: z.string().trim().min(1).max(240),
  location: z.string().trim().min(1).max(160),
  paySummary: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(2000),
  roleTags: z.array(z.string().trim().min(1).max(80)).min(1),
  siteDisplay: z.string().trim().min(1).max(200),
  formPath: z.string().trim().min(1).max(240),
  destinationUrl: z.string().trim().min(1).max(500),
  source: z.literal('controlled_catalog'),
  facts: openingPostingFactsSchema,
  updatedAt: canonicalUtcTimestampSchema,
  lastVerifiedAt: canonicalUtcTimestampSchema,
  syntheticOnly: z.literal(true),
});

export type ControlledCatalogPosting = z.infer<typeof controlledCatalogPostingSchema>;

export const matchingProfileSnapshotSchema = z.object({
  participantId: participantIdSchema,
  profileVersion: nonEmptyIdSchema,
  updatedAt: canonicalUtcTimestampSchema,
  firstName: z.string().trim().min(1).max(MAX_FIRST_NAME_LENGTH),
  resumeFilename: z.string().trim().min(1).max(MAX_RESUME_FILENAME_LENGTH).nullable(),
  workExperience: z.string().trim().max(MAX_EXPERIENCE_SUMMARY_LENGTH),
  desiredRoles: z.array(z.string().trim().min(1).max(80)).max(50),
  desiredRolesText: z.string().trim().max(MAX_DESIRED_ROLES_LENGTH).optional(),
  roleInferenceMode: z.enum(ROLE_INFERENCE_MODES).optional(),
  location: z.string().trim().min(1).max(MAX_LOCATION_LENGTH),
  workplaceTypes: z.array(openingWorkplaceTypeSchema),
  relocation: openingRelocationPreferenceSchema,
  mustHaves: z
    .array(z.string().trim().min(1).max(MAX_MUST_HAVE_LENGTH))
    .max(MAX_MUST_HAVES_COUNT),
});

export type MatchingProfileSnapshot = z.infer<typeof matchingProfileSnapshotSchema>;

export const RULE_VERDICTS = [
  'confirmed',
  'mismatch',
  'missing_evidence',
  'unrecognized_rule',
] as const;
export type RuleVerdict = (typeof RULE_VERDICTS)[number];
export const ruleVerdictSchema = z.enum(RULE_VERDICTS);

export const RULE_KINDS = [
  'min_hourly_pay',
  'no_overnight_shifts',
  'no_sundays',
  'workplace_type',
  'location_relocation',
  'unrecognized',
] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export const ruleKindSchema = z.enum(RULE_KINDS);

export const openingRuleCheckSchema = z.object({
  ruleText: z.string().trim().min(1).max(240),
  ruleKind: ruleKindSchema,
  label: z.string().trim().min(1).max(120),
  verdict: ruleVerdictSchema,
  detail: z.string().trim().min(1).max(500),
  evidenceSource: z.string().trim().min(1).max(128),
  checkedAt: canonicalUtcTimestampSchema,
});

export type OpeningRuleCheck = z.infer<typeof openingRuleCheckSchema>;

export const FRESHNESS_STATUSES = ['fresh', 'stale'] as const;
export type FreshnessStatus = (typeof FRESHNESS_STATUSES)[number];
export const freshnessStatusSchema = z.enum(FRESHNESS_STATUSES);

export const openingItemSchema = z.object({
  recordId: recordIdSchema,
  participantId: participantIdSchema,
  postingId: postingIdSchema,
  postingVersion: nonEmptyIdSchema,
  recordRevision: z.number().int().positive(),
  title: z.string().trim().min(1).max(240),
  employer: z.string().trim().min(1).max(240),
  paySummary: z.string().trim().min(1).max(160),
  location: z.string().trim().min(1).max(160),
  schedule: z.string().trim().min(1).max(120),
  status: openingStatusSchema,
  source: z.string().trim().min(1).max(128),
  siteDisplay: z.string().trim().min(1).max(200),
  destinationUrl: z.string().trim().min(1).max(500),
  postingState: catalogPostingStateSchema,
  freshness: freshnessStatusSchema,
  isVerifiedOpening: z.boolean(),
  checkedAt: canonicalUtcTimestampSchema,
  profileVersionChecked: nonEmptyIdSchema,
  profileOutdated: z.boolean(),
  fitSummary: z.string().trim().max(1000),
  fitReasons: z.array(z.string().trim().min(1).max(500)),
  ruleChecks: z.array(openingRuleCheckSchema),
  checkFirstReasons: z.array(z.string().trim().min(1).max(500)),
  dismissedAt: canonicalUtcTimestampSchema.nullable(),
  dismissedReason: z.string().trim().max(240).nullable(),
});

export type OpeningItem = z.infer<typeof openingItemSchema>;

export const openingListResponseSchema = z.object({
  openings: z.array(openingItemSchema),
  dismissedCount: z.number().int().nonnegative(),
  readyCount: z.number().int().nonnegative(),
  checkFirstCount: z.number().int().nonnegative(),
  lastSearchedAt: canonicalUtcTimestampSchema.nullable(),
  profileSetupComplete: z.boolean(),
  profile: z
    .object({
      profileVersion: nonEmptyIdSchema,
      firstName: z.string().trim().min(1).max(MAX_FIRST_NAME_LENGTH),
      desiredRoles: z.array(z.string().max(80)),
      desiredRolesText: z.string().max(MAX_DESIRED_ROLES_LENGTH).optional(),
      mustHaves: z.array(z.string().max(MAX_MUST_HAVE_LENGTH)),
      location: z.string().max(MAX_LOCATION_LENGTH),
      resumeFilename: z.string().max(MAX_RESUME_FILENAME_LENGTH).nullable(),
    })
    .nullable(),
});

export type OpeningListResponse = z.infer<typeof openingListResponseSchema>;

export const dismissedOpeningsResponseSchema = z.object({
  dismissed: z.array(openingItemSchema),
});

export type DismissedOpeningsResponse = z.infer<typeof dismissedOpeningsResponseSchema>;

export const searchOpeningsInputSchema = z
  .object({
    operationKey: operationKeySchema,
    inferredRoles: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    candidatePostingIds: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
    candidateUrls: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
    allowStaleDiscovery: z.boolean().optional(),
  })
  .strict();

export type SearchOpeningsInput = z.input<typeof searchOpeningsInputSchema>;

export const excludedMismatchSchema = z.object({
  postingId: postingIdSchema,
  title: z.string().trim().min(1).max(240),
  employer: z.string().trim().min(1).max(240),
  reasons: z.array(z.string().trim().min(1).max(500)).min(1),
});

export type ExcludedMismatch = z.infer<typeof excludedMismatchSchema>;

export const searchOpeningsResultSchema = z.object({
  searchId: nonEmptyIdSchema,
  searchedAt: canonicalUtcTimestampSchema,
  profileVersion: nonEmptyIdSchema,
  roleInferenceRequired: z.boolean(),
  roleInferencePrompt: z.string().nullable(),
  effectiveRoles: z.array(z.string()),
  saved: z.array(openingItemSchema),
  counts: z.object({
    ready: z.number().int().nonnegative(),
    checkFirst: z.number().int().nonnegative(),
    excludedMismatch: z.number().int().nonnegative(),
    skippedDismissed: z.number().int().nonnegative(),
    skippedAlreadyActive: z.number().int().nonnegative(),
  }),
  excludedMismatches: z.array(excludedMismatchSchema),
  authorizesApplication: z.literal(false),
});

export type SearchOpeningsResult = z.infer<typeof searchOpeningsResultSchema>;

export const openingMutationInputSchema = z
  .object({
    operationKey: operationKeySchema,
    reason: z.string().trim().min(1).max(240).optional(),
  })
  .strict();

export type OpeningMutationInput = z.input<typeof openingMutationInputSchema>;

export const SNAPSHOT_SCOPES = ['batch', 'single'] as const;
export type SnapshotScope = (typeof SNAPSHOT_SCOPES)[number];
export const snapshotScopeSchema = z.enum(SNAPSHOT_SCOPES);

export const SNAPSHOT_STATUSES = ['draft', 'reviewed', 'superseded'] as const;
export type SnapshotStatus = (typeof SNAPSHOT_STATUSES)[number];
export const snapshotStatusSchema = z.enum(SNAPSHOT_STATUSES);

export const SNAPSHOT_ITEM_DISPOSITIONS = [
  'included',
  'not_now',
  'dismissed',
  'excluded_check_first',
  'excluded_mismatch',
  'excluded_stale',
  'excluded_closed',
] as const;
export type SnapshotItemDisposition = (typeof SNAPSHOT_ITEM_DISPOSITIONS)[number];
export const snapshotItemDispositionSchema = z.enum(SNAPSHOT_ITEM_DISPOSITIONS);

export const createReadySetSnapshotInputSchema = z
  .object({
    scope: snapshotScopeSchema,
    recordId: recordIdSchema.optional(),
    operationKey: operationKeySchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.scope === 'single' && data.recordId === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['recordId'],
        message: 'Single-job snapshot requires recordId',
      });
    }
    if (data.scope === 'batch' && data.recordId !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['recordId'],
        message: 'Batch snapshot must not specify a single recordId',
      });
    }
  });

export type CreateReadySetSnapshotInput = z.input<typeof createReadySetSnapshotInputSchema>;

export const SNAPSHOT_ITEM_ACTIONS = ['not_now', 'dismiss_job', 'undo'] as const;
export type SnapshotItemAction = (typeof SNAPSHOT_ITEM_ACTIONS)[number];
export const snapshotItemActionSchema = z.enum(SNAPSHOT_ITEM_ACTIONS);

export const updateSnapshotItemInputSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    recordId: recordIdSchema,
    action: snapshotItemActionSchema,
    operationKey: operationKeySchema,
  })
  .strict();

export type UpdateSnapshotItemInput = z.input<typeof updateSnapshotItemInputSchema>;

export const finalizeReadySetSnapshotInputSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    operationKey: operationKeySchema,
  })
  .strict();

export type FinalizeReadySetSnapshotInput = z.input<typeof finalizeReadySetSnapshotInputSchema>;

export const readySetSnapshotItemSchema = z.object({
  recordId: recordIdSchema,
  postingId: postingIdSchema,
  postingVersion: nonEmptyIdSchema,
  recordRevision: z.number().int().positive(),
  title: z.string().trim().min(1).max(240),
  employer: z.string().trim().min(1).max(240),
  paySummary: z.string().trim().min(1).max(160),
  location: z.string().trim().min(1).max(160),
  schedule: z.string().trim().min(1).max(120),
  disposition: snapshotItemDispositionSchema,
  reason: z.string().trim().min(1).max(500),
  canUndo: z.boolean(),
  checkedAt: canonicalUtcTimestampSchema,
});

export type ReadySetSnapshotItem = z.infer<typeof readySetSnapshotItemSchema>;

export const readySetAuthorizationSchema = z.object({
  scope: snapshotScopeSchema,
  snapshotId: snapshotIdSchema,
  snapshotVersion: z.number().int().positive(),
  selectionHash: z.string().regex(/^[a-f0-9]{64}$/),
  authorizesFillingHandoff: z.boolean(),
  authorizesCompletion: z.literal(false),
  authorizesSimulation: z.literal(false),
});

export type ReadySetAuthorization = z.infer<typeof readySetAuthorizationSchema>;

export const readySetSnapshotSchema = z.object({
  id: snapshotIdSchema,
  participantId: participantIdSchema,
  scope: snapshotScopeSchema,
  version: z.number().int().positive(),
  status: snapshotStatusSchema,
  profileVersion: nonEmptyIdSchema,
  selectionHash: z.string().regex(/^[a-f0-9]{64}$/),
  includedCount: z.number().int().nonnegative(),
  leftOutCount: z.number().int().nonnegative(),
  excludedCount: z.number().int().nonnegative(),
  included: z.array(readySetSnapshotItemSchema),
  leftOut: z.array(readySetSnapshotItemSchema),
  excluded: z.array(readySetSnapshotItemSchema),
  createdAt: canonicalUtcTimestampSchema,
  updatedAt: canonicalUtcTimestampSchema,
  reviewedAt: canonicalUtcTimestampSchema.nullable(),
  authorization: readySetAuthorizationSchema,
  handoffPrompt: z.string().nullable(),
});

export type ReadySetSnapshot = z.infer<typeof readySetSnapshotSchema>;

export const OPENINGS_ERROR_CODES = [
  'UNAUTHORIZED',
  'PROFILE_INCOMPLETE',
  'INVALID_TRANSITION',
  'UNKNOWN_POSTING',
  'UNKNOWN_DESTINATION',
  'NOT_FOUND',
  'STALE_SNAPSHOT_VERSION',
  'SNAPSHOT_ALREADY_REVIEWED',
  'SNAPSHOT_STALE',
  'EMPTY_SELECTION',
  'NOT_READY_FOR_SINGLE_SCOPE',
  'HARD_RULE_MISMATCH',
  'IDEMPOTENCY_CONFLICT',
  'VALIDATION_ERROR',
] as const;

export type OpeningsErrorCode = (typeof OPENINGS_ERROR_CODES)[number];

export const openingsApiErrorPayloadSchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
});

export type OpeningsApiErrorPayload = z.infer<typeof openingsApiErrorPayloadSchema>;

export function parseOpeningListResponse(value: unknown): OpeningListResponse {
  return openingListResponseSchema.parse(value);
}

export function parseDismissedOpeningsResponse(value: unknown): DismissedOpeningsResponse {
  return dismissedOpeningsResponseSchema.parse(value);
}

export function parseOpeningItem(value: unknown): OpeningItem {
  return openingItemSchema.parse(value);
}

export function parseSearchOpeningsResult(value: unknown): SearchOpeningsResult {
  return searchOpeningsResultSchema.parse(value);
}

export function parseReadySetSnapshot(value: unknown): ReadySetSnapshot {
  return readySetSnapshotSchema.parse(value);
}
