import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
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
      const store = new SqliteIdentityStore(conn.db);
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

      const created = store.createInvitation(op1, { label: 'Renee', expiresInHours: 48 });
      expect(created.rawToken.length).toBeGreaterThanOrEqual(32);

      // Raw token must never be stored in plaintext in SQLite
      const storedRow = conn.db
        .prepare(`SELECT token_hash FROM invitations WHERE id = ?`)
        .get(created.invitation.id);
      expect(z.object({ token_hash: z.string() }).parse(storedRow).token_hash).not.toBe(
        created.rawToken,
      );

      // Preview works before redemption
      const preview = store.previewInvitation(created.rawToken);
      expect(preview.status).toBe('valid');
      expect(preview.inviterDisplayName).toBe('Dana Whitfield');

      // Redeem atomically
      const redeemed = store.redeemInvitationAtomically({
        rawToken: created.rawToken,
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

      // Invitation cannot be reused
      expect(() =>
        store.redeemInvitationAtomically({
          rawToken: created.rawToken,
          googleSub: 'google-user-second',
          email: 'second@example.com',
          displayName: 'Second User',
        }),
      ).toThrow(IdentityError);
      expect(store.previewInvitation(created.rawToken).status).toBe('used');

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
      expect(() =>
        store.redeemInvitationAtomically({
          rawToken: secondInvite.rawToken,
          googleSub: 'google-user-renee',
          email: 'renee.new@example.com',
          displayName: 'Renee Calloway',
        }),
      ).toThrow(IdentityError);
      expect(store.previewInvitation(secondInvite.rawToken).status).toBe('valid');

      // Disabling account revokes all sessions and blocks active account lookup
      store.setAccountStatus(op1, redeemed.session.participant.participantId, 'disabled');
      expect(store.verifyWebSession(returning.rawSessionToken)).toBeNull();
      expect(
        store.getActiveAccountByParticipantId(redeemed.session.participant.participantId),
      ).toBeNull();

      // Operator cannot disable self
      expect(() => store.setAccountStatus(op1, op1.participantId, 'disabled')).toThrow(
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
      const store = new SqliteIdentityStore(conn.db);
      const operator = store.bootstrapOperator({
        googleSub: 'google-op-race',
        email: 'dana@example.com',
        displayName: 'Dana Whitfield',
      });
      rawInviteToken = store.createInvitation(operator, { label: 'Race test' }).rawToken;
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
