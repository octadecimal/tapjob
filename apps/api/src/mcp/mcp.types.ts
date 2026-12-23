import type {
  AuthenticatedParticipant,
  McpClientId,
  McpGrantId,
  McpScope,
  ParticipantId,
  RuntimeGuidance,
} from '@tapjob/shared';
import type { z } from 'zod';

export type McpErrorCode =
  | 'INVALID_REQUEST'
  | 'INVALID_CLIENT'
  | 'INVALID_REDIRECT_URI'
  | 'INVALID_SCOPE'
  | 'INVALID_GRANT'
  | 'INVALID_TOKEN'
  | 'INSUFFICIENT_SCOPE'
  | 'ACCESS_DENIED'
  | 'PREREQUISITE_FAILED'
  | 'NOT_FOUND'
  | 'FORBIDDEN'
  | 'UNSUPPORTED_GRANT_TYPE'
  | 'UNSUPPORTED_RESPONSE_TYPE';

export class McpError extends Error {
  public readonly code: McpErrorCode;
  public readonly oauthError: string;
  public readonly httpStatus: number;
  public readonly requiredScopes?: readonly McpScope[];
  public readonly errorRedirectUrl?: string;

  public constructor(
    code: McpErrorCode,
    message: string,
    options?: {
      readonly oauthError?: string;
      readonly httpStatus?: number;
      readonly requiredScopes?: readonly McpScope[];
      readonly errorRedirectUrl?: string;
    },
  ) {
    super(message);
    this.name = 'McpError';
    this.code = code;
    this.oauthError = options?.oauthError ?? mapDefaultOAuthError(code);
    this.httpStatus = options?.httpStatus ?? mapDefaultHttpStatus(code);
    if (options?.requiredScopes !== undefined) {
      this.requiredScopes = options.requiredScopes;
    }
    if (options?.errorRedirectUrl !== undefined) {
      this.errorRedirectUrl = options.errorRedirectUrl;
    }
  }
}

function mapDefaultOAuthError(code: McpErrorCode): string {
  switch (code) {
    case 'INVALID_CLIENT':
      return 'invalid_client';
    case 'INVALID_SCOPE':
      return 'invalid_scope';
    case 'INVALID_GRANT':
      return 'invalid_grant';
    case 'INVALID_TOKEN':
      return 'invalid_token';
    case 'INSUFFICIENT_SCOPE':
      return 'insufficient_scope';
    case 'ACCESS_DENIED':
      return 'access_denied';
    case 'UNSUPPORTED_GRANT_TYPE':
      return 'unsupported_grant_type';
    case 'UNSUPPORTED_RESPONSE_TYPE':
      return 'unsupported_response_type';
    case 'PREREQUISITE_FAILED':
      return 'prerequisite_failed';
    default:
      return 'invalid_request';
  }
}

function mapDefaultHttpStatus(code: McpErrorCode): number {
  switch (code) {
    case 'INVALID_CLIENT':
    case 'INVALID_TOKEN':
      return 401;
    case 'INSUFFICIENT_SCOPE':
    case 'FORBIDDEN':
    case 'ACCESS_DENIED':
      return 403;
    case 'NOT_FOUND':
      return 404;
    case 'PREREQUISITE_FAILED':
      return 412;
    default:
      return 400;
  }
}

export interface CodeDefinedGuidanceConfig {
  readonly codeRevision: number;
  readonly summary: string;
  readonly instructions: readonly string[];
  readonly outageGuidance: string;
}

export interface McpClientRegistrationInput {
  readonly clientId: string;
  readonly clientName: string;
  readonly clientSecret?: string;
  readonly redirectUris: readonly string[];
  readonly allowedScopes: readonly McpScope[];
  readonly allowLoopbackAnyPort?: boolean;
}

export interface StoredMcpClient {
  readonly clientId: McpClientId;
  readonly clientName: string;
  readonly clientSecretHash: string | null;
  readonly redirectUris: readonly string[];
  readonly allowedScopes: readonly McpScope[];
  readonly allowLoopbackAnyPort: boolean;
  readonly isActive: boolean;
}

export interface McpModuleOptions {
  readonly clients?: readonly McpClientRegistrationInput[];
  readonly chatgptRedirectUris?: readonly string[];
  readonly guidanceDefaults?: CodeDefinedGuidanceConfig;
  readonly accessTokenTtlSeconds?: number;
  readonly refreshTokenTtlSeconds?: number;
  readonly authCodeTtlSeconds?: number;
  readonly consentResumeTtlSeconds?: number;
  readonly enableRefreshTokens?: boolean;
  readonly allowSyntheticLoopbackClient?: boolean;
}

export interface VerifiedMcpGrant {
  readonly grantId: McpGrantId;
  readonly clientId: McpClientId;
  readonly participant: AuthenticatedParticipant;
  readonly scopes: readonly McpScope[];
  readonly resource: string;
  readonly accessExpiresAt: string;
  readonly accessExpiresAtEpochSeconds: number;
  readonly guidanceReadVersion: number | null;
  readonly lastReadbackAt: string | null;
}

export interface McpToolExecutionContext {
  readonly grantId: McpGrantId;
  readonly clientId: McpClientId;
  readonly participant: AuthenticatedParticipant;
  readonly scopes: readonly McpScope[];
  readonly resource: string;
  readonly verifiedAt: string;
  readonly currentGuidance: RuntimeGuidance;
  readonly guidanceReadVersion: number | null;
  readonly assertFreshActiveGrant: () => void;
  readonly recordAuthenticatedReadback: (guidanceVersion?: number) => void;
}

export interface McpToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export interface McpToolExecutionResult {
  readonly summaryText: string;
  readonly data: Record<string, unknown>;
  readonly isError?: boolean;
}

export interface McpRegisteredToolDefinition<TInput extends z.ZodRawShape = z.ZodRawShape> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly requiredScopes: readonly McpScope[];
  readonly inputShape: TInput;
  readonly outputSchema?: z.ZodType<Record<string, unknown>>;
  readonly annotations?: McpToolAnnotations;
  readonly requireCurrentGuidanceRead?: boolean;
  readonly checkPrerequisites?: (context: McpToolExecutionContext) => void;
  readonly handler: (
    input: z.infer<z.ZodObject<TInput>>,
    context: McpToolExecutionContext,
  ) => Promise<McpToolExecutionResult> | McpToolExecutionResult;
}

export interface McpPublicInterface {
  verifyAccessTokenForResource(
    rawToken: string,
    expectedResource: string,
  ): VerifiedMcpGrant | null;
  revokeAllGrantsForParticipant(participantId: ParticipantId, reason: string): number;
  getCurrentGuidance(): RuntimeGuidance;
}
