import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  authSessionResponseSchema,
  createInvitationResponseSchema,
  MAX_RESUME_PDF_BYTES,
  parseOperationKey,
  parseResumeId,
  profileMutationResponseSchema,
  profileResponseSchema,
  scopedProfileSnapshotSchema,
  startGoogleSignInResponseSchema,
  type AuthenticatedParticipant,
} from '@tapjob/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import {
  CSRF_HEADER_NAME,
  IdentityService,
  REQUESTED_WITH_HEADER_NAME,
} from '../src/identity/index.js';
import { ProfileService, ProfileStoreError } from '../src/profile/index.js';

function buildMinimalValidPdf(marker: string): Buffer {
  // Include binary high-bytes in a PDF comment to verify exact byte preservation without UTF-8 corruption.
  const header = Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1');
  const body = Buffer.from(
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n` +
      `2 0 obj\n<< /Type /Pages /Kids [] /Count 0 /Info (${marker}) >>\nendobj\n` +
      `trailer\n<< /Root 1 0 R >>\n%%EOF\n`,
    'utf8',
  );
  return Buffer.concat([header, body]);
}

function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function getOrigin(baseUrl: string): string {
  return new URL(baseUrl).origin;
}

const completeCallbackSchema = z.object({
  callbackUrl: z.string().min(1),
});

interface SignedInAgent {
  readonly agent: ReturnType<typeof request.agent>;
  readonly csrfToken: string;
  readonly participant: AuthenticatedParticipant;
  readonly email: string;
  readonly origin: string;
}

describe('Profile service, WebSessionGuard/CSRF boundary, private original PDF storage, and scoped reader', () => {
  const tempDirs: string[] = [];
  let app: NestExpressApplication | undefined;

  function createTempDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'tapjob-profile-api-'));
    tempDirs.push(dir);
    return join(dir, 'profile.sqlite');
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

  async function bootApp(existingDbPath?: string) {
    const dbPath = existingDbPath ?? createTempDbPath();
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
    return { app, dbPath, baseUrl, origin: getOrigin(baseUrl) };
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
    const origin = getOrigin(baseUrl);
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
      email: session.email,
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
    if (created.invitePath === null) {
      throw new Error('Expected invitePath for new invitation');
    }
    const token = created.invitePath.split('/').pop();
    if (token === undefined || token.length === 0) {
      throw new Error('Expected invitation token in invitePath');
    }

    return signInWithFakeGoogle(baseUrl, {
      ...person,
      inviteToken: token,
    });
  }

  it('enforces WebSessionGuard (401), CSRF & same-origin checks (403), and session revocation without mutating state', async () => {
    const { app: liveApp, baseUrl, origin } = await bootApp();

    // Unauthenticated requests fail closed with 401 (spoofed headers cannot bypass)
    await request(baseUrl).get('/api/profile').expect(401);
    await request(baseUrl)
      .get('/api/profile')
      .set('x-participant-id', 'part_spoof')
      .set('x-tapjob-test-fixture', 'renee')
      .expect(401);

    const operator = await signInWithFakeGoogle(baseUrl, {
      googleSub: 'fake-sub-operator-dana',
      email: 'dana.whitfield@example.com',
      displayName: 'Dana Whitfield',
    });
    const renee = await createInvitedParticipant(
      operator,
      baseUrl,
      {
        googleSub: 'fake-sub-renee-csrf',
        email: 'renee.calloway@example.com',
        displayName: 'Renee Calloway',
      },
      'op_inv_renee_csrf',
    );

    // Authenticated GET succeeds with Cache-Control: no-store
    const getRes = await renee.agent.get('/api/profile').expect(200);
    expect(getRes.headers['cache-control']).toBe('no-store');
    expect(profileResponseSchema.parse(getRes.body).profile.revision).toBe(0);

    // Missing CSRF token on PUT -> 403 Forbidden without mutating SQLite
    await renee.agent
      .put('/api/profile/steps/name')
      .set('Origin', origin)
      .send({ step: 'name', firstName: 'Blocked', operationKey: 'op_csrf_missing' })
      .expect(403);

    // Missing CSRF token on POST /api/profile/resume -> 403 Forbidden
    await renee.agent
      .post('/api/profile/resume')
      .set('Origin', origin)
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('blocked.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_csrf_pdf')
      .send(buildMinimalValidPdf('Blocked'))
      .expect(403);

    // Cross-site Origin even with valid CSRF -> 403 Forbidden
    await renee.agent
      .put('/api/profile/steps/name')
      .set('Origin', 'https://evil.example')
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({ step: 'name', firstName: 'CrossSite', operationKey: 'op_csrf_origin' })
      .expect(403);

    // Confirm zero DB writes occurred across all 403 rejections
    const afterReject = await renee.agent.get('/api/profile').expect(200);
    expect(profileResponseSchema.parse(afterReject.body).profile.revision).toBe(0);

    // Valid session + Origin + CSRF succeeds with Cache-Control: no-store
    const okRes = await renee.agent
      .put('/api/profile/steps/name')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({ step: 'name', firstName: 'Renee', operationKey: 'op_csrf_ok' })
      .expect(200);
    expect(okRes.headers['cache-control']).toBe('no-store');
    expect(profileMutationResponseSchema.parse(okRes.body).profile.firstName).toBe('Renee');

    // Revoking session immediately causes 401 on subsequent reads & writes
    const identityService = liveApp.get(IdentityService);
    identityService.revokeAllSessionsForParticipant(renee.participant.participantId);
    await renee.agent.get('/api/profile').expect(401);
    await renee.agent
      .put('/api/profile/steps/name')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({ step: 'name', firstName: 'AfterRevoke', operationKey: 'op_after_revoke' })
      .expect(401);
  });

  it('persists setup steps, preserves exact original PDF bytes separately, and enforces pinned reader + second-owner isolation', async () => {
    const { app: liveApp, dbPath, baseUrl, origin } = await bootApp();

    const operator = await signInWithFakeGoogle(baseUrl, {
      googleSub: 'fake-sub-operator-dana',
      email: 'dana.whitfield@example.com',
      displayName: 'Dana Whitfield',
    });
    const renee = await createInvitedParticipant(
      operator,
      baseUrl,
      {
        googleSub: 'fake-sub-renee-1',
        email: 'renee.calloway@example.com',
        displayName: 'Renee Calloway',
      },
      'op_inv_renee_1',
    );
    const alex = await createInvitedParticipant(
      operator,
      baseUrl,
      {
        googleSub: 'fake-sub-alex-1',
        email: 'alex.mercer@example.com',
        displayName: 'Alex Mercer',
      },
      'op_inv_alex_1',
    );

    // 1. Initial GET returns unsaved default without mutating DB
    const initialRes = await renee.agent.get('/api/profile').expect(200);
    expect(initialRes.headers['cache-control']).toBe('no-store');
    const initial = profileResponseSchema.parse(initialRes.body);
    expect(initial.profile.revision).toBe(0);
    expect(initial.profile.currentStep).toBe('name');
    expect(initial.profile.resume).toBeNull();
    expect(initial.account.email).toBe('renee.calloway@example.com');

    // 2. Step 1: Name + idempotent replay (double-tap causes one change)
    const namePayload = {
      step: 'name',
      firstName: 'Renee',
      operationKey: 'op_name_1',
      expectedRevision: 0,
      mode: 'setup',
    };
    const nameRes1 = await renee.agent
      .put('/api/profile/steps/name')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send(namePayload)
      .expect(200);
    const name1 = profileMutationResponseSchema.parse(nameRes1.body);
    expect(name1.replayed).toBe(false);
    expect(name1.profile.revision).toBe(1);
    expect(name1.profile.firstName).toBe('Renee');
    expect(name1.profile.currentStep).toBe('resume');

    const nameRes2 = await renee.agent
      .put('/api/profile/steps/name')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send(namePayload)
      .expect(200);
    const name2 = profileMutationResponseSchema.parse(nameRes2.body);
    expect(name2.replayed).toBe(true);
    expect(name2.profile.revision).toBe(1);

    // Same operationKey with different payload -> 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await renee.agent
      .put('/api/profile/steps/name')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({ ...namePayload, firstName: 'Different' })
      .expect(409);
    expect(conflictRes.body).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });

    // Stale expectedRevision -> 409 STALE_REVISION
    const staleRes = await renee.agent
      .put('/api/profile/steps/name')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'name',
        firstName: 'Renee C.',
        operationKey: 'op_name_stale',
        expectedRevision: 0,
        mode: 'edit',
      })
      .expect(409);
    expect(staleRes.body).toMatchObject({ code: 'STALE_REVISION' });

    // 3. Step 2: Upload original PDF with binary bytes
    const originalPdf = buildMinimalValidPdf('Renee Calloway Original Resume');
    const expectedHash = sha256Hex(originalPdf);

    const uploadRes1 = await renee.agent
      .post('/api/profile/resume')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('Renee-Calloway-Resume.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_pdf_1')
      .set('X-Tapjob-Expected-Revision', '1')
      .set('X-Tapjob-Mode', 'setup')
      .send(originalPdf)
      .expect(200);
    expect(uploadRes1.headers['cache-control']).toBe('no-store');
    const upload1 = profileMutationResponseSchema.parse(uploadRes1.body);
    expect(upload1.replayed).toBe(false);
    expect(upload1.profile.revision).toBe(2);
    expect(upload1.profile.currentStep).toBe('roles');
    expect(upload1.profile.resume).toMatchObject({
      fileName: 'Renee-Calloway-Resume.pdf',
      contentType: 'application/pdf',
      byteSize: originalPdf.byteLength,
      sha256: expectedHash,
    });
    expect(JSON.stringify(uploadRes1.body)).not.toContain('%PDF-');
    expect(JSON.stringify(uploadRes1.body)).not.toContain('JVBERi0');

    // Double-tap upload replay returns original metadata without bumping revision
    const uploadRes2 = await renee.agent
      .post('/api/profile/resume')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('Renee-Calloway-Resume.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_pdf_1')
      .set('X-Tapjob-Expected-Revision', '1')
      .set('X-Tapjob-Mode', 'setup')
      .send(originalPdf)
      .expect(200);
    const upload2 = profileMutationResponseSchema.parse(uploadRes2.body);
    expect(upload2.replayed).toBe(true);
    expect(upload2.profile.revision).toBe(2);
    expect(upload2.profile.resume?.id).toBe(upload1.profile.resume?.id);

    // 4. Complete remaining setup steps: roles (skipped -> infer_from_resume), location, musts
    await renee.agent
      .put('/api/profile/steps/roles')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'roles',
        desiredRoles: '',
        skipped: true,
        operationKey: 'op_roles_1',
        expectedRevision: 2,
        mode: 'setup',
      })
      .expect(200);

    await renee.agent
      .put('/api/profile/steps/location')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'location',
        location: 'Spokane, WA',
        workplaceModes: ['in_person', 'hybrid'],
        relocation: 'maybe',
        operationKey: 'op_loc_1',
        expectedRevision: 3,
        mode: 'setup',
      })
      .expect(200);

    const mustsRes = await renee.agent
      .put('/api/profile/steps/musts')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'musts',
        mustHaves: ['At least $19 an hour', 'No overnight shifts', 'No Sundays'],
        operationKey: 'op_musts_1',
        expectedRevision: 4,
        mode: 'setup',
      })
      .expect(200);
    const completed = profileMutationResponseSchema.parse(mustsRes.body);
    expect(completed.profile.currentStep).toBe('complete');
    expect(completed.profile.setupCompletedAt).not.toBeNull();
    expect(completed.profile.revision).toBe(5);

    // 5. Verify ScopedProfileReader (Slices 7/9) and pinned original PDF reader (Slice 9)
    const profileService = liveApp.get(ProfileService);
    const matchingSnapshot = profileService.readScopedProfile({
      actor: renee.participant,
      targetParticipantId: renee.participant.participantId,
      purpose: 'job_matching',
    });
    expect(matchingSnapshot).not.toBeNull();
    const parsedSnapshot = scopedProfileSnapshotSchema.parse(matchingSnapshot);
    expect(parsedSnapshot.revision).toBe(5);
    expect(parsedSnapshot.roleInferenceMode).toBe('infer_from_resume');
    expect(parsedSnapshot.hasResume).toBe(true);
    expect(parsedSnapshot.mustHaves).toEqual([
      'At least $19 an hour',
      'No overnight shifts',
      'No Sundays',
    ]);
    expect(JSON.stringify(parsedSnapshot)).not.toContain('%PDF-');

    // Cross-user and operator reads are strictly denied!
    expect(() =>
      profileService.readScopedProfile({
        actor: alex.participant,
        targetParticipantId: renee.participant.participantId,
        purpose: 'job_matching',
      }),
    ).toThrow(ProfileStoreError);

    expect(() =>
      profileService.readScopedProfile({
        actor: operator.participant,
        targetParticipantId: renee.participant.participantId,
        purpose: 'form_preparation',
      }),
    ).toThrow(ProfileStoreError);

    // Pinned original PDF reader returns exact byte-for-byte original for owner + resumeId + sha256
    const resumeId = upload1.profile.resume?.id;
    expect(resumeId).toBeDefined();
    if (resumeId === undefined) {
      throw new Error('Expected uploaded resume ID');
    }
    const privatePdf = profileService.readPinnedOriginalResumePdf({
      actor: renee.participant,
      targetParticipantId: renee.participant.participantId,
      purpose: 'verified_form_attempt_attachment',
      expectedResumeId: resumeId,
      expectedSha256: expectedHash,
    });
    expect(privatePdf.bytes.equals(originalPdf)).toBe(true);
    expect(privatePdf.metadata.sha256).toBe(expectedHash);

    // Cross-user & operator PDF access strictly denied!
    expect(() =>
      profileService.readPinnedOriginalResumePdf({
        actor: alex.participant,
        targetParticipantId: renee.participant.participantId,
        purpose: 'verified_form_attempt_attachment',
        expectedResumeId: resumeId,
        expectedSha256: expectedHash,
      }),
    ).toThrow(ProfileStoreError);

    expect(() =>
      profileService.readPinnedOriginalResumePdf({
        actor: operator.participant,
        targetParticipantId: renee.participant.participantId,
        purpose: 'verified_form_attempt_attachment',
        expectedResumeId: resumeId,
        expectedSha256: expectedHash,
      }),
    ).toThrow(ProfileStoreError);

    // Stale expectedResumeId or mismatched/invalid digest is rejected
    expect(() =>
      profileService.readPinnedOriginalResumePdf({
        actor: renee.participant,
        targetParticipantId: renee.participant.participantId,
        purpose: 'verified_form_attempt_attachment',
        expectedResumeId: parseResumeId('res_stale_000000000000'),
        expectedSha256: expectedHash,
      }),
    ).toThrow(ProfileStoreError);

    expect(() =>
      profileService.readPinnedOriginalResumePdf({
        actor: renee.participant,
        targetParticipantId: renee.participant.participantId,
        purpose: 'verified_form_attempt_attachment',
        expectedResumeId: resumeId,
        expectedSha256: '0'.repeat(64),
      }),
    ).toThrow(ProfileStoreError);

    expect(() =>
      profileService.readPinnedOriginalResumePdf({
        actor: renee.participant,
        targetParticipantId: renee.participant.participantId,
        purpose: 'verified_form_attempt_attachment',
        expectedResumeId: resumeId,
        expectedSha256: 'not-a-sha256',
      }),
    ).toThrow(ProfileStoreError);

    // Second participant sees their own clean profile, never Renee's data
    const alexRes = await alex.agent.get('/api/profile').expect(200);
    const alexProfile = profileResponseSchema.parse(alexRes.body);
    expect(alexProfile.profile.participantId).toBe(alex.participant.participantId);
    expect(alexProfile.profile.firstName).toBe('');
    expect(alexProfile.profile.resume).toBeNull();

    // Restart app against same SQLite file to verify durable persistence across restarts
    await liveApp.close();
    const restarted = await bootApp(dbPath);
    const reneeReopened = await signInWithFakeGoogle(restarted.baseUrl, {
      googleSub: 'fake-sub-renee-1',
      email: 'renee.calloway@example.com',
      displayName: 'Renee Calloway',
    });

    const reopenedRes = await reneeReopened.agent.get('/api/profile').expect(200);
    const reopened = profileResponseSchema.parse(reopenedRes.body);
    expect(reopened.profile.revision).toBe(5);
    expect(reopened.profile.firstName).toBe('Renee');
    expect(reopened.profile.resume?.sha256).toBe(expectedHash);

    const reopenedService = restarted.app.get(ProfileService);
    const reopenedPdf = reopenedService.readPinnedOriginalResumePdf({
      actor: reneeReopened.participant,
      targetParticipantId: reneeReopened.participant.participantId,
      purpose: 'verified_form_attempt_attachment',
      expectedResumeId: resumeId,
      expectedSha256: expectedHash,
    });
    expect(reopenedPdf.bytes.equals(originalPdf)).toBe(true);
  });

  it('never marks setup finished on direct/out-of-order final step and reports truthful roleInferenceMode', async () => {
    const { app: liveApp, baseUrl, origin } = await bootApp();
    const operator = await signInWithFakeGoogle(baseUrl, {
      googleSub: 'fake-sub-operator-dana',
      email: 'dana.whitfield@example.com',
      displayName: 'Dana Whitfield',
    });
    const renee = await createInvitedParticipant(
      operator,
      baseUrl,
      {
        googleSub: 'fake-sub-renee-ooo',
        email: 'renee.calloway@example.com',
        displayName: 'Renee Calloway',
      },
      'op_inv_renee_ooo',
    );
    const profileService = liveApp.get(ProfileService);

    // Direct jump to final step (musts) without name, resume/experience, roles, or location
    const outOfOrder = await renee.agent
      .put('/api/profile/steps/musts')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'musts',
        mustHaves: ['No Sundays'],
        operationKey: 'op_ooo_musts',
        mode: 'setup',
      })
      .expect(200);
    const oooProfile = profileMutationResponseSchema.parse(outOfOrder.body).profile;
    expect(oooProfile.setupCompletedAt).toBeNull();
    expect(oooProfile.currentStep).toBe('name');
    expect(oooProfile.mustHaves).toEqual(['No Sundays']);

    expect(
      profileService.readScopedProfile({
        actor: renee.participant,
        targetParticipantId: renee.participant.participantId,
        purpose: 'job_matching',
      })?.roleInferenceMode,
    ).toBe('insufficient_profile_context');

    await renee.agent
      .put('/api/profile/steps/name')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'name',
        firstName: 'Renee',
        operationKey: 'op_ooo_name',
        expectedRevision: 1,
        mode: 'setup',
      })
      .expect(200);

    await renee.agent
      .put('/api/profile/steps/resume')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'resume',
        action: 'skip',
        operationKey: 'op_ooo_resume',
        expectedRevision: 2,
        mode: 'setup',
      })
      .expect(200);

    await renee.agent
      .put('/api/profile/steps/roles')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'roles',
        desiredRoles: '',
        skipped: true,
        operationKey: 'op_ooo_roles',
        expectedRevision: 3,
        mode: 'setup',
      })
      .expect(200);

    // Fill location -> since musts was already saved, setup now completes
    const stepLocation = await renee.agent
      .put('/api/profile/steps/location')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'location',
        location: 'Spokane, WA',
        workplaceModes: ['remote'],
        relocation: 'no',
        operationKey: 'op_ooo_location',
        expectedRevision: 4,
        mode: 'setup',
      })
      .expect(200);
    const doneProfile = profileMutationResponseSchema.parse(stepLocation.body).profile;
    expect(doneProfile.currentStep).toBe('complete');
    expect(doneProfile.setupCompletedAt).not.toBeNull();

    // Written experience -> infer_from_experience
    await renee.agent
      .put('/api/profile/steps/experience')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'experience',
        experienceSummary: 'Cashier and inventory clerk for four years.',
        operationKey: 'op_ooo_exp',
        expectedRevision: 5,
        mode: 'edit',
      })
      .expect(200);
    expect(
      profileService.readScopedProfile({
        actor: renee.participant,
        targetParticipantId: renee.participant.participantId,
        purpose: 'job_matching',
      })?.roleInferenceMode,
    ).toBe('infer_from_experience');

    // Uploading a PDF alongside written experience -> infer_from_resume_and_experience
    await renee.agent
      .post('/api/profile/resume')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('renee.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_ooo_pdf')
      .set('X-Tapjob-Expected-Revision', '6')
      .set('X-Tapjob-Mode', 'edit')
      .send(buildMinimalValidPdf('Combined resume'))
      .expect(200);
    const combinedSnap = profileService.readScopedProfile({
      actor: renee.participant,
      targetParticipantId: renee.participant.participantId,
      purpose: 'job_matching',
    });
    expect(combinedSnap?.roleInferenceMode).toBe('infer_from_resume_and_experience');
    expect(combinedSnap?.setupCompleted).toBe(true);
  });

  it('rejects invalid, non-PDF, spoofed, empty, and oversized resume uploads without losing existing state', async () => {
    const { baseUrl, origin } = await bootApp();
    const operator = await signInWithFakeGoogle(baseUrl, {
      googleSub: 'fake-sub-operator-dana',
      email: 'dana.whitfield@example.com',
      displayName: 'Dana Whitfield',
    });
    const renee = await createInvitedParticipant(
      operator,
      baseUrl,
      {
        googleSub: 'fake-sub-renee-pdf',
        email: 'renee.calloway@example.com',
        displayName: 'Renee Calloway',
      },
      'op_inv_renee_pdf',
    );

    await renee.agent
      .post('/api/profile/resume')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set('Content-Type', 'text/plain')
      .set('X-Tapjob-Filename', encodeURIComponent('resume.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_bad_ct')
      .send('not a pdf')
      .expect(400);

    const spoofedRes = await renee.agent
      .post('/api/profile/resume')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('fake.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_bad_magic')
      .send(Buffer.from('<html><script>alert(1)</script></html>', 'utf8'))
      .expect(400);
    expect(spoofedRes.body).toMatchObject({ code: 'INVALID_PDF' });

    await renee.agent
      .post('/api/profile/resume')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('truncated.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_bad_eof')
      .send(Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'utf8'))
      .expect(400);

    await renee.agent
      .post('/api/profile/resume')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('empty.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_bad_empty')
      .send(Buffer.alloc(0))
      .expect(400);

    await renee.agent
      .post('/api/profile/resume')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('../evil.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_bad_path')
      .send(buildMinimalValidPdf('evil'))
      .expect(400);

    const oversized = Buffer.concat([
      Buffer.from('%PDF-1.7\n', 'utf8'),
      Buffer.alloc(MAX_RESUME_PDF_BYTES + 64, 0x20),
      Buffer.from('\n%%EOF\n', 'utf8'),
    ]);
    const oversizedRes = await renee.agent
      .post('/api/profile/resume')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('huge.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_bad_size')
      .send(oversized)
      .expect(413);
    expect(oversizedRes.body).toMatchObject({ code: 'PDF_TOO_LARGE' });

    const checkRes = await renee.agent.get('/api/profile').expect(200);
    expect(profileResponseSchema.parse(checkRes.body).profile.resume).toBeNull();
  });

  it('supports no-resume work history path, step editing from Profile, PDF replacement pins, and deleting a stored resume', async () => {
    const { app: liveApp, baseUrl, origin } = await bootApp();
    const operator = await signInWithFakeGoogle(baseUrl, {
      googleSub: 'fake-sub-operator-dana',
      email: 'dana.whitfield@example.com',
      displayName: 'Dana Whitfield',
    });
    const renee = await createInvitedParticipant(
      operator,
      baseUrl,
      {
        googleSub: 'fake-sub-renee-p2',
        email: 'renee.calloway@example.com',
        displayName: 'Renee Calloway',
      },
      'op_inv_renee_p2',
    );
    const profileService = liveApp.get(ProfileService);

    await renee.agent
      .put('/api/profile/steps/name')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({ step: 'name', firstName: 'Renee', operationKey: 'op_p2_1', mode: 'setup' })
      .expect(200);

    await renee.agent
      .put('/api/profile/steps/experience')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'experience',
        experienceSummary: 'Three years stocking shelves and receiving deliveries at a grocery store.',
        operationKey: 'op_p2_2',
        expectedRevision: 1,
        mode: 'setup',
      })
      .expect(200);

    await renee.agent
      .put('/api/profile/steps/roles')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'roles',
        desiredRoles: 'Stock associate, receiving clerk',
        operationKey: 'op_p2_3',
        expectedRevision: 2,
        mode: 'setup',
      })
      .expect(200);

    await renee.agent
      .put('/api/profile/steps/location')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'location',
        location: '99201',
        workplaceModes: ['in_person'],
        relocation: 'no',
        operationKey: 'op_p2_4',
        expectedRevision: 3,
        mode: 'setup',
      })
      .expect(200);

    const doneRes = await renee.agent
      .put('/api/profile/steps/musts')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .send({
        step: 'musts',
        mustHaves: [],
        skipped: true,
        operationKey: 'op_p2_5',
        expectedRevision: 4,
        mode: 'setup',
      })
      .expect(200);
    expect(profileMutationResponseSchema.parse(doneRes.body).profile.currentStep).toBe('complete');

    const snap = profileService.readScopedProfile({
      actor: renee.participant,
      targetParticipantId: renee.participant.participantId,
      purpose: 'job_matching',
    });
    expect(snap?.roleInferenceMode).toBe('explicit_roles');
    expect(snap?.hasResume).toBe(false);

    // Upload v1 then replace with v2 -> old v1 pins fail closed while v2 succeeds
    const pdfV1 = buildMinimalValidPdf('Version 1 PDF');
    const pdfV2 = buildMinimalValidPdf('Version 2 PDF');
    const resV1 = await renee.agent
      .post('/api/profile/resume')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('v1.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_p2_v1')
      .set('X-Tapjob-Expected-Revision', '5')
      .set('X-Tapjob-Mode', 'edit')
      .send(pdfV1)
      .expect(200);
    const v1Resume = profileMutationResponseSchema.parse(resV1.body).profile.resume;
    if (v1Resume === null) {
      throw new Error('Expected v1 resume');
    }

    const resV2 = await renee.agent
      .post('/api/profile/resume')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('v2.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_p2_v2')
      .set('X-Tapjob-Expected-Revision', '6')
      .set('X-Tapjob-Mode', 'edit')
      .send(pdfV2)
      .expect(200);
    const v2Resume = profileMutationResponseSchema.parse(resV2.body).profile.resume;
    if (v2Resume === null) {
      throw new Error('Expected v2 resume');
    }

    expect(() =>
      profileService.readPinnedOriginalResumePdf({
        actor: renee.participant,
        targetParticipantId: renee.participant.participantId,
        purpose: 'verified_form_attempt_attachment',
        expectedResumeId: v1Resume.id,
        expectedSha256: v1Resume.sha256,
      }),
    ).toThrow(ProfileStoreError);

    expect(
      profileService
        .readPinnedOriginalResumePdf({
          actor: renee.participant,
          targetParticipantId: renee.participant.participantId,
          purpose: 'verified_form_attempt_attachment',
          expectedResumeId: v2Resume.id,
          expectedSha256: v2Resume.sha256,
        })
        .bytes.equals(pdfV2),
    ).toBe(true);

    // Delete stored resume -> preserves setupCompletedAt and fails closed on pinned read
    const delRes = await renee.agent
      .delete('/api/profile/resume')
      .set('Origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set('X-Tapjob-Operation-Key', 'op_p2_delete')
      .set('X-Tapjob-Expected-Revision', '7')
      .expect(200);
    expect(delRes.headers['cache-control']).toBe('no-store');
    const afterDelete = profileMutationResponseSchema.parse(delRes.body).profile;
    expect(afterDelete.resume).toBeNull();
    expect(afterDelete.setupCompletedAt).not.toBeNull();
    expect(afterDelete.currentStep).toBe('complete');

    expect(() =>
      profileService.readPinnedOriginalResumePdf({
        actor: renee.participant,
        targetParticipantId: renee.participant.participantId,
        purpose: 'verified_form_attempt_attachment',
        expectedResumeId: v2Resume.id,
        expectedSha256: v2Resume.sha256,
      }),
    ).toThrow(ProfileStoreError);

    expect(parseOperationKey('op_p2_delete')).toBe('op_p2_delete');
  });
});
