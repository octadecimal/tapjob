import { Injectable, UnauthorizedException } from '@nestjs/common';
import { tmpdir } from 'node:os';
import { relative, resolve } from 'node:path';
import {
  SYNTHETIC_FIXTURE_PARTICIPANT_ID_RAW,
  parseAuthenticatedParticipant,
  parseParticipantId,
  type AuthenticatedParticipant,
  type ParticipantId,
  type RecordId,
} from '@tapjob/shared';
import type { Request } from 'express';

export const PARTICIPANT_CONTEXT_RESOLVER = Symbol('PARTICIPANT_CONTEXT_RESOLVER');
export const NEEDS_YOU_ANSWER_HANDLER = Symbol('NEEDS_YOU_ANSWER_HANDLER');

export const DEFAULT_FIXTURE_PARTICIPANT_ID: ParticipantId = parseParticipantId(
  SYNTHETIC_FIXTURE_PARTICIPANT_ID_RAW,
);

export const DEFAULT_FIXTURE_PARTICIPANT: AuthenticatedParticipant =
  parseAuthenticatedParticipant({
    participantId: DEFAULT_FIXTURE_PARTICIPANT_ID,
    role: 'participant',
    authSource: 'web_session',
    subjectId: 'sub_fixture_renee',
    displayName: 'Renee',
  });

export interface ParticipantContextResolver {
  resolve(request: Request): AuthenticatedParticipant;
}

export interface NeedsYouAnswerSubmission {
  readonly participantId: ParticipantId;
  readonly recordId: RecordId;
  readonly questionPrompt: string;
  readonly answerText: string;
  readonly saveAnswer: boolean;
}

export interface NeedsYouAnswerResult {
  readonly accepted: boolean;
  readonly reason?: string;
}

/**
 * Integration seam for Slice 8 (Saved Answers). Until Slice 8 binds a real
 * answer handler, inline question resolution remains unavailable and never
 * discards answers or transitions paused question records.
 */
export interface NeedsYouAnswerHandler {
  submitAnswer(input: NeedsYouAnswerSubmission): NeedsYouAnswerResult;
}

export interface SyntheticFixtureOptions {
  readonly enabled?: boolean;
  readonly seed?: boolean;
}

export function isDisposableFixtureDbPath(dbPath: string): boolean {
  if (dbPath === ':memory:') {
    return true;
  }
  const resolvedDb = resolve(dbPath);
  const resolvedTmp = resolve(tmpdir());
  const rel = relative(resolvedTmp, resolvedDb);
  return rel.length > 0 && !rel.startsWith('..') && !resolve(rel).startsWith(resolvedDb);
}

export function isSyntheticFixtureModeEnabled(options?: SyntheticFixtureOptions): boolean {
  if (process.env.NODE_ENV === 'production') {
    return false;
  }
  if (options?.enabled === true) {
    return true;
  }
  if (options?.enabled === false) {
    return false;
  }
  return process.env.TAPJOB_SYNTHETIC_FIXTURE_MODE === 'enabled';
}

export function isSyntheticFixtureSeedRequested(options?: SyntheticFixtureOptions): boolean {
  if (!isSyntheticFixtureModeEnabled(options)) {
    return false;
  }
  if (options?.seed === true) {
    return true;
  }
  if (options?.seed === false) {
    return false;
  }
  return process.env.TAPJOB_SEED_SYNTHETIC_FIXTURE === 'populated';
}

/**
 * Default fail-closed resolver. Denies all private dashboard reads and
 * mutations until Slice 3 wires verified Google OAuth web sessions + CSRF,
 * or non-production synthetic fixture mode is explicitly enabled on a
 * disposable database.
 */
@Injectable()
export class FailClosedParticipantResolver implements ParticipantContextResolver {
  public resolve(_request: Request): AuthenticatedParticipant {
    throw new UnauthorizedException({
      code: 'UNAUTHENTICATED',
      message: 'A verified session is required.',
    });
  }
}

/**
 * Non-production synthetic fixture resolver used only when explicitly opted in
 * against a disposable SQLite database. Never active in production or against
 * live durable database paths.
 */
@Injectable()
export class SyntheticFixtureParticipantResolver implements ParticipantContextResolver {
  public resolve(_request: Request): AuthenticatedParticipant {
    return DEFAULT_FIXTURE_PARTICIPANT;
  }
}
