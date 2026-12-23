import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  catalogPostingStateSchema,
  controlledCatalogPostingSchema,
  createReadySetSnapshotInputSchema,
  dismissedOpeningsResponseSchema,
  finalizeReadySetSnapshotInputSchema,
  freshnessStatusSchema,
  openingItemSchema,
  openingListResponseSchema,
  openingMutationInputSchema,
  openingRuleCheckSchema,
  parseOperationKey,
  parsePostingId,
  parseRecordId,
  parseSnapshotId,
  readySetSnapshotItemSchema,
  readySetSnapshotSchema,
  searchOpeningsInputSchema,
  searchOpeningsResultSchema,
  snapshotItemDispositionSchema,
  snapshotScopeSchema,
  snapshotStatusSchema,
  updateSnapshotItemInputSchema,
  type ApplicationRecord,
  type AuthenticatedParticipant,
  type ControlledCatalogPosting,
  type CreateReadySetSnapshotInput,
  type DismissedOpeningsResponse,
  type ExcludedMismatch,
  type FinalizeReadySetSnapshotInput,
  type MatchingProfileSnapshot,
  type OpeningItem,
  type OpeningListResponse,
  type OpeningMutationInput,
  type OpeningsFilter,
  type ParticipantId,
  type ReadySetSnapshot,
  type ReadySetSnapshotItem,
  type RecordId,
  type RecordStatus,
  type SearchOpeningsInput,
  type SearchOpeningsResult,
  type SnapshotId,
  type SnapshotItemDisposition,
  type UpdateSnapshotItemInput,
} from '@tapjob/shared';
import { z, ZodError } from 'zod';
import { DATABASE_CONNECTION, type DatabaseConnection } from '../database/index.js';
import { RecordStoreError, RecordsService } from '../records/index.js';
import {
  DEFAULT_FRESHNESS_WINDOW_MS,
  OPENINGS_CATALOG_PROVIDER,
  OPENINGS_CLOCK,
  OPENINGS_FRESHNESS_WINDOW_MS,
  OPENINGS_PROFILE_READER,
  OpeningsError,
  type ControlledCatalogPort,
  type OpeningsClockPort,
  type ProfileReaderPort,
} from './ports.js';
import {
  buildRoleInferencePrompt,
  evaluateOpeningAgainstProfile,
  matchesEffectiveRoles,
  type OpeningEvaluationResult,
  type RoleMatchSource,
} from './rule-evaluator.js';

export interface OpeningsPublicInterface {
  searchAndSaveOpenings(
    participant: AuthenticatedParticipant,
    input: SearchOpeningsInput,
  ): SearchOpeningsResult;
  listOpenings(participant: AuthenticatedParticipant, filter?: OpeningsFilter): OpeningListResponse;
  listDismissedOpenings(participant: AuthenticatedParticipant): DismissedOpeningsResponse;
  getOpeningDetail(participant: AuthenticatedParticipant, recordId: RecordId): OpeningItem;
  recheckOpening(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    input: OpeningMutationInput,
  ): OpeningItem;
  dismissOpening(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    input: OpeningMutationInput,
  ): OpeningItem;
  restoreOpening(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    input: OpeningMutationInput,
  ): OpeningItem;
  createReadySetSnapshot(
    participant: AuthenticatedParticipant,
    input: CreateReadySetSnapshotInput,
  ): ReadySetSnapshot;
  getReadySetSnapshot(
    participant: AuthenticatedParticipant,
    snapshotId: SnapshotId,
  ): ReadySetSnapshot;
  updateReadySetSnapshotItem(
    participant: AuthenticatedParticipant,
    snapshotId: SnapshotId,
    input: UpdateSnapshotItemInput,
  ): ReadySetSnapshot;
  finalizeReadySetSnapshot(
    participant: AuthenticatedParticipant,
    snapshotId: SnapshotId,
    input: FinalizeReadySetSnapshotInput,
  ): ReadySetSnapshot;
  getReviewedSnapshotForHandoff(
    participant: AuthenticatedParticipant,
    snapshotId: SnapshotId,
    expectedVersion: number,
  ): ReadySetSnapshot;
}

const evaluationRowSchema = z.object({
  record_id: z.string(),
  participant_id: z.string(),
  posting_id: z.string(),
  posting_version: z.string(),
  profile_version: z.string(),
  source: z.string(),
  site_display: z.string(),
  destination_url: z.string(),
  posting_state: catalogPostingStateSchema,
  freshness: freshnessStatusSchema,
  is_verified_opening: z.number().int(),
  pay_summary: z.string(),
  location: z.string(),
  schedule: z.string(),
  fit_summary: z.string(),
  fit_reasons_json: z.string(),
  rule_checks_json: z.string(),
  check_first_reasons_json: z.string(),
  dismissed_at: z.string().nullable(),
  dismissed_reason: z.string().nullable(),
  checked_at: z.string(),
  updated_at: z.string(),
});

const searchRunRowSchema = z.object({
  id: z.string(),
  payload_hash: z.string(),
  searched_at: z.string(),
  response_json: z.string(),
});

const lastSearchRowSchema = z.object({
  searched_at: z.string(),
});

const snapshotRowSchema = z.object({
  id: z.string(),
  participant_id: z.string(),
  scope: snapshotScopeSchema,
  version: z.number().int().positive(),
  status: snapshotStatusSchema,
  profile_version: z.string(),
  selection_hash: z.string(),
  authorizes_completion: z.literal(0),
  handoff_prompt: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  reviewed_at: z.string().nullable(),
});

const snapshotItemRowSchema = z.object({
  snapshot_id: z.string(),
  participant_id: z.string(),
  record_id: z.string(),
  posting_id: z.string(),
  posting_version: z.string(),
  record_revision: z.number().int().positive(),
  title: z.string(),
  employer: z.string(),
  pay_summary: z.string(),
  location: z.string(),
  schedule: z.string(),
  disposition: snapshotItemDispositionSchema,
  original_disposition: snapshotItemDispositionSchema,
  reason: z.string(),
  checked_at: z.string(),
  position: z.number().int().nonnegative(),
});

const idempotencyRowSchema = z.object({
  operation_kind: z.string(),
  payload_hash: z.string(),
  response_json: z.string(),
});

type OpeningsOperationKind =
  | 'recheck_opening'
  | 'dismiss_opening'
  | 'restore_opening'
  | 'create_snapshot'
  | 'update_snapshot_item'
  | 'finalize_snapshot';

function compareCodeUnits(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, entryVal]) => entryVal !== undefined)
      .sort(([a], [b]) => compareCodeUnits(a, b));
    const sorted: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      sorted[k] = canonicalize(v);
    }
    return sorted;
  }
  return value;
}

