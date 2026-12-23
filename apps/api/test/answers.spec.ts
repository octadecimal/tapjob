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
  parseListSavedAnswersResponse,
  parseOperationKey,
  parseParticipantId,
  parsePostingId,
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
import { SqliteRecordStore, type RecordsPublicInterface } from '../src/records/index.js';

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

  it('applies provisional contiguous migration 4 on top of identity v3, enables secure_delete, and rolls back cleanly on failure', () => {
    const dbPath = createTempDbPath('tapjob-mig4-');
    const rawDb = new Database(dbPath);
    try {
      expect(runSqliteMigrations(rawDb, { targetVersion: 3 })).toBe(3);
      expect(() =>
        runSqliteMigrations(rawDb, {
          targetVersion: 4,
          afterMigrationStep: (version) => {
            if (version === 4) {
              throw new Error('Injected migration 4 failure');
            }
          },
        }),
      ).toThrow('Injected migration 4 failure');

      const tableAfterRollback = rawDb
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'saved_answers'`)
        .get();
      expect(tableAfterRollback).toBeUndefined();

      expect(runSqliteMigrations(rawDb)).toBe(4);
      const tableAfterUpgrade = rawDb
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'saved_answers'`)
        .get();
      expect(tableAfterUpgrade).toBeDefined();
    } finally {
      rawDb.close();
    }

    const conn = openSqliteDatabase(dbPath);
    try {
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
