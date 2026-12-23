import { createHash, randomBytes } from 'node:crypto';
import {
  deriveRoleInferenceMode,
  getNextMissingSetupStep,
  operationKeySchema,
  participantProfileSchema,
  profileCurrentStepSchema,
  profileWizardStepSchema,
  relocationPreferenceSchema,
  resumeIdSchema,
  resumeMetadataSchema,
  saveProfileStepInputSchema,
  scopedProfileSnapshotSchema,
  workplaceModeSchema,
  type AuthenticatedParticipant,
  type NormalizedSaveProfileStepInput,
  type OperationKey,
  type ParticipantId,
  type ParticipantProfile,
  type ProfileErrorCode,
  type ProfileWizardStep,
  type ResumeId,
  type ResumeMetadata,
  type SaveProfileStepInput,
  type ScopedProfileSnapshot,
} from '@tapjob/shared';
import type Database from 'better-sqlite3';
import { z, ZodError } from 'zod';
import { validateOriginalPdfUpload } from './pdf-validation.js';

export class ProfileStoreError extends Error {
  public readonly code: ProfileErrorCode;
  public readonly fieldErrors?: Readonly<Record<string, string>>;

  public constructor(
    code: ProfileErrorCode,
    message: string,
    fieldErrors?: Readonly<Record<string, string>>,
  ) {
    super(message);
    this.name = 'ProfileStoreError';
    this.code = code;
    if (fieldErrors !== undefined) {
      this.fieldErrors = fieldErrors;
    }
  }
}

export interface ProfileMutationResult {
  readonly profile: ParticipantProfile;
  readonly replayed: boolean;
}

export interface UploadResumePdfInput {
  readonly fileName: string;
  readonly contentType: string | undefined;
  readonly bytes: Buffer;
  readonly operationKey: OperationKey;
  readonly expectedRevision?: number;
  readonly mode?: 'setup' | 'edit';
}

export interface DeleteResumePdfInput {
  readonly operationKey: OperationKey;
  readonly expectedRevision?: number;
}

export interface ProfileReadScope {
  readonly actor: AuthenticatedParticipant;
  readonly targetParticipantId: ParticipantId;
  readonly purpose: 'job_matching' | 'form_preparation';
}

/**
 * Restricted server-side scope for reading original PDF bytes.
 *
 * Slice 5 does NOT store or validate form attempts. Before calling
 * `readPinnedOriginalResumePdf` to release original PDF bytes, Slice 9 MUST
 * validate a current, unexpired, owner-bound form attempt whose selected resume
 * ID and SHA-256 digest match `expectedResumeId` and `expectedSha256`.
 */
export interface PinnedOriginalResumeReadScope {
  readonly actor: AuthenticatedParticipant;
  readonly targetParticipantId: ParticipantId;
  readonly purpose: 'verified_form_attempt_attachment';
  readonly expectedResumeId: ResumeId;
  readonly expectedSha256: string;
}

export interface OriginalResumePdf {
  readonly metadata: ResumeMetadata;
  readonly bytes: Buffer;
}

export interface ProfilePublicInterface {
  getProfile(participantId: ParticipantId): ParticipantProfile | null;
  getProfileOrDefault(participantId: ParticipantId): ParticipantProfile;
  saveStep(participantId: ParticipantId, input: SaveProfileStepInput): ProfileMutationResult;
  uploadResumePdf(participantId: ParticipantId, input: UploadResumePdfInput): ProfileMutationResult;
  deleteResumePdf(participantId: ParticipantId, input: DeleteResumePdfInput): ProfileMutationResult;
  readScopedProfile(scope: ProfileReadScope): ScopedProfileSnapshot | null;
  readPinnedOriginalResumePdf(scope: PinnedOriginalResumeReadScope): OriginalResumePdf;
}

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

