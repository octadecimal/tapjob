import { parseParticipantId, type AuthenticatedParticipant } from '@tapjob/shared';

export const PROFILE_IDENTITY_RESOLVER = Symbol('PROFILE_IDENTITY_RESOLVER');

export interface ProfileHeaderReader {
  header(name: string): string | undefined;
}

export interface ProfileRequestActor extends AuthenticatedParticipant {
  readonly email?: string;
}

export interface ProfileIdentityResolver {
  resolve(req: ProfileHeaderReader): ProfileRequestActor | null;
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
 * Default resolver fails closed (returns null -> 401 Unauthorized) unless
 * Slice 3 overrides PROFILE_IDENTITY_RESOLVER with a verified session resolver,
 * or a non-production test/synthetic-preview environment explicitly opts in.
 */
export function createDefaultProfileIdentityResolver(
  env: NodeJS.ProcessEnv = process.env,
): ProfileIdentityResolver {
  return {
    resolve(req: ProfileHeaderReader): ProfileRequestActor | null {
      if (env.NODE_ENV === 'production') {
        return null;
      }

      const mode = env.TAPJOB_TEST_FIXTURE_IDENTITY?.trim();
      if (mode === 'synthetic-preview') {
        return SYNTHETIC_PREVIEW_ACTOR;
      }

      if (mode === 'test-suite') {
        const requested = req.header('x-tapjob-test-fixture')?.trim();
        if (requested === 'anonymous') {
          return null;
        }
        if (requested === undefined || requested.length === 0) {
          return SYNTHETIC_PREVIEW_ACTOR;
        }
        if (requested === 'operator') {
          return TEST_SUITE_ACTORS.operator ?? null;
        }
        const match = TEST_SUITE_SCOPED_FIXTURE_PATTERN.exec(requested);
        if (match === null) {
          return null;
        }
        const persona = match[1];
        const scopeSuffix = match[2];
        if (persona === undefined) {
          return null;
        }
        const base = TEST_SUITE_ACTORS[persona];
        if (base === undefined) {
          return null;
        }
        if (scopeSuffix === undefined) {
          return base;
        }
        return {
          ...base,
          participantId: parseParticipantId(`${base.participantId}_${scopeSuffix}`),
          subjectId: `${base.subjectId}_${scopeSuffix}`,
        };
      }

      return null;
    },
  };
}
