import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import {
  OAuthMetadataSchema,
  OAuthProtectedResourceMetadataSchema,
  OAuthTokensSchema,
  type OAuthMetadata,
  type OAuthProtectedResourceMetadata,
  type OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  authenticatedParticipantSchema,
  buildCopyableConnectPrompt,
  CONNECTION_ROUTE_PATHS,
  connectionStatusResponseSchema,
  consentDecisionResponseSchema,
  consentPreviewResponseSchema,
  MCP_DEFAULT_SCOPES,
  MCP_ENDPOINT_PATH,
  MCP_SCOPE_DETAILS,
  MCP_SCOPES,
  OAUTH_ENDPOINT_PATHS,
  revokeGrantResponseSchema,
  skipConnectionResponseSchema,
  validateMcpScopes,
  validateOAuthRedirectUri,
  validateRegisteredRedirectUri,
  type ConnectionState,
  type ConnectionStatusResponse,
  type ConsentDecisionResponse,
  type ConsentPreviewResponse,
  type McpGrantId,
  type McpGrantView,
  type McpScope,
  type ParticipantId,
  type RevokeGrantResponse,
  type RuntimeGuidance,
  type SkipConnectionResponse,
} from '@tapjob/shared';
import { DATABASE_CONNECTION, type DatabaseConnection } from '../database/index.js';
import {
  hashSecretToken,
  IdentityService,
  timingSafeTokenEqual,
  type VerifiedWebSession,
} from '../identity/index.js';
import { MCP_MODULE_OPTIONS, McpGuidanceService } from './mcp-guidance.service.js';
import { SqliteMcpStore } from './mcp-store.js';
import {
  McpError,
  type McpClientRegistrationInput,
  type McpModuleOptions,
  type McpPublicInterface,
  type StoredMcpClient,
  type VerifiedMcpGrant,
} from './mcp.types.js';

export { MCP_MODULE_OPTIONS } from './mcp-guidance.service.js';

const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;
const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

export const EXTERNAL_COMPATIBILITY_NOTE =
  'Manual setup uses this pre-registered public OAuth 2.1 client ID (PKCE S256, no client secret). External ChatGPT connector form fields, callback URI acceptance, and token renewal remain unverified until the separately approved connected trial.';

export const DEFAULT_CHATGPT_CLIENT: McpClientRegistrationInput = {
  clientId: 'tapjob-chatgpt-private',
  clientName: 'ChatGPT',
  redirectUris: [
    'https://chatgpt.com/connector_platform_oauth_redirect',
    'https://chat.openai.com/aip/oauth/callback',
  ],
  allowedScopes: [...MCP_SCOPES],
  allowLoopbackAnyPort: false,
};

export const LOCAL_SYNTHETIC_MCP_CLIENT: McpClientRegistrationInput = {
  clientId: 'tapjob-local-synthetic',
  clientName: 'Local Synthetic MCP Client',
  redirectUris: ['http://127.0.0.1/oauth/callback', 'http://localhost/oauth/callback'],
  allowedScopes: [...MCP_SCOPES],
  allowLoopbackAnyPort: true,
};

function resolveConfiguredChatgptRedirectUris(
  explicit?: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const combined: string[] = [...DEFAULT_CHATGPT_CLIENT.redirectUris];
  const seen = new Set<string>(combined);

  const addUri = (raw: string) => {
    const validated = validateRegisteredRedirectUri(raw, { allowLoopbackHttp: false });
    if (!seen.has(validated)) {
      seen.add(validated);
      combined.push(validated);
    }
  };

  if (explicit !== undefined) {
    for (const uri of explicit) {
      addUri(uri);
    }
  }

  const fromEnv = env.TAPJOB_MCP_CHATGPT_REDIRECT_URIS;
  if (fromEnv !== undefined && fromEnv.trim().length > 0) {
    for (const part of fromEnv.split(',')) {
      if (part.trim().length > 0) {
        addUri(part);
      }
    }
  }

  return combined;
}

