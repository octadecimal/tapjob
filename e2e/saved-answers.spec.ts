import { expect, test, type Page } from '@playwright/test';
import {
  authSessionResponseSchema,
  parseListSavedAnswersResponse,
  parseResolveAnswerResponse,
  parseSubmitAnswerResponse,
} from '@tapjob/shared';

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

    // Empty state on /answers
    await page.goto('/answers');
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
    await expect(page.getByLabel('Edit Answer details').getByRole('alert')).toBeVisible();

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
});
