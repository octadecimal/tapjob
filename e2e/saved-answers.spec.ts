import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  authSessionResponseSchema,
  parseListSavedAnswersResponse,
  parseResolveAnswerResponse,
  parseSubmitAnswerResponse,
} from '@tapjob/shared';

async function allocateFreePort(): Promise<number> {
  return await new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr === null || typeof addr === 'string') {
        server.close(() => {
          reject(new Error('Failed to allocate port'));
        });
        return;
      }
      const { port } = addr;
      server.close(() => {
        resolvePort(port);
      });
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        return;
      }
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

async function startIsolatedPopulatedServer(): Promise<{
  readonly baseUrl: string;
  readonly stop: () => Promise<void>;
}> {
  const port = await allocateFreePort();
  const tempDir = mkdtempSync(join(tmpdir(), 'tapjob-e2e-ans-dash-'));
  const dbPath = join(tempDir, 'isolated.sqlite');
  const baseUrl = `http://127.0.0.1:${String(port)}`;

  const child: ChildProcess = spawn(process.execPath, [resolve('apps/api/dist/main.js')], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      TAPJOB_DB_PATH: dbPath,
      TAPJOB_WEB_DIST_DIR: resolve('apps/web/dist'),
      TAPJOB_AUTH_PROVIDER: 'fake',
      TAPJOB_ALLOW_FAKE_AUTH: 'true',
      TAPJOB_OPERATOR_GOOGLE_SUB: 'fake-sub-operator-dana',
      TAPJOB_OPERATOR_EMAIL: 'dana.whitfield@example.com',
      TAPJOB_OPERATOR_NAME: 'Dana Whitfield',
      TAPJOB_SEED_OPERATOR_DEMO: 'populated',
    },
    stdio: 'ignore',
  });

  try {
    await waitForHealth(baseUrl);
  } catch (error) {
    child.kill();
    rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }

  return {
    baseUrl,
    stop: async () => {
      if (child.exitCode === null) {
        await new Promise<void>((resolveExit) => {
          child.once('exit', () => {
            resolveExit();
          });
          child.kill();
          setTimeout(() => {
            resolveExit();
          }, 3000);
        });
      }
      rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

async function getCsrfToken(page: Page): Promise<string> {
  const res = await page.request.get('/api/auth/session');
  expect(res.status()).toBe(200);
  const parsed = authSessionResponseSchema.parse(await res.json());
  if (!parsed.authenticated) {
    throw new Error('Expected authenticated session');
  }
  return parsed.csrfToken;
}

async function redeemInviteInBrowser(
  page: Page,
  invitePath: string,
  user: { sub: string; email: string; name: string },
): Promise<void> {
  await page.goto(invitePath);
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(page).toHaveURL(/\/api\/auth\/fake-google\/authorize/);
  await page.locator('#sub').fill(user.sub);
  await page.locator('#email').fill(user.email);
  await page.locator('#name').fill(user.name);
  await page.getByRole('button', { name: 'Continue with custom identity' }).click();
  await expect(page).toHaveURL(/\/$/);
}

test.describe('Saved Answers verified-session web management, CSRF, opt-out, readback, and isolation', () => {
  test('protects /answers behind RequireAuth, fails closed on /api/answers with no-store, and redirects with safe returnTo', async ({
    page,
    request,
  }) => {
    const unauthApi = await request.get('/api/answers');
    expect(unauthApi.status()).toBe(401);
    expect(unauthApi.headers()['cache-control']).toBe('no-store');

    await page.goto('/answers');
    await expect(page.getByRole('heading', { level: 1, name: 'Sign In Required' })).toBeVisible();
    await page.getByRole('button', { name: 'Go to sign in' }).click();
    await expect(page).toHaveURL(/\/signin\?returnTo=%2Fanswers$/);

    // Deep-link /answers/saturday_availability preserves returnTo across sign-in
    await page.goto('/answers/saturday_availability');
    await expect(page.getByRole('heading', { level: 1, name: 'Sign In Required' })).toBeVisible();
    await page.getByRole('button', { name: 'Go to sign in' }).click();
    await expect(page).toHaveURL(/\/signin\?returnTo=%2Fanswers%2Fsaturday_availability$/);
    await page.getByRole('button', { name: 'Sign in with Google' }).click();
    await page.getByRole('button', { name: /Dana Whitfield \(Operator/ }).click();
    await expect(page).toHaveURL(/\/answers\/saturday_availability$/);
  });

  test('exercises verified sessions, CSRF rejection, opt-out, uncertain-save readback, stale-refresh draft retention, mobile reload error, confirmed delete, cross-owner isolation, and sign-out cache clear', async ({
    browser,
    baseURL,
  }, testInfo) => {
    const suffix = `${testInfo.project.name.replace(/[^a-z0-9]/gi, '_')}_${String(Date.now())}`;
    const origin = new URL(baseURL ?? 'http://127.0.0.1:4173').origin;

    const contextOptions = {
      ...(baseURL !== undefined ? { baseURL } : {}),
      ...(testInfo.project.use.viewport !== undefined
        ? { viewport: testInfo.project.use.viewport }
        : {}),
    };

    const unexpectedConsoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const attachListeners = (p: Page) => {
      p.on('console', (msg) => {
        if (
          msg.type() === 'error' &&
          !msg.text().includes('the server responded with a status of 403') &&
          !msg.text().includes('the server responded with a status of 500') &&
          !msg.text().includes('the server responded with a status of 409') &&
          !msg.text().includes('the server responded with a status of 503')
        ) {
          unexpectedConsoleErrors.push(msg.text());
        }
      });
      p.on('pageerror', (err) => {
        pageErrors.push(err.message);
      });
    };

    // 1. Operator signs in and mints two one-time invites (Renee + Alex)
    const opContext = await browser.newContext(contextOptions);
    const opPage = await opContext.newPage();
    attachListeners(opPage);

    await opPage.goto('/admin');
    await opPage.getByRole('button', { name: 'Go to sign in' }).click();
    await opPage.getByRole('button', { name: 'Sign in with Google' }).click();
    await opPage.getByRole('button', { name: /Dana Whitfield \(Operator/ }).click();
    await expect(opPage).toHaveURL(/\/admin$/);

    await opPage.getByLabel(/Note/i).fill(`Renee answers ${suffix}`);
    await opPage.getByRole('button', { name: 'Create one-time invitation' }).click();
    const reneeInviteUrl = (
      await opPage.getByTestId('created-invitation-url').textContent()
    )?.trim();
    expect(reneeInviteUrl).toMatch(/\/invite\/[A-Za-z0-9_-]+$/);
    const reneeInvitePath = new URL(reneeInviteUrl ?? '').pathname;

    await opPage.getByLabel(/Note/i).fill(`Alex answers ${suffix}`);
    await opPage.getByRole('button', { name: 'Create one-time invitation' }).click();
    await expect(opPage.getByTestId('created-invitation-url')).not.toHaveText(reneeInviteUrl ?? '');
    const alexInviteUrl = (
      await opPage.getByTestId('created-invitation-url').textContent()
    )?.trim();
    expect(alexInviteUrl).toMatch(/\/invite\/[A-Za-z0-9_-]+$/);
    const alexInvitePath = new URL(alexInviteUrl ?? '').pathname;
    expect(alexInvitePath).not.toBe(reneeInvitePath);

    // 2. Renee redeems invite and gets a verified web session
    const reneeContext = await browser.newContext(contextOptions);
    const page = await reneeContext.newPage();
    attachListeners(page);
    await page.emulateMedia({ colorScheme: 'light' });

    await redeemInviteInBrowser(page, reneeInvitePath, {
      sub: `fake-sub-ans-renee-${suffix}`,
      email: `renee.ans.${suffix}@example.com`,
      name: 'Renee Calloway',
    });

    const reneeCsrf = await getCsrfToken(page);
    const csrfHeaders = {
      Origin: origin,
      'X-Tapjob-CSRF': reneeCsrf,
    };

    // Navigate from Profile into Saved Answers inside AppShell
    await page.goto('/profile');
    await page.getByTestId('profile-saved-answers-link').click();
    await expect(page).toHaveURL(/\/answers$/);
    await expect(
      page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Profile' }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { level: 1, name: 'Saved Answers' })).toBeVisible();
    await expect(page.getByText('No saved answers yet')).toBeVisible();

    // Missing CSRF token is rejected with 403
    const noCsrfRes = await page.request.post('/api/answers/submit', {
      headers: { Origin: origin },
      data: {
        question: 'Are you available to work Saturdays?',
        value: 'Yes',
        save: true,
        operationKey: `op_e2e_nocsrf_${suffix}`,
      },
    });
    expect(noCsrfRes.status()).toBe(403);
    expect(noCsrfRes.headers()['cache-control']).toBe('no-store');

    // Valid write with session cookie + CSRF succeeds
    const submitSat = await page.request.post('/api/answers/submit', {
      headers: csrfHeaders,
      data: {
        question: 'Are you available to work Saturdays?',
        value: 'Yes',
        save: true,
        operationKey: `op_e2e_sat_${suffix}`,
      },
    });
    expect(submitSat.status()).toBe(200);
    expect(submitSat.headers()['cache-control']).toBe('no-store');
    expect(parseSubmitAnswerResponse(await submitSat.json()).persisted).toBe(true);

    // Paraphrase reuses saved answer; negation asks again; sensitive rejected
    const paraphraseRes = await page.request.post('/api/answers/resolve', {
      headers: csrfHeaders,
      data: { question: 'Can you work on Saturdays?' },
    });
    expect(paraphraseRes.status()).toBe(200);
    expect(parseResolveAnswerResponse(await paraphraseRes.json())).toMatchObject({
      outcome: 'reused',
      meaningKey: 'saturday_availability',
      answer: { value: 'Yes' },
    });

    const negationRes = await page.request.post('/api/answers/resolve', {
      headers: csrfHeaders,
      data: { question: 'Are you not available to work Saturdays?' },
    });
    expect(parseResolveAnswerResponse(await negationRes.json())).toMatchObject({
      outcome: 'ask_user',
      reason: 'changed_condition',
    });

    const sensitiveRes = await page.request.post('/api/answers/submit', {
      headers: csrfHeaders,
      data: {
        question: 'What is your Social Security number?',
        value: '123-45-6789',
        save: true,
        operationKey: `op_e2e_ssn_${suffix}`,
      },
    });
    expect(sensitiveRes.status()).toBe(422);

    // Opt-out ("Don't save") on unmatched ordinary question persists nothing and fabricates no meaningKey
    const optOutRes = await page.request.post('/api/answers/submit', {
      headers: csrfHeaders,
      data: {
        question: 'Are you comfortable operating a pallet jack?',
        value: 'One-time opt-out answer',
        save: false,
        operationKey: `op_e2e_optout_${suffix}`,
      },
    });
    expect(optOutRes.status()).toBe(200);
    expect(parseSubmitAnswerResponse(await optOutRes.json())).toMatchObject({
      outcome: 'accepted_once',
      persisted: false,
      meaningKey: null,
    });

    // Seed second ordinary answer
    await page.request.post('/api/answers/submit', {
      headers: csrfHeaders,
      data: {
        question: 'When can you start?',
        value: 'January 4',
        save: true,
        operationKey: `op_e2e_start_${suffix}`,
      },
    });

    await page.reload();
    await expect(page.getByText('Are you available to work Saturdays?')).toBeVisible();
    await expect(page.getByText('January 4')).toBeVisible();
    await expect(page.getByText('One-time opt-out answer')).toHaveCount(0);
    await expect(page.getByText('Ask each time')).toHaveCount(0);

    // Open Saturday detail -> uncertain save (500) -> status readback -> explicit retry
    await page.getByRole('link', { name: /Are you available to work Saturdays\?/i }).click();
    await expect(page).toHaveURL(/\/answers\/saturday_availability$/);

    const input = page.getByLabel('Your answer');
    await expect(input).toHaveValue('Yes');

    let failPatchOnce = true;
    await page.route('**/api/answers/saturday_availability', async (route) => {
      if (route.request().method() === 'PATCH' && failPatchOnce) {
        failPatchOnce = false;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'INTERNAL_ERROR', message: 'Temporary error' }),
        });
        return;
      }
      await route.continue();
    });

    await input.fill('Yes, daytime shifts only');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(input).toBeDisabled();
    await page.getByRole('button', { name: 'Check whether it saved' }).click();

    await expect(input).toBeEnabled();
    await expect(input).toHaveValue('Yes, daytime shifts only');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('status')).toContainText('Answer saved.');

    // Concurrent server edit -> 409 stale -> mobile-visible reload failure -> retry reload retains draft!
    const concurrentEdit = await page.request.patch('/api/answers/saturday_availability', {
      headers: csrfHeaders,
      data: {
        value: 'Server updated value',
        expectedRevision: 2,
        operationKey: `op_e2e_concurrent_${suffix}`,
      },
    });
    expect(concurrentEdit.status()).toBe(200);

    await input.fill('My unsaved local draft');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('button', { name: 'Reload latest answer' })).toBeVisible();

    let failReloadOnce = true;
    await page.route('**/api/answers', async (route) => {
      if (route.request().method() === 'GET' && failReloadOnce) {
        failReloadOnce = false;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'INTERNAL_ERROR', message: 'Reload failed' }),
        });
        return;
      }
      await route.continue();
    });

    await page.getByRole('button', { name: 'Reload latest answer' }).click();
    await expect(
      page
        .getByLabel('Edit Answer details')
        .getByRole('alert')
        .filter({ hasText: 'Something went wrong' }),
    ).toBeVisible();

    await page
      .getByLabel('Edit Answer details')
      .getByRole('button', { name: 'Try again' })
      .click();
    await expect(input).toHaveValue('My unsaved local draft');
    await expect(
      page.getByText(/Loaded the latest saved answer.*Server updated value/),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('status')).toContainText('Answer saved.');

    // Rotated CSRF 403 refreshes security token in background without unmounting or auto-retrying PATCH
    let rotatedCsrfPatchCount = 0;
    const rotatedCsrfHeaders: (string | undefined)[] = [];
    await page.route('**/api/auth/session', async (route) => {
      const response = await route.fetch();
      const body = authSessionResponseSchema.parse(await response.json());
      if (body.authenticated) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ...body,
            csrfToken: 'rotated_answers_csrf_token_e2e_1234',
          }),
        });
        return;
      }
      await route.fulfill({ response });
    });
    await page.route('**/api/answers/saturday_availability', async (route) => {
      if (route.request().method() === 'PATCH') {
        rotatedCsrfPatchCount += 1;
        rotatedCsrfHeaders.push(route.request().headers()['x-tapjob-csrf']);
        if (rotatedCsrfPatchCount === 1) {
          await route.fulfill({
            status: 403,
            contentType: 'application/json',
            body: JSON.stringify({ message: 'Invalid or missing CSRF token.' }),
          });
          return;
        }
        const response = await route.fetch({
          headers: {
            ...route.request().headers(),
            'x-tapjob-csrf': reneeCsrf,
          },
        });
        await route.fulfill({ response });
        return;
      }
      await route.continue();
    });

    await input.fill('Draft preserved across CSRF refresh');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(
      page.getByLabel('Edit Answer details').getByRole('alert'),
    ).toContainText('Your security token was refreshed. Your draft is still here');
    await expect(input).toHaveValue('Draft preserved across CSRF refresh');
    expect(rotatedCsrfPatchCount).toBe(1);

    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('status')).toContainText('Answer saved.');
    expect(rotatedCsrfPatchCount).toBe(2);
    expect(rotatedCsrfHeaders[1]).toBe('rotated_answers_csrf_token_e2e_1234');

    await page.unroute('**/api/auth/session');
    await page.unroute('**/api/answers/saturday_availability');
    // Reload to restore the real server CSRF token in authStore after the rotated-token mock
    await page.reload();

    // Confirmed delete removes answer permanently
    await page.getByRole('button', { name: 'Delete answer' }).click();
    await expect(page.getByText('Delete this answer?')).toBeVisible();
    await page
      .getByRole('region', { name: 'Confirm deletion' })
      .getByRole('button', { name: 'Delete answer' })
      .click();
    await expect(page.getByRole('status')).toContainText('Answer deleted.');
    await expect(page).toHaveURL(/\/answers$/);
    await expect(page.getByText('Are you available to work Saturdays?')).toHaveCount(0);

    // 3. Cross-owner isolation: Alex signs in separately and sees zero of Renee's answers
    const alexContext = await browser.newContext(contextOptions);
    const alexPage = await alexContext.newPage();
    attachListeners(alexPage);

    await redeemInviteInBrowser(alexPage, alexInvitePath, {
      sub: `fake-sub-ans-alex-${suffix}`,
      email: `alex.ans.${suffix}@example.com`,
      name: 'Alex Rivera',
    });

    const alexApiList = await alexPage.request.get('/api/answers');
    expect(alexApiList.status()).toBe(200);
    expect(parseListSavedAnswersResponse(await alexApiList.json()).answers).toEqual([]);

    await alexPage.goto('/answers');
    await expect(alexPage.getByText('No saved answers yet')).toBeVisible();

    // 4. Renee signs out -> session revoked, /answers shows Sign In Required with zero stale cached answers
    await page.goto('/signin');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Welcome back' })).toBeVisible();

    const afterSignOutApi = await page.request.get('/api/answers');
    expect(afterSignOutApi.status()).toBe(401);
    expect(afterSignOutApi.headers()['cache-control']).toBe('no-store');

    await page.goto('/answers');
    await expect(page.getByRole('heading', { level: 1, name: 'Sign In Required' })).toBeVisible();
    await expect(page.getByText('January 4')).toHaveCount(0);

    // Zero sideways overflow
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);

    await opContext.close();
    await reneeContext.close();
    await alexContext.close();

    expect(unexpectedConsoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('commits inline persistent answer and record transition atomically from Needs You to Saved Answers and Applications timeline without misleading one-off resume', async ({
    browser,
  }, testInfo) => {
    const isolated = await startIsolatedPopulatedServer();
    try {
      const context = await browser.newContext({
        baseURL: isolated.baseUrl,
        ...(testInfo.project.use.viewport !== undefined
          ? { viewport: testInfo.project.use.viewport }
          : {}),
      });
      const page = await context.newPage();

      // Sign in as Dana Whitfield on /needs-you
      await page.goto('/needs-you');
      await expect(page.getByRole('heading', { level: 1, name: 'Sign In Required' })).toBeVisible();
      await page.getByRole('button', { name: 'Go to sign in' }).click();
      await page.getByRole('button', { name: 'Sign in with Google' }).click();
      await page.getByRole('button', { name: /Dana Whitfield \(Operator/ }).click();
      await expect(page).toHaveURL(/\/needs-you$/);

      const kettleCard = page
        .locator('[data-testid^="needs-you-card-"]')
        .filter({ hasText: 'Kettle River Beverage' });
      await expect(kettleCard).toBeVisible();

      const refText = await kettleCard.getByText(/Ref: rec_/).textContent();
      const recordRef = refText?.match(/rec_[A-Za-z0-9]+/)?.[0];
      expect(recordRef).toMatch(/^rec_/);

      // No misleading "Don't save" checkbox while Slice 9 live attempt consumer is absent
      await expect(kettleCard.getByLabel(/Don’t save this answer/i)).toHaveCount(0);
      await expect(kettleCard.locator('[data-testid^="needs-you-save-notice-"]')).toContainText(
        /Answering once without saving is not available until live form filling is connected/i,
      );

      // Direct API opt-out (saveAnswer: false) is refused (400) without storing or resuming
      const csrfToken = await getCsrfToken(page);
      const optOutAttempt = await page.request.post(
        `/api/dashboard/needs-you/${recordRef ?? ''}/resolve`,
        {
          headers: {
            Origin: isolated.baseUrl,
            'X-Tapjob-CSRF': csrfToken,
          },
          data: {
            expectedRevision: 3,
            expectedAnswerRevision: 0,
            operationKey: 'op_e2e_dash_optout_refused',
            resolution: 'answer_provided',
            answerText: 'Ephemeral-Must-Not-Save-4422',
            saveAnswer: false,
          },
        },
      );
      expect(optOutAttempt.status()).toBe(400);

      // Seed an existing saved answer for lifting_50_lbs -> Needs You tells user saving replaces it & links to Saved Answers
      const seedExisting = await page.request.post('/api/answers/submit', {
        headers: {
          Origin: isolated.baseUrl,
          'X-Tapjob-CSRF': csrfToken,
        },
        data: {
          question: 'Can you lift 50 pounds repeatedly?',
          value: 'Yes, occasionally',
          save: true,
          operationKey: 'op_e2e_dash_existing_seed',
        },
      });
      expect(seedExisting.status()).toBe(200);

      await page.reload();
      await expect(kettleCard.locator('[data-testid^="needs-you-save-notice-"]')).toContainText(
        /You already have a saved answer for this question\. Saving here replaces it in/i,
      );
      const savedAnswersLink = kettleCard
        .locator('[data-testid^="needs-you-save-notice-"]')
        .getByRole('link', { name: 'Saved Answers' });
      await expect(savedAnswersLink).toHaveAttribute('href', '/answers/lifting_50_lbs');

      // Submit persistent inline answer via browser UI (replaces rev 1 -> rev 2 and transitions record atomically)
      await kettleCard.getByLabel('Can you lift 50 pounds repeatedly?').fill('Yes, comfortably.');
      await kettleCard.getByRole('button', { name: 'Save answer' }).click();
      await expect(page.getByRole('status')).toContainText('Answer saved.');
      await expect(kettleCard).toHaveCount(0);

      // Saved answer is persisted and visible in /answers
      await page.goto('/answers');
      const answersList = page.getByLabel('Saved Answers list');
      await expect(answersList.getByText('Can you lift 50 pounds repeatedly?')).toBeVisible();
      await expect(answersList.getByText('Yes, comfortably.')).toBeVisible();
      await expect(page.getByText('Ephemeral-Must-Not-Save-4422')).toHaveCount(0);

      // Application record transitioned atomically to filling with timeline event
      await page.goto(`/applications/${recordRef ?? ''}`);
      await expect(page.getByTestId('detail-timeline')).toContainText(
        'You answered the paused question',
      );
      await expect(page.getByTestId('detail-timeline')).not.toContainText('Yes, comfortably.');

      await context.close();
    } finally {
      await isolated.stop();
    }
  });
});