function normalizeCanonicalResource(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new McpError('INVALID_REQUEST', 'Invalid resource parameter.');
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    throw new McpError(
      'INVALID_REQUEST',
      'Resource parameter must be a clean http(s) URL with no query, fragment, or credentials.',
    );
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '') || '/';
  return `${parsed.origin}${normalizedPath}`;
}

function parseScopeString(rawScope: string | undefined): string[] {
  if (rawScope === undefined || rawScope.trim().length === 0) {
    return [...MCP_DEFAULT_SCOPES];
  }
  return rawScope
    .trim()
    .split(/\s+/)
    .filter((entry) => entry.length > 0);
}

function selectNewestRelevantGrant(grants: readonly McpGrantView[]): McpGrantView | null {
  if (grants.length === 0) {
    return null;
  }
  // Grants are ordered newest-first (created_at DESC, rowid DESC).
  // Prefer the newest live or refreshable grant; otherwise use the newest grant overall.
  const newestLiveOrRefreshable = grants.find(
    (grant) => grant.status === 'active' || grant.status === 'refresh_needed',
  );
  return newestLiveOrRefreshable ?? grants[0] ?? null;
}

function computeConnectionState(
  grants: readonly McpGrantView[],
  skippedAt: string | null,
): ConnectionState {
  const relevant = selectNewestRelevantGrant(grants);
  if (relevant === null) {
    return skippedAt !== null ? 'skipped' : 'not_connected';
  }
  if (relevant.status === 'active') {
    return relevant.hasVerifiedReadback ? 'connected' : 'pending_readback';
  }
  if (relevant.status === 'refresh_needed') {
    return 'refresh_needed';
  }
  return 'reconnection_required';
}

function computeLatestVerifiedAt(grants: readonly McpGrantView[]): string | null {
  let latest: string | null = null;
  for (const grant of grants) {
    if (
      grant.lastReadbackAt !== null &&
      (latest === null || grant.lastReadbackAt > latest)
    ) {
      latest = grant.lastReadbackAt;
    }
  }
  return latest;
}

function readSingleStringParam(
  source: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = source[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new McpError('INVALID_REQUEST', `Parameter "${key}" must be a single string value.`);
  }
  return value;
}

function buildTrustedErrorRedirectUrl(
  validatedRedirectUri: string,
  oauthError: string,
  errorDescription: string,
  validatedState: string | null,
): string {
  const url = new URL(validatedRedirectUri);
  url.searchParams.set('error', oauthError);
  url.searchParams.set('error_description', errorDescription);
  if (validatedState !== null && validatedState.length > 0) {
    url.searchParams.set('state', validatedState);
  }
  return url.toString();
}

function extractClientAuth(
  body: Record<string, unknown>,
  authorizationHeader: string | undefined,
): { readonly clientId: string; readonly clientSecret: string | undefined } {
  if (authorizationHeader?.startsWith('Basic ') === true) {
    const encoded = authorizationHeader.slice('Basic '.length).trim();
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep <= 0) {
      throw new McpError('INVALID_CLIENT', 'Malformed Basic client authentication header.');
    }
    const clientId = decodeURIComponent(decoded.slice(0, sep));
    const clientSecret = decodeURIComponent(decoded.slice(sep + 1));
    return { clientId, clientSecret };
  }

  const clientId = (readSingleStringParam(body, 'client_id') ?? '').trim();
  const rawSecret = readSingleStringParam(body, 'client_secret');
  const clientSecret = rawSecret !== undefined && rawSecret.length > 0 ? rawSecret : undefined;

  if (clientId.length === 0) {
    throw new McpError('INVALID_CLIENT', 'Missing client_id.');
  }
  return { clientId, clientSecret };
}

@Injectable()
export class McpOAuthService implements McpPublicInterface, OnModuleInit, OnModuleDestroy {
  private readonly store: SqliteMcpStore;
  private readonly options: McpModuleOptions;
  private unregisterDisableHook: (() => void) | null = null;
  private chatgptRedirectUris: readonly string[] = [...DEFAULT_CHATGPT_CLIENT.redirectUris];

