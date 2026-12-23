import { z } from 'zod';

export const PARTICIPANT_ROLES = ['participant', 'operator'] as const;
export type ParticipantRole = (typeof PARTICIPANT_ROLES)[number];

export const AUTH_SOURCES = ['web_session', 'mcp_grant'] as const;
export type AuthSource = (typeof AUTH_SOURCES)[number];

const nonEmptyIdSchema = z
  .string()
  .trim()
  .min(1, 'Identifier must not be empty')
  .max(128, 'Identifier must be at most 128 characters')
  .regex(/^[A-Za-z0-9._:-]+$/, 'Identifier contains invalid characters');

export const participantIdSchema = nonEmptyIdSchema.brand<'ParticipantId'>();
export type ParticipantId = z.infer<typeof participantIdSchema>;

export const recordIdSchema = nonEmptyIdSchema.brand<'RecordId'>();
export type RecordId = z.infer<typeof recordIdSchema>;

export const postingIdSchema = nonEmptyIdSchema.brand<'PostingId'>();
export type PostingId = z.infer<typeof postingIdSchema>;

export const operationKeySchema = nonEmptyIdSchema.brand<'OperationKey'>();
export type OperationKey = z.infer<typeof operationKeySchema>;

export const participantRoleSchema = z.enum(PARTICIPANT_ROLES);
export const authSourceSchema = z.enum(AUTH_SOURCES);

export const authenticatedParticipantSchema = z.object({
  participantId: participantIdSchema,
  role: participantRoleSchema,
  authSource: authSourceSchema,
  subjectId: nonEmptyIdSchema,
  displayName: z.string().trim().min(1).max(160).optional(),
});

export type AuthenticatedParticipant = z.infer<typeof authenticatedParticipantSchema>;

export function parseParticipantId(value: unknown): ParticipantId {
  return participantIdSchema.parse(value);
}

export function parseRecordId(value: unknown): RecordId {
  return recordIdSchema.parse(value);
}

export function parsePostingId(value: unknown): PostingId {
  return postingIdSchema.parse(value);
}

export function parseOperationKey(value: unknown): OperationKey {
  return operationKeySchema.parse(value);
}

export function parseAuthenticatedParticipant(value: unknown): AuthenticatedParticipant {
  return authenticatedParticipantSchema.parse(value);
}
