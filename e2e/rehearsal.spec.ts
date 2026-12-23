/**
 * Slice 11: the complete journey on one production build, with simulated
 * external clients. See docs/trial/rehearsal.md for the expected evidence and
 * every substitution. A pass shows harness behavior only.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  applicationDetailResponseSchema,
  dashboardOverviewResponseSchema,
  type ApplicationDetailResponse,
  type DashboardOverviewResponse,
} from '@tapjob/shared';
import { z } from 'zod';
import { ExternalClient } from './rehearsal/external-client';
import {
  OPERATOR,
  startApi,
  startStack,
  stopApi,
  stopStack,
  type StackState,
} from './rehearsal/stack';
import { buildSyntheticPdf } from './synthetic-pdf';

const POSTING_ID = 'northgate-receiving-clerk';
const SATURDAY_ANSWER = 'Yes, Saturdays day shift';

interface Identity {
  readonly sub: string;
  readonly email: string;
  readonly name: string;
}

const traceLineSchema = z.object({
  serverPid: z.number(),
  surface: z.enum(['web', 'mcp']),
  path: z.string(),
  status: z.number(),
  tool: z.string().nullable(),
  credentialDigest: z.string().nullable(),
  reads: z.array(z.object({ recordId: z.string(), revision: z.number() })),
});

const accountStateSchema = z.object({
  records: z.array(z.object({ id: z.string(), status: z.string(), revision: z.number() })),
});

const receiptsSchema = z.object({
  applicationReference: z.string(),
  status: z.string(),
  revision: z.number(),
  receipts: z.array(
    z.object({ receiptKind: z.string(), eventTime: z.string(), revision: z.number() }),
  ),
});

const attemptSchema = z.object({
  attemptId: z.string(),
  attemptRef: z.string().nullable(),
  recordId: z.string(),
  status: z.string(),
  formUrl: z.string().nullable(),
});

const digest = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

function withDatabase<T>(state: StackState, use: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(state.dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return use(db);
  } finally {
    db.close();
  }
}

/** Resolves a traced credential digest to the account the server stored for it. */
function ownerOf(state: StackState, surface: 'web' | 'mcp', credentialDigest: string): string {
  const sql =
    surface === 'mcp'
      ? 'SELECT participant_id FROM mcp_grants WHERE access_token_hash = ?'
      : 'SELECT participant_id FROM web_sessions WHERE token_hash = ?';
  return withDatabase(state, (db) =>
    z.object({ participant_id: z.string() }).parse(db.prepare(sql).get(credentialDigest)),
  ).participant_id;
}

function readTrace(state: StackState) {
  return readFileSync(state.tracePath, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => traceLineSchema.parse(JSON.parse(line)));
}

async function signInAs(page: Page, identity: Identity): Promise<void> {
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await page.locator('#sub').fill(identity.sub);
  await page.locator('#email').fill(identity.email);
  await page.locator('#name').fill(identity.name);
  await page.getByRole('button', { name: 'Continue with custom identity' }).click();
}

async function assertNoOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, page.url()).toBeLessThanOrEqual(0);
}

/** Opens Home and returns what the dashboard itself fetched to render it. */
async function readHome(page: Page): Promise<DashboardOverviewResponse> {
  const fetched = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/dashboard',
  );
  await page.goto('/');
  const overview = dashboardOverviewResponseSchema.parse(await (await fetched).json());
  await expect(page.getByRole('heading', { level: 1, name: /Hello,/ })).toBeVisible();
  return overview;
}

async function readDetail(page: Page, recordId: string): Promise<ApplicationDetailResponse> {
  const fetched = page.waitForResponse(
    (response) => new URL(response.url()).pathname === `/api/dashboard/applications/${recordId}`,
  );
  await page.goto(`/applications/${recordId}`);
  const detail = applicationDetailResponseSchema.parse(await (await fetched).json());
  await expect(page.getByTestId('detail-timeline')).toBeVisible();
  return detail;
}

const comparable = (detail: ApplicationDetailResponse) => ({
  id: detail.record.id,
  revision: detail.record.revision,
  status: detail.record.status,
  events: detail.timeline.map(({ event }) => ({
    id: event.id,
    eventType: event.eventType,
    revision: event.revision,
    occurredAt: event.occurredAt,
  })),
});

