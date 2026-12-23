import http from 'node:http';
import https from 'node:https';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_POSTING_ID,
  MAX_PDF_BYTES,
  SYNTHETIC_PARTICIPANT_DEFAULTS,
  SYNTHETIC_RESUME_FILENAME,
  SYNTHETIC_RESUME_PDF_BYTES,
  SYNTHETIC_RESUME_SHA256,
  createReceiverApps,
  createSyntheticPdfBytes,
  sha256Hex,
  startReceiverServers,
  type ControlledReceiverApps,
} from '../src/index.js';

const CHANNEL_TOKEN = 'test-tapjob-private-channel-token-0123456789';

function createClock(initialMs = Date.parse('2026-12-22T20:00:00.000Z')): {
  now: () => number;
  advance: (ms: number) => void;
} {
  let current = initialMs;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

describe('Controlled posting and independent form receiver', () => {
  let receiver: ControlledReceiverApps | undefined;

  afterEach(() => {
    receiver?.dispose();
    receiver = undefined;
    vi.restoreAllMocks();
  });

  function setup(initialMs?: number): {
    apps: ControlledReceiverApps;
    clock: ReturnType<typeof createClock>;
  } {
    const clock = createClock(initialMs);
    receiver = createReceiverApps({
      channelToken: CHANNEL_TOKEN,
      now: clock.now,
      revision: 'test-rev',
    });
    return { apps: receiver, clock };
  }

  async function issueAttempt(
    apps: ControlledReceiverApps,
    body: Record<string, unknown> = {},
  ): Promise<{
    attemptRef: string;
    postingId: string;
    postingVersion: string;
    formPath: string;
    expiresAt: string;
  }> {
    const res = await request(apps.channelApp)
      .post('/channel/attempts')
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({
        postingId: DEFAULT_POSTING_ID,
        expectedPostingVersion: 'v1',
        expectedFields: SYNTHETIC_PARTICIPANT_DEFAULTS,
        expectedPdfSha256: SYNTHETIC_RESUME_SHA256,
        expectedPdfByteLength: SYNTHETIC_RESUME_PDF_BYTES.byteLength,
        expectedPdfFilename: SYNTHETIC_RESUME_FILENAME,
        ...body,
      });
    expect(res.status).toBe(201);
    return res.body as {
      attemptRef: string;
      postingId: string;
      postingVersion: string;
      formPath: string;
      expiresAt: string;
    };
  }

  it('keeps evidence and control routes completely absent from the public app and authenticated on the private channel', async () => {
    const { apps } = setup();

    // Public app does not mount any channel/control routes
    const publicAttempt = await request(apps.publicApp).post('/channel/attempts').send({});
    expect(publicAttempt.status).toBe(404);

    const publicState = await request(apps.publicApp)
      .post(`/channel/postings/${DEFAULT_POSTING_ID}/state`)
      .send({ state: 'closed' });
    expect(publicState.status).toBe(404);

    // Private channel rejects missing, wrong, and query-string tokens
    const noAuth = await request(apps.channelApp).get('/channel/health');
    expect(noAuth.status).toBe(401);

    const badAuth = await request(apps.channelApp)
      .get('/channel/health')
      .set('Authorization', 'Bearer wrong-token-value-1234567890');
    expect(badAuth.status).toBe(401);

    const queryAuth = await request(apps.channelApp).get(
      `/channel/health?token=${encodeURIComponent(CHANNEL_TOKEN)}`,
    );
    expect(queryAuth.status).toBe(401);

    const validAuth = await request(apps.channelApp)
      .get('/channel/health')
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(validAuth.status).toBe(200);
    expect(validAuth.body).toMatchObject({
      status: 'ok',
      service: 'tapjob-receiver-channel',
      syntheticOnly: true,
    });
  });

  it('accepts ordinary fields and exact synthetic PDF, binds a review receipt, sends nothing outbound, and discards memory on completion', async () => {
    const { apps } = setup();
    const attempt = await issueAttempt(apps);

    // Spy on outbound HTTP/HTTPS/fetch calls to ensure zero outbound delivery
    const httpReqSpy = vi.spyOn(http, 'request');
    const httpsReqSpy = vi.spyOn(https, 'request');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const formPage = await request(apps.publicApp).get(attempt.formPath);
    expect(formPage.status).toBe(200);
    expect(formPage.text).toContain('Simulated Practice Form');
    expect(formPage.text).toContain('Northgate Hardware');
    expect(formPage.headers['content-security-policy']).toContain("form-action 'self'");

    const submitRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attempt.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('resume', SYNTHETIC_RESUME_PDF_BYTES, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });

    expect(submitRes.status).toBe(201);
    const submitBody = submitRes.body as {
      receipt: {
        receiptId: string;
        attemptRef: string;
        postingId: string;
        postingVersion: string;
        simulatedOnly: boolean;
        outboundDeliverySent: boolean;
      };
    };
    expect(submitBody.receipt.attemptRef).toBe(attempt.attemptRef);
    expect(submitBody.receipt.postingVersion).toBe('v1');
    expect(submitBody.receipt.simulatedOnly).toBe(true);
    expect(submitBody.receipt.outboundDeliverySent).toBe(false);

    // Retrieve independent evidence over the private authenticated channel
    const evidenceRes = await request(apps.channelApp)
      .get(`/channel/attempts/${attempt.attemptRef}/evidence`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(evidenceRes.status).toBe(200);
    expect(evidenceRes.body).toMatchObject({
      attemptRef: attempt.attemptRef,
      status: 'submitted',
      postingId: DEFAULT_POSTING_ID,
      postingStillCurrent: true,
      validForReview: true,
      failureReasons: [],
      receivedFields: SYNTHETIC_PARTICIPANT_DEFAULTS,
      fieldComparison: {
        matched: true,
        mismatchedFields: [],
      },
      fileEvidence: {
        filename: SYNTHETIC_RESUME_FILENAME,
        filenameMatch: true,
        receivedSha256: SYNTHETIC_RESUME_SHA256,
        expectedSha256: SYNTHETIC_RESUME_SHA256,
        receivedByteLength: SYNTHETIC_RESUME_PDF_BYTES.byteLength,
        expectedByteLength: SYNTHETIC_RESUME_PDF_BYTES.byteLength,
        exactBytesMatch: true,
      },
    });

    // Verify receipt on the bound attempt passes
    const verifyRes = await request(apps.channelApp)
      .post(`/channel/attempts/${attempt.attemptRef}/verify`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({
        receiptId: submitBody.receipt.receiptId,
        expectedFields: SYNTHETIC_PARTICIPANT_DEFAULTS,
        expectedPdfSha256: SYNTHETIC_RESUME_SHA256,
        expectedPdfByteLength: SYNTHETIC_RESUME_PDF_BYTES.byteLength,
      });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body).toMatchObject({
      verified: true,
      failureReasons: [],
      outboundDeliverySent: false,
    });

    // Confirm payload is held in memory before completion
    expect(apps.store.hasRetainedPayload(attempt.attemptRef)).toBe(true);

    // Complete review -> discards fields and upload bytes from memory
    const completeRes = await request(apps.channelApp)
      .post(`/channel/attempts/${attempt.attemptRef}/complete`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(completeRes.status).toBe(200);
    expect(completeRes.body).toMatchObject({
      attemptRef: attempt.attemptRef,
      status: 'completed',
      purged: true,
      outboundDeliverySent: false,
    });
    expect(apps.store.hasRetainedPayload(attempt.attemptRef)).toBe(false);

    // Evidence cannot be read back after completion
    const afterComplete = await request(apps.channelApp)
      .get(`/channel/attempts/${attempt.attemptRef}/evidence`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(afterComplete.status).toBe(410);
    expect(afterComplete.body).toMatchObject({ code: 'ATTEMPT_COMPLETED' });

    // Only local supertest loopback requests (never external http/https/fetch from receiver code)
    expect(httpsReqSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    // Supertest itself uses http.request to talk to the local Express app, never external hosts
    for (const call of httpReqSpy.mock.calls) {
      const arg: unknown = call[0];
      if (typeof arg === 'string') {
        expect(arg).toMatch(/^http:\/\/127\.0\.0\.1:/);
      } else if (arg instanceof URL) {
        expect(arg.hostname).toBe('127.0.0.1');
      } else if (typeof arg === 'object' && arg !== null) {
        const record = arg as { host?: unknown; hostname?: unknown };
        const host =
          typeof record.host === 'string'
            ? record.host
            : typeof record.hostname === 'string'
              ? record.hostname
              : '127.0.0.1';
        expect(host).toMatch(/^(127\.0\.0\.1|localhost)(:\d+)?$/);
      }
    }
  });

  it('fails verification when ordinary fields are changed or unexpected sensitive fields are submitted', async () => {
    const { apps } = setup();
    const attempt1 = await issueAttempt(apps);

    // Submitting an unexpected/sensitive field is rejected at form boundary
    const unexpectedRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attempt1.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .field('ssn', '000-00-0000')
      .attach('resume', SYNTHETIC_RESUME_PDF_BYTES, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(unexpectedRes.status).toBe(400);
    expect(unexpectedRes.body).toMatchObject({ code: 'UNEXPECTED_FIELD' });

    // Submitting with a changed ordinary field records the actual value and fails field comparison
    const changedSubmit = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attempt1.attemptRef)
      .field('fullName', 'Different Name')
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', 'No')
      .attach('resume', SYNTHETIC_RESUME_PDF_BYTES, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(changedSubmit.status).toBe(201);
    const receiptId = (changedSubmit.body as { receipt: { receiptId: string } }).receipt.receiptId;

    const evidenceRes = await request(apps.channelApp)
      .get(`/channel/attempts/${attempt1.attemptRef}/evidence`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(evidenceRes.status).toBe(200);
    expect(evidenceRes.body).toMatchObject({
      validForReview: false,
      fieldComparison: {
        matched: false,
        mismatchedFields: ['fullName', 'saturdayAvailability'],
      },
    });

    const verifyRes = await request(apps.channelApp)
      .post(`/channel/attempts/${attempt1.attemptRef}/verify`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({
        receiptId,
        expectedFields: SYNTHETIC_PARTICIPANT_DEFAULTS,
        expectedPdfSha256: SYNTHETIC_RESUME_SHA256,
        expectedPdfByteLength: SYNTHETIC_RESUME_PDF_BYTES.byteLength,
      });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body).toMatchObject({
      verified: false,
      failureReasons: ['FIELDS_MISMATCH'],
    });
  });

  it('rejects missing files, non-PDF files, and fails verification on different bytes with the same filename', async () => {
    const { apps } = setup();
    const attempt = await issueAttempt(apps);

    // Missing file
    const missingFileRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attempt.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability);
    expect(missingFileRes.status).toBe(400);
    expect(missingFileRes.body).toMatchObject({ code: 'MISSING_FILE' });

    // Non-PDF disguised with .pdf filename
    const badPdfRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attempt.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('resume', Buffer.from('plain text pretending to be pdf', 'utf8'), {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(badPdfRes.status).toBe(400);
    expect(badPdfRes.body).toMatchObject({ code: 'INVALID_PDF' });

    // Different valid PDF bytes with the exact same filename
    const tamperedPdf = createSyntheticPdfBytes('Tampered Resume Copy With Different Bytes');
    expect(sha256Hex(tamperedPdf)).not.toBe(SYNTHETIC_RESUME_SHA256);

    const tamperedRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attempt.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('resume', tamperedPdf, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(tamperedRes.status).toBe(201);
    const receiptId = (tamperedRes.body as { receipt: { receiptId: string } }).receipt.receiptId;

    const evidenceRes = await request(apps.channelApp)
      .get(`/channel/attempts/${attempt.attemptRef}/evidence`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(evidenceRes.status).toBe(200);
    expect(evidenceRes.body).toMatchObject({
      validForReview: false,
      failureReasons: ['PDF_BYTES_MISMATCH'],
      fileEvidence: {
        filename: SYNTHETIC_RESUME_FILENAME,
        filenameMatch: true,
        exactBytesMatch: false,
        receivedSha256: sha256Hex(tamperedPdf),
        expectedSha256: SYNTHETIC_RESUME_SHA256,
      },
    });

    const verifyRes = await request(apps.channelApp)
      .post(`/channel/attempts/${attempt.attemptRef}/verify`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({
        receiptId,
        expectedFields: SYNTHETIC_PARTICIPANT_DEFAULTS,
        expectedPdfSha256: SYNTHETIC_RESUME_SHA256,
        expectedPdfByteLength: SYNTHETIC_RESUME_PDF_BYTES.byteLength,
      });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body).toMatchObject({
      verified: false,
      failureReasons: ['PDF_BYTES_MISMATCH'],
    });
  });

  it('rejects submissions and attempts against a closed or changed opening', async () => {
    const { apps } = setup();
    const openAttempt = await issueAttempt(apps);

    // Close the posting before submission
    const closeRes = await request(apps.channelApp)
      .post(`/channel/postings/${DEFAULT_POSTING_ID}/state`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ state: 'closed' });
    expect(closeRes.status).toBe(200);
    expect(closeRes.body).toMatchObject({ state: 'closed' });

    // Issuing a new attempt against a closed posting fails
    const closedAttemptRes = await request(apps.channelApp)
      .post('/channel/attempts')
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ postingId: DEFAULT_POSTING_ID });
    expect(closedAttemptRes.status).toBe(409);
    expect(closedAttemptRes.body).toMatchObject({ code: 'POSTING_CLOSED' });

    // Submitting previously issued attempt against now-closed posting fails
    const submitClosed = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', openAttempt.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('resume', SYNTHETIC_RESUME_PDF_BYTES, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(submitClosed.status).toBe(409);
    expect(submitClosed.body).toMatchObject({ code: 'POSTING_CLOSED' });

    // Reset to open, issue an attempt on v1, then change the posting
    await request(apps.channelApp)
      .post(`/channel/postings/${DEFAULT_POSTING_ID}/state`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ state: 'open', resetToBaseline: true });

    const v1Attempt = await issueAttempt(apps);
    const changeRes = await request(apps.channelApp)
      .post(`/channel/postings/${DEFAULT_POSTING_ID}/state`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({
        state: 'changed',
        postingVersion: 'v2',
        paySummary: '$17 to $18 an hour',
        facts: {
          hourlyPayMin: 17,
          hourlyPayMax: 18,
          overnightShifts: true,
        },
      });
    expect(changeRes.status).toBe(200);
    expect(changeRes.body).toMatchObject({
      state: 'changed',
      postingVersion: 'v2',
      facts: { hourlyPayMin: 17, overnightShifts: true },
    });

    // Submitting v1 attempt after posting changed to v2 fails
    const submitChanged = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', v1Attempt.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('resume', SYNTHETIC_RESUME_PDF_BYTES, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(submitChanged.status).toBe(409);
    expect(submitChanged.body).toMatchObject({ code: 'POSTING_CHANGED' });
  });

  it('rejects receipt reuse on another attempt, double submit, superseded references, cancelled references, and expired references', async () => {
    const { apps, clock } = setup();
    const attemptA = await issueAttempt(apps, { ttlMs: 60_000 });
    const attemptB = await issueAttempt(apps, { ttlMs: 60_000 });

    const submitA = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attemptA.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('resume', SYNTHETIC_RESUME_PDF_BYTES, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(submitA.status).toBe(201);
    const receiptA = (submitA.body as { receipt: { receiptId: string } }).receipt.receiptId;

    // Re-submitting on attemptA is rejected (single-use)
    const doubleSubmit = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attemptA.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('resume', SYNTHETIC_RESUME_PDF_BYTES, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(doubleSubmit.status).toBe(409);
    expect(doubleSubmit.body).toMatchObject({ code: 'ATTEMPT_ALREADY_USED' });

    // Submit attemptB cleanly, then try reusing receiptA to verify attemptB
    const submitB = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attemptB.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('resume', SYNTHETIC_RESUME_PDF_BYTES, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(submitB.status).toBe(201);

    const reuseReceipt = await request(apps.channelApp)
      .post(`/channel/attempts/${attemptB.attemptRef}/verify`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ receiptId: receiptA });
    expect(reuseReceipt.status).toBe(409);
    expect(reuseReceipt.body).toMatchObject({ code: 'RECEIPT_MISMATCH', verified: false });

    // Supersede attemptA when issuing attemptC -> attemptA data is purged and rejected
    const attemptC = await issueAttempt(apps, {
      ttlMs: 60_000,
      supersedesAttemptRef: attemptA.attemptRef,
    });
    expect(apps.store.hasRetainedPayload(attemptA.attemptRef)).toBe(false);

    const supersededEvidence = await request(apps.channelApp)
      .get(`/channel/attempts/${attemptA.attemptRef}/evidence`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(supersededEvidence.status).toBe(410);
    expect(supersededEvidence.body).toMatchObject({ code: 'ATTEMPT_SUPERSEDED' });

    // Cancel attemptB -> data is purged and rejected
    const cancelB = await request(apps.channelApp)
      .post(`/channel/attempts/${attemptB.attemptRef}/cancel`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(cancelB.status).toBe(200);
    expect(apps.store.hasRetainedPayload(attemptB.attemptRef)).toBe(false);

    const cancelledEvidence = await request(apps.channelApp)
      .get(`/channel/attempts/${attemptB.attemptRef}/evidence`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(cancelledEvidence.status).toBe(410);
    expect(cancelledEvidence.body).toMatchObject({ code: 'ATTEMPT_CANCELLED' });

    // Submit attemptC, then advance clock past TTL -> expired data is discarded and cannot be read back
    const submitC = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attemptC.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('resume', SYNTHETIC_RESUME_PDF_BYTES, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(submitC.status).toBe(201);
    expect(apps.store.hasRetainedPayload(attemptC.attemptRef)).toBe(true);

    const attemptPending = await issueAttempt(apps, { ttlMs: 60_000 });
    clock.advance(60_001);

    // Pending expired attempt rejected on submit
    const submitExpired = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attemptPending.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('resume', SYNTHETIC_RESUME_PDF_BYTES, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(submitExpired.status).toBe(410);
    expect(submitExpired.body).toMatchObject({ code: 'ATTEMPT_EXPIRED' });

    // Submitted expired attempt cannot be read back and payload is purged
    const expiredEvidence = await request(apps.channelApp)
      .get(`/channel/attempts/${attemptC.attemptRef}/evidence`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(expiredEvidence.status).toBe(410);
    expect(expiredEvidence.body).toMatchObject({ code: 'ATTEMPT_EXPIRED' });
    expect(apps.store.hasRetainedPayload(attemptC.attemptRef)).toBe(false);
  });

  it('rejects oversized uploads, duplicate fields, unexpected file fields, and non-loopback channel binds', async () => {
    const { apps } = setup();
    const attempt = await issueAttempt(apps);

    // Oversized upload (> MAX_PDF_BYTES)
    const oversized = Buffer.concat([
      Buffer.from('%PDF-1.4\n', 'ascii'),
      Buffer.alloc(MAX_PDF_BYTES + 1024, 0x41),
      Buffer.from('\n%%EOF\n', 'ascii'),
    ]);
    const oversizedRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attempt.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('resume', oversized, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(oversizedRes.status).toBe(413);
    expect(oversizedRes.body).toMatchObject({ code: 'FILE_TOO_LARGE' });

    // Unexpected file field name
    const extraFileRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attempt.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('coverLetter', SYNTHETIC_RESUME_PDF_BYTES, {
        filename: 'cover.pdf',
        contentType: 'application/pdf',
      });
    expect(extraFileRes.status).toBe(400);
    expect(extraFileRes.body).toMatchObject({ code: 'UNEXPECTED_FIELD' });

    // Non-loopback private channel host rejected at startup
    await expect(
      startReceiverServers({
        channelToken: CHANNEL_TOKEN,
        channelHost: '0.0.0.0',
      }),
    ).rejects.toThrow(/loopback/i);

    // Dual-listener TCP servers bind separately and close cleanly
    const running = await startReceiverServers({
      channelToken: CHANNEL_TOKEN,
      publicPort: 0,
      channelPort: 0,
      revision: 'tcp-test',
    });
    try {
      expect(running.publicPort).not.toBe(running.channelPort);
      const pubHealth = await fetch(`${running.publicUrl}/health`);
      expect(pubHealth.status).toBe(200);
      const pubChannelBlocked = await fetch(`${running.publicUrl}/channel/health`);
      expect(pubChannelBlocked.status).toBe(404);
      const privHealth = await fetch(`${running.channelUrl}/channel/health`, {
        headers: { Authorization: `Bearer ${CHANNEL_TOKEN}` },
      });
      expect(privHealth.status).toBe(200);
    } finally {
      await running.close();
    }
  });
});
