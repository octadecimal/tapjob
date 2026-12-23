import { Injectable } from '@nestjs/common';
import {
  parseAuthenticatedParticipant,
  type AnswerScope,
  type AuthenticatedParticipant,
  type ListSavedAnswersResponse,
  type ResolveAnswerInput,
  type ResolveAnswerResponse,
  type SubmitAnswerInput,
  type SubmitAnswerResponse,
} from '@tapjob/shared';
import { AnswerStoreError } from './answer-store.js';
import { AnswersService } from './answers.service.js';

export interface McpAnswerGrantContext {
  readonly participant: AuthenticatedParticipant;
  readonly grantedScopes: readonly AnswerScope[];
}

function assertScope(
  grantedScopes: readonly AnswerScope[] | undefined,
  requiredScope: AnswerScope,
): void {
  if (grantedScopes !== undefined && !grantedScopes.includes(requiredScope)) {
    throw new AnswerStoreError(
      'UNAUTHORIZED',
      `Missing required scope ${requiredScope}.`,
    );
  }
}

/**
 * Transport-agnostic, owner-scoped MCP handler surface ready for Slice 9 to register
 * on Slice 6's authenticated MCP endpoint.
 *
 * Per Decision 13, MCP tools support readback, resolution, and ordinary answer submission
 * (honoring "Don't save" before persistence). Editing and deleting saved answers are
 * intentionally web-only actions and are NOT exposed on MCP handlers.
 */
@Injectable()
export class AnswerMcpHandlers {
  public constructor(private readonly answersService: AnswersService) {}

  public listSavedAnswers(
    participant: AuthenticatedParticipant,
    grantedScopes?: readonly AnswerScope[],
  ): ListSavedAnswersResponse {
    const verified = parseAuthenticatedParticipant(participant);
    assertScope(grantedScopes, 'answers:read');
    return this.answersService.listSavedAnswers(verified.participantId);
  }

  public resolveAnswer(
    participant: AuthenticatedParticipant,
    input: ResolveAnswerInput,
    grantedScopes?: readonly AnswerScope[],
  ): ResolveAnswerResponse {
    const verified = parseAuthenticatedParticipant(participant);
    assertScope(grantedScopes, 'answers:read');
    return this.answersService.resolveAnswerForQuestion(verified.participantId, input);
  }

  public submitAnswer(
    participant: AuthenticatedParticipant,
    input: SubmitAnswerInput,
    grantedScopes?: readonly AnswerScope[],
  ): SubmitAnswerResponse {
    const verified = parseAuthenticatedParticipant(participant);
    assertScope(grantedScopes, 'answers:write');
    return this.answersService.submitAnswer(verified.participantId, input);
  }
}
