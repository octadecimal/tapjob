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

const snapshotIdempotencyRowSchema = z.object({
  operation_kind: z.string(),
  payload_hash: z.string(),
  response_json: z.string(),
});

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

function deriveChildOperationKey(baseKey: string, suffix: string): ReturnType<typeof parseOperationKey> {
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

@Injectable()
export class OpeningsService implements OpeningsPublicInterface {
  private readonly db: DatabaseConnection['db'];
  private readonly freshnessWindowMs: number;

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

  public searchAndSaveOpenings(
    participant: AuthenticatedParticipant,
    input: SearchOpeningsInput,
  ): SearchOpeningsResult {
    const validated = this.parseInput(searchOpeningsInputSchema, input);
    const profile = this.requireLatestProfile(participant.participantId);
    const now = this.clock.now();
    const nowIso = now.toISOString();

    const payloadHash = sha256Hex({
      participantId: participant.participantId,
      profileVersion: profile.profileVersion,
      inferredRoles: validated.inferredRoles,
      candidatePostingIds: validated.candidatePostingIds,
      candidateUrls: validated.candidateUrls,
      allowStaleDiscovery: validated.allowStaleDiscovery ?? true,
    });

    const existingRun = this.findSearchRun(
      participant.participantId,
      validated.operationKey,
      payloadHash,
    );
    if (existingRun !== null) {
      return existingRun;
    }

    // Strictly validate any caller-proposed posting IDs or destination URLs against the controlled catalog.
    const candidatePostings = this.resolveCandidatePostings(
      validated.candidatePostingIds,
      validated.candidateUrls,
    );

    const hasExplicitDesiredRoles = profile.desiredRoles.length > 0;
    const suppliedInferredRoles = (validated.inferredRoles ?? [])
      .map((r) => r.trim())
      .filter((r) => r.length > 0);
    const effectiveRoles = hasExplicitDesiredRoles ? profile.desiredRoles : suppliedInferredRoles;

    if (effectiveRoles.length === 0) {
      const searchId = generateId('srch');
      const result: SearchOpeningsResult = searchOpeningsResultSchema.parse({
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

        if (evaluation.eligibility === 'mismatch') {
          excludedMismatches.push({
            postingId: posting.postingId,
            title: posting.title,
            employer: posting.employer,
            reasons: [...evaluation.mismatchReasons],
          });
        } else {
          const item = this.buildOpeningItem(mutated.record, profile);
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

      const item = this.buildOpeningItem(created.record, profile);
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
  }

  public listOpenings(
    participant: AuthenticatedParticipant,
    filter: OpeningsFilter = 'all',
  ): OpeningListResponse {
    const profile = this.requireLatestProfile(participant.participantId);
    const activeRecords = this.records.listRecords(participant.participantId, {
      statuses: ['ready', 'check_first'],
    });
    const dismissedRecords = this.records.listRecords(participant.participantId, {
      statuses: ['dismissed'],
    });

    const allItems = activeRecords
      .map((record) => this.buildOpeningItem(record, profile))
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
      profile: {
        profileVersion: profile.profileVersion,
        firstName: profile.firstName,
        desiredRoles: profile.desiredRoles,
        mustHaves: profile.mustHaves,
        location: profile.location,
        resumeFilename: profile.resumeFilename,
      },
    });
  }

  public listDismissedOpenings(participant: AuthenticatedParticipant): DismissedOpeningsResponse {
    const profile = this.requireLatestProfile(participant.participantId);
    const dismissedRecords = this.records.listRecords(participant.participantId, {
      statuses: ['dismissed'],
    });

    const items = dismissedRecords.map((record) => this.buildOpeningItem(record, profile));
    return dismissedOpeningsResponseSchema.parse({ dismissed: items });
  }

  public getOpeningDetail(participant: AuthenticatedParticipant, recordId: RecordId): OpeningItem {
    const profile = this.requireLatestProfile(participant.participantId);
    const record = this.records.getRecordById(participant.participantId, recordId);
    if (
      record === null ||
      (record.status !== 'ready' && record.status !== 'check_first' && record.status !== 'dismissed')
    ) {
      throw new OpeningsError('NOT_FOUND', `Opening ${recordId} was not found`, 404);
    }
    return this.buildOpeningItem(record, profile);
  }

  public recheckOpening(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    input: OpeningMutationInput,
  ): OpeningItem {
    const validated = this.parseInput(openingMutationInputSchema, input);
    const profile = this.requireLatestProfile(participant.participantId);
    const record = this.records.getRecordById(participant.participantId, recordId);
    if (record === null || (record.status !== 'ready' && record.status !== 'check_first')) {
      throw new OpeningsError('NOT_FOUND', `Active opening ${recordId} was not found`, 404);
    }

    const posting = this.catalog.getPostingById(record.postingId);
    const now = this.clock.now();
    const nowIso = now.toISOString();

    if (posting === null) {
      const mutated = this.records.transitionRecord({
        participantId: participant.participantId,
        recordId: record.id,
        expectedRevision: record.revision,
        eventType: 'lead_rechecked',
        toStatus: 'check_first',
        operationKey: validated.operationKey,
        lastCheckedAt: nowIso,
        metadata: { reason: 'posting_removed_from_controlled_catalog' },
      });
      this.markEvaluationUnavailable(mutated.record, profile, nowIso, [
        'This posting is no longer available in the controlled catalog.',
      ]);
      return this.buildOpeningItem(mutated.record, profile);
    }

    const effectiveRoles = profile.desiredRoles.length > 0 ? profile.desiredRoles : [posting.title];
    const evaluation = evaluateOpeningAgainstProfile(
      posting,
      profile,
      effectiveRoles,
      now,
      this.freshnessWindowMs,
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
      operationKey: validated.operationKey,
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

    return this.buildOpeningItem(mutated.record, profile);
  }

  public dismissOpening(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    input: OpeningMutationInput,
  ): OpeningItem {
    const validated = this.parseInput(openingMutationInputSchema, input);
    const profile = this.requireLatestProfile(participant.participantId);
    const record = this.records.getRecordById(participant.participantId, recordId);
    if (record === null) {
      throw new OpeningsError('NOT_FOUND', `Opening ${recordId} was not found`, 404);
    }

    const nowIso = this.clock.now().toISOString();
    const reason = validated.reason ?? 'Dismissed from Openings';

    let mutatedRecord = record;
    if (record.status !== 'dismissed') {
      try {
        const mutated = this.records.transitionRecord({
          participantId: participant.participantId,
          recordId: record.id,
          expectedRevision: record.revision,
          eventType: 'lead_dismissed',
          toStatus: 'dismissed',
          operationKey: validated.operationKey,
          metadata: { reason },
        });
        mutatedRecord = mutated.record;
      } catch (error) {
        if (error instanceof RecordStoreError) {
          throw new OpeningsError('VALIDATION_ERROR', error.message, 409);
        }
        throw error;
      }
    }

    this.db
      .prepare(
        `UPDATE opening_evaluations
         SET dismissed_at = COALESCE(dismissed_at, ?),
             dismissed_reason = ?,
             updated_at = ?
         WHERE record_id = ? AND participant_id = ?`,
      )
      .run(nowIso, reason, nowIso, mutatedRecord.id, participant.participantId);

    return this.buildOpeningItem(mutatedRecord, profile);
  }

  public restoreOpening(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    input: OpeningMutationInput,
  ): OpeningItem {
    const validated = this.parseInput(openingMutationInputSchema, input);
    const profile = this.requireLatestProfile(participant.participantId);
    const record = this.records.getRecordById(participant.participantId, recordId);
    if (record === null) {
      throw new OpeningsError('NOT_FOUND', `Opening ${recordId} was not found`, 404);
    }

    const nowIso = this.clock.now().toISOString();
    let mutatedRecord = record;
    if (record.status === 'dismissed') {
      const mutated = this.records.transitionRecord({
        participantId: participant.participantId,
        recordId: record.id,
        expectedRevision: record.revision,
        eventType: 'lead_restored',
        toStatus: 'check_first',
        operationKey: validated.operationKey,
        metadata: { restored: true },
      });
      mutatedRecord = mutated.record;
    }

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
        mutatedRecord.id,
        participant.participantId,
      );

    return this.buildOpeningItem(mutatedRecord, profile);
  }

  public createReadySetSnapshot(
    participant: AuthenticatedParticipant,
    input: CreateReadySetSnapshotInput,
  ): ReadySetSnapshot {
    const validated = this.parseInput(createReadySetSnapshotInputSchema, input);
    const profile = this.requireLatestProfile(participant.participantId);
    const payloadHash = sha256Hex({
      participantId: participant.participantId,
      scope: validated.scope,
      recordId: validated.recordId,
    });

    const replayed = this.findSnapshotIdempotency(
      participant.participantId,
      validated.operationKey,
      'create_snapshot',
      payloadHash,
    );
    if (replayed !== null) {
      return replayed;
    }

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

      if (rechecked.disposition === 'excluded_mismatch' || rechecked.disposition === 'excluded_closed') {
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
          const evalItem = this.buildOpeningItem(candidate, profile);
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

    const runTx = this.db.transaction((): ReadySetSnapshot => {
      // Re-verify idempotency inside the IMMEDIATE transaction for concurrency safety.
      const insideReplay = this.findSnapshotIdempotency(
        participant.participantId,
        validated.operationKey,
        'create_snapshot',
        payloadHash,
      );
      if (insideReplay !== null) {
        return insideReplay;
      }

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
      this.storeSnapshotIdempotency(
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

    return runTx.immediate();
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
    const profile = this.requireLatestProfile(participant.participantId);
    const payloadHash = sha256Hex({
      participantId: participant.participantId,
      snapshotId,
      expectedVersion: validated.expectedVersion,
      recordId: validated.recordId,
      action: validated.action,
    });

    const replayed = this.findSnapshotIdempotency(
      participant.participantId,
      validated.operationKey,
      'update_snapshot_item',
      payloadHash,
    );
    if (replayed !== null) {
      return replayed;
    }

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
      const dismissedItem = this.dismissOpening(participant, validated.recordId, {
        operationKey: deriveChildOperationKey(
          validated.operationKey,
          `dismiss:${snapshotId}:${validated.recordId}`,
        ),
        reason: 'Dismissed during ready-set review',
      });
      nextDisposition = 'dismissed';
      nextReason = "Dismissed. Tapjob won't show it again unless you put it back.";
      nextRecordRevision = dismissedItem.recordRevision;
    } else {
      // Undo
      if (targetItem.disposition !== 'not_now' && targetItem.disposition !== 'dismissed') {
        throw new OpeningsError(
          'VALIDATION_ERROR',
          'Only a job marked Not now or Dismissed during this review can be undone.',
          400,
        );
      }

      if (targetItem.disposition === 'dismissed') {
        this.restoreOpening(participant, validated.recordId, {
          operationKey: deriveChildOperationKey(
            validated.operationKey,
            `restore:${snapshotId}:${validated.recordId}`,
          ),
        });
      }

      const currentRecord = this.records.getRecordById(
        participant.participantId,
        validated.recordId,
      );
      if (currentRecord === null) {
        throw new OpeningsError('NOT_FOUND', `Opening ${validated.recordId} was not found`, 404);
      }

      // Only a fresh check of the current fixture and latest profile can make a job ready again!
      const rechecked = this.recheckRecordForSnapshot(
        participant.participantId,
        currentRecord,
        profile,
        now,
        deriveChildOperationKey(validated.operationKey, `undo-recheck:${snapshotId}:${validated.recordId}`),
      );
      nextDisposition = rechecked.disposition;
      nextReason = rechecked.reason;
      nextRecordRevision = rechecked.record.revision;
      nextPostingVersion = rechecked.record.postingVersion;
      nextCheckedAt = rechecked.checkedAt;
    }

    const runTx = this.db.transaction((): ReadySetSnapshot => {
      const insideReplay = this.findSnapshotIdempotency(
        participant.participantId,
        validated.operationKey,
        'update_snapshot_item',
        payloadHash,
      );
      if (insideReplay !== null) {
        return insideReplay;
      }

      const row = this.db
        .prepare(`SELECT * FROM ready_set_snapshots WHERE id = ? AND participant_id = ?`)
        .get(snapshotId, participant.participantId);
      if (row === undefined) {
        throw new OpeningsError('NOT_FOUND', `Snapshot ${snapshotId} was not found`, 404);
      }
      const parsedRow = snapshotRowSchema.parse(row);
      if (parsedRow.status !== 'draft') {
        throw new OpeningsError(
          'SNAPSHOT_ALREADY_REVIEWED',
          `Snapshot ${snapshotId} is ${parsedRow.status} and can no longer be edited.`,
          409,
        );
      }
      if (parsedRow.version !== validated.expectedVersion) {
        throw new OpeningsError(
          'STALE_SNAPSHOT_VERSION',
          `Expected snapshot version ${String(validated.expectedVersion)}, found ${String(parsedRow.version)}`,
          409,
        );
      }

      this.db
        .prepare(
          `UPDATE ready_set_snapshot_items
           SET disposition = ?,
               reason = ?,
               record_revision = ?,
               posting_version = ?,
               checked_at = ?
           WHERE snapshot_id = ? AND participant_id = ? AND record_id = ?`,
        )
        .run(
          nextDisposition,
          nextReason,
          nextRecordRevision,
          nextPostingVersion,
          nextCheckedAt,
          snapshotId,
          participant.participantId,
          validated.recordId,
        );

      const nextVersion = parsedRow.version + 1;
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
        scope: parsedRow.scope,
        version: nextVersion,
        profileVersion: parsedRow.profile_version,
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
          parsedRow.version,
        );

      if (updateRes.changes !== 1) {
        throw new OpeningsError(
          'STALE_SNAPSHOT_VERSION',
          `Concurrent modification detected on snapshot ${snapshotId}`,
          409,
        );
      }

      const updated = this.loadSnapshotInternal(participant.participantId, snapshotId);
      this.storeSnapshotIdempotency(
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

    return runTx.immediate();
  }

  public finalizeReadySetSnapshot(
    participant: AuthenticatedParticipant,
    snapshotId: SnapshotId,
    input: FinalizeReadySetSnapshotInput,
  ): ReadySetSnapshot {
    const validated = this.parseInput(finalizeReadySetSnapshotInputSchema, input);
    const profile = this.requireLatestProfile(participant.participantId);
    const payloadHash = sha256Hex({
      participantId: participant.participantId,
      snapshotId,
      expectedVersion: validated.expectedVersion,
    });

    const replayed = this.findSnapshotIdempotency(
      participant.participantId,
      validated.operationKey,
      'finalize_snapshot',
      payloadHash,
    );
    if (replayed !== null) {
      return replayed;
    }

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

    if (currentSnapshot.profileVersion !== profile.profileVersion) {
      throw new OpeningsError(
        'SNAPSHOT_STALE',
        'Your profile preferences changed after this snapshot was created. Start a fresh review to recheck openings.',
        409,
      );
    }

    const now = this.clock.now();
    const nowIso = now.toISOString();

    // Freshness and committed-record verification immediately before locking the reviewed snapshot.
    for (const item of currentSnapshot.included) {
      const committed = this.records.getRecordById(participant.participantId, item.recordId);
      if (committed?.status !== 'ready' || committed.revision !== item.recordRevision) {
        throw new OpeningsError(
          'SNAPSHOT_STALE',
          `${item.title} at ${item.employer} changed after this snapshot was created. Start a fresh review.`,
          409,
          { recordId: item.recordId },
        );
      }

      const posting = this.catalog.getPostingById(item.postingId);
      if (posting?.postingVersion !== item.postingVersion) {
        throw new OpeningsError(
          'SNAPSHOT_STALE',
          `${item.title} at ${item.employer} changed in the controlled catalog. Start a fresh review.`,
          409,
          { recordId: item.recordId },
        );
      }

      const effectiveRoles =
        profile.desiredRoles.length > 0 ? profile.desiredRoles : [posting.title];
      const evaluation = evaluateOpeningAgainstProfile(
        posting,
        profile,
        effectiveRoles,
        now,
        this.freshnessWindowMs,
      );

      if (evaluation.eligibility !== 'ready') {
        throw new OpeningsError(
          'SNAPSHOT_STALE',
          `${item.title} at ${item.employer} no longer passes a fresh check (${evaluation.mismatchReasons[0] ?? evaluation.checkFirstReasons[0] ?? 'not ready'}). Start a fresh review.`,
          409,
          { recordId: item.recordId },
        );
      }
    }

    const runTx = this.db.transaction((): ReadySetSnapshot => {
      const insideReplay = this.findSnapshotIdempotency(
        participant.participantId,
        validated.operationKey,
        'finalize_snapshot',
        payloadHash,
      );
      if (insideReplay !== null) {
        return insideReplay;
      }

      const row = this.db
        .prepare(`SELECT * FROM ready_set_snapshots WHERE id = ? AND participant_id = ?`)
        .get(snapshotId, participant.participantId);
      if (row === undefined) {
        throw new OpeningsError('NOT_FOUND', `Snapshot ${snapshotId} was not found`, 404);
      }
      const parsedRow = snapshotRowSchema.parse(row);
      if (parsedRow.status !== 'draft') {
        throw new OpeningsError(
          'SNAPSHOT_ALREADY_REVIEWED',
          `Snapshot ${snapshotId} is already ${parsedRow.status}.`,
          409,
        );
      }
      if (parsedRow.version !== validated.expectedVersion) {
        throw new OpeningsError(
          'STALE_SNAPSHOT_VERSION',
          `Expected snapshot version ${String(validated.expectedVersion)}, found ${String(parsedRow.version)}`,
          409,
        );
      }

      const nextVersion = parsedRow.version + 1;
      const selectionHash = computeSelectionHash({
        snapshotId,
        scope: parsedRow.scope,
        version: nextVersion,
        profileVersion: parsedRow.profile_version,
        included: currentSnapshot.included.map((item) => ({
          recordId: item.recordId,
          postingId: item.postingId,
          postingVersion: item.postingVersion,
          recordRevision: item.recordRevision,
        })),
      });

      const handoffPrompt = buildBoundHandoffPrompt(
        snapshotId,
        nextVersion,
        parsedRow.scope,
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
          parsedRow.version,
        );

      if (updateRes.changes !== 1) {
        throw new OpeningsError(
          'STALE_SNAPSHOT_VERSION',
          `Concurrent modification detected on snapshot ${snapshotId}`,
          409,
        );
      }

      const finalized = this.loadSnapshotInternal(participant.participantId, snapshotId);
      this.storeSnapshotIdempotency(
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

    return runTx.immediate();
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
        `Snapshot ${snapshotId} has not been finalized for handoff.`,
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
    return snapshot;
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
    const existingItem = this.buildOpeningItem(record, profile);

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

    const effectiveRoles = profile.desiredRoles.length > 0 ? profile.desiredRoles : [posting.title];
    const evaluation = evaluateOpeningAgainstProfile(
      posting,
      profile,
      effectiveRoles,
      now,
      this.freshnessWindowMs,
    );

    const nextStatus: 'ready' | 'check_first' =
      evaluation.eligibility === 'ready' ? 'ready' : 'check_first';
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

    if (evaluation.eligibility === 'ready') {
      return {
        record: mutated.record,
        paySummary: posting.paySummary,
        location: posting.location,
        schedule: posting.facts.schedule,
        disposition: 'included',
        reason: 'Freshly verified against your latest profile and controlled catalog.',
        checkedAt: nowIso,
      };
    }

    if (posting.state === 'closed') {
      return {
        record: mutated.record,
        paySummary: posting.paySummary,
        location: posting.location,
        schedule: posting.facts.schedule,
        disposition: 'excluded_closed',
        reason: evaluation.mismatchReasons[0] ?? 'Posting is closed.',
        checkedAt: nowIso,
      };
    }

    if (evaluation.eligibility === 'mismatch') {
      return {
        record: mutated.record,
        paySummary: posting.paySummary,
        location: posting.location,
        schedule: posting.facts.schedule,
        disposition: 'excluded_mismatch',
        reason: evaluation.mismatchReasons[0] ?? 'Does not match your current must-haves.',
        checkedAt: nowIso,
      };
    }

    if (!evaluation.isFresh) {
      return {
        record: mutated.record,
        paySummary: posting.paySummary,
        location: posting.location,
        schedule: posting.facts.schedule,
        disposition: 'excluded_stale',
        reason:
          evaluation.checkFirstReasons[0] ??
          'Posting evidence is stale and needs a fresh check.',
        checkedAt: nowIso,
      };
    }

    return {
      record: mutated.record,
      paySummary: posting.paySummary,
      location: posting.location,
      schedule: posting.facts.schedule,
      disposition: 'excluded_check_first',
      reason: evaluation.checkFirstReasons[0] ?? 'Needs a check first before applying.',
      checkedAt: nowIso,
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
        JSON.stringify(params.evaluation.ruleChecks),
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
    profile: MatchingProfileSnapshot,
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
        location: posting?.location ?? profile.location,
        schedule: posting?.facts.schedule ?? 'Schedule not listed',
        status,
        source: record.source,
        siteDisplay: posting?.siteDisplay ?? 'controlled-catalog.example',
        destinationUrl: posting?.destinationUrl ?? `/jobs/${record.postingId}/apply`,
        postingState: posting?.state ?? 'open',
        freshness: 'stale',
        isVerifiedOpening: false,
        checkedAt: record.lastCheckedAt,
        profileVersionChecked: profile.profileVersion,
        profileOutdated: false,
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
    const ruleChecks = z.array(openingRuleCheckSchema).parse(JSON.parse(parsedEval.rule_checks_json));
    const checkFirstReasons = z
      .array(z.string())
      .parse(JSON.parse(parsedEval.check_first_reasons_json));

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
      freshness: parsedEval.freshness,
      isVerifiedOpening: parsedEval.is_verified_opening === 1,
      checkedAt: parsedEval.checked_at,
      profileVersionChecked: parsedEval.profile_version,
      profileOutdated: parsedEval.profile_version !== profile.profileVersion,
      fitSummary: parsedEval.fit_summary,
      fitReasons,
      ruleChecks,
      checkFirstReasons,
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

  private findSnapshotIdempotency(
    participantId: ParticipantId,
    operationKey: string,
    expectedKind: 'create_snapshot' | 'update_snapshot_item' | 'finalize_snapshot',
    expectedHash: string,
  ): ReadySetSnapshot | null {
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
    const parsed = snapshotIdempotencyRowSchema.parse(row);
    if (parsed.operation_kind !== expectedKind || parsed.payload_hash !== expectedHash) {
      throw new OpeningsError(
        'IDEMPOTENCY_CONFLICT',
        `Snapshot operation key ${operationKey} was already used with a different payload.`,
        409,
      );
    }
    const stored: unknown = JSON.parse(parsed.response_json);
    return readySetSnapshotSchema.parse(stored);
  }

  private storeSnapshotIdempotency(
    participantId: ParticipantId,
    operationKey: string,
    operationKind: 'create_snapshot' | 'update_snapshot_item' | 'finalize_snapshot',
    payloadHash: string,
    snapshotId: SnapshotId,
    snapshot: ReadySetSnapshot,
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
        snapshotId,
        JSON.stringify(snapshot),
        createdAt,
      );
  }

  private requireLatestProfile(participantId: ParticipantId): MatchingProfileSnapshot {
    const profile = this.profileReader.getLatestProfile(participantId);
    if (profile === null) {
      throw new OpeningsError(
        'NOT_FOUND',
        `No profile found for participant ${participantId}. Complete profile setup before searching.`,
        404,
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
        throw new OpeningsError('VALIDATION_ERROR', error.message, 400);
      }
      throw error;
    }
  }
}
