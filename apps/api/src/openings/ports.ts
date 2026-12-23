import type {
  AuthenticatedParticipant,
  ControlledCatalogPosting,
  MatchingProfileSnapshot,
  OpeningsErrorCode,
  ParticipantId,
  PostingId,
} from '@tapjob/shared';
import type { Request } from 'express';

export const OPENINGS_PROFILE_READER = Symbol('OPENINGS_PROFILE_READER');
export const OPENINGS_CATALOG_PROVIDER = Symbol('OPENINGS_CATALOG_PROVIDER');
export const OPENINGS_CLOCK = Symbol('OPENINGS_CLOCK');
export const OPENINGS_IDENTITY_RESOLVER = Symbol('OPENINGS_IDENTITY_RESOLVER');
export const OPENINGS_FRESHNESS_WINDOW_MS = Symbol('OPENINGS_FRESHNESS_WINDOW_MS');

export const DEFAULT_FRESHNESS_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface ProfileReaderPort {
  getLatestProfile(participantId: ParticipantId): MatchingProfileSnapshot | null;
}

export interface ControlledCatalogPort {
  listPostings(): readonly ControlledCatalogPosting[];
  getPostingById(postingId: PostingId): ControlledCatalogPosting | null;
  getPostingByDestinationUrl(destinationUrl: string): ControlledCatalogPosting | null;
  normalizeDestinationUrl(destinationUrl: string): string;
}

export interface OpeningsClockPort {
  now(): Date;
}

export interface OpeningsIdentityPort {
  resolveParticipant(request?: Request): AuthenticatedParticipant;
}

export class OpeningsError extends Error {
  public readonly code: OpeningsErrorCode;
  public readonly httpStatus: number;
  public readonly details?: Record<string, unknown>;

  public constructor(
    code: OpeningsErrorCode,
    message: string,
    httpStatus = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'OpeningsError';
    this.code = code;
    this.httpStatus = httpStatus;
    if (details !== undefined) {
      this.details = details;
    }
  }
}
