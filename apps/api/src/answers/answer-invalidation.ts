import {
  parseOperationKey,
  type AnswerMeaningKey,
  type ApplicationRecordEvent,
  type ParticipantId,
  type RecordId,
} from '@tapjob/shared';
import type { RecordsPublicInterface } from '../records/index.js';

/**
 * Injection token for persistent transactional invalidators (e.g., RecordsReviewInvalidator).
 * Persistent invalidators run INSIDE the same SQLite BEGIN IMMEDIATE transaction as the
 * answer mutation so partial failures roll back both the answer write and any prior record
 * transitions atomically.
 */
export const ANSWER_PERSISTENT_REVIEW_INVALIDATOR = Symbol('ANSWER_PERSISTENT_REVIEW_INVALIDATOR');

/**
 * Injection token for post-commit in-memory listeners (e.g., Slice 9 clearing transient
 * server/receiver form attempt buffers). Each listener runs AFTER the SQLite transaction
 * commits and is isolated so a listener error never rolls back committed database state.
 */
export const ANSWER_REVIEW_INVALIDATOR = Symbol('ANSWER_REVIEW_INVALIDATOR');

export interface AnswerInvalidationEvent {
  readonly participantId: ParticipantId;
  readonly meaningKey: AnswerMeaningKey;
  readonly action: 'edited' | 'deleted';
  readonly answerRevision: number;
  readonly occurredAt: string;
}

export interface AnswerReviewInvalidator {
  invalidateAffectedReviews(event: AnswerInvalidationEvent): readonly RecordId[];
}

export interface InMemoryAnswerInvalidationListener {
  onAnswerInvalidated(event: AnswerInvalidationEvent): void;
}

function isRecordAffectedByMeaning(
  events: readonly ApplicationRecordEvent[],
  meaningKey: AnswerMeaningKey,
): boolean {
  let latestReviewReady: ApplicationRecordEvent | undefined;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const candidate = events[i];
    if (candidate?.eventType === 'review_ready') {
      latestReviewReady = candidate;
      break;
    }
  }

  if (latestReviewReady === undefined) {
    return true;
  }

  // Prefer explicit revision pins recorded by Slice 9 (answerRevisions: { [meaningKey]: rev })
  const pinnedRevisions = latestReviewReady.metadata.answerRevisions;
  if (
    pinnedRevisions !== undefined &&
    pinnedRevisions !== null &&
    typeof pinnedRevisions === 'object' &&
    !Array.isArray(pinnedRevisions)
  ) {
    return Object.prototype.hasOwnProperty.call(pinnedRevisions, meaningKey);
  }

  // Fallback to explicit usedAnswerMeanings array when present
  const used = latestReviewReady.metadata.usedAnswerMeanings;
  if (used !== undefined) {
    if (!Array.isArray(used)) {
      return true;
    }
    return used.includes(meaningKey);
  }

  // Fail safe when an older review_ready event did not record specific meanings.
  return true;
}

/**
 * Persistent invalidator that runs inside AnswersService's shared SQLite transaction
 * via RecordsService (which uses SAVEPOINT when called within an active transaction).
 *
 * Stable invalidation semantics for Slice 9:
 * - Every edit or deletion of a saved answer transitions all affected owner-scoped
 *   `ready_for_review` records to `needs_you` (`review_invalidated`) atomically with
 *   the monotonic `saved_answers.revision` increment.
 * - `simulated` records and unrelated/other-owner records are never mutated.
 * - Event metadata records only `{ reason, meaningKey, answerRevision }` (never answer values).
 * - Even if a post-commit in-memory listener fails or the server restarts, Slice 9 rejects
 *   stale reviews by verifying both `record.status === 'ready_for_review'` and
 *   `AnswersService.verifyAnswerSnapshot(participantId, pinnedRevisions)`.
 */
export class RecordsReviewInvalidator implements AnswerReviewInvalidator {
  public constructor(private readonly records: RecordsPublicInterface) {}

  public invalidateAffectedReviews(event: AnswerInvalidationEvent): readonly RecordId[] {
    const pendingReviews = this.records.listRecords(event.participantId, {
      statuses: ['ready_for_review'],
    });
    const invalidated: RecordId[] = [];

    for (const record of pendingReviews) {
      const events = this.records.listEvents(event.participantId, record.id);
      if (!isRecordAffectedByMeaning(events, event.meaningKey)) {
        continue;
      }

      const operationKey = parseOperationKey(
        `ans_inv_${event.meaningKey}_r${String(event.answerRevision)}_${record.id}`.slice(0, 128),
      );
      const reason =
        event.action === 'deleted' ? 'saved_answer_deleted' : 'saved_answer_edited';

      // Runs inside the outer BEGIN IMMEDIATE transaction (via SAVEPOINT in SqliteRecordStore).
      // Any error propagates and rolls back the entire outer transaction atomically.
      // Metadata intentionally omits any answer text to preserve retention guarantees.
      this.records.transitionRecord({
        participantId: event.participantId,
        recordId: record.id,
        expectedRevision: record.revision,
        eventType: 'review_invalidated',
        toStatus: 'needs_you',
        operationKey,
        occurredAt: event.occurredAt,
        metadata: {
          reason,
          meaningKey: event.meaningKey,
          answerRevision: event.answerRevision,
        },
      });
      invalidated.push(record.id);
    }

    return invalidated;
  }
}
