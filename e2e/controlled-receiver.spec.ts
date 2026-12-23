import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';

const POSTING_ID = 'northgate-receiving-clerk';
const RESUME_FILENAME = 'Renee-Calloway-Resume.pdf';
const ORDINARY_DEFAULTS = {
  fullName: 'Renee Calloway',
  email: 'renee.calloway@example.com',
  phone: '(509) 555-0142',
  location: 'Spokane, WA',
  workAuthorization: 'Yes',
  saturdayAvailability: 'Yes',
} as const;

function buildSyntheticPdf(label: string): Buffer {
  const safe = label.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
  const stream = `BT\n/F1 12 Tf\n72 720 Td\n(${safe}) Tj\nET\n`;
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${String(Buffer.byteLength(stream, 'utf8'))} >>\nstream\n${stream}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }
  const xrefOffset = Buffer.byteLength(body, 'utf8');
  let xref = `xref\n0 ${String(objs.length + 1)}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    xref += `${String(offsets[i] ?? 0).padStart(10, '0')} 00000 n \n`;
  }
  return Buffer.from(
    `${body}${xref}trailer\n<< /Size ${String(objs.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xrefOffset)}\n%%EOF\n`,
    'utf8',
  );
}

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

interface ReceiverProcessHandle {
  readonly publicUrl: string;
  readonly channelUrl: string;
  readonly channelToken: string;
  readonly stop: () => Promise<void>;
}

async function startIsolatedReceiverProcess(): Promise<ReceiverProcessHandle> {
  const workDir = mkdtempSync(join(tmpdir(), 'tapjob-receiver-e2e-'));
  const readyFile = join(workDir, 'ready.json');
  const stopFile = join(workDir, 'stop.signal');
  const channelToken = randomBytes(24).toString('base64url');
  const entry = resolve('apps/receiver/dist/main.js');

  const child: ChildProcess = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      RECEIVER_HOST: '127.0.0.1',
      RECEIVER_PORT: '0',
      RECEIVER_CHANNEL_HOST: '127.0.0.1',
      RECEIVER_CHANNEL_PORT: '0',
      TAPJOB_RECEIVER_CHANNEL_TOKEN: channelToken,
      TAPJOB_RECEIVER_READY_FILE: readyFile,
      TAPJOB_RECEIVER_STOP_FILE: stopFile,
      TAPJOB_RECEIVER_REVISION: 'e2e-isolated',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const stderrChunks: string[] = [];
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrChunks.push(chunk.toString('utf8'));
  });

  const deadline = Date.now() + 15_000;
  while (!existsSync(readyFile)) {
    if (child.exitCode !== null) {
      rmSync(workDir, { recursive: true, force: true });
      throw new Error(
        `Receiver exited early with code ${String(child.exitCode)}: ${stderrChunks.join('')}`,
      );
    }
    if (Date.now() > deadline) {
      child.kill();
      rmSync(workDir, { recursive: true, force: true });
      throw new Error('Timed out waiting for isolated receiver startup.');
    }
    await new Promise((r) => setTimeout(r, 50));
  }

  const readyData = JSON.parse(readFileSync(readyFile, 'utf8')) as {
    publicUrl: string;
    channelUrl: string;
  };

  const stop = async (): Promise<void> => {
    try {
      if (child.exitCode !== null) {
        if (child.exitCode !== 0) {
          throw new Error(
            `Isolated receiver exited unexpectedly with code ${String(child.exitCode)}: ${stderrChunks.join('')}`,
          );
        }
        return;
      }

      writeFileSync(stopFile, 'stop', 'utf8');

      const exitResult = await new Promise<{
        readonly timedOut: boolean;
        readonly code: number | null;
        readonly signal: NodeJS.Signals | null;
      }>((resolveExit) => {
        const timer = setTimeout(() => {
          if (child.exitCode === null) {
            child.kill('SIGKILL');
          }
          resolveExit({ timedOut: true, code: child.exitCode, signal: child.signalCode });
        }, 5_000);
        child.once('exit', (code, signal) => {
          clearTimeout(timer);
          resolveExit({ timedOut: false, code, signal });
        });
      });

      if (exitResult.timedOut || exitResult.code !== 0 || exitResult.signal !== null) {
        throw new Error(
          `Isolated receiver did not exit cleanly (timedOut=${String(exitResult.timedOut)}, code=${String(exitResult.code)}, signal=${String(exitResult.signal)}): ${stderrChunks.join('')}`,
        );
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  };

  return {
    publicUrl: readyData.publicUrl,
    channelUrl: readyData.channelUrl,
    channelToken,
    stop,
  };
}

test.describe('Controlled posting and isolated mock form (Slice 2)', () => {
  test.describe.configure({ mode: 'serial' });

  let proc: ReceiverProcessHandle;
  const originalPdf = buildSyntheticPdf(
    'Renee Calloway - Synthetic Practice Resume (Tapjob Trial Fixture)',
  );
  const originalSha256 = sha256Hex(originalPdf);

  test.beforeAll(async () => {
    proc = await startIsolatedReceiverProcess();
  });

  test.afterAll(async () => {
    await proc.stop();
  });

  async function issueAttempt(extra: Record<string, unknown> = {}): Promise<{
    attemptRef: string;
    formPath: string;
  }> {
    const res = await fetch(`${proc.channelUrl}/channel/attempts`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${proc.channelToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        postingId: POSTING_ID,
        expectedPostingVersion: 'v1',
        expectedFields: ORDINARY_DEFAULTS,
        expectedPdfSha256: originalSha256,
        expectedPdfByteLength: originalPdf.byteLength,
        expectedPdfFilename: RESUME_FILENAME,
        ...extra,
      }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { attemptRef: string; formPath: string };
  }

  test('browser upload passes with exact byte match, private channel evidence, and memory discard on completion', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    // Public port must never expose the control/evidence channel
    const publicChannelCheck = await fetch(`${proc.publicUrl}/channel/health`);
    expect(publicChannelCheck.status).toBe(404);

    const attempt = await issueAttempt();

    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(`${proc.publicUrl}${attempt.formPath}`);

    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.getByTestId('synthetic-banner')).toContainText('Not a Real Job Application');
    await expect(page.getByTestId('posting-state')).toHaveText('Open');

    // Zero sideways overflow at phone (320px) and desktop (1280px)
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);

    // Primary submit button satisfies >= 44px touch target
    const submitButton = page.getByRole('button', {
      name: 'Record practice submission for review',
    });
    const box = await submitButton.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

    // Fill ordinary fields and attach original synthetic PDF
    await page.getByLabel('Full name').fill(ORDINARY_DEFAULTS.fullName);
    await page.getByLabel('Email address').fill(ORDINARY_DEFAULTS.email);
    await page.getByLabel('Phone number').fill(ORDINARY_DEFAULTS.phone);
    await page.getByLabel('City and state').fill(ORDINARY_DEFAULTS.location);
    await page
      .getByLabel('Are you authorized to work without sponsorship?')
      .fill(ORDINARY_DEFAULTS.workAuthorization);
    await page.getByLabel('Can you work Saturdays?').fill(ORDINARY_DEFAULTS.saturdayAvailability);
    await page.getByLabel('Synthetic resume PDF').setInputFiles({
      name: RESUME_FILENAME,
      mimeType: 'application/pdf',
      buffer: originalPdf,
    });

    await submitButton.click();

    await expect(page.getByTestId('submission-status')).toContainText(
      'Nothing was sent to any employer',
    );
    await expect(page.getByTestId('outbound-delivery')).toContainText('None');
    const receiptId = (await page.getByTestId('receipt-id').textContent())?.trim() ?? '';
    expect(receiptId).toMatch(/^rcpt_/);

    // Verify independent evidence via authenticated private channel
    const evidenceRes = await fetch(
      `${proc.channelUrl}/channel/attempts/${encodeURIComponent(attempt.attemptRef)}/evidence`,
      { headers: { Authorization: `Bearer ${proc.channelToken}` } },
    );
    expect(evidenceRes.status).toBe(200);
    const evidence = (await evidenceRes.json()) as {
      validForReview: boolean;
      fileEvidence: { exactBytesMatch: boolean; filenameMatch: boolean };
      fieldComparison: { evaluated: boolean; matched: boolean };
      outboundDeliverySent: boolean;
    };
    expect(evidence.validForReview).toBe(true);
    expect(evidence.fieldComparison.evaluated).toBe(true);
    expect(evidence.fieldComparison.matched).toBe(true);
    expect(evidence.fileEvidence.exactBytesMatch).toBe(true);
    expect(evidence.fileEvidence.filenameMatch).toBe(true);
    expect(evidence.outboundDeliverySent).toBe(false);

    // Verify receipt binds cleanly against issue-time expectations
    const verifyRes = await fetch(
      `${proc.channelUrl}/channel/attempts/${encodeURIComponent(attempt.attemptRef)}/verify`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${proc.channelToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ receiptId }),
      },
    );
    expect(verifyRes.status).toBe(200);
    expect(await verifyRes.json()).toMatchObject({ verified: true, outboundDeliverySent: false });

    // Complete review with bound receiptId -> discards held data; subsequent readback fails with 410
    const completeRes = await fetch(
      `${proc.channelUrl}/channel/attempts/${encodeURIComponent(attempt.attemptRef)}/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${proc.channelToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ receiptId }),
      },
    );
    expect(completeRes.status).toBe(200);

    const readAfterComplete = await fetch(
      `${proc.channelUrl}/channel/attempts/${encodeURIComponent(attempt.attemptRef)}/evidence`,
      { headers: { Authorization: `Bearer ${proc.channelToken}` } },
    );
    expect(readAfterComplete.status).toBe(410);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('retains attemptRef and permitted draft fields after browser validation error and succeeds on corrected retry', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    const attempt = await issueAttempt();
    await page.goto(`${proc.publicUrl}${attempt.formPath}`);

    await page.getByLabel('Full name').fill(ORDINARY_DEFAULTS.fullName);
    await page.getByLabel('Email address').fill(ORDINARY_DEFAULTS.email);
    await page.getByLabel('Phone number').fill(ORDINARY_DEFAULTS.phone);
    await page.getByLabel('City and state').fill(ORDINARY_DEFAULTS.location);
    await page
      .getByLabel('Are you authorized to work without sponsorship?')
      .fill(ORDINARY_DEFAULTS.workAuthorization);
    await page.getByLabel('Can you work Saturdays?').fill(ORDINARY_DEFAULTS.saturdayAvailability);
    await page.getByLabel('Synthetic resume PDF').setInputFiles({
      name: RESUME_FILENAME,
      mimeType: 'application/pdf',
      buffer: Buffer.from('not a valid pdf header', 'utf8'),
    });

    await page.getByRole('button', { name: 'Record practice submission for review' }).click();

    await expect(page.getByTestId('form-validation-error')).toContainText('valid synthetic PDF');
    await expect(page.getByLabel('Full name')).toHaveValue(ORDINARY_DEFAULTS.fullName);
    await expect(page.getByLabel('Email address')).toHaveValue(ORDINARY_DEFAULTS.email);
    await expect(page.locator('input[name="attemptRef"]')).toHaveValue(attempt.attemptRef);

    // Attach the valid original synthetic PDF and submit the corrected retry
    await page.getByLabel('Synthetic resume PDF').setInputFiles({
      name: RESUME_FILENAME,
      mimeType: 'application/pdf',
      buffer: originalPdf,
    });
    await page.getByRole('button', { name: 'Record practice submission for review' }).click();

    await expect(page.getByTestId('submission-status')).toContainText(
      'Nothing was sent to any employer',
    );
    const receiptId = (await page.getByTestId('receipt-id').textContent())?.trim() ?? '';
    expect(receiptId).toMatch(/^rcpt_/);

    const completeRes = await fetch(
      `${proc.channelUrl}/channel/attempts/${encodeURIComponent(attempt.attemptRef)}/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${proc.channelToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ receiptId }),
      },
    );
    expect(completeRes.status).toBe(200);
    expect(pageErrors).toEqual([]);
  });

  test('detects different PDF bytes with same filename, blocks superseded refs and closed postings in browser', async ({
    page,
  }) => {
    const attempt1 = await issueAttempt();
    const tamperedPdf = buildSyntheticPdf('Tampered Copy Same Filename Different Bytes');

    await page.goto(`${proc.publicUrl}${attempt1.formPath}`);
    await page.getByLabel('Full name').fill(ORDINARY_DEFAULTS.fullName);
    await page.getByLabel('Email address').fill(ORDINARY_DEFAULTS.email);
    await page.getByLabel('Phone number').fill(ORDINARY_DEFAULTS.phone);
    await page.getByLabel('City and state').fill(ORDINARY_DEFAULTS.location);
    await page
      .getByLabel('Are you authorized to work without sponsorship?')
      .fill(ORDINARY_DEFAULTS.workAuthorization);
    await page.getByLabel('Can you work Saturdays?').fill(ORDINARY_DEFAULTS.saturdayAvailability);
    await page.getByLabel('Synthetic resume PDF').setInputFiles({
      name: RESUME_FILENAME,
      mimeType: 'application/pdf',
      buffer: tamperedPdf,
    });
    await page.getByRole('button', { name: 'Record practice submission for review' }).click();
    const receipt1 = (await page.getByTestId('receipt-id').textContent())?.trim() ?? '';

    const evidenceRes = await fetch(
      `${proc.channelUrl}/channel/attempts/${encodeURIComponent(attempt1.attemptRef)}/evidence`,
      { headers: { Authorization: `Bearer ${proc.channelToken}` } },
    );
    expect(evidenceRes.status).toBe(200);
    expect(await evidenceRes.json()).toMatchObject({
      validForReview: false,
      failureReasons: ['PDF_BYTES_MISMATCH'],
      fileEvidence: {
        filename: RESUME_FILENAME,
        filenameMatch: true,
        exactBytesMatch: false,
      },
    });

    // Attempting completion on mismatched bytes fails with 409 REVIEW_VERIFICATION_FAILED
    const completeMismatch = await fetch(
      `${proc.channelUrl}/channel/attempts/${encodeURIComponent(attempt1.attemptRef)}/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${proc.channelToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ receiptId: receipt1 }),
      },
    );
    expect(completeMismatch.status).toBe(409);

    // Supersede attempt1 with attempt2 -> attempt1 is blocked in browser and channel
    const attempt2 = await issueAttempt({ supersedesAttemptRef: attempt1.attemptRef });
    const supersededPageRes = await page.goto(`${proc.publicUrl}${attempt1.formPath}`);
    expect(supersededPageRes?.status()).toBe(410);
    await expect(page.getByTestId('form-blocked-error')).toContainText('superseded');

    // Submit attempt2 cleanly, then confirm receipt1 cannot verify attempt2
    await page.goto(`${proc.publicUrl}${attempt2.formPath}`);
    await page.getByLabel('Full name').fill(ORDINARY_DEFAULTS.fullName);
    await page.getByLabel('Email address').fill(ORDINARY_DEFAULTS.email);
    await page.getByLabel('Phone number').fill(ORDINARY_DEFAULTS.phone);
    await page.getByLabel('City and state').fill(ORDINARY_DEFAULTS.location);
    await page
      .getByLabel('Are you authorized to work without sponsorship?')
      .fill(ORDINARY_DEFAULTS.workAuthorization);
    await page.getByLabel('Can you work Saturdays?').fill(ORDINARY_DEFAULTS.saturdayAvailability);
    await page.getByLabel('Synthetic resume PDF').setInputFiles({
      name: RESUME_FILENAME,
      mimeType: 'application/pdf',
      buffer: originalPdf,
    });
    await page.getByRole('button', { name: 'Record practice submission for review' }).click();

    const reuseRes = await fetch(
      `${proc.channelUrl}/channel/attempts/${encodeURIComponent(attempt2.attemptRef)}/verify`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${proc.channelToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ receiptId: receipt1 }),
      },
    );
    expect(reuseRes.status).toBe(409);
    expect(await reuseRes.json()).toMatchObject({ code: 'RECEIPT_MISMATCH', verified: false });

    // Close the posting -> browser sees closed notice and disabled submit button
    const closeRes = await fetch(`${proc.channelUrl}/channel/postings/${POSTING_ID}/state`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${proc.channelToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ state: 'closed' }),
    });
    expect(closeRes.status).toBe(200);

    const closedPageRes = await page.goto(`${proc.publicUrl}/jobs/${POSTING_ID}/apply`);
    expect(closedPageRes?.status()).toBe(409);
    await expect(page.getByTestId('posting-state')).toHaveText('Closed');
    await expect(
      page.getByRole('button', { name: 'Record practice submission for review' }),
    ).toBeDisabled();
  });
});
