import { createHash, randomBytes } from 'node:crypto';
import {
  mcpGrantViewSchema,
  mcpScopeSchema,
  parseMcpClientId,
  parseMcpGrantId,
  parseParticipantId,
  runtimeGuidanceSchema,
  type AuthProviderMode,
  type McpClientId,
  type McpGrantId,
  type McpGrantStatus,
  type McpGrantView,
  type McpScope,
  type ParticipantId,
  type RuntimeGuidance,
} from '@tapjob/shared';
import { z } from 'zod';
import type { SqliteDatabase } from '../database/index.js';
import { hashSecretToken, timingSafeTokenEqual } from '../identity/index.js';
import {
  McpError,
  type CodeDefinedGuidanceConfig,
  type McpClientRegistrationInput,
  type StoredMcpClient,
} from './mcp.types.js';

const DEFAULT_ACCESS_TOKEN_TTL_SECONDS = 60 * 15; // 15 minutes
const DEFAULT_REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 14; // 14 days
const DEFAULT_AUTH_CODE_TTL_SECONDS = 60 * 3; // 3 minutes
const DEFAULT_CONSENT_RESUME_TTL_SECONDS = 60 * 10; // 10 minutes

const clientRowSchema = z.object({
  auth_provider: z.enum(['google', 'fake']),
  client_id: z.string(),
  client_name: z.string(),
  client_secret_hash: z.string().nullable(),
  redirect_uris_json: z.string(),
  allowed_scopes_json: z.string(),
  allow_loopback_any_port: z.number().int(),
  is_active: z.number().int(),
});

const consentRequestRowSchema = z.object({
  resume_hash: z.string(),
  auth_provider: z.enum(['google', 'fake']),
  client_id: z.string(),
  client_name: z.string(),
  redirect_uri: z.string(),
  state: z.string().nullable(),
  code_challenge: z.string(),
  code_challenge_method: z.literal('S256'),
  scopes_json: z.string(),
  resource: z.string(),
  created_at: z.string(),
  expires_at: z.string(),
  consumed_at: z.string().nullable(),
  decision: z.enum(['allow', 'deny']).nullable(),
  participant_id: z.string().nullable(),
});

const authCodeRowSchema = z.object({
  code_hash: z.string(),
  auth_provider: z.enum(['google', 'fake']),
  client_id: z.string(),
  participant_id: z.string(),
  redirect_uri: z.string(),
  code_challenge: z.string(),
  code_challenge_method: z.literal('S256'),
  scopes_json: z.string(),
  resource: z.string(),
  created_at: z.string(),
  expires_at: z.string(),
  consumed_at: z.string().nullable(),
  issued_grant_id: z.string().nullable(),
});

const grantRowSchema = z.object({
  id: z.string(),
  auth_provider: z.enum(['google', 'fake']),
  participant_id: z.string(),
  client_id: z.string(),
  client_name: z.string(),
  resource: z.string(),
  scopes_json: z.string(),
  access_token_hash: z.string(),
  access_expires_at: z.string(),
  refresh_token_hash: z.string().nullable(),
  refresh_expires_at: z.string().nullable(),
  guidance_read_version: z.number().int().nullable(),
  last_used_at: z.string().nullable(),
  last_readback_at: z.string().nullable(),
  created_at: z.string(),
  revoked_at: z.string().nullable(),
  revocation_reason: z.string().nullable(),
});

const consumedRefreshRowSchema = z.object({
  token_hash: z.string(),
  grant_id: z.string(),
});

const preferenceRowSchema = z.object({
  participant_id: z.string(),
  skipped_at: z.string().nullable(),
  updated_at: z.string(),
});

const guidanceRowSchema = z.object({
  version: z.number().int().positive(),
  code_revision: z.number().int().positive(),
  source_kind: z.enum(['code_default', 'runtime_override']),
  summary: z.string(),
  instructions_json: z.string(),
  outage_guidance: z.string(),
  updated_at: z.string(),
});

const countRowSchema = z.object({
  cnt: z.number().int().nonnegative(),
});

const stringArraySchema = z.array(z.string());
const scopesArraySchema = z.array(mcpScopeSchema);

function generateId(prefix: 'grant'): string {
  return `${prefix}_${randomBytes(12).toString('hex')}`;
}

function generateSecretToken(): string {
  return randomBytes(32).toString('base64url');
}