const profileRowSchema = z.object({
  participant_id: z.string(),
  first_name: z.string(),
  experience_summary: z.string(),
  desired_roles: z.string(),
  location: z.string(),
  workplace_modes_json: z.string(),
  relocation: z.string().nullable(),
  must_haves_json: z.string(),
  current_step: z.string(),
  completed_steps_json: z.string(),
  setup_completed_at: z.string().nullable(),
  revision: z.number().int().positive(),
  created_at: z.string(),
  updated_at: z.string(),
});

const resumeMetadataRowSchema = z.object({
  id: z.string(),
  participant_id: z.string(),
  file_name: z.string(),
  content_type: z.literal('application/pdf'),
  byte_size: z.number().int().positive(),
  sha256: z.string(),
  uploaded_at: z.string(),
});

const resumeBlobRowSchema = z.object({
  id: z.string(),
  participant_id: z.string(),
  file_name: z.string(),
  content_type: z.literal('application/pdf'),
  byte_size: z.number().int().positive(),
  sha256: z.string(),
  uploaded_at: z.string(),
  pdf_bytes: z.instanceof(Buffer),
});

const idempotencyRowSchema = z.object({
  operation_kind: z.string(),
  payload_hash: z.string(),
  response_json: z.string(),
});

function compareCodeUnits(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, entryVal]) => entryVal !== undefined)
      .sort(([a], [b]) => compareCodeUnits(a, b));
    const sorted: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      sorted[k] = canonicalize(v);
    }
    return sorted;
  }
  return value;
}

function hashPayload(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

function generateResumeId(): string {
  return `res_${randomBytes(12).toString('hex')}`;
}

function mapResumeMetadataRow(row: unknown): ResumeMetadata {
  const parsed = resumeMetadataRowSchema.parse(row);
  return resumeMetadataSchema.parse({
    id: parsed.id,
    fileName: parsed.file_name,
    contentType: parsed.content_type,
    byteSize: parsed.byte_size,
    sha256: parsed.sha256,
    uploadedAt: parsed.uploaded_at,
  });
}

function mapProfileRow(row: unknown, resume: ResumeMetadata | null): ParticipantProfile {
  const parsed = profileRowSchema.parse(row);
  const workplaceModes = z.array(workplaceModeSchema).parse(JSON.parse(parsed.workplace_modes_json));
  const mustHaves = z.array(z.string()).parse(JSON.parse(parsed.must_haves_json));
  const completedSteps = z
    .array(profileWizardStepSchema)
    .parse(JSON.parse(parsed.completed_steps_json));
  const relocation =
    parsed.relocation === null ? null : relocationPreferenceSchema.parse(parsed.relocation);
  const currentStep = profileCurrentStepSchema.parse(parsed.current_step);

  return participantProfileSchema.parse({
    participantId: parsed.participant_id,
    firstName: parsed.first_name,
    experienceSummary: parsed.experience_summary,
    desiredRoles: parsed.desired_roles,
    location: parsed.location,
    workplaceModes,
    relocation,
    mustHaves,
    resume,
    currentStep,
    completedSteps,
    setupCompletedAt: parsed.setup_completed_at,
    revision: parsed.revision,
    createdAt: parsed.created_at,
    updatedAt: parsed.updated_at,
  });
}

function addCompletedStep(
  existing: readonly ProfileWizardStep[],
  step: ProfileWizardStep,
): ProfileWizardStep[] {
  if (existing.includes(step)) {
    return [...existing];
  }
  return [...existing, step];
}

function extractFieldErrors(error: ZodError): Record<string, string> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? String(issue.path[0]) : 'form';
    fieldErrors[key] ??= issue.message;
  }
  return fieldErrors;
}

function assertOwnerAccess(
  actor: AuthenticatedParticipant,
  targetParticipantId: ParticipantId,
): void {
  if (actor.participantId !== targetParticipantId) {
    throw new ProfileStoreError(
      'FORBIDDEN',
      'You can only access your own profile and résumé.',
    );
  }
}

