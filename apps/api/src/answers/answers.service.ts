import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  parseOperationKey,
  type AnswerMeaningKey,
  type AnswerOperationStatusResponse,
  type AnswerRevisionPin,
  type DeleteSavedAnswerInput,
  type DeleteSavedAnswerResponse,
  type EditSavedAnswerInput,
  type EditSavedAnswerResponse,
  type ListSavedAnswersResponse,
  type ParticipantId,
  type RecordAnswerUsageInput,
  type RecordId,
  type RecordMutationResult,
  type ResolveAnswerInput,
  type ResolveAnswerResponse,
  type SavedAnswer,
  type SubmitAnswerInput,
  type SubmitAnswerResponse,
  type TransitionRecordInput,
} from '@tapjob/shared';
import type { RecordsPublicInterface } from '../records/index.js';
import {
  ANSWER_PERSISTENT_REVIEW_INVALIDATOR,
  ANSWER_REVIEW_INVALIDATOR,
  type AnswerInvalidationEvent,
  type AnswerReviewInvalidator,
  type InMemoryAnswerInvalidationListener,
} from './answer-invalidation.js';
import {
  AnswerStoreError,
  SqliteAnswerStore,
  type AnswerSnapshotVerification,
} from './answer-store.js';

export interface CommitAnswerWithRecordTransitionInput {
  readonly answerInput: SubmitAnswerInput;
  readonly transitionInput: Omit<TransitionRecordInput, 'participantId'>;
}

export interface CommitAnswerWithRecordTransitionResult {
  readonly answerResult: SubmitAnswerResponse;
  readonly recordResult: RecordMutationResult;
}

export interface AnswersPublicInterface {
  listSavedAnswers(participantId: ParticipantId): ListSavedAnswersResponse;
  getSavedAnswer(participantId: ParticipantId, meaningKey: AnswerMeaningKey): SavedAnswer | null;
  getOperationStatus(
    participantId: ParticipantId,
    operationKey: string,
  ): AnswerOperationStatusResponse;
  verifyAnswerSnapshot(
    participantId: ParticipantId,
    pinnedRevisions: readonly AnswerRevisionPin[],
  ): AnswerSnapshotVerification;
  resolveAnswerForQuestion(
    participantId: ParticipantId,
    input: ResolveAnswerInput,
  ): ResolveAnswerResponse;
  submitAnswer(participantId: ParticipantId, input: SubmitAnswerInput): SubmitAnswerResponse;
  editSavedAnswer(
    participantId: ParticipantId,
    meaningKey: AnswerMeaningKey,
    input: EditSavedAnswerInput,
  ): EditSavedAnswerResponse;
  deleteSavedAnswer(
    participantId: ParticipantId,
    meaningKey: AnswerMeaningKey,
    input: DeleteSavedAnswerInput,
  ): DeleteSavedAnswerResponse;
  recordAnswerUsage(
    participantId: ParticipantId,
    input: RecordAnswerUsageInput,
  ): { readonly answer: SavedAnswer; readonly replayed: boolean };
  commitPersistentAnswerWithRecordTransition(
    participantId: ParticipantId,
    records: RecordsPublicInterface,
    input: CommitAnswerWithRecordTransitionInput,
  ): CommitAnswerWithRecordTransitionResult;
  registerInvalidationListener(
    listener: AnswerReviewInvalidator | InMemoryAnswerInvalidationListener,
  ): () => void;
}

type PostCommitListener = AnswerReviewInvalidator | InMemoryAnswerInvalidationListener;

function isPersistentArray(
  value: AnswerReviewInvalidator | readonly AnswerReviewInvalidator[],
): value is readonly AnswerReviewInvalidator[] {
  return Array.isArray(value);
}

function isPostCommitArray(
  value: PostCommitListener | readonly PostCommitListener[],
): value is readonly PostCommitListener[] {
  return Array.isArray(value);
}

function isInMemoryListener(
  listener: PostCommitListener,
): listener is InMemoryAnswerInvalidationListener {
  return 'onAnswerInvalidated' in listener;
}

