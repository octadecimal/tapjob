import { Injectable } from '@nestjs/common';
import type { ParticipantId, RecordMutationResult } from '@tapjob/shared';
import type {
  NeedsYouAnswerHandler,
  NeedsYouQuestionInspection,
  NeedsYouTransactionalAnswerResolution,
} from '../dashboard/index.js';
import { RecordStoreError, RecordsService } from '../records/index.js';
import { AnswerStoreError } from './answer-store.js';
import { AnswersService } from './answers.service.js';

/**
 * Single verified Slice 4 Dashboard adapter connecting Needs You inline answers
 * to Saved Answers. Commits persistent answers and the linked RecordsService
 * transition inside one shared SQLite BEGIN IMMEDIATE + SAVEPOINT transaction
 * with operationKey replay and answerRevision metadata.
 *
 * Refuses `saveAnswer: false` here so one-off answer text stays strictly in
 * memory (never written to SQLite/events/replay) and never triggers a
 * misleading record resume while Slice 9's live attempt consumer is absent.
 */
@Injectable()
export class DashboardAnswerAdapter implements NeedsYouAnswerHandler {
  public readonly supportsOneOffDelivery = false;

  public constructor(
    private readonly answers: AnswersService,
    private readonly records: RecordsService,
  ) {}

  public inspectQuestion(
    participantId: ParticipantId,
    questionPrompt: string,
  ): NeedsYouQuestionInspection {
    const resolved = this.answers.resolveAnswerForQuestion(participantId, {
      question: questionPrompt,
    });
    if (resolved.outcome === 'rejected_sensitive') {
      return {
        canResolveInline: false,
        answerRevision: null,
        hasExistingSavedAnswer: false,
        answerMeaningKey: null,
        supportsOneOffAnswer: false,
        unavailableReason: resolved.message,
      };
    }
    if (resolved.outcome === 'reused') {
      return {
        canResolveInline: true,
        answerRevision: resolved.answer.revision,
        hasExistingSavedAnswer: true,
        answerMeaningKey: resolved.meaningKey,
        supportsOneOffAnswer: false,
        unavailableReason: null,
      };
    }
    if (resolved.reason === 'not_saved') {
      return {
        canResolveInline: true,
        answerRevision: resolved.currentRevision ?? 0,
        hasExistingSavedAnswer: false,
        answerMeaningKey: resolved.meaningKey ?? null,
        supportsOneOffAnswer: false,
        unavailableReason: null,
      };
    }
    return {
      canResolveInline: false,
      answerRevision: null,
      hasExistingSavedAnswer: false,
      answerMeaningKey: null,
      supportsOneOffAnswer: false,
      unavailableReason:
        'This question cannot be saved as a reusable answer yet. Answer it in ChatGPT when live filling is connected, or return the opening to Openings.',
    };
  }

  public resolveInlineAnswerTransactionally(
    input: NeedsYouTransactionalAnswerResolution,
  ): RecordMutationResult {
    if (!input.saveAnswer) {
      throw new RecordStoreError(
        'VALIDATION_ERROR',
        'One-off answers cannot resume a paused application here until live form filling is connected. Your answer was not saved.',
      );
    }

    try {
      const result = this.answers.commitPersistentAnswerWithRecordTransition(
        input.participantId,
        this.records,
        {
          answerInput: {
            question: input.questionPrompt,
            value: input.answerText,
            save: true,
            operationKey: input.operationKey,
            ...(input.expectedAnswerRevision !== undefined
              ? { expectedRevision: input.expectedAnswerRevision }
              : {}),
          },
          transitionInput: input.transitionInput,
        },
      );
      return result.recordResult;
    } catch (error) {
      if (error instanceof AnswerStoreError) {
        switch (error.code) {
          case 'STALE_REVISION':
            throw new RecordStoreError('STALE_REVISION', error.message);
          case 'STALE_REPLAY':
          case 'IDEMPOTENCY_CONFLICT':
            throw new RecordStoreError('IDEMPOTENCY_CONFLICT', error.message);
          case 'NOT_FOUND':
            throw new RecordStoreError('NOT_FOUND', error.message);
          case 'SENSITIVE_REJECTED':
          case 'QUESTION_REQUIRES_CLARIFICATION':
          case 'CONFIRMATION_REQUIRED':
          case 'VALIDATION_ERROR':
          case 'UNAUTHORIZED':
            throw new RecordStoreError('VALIDATION_ERROR', error.message);
        }
      }
      throw error;
    }
  }
}