  public constructor(
    @Inject(DATABASE_CONNECTION)
    connection: DatabaseConnection,
    @Inject(IdentityService)
    private readonly identityService: IdentityService,
    @Inject(McpGuidanceService)
    private readonly guidanceService: McpGuidanceService,
    @Inject(MCP_MODULE_OPTIONS)
    options?: McpModuleOptions,
  ) {
    this.options = options ?? {};
    this.store = new SqliteMcpStore(connection.db, {
      providerMode: this.identityService.providerMode,
      ...(this.options.accessTokenTtlSeconds !== undefined
        ? { accessTokenTtlSeconds: this.options.accessTokenTtlSeconds }
        : {}),
      ...(this.options.refreshTokenTtlSeconds !== undefined
        ? { refreshTokenTtlSeconds: this.options.refreshTokenTtlSeconds }
        : {}),
      ...(this.options.authCodeTtlSeconds !== undefined
        ? { authCodeTtlSeconds: this.options.authCodeTtlSeconds }
        : {}),
      ...(this.options.consentResumeTtlSeconds !== undefined
        ? { consentResumeTtlSeconds: this.options.consentResumeTtlSeconds }
        : {}),
      ...(this.options.enableRefreshTokens !== undefined
        ? { enableRefreshTokens: this.options.enableRefreshTokens }
        : {}),
    });
  }

  public onModuleInit(): void {
    if (this.store.hasForeignProviderRecords()) {
      throw new Error(
        `Refusing to start MCP OAuth in ${this.identityService.providerMode} mode against a database containing MCP grants or clients from another auth provider.`,
      );
    }

    // One-way transactional integration: permanently revoke grants, unused auth codes,
    // and pending consent requests inside IdentityStore's disable transaction.
    this.unregisterDisableHook = this.identityService.registerAccountDisabledHook(
      (participantId, disabledAtIso) => {
        this.store.revokeAllForDisabledAccountInCurrentTx(participantId, disabledAtIso);
      },
    );

    this.chatgptRedirectUris = resolveConfiguredChatgptRedirectUris(
      this.options.chatgptRedirectUris,
    );
    this.store.upsertClient({
      ...DEFAULT_CHATGPT_CLIENT,
      redirectUris: this.chatgptRedirectUris,
    });

    if (
      this.identityService.providerMode === 'fake' ||
      this.options.allowSyntheticLoopbackClient === true
    ) {
      this.store.upsertClient(LOCAL_SYNTHETIC_MCP_CLIENT);
    }

    if (this.options.clients !== undefined) {
      for (const client of this.options.clients) {
        const validatedUris = client.redirectUris.map((uri) =>
          validateRegisteredRedirectUri(uri, {
            allowLoopbackHttp: client.allowLoopbackAnyPort === true,
          }),
        );
        this.store.upsertClient({
          ...client,
          redirectUris: validatedUris,
        });
      }
    }

    // Ensure centrally maintained runtime guidance exists and is synced on startup.
    this.guidanceService.getCurrentGuidance();
  }

  public onModuleDestroy(): void {
    if (this.unregisterDisableHook !== null) {
      this.unregisterDisableHook();
      this.unregisterDisableHook = null;
    }
  }

  public registerClient(input: McpClientRegistrationInput): StoredMcpClient {
    const validatedUris = input.redirectUris.map((uri) =>
      validateRegisteredRedirectUri(uri, {
        allowLoopbackHttp: input.allowLoopbackAnyPort === true,
      }),
    );
    return this.store.upsertClient({
      ...input,
      redirectUris: validatedUris,
    });
  }

  public getCanonicalMcpResource(origin: string): string {
    return `${origin}${MCP_ENDPOINT_PATH}`;
  }

  public getProtectedResourceMetadata(origin: string): OAuthProtectedResourceMetadata {
    const resource = this.getCanonicalMcpResource(origin);
    return OAuthProtectedResourceMetadataSchema.parse({
      resource,
      authorization_servers: [origin],
      scopes_supported: [...MCP_SCOPES],
      bearer_methods_supported: ['header'],
      resource_name: 'Tapjob Private MCP',
    });
  }

