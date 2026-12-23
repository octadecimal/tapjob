import { Injectable } from '@nestjs/common';
import {
  matchingProfileSnapshotSchema,
  type AuthenticatedParticipant,
  type MatchingProfileSnapshot,
  type RoleInferenceMode,
} from '@tapjob/shared';
import { ProfileService } from '../profile/index.js';
import type { ProfileReaderPort } from './ports.js';

const MAX_EXPLICIT_ROLE_LENGTH = 80;
const MAX_EXPLICIT_ROLE_WORDS = 6;
const MAX_EXPLICIT_ROLES_COUNT = 50;

/**
 * Extracts concise, explicit role titles from Profile's free-form `desiredRoles`
 * field (up to 500 chars). Long prose sentences or multi-sentence paragraphs are
 * intentionally excluded here so raw prose is never treated as a verified exact
 * role title; the full original text is preserved on `desiredRolesText` for
 * truthful role-inference prompting.
 */
export function parseDesiredRolesText(raw: string): string[] {
  const seen = new Set<string>();
  const roles: string[] = [];

  for (const segment of raw.split(/[,\n;]+/)) {
    const normalized = segment.trim().replace(/\s+/g, ' ');
    if (normalized.length === 0) {
      continue;
    }
    if (normalized.length > MAX_EXPLICIT_ROLE_LENGTH) {
      continue;
    }
    if (/[.!?]/.test(normalized)) {
      continue;
    }
    if (normalized.split(/\s+/).length > MAX_EXPLICIT_ROLE_WORDS) {
      continue;
    }
    const dedupeKey = normalized.toLowerCase();
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    roles.push(normalized);
    if (roles.length >= MAX_EXPLICIT_ROLES_COUNT) {
      break;
    }
  }

  return roles;
}

function resolveEffectiveInferenceMode(
  explicitRoles: readonly string[],
  profileMode: RoleInferenceMode,
  hasResume: boolean,
  hasExperience: boolean,
): RoleInferenceMode {
  if (explicitRoles.length > 0) {
    return 'explicit_roles';
  }
  if (profileMode !== 'explicit_roles') {
    return profileMode;
  }
  if (hasResume && hasExperience) {
    return 'infer_from_resume_and_experience';
  }
  if (hasResume) {
    return 'infer_from_resume';
  }
  if (hasExperience) {
    return 'infer_from_experience';
  }
  return 'insufficient_profile_context';
}

/**
 * Adapter that reads the authenticated actor's latest completed scoped profile
 * from Slice 5's ProfileService without exposing private PDF bytes or bypassing
 * ProfileService's ownership checks.
 */
@Injectable()
export class ProfileServiceProfileReader implements ProfileReaderPort {
  public constructor(private readonly profileService: ProfileService) {}

  public getLatestProfile(actor: AuthenticatedParticipant): MatchingProfileSnapshot | null {
    const scoped = this.profileService.readScopedProfile({
      actor,
      targetParticipantId: actor.participantId,
      purpose: 'job_matching',
    });

    if (!scoped?.setupCompleted) {
      return null;
    }

    const rawDesiredRoles = scoped.desiredRoles.trim();
    const explicitRoles = parseDesiredRolesText(rawDesiredRoles);
    const hasResume = scoped.resume !== null;
    const hasExperience = scoped.experienceSummary.trim().length > 0;
    const roleInferenceMode = resolveEffectiveInferenceMode(
      explicitRoles,
      scoped.roleInferenceMode,
      hasResume,
      hasExperience,
    );

    return matchingProfileSnapshotSchema.parse({
      participantId: scoped.participantId,
      profileVersion: `prof_r${String(scoped.revision)}`,
      updatedAt: scoped.updatedAt,
      firstName: scoped.firstName,
      resumeFilename: scoped.resume?.fileName ?? null,
      workExperience: scoped.experienceSummary,
      desiredRoles: explicitRoles,
      desiredRolesText: rawDesiredRoles,
      roleInferenceMode,
      location: scoped.location,
      workplaceTypes: scoped.workplaceModes,
      relocation: scoped.relocation ?? 'no',
      mustHaves: scoped.mustHaves,
    });
  }
}
