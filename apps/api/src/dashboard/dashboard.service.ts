import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  resolveNeedsYouInputSchema,
  type ActivityItem,
  type ApplicationDetailResponse,
  type ApplicationGroup,
  type ApplicationRecord,
  type ApplicationRecordEvent,
  type ApplicationSummaryItem,
  type ApplicationTimelineItem,
  type ApplicationsListResponse,
  type AuthenticatedParticipant,
  type DashboardOverviewResponse,
  type NeedsYouItem,
  type RecordId,
  type RecordMutationResult,
  type RecordStatus,
  type ResolveNeedsYouInput,
  type WhereToContinue,
} from '@tapjob/shared';
import { RecordStoreError, RecordsService } from '../records/index.js';
import {
  NEEDS_YOU_ANSWER_HANDLER,
  type DashboardFormAttemptCoordinator,
  type NeedsYouAnswerHandler,
} from './participant-context.js';

const STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000;

const APPLICATION_STATUSES: readonly RecordStatus[] = [
  'needs_you',
  'ready_for_review',
  'filling',
  'simulated',
  'dismissed',
];

function isStaleTimestamp(isoTimestamp: string, nowMs: number): boolean {
  const parsed = Date.parse(isoTimestamp);
  if (Number.isNaN(parsed)) {
    return true;
  }
  return nowMs - parsed > STALE_THRESHOLD_MS;
}

