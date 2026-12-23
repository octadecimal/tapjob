import { parentPort, workerData } from 'node:worker_threads';
import {
  parseOperationKey,
  parseParticipantId,
  parseRecordId,
  type TransitionEventType,
  type RecordStatus,
} from '@tapjob/shared';
import { openSqliteDatabase } from '../src/database/index.js';
import { RecordStoreError, SqliteRecordStore } from '../src/records/index.js';

interface WorkerPayload {
  readonly dbPath: string;
  readonly barrier: SharedArrayBuffer;
  readonly participantId: string;
  readonly recordId: string;
  readonly expectedRevision: number;
  readonly eventType: TransitionEventType;
  readonly toStatus: RecordStatus;
  readonly operationKey: string;
}

const data = workerData as WorkerPayload;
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
