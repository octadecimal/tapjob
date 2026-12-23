import { z } from 'zod';
import { operationKeySchema, participantIdSchema } from './identity.js';
import { canonicalUtcTimestampSchema } from './records.js';

export const WORKPLACE_MODES = ['in_person', 'hybrid', 'remote'] as const;
export type WorkplaceMode = (typeof WORKPLACE_MODES)[number];
export const workplaceModeSchema = z.enum(WORKPLACE_MODES);

export const WORKPLACE_MODE_LABELS: Readonly<Record<WorkplaceMode, string>> = {
  in_person: 'In person',
  hybrid: 'Part at home',
  remote: 'Work from home',
};

export const RELOCATION_PREFERENCES = ['no', 'maybe', 'yes'] as const;
export type RelocationPreference = (typeof RELOCATION_PREFERENCES)[number];
export const relocationPreferenceSchema = z.enum(RELOCATION_PREFERENCES);

export const RELOCATION_PREFERENCE_LABELS: Readonly<Record<RelocationPreference, string>> = {
  no: 'No',
  maybe: 'Maybe',
  yes: 'Yes',
};

export const RELOCATION_SUMMARY_LABELS: Readonly<Record<RelocationPreference, string>> = {
  no: 'Not moving',
  maybe: 'Might move',
  yes: 'Would move',
};

export const PROFILE_WIZARD_STEPS = [
  'name',
  'resume',
  'experience',
  'roles',
  'location',
  'musts',
] as const;
export type ProfileWizardStep = (typeof PROFILE_WIZARD_STEPS)[number];
export const profileWizardStepSchema = z.enum(PROFILE_WIZARD_STEPS);

export const PROFILE_PROGRESS_STEPS = [
  'name',
  'resume',
  'roles',
  'location',
  'musts',
] as const;
export type ProfileProgressStep = (typeof PROFILE_PROGRESS_STEPS)[number];

export const PROFILE_CURRENT_STEPS = [
  'name',
  'resume',
  'experience',
  'roles',
  'location',
  'musts',
  'complete',
] as const;
export type ProfileCurrentStep = (typeof PROFILE_CURRENT_STEPS)[number];
export const profileCurrentStepSchema = z.enum(PROFILE_CURRENT_STEPS);

export const PROFILE_ERROR_CODES = [
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'VALIDATION_ERROR',
  'STALE_REVISION',
  'IDEMPOTENCY_CONFLICT',
  'INVALID_PDF',
  'PDF_TOO_LARGE',
  'RESUME_VERSION_MISMATCH',
] as const;
export type ProfileErrorCode = (typeof PROFILE_ERROR_CODES)[number];

export const MAX_RESUME_PDF_BYTES = 5 * 1024 * 1024;
export const MAX_MUST_HAVES_COUNT = 25;
export const MAX_MUST_HAVE_LENGTH = 240;
export const MAX_FIRST_NAME_LENGTH = 80;
export const MAX_EXPERIENCE_SUMMARY_LENGTH = 4000;
export const MAX_DESIRED_ROLES_LENGTH = 500;
export const MAX_LOCATION_LENGTH = 160;
export const MAX_RESUME_FILENAME_LENGTH = 255;

export const resumeIdSchema = z
  .string()
  .trim()
  .min(1, 'Resume identifier must not be empty')
  .max(128, 'Resume identifier must be at most 128 characters')
  .regex(/^[A-Za-z0-9._:-]+$/, 'Resume identifier contains invalid characters')
  .brand<'ResumeId'>();
export type ResumeId = z.infer<typeof resumeIdSchema>;

export function parseResumeId(value: unknown): ResumeId {
  return resumeIdSchema.parse(value);
}

export const resumeMetadataSchema = z
  .object({
    id: resumeIdSchema,
    fileName: z.string().trim().min(1).max(MAX_RESUME_FILENAME_LENGTH),
    contentType: z.literal('application/pdf'),
    byteSize: z.number().int().positive().max(MAX_RESUME_PDF_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/, 'Invalid SHA-256 digest'),
    uploadedAt: canonicalUtcTimestampSchema,
  })
  .strict();

export type ResumeMetadata = z.infer<typeof resumeMetadataSchema>;

export const participantProfileSchema = z
  .object({
    participantId: participantIdSchema,
    firstName: z.string().max(MAX_FIRST_NAME_LENGTH),
    experienceSummary: z.string().max(MAX_EXPERIENCE_SUMMARY_LENGTH),
    desiredRoles: z.string().max(MAX_DESIRED_ROLES_LENGTH),
    location: z.string().max(MAX_LOCATION_LENGTH),
    workplaceModes: z.array(workplaceModeSchema).max(WORKPLACE_MODES.length),
    relocation: relocationPreferenceSchema.nullable(),
    mustHaves: z
      .array(z.string().min(1).max(MAX_MUST_HAVE_LENGTH))
      .max(MAX_MUST_HAVES_COUNT),
    resume: resumeMetadataSchema.nullable(),
    currentStep: profileCurrentStepSchema,
    completedSteps: z.array(profileWizardStepSchema),
    setupCompletedAt: canonicalUtcTimestampSchema.nullable(),
    revision: z.number().int().nonnegative(),
    createdAt: canonicalUtcTimestampSchema,
    updatedAt: canonicalUtcTimestampSchema,
  })
  .strict();