export class SqliteProfileStore implements ProfilePublicInterface {
  public constructor(private readonly db: Database.Database) {}

  public getProfile(participantId: ParticipantId): ParticipantProfile | null {
    const profileRow = this.db
      .prepare(`SELECT * FROM participant_profiles WHERE participant_id = ?`)
      .get(participantId);
    if (profileRow === undefined) {
      return null;
    }

    // Ordinary profile reads query metadata ONLY and never touch participant_resume_blobs.
    const resumeRow = this.db
      .prepare(
        `SELECT id, participant_id, file_name, content_type, byte_size, sha256, uploaded_at
         FROM participant_resume_metadata
         WHERE participant_id = ?`,
      )
      .get(participantId);

    const resume = resumeRow === undefined ? null : mapResumeMetadataRow(resumeRow);
    return mapProfileRow(profileRow, resume);
  }

  public getProfileOrDefault(participantId: ParticipantId): ParticipantProfile {
    const existing = this.getProfile(participantId);
    if (existing !== null) {
      return existing;
    }

    const epoch = new Date(0).toISOString();
    return participantProfileSchema.parse({
      participantId,
      firstName: '',
      experienceSummary: '',
      desiredRoles: '',
      location: '',
      workplaceModes: [],
      relocation: null,
      mustHaves: [],
      resume: null,
      currentStep: 'name',
      completedSteps: [],
      setupCompletedAt: null,
      revision: 0,
      createdAt: epoch,
      updatedAt: epoch,
    });
  }

