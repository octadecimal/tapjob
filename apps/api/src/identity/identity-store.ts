import { createHash, randomBytes } from 'node:crypto';
import {
  accountStatusSchema,
  authenticatedParticipantSchema,
  createInvitationInputSchema,
  invitationPreviewResponseSchema,
  operatorAccountViewSchema,
  operatorInvitationViewSchema,
  type AccountStatus,
  type AuthenticatedParticipant,
  type AuthProviderMode,
  type CreateInvitationInput,
  type InvitationId,
  type InvitationPreviewResponse,
  type OperatorAccountView,
  type OperatorInvitationView,
  type ParticipantId,
  type SessionId,
  parseSessionId,
  sanitizeReturnTarget,
} from '@tapjob/shared';
import { z, ZodError } from 'zod';
import type { SqliteDatabase } from '../database/index.js';
import {
  type AccountDisabledInTxHook,
  type CreatedInvitationResult,
  type CreatedSessionResult,
  IdentityError,
  type IdentityPublicInterface,
  type InviteResumeHandle,
  type OperatorBootstrapConfig,
  type ResolvedInviteResume,
  type StoredOAuthTransaction,
  type VerifiedWebSession,
} from './identity.types.js';

const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const DEFAULT_OAUTH_TX_TTL_SECONDS = 60 * 10; // 10 minutes
const DEFAULT_INVITE_RESUME_TTL_SECONDS = 60 * 30; // 30 minutes
const DEFAULT_INVITATION_EXPIRES_HOURS = 24 * 7; // 7 days

const accountRowSchema = z.object({
  participant_id: z.string(),
  auth_provider: z.enum(['google', 'fake']),
  google_sub: z.string(),
  email: z.string(),
  display_name: z.string(),
  role: z.enum(['participant', 'operator']),
  status: z.enum(['active', 'disabled']),
  invited_by_participant_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  last_sign_in_at: z.string().nullable(),
});

const invitationJoinRowSchema = z.object({
  id: z.string(),
  label: z.string().nullable(),
  created_by_participant_id: z.string(),
  created_by_display_name: z.string(),
  created_by_role: z.enum(['participant', 'operator']),
  created_by_status: z.enum(['active', 'disabled']),
  redeemed_by_participant_id: z.string().nullable(),
  redeemed_by_display_name: z.string().nullable(),
  created_at: z.string(),
  expires_at: z.string(),
  redeemed_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
});

const sessionJoinRowSchema = z.object({
  session_id: z.string(),
  csrf_token: z.string(),
  session_expires_at: z.string(),
  session_revoked_at: z.string().nullable(),
  participant_id: z.string(),
  google_sub: z.string(),
  email: z.string(),
  display_name: z.string(),
  role: z.enum(['participant', 'operator']),
  account_status: z.enum(['active', 'disabled']),
  inviter_display_name: z.string().nullable(),
});

const oauthTxRowSchema = z.object({
  state_hash: z.string(),
  tx_cookie_hash: z.string(),
  nonce: z.string(),
  code_verifier: z.string(),
  flow: z.enum(['signin', 'redeem']),
  invitation_token_hash: z.string().nullable(),
  return_to: z.string(),
  created_at: z.string(),
  expires_at: z.string(),
  consumed_at: z.string().nullable(),
});

const inviteResumeRowSchema = z.object({
  invitation_token_hash: z.string(),
  return_to: z.string(),
  expires_at: z.string(),
});

const operatorBootstrapSchema = z.object({
  googleSub: z.string().trim().min(1).max(255),
  email: z.email().max(320),
  displayName: z.string().trim().min(1).max(160),
});

const countRowSchema = z.object({
  cnt: z.number().int().nonnegative(),
});

export function hashSecretToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function generateId(prefix: 'part' | 'inv' | 'ses'): string {
  return `${prefix}_${randomBytes(12).toString('hex')}`;
}

function generateSecretToken(): string {
  return randomBytes(32).toString('base64url');
}

function computeInvitationStatus(
  row: {
    readonly redeemed_at: string | null;
    readonly revoked_at: string | null;
    readonly expires_at: string;
    readonly created_by_role: 'participant' | 'operator';
    readonly created_by_status: 'active' | 'disabled';
  },
  nowIso: string,
): 'active' | 'redeemed' | 'revoked' | 'expired' {
  if (row.redeemed_at !== null) {
    return 'redeemed';
  }
  if (
    row.revoked_at !== null ||
    row.created_by_role !== 'operator' ||
    row.created_by_status !== 'active'
  ) {
    return 'revoked';
  }
  if (row.expires_at <= nowIso) {
    return 'expired';
  }
  return 'active';
}