  public getAuthorizationServerMetadata(origin: string): OAuthMetadata {
    return OAuthMetadataSchema.parse({
      issuer: origin,
      authorization_endpoint: `${origin}${OAUTH_ENDPOINT_PATHS.authorize}`,
      token_endpoint: `${origin}${OAUTH_ENDPOINT_PATHS.token}`,
      revocation_endpoint: `${origin}${OAUTH_ENDPOINT_PATHS.revoke}`,
      scopes_supported: [...MCP_SCOPES],
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      revocation_endpoint_auth_methods_supported: [
        'none',
        'client_secret_post',
        'client_secret_basic',
      ],
      code_challenge_methods_supported: ['S256'],
    });
  }

  public startAuthorizationRequest(
    query: Record<string, unknown>,
    origin: string,
  ): { readonly consentPath: string; readonly resumeId: string; readonly expiresAt: string } {
    // 1. Validate client_id and redirect_uri FIRST. Never redirect if either is invalid.
    const clientId = (readSingleStringParam(query, 'client_id') ?? '').trim();
    const redirectUriRaw = (readSingleStringParam(query, 'redirect_uri') ?? '').trim();

    if (clientId.length === 0) {
      throw new McpError('INVALID_CLIENT', 'Missing client_id.');
    }
    const client = this.store.getClientById(clientId);
    if (client === null) {
      throw new McpError('INVALID_CLIENT', 'Unknown or inactive OAuth client.');
    }

    let validatedRedirectUri: string;
    try {
      validatedRedirectUri = validateOAuthRedirectUri(redirectUriRaw, {
        redirectUris: client.redirectUris,
        allowLoopbackAnyPort: client.allowLoopbackAnyPort,
      });
    } catch (error) {
      throw new McpError(
        'INVALID_REDIRECT_URI',
        error instanceof Error ? error.message : 'Redirect URI is not registered for this client.',
      );
    }

    // 2. Now that client_id and redirect_uri are trusted, validate state first so safe
    // OAuth error redirects can preserve a valid state (or omit an invalid one).
    let validatedState: string | null = null;
    let stateErrorMessage: string | null = null;
    try {
      const rawState = readSingleStringParam(query, 'state');
      if (rawState !== undefined && rawState.length > 0) {
        if (rawState.length > 512 || /[\p{Cc}\p{Cf}]/u.test(rawState)) {
          stateErrorMessage = 'Invalid state parameter.';
        } else {
          validatedState = rawState;
        }
      }
    } catch (error) {
      stateErrorMessage =
        error instanceof Error ? error.message : 'Invalid state parameter.';
    }

    const createTrustedRedirectError = (
      code:
        | 'UNSUPPORTED_RESPONSE_TYPE'
        | 'INVALID_REQUEST'
        | 'INVALID_SCOPE',
      message: string,
      oauthErrorOverride?: string,
    ): McpError => {
      const oauthError =
        oauthErrorOverride ??
        (code === 'UNSUPPORTED_RESPONSE_TYPE'
          ? 'unsupported_response_type'
          : code === 'INVALID_SCOPE'
            ? 'invalid_scope'
            : 'invalid_request');
      return new McpError(code, message, {
        oauthError,
        errorRedirectUrl: buildTrustedErrorRedirectUrl(
          validatedRedirectUri,
          oauthError,
          message,
          validatedState,
        ),
      });
    };

    if (stateErrorMessage !== null) {
      throw createTrustedRedirectError('INVALID_REQUEST', stateErrorMessage);
    }

    let responseType: string;
    let codeChallenge: string;
    let codeChallengeMethod: string;
    let rawScope: string | undefined;
    let rawResource: string | undefined;
    try {
      responseType = (readSingleStringParam(query, 'response_type') ?? '').trim();
      codeChallenge = (readSingleStringParam(query, 'code_challenge') ?? '').trim();
      codeChallengeMethod = (readSingleStringParam(query, 'code_challenge_method') ?? '').trim();
      rawScope = readSingleStringParam(query, 'scope');
      rawResource = readSingleStringParam(query, 'resource')?.trim();
    } catch (error) {
      throw createTrustedRedirectError(
        'INVALID_REQUEST',
        error instanceof Error ? error.message : 'Invalid authorization parameter.',
      );
    }

    if (responseType !== 'code') {
      throw createTrustedRedirectError(
        'UNSUPPORTED_RESPONSE_TYPE',
        'Only response_type=code is supported.',
      );
    }

    if (codeChallengeMethod !== 'S256') {
      throw createTrustedRedirectError(
        'INVALID_REQUEST',
        'PKCE code_challenge_method=S256 is required.',
      );
    }
    if (!PKCE_CHALLENGE_PATTERN.test(codeChallenge)) {
      throw createTrustedRedirectError(
        'INVALID_REQUEST',
        'A valid PKCE S256 code_challenge is required.',
      );
    }

    const canonicalResource = this.getCanonicalMcpResource(origin);
    if (rawResource !== undefined && rawResource.length > 0) {
      let normalized: string;
      try {
        normalized = normalizeCanonicalResource(rawResource);
      } catch (error) {
        throw createTrustedRedirectError(
          'INVALID_REQUEST',
          error instanceof Error ? error.message : 'Invalid resource parameter.',
          'invalid_target',
        );
      }
      if (normalized !== canonicalResource) {
        throw createTrustedRedirectError(
          'INVALID_REQUEST',
          'Requested resource does not match this Tapjob MCP endpoint.',
          'invalid_target',
        );
      }
    }

    let scopes: McpScope[];
    try {
      scopes = validateMcpScopes(parseScopeString(rawScope), client.allowedScopes);
    } catch (error) {
      throw createTrustedRedirectError(
        'INVALID_SCOPE',
        error instanceof Error ? error.message : 'Invalid or disallowed scope.',
      );
    }

    const created = this.store.createConsentRequest({
      clientId: client.clientId,
      redirectUri: validatedRedirectUri,
      state: validatedState,
      codeChallenge,
      scopes,
      resource: canonicalResource,
    });

    // Opaque server-side resume ID only: OAuth state, scope, and redirect URI stay server-side.
    const consentPath = `${CONNECTION_ROUTE_PATHS.consent}?resume=${encodeURIComponent(created.rawResumeId)}`;
    return {
      consentPath,
      resumeId: created.rawResumeId,
      expiresAt: created.expiresAt,
    };
  }