test.describe('Tapjob Slice 11: rehearse the complete journey', () => {
  test('one record survives restart, expiry and downtime, readable only by its owner', async ({
    browser,
  }, testInfo) => {
    test.setTimeout(180_000);
    let stack = await startStack();
    const evidence: { step: string; observed: unknown }[] = [];
    const record = (step: string, observed: unknown): void => {
      evidence.push({ step, observed });
    };

    const suffix = testInfo.project.name;
    const renee: Identity = {
      sub: `fake-sub-rehearsal-${suffix}`,
      email: `renee.rehearsal.${suffix}@example.com`,
      name: 'Renee Calloway',
    };
    const other: Identity = {
      sub: `fake-sub-other-${suffix}`,
      email: `sam.rehearsal.${suffix}@example.com`,
      name: 'Sam Okafor',
    };
    const contextOptions = {
      baseURL: stack.apiUrl,
      ...(testInfo.project.use.viewport !== undefined
        ? { viewport: testInfo.project.use.viewport }
        : {}),
    };
    const contexts: BrowserContext[] = [];
    const pageErrors: string[] = [];
    const newPage = async (): Promise<Page> => {
      const context = await browser.newContext(contextOptions);
      contexts.push(context);
      context.on('page', (opened) => {
        opened.on('pageerror', (error) => pageErrors.push(error.message));
      });
      return await context.newPage();
    };

    try {
      const operator = await newPage();
      const invite = async (note: string): Promise<string> => {
        await operator.goto('/admin');
        await operator.getByLabel(/Note/i).fill(note);
        await operator.getByRole('button', { name: 'Create one-time invitation' }).click();
        const shown = operator.getByTestId('created-invitation-url');
        await expect(shown).toContainText('/invite/');
        return new URL((await shown.textContent())?.trim() ?? '').pathname;
      };

      const page = await newPage();
      const pdfBytes = buildSyntheticPdf('Renee Calloway - Synthetic Practice Resume');

      await test.step('invitation, sign-in and empty Home', async () => {
        await operator.goto('/signin');
        await operator.getByRole('button', { name: 'Sign in with Google' }).click();
        await operator.getByRole('button', { name: new RegExp(OPERATOR.name) }).click();
        await expect(operator).toHaveURL(/\/$/);

        await page.goto(await invite('rehearsal participant'));
        await signInAs(page, renee);
        await expect(page).toHaveURL(/\/$/);
        await expect(page.getByTestId('home-empty')).toBeVisible();
        record('sign-in', { home: 'empty' });
      });

      const { csrfToken } = z
        .object({ csrfToken: z.string() })
        .parse(await (await page.request.get('/api/auth/session')).json());
      const webHeaders = { origin: stack.apiUrl, 'x-tapjob-csrf': csrfToken };

      await test.step('profile with the synthetic original PDF', async () => {
        const save = async (path: string, data: Record<string, unknown>) => {
          const response = await page.request.put(`/api/profile/steps/${path}`, {
            headers: webHeaders,
            data: { ...data, operationKey: `op_rehearsal_${path}` },
          });
          expect(response.status(), path).toBe(200);
        };
        await save('name', { firstName: 'Renee' });
        const upload = await page.request.post('/api/profile/resume', {
          headers: {
            ...webHeaders,
            'content-type': 'application/pdf',
            'x-tapjob-filename': 'Renee-Calloway-Resume.pdf',
            'x-tapjob-operation-key': 'op_rehearsal_resume',
          },
          data: pdfBytes,
        });
        expect(upload.ok()).toBe(true);
        await save('roles', { desiredRoles: 'receiving clerk' });
        await save('location', {
          location: 'Spokane, WA',
          workplaceModes: ['in_person'],
          relocation: 'no',
        });
        await save('musts', {
          mustHaves: ['At least $19 an hour', 'No overnight shifts', 'No Sundays'],
        });
      });

      const chat = await test.step('private connection and protected tools', async () => {
        const anonymous = await fetch(`${stack.apiUrl}/mcp`, { method: 'POST' });
        expect(anonymous.status).toBe(401);
        const channel = await fetch(`${stack.receiverChannelUrl}/channel/health`);
        expect(channel.status).toBe(401);

        await page.goto('/connect');
        await expect(page.getByTestId('mcp-endpoint-url')).toHaveText(`${stack.apiUrl}/mcp`);
        const client = await ExternalClient.connect(page, stack.apiUrl);
        const tools = await client.toolNames();
        expect(tools.filter((name) => /complete|approve|simulat/.test(name))).toEqual([]);

        const early = await client.call('tapjob_search_openings', { operationKey: 'op_early' });
        expect(early.isError, 'writes need a current guidance read first').toBe(true);
        expect((await client.call('tapjob_get_guidance')).isError).toBe(false);
        expect((await client.read(accountStateSchema, 'tapjob_get_account_state')).records).toEqual(
          [],
        );
        record('protected tools', { anonymous: 401, channelWithoutToken: 401, tools });
        return client;
      });

      const reviewed = await test.step('controlled opening and fixed ready set', async () => {
        const found = await chat.read(
          z.object({ saved: z.array(z.object({ recordId: z.string(), postingId: z.string() })) }),
          'tapjob_search_openings',
          { operationKey: 'op_rehearsal_search', candidatePostingIds: [POSTING_ID] },
        );
        const recordId = found.saved[0]?.recordId ?? '';
        expect(recordId).toMatch(/^rec_/);

        await page.goto('/openings');
        await page.getByRole('button', { name: /Receiving Clerk/ }).click();
        await page.getByRole('button', { name: 'Apply to this job' }).click();
        await page.getByRole('button', { name: 'Continue with 1 job' }).click();
        const handoff = page.getByRole('link', { name: 'Open form handoff' });
        const target = new URL((await handoff.getAttribute('href')) ?? '', stack.apiUrl);
        const snapshotId = target.searchParams.get('snapshotId') ?? '';
        const snapshotVersion = Number(
          (target.searchParams.get('snapshotVersion') ?? '').replaceAll('"', ''),
        );
        await assertNoOverflow(page);
        expect(
          (
            await chat.call('tapjob_get_reviewed_snapshot', {
              snapshotId,
              expectedVersion: snapshotVersion,
            })
          ).isError,
        ).toBe(false);
        record('ready set', { recordId, snapshotId, snapshotVersion });
        return { recordId, snapshotId, snapshotVersion };
      });
      const { recordId } = reviewed;

      const attempt = await test.step('form flow pauses, resumes and is filled', async () => {
        const started = await chat.read(
          z.object({ attempt: attemptSchema }),
          'tapjob_start_form_attempt',
          {
            ...reviewed,
            operationKey: 'op_rehearsal_start',
            phone: '(509) 555-0142',
            workAuthorization: 'Yes',
          },
        );
        expect(started.attempt.status).toBe('paused');

        const home = await readHome(page);
        expect(home.summary.needsYou).toBe(1);
        await page.goto('/needs-you');
        await expect(page.getByText(/Receiving Clerk/).first()).toBeVisible();

        await page.goto(`/applications/${recordId}/review`);
        await page.getByLabel('Are you available to work Saturdays?').fill(SATURDAY_ANSWER);
        await page.getByTestId('resume-paused-answer-button').click();
        await expect(page.getByTestId('form-awaiting-submission-panel')).toBeVisible();
        await assertNoOverflow(page);

        const current = await chat.read(
          z.object({ attempt: attemptSchema }),
          'tapjob_get_form_attempt',
          { recordId },
        );

        // The simulated client's browser: the controlled form, manual PDF attachment.
        const form = await page.context().newPage();
        await form.goto(current.attempt.formUrl ?? '');
        await form.getByLabel(/Full name/i).fill(renee.name);
        await form.getByLabel(/Email/i).fill(renee.email);
        await form.getByLabel(/Phone/i).fill('(509) 555-0142');
        await form.getByLabel(/City and state/i).fill('Spokane, WA');
        await form.getByLabel(/authorized to work/i).fill('Yes');
        await form.getByLabel(/Saturdays/i).fill(SATURDAY_ANSWER);
        await form.locator('input[type="file"]').setInputFiles({
          name: 'Renee-Calloway-Resume.pdf',
          mimeType: 'application/pdf',
          buffer: pdfBytes,
        });
        await form.getByRole('button', { name: /Record practice submission for review/i }).click();
        const receiptId = (await form.getByTestId('receipt-id').textContent())?.trim() ?? '';
        expect(receiptId).toMatch(/^rcpt_/);
        await form.close();

        const verified = await chat.call('tapjob_verify_form_receipt', {
          attemptId: current.attempt.attemptId,
          attemptRef: current.attempt.attemptRef,
          receiptId,
          operationKey: 'op_rehearsal_verify',
        });
        expect(verified.isError, verified.text).toBe(false);
        return { ...current.attempt, receiptId };
      });

      await test.step('exact review, then one web-only simulated completion', async () => {
        const early = await chat.call('tapjob_record_receipt', {
          applicationReference: recordId,
          receiptKind: 'confirmation_email',
          eventTime: new Date().toISOString(),
        });
        expect(early.isError).toBe(true);
        const bearer = await fetch(
          `${stack.apiUrl}/api/forms/attempts/${attempt.attemptId}/complete-simulation`,
          { method: 'POST', headers: { authorization: `Bearer ${chat.accessToken}` } },
        );
        expect(bearer.status).toBe(401);

        await page.goto(`/applications/${recordId}/review`);
        const review = page.getByTestId('form-exact-review-panel');
        await expect(review).toBeVisible();
        for (const value of [renee.name, renee.email, '(509) 555-0142', SATURDAY_ANSWER]) {
          await expect(page.getByTestId('form-review-fields-list')).toContainText(value);
        }
        await expect(page.getByTestId('form-review-pdf-evidence')).toContainText(
          'Exact PDF bytes verified',
        );
        const evidenceUrl = `${stack.receiverChannelUrl}/channel/attempts/${attempt.attemptRef ?? ''}/evidence`;
        const channelHeaders = { authorization: `Bearer ${stack.channelToken}` };
        const received = z
          .object({
            validForReview: z.boolean(),
            fileEvidence: z.object({ exactBytesMatch: z.boolean(), receivedSha256: z.string() }),
          })
          .parse(await (await fetch(evidenceUrl, { headers: channelHeaders })).json());
        expect(received.validForReview).toBe(true);
        expect(received.fileEvidence.receivedSha256).toBe(
          createHash('sha256').update(pdfBytes).digest('hex'),
        );
        expect((await readDetail(page, recordId)).record.status).toBe('ready_for_review');

        await page.goto(`/applications/${recordId}/review`);
        await page.getByTestId('complete-simulation-button').click();
        await expect(page.getByTestId('form-simulation-completed-panel')).toContainText(
          'Simulation only — nothing was sent to a real employer',
        );
        await page.reload();
        await expect(page.getByTestId('form-simulation-completed-panel')).toBeVisible();
        await expect(page.getByTestId('complete-simulation-button')).toHaveCount(0);
        record('review and completion', {
          receiptId: attempt.receiptId,
          receiver: received,
        });
      });

      // The simulated mail alert carries only the reference the participant copied.
      await page.goto(`/applications/${recordId}`);
      const alert = {
        applicationReference:
          (await page.getByTestId('detail-application-reference').textContent())?.trim() ?? '',
        receiptKind: 'confirmation_email',
        eventTime: new Date(Date.now() - 60_000).toISOString(),
      };
      expect(alert.applicationReference).toBe(recordId);

      await test.step('downtime keeps the alert; it is recorded once afterwards', async () => {
        await readHome(page);
        stack = await stopApi(stack);
        await expect(chat.call('tapjob_record_receipt', alert)).rejects.toThrow();
        await page.getByRole('button', { name: 'Check again' }).click();
        await expect(page.getByTestId('home-error')).toContainText('Could not load your dashboard');

        stack = await startApi(stack);
        await page.getByRole('button', { name: 'Try again' }).click();
        await expect(page.getByTestId('home-error')).toHaveCount(0);

        const before = await chat.read(receiptsSchema, 'tapjob_get_receipts', {
          applicationReference: recordId,
        });
        expect(before.receipts).toEqual([]);
        await chat.call('tapjob_get_guidance');
        const outcome = z.object({ outcome: z.string() });
        expect((await chat.read(outcome, 'tapjob_record_receipt', alert)).outcome).toBe('recorded');
        expect((await chat.read(outcome, 'tapjob_record_receipt', alert)).outcome).toBe(
          'already_tracked',
        );
        record('downtime', { toolCall: 'failed', home: 'error then recovered', receipts: 1 });
      });

      const baseline = comparable(await readDetail(page, recordId));
      expect(baseline.status).toBe('simulated');
      const count = (type: string) =>
        baseline.events.filter((event) => event.eventType === type).length;
      expect(count('simulation_completed')).toBe(1);
      expect(count('receipt_recorded')).toBe(1);

      /** Fresh grant and fresh browser: compare Home, web detail and tools. */
      const compareFromScratch = async (label: string) => {
        const device = await newPage();
        // A protected deep link returns here after signing in.
        await device.goto(`/applications/${recordId}`);
        await device.getByRole('button', { name: 'Go to sign in' }).click();
        await signInAs(device, renee);
        await expect(device).toHaveURL(new RegExp(`/applications/${recordId}$`));

        const fresh = await ExternalClient.connect(device, stack.apiUrl);
        const cookie = (await device.context().cookies()).find(
          ({ name }) => name === 'tapjob_session',
        );
        const webDigest = digest(decodeURIComponent(cookie?.value ?? ''));
        // Only reads made from here on count: earlier phases can share a server process.
        const boundary = readTrace(stack).length;
        const home = await readHome(device);
        const detail = await readDetail(device, recordId);
        const state = await fresh.read(accountStateSchema, 'tapjob_get_account_state');
        const tracked = await fresh.read(receiptsSchema, 'tapjob_get_receipts', {
          applicationReference: recordId,
        });

        expect(comparable(detail)).toEqual(baseline);
        expect(state.records).toEqual([
          { id: baseline.id, status: baseline.status, revision: baseline.revision },
        ]);
        expect(tracked.revision).toBe(baseline.revision);
        expect(tracked.status).toBe(baseline.status);
        expect(tracked.receipts).toEqual([
          {
            receiptKind: alert.receiptKind,
            eventTime: alert.eventTime,
            revision: baseline.revision,
          },
        ]);
        expect(home.summary).toMatchObject({ simulated: 1, receiptsTracked: 1, needsYou: 0 });
        const activity = home.recentActivity.filter((item) => item.recordId === recordId);
        expect(activity.length).toBeGreaterThan(0);
        for (const item of activity) {
          expect(baseline.events.map((event) => event.id)).toContain(item.eventId);
        }

        // Server-side proof: two separately authenticated reads by one owner.
        const reads = readTrace(stack)
          .slice(boundary)
          .filter(
            (line) =>
              line.serverPid === stack.apiPid &&
              line.status === 200 &&
              line.reads.some(
                (read) => read.recordId === recordId && read.revision === baseline.revision,
              ),
          );
        const mcpRead = reads.find(
          (line) =>
            line.tool === 'tapjob_get_receipts' &&
            line.credentialDigest === digest(fresh.accessToken),
        );
        const webRead = reads.find(
          (line) =>
            line.path === `/api/dashboard/applications/${recordId}` &&
            line.credentialDigest === webDigest,
        );
        expect(mcpRead, 'traced MCP read').toBeDefined();
        expect(webRead, 'traced web read').toBeDefined();
        const owner = ownerOf(stack, 'mcp', digest(fresh.accessToken));
        expect(ownerOf(stack, 'web', webDigest)).toBe(owner);
        expect(webDigest).not.toBe(digest(fresh.accessToken));
        record(label, {
          owner,
          recordId,
          revision: baseline.revision,
          status: baseline.status,
          serverPid: stack.apiPid,
          serverReads: [mcpRead, webRead],
        });
        return { device, client: fresh, owner };
      };

      const restarted = await test.step('server restart, fresh session and Home', async () => {
        const previousPid = stack.apiPid;
        stack = await startApi(await stopApi(stack));
        expect(stack.apiPid).not.toBe(previousPid);
        return await compareFromScratch('after restart');
      });

      const current = await test.step('expiry stops access until reconnection', async () => {
        const past = new Date(Date.now() - 60_000).toISOString();
        withDatabase(stack, (db) => {
          db.prepare('UPDATE mcp_grants SET access_expires_at = ? WHERE participant_id = ?').run(
            past,
            restarted.owner,
          );
          db.prepare('UPDATE web_sessions SET expires_at = ? WHERE participant_id = ?').run(
            past,
            restarted.owner,
          );
        });
        for (const client of [chat, restarted.client]) {
          const refused = await client.post('tools/call', {
            name: 'tapjob_get_account_state',
            arguments: {},
          });
          expect(refused.status).toBe(401);
        }
        const dashboard = await restarted.device.request.get('/api/dashboard');
        expect(dashboard.status()).toBe(401);
        const again = await compareFromScratch('after expiry and reconnection');
        record('expiry', { expiredToken: 401, expiredSession: 401 });
        return again;
      });

      await test.step('second identity sees none of it', async () => {
        const stranger = await newPage();
        await stranger.goto(await invite('second identity'));
        await signInAs(stranger, other);
        await expect(stranger).toHaveURL(/\/$/);
        await expect(stranger.getByTestId('home-empty')).toBeVisible();

        for (const path of [
          `/api/dashboard/applications/${recordId}`,
          `/api/openings/snapshots/${reviewed.snapshotId}`,
          `/api/forms/attempts/${attempt.attemptId}`,
          `/api/forms/records/${recordId}`,
        ]) {
          expect((await stranger.request.get(path)).status(), path).toBe(404);
        }
        await stranger.goto(`/applications/${recordId}`);
        await expect(stranger.getByTestId('detail-error')).toBeVisible();

        const client = await ExternalClient.connect(stranger, stack.apiUrl);
        await client.call('tapjob_get_guidance');
        expect((await client.read(accountStateSchema, 'tapjob_get_account_state')).records).toEqual(
          [],
        );
        const attempts: [string, Record<string, unknown>][] = [
          ['tapjob_get_receipts', { applicationReference: recordId }],
          ['tapjob_record_receipt', { ...alert, receiptKind: 'interview_invitation' }],
          ['tapjob_get_form_attempt', { recordId }],
          [
            'tapjob_get_reviewed_snapshot',
            { snapshotId: reviewed.snapshotId, expectedVersion: reviewed.snapshotVersion },
          ],
        ];
        for (const [name, args] of attempts) {
          const result = await client.call(name, args);
          expect(result.isError, name).toBe(true);
          expect(result.text).not.toContain('Northgate');
        }
        expect(comparable(await readDetail(current.device, recordId))).toEqual(baseline);
        record('second identity', { home: 'empty', web: 404, tools: 'refused' });
      });

      await test.step('every participant screen renders from this build', async () => {
        for (const path of [
          '/',
          '/needs-you',
          '/applications',
          '/openings',
          `/openings/${recordId}`,
          '/openings/dismissed',
          `/openings/review/${reviewed.snapshotId}`,
          '/answers',
          '/answers/saturday_availability',
          '/profile',
          '/start',
          '/connect',
          '/connect/done',
          '/status',
        ]) {
          await current.device.goto(path);
          await expect(current.device.getByRole('heading', { level: 1 }), path).toBeVisible();
          await assertNoOverflow(current.device);
          if (path === '/start') {
            // Setup resumes at the saved step, or shows the finished profile.
            await expect(current.device).toHaveURL(/\/(profile|start\/[a-z]+)$/);
          }
        }
      });

      expect(pageErrors).toEqual([]);
    } finally {
      const summary = JSON.stringify({ project: testInfo.project.name, evidence }, null, 2);
      await testInfo.attach('rehearsal-evidence.json', {
        body: summary,
        contentType: 'application/json',
      });
      console.log(`Rehearsal evidence (synthetic)\n${summary}`);
      for (const context of contexts) {
        await context.close();
      }
      if (testInfo.errors.length > 0) {
        await testInfo.attach('rehearsal-server.log', {
          path: join(stack.dir, `api-${String(stack.generation)}.log`),
        });
      }
      await stopStack(stack);
    }
  });
});
