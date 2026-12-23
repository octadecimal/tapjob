import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { PassThrough } from 'node:stream';
import { type Request as ExpressRequest } from 'express';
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
import { parseMultipartApplication } from '../src/multipart.js';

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

function createSizedValidPdf(exactBytes: number): Buffer {
  const prefix = Buffer.from('%PDF-1.4\n% ', 'ascii');
  const suffix = Buffer.from('\n%%EOF\n', 'ascii');
  const padLength = exactBytes - prefix.byteLength - suffix.byteLength;
  if (padLength < 0) {
    throw new Error('exactBytes too small for PDF framing');
  }
  return Buffer.concat([prefix, Buffer.alloc(padLength, 0x61), suffix]);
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
    postingRevision: number;
    formPath: string;
    expiresAt: string;
    replacedAttemptPriorStatus?: string;
  }> {
    const res = await request(apps.channelApp)
      .post('/channel/attempts')
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({
        postingId: DEFAULT_POSTING_ID,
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
      postingRevision: number;
      formPath: string;
      expiresAt: string;
      replacedAttemptPriorStatus?: string;
    };
  }

  it('keeps evidence/control routes absent from public app, authenticates before JSON parsing, and sanitizes errors', async () => {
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

    // Auth runs BEFORE JSON body parsing: unauthenticated malformed JSON returns 401, not 400
    const unauthMalformedJson = await request(apps.channelApp)
      .post('/channel/attempts')
      .set('Content-Type', 'application/json')
      .send('{not-valid-json');
    expect(unauthMalformedJson.status).toBe(401);
    expect(unauthMalformedJson.body).toMatchObject({ code: 'UNAUTHORIZED' });

    // Authenticated malformed JSON returns sanitized 400 JSON without stack traces
    const authMalformedJson = await request(apps.channelApp)
      .post('/channel/attempts')
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .set('Content-Type', 'application/json')
      .send('{not-valid-json');
    expect(authMalformedJson.status).toBe(400);
    expect(authMalformedJson.body).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(JSON.stringify(authMalformedJson.body)).not.toContain('SyntaxError');
    expect(JSON.stringify(authMalformedJson.body)).not.toContain('node_modules');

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

  it('requires bound expectedFields at issue, rejects verify overrides, requires receipt & full revalidation at completion, sends nothing outbound, and discards memory', async () => {
    const { apps } = setup();

    // Missing expectedFields at issue is rejected
    const missingExpected = await request(apps.channelApp)
      .post('/channel/attempts')
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ postingId: DEFAULT_POSTING_ID });
    expect(missingExpected.status).toBe(400);
    expect(missingExpected.body).toMatchObject({ code: 'VALIDATION_ERROR' });

    const attempt = await issueAttempt(apps, { expectedPostingVersion: 'v1' });
    expect(attempt.postingRevision).toBe(1);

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
      .field('fullName', `  ${SYNTHETIC_PARTICIPANT_DEFAULTS.fullName}  `)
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
      attemptPostingRevision: 1,
      currentPostingRevision: 1,
      postingStillCurrent: true,
      validForReview: true,
      failureReasons: [],
      receivedFields: SYNTHETIC_PARTICIPANT_DEFAULTS,
      fieldComparison: {
        evaluated: true,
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

    // Verify rejects expectation overrides (expectations are bound at issue)
    const overrideVerify = await request(apps.channelApp)
      .post(`/channel/attempts/${attempt.attemptRef}/verify`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({
        receiptId: submitBody.receipt.receiptId,
        expectedFields: SYNTHETIC_PARTICIPANT_DEFAULTS,
      });
    expect(overrideVerify.status).toBe(400);
    expect(overrideVerify.body).toMatchObject({ code: 'VALIDATION_ERROR' });

    const overridePdfVerify = await request(apps.channelApp)
      .post(`/channel/attempts/${attempt.attemptRef}/verify`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({
        receiptId: submitBody.receipt.receiptId,
        expectedPdfSha256: SYNTHETIC_RESUME_SHA256,
        expectedPdfByteLength: SYNTHETIC_RESUME_PDF_BYTES.byteLength,
      });
    expect(overridePdfVerify.status).toBe(400);
    expect(overridePdfVerify.body).toMatchObject({ code: 'VALIDATION_ERROR' });

    // Verify with receiptId only passes against bound expectations
    const verifyRes = await request(apps.channelApp)
      .post(`/channel/attempts/${attempt.attemptRef}/verify`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ receiptId: submitBody.receipt.receiptId });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body).toMatchObject({
      verified: true,
      failureReasons: [],
      outboundDeliverySent: false,
    });

    // Completion requires receiptId and rejects missing or wrong receiptId
    const completeNoReceipt = await request(apps.channelApp)
      .post(`/channel/attempts/${attempt.attemptRef}/complete`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({});
    expect(completeNoReceipt.status).toBe(400);
    expect(completeNoReceipt.body).toMatchObject({ code: 'VALIDATION_ERROR' });

    const completeWrongReceipt = await request(apps.channelApp)
      .post(`/channel/attempts/${attempt.attemptRef}/complete`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ receiptId: 'rcpt_wrong_receipt_id_12345' });
    expect(completeWrongReceipt.status).toBe(409);
    expect(completeWrongReceipt.body).toMatchObject({ code: 'RECEIPT_MISMATCH' });

    // Payload still held before valid completion
    expect(apps.store.hasRetainedPayload(attempt.attemptRef)).toBe(true);

    // Complete review with bound receiptId -> revalidates, marks completed, discards memory
    const completeRes = await request(apps.channelApp)
      .post(`/channel/attempts/${attempt.attemptRef}/complete`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ receiptId: submitBody.receipt.receiptId });
    expect(completeRes.status).toBe(200);
    expect(completeRes.body).toMatchObject({
      attemptRef: attempt.attemptRef,
      receiptId: submitBody.receipt.receiptId,
      status: 'completed',
      simulatedOnly: true,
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

    // Zero outbound calls (only local loopback supertest requests)
    expect(httpsReqSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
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

  it('retains attemptRef and permitted draft fields on HTML validation error and succeeds on corrected retry', async () => {
    const { apps } = setup();
    const attempt = await issueAttempt(apps);

    // Submit with invalid email and missing file in HTML mode
    const invalidHtmlRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'text/html')
      .field('attemptRef', attempt.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', 'not-an-email')
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability);
    expect(invalidHtmlRes.status).toBe(400);
    expect(invalidHtmlRes.text).toContain(`value="${attempt.attemptRef}"`);
    expect(invalidHtmlRes.text).toContain(`value="${SYNTHETIC_PARTICIPANT_DEFAULTS.fullName}"`);
    expect(invalidHtmlRes.text).toContain(`value="${SYNTHETIC_PARTICIPANT_DEFAULTS.phone}"`);
    expect(invalidHtmlRes.text).toContain('form-validation-error');

    // Submit with an unexpected field in HTML mode: preserves attemptRef + permitted draft values, never echoes unexpected field
    const unexpectedHtmlRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'text/html')
      .field('attemptRef', attempt.attemptRef)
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
    expect(unexpectedHtmlRes.status).toBe(400);
    expect(unexpectedHtmlRes.text).toContain(`value="${attempt.attemptRef}"`);
    expect(unexpectedHtmlRes.text).toContain(`value="${SYNTHETIC_PARTICIPANT_DEFAULTS.fullName}"`);
    expect(unexpectedHtmlRes.text).not.toContain('000-00-0000');

    // Corrected retry with retained attemptRef succeeds
    const correctedRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'text/html')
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
    expect(correctedRes.status).toBe(201);
    expect(correctedRes.text).toContain('Ready for Independent Review');

    const evidenceRes = await request(apps.channelApp)
      .get(`/channel/attempts/${attempt.attemptRef}/evidence`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(evidenceRes.status).toBe(200);
    expect(evidenceRes.body).toMatchObject({ validForReview: true });
  });

  it('rejects empty/missing filenames without throwing, handles file-stream errors on every branch, and aligns exact MAX_PDF_BYTES boundary', async () => {
    const { apps } = setup();
    const attempt = await issueAttempt(apps);

    // Raw multipart with empty filename="" must return 400 MISSING_FILE without throwing 500
    const boundary = '----TapjobTestBoundary12345';
    const emptyFilenameBody = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="attemptRef"',
      '',
      attempt.attemptRef,
      `--${boundary}`,
      'Content-Disposition: form-data; name="fullName"',
      '',
      SYNTHETIC_PARTICIPANT_DEFAULTS.fullName,
      `--${boundary}`,
      'Content-Disposition: form-data; name="email"',
      '',
      SYNTHETIC_PARTICIPANT_DEFAULTS.email,
      `--${boundary}`,
      'Content-Disposition: form-data; name="phone"',
      '',
      SYNTHETIC_PARTICIPANT_DEFAULTS.phone,
      `--${boundary}`,
      'Content-Disposition: form-data; name="location"',
      '',
      SYNTHETIC_PARTICIPANT_DEFAULTS.location,
      `--${boundary}`,
      'Content-Disposition: form-data; name="workAuthorization"',
      '',
      SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization,
      `--${boundary}`,
      'Content-Disposition: form-data; name="saturdayAvailability"',
      '',
      SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability,
      `--${boundary}`,
      'Content-Disposition: form-data; name="resume"; filename=""',
      'Content-Type: application/pdf',
      '',
      '%PDF-1.4\n%%EOF\n',
      `--${boundary}--`,
      '',
    ].join('\r\n');

    const emptyFilenameRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .set('Content-Type', `multipart/form-data; boundary=${boundary}`)
      .send(emptyFilenameBody);
    expect(emptyFilenameRes.status).toBe(400);
    expect(emptyFilenameRes.body).toMatchObject({ code: 'MISSING_FILE' });

    // Truncated multipart stream mid-file returns clean 400 VALIDATION_ERROR
    const streamReq = new PassThrough() as unknown as ExpressRequest;
    streamReq.headers = {
      'content-type': `multipart/form-data; boundary=${boundary}`,
    };
    const parsePromise = parseMultipartApplication(streamReq);
    (streamReq as unknown as PassThrough).write(
      `--${boundary}\r\nContent-Disposition: form-data; name="resume"; filename="a.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4`,
    );
    (streamReq as unknown as PassThrough).destroy(new Error('simulated socket reset'));
    await expect(parsePromise).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
    });

    // Exact MAX_PDF_BYTES + 1 fails with 413 FILE_TOO_LARGE
    const overLimitPdf = createSizedValidPdf(MAX_PDF_BYTES + 1);
    const overLimitRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attempt.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('resume', overLimitPdf, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(overLimitRes.status).toBe(413);
    expect(overLimitRes.body).toMatchObject({ code: 'FILE_TOO_LARGE' });

    // Exact MAX_PDF_BYTES succeeds (aligned boundary between busboy and store)
    const exactLimitPdf = createSizedValidPdf(MAX_PDF_BYTES);
    const exactLimitAttempt = await issueAttempt(apps, {
      expectedPdfSha256: sha256Hex(exactLimitPdf),
      expectedPdfByteLength: exactLimitPdf.byteLength,
    });
    const exactLimitRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', exactLimitAttempt.attemptRef)
      .field('fullName', SYNTHETIC_PARTICIPANT_DEFAULTS.fullName)
      .field('email', SYNTHETIC_PARTICIPANT_DEFAULTS.email)
      .field('phone', SYNTHETIC_PARTICIPANT_DEFAULTS.phone)
      .field('location', SYNTHETIC_PARTICIPANT_DEFAULTS.location)
      .field('workAuthorization', SYNTHETIC_PARTICIPANT_DEFAULTS.workAuthorization)
      .field('saturdayAvailability', SYNTHETIC_PARTICIPANT_DEFAULTS.saturdayAvailability)
      .attach('resume', exactLimitPdf, {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
      });
    expect(exactLimitRes.status).toBe(201);
    const exactEvidence = await request(apps.channelApp)
      .get(`/channel/attempts/${exactLimitAttempt.attemptRef}/evidence`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(exactEvidence.status).toBe(200);
    expect(exactEvidence.body).toMatchObject({
      validForReview: true,
      fileEvidence: { exactBytesMatch: true, receivedByteLength: MAX_PDF_BYTES },
    });
  });

  it('fails verification and rejects completion when fields are changed or PDF bytes differ with the same filename', async () => {
    const { apps } = setup();
    const attempt1 = await issueAttempt(apps);

    // Changed ordinary fields -> fails evidence, verify, and completion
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
    const receipt1 = (changedSubmit.body as { receipt: { receiptId: string } }).receipt.receiptId;

    const evidence1 = await request(apps.channelApp)
      .get(`/channel/attempts/${attempt1.attemptRef}/evidence`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(evidence1.status).toBe(200);
    expect(evidence1.body).toMatchObject({
      validForReview: false,
      fieldComparison: {
        evaluated: true,
        matched: false,
        mismatchedFields: ['fullName', 'saturdayAvailability'],
      },
    });

    const verify1 = await request(apps.channelApp)
      .post(`/channel/attempts/${attempt1.attemptRef}/verify`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ receiptId: receipt1 });
    expect(verify1.status).toBe(200);
    expect(verify1.body).toMatchObject({
      verified: false,
      failureReasons: ['FIELDS_MISMATCH'],
    });

    const completeMismatch = await request(apps.channelApp)
      .post(`/channel/attempts/${attempt1.attemptRef}/complete`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ receiptId: receipt1 });
    expect(completeMismatch.status).toBe(409);
    expect(completeMismatch.body).toMatchObject({
      code: 'REVIEW_VERIFICATION_FAILED',
      failureReasons: ['FIELDS_MISMATCH'],
    });

    // Different valid PDF bytes with the exact same filename -> fails evidence, verify, and completion
    const attempt2 = await issueAttempt(apps);
    const tamperedPdf = createSyntheticPdfBytes('Tampered Resume Copy With Different Bytes');
    expect(sha256Hex(tamperedPdf)).not.toBe(SYNTHETIC_RESUME_SHA256);

    const tamperedRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attempt2.attemptRef)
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
    const receipt2 = (tamperedRes.body as { receipt: { receiptId: string } }).receipt.receiptId;

    const evidence2 = await request(apps.channelApp)
      .get(`/channel/attempts/${attempt2.attemptRef}/evidence`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(evidence2.status).toBe(200);
    expect(evidence2.body).toMatchObject({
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

    const completeBadPdf = await request(apps.channelApp)
      .post(`/channel/attempts/${attempt2.attemptRef}/complete`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ receiptId: receipt2 });
    expect(completeBadPdf.status).toBe(409);
    expect(completeBadPdf.body).toMatchObject({
      code: 'REVIEW_VERIFICATION_FAILED',
      failureReasons: ['PDF_BYTES_MISMATCH'],
    });
  });

  it('enforces one unified posting-currency rule across all 6 lifecycle operations and monotonic revision through reset', async () => {
    const { apps } = setup();
    const submittedBeforeChange = await issueAttempt(apps);
    const pendingBeforeChange = await issueAttempt(apps);

    // Submit the first attempt cleanly on rev 1 / v1
    const subRes = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', submittedBeforeChange.attemptRef)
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
    expect(subRes.status).toBe(201);
    const receiptBeforeChange = (subRes.body as { receipt: { receiptId: string } }).receipt
      .receiptId;

    // Transition posting to changed -> bumps monotonic revision to 2
    const changeRes = await request(apps.channelApp)
      .post(`/channel/postings/${DEFAULT_POSTING_ID}/state`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({
        state: 'changed',
        postingVersion: 'v2',
        paySummary: '$17 to $18 an hour',
        facts: { hourlyPayMin: 17, hourlyPayMax: 18, overnightShifts: true },
      });
    expect(changeRes.status).toBe(200);
    expect(changeRes.body).toMatchObject({
      state: 'changed',
      postingVersion: 'v2',
      postingRevision: 2,
    });

    // 1. Issue attempt while changed -> rejected (409 POSTING_CHANGED)
    const issueWhileChanged = await request(apps.channelApp)
      .post('/channel/attempts')
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({
        postingId: DEFAULT_POSTING_ID,
        expectedFields: SYNTHETIC_PARTICIPANT_DEFAULTS,
      });
    expect(issueWhileChanged.status).toBe(409);
    expect(issueWhileChanged.body).toMatchObject({ code: 'POSTING_CHANGED' });

    // 2. Form availability while changed -> 409
    const formWhileChanged = await request(apps.publicApp).get(pendingBeforeChange.formPath);
    expect(formWhileChanged.status).toBe(409);

    // 3. Submit while changed -> 409 POSTING_CHANGED
    const submitWhileChanged = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', pendingBeforeChange.attemptRef)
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
    expect(submitWhileChanged.status).toBe(409);
    expect(submitWhileChanged.body).toMatchObject({ code: 'POSTING_CHANGED' });

    // 4. Evidence while changed -> postingStillCurrent false, validForReview false, POSTING_CHANGED
    const evidenceWhileChanged = await request(apps.channelApp)
      .get(`/channel/attempts/${submittedBeforeChange.attemptRef}/evidence`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(evidenceWhileChanged.status).toBe(200);
    expect(evidenceWhileChanged.body).toMatchObject({
      postingStillCurrent: false,
      validForReview: false,
      failureReasons: ['POSTING_CHANGED'],
    });

    // 5. Verify while changed -> verified false, POSTING_CHANGED
    const verifyWhileChanged = await request(apps.channelApp)
      .post(`/channel/attempts/${submittedBeforeChange.attemptRef}/verify`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ receiptId: receiptBeforeChange });
    expect(verifyWhileChanged.status).toBe(200);
    expect(verifyWhileChanged.body).toMatchObject({
      verified: false,
      postingStillCurrent: false,
      failureReasons: ['POSTING_CHANGED'],
    });

    // 6. Complete while changed -> rejected 409 POSTING_CHANGED
    const completeWhileChanged = await request(apps.channelApp)
      .post(`/channel/attempts/${submittedBeforeChange.attemptRef}/complete`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ receiptId: receiptBeforeChange });
    expect(completeWhileChanged.status).toBe(409);
    expect(completeWhileChanged.body).toMatchObject({ code: 'POSTING_CHANGED' });

    // Display-version reuse is prevented
    const reuseVersionRes = await request(apps.channelApp)
      .post(`/channel/postings/${DEFAULT_POSTING_ID}/state`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ state: 'open', postingVersion: 'v1' });
    expect(reuseVersionRes.status).toBe(409);
    expect(reuseVersionRes.body).toMatchObject({ code: 'POSTING_VERSION_CONFLICT' });

    // Resetting to baseline monotonically increments postingRevision (3) and allocates a fresh postingVersion (v3)
    const resetRes = await request(apps.channelApp)
      .post(`/channel/postings/${DEFAULT_POSTING_ID}/state`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ state: 'open', resetToBaseline: true });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body).toMatchObject({
      state: 'open',
      postingRevision: 3,
      postingVersion: 'v3',
    });

    // Stale rev-1 attempt STILL fails after reset across form, submit, evidence, verify, and completion
    expect((await request(apps.publicApp).get(pendingBeforeChange.formPath)).status).toBe(409);
    const staleComplete = await request(apps.channelApp)
      .post(`/channel/attempts/${submittedBeforeChange.attemptRef}/complete`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ receiptId: receiptBeforeChange });
    expect(staleComplete.status).toBe(409);
    expect(staleComplete.body).toMatchObject({ code: 'POSTING_CHANGED' });

    // Closed posting blocks all 6 operations cleanly too
    const closeRes = await request(apps.channelApp)
      .post(`/channel/postings/${DEFAULT_POSTING_ID}/state`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ state: 'closed' });
    expect(closeRes.status).toBe(200);
    expect(closeRes.body).toMatchObject({ state: 'closed', postingRevision: 4 });

    const issueClosed = await request(apps.channelApp)
      .post('/channel/attempts')
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({
        postingId: DEFAULT_POSTING_ID,
        expectedFields: SYNTHETIC_PARTICIPANT_DEFAULTS,
      });
    expect(issueClosed.status).toBe(409);
    expect(issueClosed.body).toMatchObject({ code: 'POSTING_CLOSED' });

    const completeClosed = await request(apps.channelApp)
      .post(`/channel/attempts/${submittedBeforeChange.attemptRef}/complete`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ receiptId: receiptBeforeChange });
    expect(completeClosed.status).toBe(409);
    expect(completeClosed.body).toMatchObject({ code: 'POSTING_CLOSED' });
  });

  it('returns truthful terminal state for cancel/supersede, allows same-state replay, validates replacement refs, and supports genuine expired restart', async () => {
    const { apps, clock } = setup();

    // Unknown supersedesAttemptRef is rejected with 404
    const unknownSupersede = await request(apps.channelApp)
      .post('/channel/attempts')
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({
        postingId: DEFAULT_POSTING_ID,
        expectedFields: SYNTHETIC_PARTICIPANT_DEFAULTS,
        supersedesAttemptRef: 'att_does_not_exist',
      });
    expect(unknownSupersede.status).toBe(404);
    expect(unknownSupersede.body).toMatchObject({ code: 'ATTEMPT_NOT_FOUND' });

    // Cancel supports same-state replay and rejects supersede afterward
    const attemptCancel = await issueAttempt(apps);
    const cancelFirst = await request(apps.channelApp)
      .post(`/channel/attempts/${attemptCancel.attemptRef}/cancel`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(cancelFirst.status).toBe(200);
    expect(cancelFirst.body).toMatchObject({ status: 'cancelled', replayed: false, purged: true });

    const cancelReplay = await request(apps.channelApp)
      .post(`/channel/attempts/${attemptCancel.attemptRef}/cancel`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(cancelReplay.status).toBe(200);
    expect(cancelReplay.body).toMatchObject({ status: 'cancelled', replayed: true, purged: true });

    const supersedeCancelled = await request(apps.channelApp)
      .post(`/channel/attempts/${attemptCancel.attemptRef}/supersede`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(supersedeCancelled.status).toBe(410);
    expect(supersedeCancelled.body).toMatchObject({ code: 'ATTEMPT_CANCELLED' });

    // Supersede supports same-state replay and rejects cancel or second replacement afterward
    const attemptSup = await issueAttempt(apps);
    const supFirst = await request(apps.channelApp)
      .post(`/channel/attempts/${attemptSup.attemptRef}/supersede`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(supFirst.status).toBe(200);
    expect(supFirst.body).toMatchObject({ status: 'superseded', replayed: false, purged: true });

    const supReplay = await request(apps.channelApp)
      .post(`/channel/attempts/${attemptSup.attemptRef}/supersede`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(supReplay.status).toBe(200);
    expect(supReplay.body).toMatchObject({ status: 'superseded', replayed: true, purged: true });

    const cancelSuperseded = await request(apps.channelApp)
      .post(`/channel/attempts/${attemptSup.attemptRef}/cancel`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(cancelSuperseded.status).toBe(410);
    expect(cancelSuperseded.body).toMatchObject({ code: 'ATTEMPT_SUPERSEDED' });

    const replaceAlreadySuperseded = await request(apps.channelApp)
      .post('/channel/attempts')
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({
        postingId: DEFAULT_POSTING_ID,
        expectedFields: SYNTHETIC_PARTICIPANT_DEFAULTS,
        supersedesAttemptRef: attemptSup.attemptRef,
      });
    expect(replaceAlreadySuperseded.status).toBe(410);
    expect(replaceAlreadySuperseded.body).toMatchObject({ code: 'ATTEMPT_SUPERSEDED' });

    // Completed attempt cannot be cancelled, superseded, or replaced
    const attemptDone = await issueAttempt(apps);
    const doneSub = await request(apps.publicApp)
      .post(`/jobs/${DEFAULT_POSTING_ID}/apply`)
      .set('Accept', 'application/json')
      .field('attemptRef', attemptDone.attemptRef)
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
    const doneReceipt = (doneSub.body as { receipt: { receiptId: string } }).receipt.receiptId;
    const doneComplete = await request(apps.channelApp)
      .post(`/channel/attempts/${attemptDone.attemptRef}/complete`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      .send({ receiptId: doneReceipt });
    expect(doneComplete.status).toBe(200);

    expect(
      (
        await request(apps.channelApp)
          .post(`/channel/attempts/${attemptDone.attemptRef}/cancel`)
          .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      ).status,
    ).toBe(410);
    expect(
      (
        await request(apps.channelApp)
          .post(`/channel/attempts/${attemptDone.attemptRef}/supersede`)
          .set('Authorization', `Bearer ${CHANNEL_TOKEN}`)
      ).status,
    ).toBe(410);

    // Genuine expired restart: expired attempt stays truthfully expired and allows fresh replacement
    const attemptExp = await issueAttempt(apps, { ttlMs: 60_000 });
    clock.advance(60_001);

    const supersedeExpired = await request(apps.channelApp)
      .post(`/channel/attempts/${attemptExp.attemptRef}/supersede`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(supersedeExpired.status).toBe(410);
    expect(supersedeExpired.body).toMatchObject({ code: 'ATTEMPT_EXPIRED' });

    const restartAfterExpiry = await issueAttempt(apps, {
      ttlMs: 60_000,
      supersedesAttemptRef: attemptExp.attemptRef,
    });
    expect(restartAfterExpiry.replacedAttemptPriorStatus).toBe('expired');
    expect(restartAfterExpiry.attemptRef).not.toBe(attemptExp.attemptRef);

    // Old expired ref remains truthfully 410 ATTEMPT_EXPIRED
    const oldExpiredCheck = await request(apps.channelApp)
      .get(`/channel/attempts/${attemptExp.attemptRef}/evidence`)
      .set('Authorization', `Bearer ${CHANNEL_TOKEN}`);
    expect(oldExpiredCheck.status).toBe(410);
    expect(oldExpiredCheck.body).toMatchObject({ code: 'ATTEMPT_EXPIRED' });
  });

  it('releases partly started listeners on bind errors, shares one close promise, and disposes memory even if server close fails', async () => {
    // Non-loopback private channel host rejected at startup
    await expect(
      startReceiverServers({
        channelToken: CHANNEL_TOKEN,
        channelHost: '0.0.0.0',
      }),
    ).rejects.toThrow(/loopback/i);

    // Occupy a loopback TCP port to trigger a reliable channel bind failure after public listener starts
    const blocker = net.createServer();
    await new Promise<void>((resolveListen, rejectListen) => {
      blocker.once('error', rejectListen);
      blocker.listen(0, '127.0.0.1', () => {
        resolveListen();
      });
    });
    const addr = blocker.address();
    if (addr === null || typeof addr === 'string') {
      blocker.close();
      throw new Error('Expected TCP address');
    }
    const occupiedPort = addr.port;

    try {
      await expect(
        startReceiverServers({
          channelToken: CHANNEL_TOKEN,
          publicPort: 0,
          channelPort: occupiedPort,
        }),
      ).rejects.toThrow(/EADDRINUSE|listen/i);
    } finally {
      await new Promise<void>((resolveClose) => {
        blocker.close(() => {
          resolveClose();
        });
      });
    }

    // Shared close promise and memory disposal even when underlying server.close fails
    const running = await startReceiverServers({
      channelToken: CHANNEL_TOKEN,
      publicPort: 0,
      channelPort: 0,
      revision: 'shutdown-test',
    });

    const handle = running.store.createAttempt({
      postingId: DEFAULT_POSTING_ID,
      expectedFields: SYNTHETIC_PARTICIPANT_DEFAULTS,
    });
    running.store.submitForm({
      postingId: DEFAULT_POSTING_ID,
      attemptRef: handle.attemptRef,
      fields: SYNTHETIC_PARTICIPANT_DEFAULTS,
      file: {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
        bytes: SYNTHETIC_RESUME_PDF_BYTES,
      },
    });
    expect(running.store.hasRetainedPayload(handle.attemptRef)).toBe(true);

    const closePromise1 = running.close();
    const closePromise2 = running.close();
    expect(closePromise1).toBe(closePromise2);
    await closePromise1;

    expect(running.store.hasRetainedPayload(handle.attemptRef)).toBe(false);

    // Even when a listener's close callback reports an error, memory is still disposed and shared promise rejects
    const failingCloseServer = await startReceiverServers({
      channelToken: CHANNEL_TOKEN,
      publicPort: 0,
      channelPort: 0,
      revision: 'close-error-test',
    });
    const h2 = failingCloseServer.store.createAttempt({
      postingId: DEFAULT_POSTING_ID,
      expectedFields: SYNTHETIC_PARTICIPANT_DEFAULTS,
    });
    failingCloseServer.store.submitForm({
      postingId: DEFAULT_POSTING_ID,
      attemptRef: h2.attemptRef,
      fields: SYNTHETIC_PARTICIPANT_DEFAULTS,
      file: {
        filename: SYNTHETIC_RESUME_FILENAME,
        contentType: 'application/pdf',
        bytes: SYNTHETIC_RESUME_PDF_BYTES,
      },
    });
    expect(failingCloseServer.store.hasRetainedPayload(h2.attemptRef)).toBe(true);

    let injectedFailure = false;
    const closeSpy = vi.spyOn(http.Server.prototype, 'close').mockImplementation(function (
      this: http.Server,
      cb?: (err?: Error) => void,
    ) {
      if (!injectedFailure) {
        injectedFailure = true;
        net.Server.prototype.close.call(this, () => {
          cb?.(new Error('simulated listener close failure'));
        });
        return this;
      }
      net.Server.prototype.close.call(this, cb);
      return this;
    });

    try {
      const p1 = failingCloseServer.close();
      const p2 = failingCloseServer.close();
      expect(p1).toBe(p2);
      await expect(p1).rejects.toThrow('simulated listener close failure');
      expect(failingCloseServer.store.hasRetainedPayload(h2.attemptRef)).toBe(false);
    } finally {
      closeSpy.mockRestore();
    }
  });
});