@Injectable()
export class AnswersService implements AnswersPublicInterface {
  private readonly persistentInvalidators: AnswerReviewInvalidator[];
  private readonly postCommitListeners: PostCommitListener[];

  public constructor(
    private readonly store: SqliteAnswerStore,
    @Optional()
    @Inject(ANSWER_PERSISTENT_REVIEW_INVALIDATOR)
    persistentInvalidators?: readonly AnswerReviewInvalidator[] | AnswerReviewInvalidator,
    @Optional()
    @Inject(ANSWER_REVIEW_INVALIDATOR)
    postCommitListeners?: readonly PostCommitListener[] | PostCommitListener,
  ) {
    if (persistentInvalidators === undefined) {
      this.persistentInvalidators = [];
    } else if (isPersistentArray(persistentInvalidators)) {
      this.persistentInvalidators = [...persistentInvalidators];
    } else {
      this.persistentInvalidators = [persistentInvalidators];
    }

    if (postCommitListeners === undefined) {
      this.postCommitListeners = [];
    } else if (isPostCommitArray(postCommitListeners)) {
      this.postCommitListeners = [...postCommitListeners];
    } else {
      this.postCommitListeners = [postCommitListeners];
    }
  }

  public registerInvalidationListener(listener: PostCommitListener): () => void {
    this.postCommitListeners.push(listener);
    return () => {
      const idx = this.postCommitListeners.indexOf(listener);
      if (idx >= 0) {
        this.postCommitListeners.splice(idx, 1);
      }
    };
  }

  public listSavedAnswers(participantId: ParticipantId): ListSavedAnswersResponse {
    return this.store.listActiveAnswers(participantId);
  }

  public getSavedAnswer(
    participantId: ParticipantId,
    meaningKey: AnswerMeaningKey,
  ): SavedAnswer | null {
    return this.store.getActiveAnswer(participantId, meaningKey);
  }

  public getOperationStatus(
    participantId: ParticipantId,
    operationKey: string,
  ): AnswerOperationStatusResponse {
    return this.store.getOperationStatus(participantId, operationKey);
  }

  public verifyAnswerSnapshot(
    participantId: ParticipantId,
    pinnedRevisions: readonly AnswerRevisionPin[],
  ): AnswerSnapshotVerification {
    return this.store.verifyAnswerSnapshot(participantId, pinnedRevisions);
  }

  public resolveAnswerForQuestion(
    participantId: ParticipantId,
    input: ResolveAnswerInput,
  ): ResolveAnswerResponse {
    return this.store.resolveAnswerForQuestion(participantId, input);
  }

  public submitAnswer(
    participantId: ParticipantId,
    input: SubmitAnswerInput,
  ): SubmitAnswerResponse {
    // Opt-out ("Don't save") never enters a database transaction.
    if (input.save === false) {
      const ephemeral = this.store.submitAnswer(participantId, input);
      if (ephemeral.outcome !== 'accepted_once') {
        throw new AnswerStoreError('VALIDATION_ERROR', 'Expected ephemeral opt-out outcome.');
      }
      return {
        outcome: 'accepted_once',
        persisted: false,
        meaningKey: ephemeral.meaningKey,
        canonicalQuestion: ephemeral.canonicalQuestion,
        shortLabel: ephemeral.shortLabel,
        question: ephemeral.question,
        value: ephemeral.value,
        replayed: false,
        invalidatedRecordIds: [],
      };
    }

    const { response, postCommitEvent } = this.store.runInTransaction((): {
      response: SubmitAnswerResponse;
      postCommitEvent: AnswerInvalidationEvent | null;
    } => {
      const result = this.store.submitAnswer(participantId, input);
      if (result.outcome !== 'saved') {
        throw new AnswerStoreError('VALIDATION_ERROR', 'Expected persistent save outcome.');
      }

      if (result.replayed) {
        return {
          response: {
            outcome: 'saved',
            persisted: true,
            answer: result.answer,
            replayed: true,
            invalidatedRecordIds: [...result.invalidatedRecordIds],
          },
          postCommitEvent: null,
        };
      }

      let invalidatedRecordIds: RecordId[] = [];
      let eventToEmit: AnswerInvalidationEvent | null = null;
      if (result.updatedExistingActive) {
        const event: AnswerInvalidationEvent = {
          participantId,
          meaningKey: result.answer.meaningKey,
          action: 'edited',
          answerRevision: result.answer.revision,
          occurredAt: result.answer.updatedAt,
        };
        invalidatedRecordIds = this.runPersistentInvalidators(event);
        this.store.setOperationInvalidatedRecordIds(
          participantId,
          parseOperationKey(input.operationKey),
          invalidatedRecordIds,
        );
        eventToEmit = event;
      }

      return {
        response: {
          outcome: 'saved',
          persisted: true,
          answer: result.answer,
          replayed: false,
          invalidatedRecordIds,
        },
        postCommitEvent: eventToEmit,
      };
    });

    if (postCommitEvent !== null) {
      this.store.runPostCommitWalHygiene();
      this.notifyPostCommitListenersIsolated(postCommitEvent);
    }

    return response;
  }

