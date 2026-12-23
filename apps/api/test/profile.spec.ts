import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  MAX_RESUME_PDF_BYTES,
  parseOperationKey,
  parseParticipantId,
  parseResumeId,
  profileMutationResponseSchema,
  profileResponseSchema,
  scopedProfileSnapshotSchema,
} from '@tapjob/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  createDefaultProfileIdentityResolver,
  ProfileService,
  ProfileStoreError,
  type ProfileHeaderReader,
  type ProfileIdentityResolver,
  type ProfileRequestActor,
} from '../src/profile/index.js';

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

const FIXTURE_ACTORS: Readonly<Record<string, ProfileRequestActor>> = {
  renee: {
    participantId: parseParticipantId('part_renee'),
    role: 'participant',
    authSource: 'web_session',
    subjectId: 'sub_renee',
    displayName: 'Renee Calloway',
    email: 'renee.calloway@example.com',
  },
  alex: {
    participantId: parseParticipantId('part_alex'),
    role: 'participant',
    authSource: 'web_session',
    subjectId: 'sub_alex',
    displayName: 'Alex Mercer',
    email: 'alex.mercer@example.com',
  },
  operator: {
    participantId: parseParticipantId('part_operator'),
    role: 'operator',
    authSource: 'web_session',
    subjectId: 'sub_operator',
    displayName: 'Dana Whitfield',
    email: 'dana.whitfield@example.com',
  },
};

function createTestFixtureResolver(): ProfileIdentityResolver {
  return {
    resolve(req: ProfileHeaderReader): ProfileRequestActor | null {
      const header = req.header('x-test-actor');
      if (header === undefined) {
        return null;
      }
      return FIXTURE_ACTORS[header] ?? null;
    },
  };
}

