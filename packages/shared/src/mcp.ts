import { z } from 'zod';

export const MCP_SCOPES = [
  'tapjob:guidance:read',
  'tapjob:account:read',
  'tapjob:records:write',
  'tapjob:forms:prepare',
] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export const MCP_DEFAULT_SCOPES = [
  'tapjob:guidance:read',
  'tapjob:account:read',
] as const satisfies readonly McpScope[];

export const MCP_SCOPE_DETAILS: Readonly<
  Record<McpScope, { readonly title: string; readonly description: string }>
> = {
  'tapjob:guidance:read': {
    title: 'Read current Tapjob instructions',
    description:
      'Lets ChatGPT read the latest Tapjob guidance and check that your connection is active.',
  },
  'tapjob:account:read': {
    title: 'Read your Tapjob progress and openings',
    description:
      'Lets ChatGPT read your saved openings, application history, and account status.',
  },
  'tapjob:records:write': {
    title: 'Save openings and record updates',
    description:
      'Lets ChatGPT save matching openings and record application or receipt updates to your list.',
  },
  'tapjob:forms:prepare': {
    title: 'Prepare application forms for your review',
    description:
      'Lets ChatGPT prepare controlled form handoffs. Submitting or completing still requires your approval in Tapjob.',
  },
};

export const CONNECTION_ROUTE_PATHS = {
  connect: '/connect',
  consent: '/connect/consent',
  summary: '/connect/done',
} as const;

export const MCP_ENDPOINT_PATH = '/mcp' as const;

export const OAUTH_ENDPOINT_PATHS = {
  authorize: '/oauth/authorize',
  token: '/oauth/token',
  revoke: '/oauth/revoke',
  protectedResourceMetadata: '/.well-known/oauth-protected-resource',
  protectedResourceMcpMetadata: '/.well-known/oauth-protected-resource/mcp',
  authorizationServerMetadata: '/.well-known/oauth-authorization-server',
} as const;

const nonEmptyIdSchema = z
  .string()
  .trim()
  .min(1, 'Identifier must not be empty')
  .max(128, 'Identifier must be at most 128 characters')
  .regex(/^[A-Za-z0-9._:-]+$/, 'Identifier contains invalid characters');

const canonicalTimestampSchema = z.iso.datetime();

export const mcpGrantIdSchema = nonEmptyIdSchema.brand<'McpGrantId'>();
export type McpGrantId = z.infer<typeof mcpGrantIdSchema>;

export const mcpClientIdSchema = nonEmptyIdSchema.brand<'McpClientId'>();
export type McpClientId = z.infer<typeof mcpClientIdSchema>;

export const mcpScopeSchema = z.enum(MCP_SCOPES);

export const connectionStateSchema = z.enum([
  'not_connected',
  'pending_readback',
  'connected',
  'refresh_needed',
  'skipped',
  'reconnection_required',
]);
export type ConnectionState = z.infer<typeof connectionStateSchema>;

export const mcpGrantStatusSchema = z.enum(['active', 'refresh_needed', 'expired', 'revoked']);
export type McpGrantStatus = z.infer<typeof mcpGrantStatusSchema>;

export const runtimeGuidanceSchema = z.object({
  version: z.number().int().positive(),
  updatedAt: canonicalTimestampSchema,
  summary: z.string().trim().min(1).max(600),
  instructions: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
  outageGuidance: z.string().trim().min(1).max(600),
  serverRules: z.object({
    requireActiveAccount: z.literal(true),
    requireExplicitWebApprovalForSubmission: z.literal(true),
    requireVerifiedReadbackForConnection: z.literal(true),
  }),
});
export type RuntimeGuidance = z.infer<typeof runtimeGuidanceSchema>;

export const manualMcpConfigSchema = z.object({
  clientId: mcpClientIdSchema,
  authMethod: z.literal('oauth2_pkce_s256'),
  clientSecretRequired: z.literal(false),
  recommendedScopes: z.array(mcpScopeSchema).min(1),
  registeredRedirectUris: z.array(z.url().max(2048)).min(1),
  externalCompatibilityNote: z.string().trim().min(1).max(600),
});
export type ManualMcpConfig = z.infer<typeof manualMcpConfigSchema>;

