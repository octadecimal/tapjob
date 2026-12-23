import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseOperationKey } from '@tapjob/shared';
import { openSqliteDatabase } from '../src/database/index.js';
import { IdentityError, SqliteIdentityStore } from '../src/identity/index.js';

const workerResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    participantId: z.string(),
    role: z.string(),
  }),
  z.object({
    ok: z.literal(false),
    code: z.string(),
    message: z.string(),
  }),
]);

function runRaceWorker(payload: {
  dbPath: string;
  rawInviteToken: string;
  googleSub: string;
  email: string;
  displayName: string;
  sharedBuffer: SharedArrayBuffer;
  workerCount: number;
}) {
  return new Promise<z.infer<typeof workerResultSchema>>((resolvePromise, rejectPromise) => {
    const workerPath = new URL('./identity-race.worker.ts', import.meta.url);
    const worker = new Worker(workerPath, {
      workerData: payload,
      execArgv: ['--import', 'tsx'],
    });
    worker.once('message', (msg: unknown) => {
      try {
        resolvePromise(workerResultSchema.parse(msg));
      } catch (err) {
        rejectPromise(err instanceof Error ? err : new Error(String(err)));
      }
    });
    worker.once('error', rejectPromise);
    worker.once('exit', (code) => {
      if (code !== 0) {
        rejectPromise(new Error(`Worker exited with code ${String(code)}`));
      }
    });
  });
}

