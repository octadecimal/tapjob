import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  parseOperationKey,
  parseParticipantId,
  parsePostingId,
  type RecordErrorCode,
  type RecordStatus,
  type TransitionEventType,
  type TransitionRecordInput,
} from '@tapjob/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteDatabase } from '../src/database/index.js';
import { RecordStoreError, SqliteRecordStore } from '../src/records/index.js';

function expectRecordStoreError(fn: () => unknown, expectedCode: RecordErrorCode): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RecordStoreError);
    if (error instanceof RecordStoreError) {
      expect(error.code).toBe(expectedCode);
      return;
    }
  }
  throw new Error(`Expected RecordStoreError with code ${expectedCode}, but call succeeded`);
}

describe('SQLite RecordStore public interface', () => {
  const tempDirs: string[] = [];

  function createTempDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'tapjob-records-'));
    tempDirs.push(dir);
    return join(dir, 'records.sqlite');
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('assigns a stable record ID, scopes reads/writes to the owner, and rejects duplicate postings', () => {
    const dbPath = createTempDbPath();
    const conn = openSqliteDatabase(dbPath);
    try {
      const store = new SqliteRecordStore(conn.db);
      const alice = parseParticipantId('part_alice');
      const bob = parseParticipantId('part_bob');
      const posting = parsePostingId('post_101');

      const saved = store.saveLead({
        participantId: alice,
        postingId: posting,
        postingVersion: 'v1',
        title: 'Clinic Front Desk Coordinator',
        employer: 'Harbor Care',
        status: 'check_first',
        source: 'controlled_catalog',
        operationKey: parseOperationKey('op_save_alice_101'),
        fitSummary: 'Matches morning schedule',
      });

      expect(saved.replayed).toBe(false);
      expect(saved.record.id).toMatch(/^rec_[a-f0-9]+$/);
      expect(saved.record.revision).toBe(1);
      expect(saved.record.isSimulated).toBe(false);
      expect(saved.event.eventType).toBe('lead_saved');
      expect(saved.event.revision).toBe(1);

      // Owner-scoped reads succeed for Alice
      expect(store.getRecordById(alice, saved.record.id)?.id).toBe(saved.record.id);
      expect(store.getRecordByPosting(alice, posting)?.id).toBe(saved.record.id);
      expect(store.listRecords(alice)).toHaveLength(1);
      expect(store.listEvents(alice, saved.record.id)).toHaveLength(1);
      expect(store.getDashboardCounts(alice)).toEqual({
        total: 1,
        checkFirst: 1,
        ready: 0,
        dismissed: 0,
        filling: 0,
        needsYou: 0,
        readyForReview: 0,
        simulated: 0,
      });

      // Strict isolation for Bob (cannot read or mutate Alice's record)
      expect(store.getRecordById(bob, saved.record.id)).toBeNull();
      expect(store.getRecordByPosting(bob, posting)).toBeNull();
      expect(store.listRecords(bob)).toHaveLength(0);
      expect(store.listEvents(bob, saved.record.id)).toHaveLength(0);
      expect(store.getDashboardCounts(bob).total).toBe(0);

      expectRecordStoreError(
        () =>
          store.transitionRecord({
            participantId: bob,
            recordId: saved.record.id,
            expectedRevision: 1,
            eventType: 'lead_verified',
            toStatus: 'ready',
            operationKey: parseOperationKey('op_bob_hijack'),
          }),
        'NOT_FOUND',
      );

      // Bob CAN save the same posting independently with his own distinct record ID
      const bobSaved = store.saveLead({
        participantId: bob,
        postingId: posting,
        postingVersion: 'v1',
        title: 'Clinic Front Desk Coordinator',
        employer: 'Harbor Care',
        status: 'ready',
        source: 'controlled_catalog',
        operationKey: parseOperationKey('op_save_bob_101'),
      });
      expect(bobSaved.record.id).not.toBe(saved.record.id);

      // Alice cannot save a second record for the same posting with a different operationKey
      expectRecordStoreError(
        () =>
          store.saveLead({
            participantId: alice,
            postingId: posting,
            postingVersion: 'v2',
            title: 'Clinic Front Desk Coordinator',
            employer: 'Harbor Care',
            status: 'ready',
            source: 'controlled_catalog',
            operationKey: parseOperationKey('op_save_alice_101_dup'),
          }),
        'DUPLICATE_POSTING',
      );
    } finally {
      conn.close();
    }
  });

  it('executes full lifecycle transitions, rejects invalid transitions and stale revisions, and deduplicates receipts', () => {
    const dbPath = createTempDbPath();
    const conn = openSqliteDatabase(dbPath);
    try {
      const store = new SqliteRecordStore(conn.db);
      const alice = parseParticipantId('part_alice');

      const lead = store.saveLead({
        participantId: alice,
        postingId: parsePostingId('post_202'),
        postingVersion: 'v1',
        title: 'Operations Assistant',
        employer: 'Cascade Logistics',
        status: 'check_first',
        source: 'controlled_catalog',
        operationKey: parseOperationKey('op_1'),
      });

      const verified = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: 1,
        eventType: 'lead_verified',
        toStatus: 'ready',
        operationKey: parseOperationKey('op_2'),
      });
      expect(verified.record.status).toBe('ready');
      expect(verified.record.revision).toBe(2);

      // Cannot record a receipt before simulated completion
      expectRecordStoreError(
        () =>
          store.transitionRecord({
            participantId: alice,
            recordId: lead.record.id,
            expectedRevision: 2,
            eventType: 'receipt_recorded',
            toStatus: 'simulated',
            operationKey: parseOperationKey('op_bad_receipt'),
          }),
        'INVALID_TRANSITION',
      );

      // Stale revision rejected
      expectRecordStoreError(
        () =>
          store.transitionRecord({
            participantId: alice,
            recordId: lead.record.id,
            expectedRevision: 1,
            eventType: 'attempt_started',
            toStatus: 'filling',
            operationKey: parseOperationKey('op_stale'),
          }),
        'STALE_REVISION',
      );

      const filling = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: 2,
        eventType: 'attempt_started',
        toStatus: 'filling',
        operationKey: parseOperationKey('op_3'),
      });

      const paused = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: filling.record.revision,
        eventType: 'attempt_paused',
        toStatus: 'needs_you',
        operationKey: parseOperationKey('op_4'),
        metadata: { reason: 'missing_resume_pdf' },
      });
      expect(store.getDashboardCounts(alice).needsYou).toBe(1);

      const resumed = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: paused.record.revision,
        eventType: 'attempt_resumed',
        toStatus: 'filling',
        operationKey: parseOperationKey('op_5'),
      });

      const reviewReady = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: resumed.record.revision,
        eventType: 'review_ready',
        toStatus: 'ready_for_review',
        operationKey: parseOperationKey('op_6'),
        metadata: { matchVerified: true },
      });

      const simulated = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: reviewReady.record.revision,
        eventType: 'simulation_completed',
        toStatus: 'simulated',
        operationKey: parseOperationKey('op_7'),
      });
      expect(simulated.record.status).toBe('simulated');
      expect(simulated.record.isSimulated).toBe(true);
      expect(simulated.record.revision).toBe(7);

      const receipt = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: simulated.record.revision,
        eventType: 'receipt_recorded',
        toStatus: 'simulated',
        operationKey: parseOperationKey('op_8'),
        dedupeKey: 'receipt:application_received',
        metadata: { receiptKind: 'application_received' },
      });
      expect(receipt.record.status).toBe('simulated');
      expect(receipt.record.isSimulated).toBe(true);
      expect(receipt.record.revision).toBe(8);

      // Duplicate receipt with same dedupeKey and different operationKey fails cleanly
      expectRecordStoreError(
        () =>
          store.transitionRecord({
            participantId: alice,
            recordId: lead.record.id,
            expectedRevision: receipt.record.revision,
            eventType: 'receipt_recorded',
            toStatus: 'simulated',
            operationKey: parseOperationKey('op_9'),
            dedupeKey: 'receipt:application_received',
            metadata: { receiptKind: 'application_received' },
          }),
        'DUPLICATE_EVENT_DEDUPE_KEY',
      );

      expect(store.listEvents(alice, lead.record.id)).toHaveLength(8);
    } finally {
      conn.close();
    }
  });

  it('replays identical operations across server restarts without extra events and rejects conflicting payloads', () => {
    const dbPath = createTempDbPath();
    const alice = parseParticipantId('part_alice');

    const savePayload = {
      participantId: alice,
      postingId: parsePostingId('post_303'),
      postingVersion: 'v1',
      title: 'Patient Scheduler',
      employer: 'Meadow Clinic',
      status: 'check_first' as const,
      source: 'controlled_catalog',
      operationKey: parseOperationKey('op_restart_save'),
      lastCheckedAt: '2026-12-22T20:10:00.000Z',
    };

    let originalRecordId: string;
    let originalTransitionEventId: string;

    // First process lifecycle
    const conn1 = openSqliteDatabase(dbPath);
    try {
      const store1 = new SqliteRecordStore(conn1.db);
      const saved = store1.saveLead(savePayload);
      originalRecordId = saved.record.id;

      const transitioned = store1.transitionRecord({
        participantId: alice,
        recordId: saved.record.id,
        expectedRevision: 1,
        eventType: 'lead_verified',
        toStatus: 'ready',
        operationKey: parseOperationKey('op_restart_verify'),
        occurredAt: '2026-12-22T20:11:00.000Z',
      });
      originalTransitionEventId = transitioned.event.id;
    } finally {
      conn1.close();
    }

    // Simulated restart: brand-new DB connection and store instance
    const conn2 = openSqliteDatabase(dbPath);
    try {
      const store2 = new SqliteRecordStore(conn2.db);

      const replayedSave = store2.saveLead(savePayload);
      expect(replayedSave.replayed).toBe(true);
      expect(replayedSave.record.id).toBe(originalRecordId);
      expect(replayedSave.record.revision).toBe(1);

      const replayedTransition = store2.transitionRecord({
        participantId: alice,
        recordId: replayedSave.record.id,
        expectedRevision: 1,
        eventType: 'lead_verified',
        toStatus: 'ready',
        operationKey: parseOperationKey('op_restart_verify'),
        occurredAt: '2026-12-22T20:11:00.000Z',
      });
      expect(replayedTransition.replayed).toBe(true);
      expect(replayedTransition.record.revision).toBe(2);
      expect(replayedTransition.event.id).toBe(originalTransitionEventId);

      // Conflicting payload with same operationKey fails with IDEMPOTENCY_CONFLICT
      expectRecordStoreError(
        () =>
          store2.transitionRecord({
            participantId: alice,
            recordId: replayedSave.record.id,
            expectedRevision: 1,
            eventType: 'lead_dismissed',
            toStatus: 'dismissed',
            operationKey: parseOperationKey('op_restart_verify'),
            occurredAt: '2026-12-22T20:11:00.000Z',
          }),
        'IDEMPOTENCY_CONFLICT',
      );

      // Still exactly 2 events and revision 2
      expect(store2.getRecordById(alice, replayedSave.record.id)?.revision).toBe(2);
      expect(store2.listEvents(alice, replayedSave.record.id)).toHaveLength(2);
    } finally {
      conn2.close();
    }
  });

  it('races two independent connections on the same record and preserves one revision and one event', () => {
    const dbPath = createTempDbPath();
    const alice = parseParticipantId('part_alice');

    const connA = openSqliteDatabase(dbPath);
    const connB = openSqliteDatabase(dbPath);
    try {
      const storeA = new SqliteRecordStore(connA.db);
      const storeB = new SqliteRecordStore(connB.db);

      const created = storeA.saveLead({
        participantId: alice,
        postingId: parsePostingId('post_race'),
        postingVersion: 'v1',
        title: 'Office Coordinator',
        employer: 'Summit Works',
        status: 'check_first',
        source: 'controlled_catalog',
        operationKey: parseOperationKey('op_race_create'),
      });

      const write1: TransitionRecordInput = {
        participantId: alice,
        recordId: created.record.id,
        expectedRevision: 1,
        eventType: 'lead_verified',
        toStatus: 'ready',
        operationKey: parseOperationKey('op_race_a'),
      };
      const write2: TransitionRecordInput = {
        participantId: alice,
        recordId: created.record.id,
        expectedRevision: 1,
        eventType: 'lead_dismissed',
        toStatus: 'dismissed',
        operationKey: parseOperationKey('op_race_b'),
      };

      const outcomes = [
        () => storeA.transitionRecord(write1),
        () => storeB.transitionRecord(write2),
      ].map((fn) => {
        try {
          return { ok: true as const, value: fn() };
        } catch (err) {
          return { ok: false as const, error: err };
        }
      });

      const successes = outcomes.filter((o) => o.ok);
      const failures = outcomes.filter((o) => !o.ok);

      expect(successes).toHaveLength(1);
      expect(failures).toHaveLength(1);
      const failureError = failures[0]?.error;
      expect(failureError).toBeInstanceOf(RecordStoreError);
      if (failureError instanceof RecordStoreError) {
        expect(failureError.code).toBe('STALE_REVISION');
      }

      const finalRecord = storeA.getRecordById(alice, created.record.id);
      expect(finalRecord?.revision).toBe(2);
      expect(storeA.listEvents(alice, created.record.id)).toHaveLength(2);
    } finally {
      connA.close();
      connB.close();
    }
  });

  it('races two concurrent worker threads on the same SQLite file for competing, identical, and conflicting writes', async () => {
    const dbPath = createTempDbPath();
    const alice = parseParticipantId('part_alice');

    const conn = openSqliteDatabase(dbPath);
    const store = new SqliteRecordStore(conn.db);
    const record1 = store.saveLead({
      participantId: alice,
      postingId: parsePostingId('post_thread_compete'),
      postingVersion: 'v1',
      title: 'Care Navigator',
      employer: 'Puget Health',
      status: 'check_first',
      source: 'controlled_catalog',
      operationKey: parseOperationKey('op_thread_create_1'),
    });
    const record2 = store.saveLead({
      participantId: alice,
      postingId: parsePostingId('post_thread_replay'),
      postingVersion: 'v1',
      title: 'Intake Specialist',
      employer: 'Puget Health',
      status: 'check_first',
      source: 'controlled_catalog',
      operationKey: parseOperationKey('op_thread_create_2'),
    });
    const record3 = store.saveLead({
      participantId: alice,
      postingId: parsePostingId('post_thread_conflict'),
      postingVersion: 'v1',
      title: 'Billing Coordinator',
      employer: 'Puget Health',
      status: 'check_first',
      source: 'controlled_catalog',
      operationKey: parseOperationKey('op_thread_create_3'),
    });

    interface WorkerOutcome {
      readonly ok: boolean;
      readonly revision?: number;
      readonly status?: string;
      readonly eventId?: string;
      readonly replayed?: boolean;
      readonly code?: string;
      readonly message?: string;
    }

    async function runConcurrentPair(
      first: {
        recordId: string;
        eventType: TransitionEventType;
        toStatus: RecordStatus;
        operationKey: string;
      },
      second: {
        recordId: string;
        eventType: TransitionEventType;
        toStatus: RecordStatus;
        operationKey: string;
      },
    ): Promise<[WorkerOutcome, WorkerOutcome]> {
      const barrier = new SharedArrayBuffer(8);
      const view = new Int32Array(barrier);
      const workerUrl = new URL('./concurrent-race.worker.ts', import.meta.url);

      const spawn = (spec: typeof first): Promise<WorkerOutcome> =>
        new Promise((resolve, reject) => {
          const worker = new Worker(workerUrl, {
            execArgv: ['--import', 'tsx'],
            workerData: {
              dbPath,
              barrier,
              participantId: alice,
              recordId: spec.recordId,
              expectedRevision: 1,
              eventType: spec.eventType,
              toStatus: spec.toStatus,
              operationKey: spec.operationKey,
            },
          });
          worker.once('message', (msg: WorkerOutcome) => {
            resolve(msg);
          });
          worker.once('error', reject);
          worker.once('exit', (code) => {
            if (code !== 0) {
              reject(new Error(`Worker exited with code ${String(code)}`));
            }
          });
        });

      const p1 = spawn(first);
      const p2 = spawn(second);

      // Wait until both workers reach the barrier, then release simultaneously
      const deadline = Date.now() + 5000;
      while (Atomics.load(view, 0) < 2) {
        if (Date.now() > deadline) {
          throw new Error('Timed out waiting for concurrent workers');
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      Atomics.store(view, 1, 1);
      Atomics.notify(view, 1, 2);

      return Promise.all([p1, p2]);
    }

    try {
      // 1. Competing writes with different operationKeys -> 1 succeeds, 1 STALE_REVISION
      const compete = await runConcurrentPair(
        {
          recordId: record1.record.id,
          eventType: 'lead_verified',
          toStatus: 'ready',
          operationKey: 'op_compete_a',
        },
        {
          recordId: record1.record.id,
          eventType: 'lead_dismissed',
          toStatus: 'dismissed',
          operationKey: 'op_compete_b',
        },
      );
      expect(compete.filter((r) => r.ok)).toHaveLength(1);
      expect(compete.filter((r) => !r.ok).map((r) => r.code)).toEqual(['STALE_REVISION']);
      expect(store.getRecordById(alice, record1.record.id)?.revision).toBe(2);
      expect(store.listEvents(alice, record1.record.id)).toHaveLength(2);

      // 2. Identical concurrent retries with same operationKey -> both succeed, 1 event & 1 revision bump
      const replay = await runConcurrentPair(
        {
          recordId: record2.record.id,
          eventType: 'lead_verified',
          toStatus: 'ready',
          operationKey: 'op_same_retry',
        },
        {
          recordId: record2.record.id,
          eventType: 'lead_verified',
          toStatus: 'ready',
          operationKey: 'op_same_retry',
        },
      );
      expect(replay.every((r) => r.ok)).toBe(true);
      expect(replay[0].eventId).toBe(replay[1].eventId);
      expect(replay[0].revision).toBe(2);
      expect(replay[1].revision).toBe(2);
      expect(replay.filter((r) => r.replayed)).toHaveLength(1);
      expect(store.getRecordById(alice, record2.record.id)?.revision).toBe(2);
      expect(store.listEvents(alice, record2.record.id)).toHaveLength(2);

      // 3. Conflicting concurrent writes with same operationKey -> 1 succeeds, 1 IDEMPOTENCY_CONFLICT
      const conflict = await runConcurrentPair(
        {
          recordId: record3.record.id,
          eventType: 'lead_verified',
          toStatus: 'ready',
          operationKey: 'op_same_conflict',
        },
        {
          recordId: record3.record.id,
          eventType: 'lead_dismissed',
          toStatus: 'dismissed',
          operationKey: 'op_same_conflict',
        },
      );
      expect(conflict.filter((r) => r.ok)).toHaveLength(1);
      expect(conflict.filter((r) => !r.ok).map((r) => r.code)).toEqual(['IDEMPOTENCY_CONFLICT']);
      expect(store.getRecordById(alice, record3.record.id)?.revision).toBe(2);
      expect(store.listEvents(alice, record3.record.id)).toHaveLength(2);
    } finally {
      conn.close();
    }
  });

  it('rejects posting-fact overrides on non-check events and requires fresh verification after restore', () => {
    const dbPath = createTempDbPath();
    const conn = openSqliteDatabase(dbPath);
    try {
      const store = new SqliteRecordStore(conn.db);
      const alice = parseParticipantId('part_alice');

      const lead = store.saveLead({
        participantId: alice,
        postingId: parsePostingId('post_overrides'),
        postingVersion: 'v1',
        title: 'Patient Coordinator',
        employer: 'Sound Clinic',
        status: 'check_first',
        source: 'controlled_catalog',
        operationKey: parseOperationKey('op_ov_1'),
        fitSummary: 'Initial summary',
        lastCheckedAt: '2026-12-22T18:00:00.000Z',
      });

      // Allowed: lead_verified updates checked posting facts
      const verified = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: 1,
        eventType: 'lead_verified',
        toStatus: 'ready',
        operationKey: parseOperationKey('op_ov_2'),
        postingVersion: 'v2',
        title: 'Patient Coordinator (Verified)',
        employer: 'Sound Clinic NW',
        fitSummary: 'Confirmed daytime shift',
        lastCheckedAt: '2026-12-22T18:05:00.000Z',
      });
      expect(verified.record.postingVersion).toBe('v2');
      expect(verified.record.title).toBe('Patient Coordinator (Verified)');
      expect(verified.record.employer).toBe('Sound Clinic NW');
      expect(verified.record.fitSummary).toBe('Confirmed daytime shift');
      expect(verified.record.lastCheckedAt).toBe('2026-12-22T18:05:00.000Z');

      // Allowed: lead_rechecked updates checked posting facts
      const rechecked = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: 2,
        eventType: 'lead_rechecked',
        toStatus: 'ready',
        operationKey: parseOperationKey('op_ov_3'),
        postingVersion: 'v3',
        fitSummary: null,
        lastCheckedAt: '2026-12-22T18:10:00.000Z',
      });
      expect(rechecked.record.postingVersion).toBe('v3');
      expect(rechecked.record.fitSummary).toBeNull();
      expect(rechecked.record.lastCheckedAt).toBe('2026-12-22T18:10:00.000Z');

      // Disallowed: attempt_started with any posting-fact override leaves state/revision/events unchanged
      expectRecordStoreError(
        () =>
          store.transitionRecord({
            participantId: alice,
            recordId: lead.record.id,
            expectedRevision: 3,
            eventType: 'attempt_started',
            toStatus: 'filling',
            operationKey: parseOperationKey('op_ov_bad_start'),
            title: 'Tampered Title',
          }),
        'VALIDATION_ERROR',
      );
      expect(store.getRecordById(alice, lead.record.id)?.revision).toBe(3);
      expect(store.listEvents(alice, lead.record.id)).toHaveLength(3);

      // Dismiss and verify lead_restored cannot jump straight to ready or mutate posting facts
      const dismissed = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: 3,
        eventType: 'lead_dismissed',
        toStatus: 'dismissed',
        operationKey: parseOperationKey('op_ov_4'),
      });

      expectRecordStoreError(
        () =>
          store.transitionRecord({
            participantId: alice,
            recordId: lead.record.id,
            expectedRevision: dismissed.record.revision,
            eventType: 'lead_restored',
            toStatus: 'ready',
            operationKey: parseOperationKey('op_ov_bad_restore_ready'),
          }),
        'INVALID_TRANSITION',
      );

      expectRecordStoreError(
        () =>
          store.transitionRecord({
            participantId: alice,
            recordId: lead.record.id,
            expectedRevision: dismissed.record.revision,
            eventType: 'lead_restored',
            toStatus: 'check_first',
            operationKey: parseOperationKey('op_ov_bad_restore_override'),
            lastCheckedAt: '2026-12-22T18:20:00.000Z',
          }),
        'VALIDATION_ERROR',
      );

      // Clean restore to check_first, then fresh lead_verified into ready
      const restored = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: dismissed.record.revision,
        eventType: 'lead_restored',
        toStatus: 'check_first',
        operationKey: parseOperationKey('op_ov_5'),
      });
      const freshlyVerified = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: restored.record.revision,
        eventType: 'lead_verified',
        toStatus: 'ready',
        operationKey: parseOperationKey('op_ov_6'),
        lastCheckedAt: '2026-12-22T18:25:00.000Z',
      });

      // Advance to ready_for_review and verify simulation_completed rejects overrides
      const filling = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: freshlyVerified.record.revision,
        eventType: 'attempt_started',
        toStatus: 'filling',
        operationKey: parseOperationKey('op_ov_7'),
      });
      const reviewReady = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: filling.record.revision,
        eventType: 'review_ready',
        toStatus: 'ready_for_review',
        operationKey: parseOperationKey('op_ov_8'),
      });

      expectRecordStoreError(
        () =>
          store.transitionRecord({
            participantId: alice,
            recordId: lead.record.id,
            expectedRevision: reviewReady.record.revision,
            eventType: 'simulation_completed',
            toStatus: 'simulated',
            operationKey: parseOperationKey('op_ov_bad_sim'),
            employer: 'Spoofed Employer',
          }),
        'VALIDATION_ERROR',
      );
      expect(store.getRecordById(alice, lead.record.id)?.revision).toBe(reviewReady.record.revision);
      expect(store.listEvents(alice, lead.record.id)).toHaveLength(reviewReady.record.revision);

      const simulated = store.transitionRecord({
        participantId: alice,
        recordId: lead.record.id,
        expectedRevision: reviewReady.record.revision,
        eventType: 'simulation_completed',
        toStatus: 'simulated',
        operationKey: parseOperationKey('op_ov_9'),
      });

      // Verify receipt_recorded rejects every posting-fact override and leaves state untouched
      expectRecordStoreError(
        () =>
          store.transitionRecord({
            participantId: alice,
            recordId: lead.record.id,
            expectedRevision: simulated.record.revision,
            eventType: 'receipt_recorded',
            toStatus: 'simulated',
            operationKey: parseOperationKey('op_ov_bad_receipt'),
            postingVersion: 'v999',
            lastCheckedAt: '2026-12-22T19:00:00.000Z',
          }),
        'VALIDATION_ERROR',
      );
      const afterBadReceipt = store.getRecordById(alice, lead.record.id);
      expect(afterBadReceipt?.revision).toBe(simulated.record.revision);
      expect(afterBadReceipt?.postingVersion).toBe('v3');
      expect(afterBadReceipt?.lastCheckedAt).toBe('2026-12-22T18:25:00.000Z');
      expect(store.listEvents(alice, lead.record.id)).toHaveLength(simulated.record.revision);
    } finally {
      conn.close();
    }
  });

  it('normalizes mixed-precision/offset ISO timestamps, sorts chronologically, replays equivalent encodings, and preserves omitted vs null', () => {
    const dbPath = createTempDbPath();
    const conn = openSqliteDatabase(dbPath);
    try {
      const store = new SqliteRecordStore(conn.db);
      const alice = parseParticipantId('part_alice');

      // Save with timezone offset and no fractional seconds
      const saved = store.saveLead({
        participantId: alice,
        postingId: parsePostingId('post_ts'),
        postingVersion: 'v1',
        title: 'Clinic Scheduler',
        employer: 'Rainier Medical',
        status: 'check_first',
        source: 'controlled_catalog',
        operationKey: parseOperationKey('op_ts_save'),
        fitSummary: '__omitted__',
        lastCheckedAt: '2026-12-22T12:00:00-08:00',
        metadata: { zKey: 1, AKey: 2, _key: 3 },
      });
      expect(saved.record.lastCheckedAt).toBe('2026-12-22T20:00:00.000Z');
      expect(saved.record.fitSummary).toBe('__omitted__');

      // Equivalent timestamp encoding and different key order replay cleanly
      const replayedSave = store.saveLead({
        participantId: alice,
        postingId: parsePostingId('post_ts'),
        postingVersion: 'v1',
        title: 'Clinic Scheduler',
        employer: 'Rainier Medical',
        status: 'check_first',
        source: 'controlled_catalog',
        operationKey: parseOperationKey('op_ts_save'),
        fitSummary: '__omitted__',
        lastCheckedAt: '2026-12-22T20:00:00Z',
        metadata: { _key: 3, zKey: 1, AKey: 2 },
      });
      expect(replayedSave.replayed).toBe(true);
      expect(replayedSave.record.id).toBe(saved.record.id);

      // Switching fitSummary from '__omitted__' to omitted (undefined) or null conflicts
      expectRecordStoreError(
        () =>
          store.saveLead({
            participantId: alice,
            postingId: parsePostingId('post_ts'),
            postingVersion: 'v1',
            title: 'Clinic Scheduler',
            employer: 'Rainier Medical',
            status: 'check_first',
            source: 'controlled_catalog',
            operationKey: parseOperationKey('op_ts_save'),
            lastCheckedAt: '2026-12-22T20:00:00.000Z',
            metadata: { zKey: 1, AKey: 2, _key: 3 },
          }),
        'IDEMPOTENCY_CONFLICT',
      );

      // Record transitions with mixed precision & timezone offsets
      const t1 = store.transitionRecord({
        participantId: alice,
        recordId: saved.record.id,
        expectedRevision: 1,
        eventType: 'lead_rechecked',
        toStatus: 'check_first',
        operationKey: parseOperationKey('op_ts_1'),
        occurredAt: '2026-12-22T20:00:00Z',
        lastCheckedAt: '2026-12-22T20:00:00Z',
      });
      expect(t1.event.occurredAt).toBe('2026-12-22T20:00:00.000Z');

      // Omitted fitSummary vs explicit fitSummary: null must NOT collide on replay
      expectRecordStoreError(
        () =>
          store.transitionRecord({
            participantId: alice,
            recordId: saved.record.id,
            expectedRevision: 1,
            eventType: 'lead_rechecked',
            toStatus: 'check_first',
            operationKey: parseOperationKey('op_ts_1'),
            fitSummary: null,
            occurredAt: '2026-12-22T20:00:00.000Z',
            lastCheckedAt: '2026-12-22T20:00:00.000Z',
          }),
        'IDEMPOTENCY_CONFLICT',
      );

      // Equivalent timestamp encoding with different precision replays cleanly
      const t1Replay = store.transitionRecord({
        participantId: alice,
        recordId: saved.record.id,
        expectedRevision: 1,
        eventType: 'lead_rechecked',
        toStatus: 'check_first',
        operationKey: parseOperationKey('op_ts_1'),
        occurredAt: '2026-12-22T12:00:00.000-08:00',
        lastCheckedAt: '2026-12-22T20:00:00.000Z',
      });
      expect(t1Replay.replayed).toBe(true);
      expect(t1Replay.event.id).toBe(t1.event.id);

      // Mixed precision timestamps that would sort wrongly as raw text ('.5Z' vs '.050Z' vs 'Z' vs '-08:00')
      const t2 = store.transitionRecord({
        participantId: alice,
        recordId: saved.record.id,
        expectedRevision: 2,
        eventType: 'lead_rechecked',
        toStatus: 'check_first',
        operationKey: parseOperationKey('op_ts_2'),
        occurredAt: '2026-12-22T20:00:00.050Z',
      });
      const t3 = store.transitionRecord({
        participantId: alice,
        recordId: saved.record.id,
        expectedRevision: 3,
        eventType: 'lead_rechecked',
        toStatus: 'check_first',
        operationKey: parseOperationKey('op_ts_3'),
        occurredAt: '2026-12-22T12:00:00.25-08:00',
      });
      const t4 = store.transitionRecord({
        participantId: alice,
        recordId: saved.record.id,
        expectedRevision: 4,
        eventType: 'lead_verified',
        toStatus: 'ready',
        operationKey: parseOperationKey('op_ts_4'),
        occurredAt: '2026-12-22T20:00:00.5Z',
      });

      expect(t2.event.occurredAt).toBe('2026-12-22T20:00:00.050Z');
      expect(t3.event.occurredAt).toBe('2026-12-22T20:00:00.250Z');
      expect(t4.event.occurredAt).toBe('2026-12-22T20:00:00.500Z');

      const recent = store
        .listRecentEvents(alice, 10)
        .filter((evt) => evt.eventType !== 'lead_saved');
      expect(recent.map((evt) => evt.occurredAt)).toEqual([
        '2026-12-22T20:00:00.500Z',
        '2026-12-22T20:00:00.250Z',
        '2026-12-22T20:00:00.050Z',
        '2026-12-22T20:00:00.000Z',
      ]);

      // Timezone offsets that push normalized UTC year outside 4-digit range (0000..9999)
      // must fail with VALIDATION_ERROR and leave records/events untouched.
      const revisionBeforeOverflow = store.getRecordById(alice, saved.record.id)?.revision;
      const eventCountBeforeOverflow = store.listEvents(alice, saved.record.id).length;

      expectRecordStoreError(
        () =>
          store.saveLead({
            participantId: alice,
            postingId: parsePostingId('post_ts_upper_bound'),
            postingVersion: 'v1',
            title: 'Upper Bound Role',
            employer: 'Boundary Corp',
            status: 'check_first',
            source: 'controlled_catalog',
            operationKey: parseOperationKey('op_ts_upper_bound'),
            lastCheckedAt: '9999-12-31T23:30:00-08:00',
          }),
        'VALIDATION_ERROR',
      );
      expect(store.getRecordByPosting(alice, parsePostingId('post_ts_upper_bound'))).toBeNull();

      expectRecordStoreError(
        () =>
          store.saveLead({
            participantId: alice,
            postingId: parsePostingId('post_ts_lower_bound'),
            postingVersion: 'v1',
            title: 'Lower Bound Role',
            employer: 'Boundary Corp',
            status: 'check_first',
            source: 'controlled_catalog',
            operationKey: parseOperationKey('op_ts_lower_bound'),
            lastCheckedAt: '0000-01-01T00:00:00+08:00',
          }),
        'VALIDATION_ERROR',
      );
      expect(store.getRecordByPosting(alice, parsePostingId('post_ts_lower_bound'))).toBeNull();

      expectRecordStoreError(
        () =>
          store.transitionRecord({
            participantId: alice,
            recordId: saved.record.id,
            expectedRevision: revisionBeforeOverflow ?? 1,
            eventType: 'lead_rechecked',
            toStatus: 'ready',
            operationKey: parseOperationKey('op_ts_tr_upper'),
            occurredAt: '9999-12-31T23:30:00-08:00',
          }),
        'VALIDATION_ERROR',
      );

      expectRecordStoreError(
        () =>
          store.transitionRecord({
            participantId: alice,
            recordId: saved.record.id,
            expectedRevision: revisionBeforeOverflow ?? 1,
            eventType: 'lead_rechecked',
            toStatus: 'ready',
            operationKey: parseOperationKey('op_ts_tr_lower'),
            occurredAt: '0000-01-01T00:00:00+08:00',
          }),
        'VALIDATION_ERROR',
      );

      expect(store.getRecordById(alice, saved.record.id)?.revision).toBe(revisionBeforeOverflow);
      expect(store.listEvents(alice, saved.record.id)).toHaveLength(eventCountBeforeOverflow);
    } finally {
      conn.close();
    }
  });
});
