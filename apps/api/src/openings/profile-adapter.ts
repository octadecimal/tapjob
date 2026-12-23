import { Injectable } from '@nestjs/common';
import {
  matchingProfileSnapshotSchema,
  type AuthenticatedParticipant,
  type MatchingProfileSnapshot,
} from '@tapjob/shared';
import { ProfileService } from '../profile/index.js';
import type { ProfileReaderPort } from './ports.js';

function parseDesiredRolesText(raw: string): string[] {
  return raw
    .split(/[,\n;]+/)
    .map((role) => role.trim())
    .filter((role) => role.length > 0);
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

    return matchingProfileSnapshotSchema.parse({
      participantId: scoped.participantId,
      profileVersion: `prof_r${String(scoped.revision)}`,
      updatedAt: scoped.updatedAt,
      firstName: scoped.firstName,
      resumeFilename: scoped.resume?.fileName ?? null,
      workExperience: scoped.experienceSummary,
      desiredRoles: parseDesiredRolesText(scoped.desiredRoles),
      roleInferenceMode: scoped.roleInferenceMode,
      location: scoped.location,
      workplaceTypes: scoped.workplaceModes,
      relocation: scoped.relocation ?? 'no',
      mustHaves: scoped.mustHaves,
    });
  }
}