export type ParticipantProfile = z.infer<typeof participantProfileSchema>;

export const profileAccountSummarySchema = z
  .object({
    participantId: participantIdSchema,
    email: z.string().trim().min(1).max(320).nullable(),
    displayName: z.string().trim().min(1).max(160).nullable(),
  })
  .strict();

export type ProfileAccountSummary = z.infer<typeof profileAccountSummarySchema>;

export const profileResponseSchema = z
  .object({
    profile: participantProfileSchema,
    account: profileAccountSummarySchema,
  })
  .strict();

export type ProfileResponse = z.infer<typeof profileResponseSchema>;

export const profileMutationResponseSchema = z
  .object({
    profile: participantProfileSchema,
    account: profileAccountSummarySchema,
    replayed: z.boolean(),
  })
  .strict();

export type ProfileMutationResponse = z.infer<typeof profileMutationResponseSchema>;

const baseStepMutationFields = {
  operationKey: operationKeySchema,
  expectedRevision: z.number().int().nonnegative().optional(),
  mode: z.enum(['setup', 'edit']).default('setup'),
};

const uniqueWorkplaceModesSchema = z
  .array(workplaceModeSchema)
  .min(1, 'Choose at least one kind of workplace.')
  .transform((modes) => Array.from(new Set(modes)))
  .pipe(z.array(workplaceModeSchema).min(1).max(WORKPLACE_MODES.length));

const normalizedMustHavesSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1, 'Remove blank must-have lines or enter text.')
      .max(MAX_MUST_HAVE_LENGTH, `Keep each must-have under ${String(MAX_MUST_HAVE_LENGTH)} characters.`),
  )
  .max(MAX_MUST_HAVES_COUNT, `Enter at most ${String(MAX_MUST_HAVES_COUNT)} must-haves.`);

export const saveProfileStepInputSchema = z.discriminatedUnion('step', [
  z
    .object({
      ...baseStepMutationFields,
      step: z.literal('name'),
      firstName: z
        .string()
        .trim()
        .min(1, 'Enter your first name.')
        .max(MAX_FIRST_NAME_LENGTH, `Keep your first name under ${String(MAX_FIRST_NAME_LENGTH)} characters.`),
    })
    .strict(),
  z
    .object({
      ...baseStepMutationFields,
      step: z.literal('resume'),
      action: z.enum(['skip', 'keep']),
    })
    .strict(),
  z
    .object({
      ...baseStepMutationFields,
      step: z.literal('experience'),
      experienceSummary: z
        .string()
        .trim()
        .min(1, 'Tell us a little about your work.')
        .max(
          MAX_EXPERIENCE_SUMMARY_LENGTH,
          `Keep your work history under ${String(MAX_EXPERIENCE_SUMMARY_LENGTH)} characters.`,
        ),
    })
    .strict(),
  z
    .object({
      ...baseStepMutationFields,
      step: z.literal('roles'),
      desiredRoles: z
        .string()
        .trim()
        .max(MAX_DESIRED_ROLES_LENGTH, `Keep jobs you would like under ${String(MAX_DESIRED_ROLES_LENGTH)} characters.`),
      skipped: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      ...baseStepMutationFields,
      step: z.literal('location'),
      location: z
        .string()
        .trim()
        .min(1, 'Enter your city or ZIP code.')
        .max(MAX_LOCATION_LENGTH, `Keep your location under ${String(MAX_LOCATION_LENGTH)} characters.`),
      workplaceModes: uniqueWorkplaceModesSchema,
      relocation: relocationPreferenceSchema,
    })
    .strict(),
  z
    .object({
      ...baseStepMutationFields,
      step: z.literal('musts'),
      mustHaves: normalizedMustHavesSchema,
      skipped: z.boolean().optional(),
    })
    .strict(),
]);

export type SaveProfileStepInput = z.input<typeof saveProfileStepInputSchema>;
export type NormalizedSaveProfileStepInput = z.output<typeof saveProfileStepInputSchema>;

export const ROLE_INFERENCE_MODES = [
  'explicit_roles',
  'infer_from_experience',
  'infer_from_resume',
  'infer_from_resume_and_experience',
  'insufficient_profile_context',
] as const;
export type RoleInferenceMode = (typeof ROLE_INFERENCE_MODES)[number];

