import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  authSessionResponseSchema,
  createInvitationResponseSchema,
  openingsApiErrorPayloadSchema,
  parseAuthenticatedParticipant,
  parseOpeningListResponse,
  parseOperationKey,
  parseParticipantId,
  parsePostingId,
  parseReadySetSnapshot,
  parseSearchOpeningsResult,
  parseSubmitAnswerResponse,
  startGoogleSignInResponseSchema,
  type AuthenticatedParticipant,
  type ControlledCatalogPosting,
} from '@tapjob/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { openSqliteDatabase, type DatabaseConnection } from '../src/database/index.js';
import { CSRF_HEADER_NAME, REQUESTED_WITH_HEADER_NAME } from '../src/identity/index.js';
import {
  createDefaultControlledCatalogPostings,
  createDefaultFixtureProfile,
  DEFAULT_FIXTURE_PARTICIPANT,
  DEFAULT_FRESHNESS_WINDOW_MS,
  DEFAULT_STATIC_FIXTURE_UPDATED_AT,
  InMemoryControlledCatalog,
  InMemoryProfileReader,
  OpeningsError,
  OpeningsService,
  parseDesiredRolesText,
  type OpeningsClockPort,
} from '../src/openings/index.js';
import { RecordsService } from '../src/records/index.js';

const completeCallbackSchema = z.object({
  callbackUrl: z.string().min(1),
});

interface SignedInAgent {
  readonly agent: ReturnType<typeof request.agent>;
  readonly csrfToken: string;
  readonly participant: AuthenticatedParticipant;
  readonly origin: string;
}

async function signInWithFakeGoogle(
  baseUrl: string,
  options: {
    readonly googleSub: string;
    readonly email: string;
    readonly displayName: string;
    readonly inviteToken?: string;
  },
): Promise<SignedInAgent> {
  const origin = new URL(baseUrl).origin;
  const agent = request.agent(baseUrl);

  const startRes = await agent
    .post('/api/auth/google/start')
    .set('Origin', origin)
    .set(REQUESTED_WITH_HEADER_NAME, 'fetch')
    .send(options.inviteToken !== undefined ? { inviteToken: options.inviteToken } : {})
    .expect(200);
  const { authorizationUrl } = startGoogleSignInResponseSchema.parse(startRes.body);
  const state = new URL(authorizationUrl, baseUrl).searchParams.get('state');
  expect(state).toBeTruthy();

  const completeRes = await agent
    .post('/api/auth/fake-google/complete')
    .set('Origin', origin)
    .set(REQUESTED_WITH_HEADER_NAME, 'fetch')
    .send({
      state,
      action: 'approve',
      googleSub: options.googleSub,
      email: options.email,
      displayName: options.displayName,
    })
    .expect(200);

  const { callbackUrl } = completeCallbackSchema.parse(completeRes.body);
  const parsedCb = new URL(callbackUrl, baseUrl);
  await agent.get(`${parsedCb.pathname}${parsedCb.search}`).redirects(0).expect(303);

  const sessionRes = await agent.get('/api/auth/session').expect(200);
  const session = authSessionResponseSchema.parse(sessionRes.body);
  if (!session.authenticated) {
    throw new Error('Expected authenticated session after fake Google sign-in');
  }

  return {
    agent,
    csrfToken: session.csrfToken,
    participant: session.participant,
    origin,
  };
}

async function createInvitedParticipant(
  operator: SignedInAgent,
  baseUrl: string,
  person: { readonly googleSub: string; readonly email: string; readonly displayName: string },
  opKey: string,
): Promise<SignedInAgent> {
  const inviteRes = await operator.agent
    .post('/api/admin/invitations')
    .set('Origin', operator.origin)
    .set(CSRF_HEADER_NAME, operator.csrfToken)
    .send({ label: person.displayName, operationKey: opKey })
    .expect(201);
  const created = createInvitationResponseSchema.parse(inviteRes.body);
  const token = created.invitePath?.split('/').pop();
  if (token === undefined || token.length === 0) {
    throw new Error('Expected invitation token in invitePath');
  }
  return signInWithFakeGoogle(baseUrl, { ...person, inviteToken: token });
}

async function completeParticipantProfile(
  user: SignedInAgent,
  options: {
    readonly firstName: string;
    readonly experienceSummary: string;
    readonly desiredRoles: string;
    readonly skipRoles?: boolean;
    readonly mustHaves: readonly string[];
    readonly prefix: string;
  },
): Promise<void> {
  const headers = { Origin: user.origin, [CSRF_HEADER_NAME]: user.csrfToken };
  await user.agent
    .put('/api/profile/steps/name')
    .set(headers)
    .send({ step: 'name', firstName: options.firstName, operationKey: `${options.prefix}_name` })
    .expect(200);
  await user.agent
    .put('/api/profile/steps/experience')
    .set(headers)
    .send({
      step: 'experience',
      experienceSummary: options.experienceSummary,
      operationKey: `${options.prefix}_exp`,
    })
    .expect(200);
  await user.agent
    .put('/api/profile/steps/roles')
    .set(headers)
    .send({
      step: 'roles',
      desiredRoles: options.skipRoles === true ? '' : options.desiredRoles,
      skipped: options.skipRoles === true,
      operationKey: `${options.prefix}_roles`,
    })
    .expect(200);
  await user.agent
    .put('/api/profile/steps/location')
    .set(headers)
    .send({
      step: 'location',
      location: 'Spokane, WA',
      workplaceModes: ['in_person'],
      relocation: 'no',
      operationKey: `${options.prefix}_loc`,
    })
    .expect(200);
  await user.agent
    .put('/api/profile/steps/musts')
    .set(headers)
    .send({
      step: 'musts',
      mustHaves: [...options.mustHaves],
      skipped: false,
      operationKey: `${options.prefix}_musts`,
    })
    .expect(200);
}

class ControllableClock implements OpeningsClockPort {
  private current: Date;

  public constructor(isoTimestamp: string) {
    this.current = new Date(isoTimestamp);
  }

  public now(): Date {
    return new Date(this.current.getTime());
  }

  public setNow(isoTimestamp: string): void {
    this.current = new Date(isoTimestamp);
  }
}