export function computePkceS256Challenge(codeVerifier: string): string {
  return createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

function computeGrantStatus(
  row: {
    readonly revoked_at: string | null;
    readonly access_expires_at: string;
    readonly refresh_token_hash: string | null;
    readonly refresh_expires_at: string | null;
  },
  nowIso: string,
): McpGrantStatus {
  if (row.revoked_at !== null) {
    return 'revoked';
  }
  if (row.access_expires_at > nowIso) {
    return 'active';
  }
  const refreshValid =
    row.refresh_token_hash !== null &&
    row.refresh_expires_at !== null &&
    row.refresh_expires_at > nowIso;
  if (refreshValid) {
    return 'refresh_needed';
  }
  return 'expired';
}

function mapGrantRowToView(
  row: z.infer<typeof grantRowSchema>,
  nowIso: string,
): McpGrantView {
  const scopes = scopesArraySchema.parse(JSON.parse(row.scopes_json));
  return mcpGrantViewSchema.parse({
    id: row.id,
    clientId: row.client_id,
    clientName: row.client_name,
    scopes,
    status: computeGrantStatus(row, nowIso),
    hasVerifiedReadback: row.last_readback_at !== null,
    createdAt: row.created_at,
    accessExpiresAt: row.access_expires_at,
    refreshExpiresAt: row.refresh_expires_at,
    lastUsedAt: row.last_used_at,
    lastReadbackAt: row.last_readback_at,
    revokedAt: row.revoked_at,
    revocationReason: row.revocation_reason,
  });
}

const GRANT_JOIN_SELECT = `
  SELECT g.id, g.auth_provider, g.participant_id, g.client_id,
         c.client_name AS client_name,
         g.resource, g.scopes_json, g.access_token_hash, g.access_expires_at,
         g.refresh_token_hash, g.refresh_expires_at, g.guidance_read_version,
         g.last_used_at, g.last_readback_at, g.created_at,
         g.revoked_at, g.revocation_reason
  FROM mcp_grants g
  INNER JOIN mcp_oauth_clients c
    ON c.auth_provider = g.auth_provider
   AND c.client_id = g.client_id
`;

const CONSENT_JOIN_SELECT = `
  SELECT r.resume_hash, r.auth_provider, r.client_id,
         c.client_name AS client_name,
         r.redirect_uri, r.state, r.code_challenge, r.code_challenge_method,
         r.scopes_json, r.resource, r.created_at, r.expires_at,
         r.consumed_at, r.decision, r.participant_id
  FROM mcp_consent_requests r
  INNER JOIN mcp_oauth_clients c
    ON c.auth_provider = r.auth_provider
   AND c.client_id = r.client_id
`;

export interface SqliteMcpStoreOptions {
  readonly providerMode: AuthProviderMode;
  readonly accessTokenTtlSeconds?: number;
  readonly refreshTokenTtlSeconds?: number;
  readonly authCodeTtlSeconds?: number;
  readonly consentResumeTtlSeconds?: number;
  readonly enableRefreshTokens?: boolean;
}

export interface StoredConsentRequest {
  readonly clientId: McpClientId;
  readonly clientName: string;
  readonly redirectUri: string;
  readonly state: string | null;
  readonly codeChallenge: string;
  readonly scopes: readonly McpScope[];
  readonly resource: string;
  readonly expiresAt: string;
}

export interface IssuedGrantTokens {
  readonly grantId: McpGrantId;
  readonly participantId: ParticipantId;
  readonly clientId: McpClientId;
  readonly scopes: readonly McpScope[];
  readonly resource: string;
  readonly accessToken: string;
  readonly accessExpiresInSeconds: number;
  readonly refreshToken: string | null;
}

export interface StoredGrantRecord {
  readonly id: McpGrantId;
  readonly participantId: ParticipantId;
  readonly clientId: McpClientId;
  readonly resource: string;
  readonly scopes: readonly McpScope[];
  readonly accessExpiresAt: string;
  readonly refreshExpiresAt: string | null;
  readonly guidanceReadVersion: number | null;
  readonly lastUsedAt: string | null;
  readonly lastReadbackAt: string | null;
  readonly revokedAt: string | null;
}

export class SqliteMcpStore {
  public readonly providerMode: AuthProviderMode;
  public readonly accessTokenTtlSeconds: number;
  public readonly refreshTokenTtlSeconds: number;
  public readonly authCodeTtlSeconds: number;
  public readonly consentResumeTtlSeconds: number;
  public readonly enableRefreshTokens: boolean;

  public constructor(
    private readonly db: SqliteDatabase,
    options: SqliteMcpStoreOptions,
  ) {
    this.providerMode = options.providerMode;
    this.accessTokenTtlSeconds = options.accessTokenTtlSeconds ?? DEFAULT_ACCESS_TOKEN_TTL_SECONDS;
    this.refreshTokenTtlSeconds =
      options.refreshTokenTtlSeconds ?? DEFAULT_REFRESH_TOKEN_TTL_SECONDS;
    this.authCodeTtlSeconds = options.authCodeTtlSeconds ?? DEFAULT_AUTH_CODE_TTL_SECONDS;
    this.consentResumeTtlSeconds =
      options.consentResumeTtlSeconds ?? DEFAULT_CONSENT_RESUME_TTL_SECONDS;
    this.enableRefreshTokens = options.enableRefreshTokens ?? true;
  }

  public hasForeignProviderRecords(): boolean {
    const tables = [
      'mcp_oauth_clients',
      'mcp_consent_requests',
      'mcp_grants',
      'mcp_authorization_codes',
      'mcp_consumed_refresh_tokens',
      'mcp_connection_preferences',
    ] as const;
    for (const table of tables) {
      const row = this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM ${table} WHERE auth_provider != ?`)
        .get(this.providerMode);
      if (countRowSchema.parse(row).cnt > 0) {
        return true;
      }
    }
    return false;
  }

  public upsertClient(input: McpClientRegistrationInput): StoredMcpClient {
    const clientId = parseMcpClientId(input.clientId);
    const nowIso = new Date().toISOString();
    const secretHash =
      input.clientSecret !== undefined && input.clientSecret.trim().length > 0
        ? hashSecretToken(input.clientSecret.trim())
        : null;
    const redirectUrisJson = JSON.stringify([...input.redirectUris]);
    const allowedScopesJson = JSON.stringify([...input.allowedScopes]);
    const allowLoopbackAnyPort = input.allowLoopbackAnyPort === true ? 1 : 0;

    const runTx = this.db.transaction((): StoredMcpClient => {
      const existing = this.db
        .prepare(
          `SELECT client_id FROM mcp_oauth_clients WHERE auth_provider = ? AND client_id = ?`,
        )
        .get(this.providerMode, clientId);

      if (existing === undefined) {
        this.db
          .prepare(
            `INSERT INTO mcp_oauth_clients (
              auth_provider, client_id, client_name, client_secret_hash,
              redirect_uris_json, allowed_scopes_json, allow_loopback_any_port,
              is_active, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          )
          .run(
            this.providerMode,
            clientId,
            input.clientName.trim(),
            secretHash,
            redirectUrisJson,
            allowedScopesJson,
            allowLoopbackAnyPort,
            nowIso,
            nowIso,
          );
      } else {
        this.db
          .prepare(
            `UPDATE mcp_oauth_clients
             SET client_name = ?,
                 client_secret_hash = ?,
                 redirect_uris_json = ?,
                 allowed_scopes_json = ?,
                 allow_loopback_any_port = ?,
                 is_active = 1,
                 updated_at = ?
             WHERE auth_provider = ? AND client_id = ?`,
          )
          .run(
            input.clientName.trim(),
            secretHash,
            redirectUrisJson,
            allowedScopesJson,
            allowLoopbackAnyPort,
            nowIso,
            this.providerMode,
            clientId,
          );
      }

      const stored = this.getClientById(clientId);
      if (stored === null) {
        throw new McpError('INVALID_CLIENT', 'Failed to persist OAuth client.');
      }
      return stored;
    });

    return runTx.immediate();
  }

  public getClientById(rawClientId: string): StoredMcpClient | null {
    const trimmed = rawClientId.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const row = this.db
      .prepare(
        `SELECT * FROM mcp_oauth_clients
         WHERE auth_provider = ? AND client_id = ? AND is_active = 1`,
      )
      .get(this.providerMode, trimmed);
    if (row === undefined) {
      return null;
    }
    const parsed = clientRowSchema.parse(row);
    return {
      clientId: parseMcpClientId(parsed.client_id),
      clientName: parsed.client_name,
      clientSecretHash: parsed.client_secret_hash,
      redirectUris: stringArraySchema.parse(JSON.parse(parsed.redirect_uris_json)),
      allowedScopes: scopesArraySchema.parse(JSON.parse(parsed.allowed_scopes_json)),
      allowLoopbackAnyPort: parsed.allow_loopback_any_port === 1,
      isActive: parsed.is_active === 1,
    };
  }

  public createConsentRequest(input: {
    readonly clientId: McpClientId;
    readonly redirectUri: string;
    readonly state: string | null;
    readonly codeChallenge: string;
    readonly scopes: readonly McpScope[];
    readonly resource: string;
  }): { readonly rawResumeId: string; readonly expiresAt: string } {
    const now = new Date();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + this.consentResumeTtlSeconds * 1000).toISOString();
    const rawResumeId = generateSecretToken();
    const resumeHash = hashSecretToken(rawResumeId);

    const runTx = this.db.transaction(() => {
      this.db
        .prepare(`DELETE FROM mcp_consent_requests WHERE expires_at <= ?`)
        .run(createdAt);
      this.db
        .prepare(
          `INSERT INTO mcp_consent_requests (
            resume_hash, auth_provider, client_id, redirect_uri, state,
            code_challenge, code_challenge_method, scopes_json, resource,
            created_at, expires_at, consumed_at, decision, participant_id
          ) VALUES (?, ?, ?, ?, ?, ?, 'S256', ?, ?, ?, ?, NULL, NULL, NULL)`,
        )
        .run(
          resumeHash,
          this.providerMode,
          input.clientId,
          input.redirectUri,
          input.state,
          input.codeChallenge,
          JSON.stringify([...input.scopes]),
          input.resource,
          createdAt,
          expiresAt,
        );
    });
    runTx.immediate();

    return { rawResumeId, expiresAt };
  }

  public getPendingConsentRequest(rawResumeId: string): StoredConsentRequest | null {
    const trimmed = rawResumeId.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const resumeHash = hashSecretToken(trimmed);
    const nowIso = new Date().toISOString();
    const row = this.db
      .prepare(`${CONSENT_JOIN_SELECT} WHERE r.resume_hash = ? AND r.auth_provider = ?`)
      .get(resumeHash, this.providerMode);
    if (row === undefined) {
      return null;
    }
    const parsed = consentRequestRowSchema.parse(row);
    if (parsed.consumed_at !== null || parsed.expires_at <= nowIso) {
      return null;
    }
    return {
      clientId: parseMcpClientId(parsed.client_id),
      clientName: parsed.client_name,
      redirectUri: parsed.redirect_uri,
      state: parsed.state,
      codeChallenge: parsed.code_challenge,
      scopes: scopesArraySchema.parse(JSON.parse(parsed.scopes_json)),
      resource: parsed.resource,
      expiresAt: parsed.expires_at,
    };
  }

  public consumeConsentDecision(input: {
    readonly rawResumeId: string;
    readonly participantId: ParticipantId;
    readonly decision: 'allow' | 'deny';
  }): {
    readonly request: StoredConsentRequest;
    readonly authorizationCode: string | null;
  } {
    const trimmed = input.rawResumeId.trim();
    if (trimmed.length === 0) {
      throw new McpError('NOT_FOUND', 'Authorization request was not found or has expired.');
    }
    const resumeHash = hashSecretToken(trimmed);

    const runTx = this.db.transaction(() => {
      const now = new Date();
      const nowIso = now.toISOString();
      const row = this.db
        .prepare(`${CONSENT_JOIN_SELECT} WHERE r.resume_hash = ? AND r.auth_provider = ?`)
        .get(resumeHash, this.providerMode);
      if (row === undefined) {
        throw new McpError('NOT_FOUND', 'Authorization request was not found or has expired.');
      }
      const parsed = consentRequestRowSchema.parse(row);
      if (parsed.consumed_at !== null || parsed.expires_at <= nowIso) {
        throw new McpError(
          'INVALID_REQUEST',
          'Authorization request has already been used or expired. Start connecting again from ChatGPT.',
        );
      }

      const consumeResult = this.db
        .prepare(
          `UPDATE mcp_consent_requests
           SET consumed_at = ?, decision = ?, participant_id = ?
           WHERE resume_hash = ? AND auth_provider = ? AND consumed_at IS NULL AND expires_at > ?`,
        )
        .run(
          nowIso,
          input.decision,
          input.participantId,
          resumeHash,
          this.providerMode,
          nowIso,
        );

      if (consumeResult.changes !== 1) {
        throw new McpError('INVALID_REQUEST', 'Authorization request was already consumed.');
      }

      const request: StoredConsentRequest = {
        clientId: parseMcpClientId(parsed.client_id),
        clientName: parsed.client_name,
        redirectUri: parsed.redirect_uri,
        state: parsed.state,
        codeChallenge: parsed.code_challenge,
        scopes: scopesArraySchema.parse(JSON.parse(parsed.scopes_json)),
        resource: parsed.resource,
        expiresAt: parsed.expires_at,
      };

      if (input.decision === 'deny') {
        return { request, authorizationCode: null };
      }

      const rawCode = generateSecretToken();
      const codeHash = hashSecretToken(rawCode);
      const codeExpiresAt = new Date(
        now.getTime() + this.authCodeTtlSeconds * 1000,
      ).toISOString();

      this.db
        .prepare(`DELETE FROM mcp_authorization_codes WHERE expires_at <= ?`)
        .run(nowIso);

      this.db
        .prepare(
          `INSERT INTO mcp_authorization_codes (
            code_hash, auth_provider, client_id, participant_id, redirect_uri,
            code_challenge, code_challenge_method, scopes_json, resource,
            created_at, expires_at, consumed_at, issued_grant_id
          ) VALUES (?, ?, ?, ?, ?, ?, 'S256', ?, ?, ?, ?, NULL, NULL)`,
        )
        .run(
          codeHash,
          this.providerMode,
          parsed.client_id,
          input.participantId,
          parsed.redirect_uri,
          parsed.code_challenge,
          parsed.scopes_json,
          parsed.resource,
          nowIso,
          codeExpiresAt,
        );

      return { request, authorizationCode: rawCode };
    });

    return runTx.immediate();
  }

  public exchangeAuthorizationCode(input: {
    readonly rawCode: string;
    readonly clientId: McpClientId;
    readonly redirectUri: string;
    readonly codeVerifier: string;
    readonly expectedResource: string;
    readonly verifyActiveParticipant: (participantId: ParticipantId) => boolean;
  }): IssuedGrantTokens {
    const codeHash = hashSecretToken(input.rawCode.trim());

    const runTx = this.db.transaction(
      ():
        | { readonly ok: true; readonly tokens: IssuedGrantTokens }
        | { readonly ok: false; readonly error: McpError } => {
        const now = new Date();
        const nowIso = now.toISOString();
        const row = this.db
          .prepare(
            `SELECT * FROM mcp_authorization_codes WHERE code_hash = ? AND auth_provider = ?`,
          )
          .get(codeHash, this.providerMode);

        if (row === undefined) {
          throw new McpError('INVALID_GRANT', 'Authorization code is invalid.');
        }
        const parsed = authCodeRowSchema.parse(row);

        // OAuth 2.1 replay protection: if a consumed code is presented again, revoke any grant it issued
        // and COMMIT that revocation before returning the error.
        if (parsed.consumed_at !== null) {
          if (parsed.issued_grant_id !== null) {
            this.db
              .prepare(
                `UPDATE mcp_grants
                 SET revoked_at = ?, revocation_reason = ?
                 WHERE id = ? AND auth_provider = ? AND revoked_at IS NULL`,
              )
              .run(
                nowIso,
                'authorization_code_replay',
                parsed.issued_grant_id,
                this.providerMode,
              );
          }
          return {
            ok: false,
            error: new McpError(
              'INVALID_GRANT',
              'Authorization code was already used. Reconnect to authorize a fresh connection.',
            ),
          };
        }

        if (parsed.expires_at <= nowIso) {
          throw new McpError('INVALID_GRANT', 'Authorization code has expired.');
        }
        if (parsed.client_id !== input.clientId) {
          throw new McpError('INVALID_GRANT', 'Authorization code does not match this client.');
        }
        if (parsed.redirect_uri !== input.redirectUri) {
          throw new McpError(
            'INVALID_GRANT',
            'Redirect URI does not match the authorization request.',
          );
        }
        if (parsed.resource !== input.expectedResource) {
          throw new McpError(
            'INVALID_GRANT',
            'Target resource does not match the authorization request.',
          );
        }

        const computedChallenge = computePkceS256Challenge(input.codeVerifier);
        if (!timingSafeTokenEqual(parsed.code_challenge, computedChallenge)) {
          throw new McpError('INVALID_GRANT', 'PKCE verification failed.');
        }

        const participantId = parseParticipantId(parsed.participant_id);
        if (!input.verifyActiveParticipant(participantId)) {
          throw new McpError('INVALID_GRANT', 'Account is not active.');
        }

        // Supersede any prior unrevoked grants for this same participant + client so
        // replacement connections always require their own fresh authenticated readback.
        this.db
          .prepare(
            `UPDATE mcp_grants
             SET revoked_at = ?, revocation_reason = ?
             WHERE auth_provider = ?
               AND participant_id = ?
               AND client_id = ?
               AND revoked_at IS NULL`,
          )
          .run(
            nowIso,
            'superseded_by_reconnection',
            this.providerMode,
            participantId,
            parsed.client_id,
          );

        const grantId = parseMcpGrantId(generateId('grant'));
        const rawAccessToken = generateSecretToken();
        const accessTokenHash = hashSecretToken(rawAccessToken);
        const accessExpiresAt = new Date(
          now.getTime() + this.accessTokenTtlSeconds * 1000,
        ).toISOString();

        let rawRefreshToken: string | null = null;
        let refreshTokenHash: string | null = null;
        let refreshExpiresAt: string | null = null;
        if (this.enableRefreshTokens && this.refreshTokenTtlSeconds > 0) {
          rawRefreshToken = generateSecretToken();
          refreshTokenHash = hashSecretToken(rawRefreshToken);
          refreshExpiresAt = new Date(
            now.getTime() + this.refreshTokenTtlSeconds * 1000,
          ).toISOString();
        }

        this.db
          .prepare(
            `INSERT INTO mcp_grants (
              id, auth_provider, participant_id, client_id, resource, scopes_json,
              access_token_hash, access_expires_at, refresh_token_hash, refresh_expires_at,
              guidance_read_version, last_used_at, last_readback_at, created_at,
              revoked_at, revocation_reason
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, NULL, NULL)`,
          )
          .run(
            grantId,
            this.providerMode,
            participantId,
            parsed.client_id,
            parsed.resource,
            parsed.scopes_json,
            accessTokenHash,
            accessExpiresAt,
            refreshTokenHash,
            refreshExpiresAt,
            nowIso,
          );

        const consumeResult = this.db
          .prepare(
            `UPDATE mcp_authorization_codes
             SET consumed_at = ?, issued_grant_id = ?
             WHERE code_hash = ? AND auth_provider = ? AND consumed_at IS NULL`,
          )
          .run(nowIso, grantId, codeHash, this.providerMode);

        if (consumeResult.changes !== 1) {
          throw new McpError('INVALID_GRANT', 'Authorization code was already used.');
        }

        // Clear any previous skip preference when a new grant is authorized.
        this.db
          .prepare(
            `UPDATE mcp_connection_preferences
             SET skipped_at = NULL, updated_at = ?
             WHERE participant_id = ? AND auth_provider = ?`,
          )
          .run(nowIso, participantId, this.providerMode);

        const scopes = scopesArraySchema.parse(JSON.parse(parsed.scopes_json));
        return {
          ok: true,
          tokens: {
            grantId,
            participantId,
            clientId: parseMcpClientId(parsed.client_id),
            scopes,
            resource: parsed.resource,
            accessToken: rawAccessToken,
            accessExpiresInSeconds: this.accessTokenTtlSeconds,
            refreshToken: rawRefreshToken,
          },
        };
      },
    );

    const outcome = runTx.immediate();
    if (!outcome.ok) {
      throw outcome.error;
    }
    return outcome.tokens;
  }

  public exchangeRefreshToken(input: {
    readonly rawRefreshToken: string;
    readonly clientId: McpClientId;
    readonly expectedResource: string;
    readonly requestedScopes?: readonly McpScope[];
    readonly verifyActiveParticipant: (participantId: ParticipantId) => boolean;
  }): IssuedGrantTokens {
    const refreshHash = hashSecretToken(input.rawRefreshToken.trim());

    const runTx = this.db.transaction(
      ():
        | { readonly ok: true; readonly tokens: IssuedGrantTokens }
        | { readonly ok: false; readonly error: McpError } => {
        const now = new Date();
        const nowIso = now.toISOString();

        // Check for replayed rotated refresh token first -> revoke entire grant family and COMMIT!
        const consumedRow = this.db
          .prepare(
            `SELECT token_hash, grant_id FROM mcp_consumed_refresh_tokens
             WHERE token_hash = ? AND auth_provider = ?`,
          )
          .get(refreshHash, this.providerMode);
        if (consumedRow !== undefined) {
          const parsedConsumed = consumedRefreshRowSchema.parse(consumedRow);
          this.db
            .prepare(
              `UPDATE mcp_grants
               SET revoked_at = ?, revocation_reason = ?
               WHERE id = ? AND auth_provider = ? AND revoked_at IS NULL`,
            )
            .run(
              nowIso,
              'refresh_token_replay',
              parsedConsumed.grant_id,
              this.providerMode,
            );
          return {
            ok: false,
            error: new McpError(
              'INVALID_GRANT',
              'Refresh token was already used. Reconnect your Tapjob account in ChatGPT.',
            ),
          };
        }

        const row = this.db
          .prepare(`${GRANT_JOIN_SELECT} WHERE g.refresh_token_hash = ? AND g.auth_provider = ?`)
          .get(refreshHash, this.providerMode);

        if (row === undefined) {
          throw new McpError('INVALID_GRANT', 'Refresh token is invalid or expired.');
        }

        const parsed = grantRowSchema.parse(row);
        if (parsed.revoked_at !== null) {
          throw new McpError('INVALID_GRANT', 'This connection has been revoked. Please reconnect.');
        }
        if (parsed.refresh_expires_at === null || parsed.refresh_expires_at <= nowIso) {
          throw new McpError('INVALID_GRANT', 'Refresh token has expired. Please reconnect.');
        }
        if (parsed.client_id !== input.clientId) {
          throw new McpError('INVALID_GRANT', 'Refresh token does not match this client.');
        }
        if (parsed.resource !== input.expectedResource) {
          throw new McpError(
            'INVALID_GRANT',
            'Refresh token audience does not match this endpoint.',
          );
        }

        const participantId = parseParticipantId(parsed.participant_id);
        if (!input.verifyActiveParticipant(participantId)) {
          throw new McpError('INVALID_GRANT', 'Account is not active.');
        }

        const grantedScopes = scopesArraySchema.parse(JSON.parse(parsed.scopes_json));
        let effectiveScopes = grantedScopes;
        if (input.requestedScopes !== undefined && input.requestedScopes.length > 0) {
          const grantedSet = new Set<string>(grantedScopes);
          for (const scope of input.requestedScopes) {
            if (!grantedSet.has(scope)) {
              throw new McpError(
                'INVALID_SCOPE',
                'Cannot widen scopes during refresh token exchange.',
              );
            }
          }
          effectiveScopes = [...input.requestedScopes];
        }

        // Record consumed refresh token and rotate both access and refresh tokens atomically.
        this.db
          .prepare(
            `INSERT INTO mcp_consumed_refresh_tokens (token_hash, grant_id, auth_provider, consumed_at)
             VALUES (?, ?, ?, ?)`,
          )
          .run(refreshHash, parsed.id, this.providerMode, nowIso);

        const newAccessToken = generateSecretToken();
        const newAccessHash = hashSecretToken(newAccessToken);
        const newAccessExpiresAt = new Date(
          now.getTime() + this.accessTokenTtlSeconds * 1000,
        ).toISOString();

        let newRefreshToken: string | null = null;
        let newRefreshHash: string | null = null;
        let newRefreshExpiresAt: string | null = null;
        if (this.enableRefreshTokens && this.refreshTokenTtlSeconds > 0) {
          newRefreshToken = generateSecretToken();
          newRefreshHash = hashSecretToken(newRefreshToken);
          newRefreshExpiresAt = new Date(
            now.getTime() + this.refreshTokenTtlSeconds * 1000,
          ).toISOString();
        }

        this.db
          .prepare(
            `UPDATE mcp_grants
             SET scopes_json = ?,
                 access_token_hash = ?,
                 access_expires_at = ?,
                 refresh_token_hash = ?,
                 refresh_expires_at = ?
             WHERE id = ? AND auth_provider = ? AND revoked_at IS NULL`,
          )
          .run(
            JSON.stringify(effectiveScopes),
            newAccessHash,
            newAccessExpiresAt,
            newRefreshHash,
            newRefreshExpiresAt,
            parsed.id,
            this.providerMode,
          );

        return {
          ok: true,
          tokens: {
            grantId: parseMcpGrantId(parsed.id),
            participantId,
            clientId: parseMcpClientId(parsed.client_id),
            scopes: effectiveScopes,
            resource: parsed.resource,
            accessToken: newAccessToken,
            accessExpiresInSeconds: this.accessTokenTtlSeconds,
            refreshToken: newRefreshToken,
          },
        };
      },
    );

    const outcome = runTx.immediate();
    if (!outcome.ok) {
      throw outcome.error;
    }
    return outcome.tokens;
  }

  public findGrantByAccessToken(rawToken: string): StoredGrantRecord | null {
    const trimmed = rawToken.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const tokenHash = hashSecretToken(trimmed);
    const row = this.db
      .prepare(`${GRANT_JOIN_SELECT} WHERE g.access_token_hash = ? AND g.auth_provider = ?`)
      .get(tokenHash, this.providerMode);
    if (row === undefined) {
      return null;
    }
    const parsed = grantRowSchema.parse(row);
    return {
      id: parseMcpGrantId(parsed.id),
      participantId: parseParticipantId(parsed.participant_id),
      clientId: parseMcpClientId(parsed.client_id),
      resource: parsed.resource,
      scopes: scopesArraySchema.parse(JSON.parse(parsed.scopes_json)),
      accessExpiresAt: parsed.access_expires_at,
      refreshExpiresAt: parsed.refresh_expires_at,
      guidanceReadVersion: parsed.guidance_read_version,
      lastUsedAt: parsed.last_used_at,
      lastReadbackAt: parsed.last_readback_at,
      revokedAt: parsed.revoked_at,
    };
  }

  public findGrantById(grantId: McpGrantId): StoredGrantRecord | null {
    const row = this.db
      .prepare(`${GRANT_JOIN_SELECT} WHERE g.id = ? AND g.auth_provider = ?`)
      .get(grantId, this.providerMode);
    if (row === undefined) {
      return null;
    }
    const parsed = grantRowSchema.parse(row);
    return {
      id: parseMcpGrantId(parsed.id),
      participantId: parseParticipantId(parsed.participant_id),
      clientId: parseMcpClientId(parsed.client_id),
      resource: parsed.resource,
      scopes: scopesArraySchema.parse(JSON.parse(parsed.scopes_json)),
      accessExpiresAt: parsed.access_expires_at,
      refreshExpiresAt: parsed.refresh_expires_at,
      guidanceReadVersion: parsed.guidance_read_version,
      lastUsedAt: parsed.last_used_at,
      lastReadbackAt: parsed.last_readback_at,
      revokedAt: parsed.revoked_at,
    };
  }

  public recordGrantUse(grantId: McpGrantId): void {
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE mcp_grants
         SET last_used_at = ?
         WHERE id = ? AND auth_provider = ? AND revoked_at IS NULL`,
      )
      .run(nowIso, grantId, this.providerMode);
  }

  public recordAuthenticatedReadback(grantId: McpGrantId, guidanceVersion?: number): void {
    const nowIso = new Date().toISOString();
    if (guidanceVersion !== undefined) {
      this.db
        .prepare(
          `UPDATE mcp_grants
           SET last_used_at = ?,
               last_readback_at = ?,
               guidance_read_version = MAX(COALESCE(guidance_read_version, 0), ?)
           WHERE id = ? AND auth_provider = ? AND revoked_at IS NULL`,
        )
        .run(nowIso, nowIso, guidanceVersion, grantId, this.providerMode);
      return;
    }

    this.db
      .prepare(
        `UPDATE mcp_grants
         SET last_used_at = ?,
             last_readback_at = ?
         WHERE id = ? AND auth_provider = ? AND revoked_at IS NULL`,
      )
      .run(nowIso, nowIso, grantId, this.providerMode);
  }

  public revokeGrantByToken(input: {
    readonly rawToken: string;
    readonly clientId: McpClientId;
    readonly reason: string;
  }): boolean {
    const tokenHash = hashSecretToken(input.rawToken.trim());
    const nowIso = new Date().toISOString();
    const result = this.db
      .prepare(
        `UPDATE mcp_grants
         SET revoked_at = ?, revocation_reason = ?
         WHERE auth_provider = ?
           AND client_id = ?
           AND revoked_at IS NULL
           AND (access_token_hash = ? OR refresh_token_hash = ?)`,
      )
      .run(nowIso, input.reason, this.providerMode, input.clientId, tokenHash, tokenHash);
    return result.changes > 0;
  }

  public revokeGrantForParticipant(
    participantId: ParticipantId,
    grantId: McpGrantId,
    reason: string,
  ): McpGrantView {
    const runTx = this.db.transaction((): McpGrantView => {
      const nowIso = new Date().toISOString();
      const existing = this.db
        .prepare(
          `${GRANT_JOIN_SELECT}
           WHERE g.id = ? AND g.participant_id = ? AND g.auth_provider = ?`,
        )
        .get(grantId, participantId, this.providerMode);

      if (existing === undefined) {
        throw new McpError('NOT_FOUND', 'Connection grant was not found.');
      }

      this.db
        .prepare(
          `UPDATE mcp_grants
           SET revoked_at = ?, revocation_reason = ?
           WHERE id = ? AND participant_id = ? AND auth_provider = ? AND revoked_at IS NULL`,
        )
        .run(nowIso, reason, grantId, participantId, this.providerMode);

      const refreshed = this.db
        .prepare(
          `${GRANT_JOIN_SELECT}
           WHERE g.id = ? AND g.participant_id = ? AND g.auth_provider = ?`,
        )
        .get(grantId, participantId, this.providerMode);
      return mapGrantRowToView(grantRowSchema.parse(refreshed), nowIso);
    });

    return runTx.immediate();
  }

  public revokeAllGrantsForParticipant(participantId: ParticipantId, reason: string): number {
    const nowIso = new Date().toISOString();
    const result = this.db
      .prepare(
        `UPDATE mcp_grants
         SET revoked_at = ?, revocation_reason = ?
         WHERE participant_id = ? AND auth_provider = ? AND revoked_at IS NULL`,
      )
      .run(nowIso, reason, participantId, this.providerMode);
    return result.changes;
  }

  /**
   * Permanently revokes all MCP grants, unused authorization codes, and pending
   * participant-bound consent requests inside the caller's active SQLite transaction.
   * Re-enabling the account later will never revive these records.
   */
  public revokeAllForDisabledAccountInCurrentTx(
    participantId: ParticipantId,
    disabledAtIso: string,
  ): void {
    this.db
      .prepare(
        `UPDATE mcp_grants
         SET revoked_at = ?, revocation_reason = 'account_disabled'
         WHERE participant_id = ? AND auth_provider = ? AND revoked_at IS NULL`,
      )
      .run(disabledAtIso, participantId, this.providerMode);

    this.db
      .prepare(
        `UPDATE mcp_authorization_codes
         SET consumed_at = ?
         WHERE participant_id = ? AND auth_provider = ? AND consumed_at IS NULL`,
      )
      .run(disabledAtIso, participantId, this.providerMode);

    this.db
      .prepare(
        `UPDATE mcp_consent_requests
         SET consumed_at = ?
         WHERE participant_id = ? AND auth_provider = ? AND consumed_at IS NULL`,
      )
      .run(disabledAtIso, participantId, this.providerMode);
  }

  public listGrantsForParticipant(participantId: ParticipantId): McpGrantView[] {
    const nowIso = new Date().toISOString();
    const rows = this.db
      .prepare(
        `${GRANT_JOIN_SELECT}
         WHERE g.participant_id = ? AND g.auth_provider = ?
         ORDER BY g.created_at DESC, g.rowid DESC`,
      )
      .all(participantId, this.providerMode);
    return rows.map((row) => mapGrantRowToView(grantRowSchema.parse(row), nowIso));
  }

  public setConnectionSkipped(participantId: ParticipantId): string {
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO mcp_connection_preferences (participant_id, auth_provider, skipped_at, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(participant_id) DO UPDATE SET
           skipped_at = excluded.skipped_at,
           updated_at = excluded.updated_at`,
      )
      .run(participantId, this.providerMode, nowIso, nowIso);
    return nowIso;
  }

  public getConnectionSkippedAt(participantId: ParticipantId): string | null {
    const row = this.db
      .prepare(
        `SELECT participant_id, skipped_at, updated_at
         FROM mcp_connection_preferences
         WHERE participant_id = ? AND auth_provider = ?`,
      )
      .get(participantId, this.providerMode);
    if (row === undefined) {
      return null;
    }
    return preferenceRowSchema.parse(row).skipped_at;
  }

  public ensureAndGetRuntimeGuidance(defaults: CodeDefinedGuidanceConfig): RuntimeGuidance {
    const defaultInstructionsJson = JSON.stringify([...defaults.instructions]);

    const readRow = () =>
      this.db
        .prepare(
          `SELECT version, code_revision, source_kind, summary, instructions_json, outage_guidance, updated_at
           FROM mcp_runtime_guidance WHERE id = 1`,
        )
        .get();

    const existingRaw = readRow();
    if (existingRaw !== undefined) {
      const parsed = guidanceRowSchema.parse(existingRaw);
      const codeRevisionAdvanced = defaults.codeRevision > parsed.code_revision;
      const codeDefaultContentChanged =
        parsed.source_kind === 'code_default' &&
        defaults.codeRevision === parsed.code_revision &&
        (parsed.summary !== defaults.summary ||
          parsed.instructions_json !== defaultInstructionsJson ||
          parsed.outage_guidance !== defaults.outageGuidance);

      if (!codeRevisionAdvanced && !codeDefaultContentChanged) {
        return this.mapGuidanceRow(parsed);
      }
    }

    const nowIso = new Date().toISOString();
    const runTx = this.db.transaction((): RuntimeGuidance => {
      const currentRaw = readRow();
      if (currentRaw === undefined) {
        this.db
          .prepare(
            `INSERT INTO mcp_runtime_guidance (
              id, version, code_revision, source_kind, summary, instructions_json,
              outage_guidance, updated_at, updated_by_participant_id
            ) VALUES (1, ?, ?, 'code_default', ?, ?, ?, ?, NULL)`,
          )
          .run(
            defaults.codeRevision,
            defaults.codeRevision,
            defaults.summary,
            defaultInstructionsJson,
            defaults.outageGuidance,
            nowIso,
          );
        return this.mapGuidanceRow(readRow());
      }

      const current = guidanceRowSchema.parse(currentRaw);
      const codeRevisionAdvanced = defaults.codeRevision > current.code_revision;
      const codeDefaultContentChanged =
        current.source_kind === 'code_default' &&
        defaults.codeRevision === current.code_revision &&
        (current.summary !== defaults.summary ||
          current.instructions_json !== defaultInstructionsJson ||
          current.outage_guidance !== defaults.outageGuidance);

      if (codeRevisionAdvanced || codeDefaultContentChanged) {
        const nextVersion = Math.max(current.version + 1, defaults.codeRevision);
        const nextCodeRevision = Math.max(current.code_revision, defaults.codeRevision);
        this.db
          .prepare(
            `UPDATE mcp_runtime_guidance
             SET version = ?,
                 code_revision = ?,
                 source_kind = 'code_default',
                 summary = ?,
                 instructions_json = ?,
                 outage_guidance = ?,
                 updated_at = ?,
                 updated_by_participant_id = NULL
             WHERE id = 1`,
          )
          .run(
            nextVersion,
            nextCodeRevision,
            defaults.summary,
            defaultInstructionsJson,
            defaults.outageGuidance,
            nowIso,
          );
      }

      return this.mapGuidanceRow(readRow());
    });

    return runTx.immediate();
  }

  public updateRuntimeGuidance(input: {
    readonly summary: string;
    readonly instructions: readonly string[];
    readonly outageGuidance: string;
    readonly updatedByParticipantId?: ParticipantId;
  }): RuntimeGuidance {
    const nowIso = new Date().toISOString();
    const runTx = this.db.transaction((): RuntimeGuidance => {
      const existing = this.db
        .prepare(`SELECT version, code_revision FROM mcp_runtime_guidance WHERE id = 1`)
        .get();

      if (existing === undefined) {
        this.db
          .prepare(
            `INSERT INTO mcp_runtime_guidance (
              id, version, code_revision, source_kind, summary, instructions_json,
              outage_guidance, updated_at, updated_by_participant_id
            ) VALUES (1, 1, 1, 'runtime_override', ?, ?, ?, ?, ?)`,
          )
          .run(
            input.summary.trim(),
            JSON.stringify([...input.instructions]),
            input.outageGuidance.trim(),
            nowIso,
            input.updatedByParticipantId ?? null,
          );
      } else {
        const current = z
          .object({ version: z.number().int().positive(), code_revision: z.number().int().positive() })
          .parse(existing);
        this.db
          .prepare(
            `UPDATE mcp_runtime_guidance
             SET version = ?,
                 source_kind = 'runtime_override',
                 summary = ?,
                 instructions_json = ?,
                 outage_guidance = ?,
                 updated_at = ?,
                 updated_by_participant_id = ?
             WHERE id = 1`,
          )
          .run(
            current.version + 1,
            input.summary.trim(),
            JSON.stringify([...input.instructions]),
            input.outageGuidance.trim(),
            nowIso,
            input.updatedByParticipantId ?? null,
          );
      }

      const refreshed = this.db
        .prepare(
          `SELECT version, code_revision, source_kind, summary, instructions_json, outage_guidance, updated_at
           FROM mcp_runtime_guidance WHERE id = 1`,
        )
        .get();
      return this.mapGuidanceRow(refreshed);
    });

    return runTx.immediate();
  }

  private mapGuidanceRow(row: unknown): RuntimeGuidance {
    const parsed = guidanceRowSchema.parse(row);
    return runtimeGuidanceSchema.parse({
      version: parsed.version,
      updatedAt: parsed.updated_at,
      summary: parsed.summary,
      instructions: stringArraySchema.parse(JSON.parse(parsed.instructions_json)),
      outageGuidance: parsed.outage_guidance,
      serverRules: {
        requireActiveAccount: true,
        requireExplicitWebApprovalForSubmission: true,
        requireVerifiedReadbackForConnection: true,
      },
    });
  }
}