  public previewConsentRequest(
    resumeId: string,
    session: VerifiedWebSession,
  ): ConsentPreviewResponse {
    const active = this.identityService.getActiveAccountByParticipantId(
      session.participant.participantId,
    );
    if (active === null) {
      throw new McpError('FORBIDDEN', 'Only active Tapjob accounts can authorize ChatGPT.');
    }

    const pending = this.store.getPendingConsentRequest(resumeId);
    if (pending === null) {
      throw new McpError(
        'NOT_FOUND',
        'This authorization request has expired or was already used. Start connecting again from ChatGPT.',
      );
    }

    const redirectParsed = new URL(pending.redirectUri);
    return consentPreviewResponseSchema.parse({
      clientId: pending.clientId,
      clientName: pending.clientName,
      redirectOrigin: redirectParsed.origin,
      redirectUri: pending.redirectUri,
      resource: pending.resource,
      scopes: pending.scopes.map((scope) => ({
        scope,
        title: MCP_SCOPE_DETAILS[scope].title,
        description: MCP_SCOPE_DETAILS[scope].description,
      })),
      participantDisplayName: active.displayName ?? session.email,
      participantEmail: session.email,
      expiresAt: pending.expiresAt,
    });
  }

  public submitConsentDecision(
    resumeId: string,
    decision: 'allow' | 'deny',
    session: VerifiedWebSession,
  ): ConsentDecisionResponse {
    const active = this.identityService.getActiveAccountByParticipantId(
      session.participant.participantId,
    );
    if (active === null) {
      throw new McpError('FORBIDDEN', 'Only active Tapjob accounts can authorize ChatGPT.');
    }

    const result = this.store.consumeConsentDecision({
      rawResumeId: resumeId,
      participantId: active.participantId,
      decision,
    });

    const redirectUrl = new URL(result.request.redirectUri);
    if (decision === 'deny' || result.authorizationCode === null) {
      redirectUrl.searchParams.set('error', 'access_denied');
      redirectUrl.searchParams.set('error_description', 'The participant denied access.');
    } else {
      redirectUrl.searchParams.set('code', result.authorizationCode);
    }
    if (result.request.state !== null) {
      redirectUrl.searchParams.set('state', result.request.state);
    }

    return consentDecisionResponseSchema.parse({
      decision,
      redirectUrl: redirectUrl.toString(),
    });
  }