function sha256Hex(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

function generateId(prefix: 'srch' | 'snap'): string {
  return `${prefix}_${randomBytes(10).toString('hex')}`;
}

function deriveChildOperationKey(
  baseKey: string,
  suffix: string,
): ReturnType<typeof parseOperationKey> {
  const digest = createHash('sha256').update(`${baseKey}:${suffix}`).digest('hex').slice(0, 24);
  return parseOperationKey(`op_${digest}`);
}

function computeSelectionHash(params: {
  readonly snapshotId: string;
  readonly scope: 'batch' | 'single';
  readonly version: number;
  readonly profileVersion: string;
  readonly included: readonly {
    readonly recordId: string;
    readonly postingId: string;
    readonly postingVersion: string;
    readonly recordRevision: number;
  }[];
}): string {
  const sortedIncluded = [...params.included].sort((a, b) =>
    compareCodeUnits(a.recordId, b.recordId),
  );
  return sha256Hex({
    snapshotId: params.snapshotId,
    scope: params.scope,
    version: params.version,
    profileVersion: params.profileVersion,
    included: sortedIncluded,
  });
}

function buildBoundHandoffPrompt(
  snapshotId: SnapshotId,
  version: number,
  scope: 'batch' | 'single',
  included: readonly ReadySetSnapshotItem[],
): string {
  if (scope === 'single') {
    const only = included[0];
    const titleLabel = only !== undefined ? `${only.title} at ${only.employer}` : 'the selected job';
    return `Fill the Tapjob practice form for my reviewed single-job snapshot ${snapshotId} (v${String(version)}): ${titleLabel}. Check the posting first and stop before completion for my explicit review on Tapjob.`;
  }
  const count = included.length;
  const noun = count === 1 ? '1 ready job' : `${String(count)} ready jobs`;
  return `Fill the Tapjob practice forms for my reviewed batch snapshot ${snapshotId} (v${String(version)}) covering exactly ${noun}. Do not add later discoveries or complete any simulation without my explicit approval on Tapjob.`;
}

function mapRecordStoreError(error: unknown): never {
  if (error instanceof OpeningsError) {
    throw error;
  }
  if (error instanceof RecordStoreError) {
    switch (error.code) {
      case 'NOT_FOUND':
        throw new OpeningsError('NOT_FOUND', error.message, 404);
      case 'INVALID_TRANSITION':
        throw new OpeningsError('INVALID_TRANSITION', error.message, 409);
      case 'IDEMPOTENCY_CONFLICT':
        throw new OpeningsError('IDEMPOTENCY_CONFLICT', error.message, 409);
      case 'STALE_REVISION':
      case 'DUPLICATE_POSTING':
      case 'DUPLICATE_EVENT_DEDUPE_KEY':
        throw new OpeningsError('SNAPSHOT_STALE', error.message, 409);
      case 'VALIDATION_ERROR':
        throw new OpeningsError('VALIDATION_ERROR', error.message, 400);
    }
  }
  if (error instanceof ZodError) {
    throw mapZodError(error);
  }
  throw error;
}

function toPlainValidationMessage(error: ZodError): string {
  const firstCustom = error.issues.find(
    (issue) =>
      issue.code === 'custom' &&
      issue.message.trim().length > 0 &&
      issue.message.length <= 200 &&
      !issue.message.includes('{') &&
      !issue.message.includes('['),
  );
  return firstCustom?.message ?? 'Check your request details and try again.';
}

function mapZodError(error: ZodError): OpeningsError {
  return new OpeningsError('VALIDATION_ERROR', toPlainValidationMessage(error), 400);
}

function resolveRecheckRoles(profile: MatchingProfileSnapshot): {
  readonly roles: readonly string[];
  readonly roleSource: RoleMatchSource;
} {
  if (profile.desiredRoles.length > 0) {
    return { roles: profile.desiredRoles, roleSource: 'desired' };
  }
  return { roles: [], roleSource: 'none' };
}

export interface OpeningsDismissHook {
  beforeDismissInTx(
    participantId: ParticipantId,
    recordId: RecordId,
    nowIso: string,
  ): (() => void) | null;
}

@Injectable()
export class OpeningsService implements OpeningsPublicInterface {
  private readonly db: DatabaseConnection['db'];
  private readonly freshnessWindowMs: number;
  private readonly dismissHooks = new Set<OpeningsDismissHook>();

  public constructor(
    @Inject(DATABASE_CONNECTION)
    connection: DatabaseConnection,
    private readonly records: RecordsService,
    @Inject(OPENINGS_PROFILE_READER)
    private readonly profileReader: ProfileReaderPort,
    @Inject(OPENINGS_CATALOG_PROVIDER)
    private readonly catalog: ControlledCatalogPort,
    @Inject(OPENINGS_CLOCK)
    private readonly clock: OpeningsClockPort,
    @Optional()
    @Inject(OPENINGS_FRESHNESS_WINDOW_MS)
    freshnessWindowMs?: number,
  ) {
    this.db = connection.db;
    this.freshnessWindowMs = freshnessWindowMs ?? DEFAULT_FRESHNESS_WINDOW_MS;
  }

  public registerDismissHook(hook: OpeningsDismissHook): () => void {
    this.dismissHooks.add(hook);
    return () => {
      this.dismissHooks.delete(hook);
    };
  }

  public searchAndSaveOpenings(
    participant: AuthenticatedParticipant,
    input: SearchOpeningsInput,
  ): SearchOpeningsResult {
    const validated = this.parseInput(searchOpeningsInputSchema, input);

    // Payload hash is derived strictly from the stable request payload (not mutable time or profile state)
    // so idempotent replays always return the original response before reading mutable state.
    const payloadHash = sha256Hex({
      participantId: participant.participantId,
      inferredRoles: validated.inferredRoles,
      candidatePostingIds: validated.candidatePostingIds,
      candidateUrls: validated.candidateUrls,
      allowStaleDiscovery: validated.allowStaleDiscovery ?? true,
    });

    return this.runImmediateTransaction((): SearchOpeningsResult => {
      const existingRun = this.findSearchRun(
        participant.participantId,
        validated.operationKey,
        payloadHash,
      );
      if (existingRun !== null) {
        return existingRun;
      }

      const profile = this.requireCompletedProfile(participant);
      const now = this.clock.now();
      const nowIso = now.toISOString();

      const candidatePostings = this.resolveCandidatePostings(
        validated.candidatePostingIds,
        validated.candidateUrls,
      );

      const hasExplicitDesiredRoles = profile.desiredRoles.length > 0;
      const suppliedInferredRoles = (validated.inferredRoles ?? [])
        .map((r) => r.trim())
        .filter((r) => r.length > 0);
      const effectiveRoles = hasExplicitDesiredRoles ? profile.desiredRoles : suppliedInferredRoles;
      const roleSource: RoleMatchSource = hasExplicitDesiredRoles
        ? 'desired'
        : suppliedInferredRoles.length > 0
          ? 'inferred'
          : 'none';

      if (effectiveRoles.length === 0) {
        const searchId = generateId('srch');
        const result = searchOpeningsResultSchema.parse({
          searchId,
          searchedAt: nowIso,
          profileVersion: profile.profileVersion,
          roleInferenceRequired: true,
          roleInferencePrompt: buildRoleInferencePrompt(profile),
          effectiveRoles: [],
          saved: [],
          counts: {
            ready: 0,
            checkFirst: 0,
            excludedMismatch: 0,
            skippedDismissed: 0,
            skippedAlreadyActive: 0,
          },
          excludedMismatches: [],
          authorizesApplication: false,
        });
        this.recordSearchRun(
          searchId,
          participant.participantId,
          validated.operationKey,
          payloadHash,
          profile.profileVersion,
          nowIso,
          result,
        );
        return result;
      }

      const allowStaleDiscovery = validated.allowStaleDiscovery ?? true;
      const savedItems: OpeningItem[] = [];
      const excludedMismatches: ExcludedMismatch[] = [];
      let readyCount = 0;
      let checkFirstCount = 0;
      let skippedDismissed = 0;
      let skippedAlreadyActive = 0;

      for (const rawPosting of candidatePostings) {
        const posting = controlledCatalogPostingSchema.parse(rawPosting);
        if (!matchesEffectiveRoles(posting, effectiveRoles)) {
          continue;
        }

        const evaluation = evaluateOpeningAgainstProfile(
          posting,
          profile,
          effectiveRoles,
          now,
          this.freshnessWindowMs,
          roleSource,
        );

        const existingRecord = this.records.getRecordByPosting(
          participant.participantId,
          posting.postingId,
        );

        if (existingRecord !== null) {
          if (existingRecord.status === 'dismissed') {
            skippedDismissed += 1;
            continue;
          }
          if (existingRecord.status !== 'ready' && existingRecord.status !== 'check_first') {
            skippedAlreadyActive += 1;
            continue;
          }

          const nextStatus: 'ready' | 'check_first' =
            evaluation.eligibility === 'ready' ? 'ready' : 'check_first';
          const effectiveCheckFirstReasons =
            evaluation.eligibility === 'mismatch'
              ? [...evaluation.mismatchReasons, ...evaluation.checkFirstReasons]
              : [...evaluation.checkFirstReasons];

          // Compare stable semantic evidence so harmless repeat searches do not bump
          // unchanged committed record revisions or invalidate pending draft snapshots.
          if (
            this.isSemanticEvaluationUnchanged(
              existingRecord,
              posting,
              profile,
              evaluation,
              nextStatus,
              effectiveCheckFirstReasons,
              now,
            )
          ) {
            if (evaluation.eligibility === 'mismatch') {
              excludedMismatches.push({
                postingId: posting.postingId,
                title: posting.title,
                employer: posting.employer,
                reasons: [...evaluation.mismatchReasons],
              });
            } else {
              skippedAlreadyActive += 1;
              const existingItem = this.buildOpeningItem(existingRecord, profile, now);
              savedItems.push(existingItem);
              if (existingItem.status === 'ready') {
                readyCount += 1;
              } else {
                checkFirstCount += 1;
              }
            }
            continue;
          }

          const eventType =
            existingRecord.status === 'check_first' && nextStatus === 'ready'
              ? 'lead_verified'
              : 'lead_rechecked';

          const mutated = this.records.transitionRecord({
            participantId: participant.participantId,
            recordId: existingRecord.id,
            expectedRevision: existingRecord.revision,
            eventType,
            toStatus: nextStatus,
            operationKey: deriveChildOperationKey(
              validated.operationKey,
              `recheck:${posting.postingId}:${posting.postingVersion}`,
            ),
            postingVersion: posting.postingVersion,
            title: posting.title,
            employer: posting.employer,
            fitSummary: evaluation.fitSummary,
            lastCheckedAt: nowIso,
            metadata: {
              source: posting.source,
              profileVersion: profile.profileVersion,
              freshness: evaluation.freshness,
              eligibility: evaluation.eligibility,
            },
          });

          this.upsertEvaluationRow({
            record: mutated.record,
            posting,
            profile,
            evaluation,
            checkFirstReasons: effectiveCheckFirstReasons,
            dismissedAt: null,
            dismissedReason: null,
            checkedAt: nowIso,
          });

          const item = this.buildOpeningItem(mutated.record, profile, now);
          if (evaluation.eligibility === 'mismatch') {
            excludedMismatches.push({
              postingId: posting.postingId,
              title: posting.title,
              employer: posting.employer,
              reasons: [...evaluation.mismatchReasons],
            });
          } else {
            savedItems.push(item);
            if (item.status === 'ready') {
              readyCount += 1;
            } else {
              checkFirstCount += 1;
            }
          }
          continue;
        }

        if (evaluation.eligibility === 'mismatch') {
          excludedMismatches.push({
            postingId: posting.postingId,
            title: posting.title,
            employer: posting.employer,
            reasons: [...evaluation.mismatchReasons],
          });
          continue;
        }

        if (!evaluation.isFresh && !allowStaleDiscovery) {
          excludedMismatches.push({
            postingId: posting.postingId,
            title: posting.title,
            employer: posting.employer,
            reasons: ['Stale posting skipped because allowStaleDiscovery is false.'],
          });
          continue;
        }

        const initialStatus: 'ready' | 'check_first' =
          evaluation.eligibility === 'ready' ? 'ready' : 'check_first';

        const created = this.records.saveLead({
          participantId: participant.participantId,
          postingId: posting.postingId,
          postingVersion: posting.postingVersion,
          title: posting.title,
          employer: posting.employer,
          status: initialStatus,
          source: posting.source,
          operationKey: deriveChildOperationKey(
            validated.operationKey,
            `save:${posting.postingId}:${posting.postingVersion}`,
          ),
          fitSummary: evaluation.fitSummary,
          lastCheckedAt: nowIso,
          metadata: {
            source: posting.source,
            profileVersion: profile.profileVersion,
            freshness: evaluation.freshness,
            postingState: posting.state,
          },
        });

        this.upsertEvaluationRow({
          record: created.record,
          posting,
          profile,
          evaluation,
          checkFirstReasons: [...evaluation.checkFirstReasons],
          dismissedAt: null,
          dismissedReason: null,
          checkedAt: nowIso,
        });

        const item = this.buildOpeningItem(created.record, profile, now);
        savedItems.push(item);
        if (item.status === 'ready') {
          readyCount += 1;
        } else {
          checkFirstCount += 1;
        }
      }

      const searchId = generateId('srch');
      const result = searchOpeningsResultSchema.parse({
        searchId,
        searchedAt: nowIso,
        profileVersion: profile.profileVersion,
        roleInferenceRequired: false,
        roleInferencePrompt: null,
        effectiveRoles,
        saved: savedItems,
        counts: {
          ready: readyCount,
          checkFirst: checkFirstCount,
          excludedMismatch: excludedMismatches.length,
          skippedDismissed,
          skippedAlreadyActive,
        },
        excludedMismatches,
        authorizesApplication: false,
      });

      this.recordSearchRun(
        searchId,
        participant.participantId,
        validated.operationKey,
        payloadHash,
        profile.profileVersion,
        nowIso,
        result,
      );

      return result;
    });
  }

  public listOpenings(
    participant: AuthenticatedParticipant,
    filter: OpeningsFilter = 'all',
  ): OpeningListResponse {
    const profile = this.profileReader.getLatestProfile(participant);
    const now = this.clock.now();
    const activeRecords = this.records.listRecords(participant.participantId, {
      statuses: ['ready', 'check_first'],
    });
    const dismissedRecords = this.records.listRecords(participant.participantId, {
      statuses: ['dismissed'],
    });

    const allItems = activeRecords
      .map((record) => this.buildOpeningItem(record, profile, now))
      .sort((a, b) => {
        if (a.status !== b.status) {
          return a.status === 'ready' ? -1 : 1;
        }
        return compareCodeUnits(a.postingId, b.postingId);
      });

    const readyCount = allItems.filter((item) => item.status === 'ready').length;
    const checkFirstCount = allItems.filter((item) => item.status === 'check_first').length;

    const filtered =
      filter === 'all' ? allItems : allItems.filter((item) => item.status === filter);

    const lastSearchRow = this.db
      .prepare(
        `SELECT searched_at FROM opening_search_runs
         WHERE participant_id = ?
         ORDER BY searched_at DESC
         LIMIT 1`,
      )
      .get(participant.participantId);

    const lastSearchedAt =
      lastSearchRow === undefined ? null : lastSearchRowSchema.parse(lastSearchRow).searched_at;

    return openingListResponseSchema.parse({
      openings: filtered,
      dismissedCount: dismissedRecords.length,
      readyCount,
      checkFirstCount,
      lastSearchedAt,
      profileSetupComplete: profile !== null,
      profile:
        profile === null
          ? null
          : {
              profileVersion: profile.profileVersion,
              firstName: profile.firstName,
              desiredRoles: profile.desiredRoles,
              ...(profile.desiredRolesText !== undefined
                ? { desiredRolesText: profile.desiredRolesText }
                : {}),
              mustHaves: profile.mustHaves,
              location: profile.location,
              resumeFilename: profile.resumeFilename,
            },
    });
  }

  public listDismissedOpenings(participant: AuthenticatedParticipant): DismissedOpeningsResponse {
    const profile = this.profileReader.getLatestProfile(participant);
    const now = this.clock.now();
    const dismissedRecords = this.records.listRecords(participant.participantId, {
      statuses: ['dismissed'],
    });

    const items = dismissedRecords.map((record) => this.buildOpeningItem(record, profile, now));
    return dismissedOpeningsResponseSchema.parse({ dismissed: items });
  }

  public getOpeningDetail(participant: AuthenticatedParticipant, recordId: RecordId): OpeningItem {
    const profile = this.profileReader.getLatestProfile(participant);
    const now = this.clock.now();
    const record = this.records.getRecordById(participant.participantId, recordId);
    if (
      record === null ||
      (record.status !== 'ready' &&
        record.status !== 'check_first' &&
        record.status !== 'dismissed')
    ) {
      throw new OpeningsError('NOT_FOUND', `Opening ${recordId} was not found`, 404);
    }
    return this.buildOpeningItem(record, profile, now);
  }

  public recheckOpening(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    input: OpeningMutationInput,
  ): OpeningItem {
    const validated = this.parseInput(openingMutationInputSchema, input);
    const payloadHash = sha256Hex({
      participantId: participant.participantId,
      recordId,
    });

    return this.runImmediateTransaction((): OpeningItem => {
      const replayed = this.findOperationIdempotency(
        participant.participantId,
        validated.operationKey,
        'recheck_opening',
        payloadHash,
        openingItemSchema,
      );
      if (replayed !== null) {
        return replayed;
      }

      const profile = this.requireCompletedProfile(participant);
      const record = this.records.getRecordById(participant.participantId, recordId);
      if (record === null || (record.status !== 'ready' && record.status !== 'check_first')) {
        throw new OpeningsError('NOT_FOUND', `Active opening ${recordId} was not found`, 404);
      }

      const posting = this.catalog.getPostingById(record.postingId);
      const now = this.clock.now();
      const nowIso = now.toISOString();

      let item: OpeningItem;
      if (posting === null) {
        const mutated = this.records.transitionRecord({
          participantId: participant.participantId,
          recordId: record.id,
          expectedRevision: record.revision,
          eventType: 'lead_rechecked',
          toStatus: 'check_first',
          operationKey: deriveChildOperationKey(validated.operationKey, `recheck-missing:${record.id}`),
          lastCheckedAt: nowIso,
          metadata: { reason: 'posting_removed_from_controlled_catalog' },
        });
        this.markEvaluationUnavailable(mutated.record, profile, nowIso, [
          'This posting is no longer available in the controlled catalog.',
        ]);
        item = this.buildOpeningItem(mutated.record, profile, now);
      } else {
        const { roles, roleSource } = resolveRecheckRoles(profile);
        const evaluation = evaluateOpeningAgainstProfile(
          posting,
          profile,
          roles,
          now,
          this.freshnessWindowMs,
          roleSource,
        );

        const nextStatus: 'ready' | 'check_first' =
          evaluation.eligibility === 'ready' ? 'ready' : 'check_first';
        const eventType =
          record.status === 'check_first' && nextStatus === 'ready'
            ? 'lead_verified'
            : 'lead_rechecked';

        const mutated = this.records.transitionRecord({
          participantId: participant.participantId,
          recordId: record.id,
          expectedRevision: record.revision,
          eventType,
          toStatus: nextStatus,
          operationKey: deriveChildOperationKey(validated.operationKey, `recheck:${record.id}`),
          postingVersion: posting.postingVersion,
          title: posting.title,
          employer: posting.employer,
          fitSummary: evaluation.fitSummary,
          lastCheckedAt: nowIso,
          metadata: {
            source: posting.source,
            profileVersion: profile.profileVersion,
            freshness: evaluation.freshness,
            eligibility: evaluation.eligibility,
          },
        });

        const combinedCheckFirstReasons =
          evaluation.eligibility === 'mismatch'
            ? [...evaluation.mismatchReasons, ...evaluation.checkFirstReasons]
            : [...evaluation.checkFirstReasons];

        this.upsertEvaluationRow({
          record: mutated.record,
          posting,
          profile,
          evaluation,
          checkFirstReasons: combinedCheckFirstReasons,
          dismissedAt: null,
          dismissedReason: null,
          checkedAt: nowIso,
        });

        item = this.buildOpeningItem(mutated.record, profile, now);
      }

      this.storeOperationIdempotency(
        participant.participantId,
        validated.operationKey,
        'recheck_opening',
        payloadHash,
        recordId,
        item,
        nowIso,
      );
      return item;
    });
  }

  public dismissOpening(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    input: OpeningMutationInput,
  ): OpeningItem {
    const validated = this.parseInput(openingMutationInputSchema, input);
    const reason = validated.reason ?? 'Dismissed from Openings';
    const payloadHash = sha256Hex({
      participantId: participant.participantId,
      recordId,
      reason,
    });

    const postCommitCallbacks: (() => void)[] = [];
    const dismissedItem = this.runImmediateTransaction((): OpeningItem => {
      const replayed = this.findOperationIdempotency(
        participant.participantId,
        validated.operationKey,
        'dismiss_opening',
        payloadHash,
        openingItemSchema,
      );
      if (replayed !== null) {
        return replayed;
      }

      const profile = this.requireCompletedProfile(participant);
      const record = this.records.getRecordById(participant.participantId, recordId);
      if (record === null) {
        throw new OpeningsError('NOT_FOUND', `Opening ${recordId} was not found`, 404);
      }

      if (
        record.status !== 'ready' &&
        record.status !== 'check_first' &&
        record.status !== 'needs_you'
      ) {
        throw new OpeningsError(
          'INVALID_TRANSITION',
          `Cannot dismiss opening ${recordId} while its status is ${record.status}.`,
          409,
        );
      }

      const now = this.clock.now();
      const nowIso = now.toISOString();

      for (const hook of this.dismissHooks) {
        const afterCommit = hook.beforeDismissInTx(participant.participantId, record.id, nowIso);
        if (afterCommit !== null) {
          postCommitCallbacks.push(afterCommit);
        }
      }

      const mutated = this.records.transitionRecord({
        participantId: participant.participantId,
        recordId: record.id,
        expectedRevision: record.revision,
        eventType: 'lead_dismissed',
        toStatus: 'dismissed',
        operationKey: deriveChildOperationKey(validated.operationKey, `dismiss:${record.id}`),
        metadata: { reason },
      });

      this.db
        .prepare(
          `UPDATE opening_evaluations
           SET dismissed_at = COALESCE(dismissed_at, ?),
               dismissed_reason = ?,
               updated_at = ?
           WHERE record_id = ? AND participant_id = ?`,
        )
        .run(nowIso, reason, nowIso, mutated.record.id, participant.participantId);

      const item = this.buildOpeningItem(mutated.record, profile, now);
      this.storeOperationIdempotency(
        participant.participantId,
        validated.operationKey,
        'dismiss_opening',
        payloadHash,
        recordId,
        item,
        nowIso,
      );
      return item;
    });
    for (const cb of postCommitCallbacks) {
      cb();
    }
    return dismissedItem;
  }

  public restoreOpening(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    input: OpeningMutationInput,
  ): OpeningItem {
    const validated = this.parseInput(openingMutationInputSchema, input);
    const payloadHash = sha256Hex({
      participantId: participant.participantId,
      recordId,
    });

    return this.runImmediateTransaction((): OpeningItem => {
      const replayed = this.findOperationIdempotency(
        participant.participantId,
        validated.operationKey,
        'restore_opening',
        payloadHash,
        openingItemSchema,
      );
      if (replayed !== null) {
        return replayed;
      }

      const profile = this.requireCompletedProfile(participant);
      const record = this.records.getRecordById(participant.participantId, recordId);
      if (record === null) {
        throw new OpeningsError('NOT_FOUND', `Opening ${recordId} was not found`, 404);
      }

      // Restore strictly operates on dismissed openings only.
      if (record.status !== 'dismissed') {
        throw new OpeningsError(
          'INVALID_TRANSITION',
          `Only dismissed openings can be restored (current status: ${record.status}).`,
          409,
        );
      }

      const now = this.clock.now();
      const nowIso = now.toISOString();

      const mutated = this.records.transitionRecord({
        participantId: participant.participantId,
        recordId: record.id,
        expectedRevision: record.revision,
        eventType: 'lead_restored',
        toStatus: 'check_first',
        operationKey: deriveChildOperationKey(validated.operationKey, `restore:${record.id}`),
        metadata: { restored: true },
      });

      this.db
        .prepare(
          `UPDATE opening_evaluations
           SET dismissed_at = NULL,
               dismissed_reason = NULL,
               is_verified_opening = 0,
               freshness = 'stale',
               check_first_reasons_json = ?,
               updated_at = ?
           WHERE record_id = ? AND participant_id = ?`,
        )
        .run(
          JSON.stringify([
            'Restored from Dismissed. Run a fresh check against the current fixture and profile before applying.',
          ]),
          nowIso,
          mutated.record.id,
          participant.participantId,
        );

      const item = this.buildOpeningItem(mutated.record, profile, now);
      this.storeOperationIdempotency(
        participant.participantId,
        validated.operationKey,
        'restore_opening',
        payloadHash,
        recordId,
        item,
        nowIso,
      );
      return item;
    });
  }

  public createReadySetSnapshot(
    participant: AuthenticatedParticipant,
    input: CreateReadySetSnapshotInput,
  ): ReadySetSnapshot {
    const validated = this.parseInput(createReadySetSnapshotInputSchema, input);
    const payloadHash = sha256Hex({
      participantId: participant.participantId,
      scope: validated.scope,
      recordId: validated.recordId,
    });

    return this.runImmediateTransaction((): ReadySetSnapshot => {
      const replayed = this.findOperationIdempotency(
        participant.participantId,
        validated.operationKey,
        'create_snapshot',
        payloadHash,
        readySetSnapshotSchema,
      );
      if (replayed !== null) {
        return replayed;
      }

      const profile = this.requireCompletedProfile(participant);
      const now = this.clock.now();
      const nowIso = now.toISOString();

      interface SnapshotDraftEntry {
        readonly record: ApplicationRecord;
        readonly paySummary: string;
        readonly location: string;
        readonly schedule: string;
        readonly disposition: SnapshotItemDisposition;
        readonly reason: string;
        readonly checkedAt: string;
      }

      const entries: SnapshotDraftEntry[] = [];

      if (validated.scope === 'single') {
        const targetRecordId = validated.recordId;
        if (targetRecordId === undefined) {
          throw new OpeningsError('VALIDATION_ERROR', 'Single-job snapshot requires recordId', 400);
        }

        const existing = this.records.getRecordById(participant.participantId, targetRecordId);
        if (existing === null) {
          throw new OpeningsError('NOT_FOUND', `Opening ${targetRecordId} was not found`, 404);
        }
        if (existing.status !== 'ready' && existing.status !== 'check_first') {
          throw new OpeningsError(
            'NOT_READY_FOR_SINGLE_SCOPE',
            `Opening ${existing.title} is currently ${existing.status} and cannot be added to a ready-set snapshot.`,
            409,
          );
        }

        const rechecked = this.recheckRecordForSnapshot(
          participant.participantId,
          existing,
          profile,
          now,
          deriveChildOperationKey(validated.operationKey, `single-recheck:${existing.id}`),
        );

        if (
          rechecked.disposition === 'excluded_mismatch' ||
          rechecked.disposition === 'excluded_closed'
        ) {
          throw new OpeningsError('HARD_RULE_MISMATCH', rechecked.reason, 422, {
            recordId: existing.id,
            disposition: rechecked.disposition,
          });
        }

        if (rechecked.disposition !== 'included') {
          throw new OpeningsError('NOT_READY_FOR_SINGLE_SCOPE', rechecked.reason, 422, {
            recordId: existing.id,
            disposition: rechecked.disposition,
          });
        }

        entries.push(rechecked);
      } else {
        const candidates = this.records
          .listRecords(participant.participantId, { statuses: ['ready', 'check_first'] })
          .sort((a, b) => compareCodeUnits(a.postingId, b.postingId));

        for (const candidate of candidates) {
          if (candidate.status === 'ready') {
            const rechecked = this.recheckRecordForSnapshot(
              participant.participantId,
              candidate,
              profile,
              now,
              deriveChildOperationKey(validated.operationKey, `batch-recheck:${candidate.id}`),
            );
            entries.push(rechecked);
          } else {
            const evalItem = this.buildOpeningItem(candidate, profile, now);
            const reason =
              evalItem.checkFirstReasons[0] ??
              'Needs a check first before it can be included in a ready-set snapshot.';
            entries.push({
              record: candidate,
              paySummary: evalItem.paySummary,
              location: evalItem.location,
              schedule: evalItem.schedule,
              disposition: 'excluded_check_first',
              reason,
              checkedAt: evalItem.checkedAt,
            });
          }
        }
      }

      const snapshotId = parseSnapshotId(generateId('snap'));

      const includedForHash = entries
        .filter((entry) => entry.disposition === 'included')
        .map((entry) => ({
          recordId: entry.record.id,
          postingId: entry.record.postingId,
          postingVersion: entry.record.postingVersion,
          recordRevision: entry.record.revision,
        }));

      const selectionHash = computeSelectionHash({
        snapshotId,
        scope: validated.scope,
        version: 1,
        profileVersion: profile.profileVersion,
        included: includedForHash,
      });

      this.db
        .prepare(
          `INSERT INTO ready_set_snapshots (
            id, participant_id, scope, version, status, profile_version,
            selection_hash, authorizes_completion, handoff_prompt,
            created_at, updated_at, reviewed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, NULL)`,
        )
        .run(
          snapshotId,
          participant.participantId,
          validated.scope,
          1,
          'draft',
          profile.profileVersion,
          selectionHash,
          nowIso,
          nowIso,
        );

      const insertItem = this.db.prepare(
        `INSERT INTO ready_set_snapshot_items (
          snapshot_id, participant_id, record_id, posting_id, posting_version,
          record_revision, title, employer, pay_summary, location, schedule,
          disposition, original_disposition, reason, checked_at, position
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      entries.forEach((entry, index) => {
        insertItem.run(
          snapshotId,
          participant.participantId,
          entry.record.id,
          entry.record.postingId,
          entry.record.postingVersion,
          entry.record.revision,
          entry.record.title,
          entry.record.employer,
          entry.paySummary,
          entry.location,
          entry.schedule,
          entry.disposition,
          entry.disposition,
          entry.reason,
          entry.checkedAt,
          index,
        );
      });

      const snapshot = this.loadSnapshotInternal(participant.participantId, snapshotId);
      this.storeOperationIdempotency(
        participant.participantId,
        validated.operationKey,
        'create_snapshot',
        payloadHash,
        snapshotId,
        snapshot,
        nowIso,
      );
      return snapshot;
    });
  }

  public getReadySetSnapshot(
    participant: AuthenticatedParticipant,
    snapshotId: SnapshotId,
  ): ReadySetSnapshot {
    return this.loadSnapshotInternal(participant.participantId, snapshotId);
  }

  public updateReadySetSnapshotItem(
    participant: AuthenticatedParticipant,
    snapshotId: SnapshotId,
    input: UpdateSnapshotItemInput,
  ): ReadySetSnapshot {
    const validated = this.parseInput(updateSnapshotItemInputSchema, input);
    const payloadHash = sha256Hex({
      participantId: participant.participantId,
      snapshotId,
      expectedVersion: validated.expectedVersion,
      recordId: validated.recordId,
      action: validated.action,
    });

    return this.runImmediateTransaction((): ReadySetSnapshot => {
      const replayed = this.findOperationIdempotency(
        participant.participantId,
        validated.operationKey,
        'update_snapshot_item',
        payloadHash,
        readySetSnapshotSchema,
      );
      if (replayed !== null) {
        return replayed;
      }

      const profile = this.requireCompletedProfile(participant);
      const currentSnapshot = this.loadSnapshotInternal(participant.participantId, snapshotId);
      if (currentSnapshot.status !== 'draft') {
        throw new OpeningsError(
          'SNAPSHOT_ALREADY_REVIEWED',
          `Snapshot ${snapshotId} is ${currentSnapshot.status} and can no longer be edited.`,
          409,
        );
      }
      if (currentSnapshot.version !== validated.expectedVersion) {
        throw new OpeningsError(
          'STALE_SNAPSHOT_VERSION',
          `Expected snapshot version ${String(validated.expectedVersion)}, found ${String(currentSnapshot.version)}`,
          409,
        );
      }

      const targetItem = [
        ...currentSnapshot.included,
        ...currentSnapshot.leftOut,
        ...currentSnapshot.excluded,
      ].find((item) => item.recordId === validated.recordId);

      if (targetItem === undefined) {
        throw new OpeningsError(
          'NOT_FOUND',
          `Opening ${validated.recordId} is not part of snapshot ${snapshotId}`,
          404,
        );
      }

      const now = this.clock.now();
      const nowIso = now.toISOString();

      let nextDisposition: SnapshotItemDisposition;
      let nextReason: string;
      let nextRecordRevision = targetItem.recordRevision;
      let nextPostingVersion = targetItem.postingVersion;
      let nextTitle = targetItem.title;
      let nextEmployer = targetItem.employer;
      let nextPaySummary = targetItem.paySummary;
      let nextLocation = targetItem.location;
      let nextSchedule = targetItem.schedule;
      let nextCheckedAt = targetItem.checkedAt;

      if (validated.action === 'not_now') {
        if (targetItem.disposition !== 'included') {
          throw new OpeningsError(
            'VALIDATION_ERROR',
            'Only an included ready job can be marked Not now.',
            400,
          );
        }
        nextDisposition = 'not_now';
        nextReason = 'Not now. It stays in Openings and comes back in your next batch.';
      } else if (validated.action === 'dismiss_job') {
        if (targetItem.disposition !== 'included' && targetItem.disposition !== 'not_now') {
          throw new OpeningsError(
            'VALIDATION_ERROR',
            'Only an included or skipped job in this review can be dismissed here.',
            400,
          );
        }
        const record = this.records.getRecordById(participant.participantId, validated.recordId);
        if (record === null) {
          throw new OpeningsError('NOT_FOUND', `Opening ${validated.recordId} was not found`, 404);
        }
        if (
          record.status !== 'ready' &&
          record.status !== 'check_first' &&
          record.status !== 'needs_you'
        ) {
          throw new OpeningsError(
            'INVALID_TRANSITION',
            `Cannot dismiss opening ${validated.recordId} while its status is ${record.status}.`,
            409,
          );
        }

        const dismissed = this.records.transitionRecord({
          participantId: participant.participantId,
          recordId: record.id,
          expectedRevision: record.revision,
          eventType: 'lead_dismissed',
          toStatus: 'dismissed',
          operationKey: deriveChildOperationKey(
            validated.operationKey,
            `snap-dismiss:${snapshotId}:${validated.recordId}`,
          ),
          metadata: { reason: 'Dismissed during ready-set review' },
        });
        this.db
          .prepare(
            `UPDATE opening_evaluations
             SET dismissed_at = COALESCE(dismissed_at, ?),
                 dismissed_reason = ?,
                 updated_at = ?
             WHERE record_id = ? AND participant_id = ?`,
          )
          .run(
            nowIso,
            'Dismissed during ready-set review',
            nowIso,
            dismissed.record.id,
            participant.participantId,
          );

        nextDisposition = 'dismissed';
        nextReason = "Dismissed. Tapjob won't show it again unless you put it back.";
        nextRecordRevision = dismissed.record.revision;
      } else {
        // Undo
        if (targetItem.disposition !== 'not_now' && targetItem.disposition !== 'dismissed') {
          throw new OpeningsError(
            'VALIDATION_ERROR',
            'Only a job marked Not now or Dismissed during this review can be undone.',
            400,
          );
        }

        let currentRecord = this.records.getRecordById(
          participant.participantId,
          validated.recordId,
        );
        if (currentRecord === null) {
          throw new OpeningsError('NOT_FOUND', `Opening ${validated.recordId} was not found`, 404);
        }

        if (targetItem.disposition === 'dismissed') {
          if (currentRecord.status !== 'dismissed') {
            throw new OpeningsError(
              'INVALID_TRANSITION',
              `Cannot undo dismissal because opening ${validated.recordId} is currently ${currentRecord.status}.`,
              409,
            );
          }
          const restored = this.records.transitionRecord({
            participantId: participant.participantId,
            recordId: currentRecord.id,
            expectedRevision: currentRecord.revision,
            eventType: 'lead_restored',
            toStatus: 'check_first',
            operationKey: deriveChildOperationKey(
              validated.operationKey,
              `snap-restore:${snapshotId}:${validated.recordId}`,
            ),
            metadata: { restored: true },
          });
          this.db
            .prepare(
              `UPDATE opening_evaluations
               SET dismissed_at = NULL,
                   dismissed_reason = NULL,
                   is_verified_opening = 0,
                   freshness = 'stale',
                   updated_at = ?
               WHERE record_id = ? AND participant_id = ?`,
            )
            .run(nowIso, restored.record.id, participant.participantId);
          currentRecord = restored.record;
        }

        // Fresh check of current fixture and latest profile before restoring to included.
        const rechecked = this.recheckRecordForSnapshot(
          participant.participantId,
          currentRecord,
          profile,
          now,
          deriveChildOperationKey(
            validated.operationKey,
            `undo-recheck:${snapshotId}:${validated.recordId}`,
          ),
        );

        nextRecordRevision = rechecked.record.revision;
        nextPostingVersion = rechecked.record.postingVersion;
        nextTitle = rechecked.record.title;
        nextEmployer = rechecked.record.employer;
        nextPaySummary = rechecked.paySummary;
        nextLocation = rechecked.location;
        nextSchedule = rechecked.schedule;
        nextCheckedAt = rechecked.checkedAt;

        const factsChanged =
          nextPostingVersion !== targetItem.postingVersion ||
          nextTitle !== targetItem.title ||
          nextEmployer !== targetItem.employer ||
          nextPaySummary !== targetItem.paySummary ||
          nextLocation !== targetItem.location ||
          nextSchedule !== targetItem.schedule;

        if (rechecked.disposition === 'included' && factsChanged) {
          // Do not keep old displayed facts with a new version; update displayed facts
          // consistently and exclude so the participant starts a fresh review of changed facts.
          nextDisposition = 'excluded_check_first';
          nextReason = `Posting details changed since this snapshot was created (updated to ${nextPostingVersion}). Start a fresh review to inspect the updated opening.`;
        } else {
          nextDisposition = rechecked.disposition;
          nextReason = rechecked.reason;
        }
      }

      this.db
        .prepare(
          `UPDATE ready_set_snapshot_items
           SET disposition = ?,
               reason = ?,
               record_revision = ?,
               posting_version = ?,
               title = ?,
               employer = ?,
               pay_summary = ?,
               location = ?,
               schedule = ?,
               checked_at = ?
           WHERE snapshot_id = ? AND participant_id = ? AND record_id = ?`,
        )
        .run(
          nextDisposition,
          nextReason,
          nextRecordRevision,
          nextPostingVersion,
          nextTitle,
          nextEmployer,
          nextPaySummary,
          nextLocation,
          nextSchedule,
          nextCheckedAt,
          snapshotId,
          participant.participantId,
          validated.recordId,
        );

      const nextVersion = currentSnapshot.version + 1;
      const allItemRows = this.db
        .prepare(
          `SELECT * FROM ready_set_snapshot_items
           WHERE snapshot_id = ? AND participant_id = ?
           ORDER BY position ASC`,
        )
        .all(snapshotId, participant.participantId)
        .map((r) => snapshotItemRowSchema.parse(r));

      const includedForHash = allItemRows
        .filter((item) => item.disposition === 'included')
        .map((item) => ({
          recordId: item.record_id,
          postingId: item.posting_id,
          postingVersion: item.posting_version,
          recordRevision: item.record_revision,
        }));

      const nextSelectionHash = computeSelectionHash({
        snapshotId,
        scope: currentSnapshot.scope,
        version: nextVersion,
        profileVersion: currentSnapshot.profileVersion,
        included: includedForHash,
      });

      const updateRes = this.db
        .prepare(
          `UPDATE ready_set_snapshots
           SET version = ?,
               selection_hash = ?,
               updated_at = ?
           WHERE id = ? AND participant_id = ? AND version = ?`,
        )
        .run(
          nextVersion,
          nextSelectionHash,
          nowIso,
          snapshotId,
          participant.participantId,
          currentSnapshot.version,
        );

      if (updateRes.changes !== 1) {
        throw new OpeningsError(
          'STALE_SNAPSHOT_VERSION',
          `Concurrent modification detected on snapshot ${snapshotId}`,
          409,
        );
      }

      const updated = this.loadSnapshotInternal(participant.participantId, snapshotId);
      this.storeOperationIdempotency(
        participant.participantId,
        validated.operationKey,
        'update_snapshot_item',
        payloadHash,
        snapshotId,
        updated,
        nowIso,
      );
      return updated;
    });
  }

  public finalizeReadySetSnapshot(
    participant: AuthenticatedParticipant,
    snapshotId: SnapshotId,
    input: FinalizeReadySetSnapshotInput,
  ): ReadySetSnapshot {
    const validated = this.parseInput(finalizeReadySetSnapshotInputSchema, input);
    const payloadHash = sha256Hex({
      participantId: participant.participantId,
      snapshotId,
      expectedVersion: validated.expectedVersion,
    });

    return this.runImmediateTransaction((): ReadySetSnapshot => {
      const replayed = this.findOperationIdempotency(
        participant.participantId,
        validated.operationKey,
        'finalize_snapshot',
        payloadHash,
        readySetSnapshotSchema,
      );
      if (replayed !== null) {
        return replayed;
      }

      const profile = this.requireCompletedProfile(participant);
      const currentSnapshot = this.loadSnapshotInternal(participant.participantId, snapshotId);
      if (currentSnapshot.status !== 'draft') {
        throw new OpeningsError(
          'SNAPSHOT_ALREADY_REVIEWED',
          `Snapshot ${snapshotId} is already ${currentSnapshot.status}.`,
          409,
        );
      }
      if (currentSnapshot.version !== validated.expectedVersion) {
        throw new OpeningsError(
          'STALE_SNAPSHOT_VERSION',
          `Expected snapshot version ${String(validated.expectedVersion)}, found ${String(currentSnapshot.version)}`,
          409,
        );
      }
      if (currentSnapshot.includedCount === 0) {
        throw new OpeningsError(
          'EMPTY_SELECTION',
          'Cannot finalize an empty ready-set snapshot. Include at least one ready job.',
          422,
        );
      }

      const now = this.clock.now();
      const nowIso = now.toISOString();

      // Revalidate stable semantic evidence & freshness, then bind the actual current
      // committed record revision transactionally inside this IMMEDIATE transaction.
      const boundRevisions = this.validateIncludedItemsAgainstCurrentState(
        participant.participantId,
        currentSnapshot,
        profile,
        now,
      );

      for (const [recordId, currentRevision] of boundRevisions) {
        this.db
          .prepare(
            `UPDATE ready_set_snapshot_items
             SET record_revision = ?
             WHERE snapshot_id = ? AND participant_id = ? AND record_id = ?`,
          )
          .run(currentRevision, snapshotId, participant.participantId, recordId);
      }

      // Supersede any older finalized reviews for this participant so only the latest
      // confirmed handoff remains active.
      this.db
        .prepare(
          `UPDATE ready_set_snapshots
           SET status = 'superseded',
               updated_at = ?
           WHERE participant_id = ? AND status = 'reviewed' AND id != ?`,
        )
        .run(nowIso, participant.participantId, snapshotId);

      const nextVersion = currentSnapshot.version + 1;
      const selectionHash = computeSelectionHash({
        snapshotId,
        scope: currentSnapshot.scope,
        version: nextVersion,
        profileVersion: currentSnapshot.profileVersion,
        included: currentSnapshot.included.map((item) => ({
          recordId: item.recordId,
          postingId: item.postingId,
          postingVersion: item.postingVersion,
          recordRevision: boundRevisions.get(item.recordId) ?? item.recordRevision,
        })),
      });

      const handoffPrompt = buildBoundHandoffPrompt(
        snapshotId,
        nextVersion,
        currentSnapshot.scope,
        currentSnapshot.included,
      );

      const updateRes = this.db
        .prepare(
          `UPDATE ready_set_snapshots
           SET status = 'reviewed',
               version = ?,
               selection_hash = ?,
               handoff_prompt = ?,
               reviewed_at = ?,
               updated_at = ?
           WHERE id = ? AND participant_id = ? AND version = ?`,
        )
        .run(
          nextVersion,
          selectionHash,
          handoffPrompt,
          nowIso,
          nowIso,
          snapshotId,
          participant.participantId,
          currentSnapshot.version,
        );

      if (updateRes.changes !== 1) {
        throw new OpeningsError(
          'STALE_SNAPSHOT_VERSION',
          `Concurrent modification detected on snapshot ${snapshotId}`,
          409,
        );
      }

      const finalized = this.loadSnapshotInternal(participant.participantId, snapshotId);
      this.storeOperationIdempotency(
        participant.participantId,
        validated.operationKey,
        'finalize_snapshot',
        payloadHash,
        snapshotId,
        finalized,
        nowIso,
      );
      return finalized;
    });
  }

  public getReviewedSnapshotForHandoff(
    participant: AuthenticatedParticipant,
    snapshotId: SnapshotId,
    expectedVersion: number,
  ): ReadySetSnapshot {
    const snapshot = this.loadSnapshotInternal(participant.participantId, snapshotId);
    if (snapshot.status !== 'reviewed') {
      throw new OpeningsError(
        'SNAPSHOT_STALE',
        `Snapshot ${snapshotId} is ${snapshot.status} and cannot be used for handoff.`,
        409,
      );
    }
    if (snapshot.version !== expectedVersion) {
      throw new OpeningsError(
        'STALE_SNAPSHOT_VERSION',
        `Expected reviewed snapshot version ${String(expectedVersion)}, found ${String(snapshot.version)}`,
        409,
      );
    }
    if (snapshot.includedCount === 0) {
      throw new OpeningsError(
        'EMPTY_SELECTION',
        `Snapshot ${snapshotId} has no included openings.`,
        422,
      );
    }

    const expectedHash = computeSelectionHash({
      snapshotId: snapshot.id,
      scope: snapshot.scope,
      version: snapshot.version,
      profileVersion: snapshot.profileVersion,
      included: snapshot.included.map((item) => ({
        recordId: item.recordId,
        postingId: item.postingId,
        postingVersion: item.postingVersion,
        recordRevision: item.recordRevision,
      })),
    });
    if (expectedHash !== snapshot.selectionHash) {
      throw new OpeningsError(
        'SNAPSHOT_STALE',
        `Snapshot ${snapshotId} selection fingerprint no longer matches its stored items.`,
        409,
      );
    }

    // Revalidate against current owner profile, posting facts/version/status,
    // committed record status, and authoritative stored evidence.
    const profile = this.requireCompletedProfile(participant);
    const now = this.clock.now();
    this.validateIncludedItemsAgainstCurrentState(
      participant.participantId,
      snapshot,
      profile,
      now,
    );

    return snapshot;
  }

  /**
   * Validates an owned reviewed ready-set snapshot for restarting an existing form attempt.
   * Enforces ownership, reviewed (winning/non-superseded) status, exact version, selection hash,
   * current profile version, target job membership, and committed posting version alignment.
   */
  public validateReviewedSnapshotForRestart(
    participant: AuthenticatedParticipant,
    snapshotId: SnapshotId,
    expectedVersion: number,
    targetRecordId: RecordId,
    options: {
      readonly allowedRecordStatuses: readonly RecordStatus[];
      readonly requireFreshReadyReview: boolean;
    },
  ): { readonly snapshot: ReadySetSnapshot; readonly item: ReadySetSnapshotItem } {
    const snapshot = this.loadSnapshotInternal(participant.participantId, snapshotId);
    if (snapshot.status !== 'reviewed') {
      throw new OpeningsError(
        'SNAPSHOT_STALE',
        `Snapshot ${snapshotId} is ${snapshot.status} and cannot be used to restart.`,
        409,
      );
    }
    if (snapshot.version !== expectedVersion) {
      throw new OpeningsError(
        'STALE_SNAPSHOT_VERSION',
        `Expected reviewed snapshot version ${String(expectedVersion)}, found ${String(snapshot.version)}`,
        409,
      );
    }
    if (snapshot.includedCount === 0) {
      throw new OpeningsError(
        'EMPTY_SELECTION',
        `Snapshot ${snapshotId} has no included openings.`,
        422,
      );
    }

    const expectedHash = computeSelectionHash({
      snapshotId: snapshot.id,
      scope: snapshot.scope,
      version: snapshot.version,
      profileVersion: snapshot.profileVersion,
      included: snapshot.included.map((entry) => ({
        recordId: entry.recordId,
        postingId: entry.postingId,
        postingVersion: entry.postingVersion,
        recordRevision: entry.recordRevision,
      })),
    });
    if (expectedHash !== snapshot.selectionHash) {
      throw new OpeningsError(
        'SNAPSHOT_STALE',
        `Snapshot ${snapshotId} selection fingerprint no longer matches its stored items.`,
        409,
      );
    }

    const profile = this.requireCompletedProfile(participant);
    if (snapshot.profileVersion !== profile.profileVersion) {
      throw new OpeningsError(
        'SNAPSHOT_STALE',
        'Your profile preferences changed after this snapshot was reviewed. Create a new reviewed snapshot before restarting.',
        409,
      );
    }

    const item = snapshot.included.find((entry) => entry.recordId === targetRecordId);
    if (item === undefined) {
      throw new OpeningsError(
        'SNAPSHOT_STALE',
        `Opening ${targetRecordId} is not included in reviewed snapshot ${snapshotId}.`,
        409,
      );
    }

    const committed = this.records.getRecordById(participant.participantId, targetRecordId);
    if (committed === null) {
      throw new OpeningsError('NOT_FOUND', `Opening ${targetRecordId} was not found.`, 404);
    }
    if (options.requireFreshReadyReview && committed.status !== 'ready') {
      throw new OpeningsError(
        'SNAPSHOT_STALE',
        'This opening changed and must be rechecked to Ready with a new reviewed snapshot before restarting.',
        409,
      );
    }
    if (!options.allowedRecordStatuses.includes(committed.status)) {
      throw new OpeningsError(
        'SNAPSHOT_STALE',
        `${item.title} at ${item.employer} is in status ${committed.status} and cannot restart with this snapshot.`,
        409,
      );
    }
    if (committed.postingVersion !== item.postingVersion) {
      throw new OpeningsError(
        'SNAPSHOT_STALE',
        `${item.title} at ${item.employer} updated to ${committed.postingVersion}. Create a new reviewed snapshot before restarting.`,
        409,
      );
    }

    return { snapshot, item };
  }

  private validateIncludedItemsAgainstCurrentState(
    participantId: ParticipantId,
    snapshot: ReadySetSnapshot,
    profile: MatchingProfileSnapshot,
    now: Date,
  ): Map<RecordId, number> {
    if (snapshot.profileVersion !== profile.profileVersion) {
      throw new OpeningsError(
        'SNAPSHOT_STALE',
        'Your profile preferences changed after this snapshot was created. Start a fresh review to recheck openings.',
        409,
      );
    }

    const boundRevisions = new Map<RecordId, number>();
    const { roles, roleSource } = resolveRecheckRoles(profile);

    for (const item of snapshot.included) {
      const committed = this.records.getRecordById(participantId, item.recordId);
      if (committed?.status !== 'ready') {
        throw new OpeningsError(
          'SNAPSHOT_STALE',
          `${item.title} at ${item.employer} is no longer ready. Start a fresh review.`,
          409,
          { recordId: item.recordId },
        );
      }

      if (committed.postingVersion !== item.postingVersion) {
        throw new OpeningsError(
          'SNAPSHOT_STALE',
          `${item.title} at ${item.employer} updated to ${committed.postingVersion}. Start a fresh review.`,
          409,
          { recordId: item.recordId },
        );
      }

      const posting = this.catalog.getPostingById(item.postingId);
      if (
        posting?.postingVersion !== item.postingVersion ||
        posting.state !== 'open' ||
        posting.title !== item.title ||
        posting.employer !== item.employer ||
        posting.paySummary !== item.paySummary ||
        posting.location !== item.location ||
        posting.facts.schedule !== item.schedule
      ) {
        throw new OpeningsError(
          'SNAPSHOT_STALE',
          `${item.title} at ${item.employer} changed in the controlled catalog. Start a fresh review.`,
          409,
          { recordId: item.recordId },
        );
      }

      const evaluation = evaluateOpeningAgainstProfile(
        posting,
        profile,
        roles,
        now,
        this.freshnessWindowMs,
        roleSource,
      );

      if (evaluation.eligibility !== 'ready' || !evaluation.isFresh) {
        throw new OpeningsError(
          'SNAPSHOT_STALE',
          `${item.title} at ${item.employer} no longer passes a fresh check (${evaluation.mismatchReasons[0] ?? evaluation.checkFirstReasons[0] ?? 'not ready'}). Start a fresh review.`,
          409,
          { recordId: item.recordId },
        );
      }

      // Check authoritative stored opening_evaluations row as well.
      const storedEval = this.buildOpeningItem(committed, profile, now);
      if (
        storedEval.postingVersion !== item.postingVersion ||
        storedEval.profileVersionChecked !== profile.profileVersion ||
        !storedEval.isVerifiedOpening ||
        storedEval.freshness !== 'fresh' ||
        storedEval.checkFirstReasons.length > 0
      ) {
        throw new OpeningsError(
          'SNAPSHOT_STALE',
          `${item.title} at ${item.employer} lacks fresh authoritative evidence. Start a fresh review.`,
          409,
          { recordId: item.recordId },
        );
      }

      boundRevisions.set(item.recordId, committed.revision);
    }

    return boundRevisions;
  }

  private runImmediateTransaction<T>(fn: () => T): T {
    try {
      const tx = this.db.transaction(fn);
      return this.db.inTransaction ? tx() : tx.immediate();
    } catch (error) {
      mapRecordStoreError(error);
    }
  }

  private isSemanticEvaluationUnchanged(
    existingRecord: ApplicationRecord,
    posting: ControlledCatalogPosting,
    profile: MatchingProfileSnapshot,
    evaluation: OpeningEvaluationResult,
    nextStatus: 'ready' | 'check_first',
    effectiveCheckFirstReasons: readonly string[],
    now: Date,
  ): boolean {
    if (
      existingRecord.status !== nextStatus ||
      existingRecord.postingVersion !== posting.postingVersion ||
      existingRecord.title !== posting.title ||
      existingRecord.employer !== posting.employer ||
      (existingRecord.fitSummary ?? '') !== evaluation.fitSummary
    ) {
      return false;
    }

    const rawEval = this.db
      .prepare(`SELECT * FROM opening_evaluations WHERE record_id = ? AND participant_id = ?`)
      .get(existingRecord.id, existingRecord.participantId);
    if (rawEval === undefined) {
      return false;
    }

    const parsedEval = evaluationRowSchema.parse(rawEval);
    const storedAgeMs = now.getTime() - Date.parse(parsedEval.checked_at);
    const storedStillFresh =
      !Number.isNaN(storedAgeMs) && storedAgeMs <= this.freshnessWindowMs && storedAgeMs >= -60_000;

    if (
      parsedEval.posting_version !== posting.postingVersion ||
      parsedEval.profile_version !== profile.profileVersion ||
      parsedEval.posting_state !== posting.state ||
      parsedEval.pay_summary !== posting.paySummary ||
      parsedEval.location !== posting.location ||
      parsedEval.schedule !== posting.facts.schedule ||
      parsedEval.freshness !== evaluation.freshness ||
      (parsedEval.is_verified_opening === 1) !== evaluation.isVerifiedOpening ||
      (evaluation.isFresh && !storedStillFresh)
    ) {
      return false;
    }

    const storedChecks = z
      .array(openingRuleCheckSchema)
      .parse(JSON.parse(parsedEval.rule_checks_json))
      .map((c) => ({
        ruleText: c.ruleText,
        ruleKind: c.ruleKind,
        label: c.label,
        verdict: c.verdict,
        detail: c.detail,
      }));
    const nextChecks = evaluation.ruleChecks.map((c) => ({
      ruleText: c.ruleText,
      ruleKind: c.ruleKind,
      label: c.label,
      verdict: c.verdict,
      detail: c.detail,
    }));

    const storedReasons = z
      .array(z.string())
      .parse(JSON.parse(parsedEval.check_first_reasons_json));

    return (
      JSON.stringify(storedChecks) === JSON.stringify(nextChecks) &&
      JSON.stringify(storedReasons) === JSON.stringify(effectiveCheckFirstReasons)
    );
  }

  private resolveCandidatePostings(
    candidatePostingIds?: readonly string[],
    candidateUrls?: readonly string[],
  ): readonly ControlledCatalogPosting[] {
    if (candidatePostingIds === undefined && candidateUrls === undefined) {
      return this.catalog.listPostings();
    }

    const selected = new Map<string, ControlledCatalogPosting>();

    if (candidatePostingIds !== undefined) {
      for (const rawId of candidatePostingIds) {
        let postingId: ReturnType<typeof parsePostingId>;
        try {
          postingId = parsePostingId(rawId);
        } catch {
          throw new OpeningsError(
            'UNKNOWN_POSTING',
            `Posting "${rawId}" is not in the controlled catalog and was rejected.`,
            422,
          );
        }
        const posting = this.catalog.getPostingById(postingId);
        if (posting === null) {
          throw new OpeningsError(
            'UNKNOWN_POSTING',
            `Posting "${rawId}" is not in the controlled catalog and was rejected.`,
            422,
          );
        }
        selected.set(posting.postingId, posting);
      }
    }

    if (candidateUrls !== undefined) {
      for (const rawUrl of candidateUrls) {
        const posting = this.catalog.getPostingByDestinationUrl(rawUrl);
        if (posting === null) {
          throw new OpeningsError(
            'UNKNOWN_DESTINATION',
            `Destination "${rawUrl}" is not an approved controlled catalog URL and was rejected.`,
            422,
          );
        }
        selected.set(posting.postingId, posting);
      }
    }

    return [...selected.values()];
  }

  private recheckRecordForSnapshot(
    participantId: ParticipantId,
    record: ApplicationRecord,
    profile: MatchingProfileSnapshot,
    now: Date,
    operationKey: ReturnType<typeof parseOperationKey>,
  ): {
    readonly record: ApplicationRecord;
    readonly paySummary: string;
    readonly location: string;
    readonly schedule: string;
    readonly disposition: SnapshotItemDisposition;
    readonly reason: string;
    readonly checkedAt: string;
  } {
    const nowIso = now.toISOString();
    const posting = this.catalog.getPostingById(record.postingId);
    const existingItem = this.buildOpeningItem(record, profile, now);

    if (posting === null) {
      const demoted =
        record.status === 'ready'
          ? this.records.transitionRecord({
              participantId,
              recordId: record.id,
              expectedRevision: record.revision,
              eventType: 'lead_rechecked',
              toStatus: 'check_first',
              operationKey,
              lastCheckedAt: nowIso,
              metadata: { reason: 'posting_removed_from_controlled_catalog' },
            }).record
          : record;
      this.markEvaluationUnavailable(demoted, profile, nowIso, [
        'Removed from controlled catalog before review.',
      ]);
      return {
        record: demoted,
        paySummary: existingItem.paySummary,
        location: existingItem.location,
        schedule: existingItem.schedule,
        disposition: 'excluded_closed',
        reason: 'Removed from the controlled catalog before review.',
        checkedAt: nowIso,
      };
    }

    const { roles, roleSource } = resolveRecheckRoles(profile);
    const evaluation = evaluateOpeningAgainstProfile(
      posting,
      profile,
      roles,
      now,
      this.freshnessWindowMs,
      roleSource,
    );

    const nextStatus: 'ready' | 'check_first' =
      evaluation.eligibility === 'ready' ? 'ready' : 'check_first';
    const combinedCheckFirstReasons =
      evaluation.eligibility === 'mismatch'
        ? [...evaluation.mismatchReasons, ...evaluation.checkFirstReasons]
        : [...evaluation.checkFirstReasons];

    let activeRecord = record;
    let checkedAt = existingItem.checkedAt;

    if (
      !this.isSemanticEvaluationUnchanged(
        record,
        posting,
        profile,
        evaluation,
        nextStatus,
        combinedCheckFirstReasons,
        now,
      )
    ) {
      const eventType =
        record.status === 'check_first' && nextStatus === 'ready'
          ? 'lead_verified'
          : 'lead_rechecked';

      const mutated = this.records.transitionRecord({
        participantId,
        recordId: record.id,
        expectedRevision: record.revision,
        eventType,
        toStatus: nextStatus,
        operationKey,
        postingVersion: posting.postingVersion,
        title: posting.title,
        employer: posting.employer,
        fitSummary: evaluation.fitSummary,
        lastCheckedAt: nowIso,
        metadata: {
          source: posting.source,
          profileVersion: profile.profileVersion,
          freshness: evaluation.freshness,
          eligibility: evaluation.eligibility,
        },
      });

      this.upsertEvaluationRow({
        record: mutated.record,
        posting,
        profile,
        evaluation,
        checkFirstReasons: combinedCheckFirstReasons,
        dismissedAt: null,
        dismissedReason: null,
        checkedAt: nowIso,
      });

      activeRecord = mutated.record;
      checkedAt = nowIso;
    }

    if (evaluation.eligibility === 'ready') {
      return {
        record: activeRecord,
        paySummary: posting.paySummary,
        location: posting.location,
        schedule: posting.facts.schedule,
        disposition: 'included',
        reason: 'Freshly verified against your latest profile and controlled catalog.',
        checkedAt,
      };
    }

    if (posting.state === 'closed') {
      return {
        record: activeRecord,
        paySummary: posting.paySummary,
        location: posting.location,
        schedule: posting.facts.schedule,
        disposition: 'excluded_closed',
        reason: evaluation.mismatchReasons[0] ?? 'Posting is closed.',
        checkedAt,
      };
    }

    if (evaluation.eligibility === 'mismatch') {
      return {
        record: activeRecord,
        paySummary: posting.paySummary,
        location: posting.location,
        schedule: posting.facts.schedule,
        disposition: 'excluded_mismatch',
        reason: evaluation.mismatchReasons[0] ?? 'Does not match your current must-haves.',
        checkedAt,
      };
    }

    if (!evaluation.isFresh) {
      return {
        record: activeRecord,
        paySummary: posting.paySummary,
        location: posting.location,
        schedule: posting.facts.schedule,
        disposition: 'excluded_stale',
        reason:
          evaluation.checkFirstReasons[0] ??
          'Posting evidence is stale and needs a fresh check.',
        checkedAt,
      };
    }

    return {
      record: activeRecord,
      paySummary: posting.paySummary,
      location: posting.location,
      schedule: posting.facts.schedule,
      disposition: 'excluded_check_first',
      reason: evaluation.checkFirstReasons[0] ?? 'Needs a check first before applying.',
      checkedAt,
    };
  }

  private upsertEvaluationRow(params: {
    readonly record: ApplicationRecord;
    readonly posting: ControlledCatalogPosting;
    readonly profile: MatchingProfileSnapshot;
    readonly evaluation: OpeningEvaluationResult;
    readonly checkFirstReasons: readonly string[];
    readonly dismissedAt: string | null;
    readonly dismissedReason: string | null;
    readonly checkedAt: string;
  }): void {
    // Validate rule checks and resulting OpeningItem shape BEFORE writing to SQLite.
    const validatedChecks = z.array(openingRuleCheckSchema).parse(params.evaluation.ruleChecks);

    this.db
      .prepare(
        `INSERT INTO opening_evaluations (
          record_id, participant_id, posting_id, posting_version, profile_version,
          source, site_display, destination_url, posting_state, freshness,
          is_verified_opening, pay_summary, location, schedule, fit_summary,
          fit_reasons_json, rule_checks_json, check_first_reasons_json,
          dismissed_at, dismissed_reason, checked_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(record_id) DO UPDATE SET
          posting_version = excluded.posting_version,
          profile_version = excluded.profile_version,
          source = excluded.source,
          site_display = excluded.site_display,
          destination_url = excluded.destination_url,
          posting_state = excluded.posting_state,
          freshness = excluded.freshness,
          is_verified_opening = excluded.is_verified_opening,
          pay_summary = excluded.pay_summary,
          location = excluded.location,
          schedule = excluded.schedule,
          fit_summary = excluded.fit_summary,
          fit_reasons_json = excluded.fit_reasons_json,
          rule_checks_json = excluded.rule_checks_json,
          check_first_reasons_json = excluded.check_first_reasons_json,
          dismissed_at = excluded.dismissed_at,
          dismissed_reason = excluded.dismissed_reason,
          checked_at = excluded.checked_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        params.record.id,
        params.record.participantId,
        params.posting.postingId,
        params.posting.postingVersion,
        params.profile.profileVersion,
        params.posting.source,
        params.posting.siteDisplay,
        params.posting.destinationUrl,
        params.posting.state,
        params.evaluation.freshness,
        params.evaluation.isVerifiedOpening ? 1 : 0,
        params.posting.paySummary,
        params.posting.location,
        params.posting.facts.schedule,
        params.evaluation.fitSummary,
        JSON.stringify(params.evaluation.fitReasons),
        JSON.stringify(validatedChecks),
        JSON.stringify(params.checkFirstReasons),
        params.dismissedAt,
        params.dismissedReason,
        params.checkedAt,
        params.checkedAt,
      );
  }

  private markEvaluationUnavailable(
    record: ApplicationRecord,
    profile: MatchingProfileSnapshot,
    nowIso: string,
    reasons: readonly string[],
  ): void {
    this.db
      .prepare(
        `UPDATE opening_evaluations
         SET profile_version = ?,
             posting_state = 'closed',
             freshness = 'stale',
             is_verified_opening = 0,
             check_first_reasons_json = ?,
             checked_at = ?,
             updated_at = ?
         WHERE record_id = ? AND participant_id = ?`,
      )
      .run(
        profile.profileVersion,
        JSON.stringify(reasons),
        nowIso,
        nowIso,
        record.id,
        record.participantId,
      );
  }

  private buildOpeningItem(
    record: ApplicationRecord,
    profile: MatchingProfileSnapshot | null,
    now: Date,
  ): OpeningItem {
    const rawEval = this.db
      .prepare(`SELECT * FROM opening_evaluations WHERE record_id = ? AND participant_id = ?`)
      .get(record.id, record.participantId);

    const status =
      record.status === 'ready' || record.status === 'check_first' || record.status === 'dismissed'
        ? record.status
        : 'check_first';

    if (rawEval === undefined) {
      const posting = this.catalog.getPostingById(record.postingId);
      return openingItemSchema.parse({
        recordId: record.id,
        participantId: record.participantId,
        postingId: record.postingId,
        postingVersion: record.postingVersion,
        recordRevision: record.revision,
        title: record.title,
        employer: record.employer,
        paySummary: posting?.paySummary ?? 'Pay not listed',
        location: posting?.location ?? profile?.location ?? 'Location not listed',
        schedule: posting?.facts.schedule ?? 'Schedule not listed',
        status,
        source: record.source,
        siteDisplay: posting?.siteDisplay ?? 'controlled-catalog.example',
        destinationUrl: posting?.destinationUrl ?? `/jobs/${record.postingId}/apply`,
        postingState: posting?.state ?? 'open',
        freshness: 'stale',
        isVerifiedOpening: false,
        checkedAt: record.lastCheckedAt,
        profileVersionChecked: profile?.profileVersion ?? 'prof_unverified',
        profileOutdated: profile === null,
        fitSummary: record.fitSummary ?? 'Saved from the controlled catalog.',
        fitReasons: [record.fitSummary ?? 'Saved from the controlled catalog.'],
        ruleChecks: [],
        checkFirstReasons:
          status === 'check_first'
            ? ['Run a fresh check against the controlled catalog before applying.']
            : [],
        dismissedAt: status === 'dismissed' ? record.updatedAt : null,
        dismissedReason: status === 'dismissed' ? 'Dismissed' : null,
      });
    }

    const parsedEval = evaluationRowSchema.parse(rawEval);
    const fitReasons = z.array(z.string()).parse(JSON.parse(parsedEval.fit_reasons_json));
    const ruleChecks = z
      .array(openingRuleCheckSchema)
      .parse(JSON.parse(parsedEval.rule_checks_json));
    const checkFirstReasons = z
      .array(z.string())
      .parse(JSON.parse(parsedEval.check_first_reasons_json));

    // Dynamically re-evaluate freshness against current clock so aged persisted records
    // never report fresh solely because no write happened after restart.
    const checkedMs = Date.parse(parsedEval.checked_at);
    const ageMs = Number.isNaN(checkedMs) ? Number.POSITIVE_INFINITY : now.getTime() - checkedMs;
    const stillFresh =
      parsedEval.freshness === 'fresh' &&
      ageMs <= this.freshnessWindowMs &&
      ageMs >= -60_000;
    const effectiveFreshness = stillFresh ? 'fresh' : 'stale';
    const effectiveVerified =
      stillFresh && parsedEval.is_verified_opening === 1 && parsedEval.posting_state === 'open';

    const effectiveCheckFirstReasons =
      !stillFresh && parsedEval.freshness === 'fresh'
        ? [
            ...checkFirstReasons,
            'Posting check is now stale. Run a fresh check before applying.',
          ]
        : checkFirstReasons;

    return openingItemSchema.parse({
      recordId: record.id,
      participantId: record.participantId,
      postingId: record.postingId,
      postingVersion: record.postingVersion,
      recordRevision: record.revision,
      title: record.title,
      employer: record.employer,
      paySummary: parsedEval.pay_summary,
      location: parsedEval.location,
      schedule: parsedEval.schedule,
      status,
      source: parsedEval.source,
      siteDisplay: parsedEval.site_display,
      destinationUrl: parsedEval.destination_url,
      postingState: parsedEval.posting_state,
      freshness: effectiveFreshness,
      isVerifiedOpening: effectiveVerified,
      checkedAt: parsedEval.checked_at,
      profileVersionChecked: parsedEval.profile_version,
      profileOutdated: parsedEval.profile_version !== profile?.profileVersion,
      fitSummary: parsedEval.fit_summary,
      fitReasons,
      ruleChecks,
      checkFirstReasons: effectiveCheckFirstReasons,
      dismissedAt: parsedEval.dismissed_at,
      dismissedReason: parsedEval.dismissed_reason,
    });
  }

  private loadSnapshotInternal(
    participantId: ParticipantId,
    snapshotId: SnapshotId,
  ): ReadySetSnapshot {
    const rawHeader = this.db
      .prepare(`SELECT * FROM ready_set_snapshots WHERE id = ? AND participant_id = ?`)
      .get(snapshotId, participantId);

    if (rawHeader === undefined) {
      throw new OpeningsError('NOT_FOUND', `Snapshot ${snapshotId} was not found`, 404);
    }

    const header = snapshotRowSchema.parse(rawHeader);
    const rawItems = this.db
      .prepare(
        `SELECT * FROM ready_set_snapshot_items
         WHERE snapshot_id = ? AND participant_id = ?
         ORDER BY position ASC`,
      )
      .all(snapshotId, participantId);

    const parsedItems = rawItems.map((row) => {
      const r = snapshotItemRowSchema.parse(row);
      return readySetSnapshotItemSchema.parse({
        recordId: parseRecordId(r.record_id),
        postingId: parsePostingId(r.posting_id),
        postingVersion: r.posting_version,
        recordRevision: r.record_revision,
        title: r.title,
        employer: r.employer,
        paySummary: r.pay_summary,
        location: r.location,
        schedule: r.schedule,
        disposition: r.disposition,
        reason: r.reason,
        canUndo: r.disposition === 'not_now' || r.disposition === 'dismissed',
        checkedAt: r.checked_at,
      });
    });

    const included = parsedItems.filter((i) => i.disposition === 'included');
    const leftOut = parsedItems.filter(
      (i) => i.disposition === 'not_now' || i.disposition === 'dismissed',
    );
    const excluded = parsedItems.filter(
      (i) =>
        i.disposition !== 'included' &&
        i.disposition !== 'not_now' &&
        i.disposition !== 'dismissed',
    );

    const parsedSnapshotId = parseSnapshotId(header.id);

    return readySetSnapshotSchema.parse({
      id: parsedSnapshotId,
      participantId,
      scope: header.scope,
      version: header.version,
      status: header.status,
      profileVersion: header.profile_version,
      selectionHash: header.selection_hash,
      includedCount: included.length,
      leftOutCount: leftOut.length,
      excludedCount: excluded.length,
      included,
      leftOut,
      excluded,
      createdAt: header.created_at,
      updatedAt: header.updated_at,
      reviewedAt: header.reviewed_at,
      authorization: {
        scope: header.scope,
        snapshotId: parsedSnapshotId,
        snapshotVersion: header.version,
        selectionHash: header.selection_hash,
        authorizesFillingHandoff: header.status === 'reviewed' && included.length > 0,
        authorizesCompletion: false,
        authorizesSimulation: false,
      },
      handoffPrompt: header.handoff_prompt,
    });
  }

  private findSearchRun(
    participantId: ParticipantId,
    operationKey: string,
    expectedHash: string,
  ): SearchOpeningsResult | null {
    const row = this.db
      .prepare(
        `SELECT id, payload_hash, searched_at, response_json
         FROM opening_search_runs
         WHERE participant_id = ? AND operation_key = ?`,
      )
      .get(participantId, operationKey);
    if (row === undefined) {
      return null;
    }
    const parsed = searchRunRowSchema.parse(row);
    if (parsed.payload_hash !== expectedHash) {
      throw new OpeningsError(
        'IDEMPOTENCY_CONFLICT',
        `Search operation key ${operationKey} was already used with a different payload.`,
        409,
      );
    }
    const stored: unknown = JSON.parse(parsed.response_json);
    return searchOpeningsResultSchema.parse(stored);
  }

  private recordSearchRun(
    searchId: string,
    participantId: ParticipantId,
    operationKey: string,
    payloadHash: string,
    profileVersion: string,
    searchedAt: string,
    result: SearchOpeningsResult,
  ): void {
    this.db
      .prepare(
        `INSERT INTO opening_search_runs (
          id, participant_id, operation_key, payload_hash,
          profile_version, searched_at, response_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        searchId,
        participantId,
        operationKey,
        payloadHash,
        profileVersion,
        searchedAt,
        JSON.stringify(result),
      );
  }

  private findOperationIdempotency<TSchema extends z.ZodType>(
    participantId: ParticipantId,
    operationKey: string,
    expectedKind: OpeningsOperationKind,
    expectedHash: string,
    schema: TSchema,
  ): z.output<TSchema> | null {
    const row = this.db
      .prepare(
        `SELECT operation_kind, payload_hash, response_json
         FROM ready_set_snapshot_idempotency
         WHERE participant_id = ? AND operation_key = ?`,
      )
      .get(participantId, operationKey);
    if (row === undefined) {
      return null;
    }
    const parsed = idempotencyRowSchema.parse(row);
    if (parsed.operation_kind !== expectedKind || parsed.payload_hash !== expectedHash) {
      throw new OpeningsError(
        'IDEMPOTENCY_CONFLICT',
        `Operation key ${operationKey} was already used with a different payload.`,
        409,
      );
    }
    const stored: unknown = JSON.parse(parsed.response_json);
    return schema.parse(stored);
  }

  private storeOperationIdempotency(
    participantId: ParticipantId,
    operationKey: string,
    operationKind: OpeningsOperationKind,
    payloadHash: string,
    entityId: string,
    response: unknown,
    createdAt: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO ready_set_snapshot_idempotency (
          participant_id, operation_key, operation_kind, payload_hash,
          snapshot_id, response_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        participantId,
        operationKey,
        operationKind,
        payloadHash,
        entityId,
        JSON.stringify(response),
        createdAt,
      );
  }

  private requireCompletedProfile(participant: AuthenticatedParticipant): MatchingProfileSnapshot {
    const profile = this.profileReader.getLatestProfile(participant);
    if (profile === null) {
      throw new OpeningsError(
        'PROFILE_INCOMPLETE',
        'Finish setting up your profile before searching or reviewing openings.',
        422,
      );
    }
    return profile;
  }

  private parseInput<TSchema extends z.ZodType>(
    schema: TSchema,
    value: unknown,
  ): z.output<TSchema> {
    try {
      return schema.parse(value);
    } catch (error) {
      if (error instanceof ZodError) {
        throw mapZodError(error);
      }
      throw error;
    }
  }
}
