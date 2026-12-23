import { parentPort, workerData } from 'node:worker_threads';
import { z } from 'zod';
import { openSqliteDatabase } from '../src/database/index.js';
import { IdentityError, SqliteIdentityStore } from '../src/identity/index.js';

const workerPayloadSchema = z.object({
  dbPath: z.string(),
  rawInviteToken: z.string(),
  googleSub: z.string(),
  email: z.email(),
  displayName: z.string(),
  sharedBuffer: z.instanceof(SharedArrayBuffer),
  workerCount: z.number().int().positive(),
});

const data = workerPayloadSchema.parse(workerData);
const barrier = new Int32Array(data.sharedBuffer);

const conn = openSqliteDatabase(data.dbPath);
try {
  const store = new SqliteIdentityStore(conn.db, { providerMode: 'fake' });

  // Synchronize both worker threads so both attempt BEGIN IMMEDIATE concurrently.
  const arrived = Atomics.add(barrier, 0, 1) + 1;
  if (arrived === data.workerCount) {
    Atomics.store(barrier, 1, 1);
    Atomics.notify(barrier, 1);
  } else {
    while (Atomics.load(barrier, 1) === 0) {
      Atomics.wait(barrier, 1, 0, 5000);
    }
  }

  try {
    const result = store.redeemInvitationAtomically({
      rawToken: data.rawInviteToken,
      googleSub: data.googleSub,
      email: data.email,
      displayName: data.displayName,
    });
    parentPort?.postMessage({
      ok: true,
      participantId: result.session.participant.participantId,
      role: result.session.participant.role,
    });
  } catch (error) {
    if (error instanceof IdentityError) {
      parentPort?.postMessage({
        ok: false,
        code: error.code,
        message: error.message,
      });
    } else {
      parentPort?.postMessage({
        ok: false,
        code: 'UNKNOWN',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
} finally {
  conn.close();
}