describe('SqliteIdentityStore', () => {
  const tempDirs: string[] = [];

  function createTempDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'tapjob-identity-'));
    tempDirs.push(dir);
    return join(dir, 'identity.sqlite');
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('bootstraps the operator idempotently and enforces single-use redemption, returning sign-in, and session revocation', () => {
    const conn = openSqliteDatabase(':memory:');
    try {
      const store = new SqliteIdentityStore(conn.db, { providerMode: 'fake' });
      const op1 = store.bootstrapOperator({
        googleSub: 'google-op-dana',
        email: 'dana.whitfield@example.com',
        displayName: 'Dana Whitfield',
      });
      const op2 = store.bootstrapOperator({
        googleSub: 'google-op-dana',
        email: 'dana.whitfield@example.com',
        displayName: 'Dana Whitfield',
      });
      expect(op1.participantId).toBe(op2.participantId);
      expect(op1.role).toBe('operator');

      const opKey = parseOperationKey('inv_create_op_1');
      const created = store.createInvitation(op1, {
        label: 'Renee',
        expiresInHours: 48,
        operationKey: opKey,
      });
      expect(created.replayed).toBe(false);
      expect(created.rawToken).not.toBeNull();
      const rawInviteToken = created.rawToken ?? '';
      expect(rawInviteToken.length).toBeGreaterThanOrEqual(32);

      // Retry with same operationKey returns existing invitation without minting a duplicate
      const replayed = store.createInvitation(op1, {
        label: 'Renee',
        expiresInHours: 48,
        operationKey: opKey,
      });
      expect(replayed.replayed).toBe(true);
      expect(replayed.invitation.id).toBe(created.invitation.id);
      expect(store.listInvitations(op1)).toHaveLength(1);

      // Raw token must never be stored in plaintext in SQLite
      const storedRow = conn.db
        .prepare(`SELECT token_hash FROM invitations WHERE id = ?`)
        .get(created.invitation.id);
      expect(z.object({ token_hash: z.string() }).parse(storedRow).token_hash).not.toBe(
        rawInviteToken,
      );

      // Preview works before redemption
      const preview = store.previewInvitation(rawInviteToken);
      expect(preview.status).toBe('valid');
      expect(preview.inviterDisplayName).toBe('Dana Whitfield');

      // Redeem atomically
      const redeemed = store.redeemInvitationAtomically({
        rawToken: rawInviteToken,
        googleSub: 'google-user-renee',
        email: 'renee.calloway@example.com',
        displayName: 'Renee Calloway',
      });
      expect(redeemed.session.participant.role).toBe('participant');
      expect(redeemed.session.participant.authSource).toBe('web_session');
      expect(redeemed.session.inviterDisplayName).toBe('Dana Whitfield');

      // Verify active session & Slice 6 account lookup contract
      const verified = store.verifyWebSession(redeemed.rawSessionToken);
      expect(verified?.participant.participantId).toBe(redeemed.session.participant.participantId);
      const activeAccount = store.getActiveAccountByParticipantId(
        redeemed.session.participant.participantId,
      );
      expect(activeAccount?.participantId).toBe(redeemed.session.participant.participantId);

      // Provider partitioning: fake accounts/sessions are invisible in 'google' mode
      const googleStore = new SqliteIdentityStore(conn.db, { providerMode: 'google' });
      expect(googleStore.hasForeignProviderRecords()).toBe(true);
      expect(googleStore.verifyWebSession(redeemed.rawSessionToken)).toBeNull();
      expect(
        googleStore.getActiveAccountByParticipantId(redeemed.session.participant.participantId),
      ).toBeNull();
      expect(() =>
        googleStore.signInReturningAccount({
          googleSub: 'google-user-renee',
          email: 'renee.calloway@example.com',
          displayName: 'Renee Calloway',
        }),
      ).toThrow(IdentityError);

      // Invitation cannot be reused
      expect(() =>
        store.redeemInvitationAtomically({
          rawToken: rawInviteToken,
          googleSub: 'google-user-second',
          email: 'second@example.com',
          displayName: 'Second User',
        }),
      ).toThrow(IdentityError);
      expect(store.previewInvitation(rawInviteToken).status).toBe('used');

      // Non-operator cannot create invitations or list accounts
      expect(() => store.createInvitation(redeemed.session.participant, {})).toThrow(IdentityError);
      expect(() => store.listAccounts(redeemed.session.participant)).toThrow(IdentityError);

      // Sign-out invalidates the session
      store.revokeSession(redeemed.session.sessionId);
      expect(store.verifyWebSession(redeemed.rawSessionToken)).toBeNull();

      // Returning sign-in matches by stable google_sub even if email changes
      const returning = store.signInReturningAccount({
        googleSub: 'google-user-renee',
        email: 'renee.new@example.com',
        displayName: 'Renee Calloway',
      });
      expect(returning.session.participant.participantId).toBe(
        redeemed.session.participant.participantId,
      );

      // Unknown Google identity cannot sign in without an invitation
      expect(() =>
        store.signInReturningAccount({
          googleSub: 'google-uninvited',
          email: 'stranger@example.com',
          displayName: 'Stranger',
        }),
      ).toThrow(IdentityError);

      // Already-registered account cannot consume another invitation
      const secondInvite = store.createInvitation(op1, { label: 'For Someone Else' });
      const secondRawToken = secondInvite.rawToken ?? '';
      expect(() =>
        store.redeemInvitationAtomically({
          rawToken: secondRawToken,
          googleSub: 'google-user-renee',
          email: 'renee.new@example.com',
          displayName: 'Renee Calloway',
        }),
      ).toThrow(IdentityError);
      expect(store.previewInvitation(secondRawToken).status).toBe('valid');

      // Authoritative single operator: bootstrapping a new operator demotes op1, revokes op1's sessions,
      // and invalidates unredeemed invitations issued by op1.
      const op1Session = store.signInReturningAccount({
        googleSub: 'google-op-dana',
        email: 'dana.whitfield@example.com',
        displayName: 'Dana Whitfield',
      });
      expect(store.verifyWebSession(op1Session.rawSessionToken)).not.toBeNull();

      const newOp = store.bootstrapOperator({
        googleSub: 'google-op-replacement',
        email: 'new.op@example.com',
        displayName: 'New Operator',
      });
      expect(newOp.role).toBe('operator');
      expect(store.verifyWebSession(op1Session.rawSessionToken)).toBeNull();
      expect(store.previewInvitation(secondRawToken).status).toBe('revoked');
      expect(() =>
        store.redeemInvitationAtomically({
          rawToken: secondRawToken,
          googleSub: 'google-brand-new',
          email: 'brand.new@example.com',
          displayName: 'Brand New',
        }),
      ).toThrow(IdentityError);

      // Disabling account revokes all sessions and blocks active account lookup
      store.setAccountStatus(newOp, redeemed.session.participant.participantId, 'disabled');
      expect(store.verifyWebSession(returning.rawSessionToken)).toBeNull();
      expect(
        store.getActiveAccountByParticipantId(redeemed.session.participant.participantId),
      ).toBeNull();

      // Operator cannot disable self
      expect(() => store.setAccountStatus(newOp, newOp.participantId, 'disabled')).toThrow(
        IdentityError,
      );
    } finally {
      conn.close();
    }
  });

  it('allows only one winner when two concurrent worker threads race to redeem the same invitation', async () => {
    const dbPath = createTempDbPath();
    const conn = openSqliteDatabase(dbPath);
    let rawInviteToken: string;
    try {
      const store = new SqliteIdentityStore(conn.db, { providerMode: 'fake' });
      const operator = store.bootstrapOperator({
        googleSub: 'google-op-race',
        email: 'dana@example.com',
        displayName: 'Dana Whitfield',
      });
      rawInviteToken = store.createInvitation(operator, { label: 'Race test' }).rawToken ?? '';
    } finally {
      conn.close();
    }

    const sharedBuffer = new SharedArrayBuffer(16);
    const [resA, resB] = await Promise.all([
      runRaceWorker({
        dbPath,
        rawInviteToken,
        googleSub: 'google-racer-a',
        email: 'racer.a@example.com',
        displayName: 'Racer A',
        sharedBuffer,
        workerCount: 2,
      }),
      runRaceWorker({
        dbPath,
        rawInviteToken,
        googleSub: 'google-racer-b',
        email: 'racer.b@example.com',
        displayName: 'Racer B',
        sharedBuffer,
        workerCount: 2,
      }),
    ]);

    const successes = [resA, resB].filter((res) => res.ok);
    const failures = [resA, resB].filter((res) => !res.ok);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.ok === false ? failures[0].code : '').toBe('INVITATION_USED');

    const verifyConn = openSqliteDatabase(dbPath);
    try {
      const countRow = verifyConn.db
        .prepare(`SELECT COUNT(*) AS cnt FROM accounts WHERE role = 'participant'`)
        .get();
      expect(z.object({ cnt: z.number().int() }).parse(countRow).cnt).toBe(1);
    } finally {
      verifyConn.close();
    }
  });
});