  public editSavedAnswer(
    participantId: ParticipantId,
    meaningKey: AnswerMeaningKey,
    input: EditSavedAnswerInput,
  ): EditSavedAnswerResponse {
    const { response, postCommitEvent } = this.store.runInTransaction((): {
      response: EditSavedAnswerResponse;
      postCommitEvent: AnswerInvalidationEvent | null;
    } => {
      const result = this.store.editSavedAnswer(participantId, meaningKey, input);
      if (result.replayed) {
        return {
          response: {
            answer: result.answer,
            replayed: true,
            invalidatedRecordIds: [...result.invalidatedRecordIds],
          },
          postCommitEvent: null,
        };
      }

      const event: AnswerInvalidationEvent = {
        participantId,
        meaningKey,
        action: 'edited',
        answerRevision: result.answer.revision,
        occurredAt: result.answer.updatedAt,
      };
      const invalidatedRecordIds = this.runPersistentInvalidators(event);
      this.store.setOperationInvalidatedRecordIds(
        participantId,
        input.operationKey,
        invalidatedRecordIds,
      );

      return {
        response: {
          answer: result.answer,
          replayed: false,
          invalidatedRecordIds,
        },
        postCommitEvent: event,
      };
    });

    if (postCommitEvent !== null) {
      this.store.runPostCommitWalHygiene();
      this.notifyPostCommitListenersIsolated(postCommitEvent);
    }

    return response;
  }

  public deleteSavedAnswer(
    participantId: ParticipantId,
    meaningKey: AnswerMeaningKey,
    input: DeleteSavedAnswerInput,
  ): DeleteSavedAnswerResponse {
    const { response, postCommitEvent } = this.store.runInTransaction((): {
      response: DeleteSavedAnswerResponse;
      postCommitEvent: AnswerInvalidationEvent | null;
    } => {
      const result = this.store.deleteSavedAnswer(participantId, meaningKey, input);
      if (result.replayed) {
        return {
          response: {
            meaningKey: result.meaningKey,
            deletedAt: result.deletedAt,
            revision: result.revision,
            replayed: true,
            invalidatedRecordIds: [...result.invalidatedRecordIds],
          },
          postCommitEvent: null,
        };
      }

      const event: AnswerInvalidationEvent = {
        participantId,
        meaningKey,
        action: 'deleted',
        answerRevision: result.revision,
        occurredAt: result.deletedAt,
      };
      const invalidatedRecordIds = this.runPersistentInvalidators(event);
      this.store.setOperationInvalidatedRecordIds(
        participantId,
        input.operationKey,
        invalidatedRecordIds,
      );

      return {
        response: {
          meaningKey: result.meaningKey,
          deletedAt: result.deletedAt,
          revision: result.revision,
          replayed: false,
          invalidatedRecordIds,
        },
        postCommitEvent: event,
      };
    });

    if (postCommitEvent !== null) {
      this.store.runPostCommitWalHygiene();
      this.notifyPostCommitListenersIsolated(postCommitEvent);
    }

    return response;
  }

