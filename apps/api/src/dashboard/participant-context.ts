import { Injectable } from '@nestjs/common';
import {
  parseAuthenticatedParticipant,
  parseParticipantId,
  type AuthenticatedParticipant,
  type ParticipantId,
} from '@tapjob/shared';
import type { Request } from 'express';

export const PARTICIPANT_CONTEXT_RESOLVER = Symbol('PARTICIPANT_CONTEXT_RESOLVER');

export const DEFAULT_FIXTURE_PARTICIPANT_ID: ParticipantId = parseParticipantId(
  'part_fixture_renee',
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

/**
 * Synthetic fixture identity resolver for Slice 4 before Slice 3 installs
 * real Google OAuth web sessions. Slice 3 replaces this provider via
 * PARTICIPANT_CONTEXT_RESOLVER without changing DashboardService or routes.
 */
@Injectable()
export class SyntheticFixtureParticipantResolver implements ParticipantContextResolver {
  public resolve(_request: Request): AuthenticatedParticipant {
    return DEFAULT_FIXTURE_PARTICIPANT;
  }
}