function mapAccountToParticipant(
  row: z.infer<typeof accountRowSchema>,
  authSource: 'web_session' | 'mcp_grant' = 'web_session',
): AuthenticatedParticipant {
  return authenticatedParticipantSchema.parse({
    participantId: row.participant_id,
    role: row.role,
    authSource,
    subjectId: `google:${row.google_sub}`,
    displayName: row.display_name,
  });
}

function mapAccountToOperatorView(row: z.infer<typeof accountRowSchema>): OperatorAccountView {
  return operatorAccountViewSchema.parse({
    participantId: row.participant_id,
    role: row.role,
    status: row.status,
    displayName: row.display_name,
    email: row.email,
    invitedByParticipantId: row.invited_by_participant_id,
    createdAt: row.created_at,
    lastSignInAt: row.last_sign_in_at,
  });
}

function mapInvitationToOperatorView(
  row: z.infer<typeof invitationJoinRowSchema>,
  nowIso: string,
): OperatorInvitationView {
  return operatorInvitationViewSchema.parse({
    id: row.id,
    status: computeInvitationStatus(row, nowIso),
    label: row.label,
    createdByParticipantId: row.created_by_participant_id,
    createdByDisplayName: row.created_by_display_name,
    redeemedByParticipantId: row.redeemed_by_participant_id,
    redeemedByDisplayName: row.redeemed_by_display_name,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    redeemedAt: row.redeemed_at,
    revokedAt: row.revoked_at,
  });
}

const INVITATION_JOIN_SELECT = `
  SELECT i.id, i.label, i.created_by_participant_id,
         creator.display_name AS created_by_display_name,
         creator.role AS created_by_role,
         creator.status AS created_by_status,
         i.redeemed_by_participant_id,
         redeemer.display_name AS redeemed_by_display_name,
         i.created_at, i.expires_at, i.redeemed_at, i.revoked_at
  FROM invitations i
  INNER JOIN accounts creator ON creator.participant_id = i.created_by_participant_id
  LEFT JOIN accounts redeemer ON redeemer.participant_id = i.redeemed_by_participant_id
`;

export interface SqliteIdentityStoreOptions {
  readonly providerMode?: AuthProviderMode;
  readonly sessionTtlSeconds?: number;
  readonly oauthTxTtlSeconds?: number;
  readonly inviteResumeTtlSeconds?: number;
}

export class SqliteIdentityStore implements IdentityPublicInterface {
  public readonly providerMode: AuthProviderMode;
  private readonly sessionTtlSeconds: number;
  private readonly oauthTxTtlSeconds: number;
  private readonly inviteResumeTtlSeconds: number;
  private readonly accountDisabledHooks = new Set<AccountDisabledInTxHook>();

  public constructor(
    private readonly db: SqliteDatabase,
    options?: SqliteIdentityStoreOptions,
  ) {
    this.providerMode = options?.providerMode ?? 'google';
    this.sessionTtlSeconds = options?.sessionTtlSeconds ?? DEFAULT_SESSION_TTL_SECONDS;
    this.oauthTxTtlSeconds = options?.oauthTxTtlSeconds ?? DEFAULT_OAUTH_TX_TTL_SECONDS;
    this.inviteResumeTtlSeconds =
      options?.inviteResumeTtlSeconds ?? DEFAULT_INVITE_RESUME_TTL_SECONDS;
  }