describe('Openings service and transactional ready-set snapshots (SQLite integration)', () => {
  const tempDirs: string[] = [];
  const openConnections: DatabaseConnection[] = [];
  let httpApp: NestExpressApplication | undefined;

  const participantA: AuthenticatedParticipant = DEFAULT_FIXTURE_PARTICIPANT;
  const participantB: AuthenticatedParticipant = parseAuthenticatedParticipant({
    participantId: parseParticipantId('part_other_owner'),
    role: 'participant',
    authSource: 'web_session',
    subjectId: 'fixture:other-user',
    displayName: 'Jordan',
  });

  function createHarness(initialNowIso = '2026-12-22T20:00:00.000Z') {
    const dir = mkdtempSync(join(tmpdir(), 'tapjob-openings-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'openings.sqlite');
    const connection = openSqliteDatabase(dbPath);
    openConnections.push(connection);

    const clock = new ControllableClock(initialNowIso);
    const records = new RecordsService(connection);
    const profileReader = new InMemoryProfileReader([
      createDefaultFixtureProfile(participantA.participantId),
      createDefaultFixtureProfile(participantB.participantId),
    ]);
    const catalog = new InMemoryControlledCatalog(
      createDefaultControlledCatalogPostings(initialNowIso),
    );
    const service = new OpeningsService(
      connection,
      records,
      profileReader,
      catalog,
      clock,
      DEFAULT_FRESHNESS_WINDOW_MS,
    );

    return { connection, records, profileReader, catalog, clock, service, dbPath };
  }

  afterEach(async () => {
    if (httpApp !== undefined) {
      await httpApp.close();
      httpApp = undefined;
    }
    for (const conn of openConnections.splice(0)) {
      conn.close();
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('requires latest profile, asks for role inference when blank, and saves suitable controlled finds automatically without authorizing application', () => {
    const { service, profileReader, records } = createHarness();
    const blankProfile = {
      ...createDefaultFixtureProfile(participantA.participantId),
      profileVersion: 'prof_blank_roles',
      desiredRoles: [],
    };
    profileReader.setProfile(blankProfile);

    const firstSearch = service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_search_blank'),
    });
    expect(firstSearch.roleInferenceRequired).toBe(true);
    expect(firstSearch.roleInferencePrompt).toContain('stocking shelves');
    expect(firstSearch.saved).toEqual([]);
    expect(firstSearch.authorizesApplication).toBe(false);

    // ChatGPT supplies inferred roles -> server searches controlled catalog and saves automatically.
    const inferredSearch = service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_search_inferred'),
      inferredRoles: ['stock associate', 'cashier', 'warehouse associate', 'receiving clerk'],
    });
    expect(inferredSearch.roleInferenceRequired).toBe(false);
    expect(inferredSearch.authorizesApplication).toBe(false);
    expect(inferredSearch.counts.ready).toBe(4);
    expect(inferredSearch.counts.checkFirst).toBe(2);
    expect(inferredSearch.counts.excludedMismatch).toBe(4);

    // All saved openings live in RecordsService (no direct writes bypassing RecordsService)
    const committed = records.listRecords(participantA.participantId);
    expect(committed).toHaveLength(6);
    expect(committed.every((r) => !r.isSimulated)).toBe(true);

    // Replaying exact operationKey returns original result without creating duplicates
    const replay = service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_search_inferred'),
      inferredRoles: ['stock associate', 'cashier', 'warehouse associate', 'receiving clerk'],
    });
    expect(replay.searchId).toBe(inferredSearch.searchId);
    expect(records.listRecords(participantA.participantId)).toHaveLength(6);

    // A second search does not duplicate existing records
    const secondSearch = service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_search_second'),
      inferredRoles: ['stock associate', 'cashier', 'warehouse associate', 'receiving clerk'],
    });
    expect(secondSearch.counts.ready).toBe(4);
    expect(records.listRecords(participantA.participantId)).toHaveLength(6);
  });

  it('rejects unknown postings and unknown external destinations', () => {
    const { service } = createHarness();

    expect(() =>
      service.searchAndSaveOpenings(participantA, {
        operationKey: parseOperationKey('op_unknown_posting'),
        candidatePostingIds: ['unknown-external-job-999'],
      }),
    ).toThrow(OpeningsError);

    try {
      service.searchAndSaveOpenings(participantA, {
        operationKey: parseOperationKey('op_unknown_posting_check'),
        candidatePostingIds: ['unknown-external-job-999'],
      });
    } catch (error) {
      expect(error).toBeInstanceOf(OpeningsError);
      expect((error as OpeningsError).code).toBe('UNKNOWN_POSTING');
    }

    try {
      service.searchAndSaveOpenings(participantA, {
        operationKey: parseOperationKey('op_unknown_url'),
        candidateUrls: ['https://external-employer.example/careers/apply'],
      });
    } catch (error) {
      expect(error).toBeInstanceOf(OpeningsError);
      expect((error as OpeningsError).code).toBe('UNKNOWN_DESTINATION');
    }
  });

  it('allows stale leads during discovery in check_first and requires a fresh check before ready', () => {
    const { service, catalog } = createHarness('2026-12-22T20:00:00.000Z');
    const staleFixture: ControlledCatalogPosting = {
      postingId: parsePostingId('cedar-stale-inventory-clerk'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Inventory Clerk',
      employer: 'Cedar Hardware',
      location: 'Spokane, WA',
      paySummary: '$20 an hour',
      description: 'Daytime inventory clerk role.',
      roleTags: ['receiving clerk', 'inventory', 'stock associate'],
      siteDisplay: 'cedarhardware.example/jobs',
      formPath: '/jobs/cedar-stale-inventory-clerk/apply',
      destinationUrl: 'https://cedarhardware.example/jobs/cedar-stale-inventory-clerk/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 20,
        hourlyPayMax: 20,
        workplaceType: 'in_person',
        schedule: 'Mon to Fri, days',
        overnightShifts: false,
        sundayShifts: false,
        relocationRequired: false,
      },
      updatedAt: '2026-12-19T12:00:00.000Z',
      lastVerifiedAt: '2026-12-19T12:00:00.000Z',
      syntheticOnly: true,
    };
    catalog.upsertPosting(staleFixture);

    const search = service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_stale_search'),
      candidatePostingIds: ['cedar-stale-inventory-clerk'],
    });
    expect(search.saved).toHaveLength(1);
    const saved = search.saved[0];
    expect(saved?.status).toBe('check_first');
    expect(saved?.freshness).toBe('stale');
    expect(saved?.isVerifiedOpening).toBe(false);

    // Single-job snapshot is blocked while stale
    if (saved === undefined) {
      throw new Error('Expected stale opening to be saved');
    }
    expect(() =>
      service.createReadySetSnapshot(participantA, {
        scope: 'single',
        recordId: saved.recordId,
        operationKey: parseOperationKey('op_snap_stale_single'),
      }),
    ).toThrow(OpeningsError);

    // Refresh fixture verification timestamp, then run explicit fresh check -> becomes ready!
    catalog.upsertPosting({
      ...staleFixture,
      postingVersion: 'v2',
      updatedAt: '2026-12-22T19:55:00.000Z',
      lastVerifiedAt: '2026-12-22T19:55:00.000Z',
    });

    const rechecked = service.recheckOpening(participantA, saved.recordId, {
      operationKey: parseOperationKey('op_recheck_fresh'),
    });
    expect(rechecked.status).toBe('ready');
    expect(rechecked.freshness).toBe('fresh');
    expect(rechecked.isVerifiedOpening).toBe(true);
    expect(rechecked.postingVersion).toBe('v2');
  });

  it('persists dismissal across searches, isolates other postings from the same employer, and restores to check_first until freshly rechecked', () => {
    const { service, catalog } = createHarness();
    // Add a second open posting from the SAME employer (Larkspur Market)
    catalog.upsertPosting({
      postingId: parsePostingId('larkspur-produce-clerk'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Produce Clerk',
      employer: 'Larkspur Market',
      location: 'Spokane, WA',
      paySummary: '$19.75 an hour',
      description: 'Daytime produce department clerk.',
      roleTags: ['stock associate', 'cashier', 'grocery'],
      siteDisplay: 'careers.larkspurmarket.example',
      formPath: '/jobs/larkspur-produce-clerk/apply',
      destinationUrl: 'https://careers.larkspurmarket.example/jobs/larkspur-produce-clerk/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 19.75,
        hourlyPayMax: 19.75,
        workplaceType: 'in_person',
        schedule: 'Day shifts, Mon to Sat',
        overnightShifts: false,
        sundayShifts: false,
        relocationRequired: false,
      },
      updatedAt: '2026-12-22T20:00:00.000Z',
      lastVerifiedAt: '2026-12-22T20:00:00.000Z',
      syntheticOnly: true,
    });

    service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_emp_search_1'),
    });

    const listBefore = service.listOpenings(participantA);
    const larkspurStock = listBefore.openings.find(
      (o) => o.postingId === parsePostingId('larkspur-stock-associate'),
    );
    const larkspurProduce = listBefore.openings.find(
      (o) => o.postingId === parsePostingId('larkspur-produce-clerk'),
    );
    expect(larkspurStock?.status).toBe('ready');
    expect(larkspurProduce?.status).toBe('ready');
    if (larkspurStock === undefined || larkspurProduce === undefined) {
      throw new Error('Expected both Larkspur postings');
    }

    // Dismiss ONLY Stock Associate at Larkspur Market
    service.dismissOpening(participantA, larkspurStock.recordId, {
      operationKey: parseOperationKey('op_dismiss_larkspur_stock'),
    });

    // Produce Clerk at Larkspur Market stays untouched and ready!
    const afterDismiss = service.listOpenings(participantA);
    expect(
      afterDismiss.openings.find((o) => o.postingId === parsePostingId('larkspur-stock-associate')),
    ).toBeUndefined();
    expect(
      afterDismiss.openings.find((o) => o.postingId === parsePostingId('larkspur-produce-clerk'))
        ?.status,
    ).toBe('ready');

    // Subsequent search keeps dismissal and never resurrects it
    const rescan = service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_emp_search_2'),
    });
    expect(rescan.counts.skippedDismissed).toBe(1);
    expect(service.listDismissedOpenings(participantA).dismissed).toHaveLength(1);

    // Restore returns it to check_first (Foundation Rule: lead_restored -> check_first), NOT ready
    const restored = service.restoreOpening(participantA, larkspurStock.recordId, {
      operationKey: parseOperationKey('op_restore_larkspur_stock'),
    });
    expect(restored.status).toBe('check_first');
    expect(restored.isVerifiedOpening).toBe(false);

    // Explicit fresh check makes it ready again
    const rechecked = service.recheckOpening(participantA, larkspurStock.recordId, {
      operationKey: parseOperationKey('op_recheck_restored'),
    });
    expect(rechecked.status).toBe('ready');
    expect(rechecked.isVerifiedOpening).toBe(true);
  });

  it('snapshots all ready jobs by default, excludes check_first and later discoveries, handles Not now, Dismiss, Undo, next batch, single-job scope, empty block, and bound handoff with no simulation authorization', () => {
    const { service, catalog } = createHarness();
    service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_snap_seed'),
    });

    // Dismiss Hollis Foods so we have exact 3 ready + 2 check_first
    const initial = service.listOpenings(participantA);
    const hollis = initial.openings.find(
      (o) => o.postingId === parsePostingId('hollis-courtesy-clerk'),
    );
    expect(hollis).toBeDefined();
    if (hollis !== undefined) {
      service.dismissOpening(participantA, hollis.recordId, {
        operationKey: parseOperationKey('op_dismiss_hollis'),
      });
    }

    // Create Batch Snapshot 1 -> includes all 3 ready jobs, lists 2 check_first exclusions
    const snap1 = service.createReadySetSnapshot(participantA, {
      scope: 'batch',
      operationKey: parseOperationKey('op_create_snap_1'),
    });
    expect(snap1.scope).toBe('batch');
    expect(snap1.version).toBe(1);
    expect(snap1.status).toBe('draft');
    expect(snap1.includedCount).toBe(3);
    expect(snap1.excludedCount).toBe(2);
    expect(snap1.authorization.authorizesCompletion).toBe(false);
    expect(snap1.authorization.authorizesSimulation).toBe(false);

    // Later discovery added AFTER snapshot creation NEVER enters snap1
    catalog.upsertPosting({
      postingId: parsePostingId('later-found-warehouse'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Warehouse Picker',
      employer: 'Riverfront Supply',
      location: 'Spokane, WA',
      paySummary: '$20 an hour',
      description: 'Newly discovered warehouse role.',
      roleTags: ['warehouse associate', 'stock associate'],
      siteDisplay: 'riverfrontsupply.example/jobs',
      formPath: '/jobs/later-found-warehouse/apply',
      destinationUrl: 'https://riverfrontsupply.example/jobs/later-found-warehouse/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 20,
        hourlyPayMax: 20,
        workplaceType: 'in_person',
        schedule: 'Mon to Fri, days',
        overnightShifts: false,
        sundayShifts: false,
        relocationRequired: false,
      },
      updatedAt: '2026-12-22T20:00:00.000Z',
      lastVerifiedAt: '2026-12-22T20:00:00.000Z',
      syntheticOnly: true,
    });
    service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_later_discovery'),
    });

    const reloadedSnap1 = service.getReadySetSnapshot(participantA, snap1.id);
    expect(reloadedSnap1.includedCount).toBe(3);
    expect(
      reloadedSnap1.included.some((i) => i.postingId === parsePostingId('later-found-warehouse')),
    ).toBe(false);

    const [job0, job1, job2] = reloadedSnap1.included;
    if (job0 === undefined || job1 === undefined || job2 === undefined) {
      throw new Error('Expected 3 included items');
    }

    // Mark job0 "Not now" -> stays in Openings for next batch, version increments to 2
    const v2 = service.updateReadySetSnapshotItem(participantA, snap1.id, {
      expectedVersion: 1,
      recordId: job0.recordId,
      action: 'not_now',
      operationKey: parseOperationKey('op_not_now_0'),
    });
    expect(v2.version).toBe(2);
    expect(v2.includedCount).toBe(2);
    expect(v2.leftOutCount).toBe(1);
    expect(v2.selectionHash).not.toBe(snap1.selectionHash);

    // Stale version update is rejected
    expect(() =>
      service.updateReadySetSnapshotItem(participantA, snap1.id, {
        expectedVersion: 1,
        recordId: job1.recordId,
        action: 'not_now',
        operationKey: parseOperationKey('op_stale_ver'),
      }),
    ).toThrow(OpeningsError);

    // Mark job1 "Dismiss job", then Undo -> restores via fresh check, then Dismiss again
    const v3 = service.updateReadySetSnapshotItem(participantA, snap1.id, {
      expectedVersion: 2,
      recordId: job1.recordId,
      action: 'dismiss_job',
      operationKey: parseOperationKey('op_dismiss_1'),
    });
    expect(v3.version).toBe(3);
    expect(v3.includedCount).toBe(1);
    expect(service.getOpeningDetail(participantA, job1.recordId).status).toBe('dismissed');

    const v4 = service.updateReadySetSnapshotItem(participantA, snap1.id, {
      expectedVersion: 3,
      recordId: job1.recordId,
      action: 'undo',
      operationKey: parseOperationKey('op_undo_1'),
    });
    expect(v4.version).toBe(4);
    expect(v4.includedCount).toBe(2);
    expect(service.getOpeningDetail(participantA, job1.recordId).status).toBe('ready');

    // Remove remaining two jobs to verify empty selection is blocked on finalize
    const v5 = service.updateReadySetSnapshotItem(participantA, snap1.id, {
      expectedVersion: 4,
      recordId: job1.recordId,
      action: 'dismiss_job',
      operationKey: parseOperationKey('op_dismiss_1_again'),
    });
    expect(v5.version).toBe(5);
    expect(v5.includedCount).toBe(1);
    const v6 = service.updateReadySetSnapshotItem(participantA, snap1.id, {
      expectedVersion: 5,
      recordId: job2.recordId,
      action: 'not_now',
      operationKey: parseOperationKey('op_not_now_2'),
    });
    expect(v6.includedCount).toBe(0);

    try {
      service.finalizeReadySetSnapshot(participantA, snap1.id, {
        expectedVersion: 6,
        operationKey: parseOperationKey('op_finalize_empty'),
      });
      expect.unreachable('Expected EMPTY_SELECTION error');
    } catch (error) {
      expect(error).toBeInstanceOf(OpeningsError);
      expect((error as OpeningsError).code).toBe('EMPTY_SELECTION');
    }

    // Undo job2 so 1 job is included, then finalize
    const v7 = service.updateReadySetSnapshotItem(participantA, snap1.id, {
      expectedVersion: 6,
      recordId: job2.recordId,
      action: 'undo',
      operationKey: parseOperationKey('op_undo_2'),
    });
    expect(v7.includedCount).toBe(1);

    const finalized = service.finalizeReadySetSnapshot(participantA, snap1.id, {
      expectedVersion: 7,
      operationKey: parseOperationKey('op_finalize_ok'),
    });
    expect(finalized.status).toBe('reviewed');
    expect(finalized.version).toBe(8);
    expect(finalized.includedCount).toBe(1);
    expect(finalized.authorization.authorizesFillingHandoff).toBe(true);
    expect(finalized.authorization.authorizesCompletion).toBe(false);
    expect(finalized.authorization.authorizesSimulation).toBe(false);
    expect(finalized.handoffPrompt).toContain(snap1.id);
    expect(finalized.handoffPrompt).toContain('v8');

    // Slice 9 handoff lookup validates owner & exact version
    const handoff = service.getReviewedSnapshotForHandoff(participantA, snap1.id, 8);
    expect(handoff.selectionHash).toBe(finalized.selectionHash);
    expect(() => service.getReviewedSnapshotForHandoff(participantB, snap1.id, 8)).toThrow(
      OpeningsError,
    );

    // Next batch includes job0 ("Not now"), job2, and the later discovery — but NOT dismissed job1!
    const nextBatch = service.createReadySetSnapshot(participantA, {
      scope: 'batch',
      operationKey: parseOperationKey('op_next_batch'),
    });
    const nextBatchIds = nextBatch.included.map((i) => i.postingId);
    expect(nextBatchIds).toContain(job0.postingId);
    expect(nextBatchIds).toContain(job2.postingId);
    expect(nextBatchIds).toContain(parsePostingId('later-found-warehouse'));
    expect(nextBatchIds).not.toContain(job1.postingId);

    // Single-job scope stays strictly narrow to 1 job
    const singleSnap = service.createReadySetSnapshot(participantA, {
      scope: 'single',
      recordId: job0.recordId,
      operationKey: parseOperationKey('op_single_narrow'),
    });
    expect(singleSnap.scope).toBe('single');
    expect(singleSnap.includedCount).toBe(1);
    expect(singleSnap.excludedCount).toBe(0);
    expect(singleSnap.included[0]?.recordId).toBe(job0.recordId);
  });

  it('rechecks preferences and catalog changes on snapshot creation and blocks stale finalization', () => {
    const { service, profileReader, catalog } = createHarness();
    service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_pref_seed'),
    });

    // Raise minimum pay from $19 to $21 -> Northgate ($19-$22) and Larkspur ($20.50) and Hollis ($19) no longer pass!
    profileReader.setProfile({
      ...createDefaultFixtureProfile(participantA.participantId),
      profileVersion: 'prof_v2_higher_pay',
      mustHaves: ['At least $21 an hour', 'No overnight shifts', 'No Sundays'],
    });

    const snap = service.createReadySetSnapshot(participantA, {
      scope: 'batch',
      operationKey: parseOperationKey('op_snap_after_pref_change'),
    });
    // Only Cascade Bottle Supply ($21 an hour) passes fresh check!
    expect(snap.includedCount).toBe(1);
    expect(snap.included[0]?.postingId).toBe(parsePostingId('cascade-warehouse-associate'));
    expect(snap.excludedCount).toBeGreaterThanOrEqual(4);

    // Now close Cascade Bottle Supply before finalize -> finalize MUST reject with SNAPSHOT_STALE!
    const cascade = catalog.getPostingById(parsePostingId('cascade-warehouse-associate'));
    if (cascade === null) {
      throw new Error('Expected Cascade posting');
    }
    catalog.upsertPosting({
      ...cascade,
      postingVersion: 'v2',
      state: 'closed',
    });

    try {
      service.finalizeReadySetSnapshot(participantA, snap.id, {
        expectedVersion: snap.version,
        operationKey: parseOperationKey('op_finalize_closed_posting'),
      });
      expect.unreachable('Expected SNAPSHOT_STALE');
    } catch (error) {
      expect(error).toBeInstanceOf(OpeningsError);
      expect((error as OpeningsError).code).toBe('SNAPSHOT_STALE');
    }
  });

  it('enforces WebSessionGuard, CSRF, no-store, scoped ProfileService adapter, cross-owner isolation, and Answers coexistence over HTTP', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tapjob-openings-http-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'http.sqlite');

    httpApp = await createApp({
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
    await httpApp.listen(0, '127.0.0.1');
    const baseUrl = await httpApp.getUrl();

    // 1. Unauthenticated requests fail closed with 401 and Cache-Control: no-store
    const unauthList = await request(baseUrl).get('/api/openings').expect(401);
    expect(unauthList.headers['cache-control']).toBe('no-store');

    const unauthSearch = await request(baseUrl)
      .post('/api/openings/search')
      .send({ operationKey: 'op_unauth_search' })
      .expect(401);
    expect(unauthSearch.headers['cache-control']).toBe('no-store');

    const unauthSnap = await request(baseUrl)
      .post('/api/openings/snapshots')
      .send({ scope: 'batch', operationKey: 'op_unauth_snap' })
      .expect(401);
    expect(unauthSnap.headers['cache-control']).toBe('no-store');

    // 2. Sign in operator and invite two participants (Renee + Jordan)
    const operator = await signInWithFakeGoogle(baseUrl, {
      googleSub: 'fake-sub-operator-dana',
      email: 'dana.whitfield@example.com',
      displayName: 'Dana Whitfield',
    });
    const renee = await createInvitedParticipant(
      operator,
      baseUrl,
      {
        googleSub: 'fake-sub-renee-openings',
        email: 'renee.openings@example.com',
        displayName: 'Renee Calloway',
      },
      'op_inv_renee_openings',
    );
    const jordan = await createInvitedParticipant(
      operator,
      baseUrl,
      {
        googleSub: 'fake-sub-jordan-openings',
        email: 'jordan.openings@example.com',
        displayName: 'Jordan Lee',
      },
      'op_inv_jordan_openings',
    );

    // 3. Missing CSRF token on write fails closed with 403 and no-store
    const missingCsrfRes = await renee.agent
      .post('/api/openings/search')
      .set('Origin', renee.origin)
      .send({ operationKey: 'op_http_no_csrf' })
      .expect(403);
    expect(missingCsrfRes.headers['cache-control']).toBe('no-store');

    // 4. Incomplete profile: GET /api/openings returns profileSetupComplete: false; mutations return 422 PROFILE_INCOMPLETE
    const incompleteListRes = await renee.agent.get('/api/openings').expect(200);
    expect(incompleteListRes.headers['cache-control']).toBe('no-store');
    const incompleteList = parseOpeningListResponse(incompleteListRes.body);
    expect(incompleteList.profileSetupComplete).toBe(false);
    expect(incompleteList.profile).toBeNull();
    expect(incompleteList.openings).toEqual([]);

    const incompleteSearchRes = await renee.agent
      .post('/api/openings/search')
      .set('Origin', renee.origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({ operationKey: 'op_http_incomplete_search' })
      .expect(422);
    expect(openingsApiErrorPayloadSchema.parse(incompleteSearchRes.body).code).toBe(
      'PROFILE_INCOMPLETE',
    );

    // 5. Complete Renee's profile with skipped roles -> ProfileServiceProfileReader yields truthful roleInferenceMode
    await completeParticipantProfile(renee, {
      firstName: 'Renee',
      experienceSummary: 'Four years stocking shelves and receiving freight in Spokane.',
      desiredRoles: '',
      skipRoles: true,
      mustHaves: ['At least $19 an hour', 'No overnight shifts', 'No Sundays'],
      prefix: 'op_prof_renee',
    });

    const blankRolesSearchRes = await renee.agent
      .post('/api/openings/search')
      .set('Origin', renee.origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({ operationKey: 'op_http_blank_roles' })
      .expect(200);
    expect(blankRolesSearchRes.headers['cache-control']).toBe('no-store');
    const blankRolesParsed = parseSearchOpeningsResult(blankRolesSearchRes.body);
    expect(blankRolesParsed.roleInferenceRequired).toBe(true);
    expect(blankRolesParsed.roleInferencePrompt).toContain('from your experience');
    expect(blankRolesParsed.roleInferencePrompt).not.toContain('résumé');
    expect(blankRolesParsed.roleInferencePrompt).toContain('stocking shelves');

    // Update Renee's roles through ProfileService, then search controlled catalog
    await renee.agent
      .put('/api/profile/steps/roles')
      .set('Origin', renee.origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'roles',
        desiredRoles: 'Stock associate, cashier, warehouse associate, receiving clerk',
        skipped: false,
        operationKey: 'op_prof_renee_roles_set',
      })
      .expect(200);

    const searchHttpRes = await renee.agent
      .post('/api/openings/search')
      .set('Origin', renee.origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({ operationKey: 'op_http_search_1' })
      .expect(200);
    expect(searchHttpRes.headers['cache-control']).toBe('no-store');
    const searchParsed = parseSearchOpeningsResult(searchHttpRes.body);
    expect(searchParsed.counts.ready).toBe(4);
    expect(searchParsed.authorizesApplication).toBe(false);

    // Reject unknown destination URL over HTTP
    const badUrlRes = await renee.agent
      .post('/api/openings/search')
      .set('Origin', renee.origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        operationKey: 'op_http_bad_url',
        candidateUrls: ['https://unknown.example/apply'],
      })
      .expect(422);
    expect(openingsApiErrorPayloadSchema.parse(badUrlRes.body).code).toBe('UNKNOWN_DESTINATION');

    // Create & finalize batch snapshot over HTTP
    const snapHttpRes = await renee.agent
      .post('/api/openings/snapshots')
      .set('Origin', renee.origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({ scope: 'batch', operationKey: 'op_http_snap_1' })
      .expect(201);
    expect(snapHttpRes.headers['cache-control']).toBe('no-store');
    const snapParsed = parseReadySetSnapshot(snapHttpRes.body);
    expect(snapParsed.includedCount).toBe(4);

    const finalizeHttpRes = await renee.agent
      .post(`/api/openings/snapshots/${snapParsed.id}/finalize`)
      .set('Origin', renee.origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({ expectedVersion: 1, operationKey: 'op_http_snap_fin_1' })
      .expect(200);
    const finalizeParsed = parseReadySetSnapshot(finalizeHttpRes.body);
    expect(finalizeParsed.status).toBe('reviewed');
    expect(finalizeParsed.authorization.authorizesCompletion).toBe(false);
    expect(finalizeParsed.authorization.authorizesSimulation).toBe(false);

    // 6. Cross-owner isolation: Jordan cannot see Renee's openings or snapshot over HTTP
    const jordanList = parseOpeningListResponse((await jordan.agent.get('/api/openings').expect(200)).body);
    expect(jordanList.openings).toEqual([]);
    await jordan.agent.get(`/api/openings/snapshots/${snapParsed.id}`).expect(404);
    const firstRecordId = snapParsed.included[0]?.recordId;
    expect(firstRecordId).toBeDefined();
    if (firstRecordId !== undefined) {
      await jordan.agent.get(`/api/openings/${firstRecordId}`).expect(404);
    }

    // 7. Coexistence with Saved Answers in the same SQLite database and session
    const ansRes = await renee.agent
      .post('/api/answers/submit')
      .set('Origin', renee.origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        question: 'Are you available to work Saturdays?',
        value: 'Yes, daytime shifts',
        save: true,
        operationKey: 'op_http_coexist_answer',
      })
      .expect(200);
    expect(parseSubmitAnswerResponse(ansRes.body).persisted).toBe(true);

    // Renee's finalized snapshot remains intact and readable after Answers write
    const recheckSnap = parseReadySetSnapshot(
      (await renee.agent.get(`/api/openings/snapshots/${snapParsed.id}`).expect(200)).body,
    );
    expect(recheckSnap.status).toBe('reviewed');
    expect(recheckSnap.includedCount).toBe(4);
  });

  it('keeps harmless repeat searches from invalidating unchanged draft snapshots, revalidates reviewed handoffs, supersedes older reviews, and prevents stale facts on undo', () => {
    const { service, catalog, profileReader, clock } = createHarness('2026-12-22T20:00:00.000Z');
    service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_rev_seed'),
    });

    const draft1 = service.createReadySetSnapshot(participantA, {
      scope: 'batch',
      operationKey: parseOperationKey('op_rev_draft_1'),
    });
    expect(draft1.includedCount).toBe(4);
    const targetItem = draft1.included.find(
      (i) => i.postingId === parsePostingId('larkspur-stock-associate'),
    );
    if (targetItem === undefined) {
      throw new Error('Expected larkspur item');
    }

    // Harmless repeat search with a later discovery neither joins draft1 nor invalidates draft1!
    catalog.upsertPosting({
      postingId: parsePostingId('harmless-later-find'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Stock Clerk',
      employer: 'Maple Market',
      location: 'Spokane, WA',
      paySummary: '$20 an hour',
      description: 'Daytime stock clerk.',
      roleTags: ['stock associate'],
      siteDisplay: 'maplemarket.example/jobs',
      formPath: '/jobs/harmless-later-find/apply',
      destinationUrl: 'https://maplemarket.example/jobs/harmless-later-find/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 20,
        hourlyPayMax: 20,
        workplaceType: 'in_person',
        schedule: 'Mon to Fri, days',
        overnightShifts: false,
        sundayShifts: false,
        relocationRequired: false,
      },
      updatedAt: '2026-12-22T20:00:00.000Z',
      lastVerifiedAt: '2026-12-22T20:00:00.000Z',
      syntheticOnly: true,
    });
    service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_harmless_repeat_search'),
    });

    // Even an explicit incidental recheck that bumps record.revision on an unchanged ready posting
    // allows finalizing draft1 and transactionally binds the actual current revision!
    const recheckedTarget = service.recheckOpening(participantA, targetItem.recordId, {
      operationKey: parseOperationKey('op_incidental_recheck'),
    });
    expect(recheckedTarget.recordRevision).toBeGreaterThan(targetItem.recordRevision);

    const finalized1 = service.finalizeReadySetSnapshot(participantA, draft1.id, {
      expectedVersion: draft1.version,
      operationKey: parseOperationKey('op_fin_after_harmless'),
    });
    expect(finalized1.status).toBe('reviewed');
    expect(finalized1.includedCount).toBe(4);
    expect(
      finalized1.included.find((i) => i.recordId === targetItem.recordId)?.recordRevision,
    ).toBe(recheckedTarget.recordRevision);

    // Reviewed handoff passes while valid, then rejects when superseded by a newer reviewed snapshot
    expect(service.getReviewedSnapshotForHandoff(participantA, finalized1.id, finalized1.version).id).toBe(
      finalized1.id,
    );

    const draft2 = service.createReadySetSnapshot(participantA, {
      scope: 'batch',
      operationKey: parseOperationKey('op_rev_draft_2'),
    });

    // Mark Larkspur Not now, mutate Larkspur's pay & version in catalog, then Undo ->
    // Undo MUST update displayed facts consistently and exclude (requiring fresh review), never keeping stale pay with v2!
    const larkspurInDraft2 = draft2.included.find(
      (i) => i.postingId === parsePostingId('larkspur-stock-associate'),
    );
    if (larkspurInDraft2 === undefined) {
      throw new Error('Expected larkspur in draft2');
    }
    const afterNotNow = service.updateReadySetSnapshotItem(participantA, draft2.id, {
      expectedVersion: draft2.version,
      recordId: larkspurInDraft2.recordId,
      action: 'not_now',
      operationKey: parseOperationKey('op_draft2_not_now'),
    });

    const larkspurCatalog = catalog.getPostingById(parsePostingId('larkspur-stock-associate'));
    if (larkspurCatalog === null) {
      throw new Error('Expected larkspur catalog entry');
    }
    catalog.upsertPosting({
      ...larkspurCatalog,
      postingVersion: 'v2',
      paySummary: '$22.50 an hour',
      facts: { ...larkspurCatalog.facts, hourlyPayMin: 22.5, hourlyPayMax: 22.5 },
    });

    const afterUndoChanged = service.updateReadySetSnapshotItem(participantA, draft2.id, {
      expectedVersion: afterNotNow.version,
      recordId: larkspurInDraft2.recordId,
      action: 'undo',
      operationKey: parseOperationKey('op_draft2_undo_changed'),
    });
    const excludedLarkspur = afterUndoChanged.excluded.find(
      (i) => i.recordId === larkspurInDraft2.recordId,
    );
    expect(excludedLarkspur).toBeDefined();
    expect(excludedLarkspur?.postingVersion).toBe('v2');
    expect(excludedLarkspur?.paySummary).toBe('$22.50 an hour');
    expect(afterUndoChanged.included.some((i) => i.recordId === larkspurInDraft2.recordId)).toBe(
      false,
    );

    // Finalizing draft2 supersedes finalized1
    const finalized2 = service.finalizeReadySetSnapshot(participantA, draft2.id, {
      expectedVersion: afterUndoChanged.version,
      operationKey: parseOperationKey('op_fin_draft_2'),
    });
    expect(finalized2.status).toBe('reviewed');
    expect(service.getReadySetSnapshot(participantA, finalized1.id).status).toBe('superseded');
    expect(() =>
      service.getReviewedSnapshotForHandoff(participantA, finalized1.id, finalized1.version),
    ).toThrow(OpeningsError);

    // Revalidation of finalized2 rejects when owner profile changes or evidence goes stale
    profileReader.setProfile({
      ...createDefaultFixtureProfile(participantA.participantId),
      profileVersion: 'prof_v_drifted',
    });
    expect(() =>
      service.getReviewedSnapshotForHandoff(participantA, finalized2.id, finalized2.version),
    ).toThrow(OpeningsError);

    profileReader.setProfile(createDefaultFixtureProfile(participantA.participantId));
    clock.setNow('2026-12-24T12:00:00.000Z'); // > 24h stale
    expect(() =>
      service.getReviewedSnapshotForHandoff(participantA, finalized2.id, finalized2.version),
    ).toThrow(OpeningsError);
  });

  it('enforces restore-only-dismissed, pre-mutation replay, 240-char must-haves, all-or-nothing rollback, and independent SQLite connection reads', () => {
    const { connection, records, service, profileReader, catalog, clock, dbPath } = createHarness(
      '2026-12-22T20:00:00.000Z',
    );

    // Max-length 240-char must-have validates before commit and reads back cleanly
    const maxLenRule = 'Must have indoor climate-controlled workspace within walking distance of bus stop '.repeat(3).trim().slice(0, 240);
    profileReader.setProfile({
      ...createDefaultFixtureProfile(participantA.participantId),
      profileVersion: 'prof_240',
      mustHaves: ['At least $19 an hour', maxLenRule],
    });
    const maxLenSearch = service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_maxlen_search'),
    });
    expect(maxLenSearch.saved.length).toBeGreaterThan(0);
    expect(service.listOpenings(participantA).openings[0]?.ruleChecks[1]?.label.length).toBeLessThanOrEqual(
      120,
    );

    // Replay returns exact original result even after profile & time mutate
    profileReader.setProfile(createDefaultFixtureProfile(participantA.participantId));
    clock.setNow('2026-12-23T01:00:00.000Z');
    const replayedSearch = service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_maxlen_search'),
    });
    expect(replayedSearch.searchId).toBe(maxLenSearch.searchId);
    expect(replayedSearch.profileVersion).toBe('prof_240');

    // Recheck one opening to ready, then verify restoring a non-dismissed opening fails with INVALID_TRANSITION
    const active = service.listOpenings(participantA).openings[0];
    if (active === undefined) {
      throw new Error('Expected an active opening');
    }
    const readyOpening = service.recheckOpening(participantA, active.recordId, {
      operationKey: parseOperationKey('op_make_ready_for_restore_check'),
    });
    expect(readyOpening.status).toBe('ready');

    try {
      service.restoreOpening(participantA, readyOpening.recordId, {
        operationKey: parseOperationKey('op_invalid_restore_ready'),
      });
      expect.unreachable('Expected INVALID_TRANSITION');
    } catch (error) {
      expect(error).toBeInstanceOf(OpeningsError);
      expect((error as OpeningsError).code).toBe('INVALID_TRANSITION');
    }
    // Non-dismissed opening evaluation was untouched
    expect(service.getOpeningDetail(participantA, readyOpening.recordId).isVerifiedOpening).toBe(
      true,
    );

    // All-or-nothing rollback: force a SQLite failure in opening_evaluations AFTER RecordsService writes
    connection.db.exec(`
      CREATE TRIGGER fail_eval_update
      BEFORE UPDATE ON opening_evaluations
      BEGIN
        SELECT RAISE(ABORT, 'simulated evaluation write failure');
      END;
    `);
    const revBeforeFail = records.getRecordById(
      participantA.participantId,
      readyOpening.recordId,
    )?.revision;
    expect(() =>
      service.dismissOpening(participantA, readyOpening.recordId, {
        operationKey: parseOperationKey('op_dismiss_rollback_test'),
      }),
    ).toThrow(/simulated evaluation write failure/);
    connection.db.exec(`DROP TRIGGER fail_eval_update;`);

    // RecordsService transition was rolled back atomically along with opening_evaluations!
    const recordAfterRollback = records.getRecordById(
      participantA.participantId,
      readyOpening.recordId,
    );
    expect(recordAfterRollback?.status).toBe('ready');
    expect(recordAfterRollback?.revision).toBe(revBeforeFail);

    // Independent SQLite connection sees committed state and truthfully flags staleness when clock ages > 24h
    const conn2 = openSqliteDatabase(dbPath);
    openConnections.push(conn2);
    const agedClock = new ControllableClock('2026-12-25T10:00:00.000Z');
    const service2 = new OpeningsService(
      conn2,
      new RecordsService(conn2),
      profileReader,
      catalog,
      agedClock,
      DEFAULT_FRESHNESS_WINDOW_MS,
    );
    const agedRead = service2.getOpeningDetail(participantA, readyOpening.recordId);
    expect(agedRead.freshness).toBe('stale');
    expect(agedRead.isVerifiedOpening).toBe(false);
  });

  it('aligns ProfileService adapter with all max Profile limits (255-char resume filename, 500-char prose roles), avoids raw Zod errors, and keeps prose out of exact role matching', async () => {
    expect(parseDesiredRolesText('Stock associate, cashier; warehouse associate\nreceiving clerk')).toEqual([
      'Stock associate',
      'cashier',
      'warehouse associate',
      'receiving clerk',
    ]);
    expect(
      parseDesiredRolesText(
        'I do not want cashier work and prefer a steady daytime job near Spokane where I can use a pallet jack',
      ),
    ).toEqual([]);

    const dir = mkdtempSync(join(tmpdir(), 'tapjob-openings-maxprofile-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'maxprofile.sqlite');

    httpApp = await createApp({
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
    await httpApp.listen(0, '127.0.0.1');
    const baseUrl = await httpApp.getUrl();

    const operator = await signInWithFakeGoogle(baseUrl, {
      googleSub: 'fake-sub-operator-dana',
      email: 'dana.whitfield@example.com',
      displayName: 'Dana Whitfield',
    });
    const maxUser = await createInvitedParticipant(
      operator,
      baseUrl,
      {
        googleSub: 'fake-sub-max-profile-user',
        email: 'max.profile@example.com',
        displayName: 'Max Profile',
      },
      'op_inv_max_profile',
    );

    const headers = { Origin: maxUser.origin, [CSRF_HEADER_NAME]: maxUser.csrfToken };
    const maxFirstName = 'R'.repeat(80);
    const maxResumeFilename = `${'r'.repeat(251)}.pdf`; // exact 255 chars (MAX_RESUME_FILENAME_LENGTH)
    expect(maxResumeFilename).toHaveLength(255);
    const maxExperience = 'Stocking shelves and unloading daytime freight in Spokane. '.repeat(69).trim().slice(0, 4000);
    const maxProseRoles = (
      'I do not want cashier work and prefer a calm daytime position near Spokane without commas ' +
      'using my organizing skills '.repeat(16)
    )
      .trim()
      .slice(0, 500);
    expect(maxProseRoles).toHaveLength(500);
    const maxLocation = `Spokane, WA ${'x'.repeat(148)}`;
    expect(maxLocation).toHaveLength(160);
    const maxMustHave = `Must have ${'m'.repeat(230)}`;
    expect(maxMustHave).toHaveLength(240);

    await maxUser.agent
      .put('/api/profile/steps/name')
      .set(headers)
      .send({ step: 'name', firstName: maxFirstName, operationKey: 'op_max_name' })
      .expect(200);

    const minimalPdf = Buffer.from(
      '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
      'utf8',
    );
    await maxUser.agent
      .post('/api/profile/resume')
      .set(headers)
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent(maxResumeFilename))
      .set('X-Tapjob-Operation-Key', 'op_max_resume')
      .set('X-Tapjob-Mode', 'setup')
      .send(minimalPdf)
      .expect(200);

    await maxUser.agent
      .put('/api/profile/steps/experience')
      .set(headers)
      .send({ step: 'experience', experienceSummary: maxExperience, operationKey: 'op_max_exp' })
      .expect(200);

    await maxUser.agent
      .put('/api/profile/steps/roles')
      .set(headers)
      .send({
        step: 'roles',
        desiredRoles: maxProseRoles,
        skipped: false,
        operationKey: 'op_max_roles',
      })
      .expect(200);

    await maxUser.agent
      .put('/api/profile/steps/location')
      .set(headers)
      .send({
        step: 'location',
        location: maxLocation,
        workplaceModes: ['in_person'],
        relocation: 'no',
        operationKey: 'op_max_loc',
      })
      .expect(200);

    await maxUser.agent
      .put('/api/profile/steps/musts')
      .set(headers)
      .send({
        step: 'musts',
        mustHaves: ['At least $19 an hour', maxMustHave],
        skipped: false,
        operationKey: 'op_max_musts',
      })
      .expect(200);

    // Reading /api/openings with max-length Profile fields succeeds (200, never 400!)
    const listRes = await maxUser.agent.get('/api/openings').expect(200);
    const listParsed = parseOpeningListResponse(listRes.body);
    expect(listParsed.profileSetupComplete).toBe(true);
    expect(listParsed.profile?.resumeFilename).toBe(maxResumeFilename);
    expect(listParsed.profile?.desiredRoles).toEqual([]);
    expect(listParsed.profile?.desiredRolesText).toBe(maxProseRoles);

    // Searching does NOT treat 500-char prose mentioning "cashier" as a verified exact role;
    // instead it prompts for role inference truthfully using their note and 255-char résumé.
    const searchRes = await maxUser.agent
      .post('/api/openings/search')
      .set(headers)
      .send({ operationKey: 'op_max_search_prose' })
      .expect(200);
    const searchParsed = parseSearchOpeningsResult(searchRes.body);
    expect(searchParsed.roleInferenceRequired).toBe(true);
    expect(searchParsed.saved).toEqual([]);
    expect(searchParsed.roleInferencePrompt).toContain('free-form text');
    expect(searchParsed.roleInferencePrompt).toContain(maxResumeFilename);

    // Invalid API payloads return plain user-facing validation errors without raw Zod JSON internals
    const badRes = await maxUser.agent
      .post('/api/openings/search')
      .set(headers)
      .send({ operationKey: 'bad key with spaces!!' })
      .expect(400);
    const badErr = openingsApiErrorPayloadSchema.parse(badRes.body);
    expect(badErr.code).toBe('VALIDATION_ERROR');
    expect(badErr.message).not.toContain('[{');
    expect(badErr.message).not.toContain('invalid_format');
  });

  it('stamps authentic live verification time across UTC midnight and long uptime while keeping saved reads and intentionally stale fixtures stale', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tapjob-openings-uptime-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'uptime.sqlite');
    const connection = openSqliteDatabase(dbPath);
    openConnections.push(connection);

    const clock = new ControllableClock('2026-12-23T01:00:00.000Z');
    const records = new RecordsService(connection);
    const profileReader = new InMemoryProfileReader([
      createDefaultFixtureProfile(participantA.participantId),
    ]);
    // Normal in-process default provider with live verification on trusted static fixtures
    const catalog = new InMemoryControlledCatalog(
      createDefaultControlledCatalogPostings(DEFAULT_STATIC_FIXTURE_UPDATED_AT),
      { clock, liveVerification: true },
    );

    // Add an intentionally stale synthetic fixture (pinned timestamp, NOT live-verified)
    catalog.upsertPosting({
      postingId: parsePostingId('pinned-stale-stock-clerk'),
      postingVersion: 'v1',
      state: 'open',
      title: 'Stock Clerk',
      employer: 'Old Mill Supply',
      location: 'Spokane, WA',
      paySummary: '$20 an hour',
      description: 'Intentionally stale synthetic fixture.',
      roleTags: ['stock associate'],
      siteDisplay: 'oldmillsupply.example/jobs',
      formPath: '/jobs/pinned-stale-stock-clerk/apply',
      destinationUrl: 'https://oldmillsupply.example/jobs/pinned-stale-stock-clerk/apply',
      source: 'controlled_catalog',
      facts: {
        hourlyPayMin: 20,
        hourlyPayMax: 20,
        workplaceType: 'in_person',
        schedule: 'Mon to Fri, days',
        overnightShifts: false,
        sundayShifts: false,
        relocationRequired: false,
      },
      updatedAt: '2026-12-18T00:00:00.000Z',
      lastVerifiedAt: '2026-12-18T00:00:00.000Z',
      syntheticOnly: true,
    });

    const service = new OpeningsService(
      connection,
      records,
      profileReader,
      catalog,
      clock,
      DEFAULT_FRESHNESS_WINDOW_MS,
    );

    const initialSearch = service.searchAndSaveOpenings(participantA, {
      operationKey: parseOperationKey('op_uptime_search_day1'),
    });
    const larkspur = initialSearch.saved.find(
      (o) => o.postingId === parsePostingId('larkspur-stock-associate'),
    );
    const pinnedStale = initialSearch.saved.find(
      (o) => o.postingId === parsePostingId('pinned-stale-stock-clerk'),
    );
    expect(larkspur?.status).toBe('ready');
    expect(larkspur?.checkedAt).toBe('2026-12-23T01:00:00.000Z');
    expect(pinnedStale?.status).toBe('check_first');
    expect(pinnedStale?.freshness).toBe('stale');
    if (larkspur === undefined || pinnedStale === undefined) {
      throw new Error('Expected both larkspur and pinnedStale');
    }

    // Advance across UTC midnight and > 38 hours of continuous uptime!
    clock.setNow('2026-12-24T15:30:00.000Z');

    // Merely reading the saved evaluation MUST still report stale (never auto-freshen on read)
    const readWhileAged = service.getOpeningDetail(participantA, larkspur.recordId);
    expect(readWhileAged.freshness).toBe('stale');
    expect(readWhileAged.isVerifiedOpening).toBe(false);
    expect(readWhileAged.checkedAt).toBe('2026-12-23T01:00:00.000Z');

    // Explicit recheck checks the trusted static fixture live -> fresh with authentic current time!
    const recheckedLarkspur = service.recheckOpening(participantA, larkspur.recordId, {
      operationKey: parseOperationKey('op_uptime_recheck_day2'),
    });
    expect(recheckedLarkspur.freshness).toBe('fresh');
    expect(recheckedLarkspur.isVerifiedOpening).toBe(true);
    expect(recheckedLarkspur.status).toBe('ready');
    expect(recheckedLarkspur.checkedAt).toBe('2026-12-24T15:30:00.000Z');

    // Intentionally stale fixture STAYS stale even after explicit recheck!
    const recheckedStale = service.recheckOpening(participantA, pinnedStale.recordId, {
      operationKey: parseOperationKey('op_uptime_recheck_stale'),
    });
    expect(recheckedStale.freshness).toBe('stale');
    expect(recheckedStale.isVerifiedOpening).toBe(false);
    expect(recheckedStale.status).toBe('check_first');
  });
});