export const mcpGrantViewSchema = z.object({
  id: mcpGrantIdSchema,
  clientId: mcpClientIdSchema,
  clientName: z.string().trim().min(1).max(160),
  scopes: z.array(mcpScopeSchema).min(1),
  status: mcpGrantStatusSchema,
  hasVerifiedReadback: z.boolean(),
  createdAt: canonicalTimestampSchema,
  accessExpiresAt: canonicalTimestampSchema,
  refreshExpiresAt: canonicalTimestampSchema.nullable(),
  lastUsedAt: canonicalTimestampSchema.nullable(),
  lastReadbackAt: canonicalTimestampSchema.nullable(),
  revokedAt: canonicalTimestampSchema.nullable(),
  revocationReason: z.string().trim().max(200).nullable(),
});
export type McpGrantView = z.infer<typeof mcpGrantViewSchema>;

export const connectionStatusResponseSchema = z.object({
  state: connectionStateSchema,
  connected: z.boolean(),
  mcpEndpointUrl: z.url().max(1024),
  manualConfig: manualMcpConfigSchema,
  copyablePrompt: z.string().trim().min(1).max(600),
  guidance: runtimeGuidanceSchema,
  skippedAt: canonicalTimestampSchema.nullable(),
  lastReadbackAt: canonicalTimestampSchema.nullable(),
  lastVerifiedAt: canonicalTimestampSchema.nullable(),
  accessExpiresAt: canonicalTimestampSchema.nullable(),
  activeGrantCount: z.number().int().nonnegative(),
  grants: z.array(mcpGrantViewSchema),
  participantDisplayName: z.string().trim().min(1).max(160),
  participantEmail: z.email().max(320),
  inviterDisplayName: z.string().trim().min(1).max(160).nullable(),
});
export type ConnectionStatusResponse = z.infer<typeof connectionStatusResponseSchema>;

export const consentScopeItemSchema = z.object({
  scope: mcpScopeSchema,
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(400),
});
export type ConsentScopeItem = z.infer<typeof consentScopeItemSchema>;

export const consentPreviewResponseSchema = z.object({
  clientId: mcpClientIdSchema,
  clientName: z.string().trim().min(1).max(160),
  redirectOrigin: z.string().min(1).max(512),
  redirectUri: z.url().max(2048),
  resource: z.url().max(1024),
  scopes: z.array(consentScopeItemSchema).min(1),
  participantDisplayName: z.string().trim().min(1).max(160),
  participantEmail: z.email().max(320),
  expiresAt: canonicalTimestampSchema,
});
export type ConsentPreviewResponse = z.infer<typeof consentPreviewResponseSchema>;

export const consentDecisionInputSchema = z
  .object({
    decision: z.enum(['allow', 'deny']),
  })
  .strict();
export type ConsentDecisionInput = z.infer<typeof consentDecisionInputSchema>;

export const consentDecisionResponseSchema = z.object({
  decision: z.enum(['allow', 'deny']),
  redirectUrl: z.url().max(4096),
});
export type ConsentDecisionResponse = z.infer<typeof consentDecisionResponseSchema>;

export const skipConnectionResponseSchema = z.object({
  state: connectionStateSchema,
  skippedAt: canonicalTimestampSchema,
});
export type SkipConnectionResponse = z.infer<typeof skipConnectionResponseSchema>;

export const revokeGrantResponseSchema = z.object({
  grant: mcpGrantViewSchema,
  connectionState: connectionStateSchema,
});
export type RevokeGrantResponse = z.infer<typeof revokeGrantResponseSchema>;

const MCP_SCOPE_SET = new Set<string>(MCP_SCOPES);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.trim().toLowerCase());
}