  public handleTokenRequest(
    body: Record<string, unknown>,
    authorizationHeader: string | undefined,
    origin: string,
  ): OAuthTokens {
    const grantType = (readSingleStringParam(body, 'grant_type') ?? '').trim();
    const { clientId, clientSecret } = extractClientAuth(body, authorizationHeader);
    const client = this.authenticateClient(clientId, clientSecret);

    const canonicalResource = this.getCanonicalMcpResource(origin);
    const rawResource = readSingleStringParam(body, 'resource')?.trim();
    if (rawResource !== undefined && rawResource.length > 0) {
      if (normalizeCanonicalResource(rawResource) !== canonicalResource) {
        throw new McpError(
          'INVALID_GRANT',
          'Requested resource does not match this Tapjob MCP endpoint.',
        );
      }
    }

    const verifyActiveParticipant = (participantId: ParticipantId): boolean =>
      this.identityService.getActiveAccountByParticipantId(participantId) !== null;

    if (grantType === 'authorization_code') {
      const code = (readSingleStringParam(body, 'code') ?? '').trim();
      const redirectUri = (readSingleStringParam(body, 'redirect_uri') ?? '').trim();
      const codeVerifier = (readSingleStringParam(body, 'code_verifier') ?? '').trim();

      if (code.length === 0 || redirectUri.length === 0 || codeVerifier.length === 0) {
        throw new McpError(
          'INVALID_REQUEST',
          'code, redirect_uri, and code_verifier are required for authorization_code exchange.',
        );
      }
      if (!PKCE_VERIFIER_PATTERN.test(codeVerifier)) {
        throw new McpError('INVALID_GRANT', 'Invalid PKCE code_verifier.');
      }

      const issued = this.store.exchangeAuthorizationCode({
        rawCode: code,
        clientId: client.clientId,
        redirectUri,
        codeVerifier,
        expectedResource: canonicalResource,
        verifyActiveParticipant,
      });

      return OAuthTokensSchema.parse({
        access_token: issued.accessToken,
        token_type: 'Bearer',
        expires_in: issued.accessExpiresInSeconds,
        scope: issued.scopes.join(' '),
        ...(issued.refreshToken !== null ? { refresh_token: issued.refreshToken } : {}),
      });
    }

    if (grantType === 'refresh_token') {
      const refreshToken = (readSingleStringParam(body, 'refresh_token') ?? '').trim();
      if (refreshToken.length === 0) {
        throw new McpError('INVALID_REQUEST', 'refresh_token is required.');
      }

      let requestedScopes: McpScope[] | undefined;
      const rawScope = readSingleStringParam(body, 'scope');
      if (rawScope !== undefined && rawScope.trim().length > 0) {
        try {
          requestedScopes = validateMcpScopes(
            parseScopeString(rawScope),
            client.allowedScopes,
          );
        } catch (error) {
          throw new McpError(
            'INVALID_SCOPE',
            error instanceof Error ? error.message : 'Invalid scope.',
          );
        }
      }

      const issued = this.store.exchangeRefreshToken({
        rawRefreshToken: refreshToken,
        clientId: client.clientId,
        expectedResource: canonicalResource,
        ...(requestedScopes !== undefined ? { requestedScopes } : {}),
        verifyActiveParticipant,
      });

      return OAuthTokensSchema.parse({
        access_token: issued.accessToken,
        token_type: 'Bearer',
        expires_in: issued.accessExpiresInSeconds,
        scope: issued.scopes.join(' '),
        ...(issued.refreshToken !== null ? { refresh_token: issued.refreshToken } : {}),
      });
    }

    throw new McpError(
      'UNSUPPORTED_GRANT_TYPE',
      'Only authorization_code and refresh_token grant types are supported.',
    );
  }