  public recordAnswerUsage(
    participantId: ParticipantId,
    input: RecordAnswerUsageInput,
  ): { readonly answer: SavedAnswer; readonly replayed: boolean } {
    return this.store.recordUsage(participantId, input);
  }

  /**
   * Transactional seam for the Slice 4 Dashboard Needs You adapter:
   * commits a persistent saved answer and its linked RecordsService transition
   * atomically in one BEGIN IMMEDIATE + SAVEPOINT transaction, reusing the caller's
   * operationKey and recording only `{ meaningKey, answerRevision }` in record metadata
   * (never storing raw answer values in application_record_events).
   *
   * Rejects `save: false` here because one-off answers must stay strictly in Slice 9's
   * live in-memory form attempt and cannot resume a persisted record transition.
   */
  public commitPersistentAnswerWithRecordTransition(
    participantId: ParticipantId,
    records: RecordsPublicInterface,
    input: CommitAnswerWithRecordTransitionInput,
  ): CommitAnswerWithRecordTransitionResult {
    if (input.answerInput.save === false) {
      throw new AnswerStoreError(
        'VALIDATION_ERROR',
        'One-off answers cannot persist a record transition outside a live Slice 9 attempt.',
      );
    }

    const { combined, postCommitEvent } = this.store.runInTransaction((): {
      combined: CommitAnswerWithRecordTransitionResult;
      postCommitEvent: AnswerInvalidationEvent | null;
    } => {
      const storeResult = this.store.submitAnswer(participantId, input.answerInput);
      if (storeResult.outcome !== 'saved') {
        throw new AnswerStoreError('VALIDATION_ERROR', 'Expected persistent save outcome.');
      }

      let invalidatedRecordIds: RecordId[] = [...storeResult.invalidatedRecordIds];
      let eventToEmit: AnswerInvalidationEvent | null = null;
      if (!storeResult.replayed && storeResult.updatedExistingActive) {
        const event: AnswerInvalidationEvent = {
          participantId,
          meaningKey: storeResult.answer.meaningKey,
          action: 'edited',
          answerRevision: storeResult.answer.revision,
          occurredAt: storeResult.answer.updatedAt,
        };
        invalidatedRecordIds = this.runPersistentInvalidators(event);
        this.store.setOperationInvalidatedRecordIds(
          participantId,
          parseOperationKey(input.answerInput.operationKey),
          invalidatedRecordIds,
        );
        eventToEmit = event;
      }

      const recordResult = records.transitionRecord({
        ...input.transitionInput,
        participantId,
        operationKey: input.answerInput.operationKey,
        metadata: {
          ...(input.transitionInput.metadata ?? {}),
          meaningKey: storeResult.answer.meaningKey,
          answerRevision: storeResult.answer.revision,
        },
      });

      return {
        combined: {
          answerResult: {
            outcome: 'saved',
            persisted: true,
            answer: storeResult.answer,
            replayed: storeResult.replayed,
            invalidatedRecordIds,
          },
          recordResult,
        },
        postCommitEvent: eventToEmit,
      };
    });

    if (postCommitEvent !== null) {
      this.store.runPostCommitWalHygiene();
      this.notifyPostCommitListenersIsolated(postCommitEvent);
    }

    return combined;
  }

  private runPersistentInvalidators(event: AnswerInvalidationEvent): RecordId[] {
    const deduped = new Set<RecordId>();
    for (const invalidator of this.persistentInvalidators) {
      for (const recordId of invalidator.invalidateAffectedReviews(event)) {
        deduped.add(recordId);
      }
    }
    return [...deduped];
  }

  private notifyPostCommitListenersIsolated(event: AnswerInvalidationEvent): void {
    for (const listener of this.postCommitListeners) {
      try {
        if (isInMemoryListener(listener)) {
          listener.onAnswerInvalidated(event);
        } else {
          listener.invalidateAffectedReviews(event);
        }
      } catch {
        // Isolate post-commit in-memory listener failures so committed SQLite state
        // and sibling listeners are never rolled back or interrupted.
        // Slice 9 independently verifies answer revisions via verifyAnswerSnapshot().
      }
    }
  }
}