export function validateMcpScopes(
  rawScopes: readonly string[],
  allowedClientScopes?: readonly McpScope[],
): McpScope[] {
  const deduped: McpScope[] = [];
  const seen = new Set<string>();
  const clientScopeSet =
    allowedClientScopes !== undefined ? new Set<string>(allowedClientScopes) : null;

  for (const raw of rawScopes) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (!MCP_SCOPE_SET.has(trimmed)) {
      throw new Error(`Scope "${trimmed}" is invalid or disallowed for Tapjob MCP access.`);
    }
    if (clientScopeSet !== null && !clientScopeSet.has(trimmed)) {
      throw new Error(`Scope "${trimmed}" is not permitted for this MCP client.`);
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      deduped.push(mcpScopeSchema.parse(trimmed));
    }
  }

  if (deduped.length === 0) {
    throw new Error('At least one scope is required for Tapjob MCP access.');
  }

  return deduped;
}

export function validateRegisteredRedirectUri(
  rawUri: string,
  options?: { readonly allowLoopbackHttp?: boolean },
): string {
  const trimmed = rawUri.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 2048 ||
    trimmed.includes('*') ||
    /[\p{Cc}\p{Cf}]/u.test(trimmed)
  ) {
    throw new Error(`Invalid registered redirect URI: "${rawUri}"`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Registered redirect URI must be an absolute URL: "${rawUri}"`);
  }

  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.hash.length > 0 ||
    parsed.username.length > 0 ||
    parsed.password.length > 0
  ) {
    throw new Error(
      `Registered redirect URI must use http(s) without credentials or fragment: "${rawUri}"`,
    );
  }

  const loopback = isLoopbackHost(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(options?.allowLoopbackHttp === true && loopback)) {
    throw new Error(`Registered redirect URI must use HTTPS: "${rawUri}"`);
  }

  return trimmed;
}

export interface RedirectUriPolicy {
  readonly redirectUris: readonly string[];
  readonly allowLoopbackAnyPort?: boolean;
}

export function validateOAuthRedirectUri(rawUri: string, policy: RedirectUriPolicy): string {
  const trimmed = rawUri.trim();
  if (trimmed.length === 0 || trimmed.length > 2048 || /[\p{Cc}\p{Cf}]/u.test(trimmed)) {
    throw new Error('Redirect URI is invalid.');
  }

  let candidate: URL;
  try {
    candidate = new URL(trimmed);
  } catch {
    throw new Error('Redirect URI must be an absolute URL.');
  }

  if (
    (candidate.protocol !== 'https:' && candidate.protocol !== 'http:') ||
    candidate.hash.length > 0 ||
    candidate.username.length > 0 ||
    candidate.password.length > 0
  ) {
    throw new Error('Redirect URI must use http(s) without credentials or fragment.');
  }

  const candidateIsLoopback = isLoopbackHost(candidate.hostname);
  if (candidate.protocol !== 'https:' && !candidateIsLoopback) {
    throw new Error('Non-loopback redirect URIs must use HTTPS.');
  }

  for (const registeredRaw of policy.redirectUris) {
    let registered: URL;
    try {
      registered = new URL(registeredRaw.trim());
    } catch {
      continue;
    }

    if (trimmed === registeredRaw.trim()) {
      return trimmed;
    }

    if (
      policy.allowLoopbackAnyPort === true &&
      candidateIsLoopback &&
      isLoopbackHost(registered.hostname) &&
      candidate.protocol === 'http:' &&
      registered.protocol === 'http:' &&
      candidate.hostname.toLowerCase() === registered.hostname.toLowerCase() &&
      candidate.pathname === registered.pathname &&
      candidate.search === registered.search
    ) {
      return trimmed;
    }
  }

  throw new Error('Redirect URI is not registered for this client.');
}

export function buildCopyableConnectPrompt(): string {
  return 'Connect to my Tapjob account, read my current Tapjob guidance, and confirm you can see my Tapjob status. If Tapjob cannot be reached when checking for a receipt, still show me the alert, say it is not yet saved in Tapjob, and keep the email so I can ask you to retry after Tapjob is back.';
}

export function parseMcpGrantId(value: unknown): McpGrantId {
  return mcpGrantIdSchema.parse(value);
}

export function parseMcpClientId(value: unknown): McpClientId {
  return mcpClientIdSchema.parse(value);
}
