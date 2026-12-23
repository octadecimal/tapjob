import { parentPort, workerData } from 'node:worker_threads';
import {
  parseOperationKey,
  parseParticipantId,
  type AnswerMeaningKey,
} from '@tapjob/shared';
import { z } from 'zod';
import { AnswerStoreError, SqliteAnswerStore } from '../src/answers/index.js';
import { openSqliteDatabase } from '../src/database/index.js';

const workerDataSchema = z.object({
  dbPath: z.string().min(1),
  participantId: z.string().min(1),
  meaningKey: z.enum([
    'saturday_availability',
    'start_date',
    'reliable_transportation',
    'referral_source',
    'lifting_50_lbs',
  ]),
  action: z.enum(['edit', 'delete']),
  expectedRevision: z.number().int().positive(),
  operationKey: z.string().min(1),
  value: z.string().optional(),
  startBarrier: z.instanceof(SharedArrayBuffer),
});

const data = workerDataSchema.parse(workerData);
const barrier = new Int32Array(data.startBarrier);

const conn = openSqliteDatabase(data.dbPath);
try {
  const store = new SqliteAnswerStore(conn.db);
  const participantId = parseParticipantId(data.participantId);
  const meaningKey: AnswerMeaningKey = data.meaningKey;
  const operationKey = parseOperationKey(data.operationKey);

  Atomics.add(barrier, 0, 1);
  Atomics.notify(barrier, 0);
  while (Atomics.load(barrier, 0) < 2) {
    Atomics.wait(barrier, 0, Atomics.load(barrier, 0), 50);
  }

  try {
    if (data.action === 'delete') {
      const result = store.deleteSavedAnswer(participantId, meaningKey, {
        expectedRevision: data.expectedRevision,
        confirmed: true,
        operationKey,
      });
      parentPort?.postMessage({ ok: true, action: 'delete', revision: result.revision });
    } else {
      const result = store.editSavedAnswer(participantId, meaningKey, {
        value: data.value ?? 'Concurrent Edit',
        expectedRevision: data.expectedRevision,
        operationKey,
      });
      parentPort?.postMessage({ ok: true, action: 'edit', revision: result.answer.revision });
    }
  } catch (error) {
    if (error instanceof AnswerStoreError) {
      parentPort?.postMessage({ ok: false, action: data.action, code: error.code });
    } else {
      parentPort?.postMessage({
        ok: false,
        action: data.action,
        code: 'UNEXPECTED',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
} finally {
  conn.close();
}