export function deriveRoleInferenceMode(input: {
  readonly desiredRoles: string;
  readonly experienceSummary: string;
  readonly hasResume: boolean;
}): RoleInferenceMode {
  if (input.desiredRoles.trim().length > 0) {
    return 'explicit_roles';
  }
  const hasExperience = input.experienceSummary.trim().length > 0;
  if (input.hasResume && hasExperience) {
    return 'infer_from_resume_and_experience';
  }
  if (input.hasResume) {
    return 'infer_from_resume';
  }
  if (hasExperience) {
    return 'infer_from_experience';
  }
  return 'insufficient_profile_context';
}

export function getNextMissingSetupStep(
  profile: Pick<
    ParticipantProfile,
    | 'firstName'
    | 'experienceSummary'
    | 'desiredRoles'
    | 'location'
    | 'workplaceModes'
    | 'relocation'
    | 'mustHaves'
    | 'resume'
    | 'completedSteps'
  >,
): ProfileCurrentStep {
  if (profile.firstName.trim().length === 0) {
    return 'name';
  }
  const hasResumeOrExperienceDecision =
    profile.resume !== null ||
    profile.experienceSummary.trim().length > 0 ||
    profile.completedSteps.includes('resume') ||
    profile.completedSteps.includes('experience');
  if (!hasResumeOrExperienceDecision) {
    return 'resume';
  }
  const hasRolesDecision =
    profile.desiredRoles.trim().length > 0 || profile.completedSteps.includes('roles');
  if (!hasRolesDecision) {
    return 'roles';
  }
  const hasValidLocation =
    profile.location.trim().length > 0 &&
    profile.workplaceModes.length > 0 &&
    profile.relocation !== null;
  if (!hasValidLocation) {
    return 'location';
  }
  const hasMustsDecision =
    profile.mustHaves.length > 0 || profile.completedSteps.includes('musts');
  if (!hasMustsDecision) {
    return 'musts';
  }
  return 'complete';
}

export function isProfileSetupComplete(
  profile: Pick<
    ParticipantProfile,
    | 'firstName'
    | 'experienceSummary'
    | 'desiredRoles'
    | 'location'
    | 'workplaceModes'
    | 'relocation'
    | 'mustHaves'
    | 'resume'
    | 'completedSteps'
  >,
): boolean {
  return getNextMissingSetupStep(profile) === 'complete';
}

export const scopedProfileSnapshotSchema = z
  .object({
    participantId: participantIdSchema,
    revision: z.number().int().nonnegative(),
    firstName: z.string().max(MAX_FIRST_NAME_LENGTH),
    experienceSummary: z.string().max(MAX_EXPERIENCE_SUMMARY_LENGTH),
    desiredRoles: z.string().max(MAX_DESIRED_ROLES_LENGTH),
    roleInferenceMode: z.enum(ROLE_INFERENCE_MODES),
    location: z.string().max(MAX_LOCATION_LENGTH),
    workplaceModes: z.array(workplaceModeSchema).max(WORKPLACE_MODES.length),
    relocation: relocationPreferenceSchema.nullable(),
    mustHaves: z
      .array(z.string().min(1).max(MAX_MUST_HAVE_LENGTH))
      .max(MAX_MUST_HAVES_COUNT),
    hasResume: z.boolean(),
    resume: resumeMetadataSchema.nullable(),
    setupCompleted: z.boolean(),
    updatedAt: canonicalUtcTimestampSchema,
  })
  .strict();

export type ScopedProfileSnapshot = z.infer<typeof scopedProfileSnapshotSchema>;

export const apiProfileErrorSchema = z.object({
  code: z.enum(PROFILE_ERROR_CODES),
  message: z.string().min(1),
  fieldErrors: z.record(z.string(), z.string()).optional(),
});

export type ApiProfileError = z.infer<typeof apiProfileErrorSchema>;

export function parseMustHavesText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function validateResumeFileName(
  rawName: string,
): { readonly ok: true; readonly fileName: string } | { readonly ok: false; readonly message: string } {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: 'Choose a PDF file with a valid file name.' };
  }
  if (trimmed.length > MAX_RESUME_FILENAME_LENGTH) {
    return {
      ok: false,
      message: `File name must be ${String(MAX_RESUME_FILENAME_LENGTH)} characters or fewer.`,
    };
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    return { ok: false, message: 'File name cannot include folder paths.' };
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 32 || code === 127) {
      return { ok: false, message: 'File name contains unsupported characters.' };
    }
  }
  if (!trimmed.toLowerCase().endsWith('.pdf')) {
    return { ok: false, message: 'Choose a PDF file (.pdf).' };
  }
  return { ok: true, fileName: trimmed };
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function getProfileProgressIndex(step: ProfileWizardStep): number {
  const mapped: ProfileProgressStep = step === 'experience' ? 'resume' : step;
  return PROFILE_PROGRESS_STEPS.indexOf(mapped) + 1;
}
