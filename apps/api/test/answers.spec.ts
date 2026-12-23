import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  authSessionResponseSchema,
  createInvitationResponseSchema,
  parseAnswerOperationStatusResponse,
  parseAuthenticatedParticipant,
  parseDashboardOverviewResponse,
  parseListSavedAnswersResponse,
  parseOperationKey,
  parseParticipantId,
  parsePostingId,
  parseResolveNeedsYouResponse,
  startGoogleSignInResponseSchema,
  type AnswerErrorCode,
  type AnswerMeaningKey,
  type ParticipantId,
  type RecordId,
} from '@tapjob/shared';
import Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AnswerMcpHandlers,
  AnswerStoreError,
  AnswersService,
  RecordsReviewInvalidator,
  ScopedAnswersConsumer,
  SqliteAnswerStore,
  type AnswerInvalidationEvent,
  type InMemoryAnswerInvalidationListener,
} from '../src/answers/index.js';
import { createApp } from '../src/app.js';
import {
  DATABASE_CONNECTION,
  openSqliteDatabase,
  runSqliteMigrations,
  type DatabaseConnection,
} from '../src/database/index.js';
import { RecordsService, SqliteRecordStore, type RecordsPublicInterface } from '../src/records/index.js';

function expectAnswerError(fn: () => unknown, expectedCode: AnswerErrorCode): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AnswerStoreError);
    if (error instanceof AnswerStoreError) {
      expect(error.code).toBe(expectedCode);
      return;
    }
  }
  throw new Error(`Expected AnswerStoreError(${expectedCode}), but call succeeded`);
}

function seedRecordInStatus(
  recordStore: SqliteRecordStore,
  participantId: ParticipantId,
  postingSuffix: string,
  targetStatus: 'needs_you' | 'ready_for_review' | 'simulated',
  usedAnswerMeanings: readonly AnswerMeaningKey[],
): RecordId {
  const lead = recordStore.saveLead({
    participantId,
    postingId: parsePostingId(`post_${postingSuffix}`),
    postingVersion: 'v1',
    title: `Role ${postingSuffix}`,
    employer: `Employer ${postingSuffix}`,
    status: 'ready',
    source: 'controlled_catalog',
    operationKey: parseOperationKey(`op_lead_${postingSuffix}`),
  });
  const filling = recordStore.transitionRecord({
    participantId,
    recordId: lead.record.id,
    expectedRevision: lead.record.revision,
    eventType: 'attempt_started',
    toStatus: 'filling',
    operationKey: parseOperationKey(`op_fill_${postingSuffix}`),
  });
  if (targetStatus === 'needs_you') {
    recordStore.transitionRecord({
      participantId,
      recordId: lead.record.id,
      expectedRevision: filling.record.revision,
      eventType: 'attempt_paused',
      toStatus: 'needs_you',
      operationKey: parseOperationKey(`op_pause_${postingSuffix}`),
    });
    return lead.record.id;
  }

  const review = recordStore.transitionRecord({
    participantId,
    recordId: lead.record.id,
    expectedRevision: filling.record.revision,
    eventType: 'review_ready',
    toStatus: 'ready_for_review',
    operationKey: parseOperationKey(`op_rev_${postingSuffix}`),
    metadata: {
      usedAnswerMeanings: [...usedAnswerMeanings],
    },
  });
  if (targetStatus === 'simulated') {
    recordStore.transitionRecord({
      participantId,
      recordId: lead.record.id,
      expectedRevision: review.record.revision,
      eventType: 'simulation_completed',
      toStatus: 'simulated',
      operationKey: parseOperationKey(`op_sim_${postingSuffix}`),
    });
  }
  return lead.record.id;
}

function fileContainsUtf8(path: string, needle: string): boolean {
  if (!existsSync(path)) {
    return false;
  }
  return readFileSync(path).includes(Buffer.from(needle, 'utf8'));
}

async function signInWithFakeGoogle(
  agent: ReturnType<typeof request.agent>,
  baseUrl: string,
  options: {
    googleSub: string;
    email: string;
    displayName: string;
    inviteToken?: string;
  },
): Promise<{ csrfToken: string; participantId: ParticipantId }> {
  const origin = new URL(baseUrl).origin;
  const startRes = await agent
    .post('/api/auth/google/start')
    .set('Origin', origin)
    .set('X-Tapjob-Requested-With', 'fetch')
    .send(options.inviteToken !== undefined ? { inviteToken: options.inviteToken } : {})
    .expect(200);

  const { authorizationUrl } = startGoogleSignInResponseSchema.parse(startRes.body);
  const parsedAuthUrl = new URL(authorizationUrl, baseUrl);
  const state = parsedAuthUrl.searchParams.get('state');
  expect(state).toBeTruthy();

  const completeRes = await agent
    .post('/api/auth/fake-google/complete')
    .set('Origin', origin)
    .set('X-Tapjob-Requested-With', 'fetch')
    .send({
      state: state ?? '',
      action: 'approve',
      googleSub: options.googleSub,
      email: options.email,
      displayName: options.displayName,
    })
    .expect(200);

  const callbackUrl = (completeRes.body as { callbackUrl: string }).callbackUrl;
  expect(callbackUrl).toBeTruthy();
  const callbackPath = new URL(callbackUrl, baseUrl);
  await agent.get(`${callbackPath.pathname}${callbackPath.search}`).redirects(0).expect(303);

  const sessionRes = await agent.get('/api/auth/session').expect(200);
  const parsedSession = authSessionResponseSchema.parse(sessionRes.body);
  if (!parsedSession.authenticated) {
    throw new Error('Expected authenticated session after fake-Google sign-in');
  }
  return {
    csrfToken: parsedSession.csrfToken,
    participantId: parsedSession.participant.participantId,
  };
}

