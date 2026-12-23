import { Inject, Injectable } from '@nestjs/common';
import type {
  ParticipantId,
  ParticipantProfile,
  SaveProfileStepInput,
  ScopedProfileSnapshot,
} from '@tapjob/shared';
import { DATABASE_CONNECTION, type DatabaseConnection } from '../database/index.js';
import {
  type DeleteResumePdfInput,
  type OriginalResumePdf,
  type PinnedOriginalResumeReadScope,
  type ProfileMutationResult,
  type ProfilePublicInterface,
  type ProfileReadScope,
  SqliteProfileStore,
  type UploadResumePdfInput,
} from './profile-store.js';

@Injectable()
export class ProfileService implements ProfilePublicInterface {
  private readonly store: SqliteProfileStore;

  public constructor(
    @Inject(DATABASE_CONNECTION)
    connection: DatabaseConnection,
  ) {
    this.store = new SqliteProfileStore(connection.db);
  }

  public getProfile(participantId: ParticipantId): ParticipantProfile | null {
    return this.store.getProfile(participantId);
  }

  public getProfileOrDefault(participantId: ParticipantId): ParticipantProfile {
    return this.store.getProfileOrDefault(participantId);
  }

  public saveStep(
    participantId: ParticipantId,
    input: SaveProfileStepInput,
  ): ProfileMutationResult {
    return this.store.saveStep(participantId, input);
  }

  public uploadResumePdf(
    participantId: ParticipantId,
    input: UploadResumePdfInput,
  ): ProfileMutationResult {
    return this.store.uploadResumePdf(participantId, input);
  }

  public deleteResumePdf(
    participantId: ParticipantId,
    input: DeleteResumePdfInput,
  ): ProfileMutationResult {
    return this.store.deleteResumePdf(participantId, input);
  }

  public readScopedProfile(scope: ProfileReadScope): ScopedProfileSnapshot | null {
    return this.store.readScopedProfile(scope);
  }

  public readPinnedOriginalResumePdf(scope: PinnedOriginalResumeReadScope): OriginalResumePdf {
    return this.store.readPinnedOriginalResumePdf(scope);
  }
}
