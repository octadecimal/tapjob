import { Injectable } from '@nestjs/common';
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
        const suffix = receiptCount === 1 ? '1 synthetic receipt tracked.' : `${String(receiptCount)} synthetic receipts tracked.`;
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

@Injectable()
export class DashboardService {
  public constructor(private readonly records: RecordsService) {}

  public getOverview(participant: AuthenticatedParticipant): DashboardOverviewResponse {
    const now = new Date();
    const nowMs = now.getTime();
    const counts = this.records.getDashboardCounts(participant.participantId);
    const allRecords = this.records.listRecords(participant.participantId, {
      includeDismissed: true,
    });
    const recordMap = new Map(allRecords.map((rec) => [rec.id, rec]));

    let latestCheckedAt: string | null = null;
    for (const rec of allRecords) {
      if (latestCheckedAt === null || rec.lastCheckedAt > latestCheckedAt) {
        latestCheckedAt = rec.lastCheckedAt;
      }
    }

    const needsYouRecords = allRecords.filter(
      (rec) => rec.status === 'needs_you' || rec.status === 'ready_for_review',
    );
    const needsYou: NeedsYouItem[] = needsYouRecords.map((rec) => {
      const events = this.records.listEvents(participant.participantId, rec.id);
      const latestEvent = events[events.length - 1];
      const whereToContinue = resolveWhereToContinue(rec, latestEvent) ?? 'chatgpt';
      const questionPrompt = readStringMeta(latestEvent, 'questionPrompt');
      const handoffPrompt = readStringMeta(latestEvent, 'handoffPrompt');
      const canResolveInline = rec.status === 'needs_you' && questionPrompt !== null;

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
        questionPrompt,
        handoffPrompt,
        isSimulated: rec.isSimulated,
        lastCheckedAt: rec.lastCheckedAt,
        isStale: isStaleTimestamp(rec.lastCheckedAt, nowMs),
      };
    });

    // Count tracked receipts across simulated records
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
      lastCheckedAt: latestCheckedAt,
      isStale: latestCheckedAt !== null ? isStaleTimestamp(latestCheckedAt, nowMs) : false,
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

    let latestCheckedAt: string | null = null;
    for (const rec of matching) {
      if (latestCheckedAt === null || rec.lastCheckedAt > latestCheckedAt) {
        latestCheckedAt = rec.lastCheckedAt;
      }
    }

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
        isStale: isStaleTimestamp(rec.lastCheckedAt, nowMs),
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
      lastCheckedAt: latestCheckedAt,
      isStale: latestCheckedAt !== null ? isStaleTimestamp(latestCheckedAt, nowMs) : false,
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
      isStale: isStaleTimestamp(record.lastCheckedAt, nowMs),
      summaryLine: buildSummaryLine(record, latestEvent, receiptCount),
      whereToContinue: resolveWhereToContinue(record, latestEvent),
      receiptCount,
      timeline,
      fetchedAt: now.toISOString(),
    };
  }

  public resolveNeedsYou(
    participant: AuthenticatedParticipant,
    recordId: RecordId,
    rawInput: ResolveNeedsYouInput,
  ): RecordMutationResult {
    const parsed = resolveNeedsYouInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new RecordStoreError('VALIDATION_ERROR', parsed.error.message);
    }

    const input = parsed.data;
    const isCancel = input.resolution === 'return_to_openings';

    return this.records.transitionRecord({
      participantId: participant.participantId,
      recordId,
      expectedRevision: input.expectedRevision,
      eventType: isCancel ? 'attempt_cancelled' : 'attempt_resumed',
      toStatus: isCancel ? 'ready' : 'filling',
      operationKey: input.operationKey,
      metadata: {
        resolution: input.resolution,
        optedOutOfSaving: input.saveAnswer === false,
        answeredInline: input.resolution === 'answer_provided',
      },
    });
  }
}