  public saveStep(
    participantId: ParticipantId,
    input: SaveProfileStepInput,
  ): ProfileMutationResult {
    let validated: NormalizedSaveProfileStepInput;
    try {
      validated = saveProfileStepInputSchema.parse(input);
    } catch (error) {
      if (error instanceof ZodError) {
        const fieldErrors = extractFieldErrors(error);
        const firstMessage = Object.values(fieldErrors)[0] ?? 'Check the highlighted fields.';
        throw new ProfileStoreError('VALIDATION_ERROR', firstMessage, fieldErrors);
      }
      throw error;
    }

    const payloadHash = hashPayload({
      participantId,
      ...validated,
    });

    const runTx = this.db.transaction((): ProfileMutationResult => {
      const replay = this.findIdempotencyRecord(
        participantId,
        validated.operationKey,
        'save_step',
        payloadHash,
      );
      if (replay !== null) {
        return replay;
      }

      const existing = this.getProfile(participantId);
      const currentRevision = existing?.revision ?? 0;
      if (
        validated.expectedRevision !== undefined &&
        validated.expectedRevision !== currentRevision
      ) {
        throw new ProfileStoreError(
          'STALE_REVISION',
          'Your profile was updated elsewhere. Reload and try again.',
        );
      }

      const now = new Date().toISOString();
      const base = existing ?? this.getProfileOrDefault(participantId);

      let firstName = base.firstName;
      let experienceSummary = base.experienceSummary;
      let desiredRoles = base.desiredRoles;
      let location = base.location;
      let workplaceModes = [...base.workplaceModes];
      let relocation = base.relocation;
      let mustHaves = [...base.mustHaves];

      switch (validated.step) {
        case 'name':
          firstName = validated.firstName;
          break;
        case 'resume':
          if (validated.action === 'keep' && base.resume === null) {
            throw new ProfileStoreError(
              'VALIDATION_ERROR',
              'Choose a PDF résumé or select Skip for now.',
            );
          }
          break;
        case 'experience':
          experienceSummary = validated.experienceSummary;
          break;
        case 'roles':
          desiredRoles = validated.skipped === true ? '' : validated.desiredRoles;
          break;
        case 'location':
          location = validated.location;
          workplaceModes = [...validated.workplaceModes];
          relocation = validated.relocation;
          break;
        case 'musts':
          mustHaves = validated.skipped === true ? [] : [...validated.mustHaves];
          break;
      }

      const nextCompletedSteps = addCompletedStep(base.completedSteps, validated.step);
      const computedStep = getNextMissingSetupStep({
        firstName,
        experienceSummary,
        desiredRoles,
        location,
        workplaceModes,
        relocation,
        mustHaves,
        resume: base.resume,
        completedSteps: nextCompletedSteps,
      });

      const alreadyCompleted = base.setupCompletedAt !== null;
      const nextCurrentStep =
        validated.mode === 'edit' && alreadyCompleted ? 'complete' : computedStep;
      const nextSetupCompletedAt =
        base.setupCompletedAt ?? (nextCurrentStep === 'complete' ? now : null);
      const nextRevision = currentRevision + 1;

      if (existing === null) {
        this.db
          .prepare(
            `INSERT INTO participant_profiles (
              participant_id, first_name, experience_summary, desired_roles,
              location, workplace_modes_json, relocation, must_haves_json,
              current_step, completed_steps_json, setup_completed_at,
              revision, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            participantId,
            firstName,
            experienceSummary,
            desiredRoles,
            location,
            JSON.stringify(workplaceModes),
            relocation,
            JSON.stringify(mustHaves),
            nextCurrentStep,
            JSON.stringify(nextCompletedSteps),
            nextSetupCompletedAt,
            nextRevision,
            now,
            now,
          );
      } else {
        const updateResult = this.db
          .prepare(
            `UPDATE participant_profiles
             SET first_name = ?,
                 experience_summary = ?,
                 desired_roles = ?,
                 location = ?,
                 workplace_modes_json = ?,
                 relocation = ?,
                 must_haves_json = ?,
                 current_step = ?,
                 completed_steps_json = ?,
                 setup_completed_at = ?,
                 revision = ?,
                 updated_at = ?
             WHERE participant_id = ? AND revision = ?`,
          )
          .run(
            firstName,
            experienceSummary,
            desiredRoles,
            location,
            JSON.stringify(workplaceModes),
            relocation,
            JSON.stringify(mustHaves),
            nextCurrentStep,
            JSON.stringify(nextCompletedSteps),
            nextSetupCompletedAt,
            nextRevision,
            now,
            participantId,
            existing.revision,
          );

        if (updateResult.changes !== 1) {
          throw new ProfileStoreError(
            'STALE_REVISION',
            'Your profile was updated elsewhere. Reload and try again.',
          );
        }
      }

      const updated = this.getProfile(participantId);
      if (updated === null) {
        throw new Error('Profile disappeared immediately after write');
      }

      this.saveIdempotencyRecord(
        participantId,
        validated.operationKey,
        'save_step',
        payloadHash,
        updated,
        now,
      );

      return { profile: updated, replayed: false };
    });

    return runTx.immediate();
  }

  public uploadResumePdf(
    participantId: ParticipantId,
    input: UploadResumePdfInput,
  ): ProfileMutationResult {
    let opKey: OperationKey;
    try {
      opKey = operationKeySchema.parse(input.operationKey);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new ProfileStoreError('VALIDATION_ERROR', 'Missing or invalid operation key.');
      }
      throw error;
    }

    const validatedPdf = validateOriginalPdfUpload({
      fileName: input.fileName,
      contentType: input.contentType,
      bytes: input.bytes,
    });
    if (!validatedPdf.ok) {
      throw new ProfileStoreError(validatedPdf.code, validatedPdf.message);
    }

    const mode = input.mode ?? 'setup';
    const pdf = validatedPdf.value;
    const payloadHash = hashPayload({
      participantId,
      fileName: pdf.fileName,
      byteSize: pdf.byteSize,
      sha256: pdf.sha256,
      expectedRevision: input.expectedRevision,
      mode,
    });

    const runTx = this.db.transaction((): ProfileMutationResult => {
      const replay = this.findIdempotencyRecord(
        participantId,
        opKey,
        'upload_resume',
        payloadHash,
      );
      if (replay !== null) {
        return replay;
      }

      const existing = this.getProfile(participantId);
      const currentRevision = existing?.revision ?? 0;
      if (input.expectedRevision !== undefined && input.expectedRevision !== currentRevision) {
        throw new ProfileStoreError(
          'STALE_REVISION',
          'Your profile was updated elsewhere. Reload and try again.',
        );
      }

      const now = new Date().toISOString();
      const base = existing ?? this.getProfileOrDefault(participantId);
      const resumeId = generateResumeId();
      const nextCompletedSteps = addCompletedStep(base.completedSteps, 'resume');
      const nextResumeMetadata: ResumeMetadata = resumeMetadataSchema.parse({
        id: resumeId,
        fileName: pdf.fileName,
        contentType: pdf.contentType,
        byteSize: pdf.byteSize,
        sha256: pdf.sha256,
        uploadedAt: now,
      });

      const computedStep = getNextMissingSetupStep({
        firstName: base.firstName,
        experienceSummary: base.experienceSummary,
        desiredRoles: base.desiredRoles,
        location: base.location,
        workplaceModes: base.workplaceModes,
        relocation: base.relocation,
        mustHaves: base.mustHaves,
        resume: nextResumeMetadata,
        completedSteps: nextCompletedSteps,
      });

      const nextCurrentStep =
        mode === 'edit' && base.setupCompletedAt !== null ? 'complete' : computedStep;
      const nextSetupCompletedAt =
        base.setupCompletedAt ?? (nextCurrentStep === 'complete' ? now : null);
      const nextRevision = currentRevision + 1;

      if (existing === null) {
        this.db
          .prepare(
            `INSERT INTO participant_profiles (
              participant_id, first_name, experience_summary, desired_roles,
              location, workplace_modes_json, relocation, must_haves_json,
              current_step, completed_steps_json, setup_completed_at,
              revision, created_at, updated_at
            ) VALUES (?, '', '', '', '', '[]', NULL, '[]', ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            participantId,
            nextCurrentStep,
            JSON.stringify(nextCompletedSteps),
            nextSetupCompletedAt,
            nextRevision,
            now,
            now,
          );
      } else {
        const updateResult = this.db
          .prepare(
            `UPDATE participant_profiles
             SET current_step = ?,
                 completed_steps_json = ?,
                 setup_completed_at = ?,
                 revision = ?,
                 updated_at = ?
             WHERE participant_id = ? AND revision = ?`,
          )
          .run(
            nextCurrentStep,
            JSON.stringify(nextCompletedSteps),
            nextSetupCompletedAt,
            nextRevision,
            now,
            participantId,
            existing.revision,
          );
        if (updateResult.changes !== 1) {
          throw new ProfileStoreError(
            'STALE_REVISION',
            'Your profile was updated elsewhere. Reload and try again.',
          );
        }
      }

      // Atomically replace any existing original PDF (ON DELETE CASCADE removes old blob row).
      this.db
        .prepare(`DELETE FROM participant_resume_metadata WHERE participant_id = ?`)
        .run(participantId);

      this.db
        .prepare(
          `INSERT INTO participant_resume_metadata (
            id, participant_id, file_name, content_type, byte_size, sha256, uploaded_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          resumeId,
          participantId,
          pdf.fileName,
          pdf.contentType,
          pdf.byteSize,
          pdf.sha256,
          now,
        );

      this.db
        .prepare(
          `INSERT INTO participant_resume_blobs (
            resume_id, participant_id, pdf_bytes
          ) VALUES (?, ?, ?)`,
        )
        .run(resumeId, participantId, pdf.bytes);

      const updated = this.getProfile(participantId);
      if (updated === null) {
        throw new Error('Profile disappeared immediately after resume upload');
      }

      this.saveIdempotencyRecord(
        participantId,
        opKey,
        'upload_resume',
        payloadHash,
        updated,
        now,
      );

      return { profile: updated, replayed: false };
    });

    return runTx.immediate();
  }

  public deleteResumePdf(
    participantId: ParticipantId,
    input: DeleteResumePdfInput,
  ): ProfileMutationResult {
    let opKey: OperationKey;
    try {
      opKey = operationKeySchema.parse(input.operationKey);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new ProfileStoreError('VALIDATION_ERROR', 'Missing or invalid operation key.');
      }
      throw error;
    }

    const payloadHash = hashPayload({
      participantId,
      expectedRevision: input.expectedRevision,
    });

    const runTx = this.db.transaction((): ProfileMutationResult => {
      const replay = this.findIdempotencyRecord(
        participantId,
        opKey,
        'delete_resume',
        payloadHash,
      );
      if (replay !== null) {
        return replay;
      }

      const existing = this.getProfile(participantId);
      if (existing === null || existing.resume === null) {
        throw new ProfileStoreError('NOT_FOUND', 'No résumé is currently saved.');
      }

      if (input.expectedRevision !== undefined && input.expectedRevision !== existing.revision) {
        throw new ProfileStoreError(
          'STALE_REVISION',
          'Your profile was updated elsewhere. Reload and try again.',
        );
      }

      const now = new Date().toISOString();
      const nextRevision = existing.revision + 1;

      this.db
        .prepare(`DELETE FROM participant_resume_metadata WHERE participant_id = ?`)
        .run(participantId);

      // Removing a résumé on a complete profile keeps setupCompletedAt intact because
      // the résumé step was already explicitly decided.
      const updateResult = this.db
        .prepare(
          `UPDATE participant_profiles
           SET revision = ?,
               updated_at = ?
           WHERE participant_id = ? AND revision = ?`,
        )
        .run(nextRevision, now, participantId, existing.revision);

      if (updateResult.changes !== 1) {
        throw new ProfileStoreError(
          'STALE_REVISION',
          'Your profile was updated elsewhere. Reload and try again.',
        );
      }

      const updated = this.getProfile(participantId);
      if (updated === null) {
        throw new Error('Profile disappeared immediately after resume deletion');
      }

      this.saveIdempotencyRecord(
        participantId,
        opKey,
        'delete_resume',
        payloadHash,
        updated,
        now,
      );

      return { profile: updated, replayed: false };
    });

    return runTx.immediate();
  }

  public readScopedProfile(scope: ProfileReadScope): ScopedProfileSnapshot | null {
    assertOwnerAccess(scope.actor, scope.targetParticipantId);

    const profile = this.getProfile(scope.targetParticipantId);
    if (profile === null) {
      return null;
    }

    const hasResume = profile.resume !== null;
    return scopedProfileSnapshotSchema.parse({
      participantId: profile.participantId,
      revision: profile.revision,
      firstName: profile.firstName,
      experienceSummary: profile.experienceSummary,
      desiredRoles: profile.desiredRoles,
      roleInferenceMode: deriveRoleInferenceMode({
        desiredRoles: profile.desiredRoles,
        experienceSummary: profile.experienceSummary,
        hasResume,
      }),
      location: profile.location,
      workplaceModes: profile.workplaceModes,
      relocation: profile.relocation,
      mustHaves: profile.mustHaves,
      hasResume,
      resume: profile.resume,
      setupCompleted: profile.setupCompletedAt !== null,
      updatedAt: profile.updatedAt,
    });
  }

  public readPinnedOriginalResumePdf(scope: PinnedOriginalResumeReadScope): OriginalResumePdf {
    assertOwnerAccess(scope.actor, scope.targetParticipantId);

    const parsedResumeId = resumeIdSchema.safeParse(scope.expectedResumeId);
    if (!parsedResumeId.success) {
      throw new ProfileStoreError(
        'VALIDATION_ERROR',
        'A valid selected resume ID is required to read original PDF bytes.',
      );
    }

    if (!SHA256_HEX_PATTERN.test(scope.expectedSha256)) {
      throw new ProfileStoreError(
        'VALIDATION_ERROR',
        'A valid 64-character lowercase SHA-256 digest is required to read original PDF bytes.',
      );
    }

    const row = this.db
      .prepare(
        `SELECT m.id, m.participant_id, m.file_name, m.content_type,
                m.byte_size, m.sha256, m.uploaded_at, b.pdf_bytes
         FROM participant_resume_metadata m
         INNER JOIN participant_resume_blobs b
           ON b.resume_id = m.id AND b.participant_id = m.participant_id
         WHERE m.participant_id = ?`,
      )
      .get(scope.targetParticipantId);

    if (row === undefined) {
      throw new ProfileStoreError(
        'RESUME_VERSION_MISMATCH',
        'The selected résumé is no longer stored.',
      );
    }

    const parsed = resumeBlobRowSchema.parse(row);
    const metadata = resumeMetadataSchema.parse({
      id: parsed.id,
      fileName: parsed.file_name,
      contentType: parsed.content_type,
      byteSize: parsed.byte_size,
      sha256: parsed.sha256,
      uploadedAt: parsed.uploaded_at,
    });

    if (metadata.id !== parsedResumeId.data) {
      throw new ProfileStoreError(
        'RESUME_VERSION_MISMATCH',
        'The stored résumé changed since this selection was pinned.',
      );
    }

    if (metadata.sha256 !== scope.expectedSha256) {
      throw new ProfileStoreError(
        'RESUME_VERSION_MISMATCH',
        'The stored résumé digest does not match the pinned original.',
      );
    }

    const bytesCopy = Buffer.from(parsed.pdf_bytes);
    const actualSha256 = createHash('sha256').update(bytesCopy).digest('hex');
    if (actualSha256 !== metadata.sha256 || bytesCopy.byteLength !== metadata.byteSize) {
      throw new ProfileStoreError(
        'RESUME_VERSION_MISMATCH',
        'Stored PDF integrity check failed.',
      );
    }

    return {
      metadata,
      bytes: bytesCopy,
    };
  }

  private findIdempotencyRecord(
    participantId: ParticipantId,
    operationKey: string,
    expectedKind: 'save_step' | 'upload_resume' | 'delete_resume',
    expectedHash: string,
  ): ProfileMutationResult | null {
    const row = this.db
      .prepare(
        `SELECT operation_kind, payload_hash, response_json
         FROM profile_operation_idempotency
         WHERE participant_id = ? AND operation_key = ?`,
      )
      .get(participantId, operationKey);

    if (row === undefined) {
      return null;
    }

    const parsed = idempotencyRowSchema.parse(row);
    if (parsed.operation_kind !== expectedKind || parsed.payload_hash !== expectedHash) {
      throw new ProfileStoreError(
        'IDEMPOTENCY_CONFLICT',
        `Operation key ${operationKey} was already used with a different payload.`,
      );
    }

    const stored: unknown = JSON.parse(parsed.response_json);
    const profile = participantProfileSchema.parse(stored);
    return { profile, replayed: true };
  }

  private saveIdempotencyRecord(
    participantId: ParticipantId,
    operationKey: string,
    operationKind: 'save_step' | 'upload_resume' | 'delete_resume',
    payloadHash: string,
    profile: ParticipantProfile,
    createdAt: string,
  ): void {
    // Replays store metadata-only ParticipantProfile JSON (never raw PDF bytes).
    this.db
      .prepare(
        `INSERT INTO profile_operation_idempotency (
          participant_id, operation_key, operation_kind, payload_hash,
          response_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        participantId,
        operationKey,
        operationKind,
        payloadHash,
        JSON.stringify(profile),
        createdAt,
      );
  }
}
