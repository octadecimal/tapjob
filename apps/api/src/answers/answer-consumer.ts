import { Injectable } from '@nestjs/common';
import {
  parseAuthenticatedParticipant,
  type AnswerMeaningKey,
  type AnswerRevisionPin,
  type AnswerScope,
  type AuthenticatedParticipant,
  type ListSavedAnswersResponse,
  type RecordAnswerUsageInput,
  type ResolveAnswerInput,
  type ResolveAnswerResponse,
  type SavedAnswer,
  type SubmitAnswerInput,
  type SubmitAnswerResponse,
} from '@tapjob/shared';
import type { InMemoryAnswerInvalidationListener } from './answer-invalidation.js';
import { AnswerStoreError, type AnswerSnapshotVerification } from './answer-store.js';
import { AnswersService } from './answers.service.js';

export interface ScopedAnswerCallerContext {
  readonly participant: AuthenticatedParticipant;
  readonly grantedScopes: readonly AnswerScope[];
}

/**
 * Documented scoped consumer contract for Slice 9 (form filling & simulation)
 * and Slice 6 (OAuth/MCP scope enforcement).
 *
 * Contract guarantees:
 * - Strict owner isolation: every call binds strictly to `caller.participant.participantId`
 *   (operators cannot access another participant's saved answers).
 * - Explicit scope enforcement: reads require `answers:read`; persistent or one-off
 *   submissions and usage increments require `answers:write`.
 * - Edit and delete remain web-only per Decision 13.
 * - One-off (`save: false`) answers return in-memory only without persistence or fabricated
 *   meaning keys; Slice 9 keeps one-off values exclusively in its live attempt memory and
 *   clears them on completion, deletion, cancellation, or expiry.
 * - Stale review rejection: Slice 9 pins `{ meaningKey, revision }` on `review_ready` and
 *   re-verifies with `verifyPinnedRevisions()` before releasing data or completing simulation,
 *   while optionally subscribing to `registerInMemoryInvalidationListener()` to proactively
 *   clear in-memory form/receiver buffers after a web edit or deletion commits.
 */
export interface Slice9AnswersConsumerContract {
  listScopedAnswers(caller: ScopedAnswerCallerContext): ListSavedAnswersResponse;
  getScopedAnswer(
    caller: ScopedAnswerCallerContext,
    meaningKey: AnswerMeaningKey,
  ): SavedAnswer | null;
  resolveQuestionForAttempt(
    caller: ScopedAnswerCallerContext,
    input: ResolveAnswerInput,
  ): ResolveAnswerResponse;
  submitAnswerForAttempt(
    caller: ScopedAnswerCallerContext,
    input: SubmitAnswerInput,
  ): SubmitAnswerResponse;
  recordUsageForCompletedSimulation(
    caller: ScopedAnswerCallerContext,
    input: RecordAnswerUsageInput,
  ): { readonly answer: SavedAnswer; readonly replayed: boolean };
  verifyPinnedRevisions(
    caller: ScopedAnswerCallerContext,
    pins: readonly AnswerRevisionPin[],
  ): AnswerSnapshotVerification;
  registerInMemoryInvalidationListener(listener: InMemoryAnswerInvalidationListener): () => void;
}

function verifyCaller(
  caller: ScopedAnswerCallerContext,
  requiredScope: AnswerScope,
): AuthenticatedParticipant {
  const verified = parseAuthenticatedParticipant(caller.participant);
  if (!caller.grantedScopes.includes(requiredScope)) {
    throw new AnswerStoreError(
      'UNAUTHORIZED',
      `Missing required scope ${requiredScope}.`,
    );
  }
  return verified;
}

@Injectable()
export class ScopedAnswersConsumer implements Slice9AnswersConsumerContract {
  public constructor(private readonly answersService: AnswersService) {}

  public listScopedAnswers(caller: ScopedAnswerCallerContext): ListSavedAnswersResponse {
    const participant = verifyCaller(caller, 'answers:read');
    return this.answersService.listSavedAnswers(participant.participantId);
  }

  public getScopedAnswer(
    caller: ScopedAnswerCallerContext,
    meaningKey: AnswerMeaningKey,
  ): SavedAnswer | null {
    const participant = verifyCaller(caller, 'answers:read');
    return this.answersService.getSavedAnswer(participant.participantId, meaningKey);
  }

  public resolveQuestionForAttempt(
    caller: ScopedAnswerCallerContext,
    input: ResolveAnswerInput,
  ): ResolveAnswerResponse {
    const participant = verifyCaller(caller, 'answers:read');
    return this.answersService.resolveAnswerForQuestion(participant.participantId, input);
  }

  public submitAnswerForAttempt(
    caller: ScopedAnswerCallerContext,
    input: SubmitAnswerInput,
  ): SubmitAnswerResponse {
    const participant = verifyCaller(caller, 'answers:write');
    return this.answersService.submitAnswer(participant.participantId, input);
  }

  public recordUsageForCompletedSimulation(
    caller: ScopedAnswerCallerContext,
    input: RecordAnswerUsageInput,
  ): { readonly answer: SavedAnswer; readonly replayed: boolean } {
    const participant = verifyCaller(caller, 'answers:write');
    return this.answersService.recordAnswerUsage(participant.participantId, input);
  }

  public verifyPinnedRevisions(
    caller: ScopedAnswerCallerContext,
    pins: readonly AnswerRevisionPin[],
  ): AnswerSnapshotVerification {
    const participant = verifyCaller(caller, 'answers:read');
    return this.answersService.verifyAnswerSnapshot(participant.participantId, pins);
  }

  public registerInMemoryInvalidationListener(
    listener: InMemoryAnswerInvalidationListener,
  ): () => void {
    return this.answersService.registerInvalidationListener(listener);
  }
}
