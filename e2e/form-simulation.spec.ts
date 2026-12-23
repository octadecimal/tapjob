import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const RESUME_FILENAME = 'Renee-Calloway-Resume.pdf';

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

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
}

async function waitForProcessStop(child: ChildProcess, stopFile: string): Promise<void> {
  if (child.exitCode !== null) {
    return;
  }
  writeFileSync(stopFile, 'stop', 'utf8');
  await new Promise<void>((resolveStop) => {
    const timer = setTimeout(() => {
      child.kill();
      resolveStop();
    }, 5_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolveStop();
    });
  });
}

interface IsolatedSlice9Stack {
  readonly apiUrl: string;
  readonly receiverPublicUrl: string;
  readonly dbPath: string;
  readonly workDir: string;
  readonly stop: () => Promise<void>;
}

async function startIsolatedSlice9Stack(): Promise<IsolatedSlice9Stack> {
  const workDir = mkdtempSync(join(tmpdir(), 'tapjob-slice9-e2e-'));
  const receiverReadyFile = join(workDir, 'receiver-ready.json');
  const receiverStopFile = join(workDir, 'receiver-stop.signal');
  const apiStopFile = join(workDir, 'api-stop.signal');
  const dbPath = join(workDir, 'tapjob.sqlite');
  const channelToken = randomBytes(24).toString('base64url');

  const receiverEntry = resolve('apps/receiver/dist/main.js');
  const apiEntry = resolve('apps/api/dist/main.js');
  const webDistDir = resolve('apps/web/dist');

  const receiverChild = spawn(process.execPath, [receiverEntry], {
    env: {
      ...process.env,
      RECEIVER_HOST: '127.0.0.1',
      RECEIVER_PORT: '0',
      RECEIVER_CHANNEL_HOST: '127.0.0.1',
      RECEIVER_CHANNEL_PORT: '0',
      TAPJOB_RECEIVER_CHANNEL_TOKEN: channelToken,
      TAPJOB_RECEIVER_READY_FILE: receiverReadyFile,
      TAPJOB_RECEIVER_STOP_FILE: receiverStopFile,
      TAPJOB_RECEIVER_REVISION: 'slice9-e2e',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const receiverStderr: string[] = [];
  receiverChild.stderr.on('data', (c: Buffer) => receiverStderr.push(c.toString('utf8')));

  const receiverDeadline = Date.now() + 15_000;
  while (!existsSync(receiverReadyFile)) {
    if (receiverChild.exitCode !== null) {
      rmSync(workDir, { recursive: true, force: true });
      throw new Error(`Receiver exited early: ${receiverStderr.join('')}`);
    }
    if (Date.now() > receiverDeadline) {
      receiverChild.kill();
      rmSync(workDir, { recursive: true, force: true });
      throw new Error('Timed out waiting for isolated receiver.');
    }
    await new Promise((r) => setTimeout(r, 50));
  }

  const receiverInfo = JSON.parse(readFileSync(receiverReadyFile, 'utf8')) as {
    publicUrl: string;
    channelUrl: string;
  };

  // Pick a fresh ephemeral loopback port by letting API listen on port 0 and reading stdout URL.
  const apiChild = spawn(process.execPath, [apiEntry], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: '0',
      TAPJOB_DB_PATH: dbPath,
      TAPJOB_WEB_DIST_DIR: webDistDir,
      TAPJOB_AUTH_PROVIDER: 'fake',
      TAPJOB_ALLOW_FAKE_AUTH: 'true',
      TAPJOB_OPERATOR_GOOGLE_SUB: 'fake-sub-operator-dana',
      TAPJOB_OPERATOR_EMAIL: 'dana.whitfield@example.com',
      TAPJOB_OPERATOR_NAME: 'Dana Whitfield',
      TAPJOB_RECEIVER_PUBLIC_URL: receiverInfo.publicUrl,
      TAPJOB_RECEIVER_CHANNEL_URL: receiverInfo.channelUrl,
      TAPJOB_RECEIVER_CHANNEL_TOKEN: channelToken,
      TAPJOB_STOP_FILE: apiStopFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let apiUrl = '';
  const apiStdout: string[] = [];
  const apiStderr: string[] = [];
  apiChild.stdout.on('data', (c: Buffer) => {
    const text = c.toString('utf8');
    apiStdout.push(text);
    const match = /Tapjob API listening on (http:\/\/[^\s]+)/.exec(text);
    if (match?.[1] !== undefined) {
      apiUrl = match[1].replace(/\/+$/, '');
    }
  });
  apiChild.stderr.on('data', (c: Buffer) => apiStderr.push(c.toString('utf8')));

  const apiDeadline = Date.now() + 20_000;
  while (apiUrl.length === 0) {
    if (apiChild.exitCode !== null) {
      await waitForProcessStop(receiverChild, receiverStopFile);
      rmSync(workDir, { recursive: true, force: true });
      throw new Error(`API exited early: ${apiStderr.join('')}\n${apiStdout.join('')}`);
    }
    if (Date.now() > apiDeadline) {
      apiChild.kill();
      await waitForProcessStop(receiverChild, receiverStopFile);
      rmSync(workDir, { recursive: true, force: true });
      throw new Error('Timed out waiting for isolated Tapjob API.');
    }
    await new Promise((r) => setTimeout(r, 50));
  }

  return {
    apiUrl,
    receiverPublicUrl: receiverInfo.publicUrl,
    dbPath,
    workDir,
    stop: async () => {
      await Promise.all([
        waitForProcessStop(apiChild, apiStopFile),
        waitForProcessStop(receiverChild, receiverStopFile),
      ]);
      rmSync(workDir, { recursive: true, force: true });
    },
  };
}

test.describe('Tapjob Slice 9: Fill and explicitly simulate one controlled form', () => {
  test('completes paused one-off answer, controlled form submission, exact review, and explicit web-only simulation without horizontal overflow', async ({
    browser,
  }, testInfo) => {
    const stack = await startIsolatedSlice9Stack();
    const pdfBytes = buildSyntheticPdf('Renee Calloway - Synthetic Practice Resume (Slice 9 E2E)');
    const pdfFilePath = join(stack.workDir, RESUME_FILENAME);
    writeFileSync(pdfFilePath, pdfBytes);

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    const contextOptions = {
      baseURL: stack.apiUrl,
      ...(testInfo.project.use.viewport !== undefined
        ? { viewport: testInfo.project.use.viewport }
        : {}),
    };

    try {
      // 1. Operator signs in and creates one-time invitation
      const opContext = await browser.newContext(contextOptions);
      const opPage = await opContext.newPage();
      await opPage.goto('/admin');
      await opPage.getByRole('button', { name: 'Go to sign in' }).click();
      await opPage.getByRole('button', { name: 'Sign in with Google' }).click();
      await opPage.getByRole('button', { name: /Dana Whitfield \(Operator/ }).click();
      await expect(
        opPage.getByRole('heading', { level: 1, name: 'Accounts and Invitations' }),
      ).toBeVisible();
      await opPage.getByLabel(/Note/i).fill(`Slice 9 E2E ${testInfo.project.name}`);
      await opPage.getByRole('button', { name: 'Create one-time invitation' }).click();
      const inviteUrl = (await opPage.getByTestId('created-invitation-url').textContent())?.trim();
      const invitePath = new URL(inviteUrl ?? '').pathname;
      await opContext.close();

      // 2. Participant redeems invite and completes profile + uploads synthetic original PDF
      const participantContext = await browser.newContext(contextOptions);
      const page = await participantContext.newPage();
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text());
        }
      });
      page.on('pageerror', (err) => pageErrors.push(err.message));

      await page.goto(invitePath);
      await page.getByRole('button', { name: 'Sign in with Google' }).click();
      await page.locator('#sub').fill(`fake-sub-s9-${testInfo.project.name}`);
      await page.locator('#email').fill(`renee.s9.${testInfo.project.name}@example.com`);
      await page.locator('#name').fill('Renee Calloway');
      await page.getByRole('button', { name: 'Continue with custom identity' }).click();
      await expect(page).toHaveURL(/\/$/);

      const sessionJson = (await (await page.request.get('/api/auth/session')).json()) as {
        csrfToken: string;
      };
      const apiHeaders = {
        origin: stack.apiUrl,
        'x-tapjob-csrf': sessionJson.csrfToken,
        'x-tapjob-requested-with': 'fetch',
      };

      // Complete profile & upload original PDF through authenticated session APIs
      await page.request.put('/api/profile/steps/name', {
        headers: apiHeaders,
        data: { firstName: 'Renee', operationKey: 'op_e2e_name' },
      });
      await page.request.post('/api/profile/resume', {
        headers: {
          ...apiHeaders,
          'content-type': 'application/pdf',
          'x-tapjob-filename': encodeURIComponent(RESUME_FILENAME),
          'x-tapjob-operation-key': 'op_e2e_resume',
        },
        data: pdfBytes,
      });
      await page.request.put('/api/profile/steps/roles', {
        headers: apiHeaders,
        data: { desiredRoles: 'receiving clerk', operationKey: 'op_e2e_roles' },
      });
      await page.request.put('/api/profile/steps/location', {
        headers: apiHeaders,
        data: {
          location: 'Spokane, WA',
          workplaceModes: ['in_person'],
          relocation: 'no',
          operationKey: 'op_e2e_loc',
        },
      });
      await page.request.put('/api/profile/steps/musts', {
        headers: apiHeaders,
        data: {
          mustHaves: ['At least $19 an hour', 'No overnight shifts', 'No Sundays'],
          operationKey: 'op_e2e_musts',
        },
      });

      // Search controlled opening & lock reviewed single-job snapshot
      const searchRes = await page.request.post('/api/openings/search', {
        headers: apiHeaders,
        data: {
          operationKey: 'op_e2e_search',
          candidatePostingIds: ['northgate-receiving-clerk'],
        },
      });
      const searchBody = (await searchRes.json()) as { saved: { recordId: string }[] };
      const recordId = searchBody.saved[0]?.recordId ?? '';
      expect(recordId.length).toBeGreaterThan(0);

      const snapRes = await page.request.post('/api/openings/snapshots', {
        headers: apiHeaders,
        data: {
          scope: 'single',
          recordId,
          operationKey: 'op_e2e_snap',
        },
      });
      const draftSnap = (await snapRes.json()) as { id: string; version: number };

      const finRes = await page.request.post(`/api/openings/snapshots/${draftSnap.id}/finalize`, {
        headers: apiHeaders,
        data: { expectedVersion: draftSnap.version, operationKey: 'op_e2e_fin' },
      });
      const reviewedSnap = (await finRes.json()) as { id: string; version: number };

      // 3. Navigate from Reviewed Ready Set into Form Handoff & Review UI
      await page.goto(`/openings/review/${reviewedSnap.id}`);
      await assertNoHorizontalOverflow(page);
      await page.getByRole('link', { name: 'Open form handoff' }).click();
      await expect(page).toHaveURL(new RegExp(`/applications/${recordId}/review`));
      await expect(page.getByTestId('form-start-handoff-panel')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // Verify phone and work authorization inputs start empty (no synthetic defaults),
      // then enter them explicitly while leaving Saturday blank so it pauses cleanly!
      await expect(page.getByLabel('Phone number')).toHaveValue('');
      await expect(page.getByLabel('Work authorization')).toHaveValue('');
      await page.getByLabel('Phone number').fill('(509) 555-0142');
      await page.getByLabel('Work authorization').fill('Yes');
      await page.getByTestId('start-form-handoff-button').click();
      await expect(page.getByTestId('form-paused-or-terminal-panel')).toBeVisible();
      await expect(page.getByLabel('Are you available to work Saturdays?')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // Answer with one-off "Don't save this answer" checked (in-memory only!)
      const oneOffValue = 'Yes, Saturdays day shift';
      await page.getByLabel('Are you available to work Saturdays?').fill(oneOffValue);
      await page.getByRole('checkbox', { name: /Don’t save this answer/i }).check();
      await page.getByTestId('resume-paused-answer-button').click();

      // Now awaiting submission on the controlled receiver form!
      await expect(page.getByTestId('form-awaiting-submission-panel')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // Open the actual controlled receiver mock form in a second tab and fill + upload exact PDF
      const formHref = await page.getByTestId('open-controlled-form-link').getAttribute('href');
      expect(formHref).not.toBeNull();
      const receiverPage = await participantContext.newPage();
      await receiverPage.goto(formHref ?? '');
      await receiverPage.getByLabel(/Full name/i).fill('Renee Calloway');
      await receiverPage.getByLabel(/Email/i).fill(`renee.s9.${testInfo.project.name}@example.com`);
      await receiverPage.getByLabel(/Phone/i).fill('(509) 555-0142');
      await receiverPage.getByLabel(/City and state/i).fill('Spokane, WA');
      await receiverPage.getByLabel(/authorized to work/i).fill('Yes');
      await receiverPage.getByLabel(/Saturdays/i).fill(oneOffValue);
      await receiverPage.locator('input[type="file"]').setInputFiles(pdfFilePath);
      await receiverPage.getByRole('button', { name: /Record practice submission for review/i }).click();

      // Extract receipt ID from receiver confirmation page
      await expect(receiverPage.getByTestId('receipt-id')).toBeVisible();
      const receiptId = (await receiverPage.getByTestId('receipt-id').textContent())?.trim() ?? '';
      expect(receiptId).toMatch(/^rcpt_/);
      await receiverPage.close();

      // 4. Verify receipt in Tapjob -> exact review panel shows all 6 fields + exact PDF bytes verified
      await page.getByLabel('Controlled form receipt ID').fill(receiptId);
      await page.getByTestId('verify-receipt-button').click();

      await expect(page.getByTestId('form-exact-review-panel')).toBeVisible();
      await expect(page.getByTestId('form-review-fields-list')).toContainText(oneOffValue);
      await expect(page.getByTestId('form-review-pdf-evidence')).toContainText(
        'Exact PDF bytes verified',
      );
      await assertNoHorizontalOverflow(page);

      // 5. Explicit web-only "Complete simulation" action
      await page.getByTestId('complete-simulation-button').click();
      await expect(page.getByTestId('form-simulation-completed-panel')).toBeVisible();
      await expect(page.getByTestId('form-simulation-completed-panel')).toContainText(
        'Simulation only — nothing was sent to a real employer',
      );
      await assertNoHorizontalOverflow(page);

      // 6. Navigate to Application Detail timeline -> verify explicit simulation badge & event
      await page.getByRole('link', { name: 'See application timeline' }).click();
      await expect(page.getByTestId('detail-simulation-badge')).toBeVisible();
      await expect(page.getByTestId('detail-timeline')).toContainText(
        'Completed explicit simulation',
      );

      // Verify Saved Answers has ZERO saved answers (one-off opt-out was honored!)
      const answersJson = (await (await page.request.get('/api/answers')).json()) as {
        answers: unknown[];
      };
      expect(answersJson.answers).toHaveLength(0);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
      await participantContext.close();
    } finally {
      await stack.stop();
    }
  });
});