function readStringMeta(event: ApplicationRecordEvent | undefined, key: string): string | null {
  if (event === undefined) {
    return null;
  }
  const value = event.metadata[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function resolveWhereToContinue(
  record: ApplicationRecord,
  latestEvent: ApplicationRecordEvent | undefined,
): WhereToContinue | null {
  if (record.status !== 'needs_you' && record.status !== 'ready_for_review') {
    return null;
  }
  const raw = readStringMeta(latestEvent, 'whereToContinue');
  if (raw === 'here' || raw === 'chatgpt') {
    return raw;
  }
  if (readStringMeta(latestEvent, 'questionPrompt') !== null) {
    return 'here';
  }
  return 'chatgpt';
}

function formatReceiptKindLabel(receiptKind: string | null): string {
  if (receiptKind === null) {
    return 'receipt update';
  }
  return receiptKind.replaceAll('_', ' ');
}

function describeEvent(event: ApplicationRecordEvent): string {
  switch (event.eventType) {
    case 'lead_saved':
      return 'Saved to Openings';
    case 'lead_verified':
      return 'Verified opening details';
    case 'lead_rechecked':
      return 'Rechecked opening details';
    case 'lead_dismissed':
      return 'Dismissed opening';
    case 'lead_restored':
      return 'Restored opening to Check first';
    case 'attempt_started':
      return 'Started filling the application form';
    case 'attempt_paused': {
      const question = readStringMeta(event, 'questionPrompt');
      if (question !== null) {
        return `Paused for your answer: "${question}"`;
      }
      const detail = readStringMeta(event, 'detail');
      return detail ?? 'Paused and waiting for you';
    }
    case 'attempt_resumed': {
      const resolution = readStringMeta(event, 'resolution');
      if (resolution === 'answer_provided') {
        return 'You answered the paused question';
      }
      return 'Resumed application progress';
    }
    case 'attempt_restarted':
      return 'Restarted the application attempt';
    case 'attempt_cancelled':
      return 'Returned opening to Ready to apply';
    case 'attempt_invalidated':
      return 'Attempt paused because opening details changed';
    case 'review_ready':
      return 'Form filled and ready for your review before simulation';
    case 'review_invalidated':
      return 'Review expired and needs your attention';
    case 'simulation_completed':
      return 'Completed explicit simulation (not sent to a real employer)';
    case 'receipt_recorded': {
      const kind = formatReceiptKindLabel(readStringMeta(event, 'receiptKind'));
      return `Tracked synthetic ${kind} (simulation remains simulated)`;
    }
  }
}

function buildSummaryLine(
  record: ApplicationRecord,
  latestEvent: ApplicationRecordEvent | undefined,
  receiptCount: number,
): string {
  const metaDetail = readStringMeta(latestEvent, 'detail');
  switch (record.status) {
    case 'needs_you': {
      const question = readStringMeta(latestEvent, 'questionPrompt');
      if (question !== null) {
        return `Paused for your answer: "${question}"`;
      }
      return metaDetail ?? 'Paused and waiting for you to continue.';
    }
    case 'ready_for_review':
      return (
        metaDetail ??
        'Filled in and waiting for your review before completing the simulation.'
      );
    case 'filling':
      return 'In progress. ChatGPT can continue this form next.';
    case 'simulated':
      if (receiptCount > 0) {
        const suffix =
          receiptCount === 1
            ? '1 synthetic receipt tracked.'
            : `${String(receiptCount)} synthetic receipts tracked.`;
        return `Simulated completion (not sent to a real employer). ${suffix}`;
      }
      return 'Simulated completion (not sent to a real employer).';
    case 'dismissed':
      return 'Dismissed from active openings.';
    case 'ready':
      return 'Ready to apply.';
    case 'check_first':
      return 'Needs a quick check before applying.';
  }
}

function statusesForGroup(group: ApplicationGroup): readonly RecordStatus[] {
  switch (group) {
    case 'needs_you':
      return ['needs_you', 'ready_for_review'];
    case 'in_progress':
      return ['filling'];
    case 'simulated':
      return ['simulated'];
    case 'closed':
      return ['dismissed'];
    case 'all':
      return APPLICATION_STATUSES;
  }
}

const TERMINAL_STATUSES = new Set<RecordStatus>(['simulated', 'dismissed']);

function summarizeCheckFreshness(
  records: readonly ApplicationRecord[],
  nowMs: number,
): {
  readonly lastCheckedAt: string | null;
  readonly oldestCheckedAt: string | null;
  readonly staleCount: number;
  readonly isStale: boolean;
} {
  let latestCheckedAt: string | null = null;
  let oldestActionableCheckedAt: string | null = null;
  let staleCount = 0;

  for (const rec of records) {
    if (latestCheckedAt === null || rec.lastCheckedAt > latestCheckedAt) {
      latestCheckedAt = rec.lastCheckedAt;
    }
    if (!TERMINAL_STATUSES.has(rec.status)) {
      if (
        oldestActionableCheckedAt === null ||
        rec.lastCheckedAt < oldestActionableCheckedAt
      ) {
        oldestActionableCheckedAt = rec.lastCheckedAt;
      }
      if (isStaleTimestamp(rec.lastCheckedAt, nowMs)) {
        staleCount += 1;
      }
    }
  }

  return {
    lastCheckedAt: latestCheckedAt,
    oldestCheckedAt: oldestActionableCheckedAt,
    staleCount,
    isStale: staleCount > 0,
  };
}

@Injectable()
export class DashboardService {
  private formAttemptCoordinator: DashboardFormAttemptCoordinator | null = null;

  public constructor(
    private readonly records: RecordsService,
    @Optional()
    @Inject(NEEDS_YOU_ANSWER_HANDLER)
    private readonly answerHandler: NeedsYouAnswerHandler | null = null,
  ) {}

  public registerFormAttemptCoordinator(
    coordinator: DashboardFormAttemptCoordinator,
  ): () => void {
    this.formAttemptCoordinator = coordinator;
    return () => {
      if (this.formAttemptCoordinator === coordinator) {
        this.formAttemptCoordinator = null;
      }
    };
  }

  public getOverview(participant: AuthenticatedParticipant): DashboardOverviewResponse {
    const now = new Date();
    const nowMs = now.getTime();
    const counts = this.records.getDashboardCounts(participant.participantId);
    const allRecords = this.records.listRecords(participant.participantId, {
      includeDismissed: true,
    });
    const recordMap = new Map(allRecords.map((rec) => [rec.id, rec]));
    const freshness = summarizeCheckFreshness(allRecords, nowMs);

    const needsYouRecords = allRecords.filter(
      (rec) => rec.status === 'needs_you' || rec.status === 'ready_for_review',
    );
    const needsYou: NeedsYouItem[] = needsYouRecords.map((rec) => {
      const events = this.records.listEvents(participant.participantId, rec.id);
      const latestEvent = events[events.length - 1];
      const formInspection =
        this.formAttemptCoordinator?.inspectNeedsYouRecord(participant, rec) ?? null;

      if (formInspection !== null) {
        const headline =
          rec.status === 'ready_for_review'
            ? `${rec.title}: ready for your review`
            : formInspection.questionPrompt !== null
              ? `${rec.employer}: a question for you`
              : `${rec.employer}: needs you to continue`;
        return {
          recordId: rec.id,
          revision: rec.revision,
          title: rec.title,
          employer: rec.employer,
          status: rec.status === 'ready_for_review' ? 'ready_for_review' : 'needs_you',
          headline,
          detail: formInspection.detail,
          whereToContinue: formInspection.whereToContinue,
          canResolveInline: formInspection.canResolveInline,
          inlineUnavailableReason: formInspection.inlineUnavailableReason,
          questionPrompt: formInspection.questionPrompt,
          handoffPrompt: formInspection.handoffPrompt,
          answerRevision: formInspection.answerRevision,
          hasExistingSavedAnswer: formInspection.hasExistingSavedAnswer,
          answerMeaningKey: formInspection.answerMeaningKey,
          supportsOneOffAnswer: formInspection.supportsOneOffAnswer,
          canMarkReady: formInspection.canMarkReady,
          canReturnToOpenings: formInspection.canReturnToOpenings,
          canRestartForm: formInspection.canRestartForm,
          formAttemptStatus: formInspection.formAttemptStatus,
          isSimulated: rec.isSimulated,
          lastCheckedAt: rec.lastCheckedAt,
          isStale: isStaleTimestamp(rec.lastCheckedAt, nowMs),
        };
      }

      const questionPrompt = readStringMeta(latestEvent, 'questionPrompt');
      const hasAnswerHandler = this.answerHandler !== null;
      const inspection =
        rec.status === 'needs_you' &&
        questionPrompt !== null &&
        this.answerHandler?.inspectQuestion !== undefined
          ? this.answerHandler.inspectQuestion(participant.participantId, questionPrompt)
          : null;
      const canResolveInline =
        rec.status === 'needs_you' &&
        questionPrompt !== null &&
        (inspection !== null ? inspection.canResolveInline : hasAnswerHandler);
      const inlineUnavailableReason =
        rec.status === 'needs_you' && questionPrompt !== null
          ? inspection !== null
            ? inspection.unavailableReason
            : !hasAnswerHandler
              ? 'Inline answer saving is not connected yet. Answer this question in ChatGPT, or return the opening to Openings.'
              : null
          : null;
      const answerRevision = inspection !== null ? inspection.answerRevision : null;
      const hasExistingSavedAnswer = inspection !== null ? inspection.hasExistingSavedAnswer : false;
      const answerMeaningKey = inspection !== null ? inspection.answerMeaningKey : null;
      const supportsOneOffAnswer =
        inspection !== null
          ? inspection.supportsOneOffAnswer
          : (this.answerHandler?.supportsOneOffDelivery ?? true);
      const whereToContinue: WhereToContinue = canResolveInline
        ? 'here'
        : questionPrompt !== null
          ? 'chatgpt'
          : (resolveWhereToContinue(rec, latestEvent) ?? 'chatgpt');
      const existingPrompt = readStringMeta(latestEvent, 'handoffPrompt');
      const handoffPrompt =
        existingPrompt ??
        (questionPrompt !== null && !canResolveInline
          ? `Answer the paused question for ${rec.employer}: "${questionPrompt}"`
          : null);

      const headline =
        rec.status === 'ready_for_review'
          ? `${rec.title}: ready for your review`
          : questionPrompt !== null
            ? `${rec.employer}: a question for you`
            : `${rec.employer}: needs you to continue`;

      return {
        recordId: rec.id,
        revision: rec.revision,
        title: rec.title,
        employer: rec.employer,
        status: rec.status === 'ready_for_review' ? 'ready_for_review' : 'needs_you',
        headline,
        detail: buildSummaryLine(rec, latestEvent, 0),
        whereToContinue,
        canResolveInline,
        inlineUnavailableReason,
        questionPrompt,
        handoffPrompt,
        answerRevision,
        hasExistingSavedAnswer,
        answerMeaningKey,
        supportsOneOffAnswer,
        isSimulated: rec.isSimulated,
        lastCheckedAt: rec.lastCheckedAt,
        isStale: isStaleTimestamp(rec.lastCheckedAt, nowMs),
      };
    });

    let receiptsTracked = 0;
    for (const rec of allRecords) {
      if (rec.status === 'simulated') {
        const evs = this.records.listEvents(participant.participantId, rec.id);
        receiptsTracked += evs.filter((e) => e.eventType === 'receipt_recorded').length;
      }
    }

    const recentEvents = this.records.listRecentEvents(participant.participantId, 10);
    const recentActivity: ActivityItem[] = recentEvents.map((ev) => {
      const rec = recordMap.get(ev.recordId);
      const title = rec?.title ?? 'Application';
      const employer = rec?.employer ?? 'Employer';
      return {
        eventId: ev.id,
        recordId: ev.recordId,
        title,
        employer,
        eventType: ev.eventType,
        summary: `${title} at ${employer}: ${describeEvent(ev)}`,
        isSimulated: rec?.isSimulated ?? ev.eventType === 'simulation_completed',
        occurredAt: ev.occurredAt,
      };
    });

    return {
      participant: {
        id: participant.participantId,
        displayName: participant.displayName ?? 'Participant',
        role: participant.role,
      },
      counts,
      summary: {
        openingsSaved: counts.ready + counts.checkFirst,
        inProgress: counts.filling + counts.needsYou + counts.readyForReview,
        simulated: counts.simulated,
        needsYou: counts.needsYou + counts.readyForReview,
        receiptsTracked,
      },
      needsYou,
      recentActivity,
      lastCheckedAt: freshness.lastCheckedAt,
      oldestCheckedAt: freshness.oldestCheckedAt,
      staleCount: freshness.staleCount,
      isStale: freshness.isStale,
      fetchedAt: now.toISOString(),
    };
  }

  public listApplications(
    participant: AuthenticatedParticipant,
    group: ApplicationGroup = 'all',
  ): ApplicationsListResponse {
    const now = new Date();
    const nowMs = now.getTime();
    const counts = this.records.getDashboardCounts(participant.participantId);
    const matching = this.records.listRecords(participant.participantId, {
      statuses: statusesForGroup(group),
      includeDismissed: group === 'closed' || group === 'all',
    });
    const freshness = summarizeCheckFreshness(matching, nowMs);

    const applications: ApplicationSummaryItem[] = matching.map((rec) => {
      const events = this.records.listEvents(participant.participantId, rec.id);
      const latestEvent = events[events.length - 1];
      const receiptCount = events.filter((e) => e.eventType === 'receipt_recorded').length;
      return {
        recordId: rec.id,
        revision: rec.revision,
        title: rec.title,
        employer: rec.employer,
        status: rec.status,
        isSimulated: rec.isSimulated,
        summaryLine: buildSummaryLine(rec, latestEvent, receiptCount),
        receiptCount,
        lastCheckedAt: rec.lastCheckedAt,
        updatedAt: rec.updatedAt,
        isStale: !TERMINAL_STATUSES.has(rec.status) && isStaleTimestamp(rec.lastCheckedAt, nowMs),
      };
    });

    return {
      participant: {
        id: participant.participantId,
        displayName: participant.displayName ?? 'Participant',
        role: participant.role,
      },
      counts,
      needsYouCount: counts.needsYou + counts.readyForReview,
      applications,
      lastCheckedAt: freshness.lastCheckedAt,
      oldestCheckedAt: freshness.oldestCheckedAt,
      staleCount: freshness.staleCount,
      isStale: freshness.isStale,
      fetchedAt: now.toISOString(),
    };
  }

  public getApplicationDetail(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
  ): ApplicationDetailResponse {
    const now = new Date();
    const nowMs = now.getTime();
    const record = this.records.getRecordById(participant.participantId, recordId);
    if (record === null) {
      throw new RecordStoreError('NOT_FOUND', `Application ${recordId} was not found`);
    }

    const events = this.records.listEvents(participant.participantId, recordId);
    const latestEvent = events[events.length - 1];
    const receiptCount = events.filter((e) => e.eventType === 'receipt_recorded').length;

    const timeline: ApplicationTimelineItem[] = events.map((event) => ({
      event,
      label: describeEvent(event),
      receiptKind:
        event.eventType === 'receipt_recorded' ? readStringMeta(event, 'receiptKind') : null,
    }));

    return {
      record,
      isStale: !TERMINAL_STATUSES.has(record.status) && isStaleTimestamp(record.lastCheckedAt, nowMs),
      summaryLine: buildSummaryLine(record, latestEvent, receiptCount),
      whereToContinue: resolveWhereToContinue(record, latestEvent),
      receiptCount,
      timeline,
      fetchedAt: now.toISOString(),
    };
  }

  public async resolveNeedsYou(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    rawInput: ResolveNeedsYouInput,
  ): Promise<RecordMutationResult> {
    const parsed = resolveNeedsYouInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new RecordStoreError('VALIDATION_ERROR', parsed.error.message);
    }

    const input = parsed.data;
    if (this.formAttemptCoordinator !== null) {
      const delegated = await this.formAttemptCoordinator.resolveNeedsYouRecord(
        participant,
        recordId,
        input,
      );
      if (delegated !== null) {
        return delegated;
      }
    }
    const isCancel = input.resolution === 'return_to_openings';
    const transitionPayload = {
      participantId: participant.participantId,
      recordId,
      expectedRevision: input.expectedRevision,
      eventType: isCancel ? ('attempt_cancelled' as const) : ('attempt_resumed' as const),
      toStatus: isCancel ? ('ready' as const) : ('filling' as const),
      operationKey: input.operationKey,
      metadata: {
        resolution: input.resolution,
        optedOutOfSaving: input.saveAnswer === false,
        answeredInline: input.resolution === 'answer_provided',
      },
    };

    const existing = this.records.getRecordById(participant.participantId, recordId);
    if (existing === null) {
      throw new RecordStoreError('NOT_FOUND', `Application ${recordId} was not found`);
    }

    const events = this.records.listEvents(participant.participantId, recordId);
    const matchingOpIndex = events.findIndex((event) => event.operationKey === input.operationKey);
    if (matchingOpIndex >= 0) {
      if (
        input.resolution === 'answer_provided' &&
        this.answerHandler?.resolveInlineAnswerTransactionally !== undefined
      ) {
        let pausedQuestionPrompt: string | null = null;
        for (let i = matchingOpIndex - 1; i >= 0; i -= 1) {
          const candidate = readStringMeta(events[i], 'questionPrompt');
          if (candidate !== null) {
            pausedQuestionPrompt = candidate;
            break;
          }
        }
        if (pausedQuestionPrompt !== null) {
          const { participantId: _unusedParticipantId, ...transitionInput } = transitionPayload;
          return this.answerHandler.resolveInlineAnswerTransactionally({
            participantId: participant.participantId,
            recordId,
            expectedRevision: input.expectedRevision,
            ...(input.expectedAnswerRevision !== undefined
              ? { expectedAnswerRevision: input.expectedAnswerRevision }
              : {}),
            operationKey: input.operationKey,
            questionPrompt: pausedQuestionPrompt,
            answerText: input.answerText ?? '',
            saveAnswer: input.saveAnswer !== false,
            transitionInput,
          });
        }
      }
      return this.records.transitionRecord(transitionPayload);
    }

    if (existing.revision !== input.expectedRevision) {
      throw new RecordStoreError(
        'STALE_REVISION',
        `Expected revision ${String(input.expectedRevision)}, found ${String(existing.revision)}`,
      );
    }

    const latestEvent = events[events.length - 1];
    const questionPrompt = readStringMeta(latestEvent, 'questionPrompt');
    const whereToContinue = resolveWhereToContinue(existing, latestEvent);

    if (input.resolution === 'answer_provided') {
      if (existing.status !== 'needs_you' || questionPrompt === null) {
        throw new RecordStoreError(
          'INVALID_TRANSITION',
          'This step is not waiting for an inline question answer.',
        );
      }
      if (this.answerHandler === null) {
        throw new RecordStoreError(
          'INVALID_TRANSITION',
          'Inline answer saving is not available until Saved Answers is connected.',
        );
      }
      if (this.answerHandler.resolveInlineAnswerTransactionally !== undefined) {
        const { participantId: _unusedParticipantId, ...transitionInput } = transitionPayload;
        return this.answerHandler.resolveInlineAnswerTransactionally({
          participantId: participant.participantId,
          recordId,
          expectedRevision: input.expectedRevision,
          ...(input.expectedAnswerRevision !== undefined
            ? { expectedAnswerRevision: input.expectedAnswerRevision }
            : {}),
          operationKey: input.operationKey,
          questionPrompt,
          answerText: input.answerText ?? '',
          saveAnswer: input.saveAnswer !== false,
          transitionInput,
        });
      }
      if (this.answerHandler.submitAnswer === undefined) {
        throw new RecordStoreError(
          'INVALID_TRANSITION',
          'Inline answer saving is not available until Saved Answers is connected.',
        );
      }
      const answerResult = this.answerHandler.submitAnswer({
        participantId: participant.participantId,
        recordId,
        questionPrompt,
        answerText: input.answerText ?? '',
        saveAnswer: input.saveAnswer !== false,
      });
      if (!answerResult.accepted) {
        throw new RecordStoreError(
          'VALIDATION_ERROR',
          answerResult.reason ?? 'Answer was not accepted.',
        );
      }
    } else if (input.resolution === 'continue_in_chatgpt') {
      if (
        existing.status !== 'needs_you' ||
        whereToContinue !== 'chatgpt' ||
        questionPrompt !== null
      ) {
        throw new RecordStoreError(
          'INVALID_TRANSITION',
          'Only a ChatGPT-paused step without a pending question can be marked ready to continue.',
        );
      }
    } else if (
      existing.status !== 'needs_you' &&
      existing.status !== 'ready_for_review'
    ) {
      throw new RecordStoreError(
        'INVALID_TRANSITION',
        `Cannot return an application in status ${existing.status} to Openings.`,
      );
    }

    return this.records.transitionRecord(transitionPayload);
  }
}
