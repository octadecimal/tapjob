import { parseParticipantId, type AuthenticatedParticipant } from '@tapjob/shared';

export const PROFILE_IDENTITY_RESOLVER = Symbol('PROFILE_IDENTITY_RESOLVER');

export interface ProfileRequestContext {
  readonly method: string;
  readonly path: string;
  header(name: string): string | undefined;
}

export interface ProfileRequestActor extends AuthenticatedParticipant {
  readonly email?: string;
}

export type ProfileIdentityResolution =
  | { readonly status: 'authenticated'; readonly actor: ProfileRequestActor }
  | { readonly status: 'unauthenticated'; readonly message?: string }
  | { readonly status: 'forbidden'; readonly message?: string };

/**
 * Injectable seam for Slice 3's verified web-session and CSRF/method verification.
 * Returning `unauthenticated` produces HTTP 401; returning `forbidden` produces HTTP 403
 * before any state mutation executes.
 */
export interface ProfileIdentityResolver {
  resolve(req: ProfileRequestContext): ProfileIdentityResolution;
}

const SYNTHETIC_PREVIEW_ACTOR: ProfileRequestActor = {
  participantId: parseParticipantId('part_synthetic_renee'),
  role: 'participant',
  authSource: 'web_session',
  subjectId: 'sub_synthetic_renee',
  displayName: 'Renee Calloway',
  email: 'renee.calloway@example.com',
};

const TEST_SUITE_ACTORS: Readonly<Record<string, ProfileRequestActor>> = {
  renee: SYNTHETIC_PREVIEW_ACTOR,
  alex: {
    participantId: parseParticipantId('part_synthetic_alex'),
    role: 'participant',
    authSource: 'web_session',
    subjectId: 'sub_synthetic_alex',
    displayName: 'Alex Mercer',
    email: 'alex.mercer@example.com',
  },
  operator: {
    participantId: parseParticipantId('part_synthetic_operator'),
    role: 'operator',
    authSource: 'web_session',
    subjectId: 'sub_synthetic_operator',
    displayName: 'Dana Whitfield',
    email: 'dana.whitfield@example.com',
  },
};

const TEST_SUITE_SCOPED_FIXTURE_PATTERN = /^(renee|alex)(?::([a-z0-9-]{1,32}))?$/;

/**
 * Default resolver fails closed (returns `unauthenticated` -> 401 Unauthorized) unless
 * Slice 3 overrides PROFILE_IDENTITY_RESOLVER with a verified session & CSRF resolver,
 * or a non-production test/synthetic-preview environment explicitly opts in.
 */
export function createDefaultProfileIdentityResolver(
  env: NodeJS.ProcessEnv = process.env,
): ProfileIdentityResolver {
  return {
    resolve(req: ProfileRequestContext): ProfileIdentityResolution {
      if (env.NODE_ENV === 'production') {
        return { status: 'unauthenticated' };
      }

      const mode = env.TAPJOB_TEST_FIXTURE_IDENTITY?.trim();
      if (mode === 'synthetic-preview') {
        return { status: 'authenticated', actor: SYNTHETIC_PREVIEW_ACTOR };
      }

      if (mode === 'test-suite') {
        const requested = req.header('x-tapjob-test-fixture')?.trim();
        if (requested === 'anonymous') {
          return { status: 'unauthenticated' };
        }
        if (requested === 'forbidden') {
          return {
            status: 'forbidden',
            message: 'Session verification failed for this request.',
          };
        }
        if (requested === undefined || requested.length === 0) {
          return { status: 'authenticated', actor: SYNTHETIC_PREVIEW_ACTOR };
        }
        if (requested === 'operator') {
          const op = TEST_SUITE_ACTORS.operator;
          return op !== undefined
            ? { status: 'authenticated', actor: op }
            : { status: 'unauthenticated' };
        }
        const match = TEST_SUITE_SCOPED_FIXTURE_PATTERN.exec(requested);
        if (match === null) {
          return { status: 'unauthenticated' };
        }
        const persona = match[1];
        const scopeSuffix = match[2];
        if (persona === undefined) {
          return { status: 'unauthenticated' };
        }
        const base = TEST_SUITE_ACTORS[persona];
        if (base === undefined) {
          return { status: 'unauthenticated' };
        }
        if (scopeSuffix === undefined) {
          return { status: 'authenticated', actor: base };
        }
        return {
          status: 'authenticated',
          actor: {
            ...base,
            participantId: parseParticipantId(`${base.participantId}_${scopeSuffix}`),
            subjectId: `${base.subjectId}_${scopeSuffix}`,
          },
        };
      }

      return { status: 'unauthenticated' };
    },
  };
}
