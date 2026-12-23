import { parentPort, workerData } from 'node:worker_threads';
import {
  parseOperationKey,
  parseParticipantId,
  parseRecordId,
  recordStatusSchema,
  transitionEventTypeSchema,
} from '@tapjob/shared';
import { z } from 'zod';
import { openSqliteDatabase } from '../src/database/index.js';
import { RecordStoreError, SqliteRecordStore } from '../src/records/index.js';

const workerPayloadSchema = z.object({
  dbPath: z.string().min(1),
  barrier: z.instanceof(SharedArrayBuffer),
  participantId: z.string().min(1),
  recordId: z.string().min(1),
  expectedRevision: z.number().int().positive(),
  eventType: transitionEventTypeSchema,
  toStatus: recordStatusSchema,
  operationKey: z.string().min(1),
});

const data = workerPayloadSchema.parse(workerData);
const view = new Int32Array(data.barrier);
const conn = openSqliteDatabase(data.dbPath);

try {
  const store = new SqliteRecordStore(conn.db);
  // Wait until both workers are ready and main thread releases barrier
  Atomics.add(view, 0, 1);
  Atomics.notify(view, 0, 1);
  Atomics.wait(view, 1, 0);

  const result = store.transitionRecord({
    participantId: parseParticipantId(data.participantId),
    recordId: parseRecordId(data.recordId),
    expectedRevision: data.expectedRevision,
    eventType: data.eventType,
    toStatus: data.toStatus,
    operationKey: parseOperationKey(data.operationKey),
  });

  parentPort?.postMessage({
    ok: true,
    revision: result.record.revision,
    status: result.record.status,
    eventId: result.event.id,
    replayed: result.replayed,
  });
} catch (error) {
  if (error instanceof RecordStoreError) {
    parentPort?.postMessage({
      ok: false,
      code: error.code,
      message: error.message,
    });
  } else {
    parentPort?.postMessage({
      ok: false,
      code: 'UNEXPECTED',
      message: error instanceof Error ? error.message : String(error),
    });
  }
} finally {
  conn.close();
}