describe('Saved Answers storage, atomicity, disk hygiene, verified-session auth, and consumer contracts', () => {
  const tempDirs: string[] = [];
  let app: NestExpressApplication | undefined;

  function createTempDbPath(prefix = 'tapjob-answers-'): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return join(dir, 'answers.sqlite');
  }

  afterEach(async () => {
    if (app !== undefined) {
      await app.close();
      app = undefined;
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('applies final migration 5 on top of a populated v4 database (records + identity + profile), enables secure_delete, and rolls back cleanly on failure', () => {
    const dbPath = createTempDbPath('tapjob-mig5-');
    const rawDb = new Database(dbPath);
    try {
      expect(runSqliteMigrations(rawDb, { targetVersion: 4 })).toBe(4);

      const now = '2026-12-22T20:00:00.000Z';
      rawDb
        .prepare(
          `INSERT INTO application_records (
            id, participant_id, posting_id, posting_version, title, employer,
            status, revision, is_simulated, fit_summary, source,
            last_checked_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'rec_v4_pop',
          'part_v4_renee',
          'post_v4_1',
          'v1',
          'Warehouse Associate',
          'Kettle River Beverage',
          'needs_you',
          3,
          0,
          'Good fit',
          'controlled_catalog',
          now,
          now,
          now,
        );

      rawDb
        .prepare(
          `INSERT INTO accounts (
            participant_id, auth_provider, google_sub, email, display_name,
            role, status, invited_by_participant_id, created_at, updated_at, last_sign_in_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL)`,
        )
        .run(
          'part_v4_renee',
          'fake',
          'sub_v4_renee',
          'renee.v4@example.com',
          'Renee Calloway',
          'participant',
          'active',
          now,
          now,
        );

      rawDb
        .prepare(
          `INSERT INTO participant_profiles (
            participant_id, first_name, experience_summary, desired_roles,
            location, workplace_modes_json, relocation, must_haves_json,
            current_step, completed_steps_json, setup_completed_at,
            revision, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'part_v4_renee',
          'Renee',
          'Receiving and stocking',
          'Warehouse associate',
          'Spokane, WA',
          '["in_person"]',
          'no',
          '["No overnight shifts"]',
          'done',
          '["name","resume","experience","roles","location","musts"]',
          now,
          2,
          now,
          now,
        );

      rawDb
        .prepare(
          `INSERT INTO participant_resume_metadata (
            id, participant_id, file_name, content_type, byte_size, sha256, uploaded_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          'res_v4_1',
          'part_v4_renee',
          'Renee-Resume.pdf',
          'application/pdf',
          9,
          'a'.repeat(64),
          now,
        );

      rawDb
        .prepare(
          `INSERT INTO participant_resume_blobs (resume_id, participant_id, pdf_bytes)
           VALUES (?, ?, ?)`,
        )
        .run('res_v4_1', 'part_v4_renee', Buffer.from('%PDF-1.4\n', 'utf8'));

      expect(() =>
        runSqliteMigrations(rawDb, {
          targetVersion: 5,
          afterMigrationStep: (version) => {
            if (version === 5) {
              throw new Error('Injected migration 5 failure');
            }
          },
        }),
      ).toThrow('Injected migration 5 failure');

      const tableAfterRollback = rawDb
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'saved_answers'`)
        .get();
      expect(tableAfterRollback).toBeUndefined();
      expect(
        (rawDb.prepare(`SELECT MAX(version) AS v FROM schema_migrations`).get() as { v: number }).v,
      ).toBe(4);

      expect(runSqliteMigrations(rawDb, { targetVersion: 5 })).toBe(5);
      const tableAfterUpgrade = rawDb
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'saved_answers'`)
        .get();
      expect(tableAfterUpgrade).toBeDefined();

      // All populated v1-v4 rows survive intact after upgrade to v5
      expect(
        rawDb
          .prepare(`SELECT first_name, revision FROM participant_profiles WHERE participant_id = ?`)
          .get('part_v4_renee'),
      ).toEqual({ first_name: 'Renee', revision: 2 });
      expect(
        rawDb
          .prepare(`SELECT file_name FROM participant_resume_metadata WHERE id = ?`)
          .get('res_v4_1'),
      ).toEqual({ file_name: 'Renee-Resume.pdf' });
      expect(
        rawDb
          .prepare(`SELECT email FROM accounts WHERE participant_id = ?`)
          .get('part_v4_renee'),
      ).toEqual({ email: 'renee.v4@example.com' });
      expect(
        rawDb.prepare(`SELECT employer FROM application_records WHERE id = ?`).get('rec_v4_pop'),
      ).toEqual({ employer: 'Kettle River Beverage' });
    } finally {
      rawDb.close();
    }

    const conn = openSqliteDatabase(dbPath);
    try {
      expect(conn.getSchemaVersion()).toBeGreaterThanOrEqual(5);
      expect(conn.db.pragma('secure_delete', { simple: true })).toBe(1);
    } finally {
      conn.close();
    }
  });

  it('scrubs deleted values from live SQLite and WAL files and keeps opt-outs (matched or unmatched) off disk', () => {
    const dbPath = createTempDbPath('tapjob-disk-hygiene-');
    const conn = openSqliteDatabase(dbPath);
    try {
      const store = new SqliteAnswerStore(conn.db, conn.path);
      const service = new AnswersService(store);
      const renee = parseParticipantId('part_renee');

      const optOutMatched = 'Sentinel-OptOut-Matched-77410099';
      const optOutRes1 = service.submitAnswer(renee, {
        question: 'Can you lift 50 pounds repeatedly?',
        value: optOutMatched,
        save: false,
        operationKey: parseOperationKey('op_optout_1'),
      });
      expect(optOutRes1).toMatchObject({
        outcome: 'accepted_once',
        persisted: false,
        meaningKey: 'lifting_50_lbs',
        value: optOutMatched,
      });

      const optOutUnmatched = 'Sentinel-OptOut-Unmatched-88521100';
      const optOutRes2 = service.submitAnswer(renee, {
        question: 'Are you comfortable operating a pallet jack?',
        value: optOutUnmatched,
        save: false,
        operationKey: parseOperationKey('op_optout_2'),
      });
      expect(optOutRes2).toMatchObject({
        outcome: 'accepted_once',
        persisted: false,
        meaningKey: null,
        canonicalQuestion: null,
        value: optOutUnmatched,
      });

      expectAnswerError(
        () =>
          service.submitAnswer(renee, {
            question: 'Can you work weekends?',
            value: 'Only Saturdays',
            save: true,
            operationKey: parseOperationKey('op_weekend_save'),
          }),
        'QUESTION_REQUIRES_CLARIFICATION',
      );

      expectAnswerError(
        () =>
          service.submitAnswer(renee, {
            question: 'What is your Social Security number?',
            value: '123-45-6789',
            save: false,
            operationKey: parseOperationKey('op_ssn_optout'),
          }),
        'SENSITIVE_REJECTED',
      );

      const deletedSentinel = 'Sentinel-Physical-Scrub-99418273';
      service.submitAnswer(renee, {
        question: 'Are you available to work Saturdays?',
        value: deletedSentinel,
        save: true,
        operationKey: parseOperationKey('op_disk_sat'),
      });

      const presentBeforeDelete =
        fileContainsUtf8(dbPath, deletedSentinel) ||
        fileContainsUtf8(`${dbPath}-wal`, deletedSentinel);
      expect(presentBeforeDelete).toBe(true);

      service.deleteSavedAnswer(renee, 'saturday_availability', {
        expectedRevision: 1,
        confirmed: true,
        operationKey: parseOperationKey('op_disk_del'),
      });

      for (const forbidden of [deletedSentinel, optOutMatched, optOutUnmatched]) {
        expect(fileContainsUtf8(dbPath, forbidden)).toBe(false);
        expect(fileContainsUtf8(`${dbPath}-wal`, forbidden)).toBe(false);
        expect(fileContainsUtf8(`${dbPath}-shm`, forbidden)).toBe(false);
      }
    } finally {
      conn.close();
    }
  });

  it('commits answer mutation and persistent invalidation of two records atomically, rolls back partial failure, supports retry/replay, and isolates in-memory listener errors', () => {
    const conn = openSqliteDatabase(createTempDbPath('tapjob-atomic-inv-'));
    try {
      const recordStore = new SqliteRecordStore(conn.db);
      const renee = parseParticipantId('part_renee');

      const rec1 = seedRecordInStatus(recordStore, renee, 'atomic_1', 'ready_for_review', [
        'saturday_availability',
      ]);
      const rec2 = seedRecordInStatus(recordStore, renee, 'atomic_2', 'ready_for_review', [
        'saturday_availability',
      ]);
      const unrelatedRec = seedRecordInStatus(recordStore, renee, 'atomic_start', 'ready_for_review', [
        'start_date',
      ]);
      const simulatedRec = seedRecordInStatus(recordStore, renee, 'atomic_sim', 'simulated', [
        'saturday_availability',
      ]);

      let failSecondTransition = true;
      let transitionCalls = 0;
      const flakyRecords: RecordsPublicInterface = {
        saveLead: (i) => recordStore.saveLead(i),
        transitionRecord: (i) => {
          transitionCalls += 1;
          if (failSecondTransition && transitionCalls === 2) {
            throw new Error('Simulated partial invalidation failure on record #2');
          }
          return recordStore.transitionRecord(i);
        },
        getRecordById: (p, r) => recordStore.getRecordById(p, r),
        getRecordByPosting: (p, post) => recordStore.getRecordByPosting(p, post),
        listRecords: (p, f) => recordStore.listRecords(p, f),
        listEvents: (p, r) => recordStore.listEvents(p, r),
        listRecentEvents: (p, l) => recordStore.listRecentEvents(p, l),
        getDashboardCounts: (p) => recordStore.getDashboardCounts(p),
      };

      const healthyEvents: AnswerInvalidationEvent[] = [];
      const throwingListener: InMemoryAnswerInvalidationListener = {
        onAnswerInvalidated() {
          throw new Error('In-memory listener exploded after commit');
        },
      };
      const healthyListener: InMemoryAnswerInvalidationListener = {
        onAnswerInvalidated(event) {
          healthyEvents.push(event);
        },
      };

      const store = new SqliteAnswerStore(conn.db, conn.path);
      const service = new AnswersService(
        store,
        [new RecordsReviewInvalidator(flakyRecords)],
        [throwingListener, healthyListener],
      );

      service.submitAnswer(renee, {
        question: 'Are you available to work Saturdays?',
        value: 'Yes',
        save: true,
        operationKey: parseOperationKey('op_atomic_seed'),
      });

      expect(() =>
        service.editSavedAnswer(renee, 'saturday_availability', {
          value: 'Mornings only',
          expectedRevision: 1,
          operationKey: parseOperationKey('op_atomic_edit'),
        }),
      ).toThrow('Simulated partial invalidation failure on record #2');

      expect(recordStore.getRecordById(renee, rec1)?.status).toBe('ready_for_review');
      expect(recordStore.getRecordById(renee, rec2)?.status).toBe('ready_for_review');
      expect(service.getSavedAnswer(renee, 'saturday_availability')).toMatchObject({
        value: 'Yes',
        revision: 1,
      });
      expect(service.getOperationStatus(renee, 'op_atomic_edit')).toEqual({ status: 'not_found' });
      expect(healthyEvents).toHaveLength(0);

      failSecondTransition = false;
      const retried = service.editSavedAnswer(renee, 'saturday_availability', {
        value: 'Mornings only',
        expectedRevision: 1,
        operationKey: parseOperationKey('op_atomic_edit'),
      });
      expect(retried.replayed).toBe(false);
      expect(retried.answer).toMatchObject({ value: 'Mornings only', revision: 2 });
      expect(retried.invalidatedRecordIds).toEqual(expect.arrayContaining([rec1, rec2]));
      expect(retried.invalidatedRecordIds).toHaveLength(2);
      expect(recordStore.getRecordById(renee, rec1)?.status).toBe('needs_you');
      expect(recordStore.getRecordById(renee, rec2)?.status).toBe('needs_you');
      expect(recordStore.getRecordById(renee, unrelatedRec)?.status).toBe('ready_for_review');
      expect(recordStore.getRecordById(renee, simulatedRec)?.status).toBe('simulated');

      expect(healthyEvents).toHaveLength(1);
      expect(healthyEvents[0]).toMatchObject({
        participantId: renee,
        meaningKey: 'saturday_availability',
        action: 'edited',
        answerRevision: 2,
      });

      expect(
        service.verifyAnswerSnapshot(renee, [{ meaningKey: 'saturday_availability', revision: 1 }]),
      ).toEqual({ valid: false, staleMeanings: ['saturday_availability'] });
      expect(
        service.verifyAnswerSnapshot(renee, [{ meaningKey: 'saturday_availability', revision: 2 }]),
      ).toEqual({ valid: true, staleMeanings: [] });

      const replayed = service.editSavedAnswer(renee, 'saturday_availability', {
        value: 'Mornings only',
        expectedRevision: 1,
        operationKey: parseOperationKey('op_atomic_edit'),
      });
      expect(replayed.replayed).toBe(true);
      expect(replayed.invalidatedRecordIds).toEqual(expect.arrayContaining([rec1, rec2]));
      expect(healthyEvents).toHaveLength(1);
    } finally {
      conn.close();
    }
  });

  it('requires expectedRevision for any existing active row or deleted tombstone so stale writes without revision cannot resurrect answers', () => {
    const conn = openSqliteDatabase(createTempDbPath('tapjob-tombstone-'));
    try {
      const store = new SqliteAnswerStore(conn.db, conn.path);
      const service = new AnswersService(store);
      const renee = parseParticipantId('part_renee');

      const created = service.submitAnswer(renee, {
        question: 'Are you available to work Saturdays?',
        value: 'Yes',
        save: true,
        operationKey: parseOperationKey('op_tomb_1'),
      });
      expect(created.outcome).toBe('saved');

      expectAnswerError(
        () =>
          service.submitAnswer(renee, {
            question: 'Are you available to work Saturdays?',
            value: 'Overwrite without revision',
            save: true,
            operationKey: parseOperationKey('op_tomb_overwrite_no_rev'),
          }),
        'STALE_REVISION',
      );

      const deleted = service.deleteSavedAnswer(renee, 'saturday_availability', {
        expectedRevision: 1,
        confirmed: true,
        operationKey: parseOperationKey('op_tomb_del'),
      });
      expect(deleted.revision).toBe(2);

      expectAnswerError(
        () =>
          service.submitAnswer(renee, {
            question: 'Are you available to work Saturdays?',
            value: 'Resurrected without revision',
            save: true,
            operationKey: parseOperationKey('op_tomb_resurrect_no_rev'),
          }),
        'STALE_REVISION',
      );

      expectAnswerError(
        () =>
          service.submitAnswer(renee, {
            question: 'Are you available to work Saturdays?',
            value: 'Resurrected rev 0',
            save: true,
            expectedRevision: 0,
            operationKey: parseOperationKey('op_tomb_resurrect_0'),
          }),
        'STALE_REVISION',
      );

      const lookup = service.resolveAnswerForQuestion(renee, {
        question: 'Can you work on Saturdays?',
      });
      expect(lookup).toMatchObject({
        outcome: 'ask_user',
        reason: 'not_saved',
        currentRevision: 2,
      });

      const fresh = service.submitAnswer(renee, {
        question: 'Can you work on Saturdays?',
        value: 'Yes, daytime only',
        save: true,
        expectedRevision: 2,
        operationKey: parseOperationKey('op_tomb_fresh_3'),
      });
      expect(fresh).toMatchObject({
        outcome: 'saved',
        answer: { revision: 3, value: 'Yes, daytime only' },
      });
    } finally {
      conn.close();
    }
  });

  it('commits persistent answer + record transition atomically via the Dashboard seam and rejects one-off transitions', () => {
    const conn = openSqliteDatabase(createTempDbPath('tapjob-dash-seam-'));
    try {
      const recordStore = new SqliteRecordStore(conn.db);
      const store = new SqliteAnswerStore(conn.db, conn.path);
      const service = new AnswersService(store, [new RecordsReviewInvalidator(recordStore)]);
      const renee = parseParticipantId('part_renee');

      const pausedRecordId = seedRecordInStatus(recordStore, renee, 'kettle_1', 'needs_you', []);

      expectAnswerError(
        () =>
          service.commitPersistentAnswerWithRecordTransition(renee, recordStore, {
            answerInput: {
              question: 'Can you lift 50 pounds repeatedly?',
              value: 'One-off secret',
              save: false,
              operationKey: parseOperationKey('op_dash_oneoff'),
            },
            transitionInput: {
              recordId: pausedRecordId,
              expectedRevision: 3,
              eventType: 'attempt_resumed',
              toStatus: 'filling',
              operationKey: parseOperationKey('op_dash_oneoff'),
            },
          }),
        'VALIDATION_ERROR',
      );

      expect(() =>
        service.commitPersistentAnswerWithRecordTransition(renee, recordStore, {
          answerInput: {
            question: 'Can you lift 50 pounds repeatedly?',
            value: 'Yes, I can',
            save: true,
            operationKey: parseOperationKey('op_dash_fail_rev'),
          },
          transitionInput: {
            recordId: pausedRecordId,
            expectedRevision: 99,
            eventType: 'attempt_resumed',
            toStatus: 'filling',
            operationKey: parseOperationKey('op_dash_fail_rev'),
          },
        }),
      ).toThrow();
      expect(service.getSavedAnswer(renee, 'lifting_50_lbs')).toBeNull();

      const committed = service.commitPersistentAnswerWithRecordTransition(renee, recordStore, {
        answerInput: {
          question: 'Can you lift 50 pounds repeatedly?',
          value: 'Yes, I can lift 50 pounds',
          save: true,
          operationKey: parseOperationKey('op_dash_ok'),
        },
        transitionInput: {
          recordId: pausedRecordId,
          expectedRevision: 3,
          eventType: 'attempt_resumed',
          toStatus: 'filling',
          operationKey: parseOperationKey('op_dash_ok'),
        },
      });
      expect(committed.answerResult.outcome).toBe('saved');
      expect(committed.recordResult.record.status).toBe('filling');
      expect(committed.recordResult.event.metadata).toMatchObject({
        meaningKey: 'lifting_50_lbs',
        answerRevision: 1,
      });
      expect(JSON.stringify(committed.recordResult.event.metadata)).not.toContain(
        'Yes, I can lift 50 pounds',
      );
    } finally {
      conn.close();
    }
  });

  it('enforces WebSessionGuard, CSRF, no-store, cross-owner/operator isolation, and expired/revoked session denial on /api/answers', async () => {
    const dbPath = createTempDbPath('tapjob-answers-session-http-');
    app = await createApp({
      dbPath,
      quiet: true,
      identity: {
        providerMode: 'fake',
        operatorBootstrap: {
          googleSub: 'fake-sub-operator-dana',
          email: 'dana.whitfield@example.com',
          displayName: 'Dana Whitfield',
        },
      },
    });
    await app.listen(0, '127.0.0.1');
    const baseUrl = await app.getUrl();
    const origin = new URL(baseUrl).origin;

    // 1. Unauthenticated request (even with forged header) fails closed with 401 + no-store
    const unauthRes = await request(baseUrl)
      .get('/api/answers')
      .set('x-tapjob-synthetic-participant', 'part_renee')
      .expect(401);
    expect(unauthRes.headers['cache-control']).toBe('no-store');
    expect(unauthRes.headers.pragma).toBe('no-cache');

    // 2. Operator signs in and creates invitations for Renee and Alex
    const operatorAgent = request.agent(baseUrl);
    const operatorSession = await signInWithFakeGoogle(operatorAgent, baseUrl, {
      googleSub: 'fake-sub-operator-dana',
      email: 'dana.whitfield@example.com',
      displayName: 'Dana Whitfield',
    });

    const inviteReneeRes = await operatorAgent
      .post('/api/admin/invitations')
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', operatorSession.csrfToken)
      .send({ label: 'Renee', operationKey: 'op_inv_renee' })
      .expect(201);
    const inviteRenee = createInvitationResponseSchema.parse(inviteReneeRes.body);

    const inviteAlexRes = await operatorAgent
      .post('/api/admin/invitations')
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', operatorSession.csrfToken)
      .send({ label: 'Alex', operationKey: 'op_inv_alex' })
      .expect(201);
    const inviteAlex = createInvitationResponseSchema.parse(inviteAlexRes.body);

    const reneeAgent = request.agent(baseUrl);
    const reneeSession = await signInWithFakeGoogle(reneeAgent, baseUrl, {
      googleSub: 'fake-sub-renee',
      email: 'renee@example.com',
      displayName: 'Renee Calloway',
      inviteToken: (inviteRenee.invitePath ?? '').replace('/invite/', ''),
    });

    const alexAgent = request.agent(baseUrl);
    const alexSession = await signInWithFakeGoogle(alexAgent, baseUrl, {
      googleSub: 'fake-sub-alex',
      email: 'alex@example.com',
      displayName: 'Alex Rivera',
      inviteToken: (inviteAlex.invitePath ?? '').replace('/invite/', ''),
    });

    // 3. Missing CSRF token on POST /api/answers/submit is rejected with 403 + no-store
    const missingCsrfSubmit = await reneeAgent
      .post('/api/answers/submit')
      .set('Origin', origin)
      .send({
        question: 'When can you start?',
        value: 'January 4',
        save: true,
        operationKey: 'op_missing_csrf',
      })
      .expect(403);
    expect(missingCsrfSubmit.headers['cache-control']).toBe('no-store');

    // Cross-site Origin with valid CSRF is also rejected with 403
    const crossOriginSubmit = await reneeAgent
      .post('/api/answers/submit')
      .set('Origin', 'https://evil.example')
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        question: 'When can you start?',
        value: 'January 4',
        save: true,
        operationKey: 'op_cross_origin',
      })
      .expect(403);
    expect(crossOriginSubmit.headers['cache-control']).toBe('no-store');

    // 4. Valid write with verified session + Origin + CSRF succeeds with Cache-Control: no-store
    const saveRes = await reneeAgent
      .post('/api/answers/submit')
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        question: 'When can you start?',
        value: 'January 4',
        save: true,
        operationKey: 'op_http_start_1',
      })
      .expect(200);
    expect(saveRes.headers['cache-control']).toBe('no-store');

    // Valid edit + operation status readback
    const editRes = await reneeAgent
      .patch('/api/answers/start_date')
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        value: 'January 11',
        expectedRevision: 1,
        operationKey: 'op_http_start_edit_2',
      })
      .expect(200);
    expect(editRes.headers['cache-control']).toBe('no-store');

    const opStatusRes = await reneeAgent
      .get('/api/answers/operations/op_http_start_edit_2')
      .expect(200);
    expect(opStatusRes.headers['cache-control']).toBe('no-store');
    expect(parseAnswerOperationStatusResponse(opStatusRes.body)).toMatchObject({
      status: 'committed',
      operationKind: 'edit',
      meaningKey: 'start_date',
      revision: 2,
      answer: { value: 'January 11' },
    });

    // Missing CSRF on PATCH and DELETE is rejected with 403
    await reneeAgent
      .patch('/api/answers/start_date')
      .set('Origin', origin)
      .send({
        value: 'No CSRF edit',
        expectedRevision: 2,
        operationKey: 'op_no_csrf_edit',
      })
      .expect(403);

    await reneeAgent
      .delete('/api/answers/start_date')
      .set('Origin', origin)
      .send({
        expectedRevision: 2,
        confirmed: true,
        operationKey: 'op_no_csrf_del',
      })
      .expect(403);

    // 5. Cross-owner isolation: Alex AND Operator cannot read, edit, delete, or readback Renee's answer
    const alexList = await alexAgent.get('/api/answers').expect(200);
    expect(alexList.headers['cache-control']).toBe('no-store');
    expect(parseListSavedAnswersResponse(alexList.body).answers).toEqual([]);

    const opList = await operatorAgent.get('/api/answers').expect(200);
    expect(parseListSavedAnswersResponse(opList.body).answers).toEqual([]);

    const alexOpReadback = await alexAgent
      .get('/api/answers/operations/op_http_start_edit_2')
      .expect(200);
    expect(parseAnswerOperationStatusResponse(alexOpReadback.body)).toEqual({
      status: 'not_found',
    });

    await alexAgent
      .patch('/api/answers/start_date')
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', alexSession.csrfToken)
      .send({
        value: 'Alex hijack',
        expectedRevision: 2,
        operationKey: 'op_alex_hijack',
      })
      .expect(404);

    await operatorAgent
      .delete('/api/answers/start_date')
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', operatorSession.csrfToken)
      .send({
        expectedRevision: 2,
        confirmed: true,
        operationKey: 'op_operator_hijack',
      })
      .expect(404);

    // 6. Valid confirmed deletion succeeds for owner
    const delRes = await reneeAgent
      .delete('/api/answers/start_date')
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: 2,
        confirmed: true,
        operationKey: 'op_renee_del',
      })
      .expect(200);
    expect(delRes.headers['cache-control']).toBe('no-store');

    // 7. Expired session is rejected with 401 + no-store
    const dbConn = app.get<DatabaseConnection>(DATABASE_CONNECTION);
    dbConn.db
      .prepare(`UPDATE web_sessions SET expires_at = ? WHERE participant_id = ?`)
      .run('2020-01-01T00:00:00.000Z', reneeSession.participantId);

    const expiredRead = await reneeAgent.get('/api/answers').expect(401);
    expect(expiredRead.headers['cache-control']).toBe('no-store');

    const expiredWrite = await reneeAgent
      .post('/api/answers/submit')
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        question: 'When can you start?',
        value: 'After expiry',
        save: true,
        expectedRevision: 3,
        operationKey: 'op_after_expiry',
      })
      .expect(401);
    expect(expiredWrite.headers['cache-control']).toBe('no-store');

    // 8. Signed-out session is rejected with 401 + no-store
    await alexAgent
      .post('/api/auth/sign-out')
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', alexSession.csrfToken)
      .expect(200);

    const revokedRead = await alexAgent.get('/api/answers').expect(401);
    expect(revokedRead.headers['cache-control']).toBe('no-store');
  });

  it('connects single verified Dashboard adapter with atomic transaction, replay, answerRevision, opt-out refusal, step preservation, CSRF, and owner isolation', async () => {
    const dbPath = createTempDbPath('tapjob-dash-adapter-');
    app = await createApp({
      dbPath,
      quiet: true,
      identity: {
        providerMode: 'fake',
        operatorBootstrap: {
          googleSub: 'fake-sub-op-dash',
          email: 'dana.dash@example.com',
          displayName: 'Dana Whitfield',
        },
      },
    });
    await app.listen(0, '127.0.0.1');
    const baseUrl = await app.getUrl();
    const origin = new URL(baseUrl).origin;

    // Operator signs in and mints invitations for Renee and Alex
    const opAgent = request.agent(baseUrl);
    const opSession = await signInWithFakeGoogle(opAgent, baseUrl, {
      googleSub: 'fake-sub-op-dash',
      email: 'dana.dash@example.com',
      displayName: 'Dana Whitfield',
    });

    const inviteRenee = createInvitationResponseSchema.parse(
      (
        await opAgent
          .post('/api/admin/invitations')
          .set('Origin', origin)
          .set('X-Tapjob-CSRF', opSession.csrfToken)
          .send({ label: 'Renee Dash' })
          .expect(201)
      ).body,
    );
    const inviteAlex = createInvitationResponseSchema.parse(
      (
        await opAgent
          .post('/api/admin/invitations')
          .set('Origin', origin)
          .set('X-Tapjob-CSRF', opSession.csrfToken)
          .send({ label: 'Alex Dash' })
          .expect(201)
      ).body,
    );

    const reneeAgent = request.agent(baseUrl);
    const reneeSession = await signInWithFakeGoogle(reneeAgent, baseUrl, {
      googleSub: 'fake-sub-renee-dash',
      email: 'renee.dash@example.com',
      displayName: 'Renee Calloway',
      inviteToken: (inviteRenee.invitePath ?? '').replace('/invite/', ''),
    });
    const alexAgent = request.agent(baseUrl);
    const alexSession = await signInWithFakeGoogle(alexAgent, baseUrl, {
      googleSub: 'fake-sub-alex-dash',
      email: 'alex.dash@example.com',
      displayName: 'Alex Rivera',
      inviteToken: (inviteAlex.invitePath ?? '').replace('/invite/', ''),
    });

    const recordsService = app.get(RecordsService);
    const reneeId = reneeSession.participantId;

    // Seed four paused records for Renee:
    // 1. Matched ordinary question (lifting_50_lbs)
    const ordinaryLead = recordsService.saveLead({
      participantId: reneeId,
      postingId: parsePostingId('post_dash_lift'),
      postingVersion: 'v1',
      title: 'Warehouse Associate',
      employer: 'Kettle River Beverage',
      status: 'ready',
      source: 'controlled-fixture',
      operationKey: parseOperationKey('op_dash_lift_save'),
    });
    const ordinaryFilling = recordsService.transitionRecord({
      participantId: reneeId,
      recordId: ordinaryLead.record.id,
      expectedRevision: ordinaryLead.record.revision,
      eventType: 'attempt_started',
      toStatus: 'filling',
      operationKey: parseOperationKey('op_dash_lift_start'),
    });
    const ordinaryPaused = recordsService.transitionRecord({
      participantId: reneeId,
      recordId: ordinaryLead.record.id,
      expectedRevision: ordinaryFilling.record.revision,
      eventType: 'attempt_paused',
      toStatus: 'needs_you',
      operationKey: parseOperationKey('op_dash_lift_pause'),
      metadata: {
        whereToContinue: 'here',
        questionPrompt: 'Can you lift 50 pounds repeatedly?',
      },
    });

    // 2. Unmapped ordinary question (cannot fabricate meaning key)
    const unmappedLead = recordsService.saveLead({
      participantId: reneeId,
      postingId: parsePostingId('post_dash_unmapped'),
      postingVersion: 'v1',
      title: 'Receiving Clerk',
      employer: 'Northgate Freight',
      status: 'ready',
      source: 'controlled-fixture',
      operationKey: parseOperationKey('op_dash_unmap_save'),
    });
    const unmappedFilling = recordsService.transitionRecord({
      participantId: reneeId,
      recordId: unmappedLead.record.id,
      expectedRevision: unmappedLead.record.revision,
      eventType: 'attempt_started',
      toStatus: 'filling',
      operationKey: parseOperationKey('op_dash_unmap_start'),
    });
    const unmappedPaused = recordsService.transitionRecord({
      participantId: reneeId,
      recordId: unmappedLead.record.id,
      expectedRevision: unmappedFilling.record.revision,
      eventType: 'attempt_paused',
      toStatus: 'needs_you',
      operationKey: parseOperationKey('op_dash_unmap_pause'),
      metadata: {
        whereToContinue: 'here',
        questionPrompt: 'Are you comfortable operating a pallet jack?',
      },
    });

    // 3. Sensitive question (must be rejected)
    const sensitiveLead = recordsService.saveLead({
      participantId: reneeId,
      postingId: parsePostingId('post_dash_sens'),
      postingVersion: 'v1',
      title: 'Store Clerk',
      employer: 'Alder Creek Goods',
      status: 'ready',
      source: 'controlled-fixture',
      operationKey: parseOperationKey('op_dash_sens_save'),
    });
    const sensitiveFilling = recordsService.transitionRecord({
      participantId: reneeId,
      recordId: sensitiveLead.record.id,
      expectedRevision: sensitiveLead.record.revision,
      eventType: 'attempt_started',
      toStatus: 'filling',
      operationKey: parseOperationKey('op_dash_sens_start'),
    });
    const sensitivePaused = recordsService.transitionRecord({
      participantId: reneeId,
      recordId: sensitiveLead.record.id,
      expectedRevision: sensitiveFilling.record.revision,
      eventType: 'attempt_paused',
      toStatus: 'needs_you',
      operationKey: parseOperationKey('op_dash_sens_pause'),
      metadata: {
        whereToContinue: 'here',
        questionPrompt: 'What is your Social Security number?',
      },
    });

    // 4. ChatGPT handoff step (no questionPrompt — must preserve step)
    const handoffLead = recordsService.saveLead({
      participantId: reneeId,
      postingId: parsePostingId('post_dash_handoff'),
      postingVersion: 'v1',
      title: 'Grocery Clerk',
      employer: 'Riverbend Community Co-op',
      status: 'ready',
      source: 'controlled-fixture',
      operationKey: parseOperationKey('op_dash_ho_save'),
    });
    const handoffFilling = recordsService.transitionRecord({
      participantId: reneeId,
      recordId: handoffLead.record.id,
      expectedRevision: handoffLead.record.revision,
      eventType: 'attempt_started',
      toStatus: 'filling',
      operationKey: parseOperationKey('op_dash_ho_start'),
    });
    const handoffPaused = recordsService.transitionRecord({
      participantId: reneeId,
      recordId: handoffLead.record.id,
      expectedRevision: handoffFilling.record.revision,
      eventType: 'attempt_paused',
      toStatus: 'needs_you',
      operationKey: parseOperationKey('op_dash_ho_pause'),
      metadata: {
        whereToContinue: 'chatgpt',
        handoffPrompt: 'Finish signing in on Riverbend Co-op',
      },
    });

    // 1. Overview truthfully exposes inline capabilities and answerRevision
    const overviewRes = await reneeAgent.get('/api/dashboard').expect(200);
    expect(overviewRes.headers['cache-control']).toBe('no-store');
    const overview = parseDashboardOverviewResponse(overviewRes.body);
    const ordinaryItem = overview.needsYou.find((i) => i.recordId === ordinaryLead.record.id);
    expect(ordinaryItem).toMatchObject({
      canResolveInline: true,
      answerRevision: 0,
      hasExistingSavedAnswer: false,
      answerMeaningKey: 'lifting_50_lbs',
      supportsOneOffAnswer: false,
    });
    expect(
      overview.needsYou.find((i) => i.recordId === unmappedLead.record.id)?.canResolveInline,
    ).toBe(false);
    expect(
      overview.needsYou.find((i) => i.recordId === sensitiveLead.record.id)?.canResolveInline,
    ).toBe(false);

    // 2. Missing CSRF rejected with 403
    await reneeAgent
      .post(`/api/dashboard/needs-you/${ordinaryLead.record.id}/resolve`)
      .set('Origin', origin)
      .send({
        expectedRevision: ordinaryPaused.record.revision,
        operationKey: 'op_dash_no_csrf',
        resolution: 'answer_provided',
        answerText: 'Yes, comfortably.',
        saveAnswer: true,
      })
      .expect(403);

    // 3. Cross-owner (Alex) and Operator (Dana) cannot resolve Renee's record
    await alexAgent
      .post(`/api/dashboard/needs-you/${ordinaryLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', alexSession.csrfToken)
      .send({
        expectedRevision: ordinaryPaused.record.revision,
        operationKey: 'op_dash_alex_steal',
        resolution: 'answer_provided',
        answerText: 'No',
        saveAnswer: true,
      })
      .expect(404);
    await opAgent
      .post(`/api/dashboard/needs-you/${ordinaryLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', opSession.csrfToken)
      .send({
        expectedRevision: ordinaryPaused.record.revision,
        operationKey: 'op_dash_op_steal',
        resolution: 'answer_provided',
        answerText: 'No',
        saveAnswer: true,
      })
      .expect(404);

    // 4. Opt-out (saveAnswer: false) rejected without persisting anything or resuming the record
    const secretOptOutValue = 'OneOff-DoNotStore-99881122';
    await reneeAgent
      .post(`/api/dashboard/needs-you/${ordinaryLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: ordinaryPaused.record.revision,
        operationKey: 'op_dash_optout_blocked',
        resolution: 'answer_provided',
        answerText: secretOptOutValue,
        saveAnswer: false,
      })
      .expect(400);
    expect(recordsService.getRecordById(reneeId, ordinaryLead.record.id)?.status).toBe('needs_you');
    expect(
      parseListSavedAnswersResponse((await reneeAgent.get('/api/answers').expect(200)).body)
        .answers,
    ).toEqual([]);

    // Unmapped & sensitive questions rejected cleanly without persistence
    await reneeAgent
      .post(`/api/dashboard/needs-you/${unmappedLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: unmappedPaused.record.revision,
        operationKey: 'op_dash_unmap_try',
        resolution: 'answer_provided',
        answerText: 'Yes, 3 years experience',
        saveAnswer: true,
      })
      .expect(400);
    await reneeAgent
      .post(`/api/dashboard/needs-you/${sensitiveLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: sensitivePaused.record.revision,
        operationKey: 'op_dash_sens_try',
        resolution: 'answer_provided',
        answerText: '123-45-6789',
        saveAnswer: true,
      })
      .expect(400);

    // 5. Step preservation: wrong resolution for selected step rejected (409)
    await reneeAgent
      .post(`/api/dashboard/needs-you/${handoffLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: handoffPaused.record.revision,
        operationKey: 'op_dash_wrong_step_1',
        resolution: 'answer_provided',
        answerText: 'Yes',
        saveAnswer: true,
      })
      .expect(409);
    await reneeAgent
      .post(`/api/dashboard/needs-you/${ordinaryLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: ordinaryPaused.record.revision,
        operationKey: 'op_dash_wrong_step_2',
        resolution: 'continue_in_chatgpt',
      })
      .expect(409);

    // 6. Atomic rollback: stale record expectedRevision rejects (409) and rolls back saved answer!
    await reneeAgent
      .post(`/api/dashboard/needs-you/${ordinaryLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: ordinaryPaused.record.revision - 1,
        operationKey: 'op_dash_atomic_rollback',
        resolution: 'answer_provided',
        answerText: 'Should roll back completely',
        saveAnswer: true,
      })
      .expect(409);
    expect(
      parseListSavedAnswersResponse((await reneeAgent.get('/api/answers').expect(200)).body)
        .answers,
    ).toEqual([]);

    // 7. Valid persistent inline answer commits BOTH saved_answers AND record transition atomically (coherent expectedAnswerRevision: 0)
    const validAnswerText = 'Yes, comfortably.';
    const commitRes = await reneeAgent
      .post(`/api/dashboard/needs-you/${ordinaryLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: ordinaryPaused.record.revision,
        expectedAnswerRevision: 0,
        operationKey: 'op_dash_lift_commit',
        resolution: 'answer_provided',
        answerText: validAnswerText,
        saveAnswer: true,
      })
      .expect(200);
    expect(commitRes.headers['cache-control']).toBe('no-store');
    const committed = parseResolveNeedsYouResponse(commitRes.body);
    expect(committed.replayed).toBe(false);
    expect(committed.record.status).toBe('filling');
    expect(committed.event.metadata).toMatchObject({
      resolution: 'answer_provided',
      answeredInline: true,
      meaningKey: 'lifting_50_lbs',
      answerRevision: 1,
    });
    expect(JSON.stringify(committed.event.metadata)).not.toContain(validAnswerText);

    const savedAfterCommit = parseListSavedAnswersResponse(
      (await reneeAgent.get('/api/answers').expect(200)).body,
    );
    expect(savedAfterCommit.answers).toHaveLength(1);
    expect(savedAfterCommit.answers[0]).toMatchObject({
      meaningKey: 'lifting_50_lbs',
      value: validAnswerText,
      revision: 1,
    });

    // 8. Exact replay returns replayed=true; tampered replay returns 409
    const replayRes = await reneeAgent
      .post(`/api/dashboard/needs-you/${ordinaryLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: ordinaryPaused.record.revision,
        expectedAnswerRevision: 0,
        operationKey: 'op_dash_lift_commit',
        resolution: 'answer_provided',
        answerText: validAnswerText,
        saveAnswer: true,
      })
      .expect(200);
    expect(parseResolveNeedsYouResponse(replayRes.body).replayed).toBe(true);

    await reneeAgent
      .post(`/api/dashboard/needs-you/${ordinaryLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: ordinaryPaused.record.revision,
        expectedAnswerRevision: 0,
        operationKey: 'op_dash_lift_commit',
        resolution: 'answer_provided',
        answerText: 'Changed value on replay',
        saveAnswer: true,
      })
      .expect(409);

    // 8b. While active rev 1 exists, a newly paused lifting_50_lbs record reports
    // hasExistingSavedAnswer=true, answerRevision=1, and rejects stale expectedAnswerRevision=0
    const secondLead = recordsService.saveLead({
      participantId: reneeId,
      postingId: parsePostingId('post_dash_lift_2'),
      postingVersion: 'v1',
      title: 'Night Stocker',
      employer: 'Cascade Supply',
      status: 'ready',
      source: 'controlled-fixture',
      operationKey: parseOperationKey('op_dash_lift2_save'),
    });
    const secondFilling = recordsService.transitionRecord({
      participantId: reneeId,
      recordId: secondLead.record.id,
      expectedRevision: secondLead.record.revision,
      eventType: 'attempt_started',
      toStatus: 'filling',
      operationKey: parseOperationKey('op_dash_lift2_start'),
    });
    const secondPaused = recordsService.transitionRecord({
      participantId: reneeId,
      recordId: secondLead.record.id,
      expectedRevision: secondFilling.record.revision,
      eventType: 'attempt_paused',
      toStatus: 'needs_you',
      operationKey: parseOperationKey('op_dash_lift2_pause'),
      metadata: {
        whereToContinue: 'here',
        questionPrompt: 'Can you lift 50 pounds repeatedly?',
      },
    });

    const overviewWithActive = parseDashboardOverviewResponse(
      (await reneeAgent.get('/api/dashboard').expect(200)).body,
    );
    expect(
      overviewWithActive.needsYou.find((i) => i.recordId === secondLead.record.id),
    ).toMatchObject({
      canResolveInline: true,
      hasExistingSavedAnswer: true,
      answerRevision: 1,
      answerMeaningKey: 'lifting_50_lbs',
    });

    // Stale tab expecting revision 0 when active rev 1 exists is rejected (409) with full rollback
    await reneeAgent
      .post(`/api/dashboard/needs-you/${secondLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: secondPaused.record.revision,
        expectedAnswerRevision: 0,
        operationKey: 'op_dash_lift2_stale_rev0',
        resolution: 'answer_provided',
        answerText: 'Stale rev 0 overwrite',
        saveAnswer: true,
      })
      .expect(409);
    expect(recordsService.getRecordById(reneeId, secondLead.record.id)?.status).toBe('needs_you');

    // 9. Delete saved answer (tombstone rev 2): stale replay is blocked (409) and never resurrects!
    await reneeAgent
      .delete('/api/answers/lifting_50_lbs')
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: 1,
        confirmed: true,
        operationKey: 'op_dash_del_lift',
      })
      .expect(200);

    await reneeAgent
      .post(`/api/dashboard/needs-you/${ordinaryLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: ordinaryPaused.record.revision,
        expectedAnswerRevision: 0,
        operationKey: 'op_dash_lift_commit',
        resolution: 'answer_provided',
        answerText: validAnswerText,
        saveAnswer: true,
      })
      .expect(409);
    expect(
      parseListSavedAnswersResponse((await reneeAgent.get('/api/answers').expect(200)).body)
        .answers,
    ).toEqual([]);

    // 10. Paused lifting_50_lbs record after deletion sees hasExistingSavedAnswer=false + tombstone answerRevision=2,
    // rejects missing expectedAnswerRevision with full rollback, and succeeds with expectedAnswerRevision=2
    const overviewAfterDelete = parseDashboardOverviewResponse(
      (await reneeAgent.get('/api/dashboard').expect(200)).body,
    );
    expect(
      overviewAfterDelete.needsYou.find((i) => i.recordId === secondLead.record.id),
    ).toMatchObject({
      hasExistingSavedAnswer: false,
      answerRevision: 2,
      answerMeaningKey: 'lifting_50_lbs',
    });

    // Without expectedAnswerRevision -> 409 STALE_REVISION + full rollback
    await reneeAgent
      .post(`/api/dashboard/needs-you/${secondLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: secondPaused.record.revision,
        operationKey: 'op_dash_lift2_no_ans_rev',
        resolution: 'answer_provided',
        answerText: 'Yes, up to 50 lbs',
        saveAnswer: true,
      })
      .expect(409);
    expect(recordsService.getRecordById(reneeId, secondLead.record.id)?.status).toBe('needs_you');

    // With expectedAnswerRevision: 2 -> commits answer rev 3 + transitions record atomically
    const secondCommit = parseResolveNeedsYouResponse(
      (
        await reneeAgent
          .post(`/api/dashboard/needs-you/${secondLead.record.id}/resolve`)
          .set('Origin', origin)
          .set('X-Tapjob-CSRF', reneeSession.csrfToken)
          .send({
            expectedRevision: secondPaused.record.revision,
            expectedAnswerRevision: 2,
            operationKey: 'op_dash_lift2_commit',
            resolution: 'answer_provided',
            answerText: 'Yes, up to 50 lbs',
            saveAnswer: true,
          })
          .expect(200)
      ).body,
    );
    expect(secondCommit.record.status).toBe('filling');
    expect(secondCommit.event.metadata).toMatchObject({
      meaningKey: 'lifting_50_lbs',
      answerRevision: 3,
    });

    // Verify opt-out secret never appeared anywhere in SQLite tables
    const conn = app.get<DatabaseConnection>(DATABASE_CONNECTION);
    const allEventsJson = JSON.stringify(
      conn.db.prepare(`SELECT metadata_json FROM application_record_events`).all(),
    );
    expect(allEventsJson).not.toContain(secretOptOutValue);

    // 11. Late/expired session on Dashboard resolve returns 401
    conn.db
      .prepare(`UPDATE web_sessions SET expires_at = ? WHERE participant_id = ?`)
      .run('2020-01-01T00:00:00.000Z', reneeId);
    await reneeAgent
      .post(`/api/dashboard/needs-you/${handoffLead.record.id}/resolve`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', reneeSession.csrfToken)
      .send({
        expectedRevision: handoffPaused.record.revision,
        operationKey: 'op_dash_after_expiry',
        resolution: 'continue_in_chatgpt',
      })
      .expect(401);
  });

  it('omits web-only edit/delete from MCP handlers per Decision 13 and enforces scopes on Slice 9 consumer contract', () => {
    const conn = openSqliteDatabase(createTempDbPath('tapjob-mcp-consumer-'));
    try {
      const service = new AnswersService(new SqliteAnswerStore(conn.db, conn.path));
      const mcp = new AnswerMcpHandlers(service);
      const consumer = new ScopedAnswersConsumer(service);

      expect('editSavedAnswer' in mcp).toBe(false);
      expect('deleteSavedAnswer' in mcp).toBe(false);

      const renee = parseAuthenticatedParticipant({
        participantId: 'part_renee',
        role: 'participant',
        authSource: 'mcp_grant',
        subjectId: 'google:renee',
      });

      // Defensive regression coverage: MCP handlers require explicit non-empty matching scopes
      const callMcpWithRawArgs = (
        methodName: 'listSavedAnswers' | 'resolveAnswer' | 'submitAnswer',
        args: readonly unknown[],
      ): unknown => {
        const descriptor = Object.getOwnPropertyDescriptor(
          AnswerMcpHandlers.prototype,
          methodName,
        );
        const fn: unknown = descriptor?.value;
        if (typeof fn !== 'function') {
          throw new Error(`Expected method ${methodName} on AnswerMcpHandlers`);
        }
        return Reflect.apply(fn, mcp, [...args]);
      };

      expectAnswerError(() => callMcpWithRawArgs('listSavedAnswers', [renee]), 'UNAUTHORIZED');
      expectAnswerError(() => mcp.listSavedAnswers(renee, []), 'UNAUTHORIZED');
      expectAnswerError(() => mcp.listSavedAnswers(renee, ['answers:write']), 'UNAUTHORIZED');
      expectAnswerError(
        () =>
          callMcpWithRawArgs('resolveAnswer', [
            renee,
            { question: 'How did you hear about this job?' },
          ]),
        'UNAUTHORIZED',
      );
      expectAnswerError(
        () =>
          mcp.resolveAnswer(
            renee,
            { question: 'How did you hear about this job?' },
            ['answers:write'],
          ),
        'UNAUTHORIZED',
      );
      expectAnswerError(
        () =>
          callMcpWithRawArgs('submitAnswer', [
            renee,
            {
              question: 'How did you hear about this job?',
              value: 'Online job search',
              save: true,
              operationKey: parseOperationKey('op_mcp_missing_scope'),
            },
          ]),
        'UNAUTHORIZED',
      );
      expectAnswerError(
        () =>
          mcp.submitAnswer(
            renee,
            {
              question: 'How did you hear about this job?',
              value: 'Online job search',
              save: true,
              operationKey: parseOperationKey('op_mcp_read_only'),
            },
            ['answers:read'],
          ),
        'UNAUTHORIZED',
      );

      expect(mcp.listSavedAnswers(renee, ['answers:read']).answers).toEqual([]);
      expect(
        mcp.submitAnswer(
          renee,
          {
            question: 'Are you available to work Saturdays?',
            value: 'Yes',
            save: true,
            operationKey: parseOperationKey('op_mcp_scoped_write'),
          },
          ['answers:write'],
        ).outcome,
      ).toBe('saved');
      expect(
        mcp.resolveAnswer(
          renee,
          { question: 'Can you work on Saturdays?' },
          ['answers:read'],
        ).outcome,
      ).toBe('reused');

      expectAnswerError(
        () =>
          consumer.submitAnswerForAttempt(
            { participant: renee, grantedScopes: ['answers:read'] },
            {
              question: 'How did you hear about this job?',
              value: 'Online job search',
              save: true,
              operationKey: parseOperationKey('op_scope_deny'),
            },
          ),
        'UNAUTHORIZED',
      );

      const saved = consumer.submitAnswerForAttempt(
        { participant: renee, grantedScopes: ['answers:read', 'answers:write'] },
        {
          question: 'How did you hear about this job?',
          value: 'Online job search',
          save: true,
          operationKey: parseOperationKey('op_scope_allow'),
        },
      );
      expect(saved.outcome).toBe('saved');

      const usage = consumer.recordUsageForCompletedSimulation(
        { participant: renee, grantedScopes: ['answers:write'] },
        {
          meaningKey: 'referral_source',
          expectedRevision: 1,
          operationKey: parseOperationKey('op_usage_1'),
        },
      );
      expect(usage.answer.usedCount).toBe(1);

      expect(
        consumer.verifyPinnedRevisions(
          { participant: renee, grantedScopes: ['answers:read'] },
          [{ meaningKey: 'referral_source', revision: 1 }],
        ),
      ).toEqual({ valid: true, staleMeanings: [] });
    } finally {
      conn.close();
    }
  });

  it('serializes a concurrent delete vs stale edit across worker threads without restoring deleted values', async () => {
    const dbPath = createTempDbPath('tapjob-ans-race-');
    const conn = openSqliteDatabase(dbPath);
    const renee = parseParticipantId('part_renee');
    try {
      const store = new SqliteAnswerStore(conn.db, conn.path);
      store.submitAnswer(renee, {
        question: 'Do you have a reliable way to get to work?',
        value: 'Initial Bus Route 12',
        save: true,
        operationKey: parseOperationKey('op_race_seed'),
      });
    } finally {
      conn.close();
    }

    const startBarrier = new SharedArrayBuffer(4);
    const workerUrl = new URL('./answer-concurrent-race.worker.ts', import.meta.url);
    const execArgv = ['--import', 'tsx'];

    const runWorker = (workerData: Record<string, unknown>) =>
      new Promise<{ ok: boolean; action: string; revision?: number; code?: string }>(
        (resolve, reject) => {
          const worker = new Worker(workerUrl, { workerData, execArgv });
          worker.once('message', (msg) => {
            resolve(msg as { ok: boolean; action: string; revision?: number; code?: string });
          });
          worker.once('error', reject);
        },
      );

    const [deleteRes, editRes] = await Promise.all([
      runWorker({
        dbPath,
        participantId: renee,
        meaningKey: 'reliable_transportation',
        action: 'delete',
        expectedRevision: 1,
        operationKey: 'op_race_delete',
        startBarrier,
      }),
      runWorker({
        dbPath,
        participantId: renee,
        meaningKey: 'reliable_transportation',
        action: 'edit',
        expectedRevision: 1,
        operationKey: 'op_race_edit',
        value: 'Stale Concurrent Edit Value',
        startBarrier,
      }),
    ]);

    const winners = [deleteRes, editRes].filter((r) => r.ok);
    const losers = [deleteRes, editRes].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(winners[0]?.revision).toBe(2);
    expect(['NOT_FOUND', 'STALE_REVISION']).toContain(losers[0]?.code);

    const verifyConn = openSqliteDatabase(dbPath);
    try {
      const store = new SqliteAnswerStore(verifyConn.db, verifyConn.path);
      const active = store.getActiveAnswer(renee, 'reliable_transportation');
      if (deleteRes.ok) {
        expect(active).toBeNull();
        expectAnswerError(
          () =>
            store.submitAnswer(renee, {
              question: 'Do you have a reliable way to get to work?',
              value: 'Initial Bus Route 12',
              save: true,
              operationKey: parseOperationKey('op_race_seed'),
            }),
          'STALE_REPLAY',
        );
      } else {
        expect(active?.value).toBe('Stale Concurrent Edit Value');
        expect(active?.revision).toBe(2);
      }
    } finally {
      verifyConn.close();
    }
  });
});