  public hasForeignProviderRecords(): boolean {
    const tables = [
      'accounts',
      'invitations',
      'web_sessions',
      'oauth_transactions',
      'invite_resumes',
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

  /**
   * Authoritative single-operator bootstrap for this provider partition.
   * Demotes any previous operator account for this partition and revokes its
   * active sessions so changing the external bootstrap identity leaves only
   * one active operator.
   */
  public bootstrapOperator(config: OperatorBootstrapConfig): AuthenticatedParticipant {
    const validated = operatorBootstrapSchema.parse(config);
    const runTx = this.db.transaction((): AuthenticatedParticipant => {
      const now = new Date().toISOString();

      // Demote any prior operator that no longer matches the authoritative bootstrap sub.
      const supersededRows = this.db
        .prepare(
          `SELECT participant_id FROM accounts
           WHERE auth_provider = ? AND role = 'operator' AND google_sub != ?`,
        )
        .all(this.providerMode, validated.googleSub);

      for (const rawRow of supersededRows) {
        const supersededId = z.object({ participant_id: z.string() }).parse(rawRow).participant_id;
        this.db
          .prepare(
            `UPDATE accounts
             SET role = 'participant', updated_at = ?
             WHERE participant_id = ? AND auth_provider = ?`,
          )
          .run(now, supersededId, this.providerMode);
        this.db
          .prepare(
            `UPDATE web_sessions
             SET revoked_at = ?
             WHERE participant_id = ? AND auth_provider = ? AND revoked_at IS NULL`,
          )
          .run(now, supersededId, this.providerMode);
      }

      const existing = this.db
        .prepare(`SELECT * FROM accounts WHERE auth_provider = ? AND google_sub = ?`)
        .get(this.providerMode, validated.googleSub);

      if (existing !== undefined) {
        const parsed = accountRowSchema.parse(existing);
        this.db
          .prepare(
            `UPDATE accounts
             SET role = 'operator',
                 status = 'active',
                 email = ?,
                 display_name = ?,
                 updated_at = ?
             WHERE participant_id = ? AND auth_provider = ?`,
          )
          .run(
            validated.email,
            validated.displayName,
            now,
            parsed.participant_id,
            this.providerMode,
          );

        const refreshed = this.db
          .prepare(`SELECT * FROM accounts WHERE participant_id = ? AND auth_provider = ?`)
          .get(parsed.participant_id, this.providerMode);
        return mapAccountToParticipant(accountRowSchema.parse(refreshed));
      }

      const participantId = generateId('part');
      this.db
        .prepare(
          `INSERT INTO accounts (
            participant_id, auth_provider, google_sub, email, display_name, role, status,
            invited_by_participant_id, created_at, updated_at, last_sign_in_at
          ) VALUES (?, ?, ?, ?, ?, 'operator', 'active', NULL, ?, ?, NULL)`,
        )
        .run(
          participantId,
          this.providerMode,
          validated.googleSub,
          validated.email,
          validated.displayName,
          now,
          now,
        );

      const created = this.db
        .prepare(`SELECT * FROM accounts WHERE participant_id = ? AND auth_provider = ?`)
        .get(participantId, this.providerMode);
      return mapAccountToParticipant(accountRowSchema.parse(created));
    });

    return runTx.immediate();
  }

  public previewInvitation(rawToken: string): InvitationPreviewResponse {
    const trimmed = rawToken.trim();
    if (trimmed.length === 0) {
      return invitationPreviewResponseSchema.parse({
        status: 'invalid',
        inviterDisplayName: null,
        expiresAt: null,
      });
    }
    return this.previewInvitationByTokenHash(hashSecretToken(trimmed));
  }

  public previewInvitationByTokenHash(
    tokenHash: string,
    returnTo?: string,
  ): InvitationPreviewResponse {
    const row = this.db
      .prepare(`${INVITATION_JOIN_SELECT} WHERE i.auth_provider = ? AND i.token_hash = ?`)
      .get(this.providerMode, tokenHash);

    if (row === undefined) {
      return invitationPreviewResponseSchema.parse({
        status: 'invalid',
        inviterDisplayName: null,
        expiresAt: null,
      });
    }

    const parsed = invitationJoinRowSchema.parse(row);
    const nowIso = new Date().toISOString();
    const status = computeInvitationStatus(parsed, nowIso);
    if (status === 'active') {
      return invitationPreviewResponseSchema.parse({
        status: 'valid',
        inviterDisplayName: parsed.created_by_display_name,
        expiresAt: parsed.expires_at,
        ...(returnTo !== undefined ? { returnTo: sanitizeReturnTarget(returnTo, '/') } : {}),
      });
    }

    const previewStatus = status === 'redeemed' ? 'used' : status;
    return invitationPreviewResponseSchema.parse({
      status: previewStatus,
      inviterDisplayName: null,
      expiresAt: null,
    });
  }

  public upsertInviteResume(input: {
    readonly tokenHash: string;
    readonly returnTo?: string;
    readonly existingHandle?: string;
  }): InviteResumeHandle {
    const safeReturnTo = sanitizeReturnTarget(input.returnTo, '/');
    const now = new Date();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + this.inviteResumeTtlSeconds * 1000).toISOString();
    const rawHandle = generateSecretToken();
    const handleHash = hashSecretToken(rawHandle);

    const runTx = this.db.transaction((): InviteResumeHandle => {
      this.db.prepare(`DELETE FROM invite_resumes WHERE expires_at <= ?`).run(createdAt);
      if (input.existingHandle !== undefined && input.existingHandle.trim().length > 0) {
        this.db
          .prepare(`DELETE FROM invite_resumes WHERE handle_hash = ?`)
          .run(hashSecretToken(input.existingHandle.trim()));
      }
      this.db
        .prepare(
          `INSERT INTO invite_resumes (
            handle_hash, auth_provider, invitation_token_hash, return_to, created_at, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(handleHash, this.providerMode, input.tokenHash, safeReturnTo, createdAt, expiresAt);

      return {
        rawHandle,
        maxAgeSeconds: this.inviteResumeTtlSeconds,
        returnTo: safeReturnTo,
      };
    });

    return runTx.immediate();
  }

  public resolveInviteResume(rawHandle: string): ResolvedInviteResume | null {
    const trimmed = rawHandle.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const handleHash = hashSecretToken(trimmed);
    const nowIso = new Date().toISOString();
    const row = this.db
      .prepare(
        `SELECT invitation_token_hash, return_to, expires_at
         FROM invite_resumes
         WHERE handle_hash = ? AND auth_provider = ?`,
      )
      .get(handleHash, this.providerMode);
    if (row === undefined) {
      return null;
    }
    const parsed = inviteResumeRowSchema.parse(row);
    if (parsed.expires_at <= nowIso) {
      this.db.prepare(`DELETE FROM invite_resumes WHERE handle_hash = ?`).run(handleHash);
      return null;
    }
    return {
      invitationTokenHash: parsed.invitation_token_hash,
      returnTo: sanitizeReturnTarget(parsed.return_to, '/'),
    };
  }

  public deleteInviteResume(rawHandle: string | undefined): void {
    if (rawHandle === undefined || rawHandle.trim().length === 0) {
      return;
    }
    this.db
      .prepare(`DELETE FROM invite_resumes WHERE handle_hash = ?`)
      .run(hashSecretToken(rawHandle.trim()));
  }

  public createOAuthTransaction(input: {
    readonly state: string;
    readonly txCookie: string;
    readonly nonce: string;
    readonly codeVerifier: string;
    readonly flow: 'signin' | 'redeem';
    readonly rawInviteToken?: string;
    readonly invitationTokenHash?: string;
    readonly returnTo?: string;
  }): StoredOAuthTransaction {
    const now = new Date();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + this.oauthTxTtlSeconds * 1000).toISOString();
    const stateHash = hashSecretToken(input.state);
    const txCookieHash = hashSecretToken(input.txCookie);
    const invitationTokenHash =
      input.flow === 'redeem'
        ? (input.invitationTokenHash ??
          (input.rawInviteToken !== undefined && input.rawInviteToken.trim().length > 0
            ? hashSecretToken(input.rawInviteToken.trim())
            : null))
        : null;
    const safeReturnTo = sanitizeReturnTarget(input.returnTo, '/');

    const runTx = this.db.transaction((): StoredOAuthTransaction => {
      this.db.prepare(`DELETE FROM oauth_transactions WHERE expires_at <= ?`).run(createdAt);

      this.db
        .prepare(
          `INSERT INTO oauth_transactions (
            state_hash, auth_provider, tx_cookie_hash, nonce, code_verifier, flow,
            invitation_token_hash, return_to, created_at, expires_at, consumed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          stateHash,
          this.providerMode,
          txCookieHash,
          input.nonce,
          input.codeVerifier,
          input.flow,
          invitationTokenHash,
          safeReturnTo,
          createdAt,
          expiresAt,
        );

      return {
        stateHash,
        txCookieHash,
        nonce: input.nonce,
        codeVerifier: input.codeVerifier,
        flow: input.flow,
        invitationTokenHash,
        returnTo: safeReturnTo,
        createdAt,
        expiresAt,
      };
    });

    return runTx.immediate();
  }

  public consumeOAuthTransaction(input: {
    readonly state: string;
    readonly txCookie: string;
  }): StoredOAuthTransaction {
    const stateHash = hashSecretToken(input.state);
    const txCookieHash = hashSecretToken(input.txCookie);

    const runTx = this.db.transaction((): StoredOAuthTransaction => {
      const nowIso = new Date().toISOString();
      const row = this.db
        .prepare(`SELECT * FROM oauth_transactions WHERE state_hash = ? AND auth_provider = ?`)
        .get(stateHash, this.providerMode);

      if (row === undefined) {
        throw new IdentityError('INVALID_CALLBACK', 'Sign-in session was not found.');
      }

      const parsed = oauthTxRowSchema.parse(row);
      if (parsed.consumed_at !== null || parsed.expires_at <= nowIso) {
        throw new IdentityError(
          'INVALID_CALLBACK',
          'Sign-in session has expired or was already used.',
        );
      }

      if (parsed.tx_cookie_hash !== txCookieHash) {
        throw new IdentityError(
          'INVALID_CALLBACK',
          'Sign-in callback did not match the initiating browser.',
        );
      }

      const updateResult = this.db
        .prepare(
          `UPDATE oauth_transactions
           SET consumed_at = ?
           WHERE state_hash = ? AND auth_provider = ? AND consumed_at IS NULL AND expires_at > ?`,
        )
        .run(nowIso, stateHash, this.providerMode, nowIso);

      if (updateResult.changes !== 1) {
        throw new IdentityError('INVALID_CALLBACK', 'Sign-in callback was already consumed.');
      }

      return {
        stateHash: parsed.state_hash,
        txCookieHash: parsed.tx_cookie_hash,
        nonce: parsed.nonce,
        codeVerifier: parsed.code_verifier,
        flow: parsed.flow,
        invitationTokenHash: parsed.invitation_token_hash,
        returnTo: sanitizeReturnTarget(parsed.return_to, '/'),
        createdAt: parsed.created_at,
        expiresAt: parsed.expires_at,
      };
    });

    return runTx.immediate();
  }

  public redeemInvitationAtomically(input: {
    readonly rawToken?: string;
    readonly tokenHash?: string;
    readonly googleSub: string;
    readonly email: string;
    readonly displayName: string;
  }): CreatedSessionResult {
    const resolvedHash =
      input.tokenHash ??
      (input.rawToken !== undefined && input.rawToken.trim().length > 0
        ? hashSecretToken(input.rawToken.trim())
        : null);

    if (resolvedHash === null) {
      throw new IdentityError('INVITATION_INVALID', 'Invitation link is invalid.');
    }

    const googleSub = input.googleSub.trim();
    const email = z.email().max(320).parse(input.email.trim());
    const displayName = z.string().trim().min(1).max(160).parse(input.displayName.trim());

    const runTx = this.db.transaction((): CreatedSessionResult => {
      const now = new Date();
      const nowIso = now.toISOString();

      const inviteRow = this.db
        .prepare(`${INVITATION_JOIN_SELECT} WHERE i.auth_provider = ? AND i.token_hash = ?`)
        .get(this.providerMode, resolvedHash);

      if (inviteRow === undefined) {
        throw new IdentityError('INVITATION_INVALID', 'Invitation link is invalid.');
      }

      const parsedInvite = invitationJoinRowSchema.parse(inviteRow);
      const inviteStatus = computeInvitationStatus(parsedInvite, nowIso);
      if (inviteStatus === 'redeemed') {
        throw new IdentityError('INVITATION_USED', 'This invitation has already been used.');
      }
      if (inviteStatus === 'revoked') {
        throw new IdentityError('INVITATION_REVOKED', 'This invitation has been revoked.');
      }
      if (inviteStatus === 'expired') {
        throw new IdentityError('INVITATION_EXPIRED', 'This invitation has expired.');
      }

      const existingAccount = this.db
        .prepare(
          `SELECT participant_id FROM accounts WHERE auth_provider = ? AND google_sub = ?`,
        )
        .get(this.providerMode, googleSub);
      if (existingAccount !== undefined) {
        throw new IdentityError(
          'ALREADY_REGISTERED',
          'This Google account already has a Tapjob account. Sign in from the returning sign-in page instead.',
        );
      }

      const participantId = generateId('part');
      this.db
        .prepare(
          `INSERT INTO accounts (
            participant_id, auth_provider, google_sub, email, display_name, role, status,
            invited_by_participant_id, created_at, updated_at, last_sign_in_at
          ) VALUES (?, ?, ?, ?, ?, 'participant', 'active', ?, ?, ?, ?)`,
        )
        .run(
          participantId,
          this.providerMode,
          googleSub,
          email,
          displayName,
          parsedInvite.created_by_participant_id,
          nowIso,
          nowIso,
          nowIso,
        );

      const consumeResult = this.db
        .prepare(
          `UPDATE invitations
           SET redeemed_by_participant_id = ?, redeemed_at = ?
           WHERE id = ? AND auth_provider = ? AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
        )
        .run(participantId, nowIso, parsedInvite.id, this.providerMode, nowIso);

      if (consumeResult.changes !== 1) {
        throw new IdentityError('INVITATION_USED', 'This invitation has already been used.');
      }

      // Clean up any short-lived resume handles pointing to this consumed invitation.
      this.db
        .prepare(`DELETE FROM invite_resumes WHERE auth_provider = ? AND invitation_token_hash = ?`)
        .run(this.providerMode, resolvedHash);

      const accountRow = accountRowSchema.parse(
        this.db
          .prepare(`SELECT * FROM accounts WHERE participant_id = ? AND auth_provider = ?`)
          .get(participantId, this.providerMode),
      );
      return this.insertSessionInCurrentTx(accountRow, parsedInvite.created_by_display_name, now);
    });

    return runTx.immediate();
  }

  public signInReturningAccount(input: {
    readonly googleSub: string;
    readonly email: string;
    readonly displayName: string;
  }): CreatedSessionResult {
    const googleSub = input.googleSub.trim();
    const email = z.email().max(320).parse(input.email.trim());
    const displayName = z.string().trim().min(1).max(160).parse(input.displayName.trim());

    const runTx = this.db.transaction((): CreatedSessionResult => {
      const now = new Date();
      const nowIso = now.toISOString();

      const existingRow = this.db
        .prepare(`SELECT * FROM accounts WHERE auth_provider = ? AND google_sub = ?`)
        .get(this.providerMode, googleSub);
      if (existingRow === undefined) {
        throw new IdentityError(
          'NO_ACCOUNT',
          'No Tapjob account exists for this Google identity. You need an invitation link to start.',
        );
      }

      const parsed = accountRowSchema.parse(existingRow);
      if (parsed.status !== 'active') {
        throw new IdentityError('ACCOUNT_DISABLED', 'This Tapjob account is currently disabled.');
      }

      this.db
        .prepare(
          `UPDATE accounts
           SET email = ?, display_name = ?, updated_at = ?, last_sign_in_at = ?
           WHERE participant_id = ? AND auth_provider = ?`,
        )
        .run(email, displayName, nowIso, nowIso, parsed.participant_id, this.providerMode);

      const refreshed = accountRowSchema.parse(
        this.db
          .prepare(`SELECT * FROM accounts WHERE participant_id = ? AND auth_provider = ?`)
          .get(parsed.participant_id, this.providerMode),
      );

      let inviterDisplayName: string | null = null;
      if (refreshed.invited_by_participant_id !== null) {
        const inviterRow = this.db
          .prepare(
            `SELECT display_name FROM accounts WHERE participant_id = ? AND auth_provider = ?`,
          )
          .get(refreshed.invited_by_participant_id, this.providerMode);
        if (inviterRow !== undefined) {
          inviterDisplayName = z
            .object({ display_name: z.string() })
            .parse(inviterRow).display_name;
        }
      }

      return this.insertSessionInCurrentTx(refreshed, inviterDisplayName, now);
    });

    return runTx.immediate();
  }

  public verifyWebSession(rawToken: string): VerifiedWebSession | null {
    const trimmed = rawToken.trim();
    if (trimmed.length === 0) {
      return null;
    }

    const tokenHash = hashSecretToken(trimmed);
    const nowIso = new Date().toISOString();
    const row = this.db
      .prepare(
        `SELECT s.id AS session_id,
                s.csrf_token AS csrf_token,
                s.expires_at AS session_expires_at,
                s.revoked_at AS session_revoked_at,
                a.participant_id AS participant_id,
                a.google_sub AS google_sub,
                a.email AS email,
                a.display_name AS display_name,
                a.role AS role,
                a.status AS account_status,
                inviter.display_name AS inviter_display_name
         FROM web_sessions s
         INNER JOIN accounts a
           ON a.participant_id = s.participant_id
          AND a.auth_provider = s.auth_provider
         LEFT JOIN accounts inviter
           ON inviter.participant_id = a.invited_by_participant_id
          AND inviter.auth_provider = a.auth_provider
         WHERE s.token_hash = ? AND s.auth_provider = ?`,
      )
      .get(tokenHash, this.providerMode);

    if (row === undefined) {
      return null;
    }

    const parsed = sessionJoinRowSchema.parse(row);
    if (
      parsed.session_revoked_at !== null ||
      parsed.session_expires_at <= nowIso ||
      parsed.account_status !== 'active'
    ) {
      return null;
    }

    const participant = authenticatedParticipantSchema.parse({
      participantId: parsed.participant_id,
      role: parsed.role,
      authSource: 'web_session',
      subjectId: `google:${parsed.google_sub}`,
      displayName: parsed.display_name,
    });

    return {
      sessionId: parseSessionId(parsed.session_id),
      participant,
      email: parsed.email,
      inviterDisplayName: parsed.inviter_display_name,
      csrfToken: parsed.csrf_token,
      expiresAt: parsed.session_expires_at,
    };
  }

  public getActiveAccountByParticipantId(
    participantId: ParticipantId,
  ): AuthenticatedParticipant | null {
    const row = this.db
      .prepare(
        `SELECT * FROM accounts
         WHERE participant_id = ? AND auth_provider = ? AND status = 'active'`,
      )
      .get(participantId, this.providerMode);
    if (row === undefined) {
      return null;
    }
    return mapAccountToParticipant(accountRowSchema.parse(row), 'web_session');
  }

  public getActiveAccountContactByParticipantId(
    participantId: ParticipantId,
  ): { readonly email: string; readonly displayName: string } | null {
    const row = this.db
      .prepare(
        `SELECT * FROM accounts
         WHERE participant_id = ? AND auth_provider = ? AND status = 'active'`,
      )
      .get(participantId, this.providerMode);
    if (row === undefined) {
      return null;
    }
    const parsed = accountRowSchema.parse(row);
    return {
      email: parsed.email,
      displayName: parsed.display_name,
    };
  }

  public registerAccountDisabledHook(hook: AccountDisabledInTxHook): () => void {
    this.accountDisabledHooks.add(hook);
    return () => {
      this.accountDisabledHooks.delete(hook);
    };
  }

  public revokeSession(sessionId: SessionId): void {
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE web_sessions
         SET revoked_at = ?
         WHERE id = ? AND auth_provider = ? AND revoked_at IS NULL`,
      )
      .run(nowIso, sessionId, this.providerMode);
  }

  public revokeSessionByRawToken(rawToken: string | undefined): void {
    if (rawToken === undefined || rawToken.trim().length === 0) {
      return;
    }
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE web_sessions
         SET revoked_at = ?
         WHERE token_hash = ? AND auth_provider = ? AND revoked_at IS NULL`,
      )
      .run(nowIso, hashSecretToken(rawToken.trim()), this.providerMode);
  }

  public revokeAllSessionsForParticipant(participantId: ParticipantId): void {
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE web_sessions
         SET revoked_at = ?
         WHERE participant_id = ? AND auth_provider = ? AND revoked_at IS NULL`,
      )
      .run(nowIso, participantId, this.providerMode);
  }

  public createInvitation(
    actor: AuthenticatedParticipant,
    input: CreateInvitationInput,
  ): CreatedInvitationResult {
    this.assertOperatorActor(actor);

    let validated: CreateInvitationInput;
    try {
      validated = createInvitationInputSchema.parse(input);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new IdentityError('VALIDATION_ERROR', error.message);
      }
      throw error;
    }

    const runTx = this.db.transaction((): CreatedInvitationResult => {
      this.assertActiveOperatorInDb(actor.participantId);

      const now = new Date();
      const nowIso = now.toISOString();
      const label = validated.label ?? null;
      const operationKey = validated.operationKey ?? null;

      if (operationKey !== null) {
        const existingRow = this.db
          .prepare(
            `${INVITATION_JOIN_SELECT}
             WHERE i.auth_provider = ?
               AND i.created_by_participant_id = ?
               AND i.operation_key = ?`,
          )
          .get(this.providerMode, actor.participantId, operationKey);

        if (existingRow !== undefined) {
          const parsedExisting = invitationJoinRowSchema.parse(existingRow);
          if (parsedExisting.label !== label) {
            throw new IdentityError(
              'VALIDATION_ERROR',
              'Operation key was already used with a different invitation note.',
            );
          }
          return {
            invitation: mapInvitationToOperatorView(parsedExisting, nowIso),
            rawToken: null,
            replayed: true,
          };
        }
      }

      const expiresHours = validated.expiresInHours ?? DEFAULT_INVITATION_EXPIRES_HOURS;
      const expiresAt = new Date(now.getTime() + expiresHours * 60 * 60 * 1000).toISOString();
      const invitationId = generateId('inv');
      const rawToken = generateSecretToken();
      const tokenHash = hashSecretToken(rawToken);

      this.db
        .prepare(
          `INSERT INTO invitations (
            id, auth_provider, token_hash, operation_key, label, created_by_participant_id,
            redeemed_by_participant_id, created_at, expires_at, redeemed_at, revoked_at
          ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL)`,
        )
        .run(
          invitationId,
          this.providerMode,
          tokenHash,
          operationKey,
          label,
          actor.participantId,
          nowIso,
          expiresAt,
        );

      const row = this.db
        .prepare(`${INVITATION_JOIN_SELECT} WHERE i.id = ? AND i.auth_provider = ?`)
        .get(invitationId, this.providerMode);

      return {
        invitation: mapInvitationToOperatorView(invitationJoinRowSchema.parse(row), nowIso),
        rawToken,
        replayed: false,
      };
    });

    return runTx.immediate();
  }

  public revokeInvitation(
    actor: AuthenticatedParticipant,
    invitationId: InvitationId,
  ): OperatorInvitationView {
    this.assertOperatorActor(actor);

    const runTx = this.db.transaction((): OperatorInvitationView => {
      this.assertActiveOperatorInDb(actor.participantId);
      const nowIso = new Date().toISOString();

      const existing = this.db
        .prepare(
          `SELECT id, token_hash, redeemed_at FROM invitations WHERE id = ? AND auth_provider = ?`,
        )
        .get(invitationId, this.providerMode);
      if (existing === undefined) {
        throw new IdentityError('NOT_FOUND', 'Invitation was not found.');
      }

      const parsedExisting = z
        .object({ id: z.string(), token_hash: z.string(), redeemed_at: z.string().nullable() })
        .parse(existing);
      if (parsedExisting.redeemed_at !== null) {
        throw new IdentityError(
          'INVITATION_USED',
          'Cannot revoke an invitation that has already been redeemed.',
        );
      }

      this.db
        .prepare(
          `UPDATE invitations
           SET revoked_at = ?
           WHERE id = ? AND auth_provider = ? AND redeemed_at IS NULL AND revoked_at IS NULL`,
        )
        .run(nowIso, invitationId, this.providerMode);

      this.db
        .prepare(`DELETE FROM invite_resumes WHERE auth_provider = ? AND invitation_token_hash = ?`)
        .run(this.providerMode, parsedExisting.token_hash);

      const row = this.db
        .prepare(`${INVITATION_JOIN_SELECT} WHERE i.id = ? AND i.auth_provider = ?`)
        .get(invitationId, this.providerMode);

      return mapInvitationToOperatorView(invitationJoinRowSchema.parse(row), nowIso);
    });

    return runTx.immediate();
  }

  public listInvitations(actor: AuthenticatedParticipant): OperatorInvitationView[] {
    this.assertOperatorActor(actor);
    this.assertActiveOperatorInDb(actor.participantId);

    const nowIso = new Date().toISOString();
    const rows = this.db
      .prepare(
        `${INVITATION_JOIN_SELECT}
         WHERE i.auth_provider = ?
         ORDER BY i.created_at DESC, i.id ASC`,
      )
      .all(this.providerMode);

    return rows.map((row) =>
      mapInvitationToOperatorView(invitationJoinRowSchema.parse(row), nowIso),
    );
  }

  public listAccounts(actor: AuthenticatedParticipant): OperatorAccountView[] {
    this.assertOperatorActor(actor);
    this.assertActiveOperatorInDb(actor.participantId);

    const rows = this.db
      .prepare(
        `SELECT * FROM accounts
         WHERE auth_provider = ?
         ORDER BY created_at DESC, participant_id ASC`,
      )
      .all(this.providerMode);

    return rows.map((row) => mapAccountToOperatorView(accountRowSchema.parse(row)));
  }

  public setAccountStatus(
    actor: AuthenticatedParticipant,
    participantId: ParticipantId,
    status: AccountStatus,
  ): OperatorAccountView {
    this.assertOperatorActor(actor);
    const validatedStatus = accountStatusSchema.parse(status);

    if (actor.participantId === participantId && validatedStatus === 'disabled') {
      throw new IdentityError(
        'SELF_DISABLE_FORBIDDEN',
        'Operators cannot disable their own account.',
      );
    }

    const runTx = this.db.transaction((): OperatorAccountView => {
      this.assertActiveOperatorInDb(actor.participantId);
      const nowIso = new Date().toISOString();

      const existing = this.db
        .prepare(`SELECT * FROM accounts WHERE participant_id = ? AND auth_provider = ?`)
        .get(participantId, this.providerMode);
      if (existing === undefined) {
        throw new IdentityError('NOT_FOUND', 'Account was not found.');
      }

      this.db
        .prepare(
          `UPDATE accounts SET status = ?, updated_at = ? WHERE participant_id = ? AND auth_provider = ?`,
        )
        .run(validatedStatus, nowIso, participantId, this.providerMode);

      if (validatedStatus === 'disabled') {
        this.db
          .prepare(
            `UPDATE web_sessions
             SET revoked_at = ?
             WHERE participant_id = ? AND auth_provider = ? AND revoked_at IS NULL`,
          )
          .run(nowIso, participantId, this.providerMode);
        for (const hook of this.accountDisabledHooks) {
          hook(participantId, nowIso);
        }
      }

      const refreshed = this.db
        .prepare(`SELECT * FROM accounts WHERE participant_id = ? AND auth_provider = ?`)
        .get(participantId, this.providerMode);
      return mapAccountToOperatorView(accountRowSchema.parse(refreshed));
    });

    return runTx.immediate();
  }

  private assertOperatorActor(actor: AuthenticatedParticipant): void {
    if (actor.role !== 'operator') {
      throw new IdentityError('FORBIDDEN', 'Operator access is required.');
    }
  }

  private assertActiveOperatorInDb(participantId: ParticipantId): void {
    const row = this.db
      .prepare(
        `SELECT participant_id FROM accounts
         WHERE participant_id = ? AND auth_provider = ? AND role = 'operator' AND status = 'active'`,
      )
      .get(participantId, this.providerMode);
    if (row === undefined) {
      throw new IdentityError('FORBIDDEN', 'Operator access is required.');
    }
  }

  private insertSessionInCurrentTx(
    accountRow: z.infer<typeof accountRowSchema>,
    inviterDisplayName: string | null,
    now: Date,
  ): CreatedSessionResult {
    const sessionId = generateId('ses');
    const rawSessionToken = generateSecretToken();
    const tokenHash = hashSecretToken(rawSessionToken);
    const csrfToken = generateSecretToken();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + this.sessionTtlSeconds * 1000).toISOString();

    this.db
      .prepare(
        `INSERT INTO web_sessions (
          id, auth_provider, token_hash, csrf_token, participant_id,
          created_at, expires_at, last_seen_at, revoked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        sessionId,
        this.providerMode,
        tokenHash,
        csrfToken,
        accountRow.participant_id,
        createdAt,
        expiresAt,
        createdAt,
      );

    return {
      rawSessionToken,
      session: {
        sessionId: parseSessionId(sessionId),
        participant: mapAccountToParticipant(accountRow, 'web_session'),
        email: accountRow.email,
        inviterDisplayName,
        csrfToken,
        expiresAt,
      },
    };
  }
}