  public handleRevokeRequest(
    body: Record<string, unknown>,
    authorizationHeader: string | undefined,
  ): void {
    const { clientId, clientSecret } = extractClientAuth(body, authorizationHeader);
    const client = this.authenticateClient(clientId, clientSecret);
    const rawToken = (readSingleStringParam(body, 'token') ?? '').trim();
    if (rawToken.length === 0) {
      throw new McpError('INVALID_REQUEST', 'Missing token parameter.');
    }

    this.store.revokeGrantByToken({
      rawToken,
      clientId: client.clientId,
      reason: 'oauth_client_revoked',
    });
  }

  public verifyAccessTokenForResource(
    rawToken: string,
    expectedResource: string,
  ): VerifiedMcpGrant | null {
    const grant = this.store.findGrantByAccessToken(rawToken);
    if (grant === null) {
      return null;
    }

    const nowIso = new Date().toISOString();
    if (grant.revokedAt !== null || grant.accessExpiresAt <= nowIso) {
      return null;
    }

    if (grant.resource !== expectedResource) {
      return null;
    }

    // Check active account on EVERY grant use; mark authSource strictly as 'mcp_grant'.
    const activeAccount = this.identityService.getActiveAccountByParticipantId(grant.participantId);
    if (activeAccount === null) {
      return null;
    }

    const mcpParticipant = authenticatedParticipantSchema.parse({
      participantId: activeAccount.participantId,
      role: activeAccount.role,
      authSource: 'mcp_grant',
      subjectId: activeAccount.subjectId,
      ...(activeAccount.displayName !== undefined
        ? { displayName: activeAccount.displayName }
        : {}),
    });

    this.store.recordGrantUse(grant.id);

    return {
      grantId: grant.id,
      clientId: grant.clientId,
      participant: mcpParticipant,
      scopes: grant.scopes,
      resource: grant.resource,
      accessExpiresAt: grant.accessExpiresAt,
      accessExpiresAtEpochSeconds: Math.floor(Date.parse(grant.accessExpiresAt) / 1000),
      guidanceReadVersion: grant.guidanceReadVersion,
      lastReadbackAt: grant.lastReadbackAt,
    };
  }

  public createSdkTokenVerifier(expectedOrigin: string): OAuthTokenVerifier {
    const expectedResource = this.getCanonicalMcpResource(expectedOrigin);
    return {
      verifyAccessToken: (token: string): Promise<AuthInfo> => {
        const verified = this.verifyAccessTokenForResource(token, expectedResource);
        if (verified === null) {
          return Promise.reject(
            new InvalidTokenError(
              'Access token is invalid, expired, revoked, or account is inactive.',
            ),
          );
        }
        return Promise.resolve({
          token,
          clientId: verified.clientId,
          scopes: [...verified.scopes],
          expiresAt: verified.accessExpiresAtEpochSeconds,
          resource: new URL(verified.resource),
          extra: {
            grantId: verified.grantId,
            participant: verified.participant,
            guidanceReadVersion: verified.guidanceReadVersion,
          },
        });
      },
    };
  }

  public assertGrantCurrentlyActive(
    grantId: McpGrantId,
    expectedResource: string,
    expectedParticipantId?: string,
  ): void {
    const grant = this.store.findGrantById(grantId);
    if (grant === null) {
      throw new McpError(
        'INVALID_TOKEN',
        'Access grant is no longer active. Reconnect or refresh before continuing.',
      );
    }
    const nowIso = new Date().toISOString();
    if (
      grant.revokedAt !== null ||
      grant.accessExpiresAt <= nowIso ||
      grant.resource !== expectedResource ||
      (expectedParticipantId !== undefined && grant.participantId !== expectedParticipantId)
    ) {
      throw new McpError(
        'INVALID_TOKEN',
        'Access grant is no longer active. Reconnect or refresh before continuing.',
      );
    }
    const activeAccount = this.identityService.getActiveAccountByParticipantId(grant.participantId);
    if (activeAccount === null) {
      throw new McpError('INVALID_TOKEN', 'This Tapjob account is no longer active.');
    }
  }

  public recordAuthenticatedReadback(grantId: McpGrantId, guidanceVersion?: number): void {
    this.store.recordAuthenticatedReadback(grantId, guidanceVersion);
  }

