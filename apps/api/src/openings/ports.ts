import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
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

export class FailClosedOpeningsIdentityResolver implements OpeningsIdentityPort {
  public resolveParticipant(): AuthenticatedParticipant {
    throw new OpeningsError(
      'UNAUTHORIZED',
      'A verified participant session is required to access openings.',
      401,
    );
  }
}

export function isDisposableDatabasePath(dbPath: string): boolean {
  const trimmed = dbPath.trim();
  if (trimmed === ':memory:') {
    return true;
  }
  const normalizedTarget = resolve(trimmed);
  const normalizedTmpRoot = resolve(tmpdir());
  const tmpPrefix = normalizedTmpRoot.endsWith(sep)
    ? normalizedTmpRoot
    : `${normalizedTmpRoot}${sep}`;

  if (process.platform === 'win32') {
    return normalizedTarget.toLowerCase().startsWith(tmpPrefix.toLowerCase());
  }
  return normalizedTarget.startsWith(tmpPrefix);
}

export function isSyntheticFixtureModeAllowed(
  dbPath: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.NODE_ENV === 'production') {
    return false;
  }
  if (env.TAPJOB_SYNTHETIC_FIXTURE_MODE !== 'enabled') {
    return false;
  }
  return isDisposableDatabasePath(dbPath);
}