describe('Profile service, HTTP boundary, private original PDF storage, and scoped reader', () => {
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

  it('fails closed with 401 when no verified session resolver is provided', async () => {
    app = await createApp({ dbPath: createTempDbPath(), quiet: true });
    await app.init();

    const res = await request(app.getHttpServer()).get('/api/profile').expect(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHORIZED' });

    // Arbitrary headers cannot bypass auth
    await request(app.getHttpServer())
      .get('/api/profile')
      .set('x-participant-id', 'part_renee')
      .set('x-test-actor', 'renee')
      .expect(401);
  });

  it('persists setup steps, preserves exact original PDF bytes separately from ordinary reads, and enforces idempotency', async () => {
    const dbPath = createTempDbPath();
    app = await createApp({
      dbPath,
      quiet: true,
      profileIdentityResolver: createTestFixtureResolver(),
    });
    await app.init();

    const server = app.getHttpServer();

    // 1. Initial GET returns unsaved default without mutating DB
    const initialRes = await request(server)
      .get('/api/profile')
      .set('x-test-actor', 'renee')
      .expect(200);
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
    const nameRes1 = await request(server)
      .put('/api/profile/steps/name')
      .set('x-test-actor', 'renee')
      .send(namePayload)
      .expect(200);
    const name1 = profileMutationResponseSchema.parse(nameRes1.body);
    expect(name1.replayed).toBe(false);
    expect(name1.profile.revision).toBe(1);
    expect(name1.profile.firstName).toBe('Renee');
    expect(name1.profile.currentStep).toBe('resume');

    const nameRes2 = await request(server)
      .put('/api/profile/steps/name')
      .set('x-test-actor', 'renee')
      .send(namePayload)
      .expect(200);
    const name2 = profileMutationResponseSchema.parse(nameRes2.body);
    expect(name2.replayed).toBe(true);
    expect(name2.profile.revision).toBe(1);

    // Same operationKey with different payload -> 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await request(server)
      .put('/api/profile/steps/name')
      .set('x-test-actor', 'renee')
      .send({ ...namePayload, firstName: 'Different' })
      .expect(409);
    expect(conflictRes.body).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });

    // Stale expectedRevision -> 409 STALE_REVISION
    const staleRes = await request(server)
      .put('/api/profile/steps/name')
      .set('x-test-actor', 'renee')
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

    const uploadRes1 = await request(server)
      .post('/api/profile/resume')
      .set('x-test-actor', 'renee')
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('Renee-Calloway-Resume.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_pdf_1')
      .set('X-Tapjob-Expected-Revision', '1')
      .set('X-Tapjob-Mode', 'setup')
      .send(originalPdf)
      .expect(200);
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
    // Ordinary HTTP response must NEVER include raw PDF bytes
    expect(JSON.stringify(uploadRes1.body)).not.toContain('%PDF-');
    expect(JSON.stringify(uploadRes1.body)).not.toContain('JVBERi0');

    // Double-tap upload replay returns original metadata without bumping revision
    const uploadRes2 = await request(server)
      .post('/api/profile/resume')
      .set('x-test-actor', 'renee')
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

    // 4. Complete remaining setup steps: roles (skipped -> infer from experience), location, musts
    await request(server)
      .put('/api/profile/steps/roles')
      .set('x-test-actor', 'renee')
      .send({
        step: 'roles',
        desiredRoles: '',
        skipped: true,
        operationKey: 'op_roles_1',
        expectedRevision: 2,
        mode: 'setup',
      })
      .expect(200);

    await request(server)
      .put('/api/profile/steps/location')
      .set('x-test-actor', 'renee')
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

    const mustsRes = await request(server)
      .put('/api/profile/steps/musts')
      .set('x-test-actor', 'renee')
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

    // 5. Verify ScopedProfileReader (for Slices 7/9) and private OriginalResumePdfReader (for Slice 9)
    const profileService = app.get(ProfileService);
    const reneeActor = FIXTURE_ACTORS.renee;
    const alexActor = FIXTURE_ACTORS.alex;
    const operatorActor = FIXTURE_ACTORS.operator;
    if (reneeActor === undefined || alexActor === undefined || operatorActor === undefined) {
      throw new Error('Missing fixture actors');
    }

    const matchingSnapshot = profileService.readScopedProfile({
      actor: reneeActor,
      targetParticipantId: reneeActor.participantId,
      purpose: 'job_matching',
    });
    expect(matchingSnapshot).not.toBeNull();
    const parsedSnapshot = scopedProfileSnapshotSchema.parse(matchingSnapshot);
    expect(parsedSnapshot.revision).toBe(5);
    expect(parsedSnapshot.roleInferenceMode).toBe('infer_from_experience');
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
        actor: alexActor,
        targetParticipantId: reneeActor.participantId,
        purpose: 'job_matching',
      }),
    ).toThrow(ProfileStoreError);

    expect(() =>
      profileService.readScopedProfile({
        actor: operatorActor,
        targetParticipantId: reneeActor.participantId,
        purpose: 'form_preparation',
      }),
    ).toThrow(ProfileStoreError);

    // Private original PDF reader returns exact byte-for-byte original for owner + attempt
    const resumeId = upload1.profile.resume?.id;
    expect(resumeId).toBeDefined();
    if (resumeId === undefined) {
      throw new Error('Expected uploaded resume ID');
    }
    const privatePdf = profileService.readOriginalResumePdf({
      actor: reneeActor,
      targetParticipantId: reneeActor.participantId,
      purpose: 'form_attempt_attachment',
      attemptReference: 'att_001',
      expectedResumeId: resumeId,
    });
    expect(privatePdf).not.toBeNull();
    expect(privatePdf?.bytes.equals(originalPdf)).toBe(true);
    expect(privatePdf?.metadata.sha256).toBe(expectedHash);

    // Cross-user & operator PDF access strictly denied!
    expect(() =>
      profileService.readOriginalResumePdf({
        actor: alexActor,
        targetParticipantId: reneeActor.participantId,
        purpose: 'form_attempt_attachment',
        attemptReference: 'att_002',
      }),
    ).toThrow(ProfileStoreError);

    expect(() =>
      profileService.readOriginalResumePdf({
        actor: operatorActor,
        targetParticipantId: reneeActor.participantId,
        purpose: 'form_attempt_attachment',
        attemptReference: 'att_003',
      }),
    ).toThrow(ProfileStoreError);

    // Stale expectedResumeId is rejected
    expect(() =>
      profileService.readOriginalResumePdf({
        actor: reneeActor,
        targetParticipantId: reneeActor.participantId,
        purpose: 'form_attempt_attachment',
        attemptReference: 'att_004',
        expectedResumeId: parseResumeId('res_stale_000000000000'),
      }),
    ).toThrow(ProfileStoreError);

    // Second participant sees their own clean profile, never Renee's data
    const alexRes = await request(server)
      .get('/api/profile')
      .set('x-test-actor', 'alex')
      .expect(200);
    const alexProfile = profileResponseSchema.parse(alexRes.body);
    expect(alexProfile.profile.participantId).toBe(alexActor.participantId);
    expect(alexProfile.profile.firstName).toBe('');
    expect(alexProfile.profile.resume).toBeNull();

    // Restart app against same SQLite file to verify durable persistence across restarts
    await app.close();
    app = await createApp({
      dbPath,
      quiet: true,
      profileIdentityResolver: createTestFixtureResolver(),
    });
    await app.init();

    const reopenedRes = await request(app.getHttpServer())
      .get('/api/profile')
      .set('x-test-actor', 'renee')
      .expect(200);
    const reopened = profileResponseSchema.parse(reopenedRes.body);
    expect(reopened.profile.revision).toBe(5);
    expect(reopened.profile.firstName).toBe('Renee');
    expect(reopened.profile.resume?.sha256).toBe(expectedHash);

    const reopenedService = app.get(ProfileService);
    const reopenedPdf = reopenedService.readOriginalResumePdf({
      actor: reneeActor,
      targetParticipantId: reneeActor.participantId,
      purpose: 'form_attempt_attachment',
      attemptReference: 'att_after_restart',
      expectedResumeId: resumeId,
    });
    expect(reopenedPdf?.bytes.equals(originalPdf)).toBe(true);
  });

  it('rejects invalid, non-PDF, spoofed, empty, and oversized resume uploads without losing existing state', async () => {
    app = await createApp({
      dbPath: createTempDbPath(),
      quiet: true,
      profileIdentityResolver: createTestFixtureResolver(),
    });
    await app.init();

    const server = app.getHttpServer();

    // Wrong Content-Type (.docx / text/plain)
    await request(server)
      .post('/api/profile/resume')
      .set('x-test-actor', 'renee')
      .set('Content-Type', 'text/plain')
      .set('X-Tapjob-Filename', encodeURIComponent('resume.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_bad_ct')
      .send('not a pdf')
      .expect(400);

    // Spoofed Content-Type: application/pdf with non-PDF bytes
    const spoofedRes = await request(server)
      .post('/api/profile/resume')
      .set('x-test-actor', 'renee')
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('fake.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_bad_magic')
      .send(Buffer.from('<html><script>alert(1)</script></html>', 'utf8'))
      .expect(400);
    expect(spoofedRes.body).toMatchObject({ code: 'INVALID_PDF' });

    // Missing %%EOF marker
    await request(server)
      .post('/api/profile/resume')
      .set('x-test-actor', 'renee')
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('truncated.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_bad_eof')
      .send(Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'utf8'))
      .expect(400);

    // Empty body
    await request(server)
      .post('/api/profile/resume')
      .set('x-test-actor', 'renee')
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('empty.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_bad_empty')
      .send(Buffer.alloc(0))
      .expect(400);

    // Bad filename extension or path traversal
    await request(server)
      .post('/api/profile/resume')
      .set('x-test-actor', 'renee')
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('../evil.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_bad_path')
      .send(buildMinimalValidPdf('evil'))
      .expect(400);

    // Oversized PDF (> 5 MiB) -> 413 PDF_TOO_LARGE
    const oversized = Buffer.concat([
      Buffer.from('%PDF-1.7\n', 'utf8'),
      Buffer.alloc(MAX_RESUME_PDF_BYTES + 64, 0x20),
      Buffer.from('\n%%EOF\n', 'utf8'),
    ]);
    const oversizedRes = await request(server)
      .post('/api/profile/resume')
      .set('x-test-actor', 'renee')
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('huge.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_bad_size')
      .send(oversized)
      .expect(413);
    expect(oversizedRes.body).toMatchObject({ code: 'PDF_TOO_LARGE' });

    // Confirm no resume was saved after all rejected attempts
    const checkRes = await request(server)
      .get('/api/profile')
      .set('x-test-actor', 'renee')
      .expect(200);
    expect(profileResponseSchema.parse(checkRes.body).profile.resume).toBeNull();
  });

  it('supports no-resume work history path, step editing from Profile, and deleting a stored resume', async () => {
    app = await createApp({
      dbPath: createTempDbPath(),
      quiet: true,
      profileIdentityResolver: createTestFixtureResolver(),
    });
    await app.init();

    const server = app.getHttpServer();
    const profileService = app.get(ProfileService);
    const reneeActor = FIXTURE_ACTORS.renee;
    if (reneeActor === undefined) {
      throw new Error('Missing renee fixture actor');
    }

    // Name -> Experience (without resume) -> Roles (explicit) -> Location -> Musts (skipped)
    await request(server)
      .put('/api/profile/steps/name')
      .set('x-test-actor', 'renee')
      .send({ step: 'name', firstName: 'Renee', operationKey: 'op_p2_1', mode: 'setup' })
      .expect(200);

    await request(server)
      .put('/api/profile/steps/experience')
      .set('x-test-actor', 'renee')
      .send({
        step: 'experience',
        experienceSummary: 'Three years stocking shelves and receiving deliveries at a grocery store.',
        operationKey: 'op_p2_2',
        expectedRevision: 1,
        mode: 'setup',
      })
      .expect(200);

    await request(server)
      .put('/api/profile/steps/roles')
      .set('x-test-actor', 'renee')
      .send({
        step: 'roles',
        desiredRoles: 'Stock associate, receiving clerk',
        operationKey: 'op_p2_3',
        expectedRevision: 2,
        mode: 'setup',
      })
      .expect(200);

    await request(server)
      .put('/api/profile/steps/location')
      .set('x-test-actor', 'renee')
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

    const doneRes = await request(server)
      .put('/api/profile/steps/musts')
      .set('x-test-actor', 'renee')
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

    // Scoped reader reflects explicit_roles and no resume
    const snap = profileService.readScopedProfile({
      actor: reneeActor,
      targetParticipantId: reneeActor.participantId,
      purpose: 'job_matching',
    });
    expect(snap?.roleInferenceMode).toBe('explicit_roles');
    expect(snap?.hasResume).toBe(false);
    expect(snap?.resume).toBeNull();
    expect(
      profileService.readOriginalResumePdf({
        actor: reneeActor,
        targetParticipantId: reneeActor.participantId,
        purpose: 'form_attempt_attachment',
        attemptReference: 'att_no_pdf',
      }),
    ).toBeNull();

    // Edit must-haves from Profile keeps currentStep = 'complete'
    const editRes = await request(server)
      .put('/api/profile/steps/musts')
      .set('x-test-actor', 'renee')
      .send({
        step: 'musts',
        mustHaves: ['Day shift only'],
        operationKey: 'op_p2_edit_musts',
        expectedRevision: 5,
        mode: 'edit',
      })
      .expect(200);
    const edited = profileMutationResponseSchema.parse(editRes.body);
    expect(edited.profile.currentStep).toBe('complete');
    expect(edited.profile.mustHaves).toEqual(['Day shift only']);

    // Upload a PDF later, then delete it and confirm bytes are gone
    const pdf = buildMinimalValidPdf('Later upload');
    await request(server)
      .post('/api/profile/resume')
      .set('x-test-actor', 'renee')
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('later.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_p2_upload')
      .set('X-Tapjob-Expected-Revision', '6')
      .set('X-Tapjob-Mode', 'edit')
      .send(pdf)
      .expect(200);

    const delRes = await request(server)
      .delete('/api/profile/resume')
      .set('x-test-actor', 'renee')
      .set('X-Tapjob-Operation-Key', 'op_p2_delete')
      .set('X-Tapjob-Expected-Revision', '7')
      .expect(200);
    expect(profileMutationResponseSchema.parse(delRes.body).profile.resume).toBeNull();

    expect(
      profileService.readOriginalResumePdf({
        actor: reneeActor,
        targetParticipantId: reneeActor.participantId,
        purpose: 'form_attempt_attachment',
        attemptReference: 'att_after_delete',
      }),
    ).toBeNull();

    // Explicitly verify idempotency key parser compatibility
    expect(parseOperationKey('op_p2_delete')).toBe('op_p2_delete');
  });

  it('rejects PDF replacement stale resume pins and locks default identity resolver in production', async () => {
    app = await createApp({
      dbPath: createTempDbPath(),
      quiet: true,
      profileIdentityResolver: createTestFixtureResolver(),
    });
    await app.init();

    const server = app.getHttpServer();
    const profileService = app.get(ProfileService);
    const reneeActor = FIXTURE_ACTORS.renee;
    if (reneeActor === undefined) {
      throw new Error('Missing renee fixture actor');
    }

    const pdfV1 = buildMinimalValidPdf('Version 1 PDF');
    const pdfV2 = buildMinimalValidPdf('Version 2 PDF');

    const resV1 = await request(server)
      .post('/api/profile/resume')
      .set('x-test-actor', 'renee')
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('v1.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_rep_v1')
      .send(pdfV1)
      .expect(200);
    const v1Resume = profileMutationResponseSchema.parse(resV1.body).profile.resume;
    expect(v1Resume).not.toBeNull();
    if (v1Resume === null) {
      throw new Error('Expected v1 resume');
    }

    const resV2 = await request(server)
      .post('/api/profile/resume')
      .set('x-test-actor', 'renee')
      .set('Content-Type', 'application/pdf')
      .set('X-Tapjob-Filename', encodeURIComponent('v2.pdf'))
      .set('X-Tapjob-Operation-Key', 'op_rep_v2')
      .set('X-Tapjob-Expected-Revision', '1')
      .set('X-Tapjob-Mode', 'edit')
      .send(pdfV2)
      .expect(200);
    const v2Resume = profileMutationResponseSchema.parse(resV2.body).profile.resume;
    expect(v2Resume).not.toBeNull();
    if (v2Resume === null) {
      throw new Error('Expected v2 resume');
    }

    // Old attempt pinned to v1 resume ID or v1 sha256 fails closed
    expect(() =>
      profileService.readOriginalResumePdf({
        actor: reneeActor,
        targetParticipantId: reneeActor.participantId,
        purpose: 'form_attempt_attachment',
        attemptReference: 'att_old',
        expectedResumeId: v1Resume.id,
      }),
    ).toThrow(ProfileStoreError);

    expect(() =>
      profileService.readOriginalResumePdf({
        actor: reneeActor,
        targetParticipantId: reneeActor.participantId,
        purpose: 'form_attempt_attachment',
        attemptReference: 'att_old_hash',
        expectedSha256: v1Resume.sha256,
      }),
    ).toThrow(ProfileStoreError);

    // Current attempt pinned to v2 succeeds with exact v2 bytes
    const currentPdf = profileService.readOriginalResumePdf({
      actor: reneeActor,
      targetParticipantId: reneeActor.participantId,
      purpose: 'form_attempt_attachment',
      attemptReference: 'att_current',
      expectedResumeId: v2Resume.id,
      expectedSha256: v2Resume.sha256,
    });
    expect(currentPdf?.bytes.equals(pdfV2)).toBe(true);

    // Default identity resolver fails closed in production even if fixture env var is set
    const fakeReq: ProfileHeaderReader = { header: () => 'alex' };
    const prodResolver = createDefaultProfileIdentityResolver({
      NODE_ENV: 'production',
      TAPJOB_TEST_FIXTURE_IDENTITY: 'test-suite',
    });
    expect(prodResolver.resolve(fakeReq)).toBeNull();

    // Synthetic preview resolver ignores headers and stays locked to single synthetic participant
    const previewResolver = createDefaultProfileIdentityResolver({
      NODE_ENV: 'development',
      TAPJOB_TEST_FIXTURE_IDENTITY: 'synthetic-preview',
    });
    expect(previewResolver.resolve(fakeReq)?.participantId).toBe('part_synthetic_renee');

    // Test suite resolver supports closed allowlist and anonymous
    const suiteResolver = createDefaultProfileIdentityResolver({
      NODE_ENV: 'test',
      TAPJOB_TEST_FIXTURE_IDENTITY: 'test-suite',
    });
    expect(suiteResolver.resolve(fakeReq)?.participantId).toBe('part_synthetic_alex');
    expect(suiteResolver.resolve({ header: () => 'anonymous' })).toBeNull();
    expect(suiteResolver.resolve({ header: () => 'arbitrary_spoofed_id' })).toBeNull();
  });
});