  public getConnectionStatus(
    session: VerifiedWebSession,
    origin: string,
  ): ConnectionStatusResponse {
    const grants = this.store.listGrantsForParticipant(session.participant.participantId);
    const skippedAt = this.store.getConnectionSkippedAt(session.participant.participantId);
    const guidance = this.guidanceService.getCurrentGuidance();
    const relevant = selectNewestRelevantGrant(grants);
    const state = computeConnectionState(grants, skippedAt);
    const activeGrants = grants.filter((grant) => grant.status === 'active');

    // Newest relevant grant's OWN authenticated readback and usable access expiry
    const currentGrantReadbackAt =
      relevant !== null && (relevant.status === 'active' || relevant.status === 'refresh_needed')
        ? relevant.lastReadbackAt
        : null;
    const currentAccessExpiresAt =
      relevant?.status === 'active' ? relevant.accessExpiresAt : null;

    // Separately track the most recent verified readback across connection history
    const lastVerifiedAt = computeLatestVerifiedAt(grants);

    return connectionStatusResponseSchema.parse({
      state,
      connected: state === 'connected',
      mcpEndpointUrl: this.getCanonicalMcpResource(origin),
      manualConfig: {
        clientId: DEFAULT_CHATGPT_CLIENT.clientId,
        authMethod: 'oauth2_pkce_s256',
        clientSecretRequired: false,
        recommendedScopes: [
          ...MCP_DEFAULT_SCOPES,
          'tapjob:records:write',
          'tapjob:forms:prepare',
        ],
        registeredRedirectUris: [...this.chatgptRedirectUris],
        externalCompatibilityNote: EXTERNAL_COMPATIBILITY_NOTE,
      },
      copyablePrompt: buildCopyableConnectPrompt(),
      guidance,
      skippedAt,
      lastReadbackAt: currentGrantReadbackAt,
      lastVerifiedAt,
      accessExpiresAt: currentAccessExpiresAt,
      activeGrantCount: activeGrants.length,
      grants,
      participantDisplayName: session.participant.displayName ?? session.email,
      participantEmail: session.email,
      inviterDisplayName: session.inviterDisplayName,
    });
  }

  public markConnectionSkipped(participantId: ParticipantId): SkipConnectionResponse {
    const skippedAt = this.store.setConnectionSkipped(participantId);
    const grants = this.store.listGrantsForParticipant(participantId);
    const state = computeConnectionState(grants, skippedAt);
    return skipConnectionResponseSchema.parse({
      state,
      skippedAt,
    });
  }

  public revokeGrantForParticipant(
    participantId: ParticipantId,
    grantId: McpGrantId,
  ): RevokeGrantResponse {
    const grant = this.store.revokeGrantForParticipant(
      participantId,
      grantId,
      'participant_revoked',
    );
    const grants = this.store.listGrantsForParticipant(participantId);
    const skippedAt = this.store.getConnectionSkippedAt(participantId);
    const connectionState = computeConnectionState(grants, skippedAt);
    return revokeGrantResponseSchema.parse({
      grant,
      connectionState,
    });
  }

  public revokeAllGrantsForParticipant(participantId: ParticipantId, reason: string): number {
    return this.store.revokeAllGrantsForParticipant(participantId, reason);
  }

  public getCurrentGuidance(): RuntimeGuidance {
    return this.guidanceService.getCurrentGuidance();
  }

  private authenticateClient(
    clientId: string,
    clientSecret: string | undefined,
  ): StoredMcpClient {
    const client = this.store.getClientById(clientId);
    if (client === null) {
      throw new McpError('INVALID_CLIENT', 'Unknown or inactive OAuth client.');
    }

    if (client.clientSecretHash !== null) {
      if (clientSecret === undefined || clientSecret.length === 0) {
        throw new McpError('INVALID_CLIENT', 'Client secret is required.');
      }
      const actualHash = hashSecretToken(clientSecret);
      if (!timingSafeTokenEqual(client.clientSecretHash, actualHash)) {
        throw new McpError('INVALID_CLIENT', 'Invalid client credentials.');
      }
    }

    return client;
  }
}
