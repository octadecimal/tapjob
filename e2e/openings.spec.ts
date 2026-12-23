import { randomBytes } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { authSessionResponseSchema } from '@tapjob/shared';

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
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

async function createSignedInParticipantContext(
  browser: Browser,
  options: {
    readonly baseURL: string | undefined;
    readonly viewport: { readonly width: number; readonly height: number };
    readonly googleSub: string;
    readonly email: string;
    readonly displayName: string;
  },
) {
  const ctxOpts = {
    ...(options.baseURL !== undefined ? { baseURL: options.baseURL } : {}),
    viewport: options.viewport,
  };

  const opContext = await browser.newContext(ctxOpts);
  let invitePath: string;
  try {
    const opPage = await opContext.newPage();
    await opPage.goto('/signin');
    await opPage.getByRole('button', { name: 'Sign in with Google' }).click();
    await expect(opPage).toHaveURL(/\/api\/auth\/fake-google\/authorize/);
    await opPage.getByRole('button', { name: /Dana Whitfield/ }).click();
    await expect(opPage).toHaveURL(/\/$/);

    await opPage.goto('/admin');
    await opPage.getByLabel(/Note/i).fill(options.displayName);
    await opPage.getByRole('button', { name: 'Create one-time invitation' }).click();
    const inviteUrlText = (
      await opPage.getByTestId('created-invitation-url').textContent()
    )?.trim();
    expect(inviteUrlText).toMatch(/\/invite\/[A-Za-z0-9_-]+$/);
    invitePath = new URL(inviteUrlText ?? '').pathname;
  } finally {
    await opContext.close();
  }

  const userContext = await browser.newContext(ctxOpts);
  const page = await userContext.newPage();
  await page.goto(invitePath);
  await expect(page).toHaveURL(/\/invite$/);
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(page).toHaveURL(/\/api\/auth\/fake-google\/authorize/);
  await page.locator('#sub').fill(options.googleSub);
  await page.locator('#email').fill(options.email);
  await page.locator('#name').fill(options.displayName);
  await page.getByRole('button', { name: 'Continue with custom identity' }).click();
  await expect(page).toHaveURL(/\/$/);

  return { context: userContext, page };
}

test.describe('Openings and Ready-Set Review journey (authenticated shell + Profile + Answers)', () => {
  test('enforces auth/no-store/CSRF, guides incomplete profile to /start, searches controlled catalog, persists dismissal/restore, reviews ready-set snapshot without 320px overflow, and coexists with Profile & Answers', async ({
    browser,
    baseURL,
  }, testInfo) => {
    const viewport = testInfo.project.use.viewport ?? { width: 1280, height: 800 };
    const origin = new URL(baseURL ?? 'http://127.0.0.1:4173').origin;
    const suffix = `${testInfo.project.name.replace(/[^a-z0-9]/g, '')}-${randomBytes(4).toString('hex')}`;

    // 1. Unauthenticated /openings and /api/openings fail closed with no-store & returnTo
    const anonCtx = await browser.newContext({
      ...(baseURL !== undefined ? { baseURL } : {}),
      viewport,
    });
    try {
      const anonPage = await anonCtx.newPage();
      const unauthApi = await anonPage.request.get('/api/openings');
      expect(unauthApi.status()).toBe(401);
      expect(unauthApi.headers()['cache-control']).toBe('no-store');

      await anonPage.goto('/openings?filter=check_first');
      await expect(
        anonPage.getByRole('heading', { level: 1, name: 'Sign In Required' }),
      ).toBeVisible();
      await anonPage.getByRole('button', { name: 'Go to sign in' }).click();
      await expect(anonPage).toHaveURL(/\/signin\?returnTo=%2Fopenings%3Ffilter%3Dcheck_first$/);
    } finally {
      await anonCtx.close();
    }

    // 2. Real synthetic invited participant signs in
    const { context, page } = await createSignedInParticipantContext(browser, {
      baseURL,
      viewport,
      googleSub: `fake-sub-openings-e2e-${suffix}`,
      email: `openings.${suffix}@example.com`,
      displayName: 'Renee Calloway',
    });

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (
        msg.type() === 'error' &&
        !msg.text().includes('the server responded with a status of 403')
      ) {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    try {
      await page.emulateMedia({ colorScheme: 'light' });

      // Missing CSRF token on write is rejected with 403
      const noCsrfRes = await page.request.post('/api/openings/search', {
        headers: { Origin: origin },
        data: { operationKey: `op_e2e_nocsrf_${suffix}` },
      });
      expect(noCsrfRes.status()).toBe(403);
      expect(noCsrfRes.headers()['cache-control']).toBe('no-store');

      // 3. Before profile setup, /openings inside AppShell guides participant to /start
      await page.goto('/openings');
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.getByRole('heading', { level: 1, name: 'Openings' })).toBeVisible();
      await expect(
        page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Openings' }),
      ).toHaveAttribute('aria-current', 'page');
      await expect(page.getByText('Finish your profile first')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Finish setup' })).toHaveAttribute(
        'href',
        '/start',
      );
      await assertNoHorizontalOverflow(page);

      // 4. Complete Profile via real Profile API endpoints (and seed a Saved Answer)
      const csrfToken = await getCsrfToken(page);
      const csrfHeaders = { Origin: origin, 'X-Tapjob-CSRF': csrfToken };

      await page.request.put('/api/profile/steps/name', {
        headers: csrfHeaders,
        data: { step: 'name', firstName: 'Renee', operationKey: `op_prof_name_${suffix}` },
      });
      await page.request.put('/api/profile/steps/experience', {
        headers: csrfHeaders,
        data: {
          step: 'experience',
          experienceSummary: 'Four years stocking shelves and receiving freight in Spokane.',
          operationKey: `op_prof_exp_${suffix}`,
        },
      });
      await page.request.put('/api/profile/steps/roles', {
        headers: csrfHeaders,
        data: {
          step: 'roles',
          desiredRoles: 'Stock associate, cashier, warehouse associate, receiving clerk',
          skipped: false,
          operationKey: `op_prof_roles_${suffix}`,
        },
      });
      await page.request.put('/api/profile/steps/location', {
        headers: csrfHeaders,
        data: {
          step: 'location',
          location: 'Spokane, WA',
          workplaceModes: ['in_person'],
          relocation: 'no',
          operationKey: `op_prof_loc_${suffix}`,
        },
      });
      const mustsRes = await page.request.put('/api/profile/steps/musts', {
        headers: csrfHeaders,
        data: {
          step: 'musts',
          mustHaves: ['At least $19 an hour', 'No overnight shifts', 'No Sundays'],
          skipped: false,
          operationKey: `op_prof_musts_${suffix}`,
        },
      });
      expect(mustsRes.status()).toBe(200);
      const ansRes = await page.request.post('/api/answers/submit', {
        headers: csrfHeaders,
        data: {
          question: 'Are you available to work Saturdays?',
          value: 'Yes, daytime shifts',
          save: true,
          operationKey: `op_ans_seed_${suffix}`,
        },
      });
      expect(ansRes.status()).toBe(200);

      // 5. Return to /openings -> search controlled catalog
      await page.goto('/openings');
      await expect(page.getByRole('heading', { level: 1, name: 'Openings' })).toBeVisible();
      const searchTrigger = page.getByRole('button', { name: 'Search controlled catalog' }).first();
      await expect(searchTrigger).toBeVisible();
      await searchTrigger.click();

      await expect(page.getByRole('button', { name: /Receiving Clerk/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /Stock Associate/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /Garden Center Cashier/ })).toBeVisible();
      await expect(page.getByText('Saving a job here does not apply to it.')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // 6. Filter pills update URL and survive reload
      await page.getByRole('button', { name: /^Check first/ }).click();
      await expect(page).toHaveURL(/filter=check_first/);
      await expect(page.getByRole('button', { name: /Garden Center Cashier/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /Stock Associate/ })).toHaveCount(0);

      await page.reload();
      await expect(page.getByRole('button', { name: /Garden Center Cashier/ })).toBeVisible();

      await page.getByRole('button', { name: /^All/ }).click();
      await expect(page.getByRole('button', { name: /Courtesy Clerk/ })).toBeVisible();

      // 7. Open Courtesy Clerk detail and dismiss it
      await page.getByRole('button', { name: /Courtesy Clerk/ }).click();
      await expect(page.getByRole('heading', { name: 'Courtesy Clerk' }).first()).toBeVisible();
      await expect(page.getByText('Your Must-Haves')).toBeVisible();
      await expect(page.getByText('Verified opening')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      await page.getByRole('button', { name: 'Not for me' }).click();
      await expect(page.getByRole('status')).toContainText('Moved to Dismissed.');
      await expect(page.getByRole('button', { name: /Courtesy Clerk/ })).toHaveCount(0);

      // Re-running search does NOT resurrect dismissed Courtesy Clerk
      await page.getByRole('button', { name: 'Search controlled catalog' }).first().click();
      await expect(page.getByRole('button', { name: /Courtesy Clerk/ })).toHaveCount(0);

      // 8. Navigate to Dismissed, restore Courtesy Clerk -> returns as Check first until freshly rechecked
      await page.getByRole('link', { name: /Dismissed/ }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Dismissed' })).toBeVisible();
      await expect(page.getByText('Courtesy Clerk')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      await page.getByRole('button', { name: 'Put back' }).first().click();
      await expect(page.getByRole('status')).toContainText(
        'Put back in Openings for a fresh check.',
      );

      // Return to Openings via main nav, filter to Check first, open Courtesy Clerk, and recheck it ->
      // Courtesy Clerk moves from check_first to ready, and its detail MUST remain visible (never Opening Not Found!)
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Openings' }).click();
      await page.getByRole('button', { name: /^Check first/ }).click();
      await expect(page).toHaveURL(/filter=check_first/);
      await page.getByRole('button', { name: /Courtesy Clerk/ }).click();
      await expect(page).toHaveURL(/\/openings\/rec_.*\?filter=check_first/);
      await expect(page.getByRole('button', { name: 'Check opening again' })).toBeVisible();
      await page.getByRole('button', { name: 'Check opening again' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Fresh check passed. Ready to apply.' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Opening Not Found' })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Courtesy Clerk' }).first()).toBeVisible();
      await expect(page.getByText(/outside your current filter/i)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Apply to this job' })).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // Switching via "Show in All" keeps Courtesy Clerk selected coherently in All
      await page.getByRole('button', { name: 'Show in All' }).click();
      await expect(page).toHaveURL(/filter=all/);
      await expect(page.getByText(/outside your current filter/i)).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Apply to this job' })).toBeVisible();

      // 9. Single-job scope stays narrow to only Courtesy Clerk
      await page.getByRole('button', { name: 'Apply to this job' }).click();
      await expect(
        page.getByRole('heading', { level: 1, name: 'Review Jobs to Apply To' }),
      ).toBeVisible();
      await expect(page.getByText('Single-job scope')).toBeVisible();
      await expect(
        page.getByText('This request covers only the single job you picked.'),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: 'Continue with 1 job' })).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // 10. Return to Openings and start full Batch Review
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Openings' }).click();
      await expect(page.getByRole('button', { name: /Apply to \d+ ready jobs/ })).toBeVisible();
      await page.getByRole('button', { name: /Apply to \d+ ready jobs/ }).click();

      await expect(
        page.getByRole('heading', { level: 1, name: 'Review Jobs to Apply To' }),
      ).toBeVisible();
      await expect(page.getByText('Batch scope')).toBeVisible();
      await expect(page.getByText(/Excluded From This Snapshot/)).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // Mark one job Not now, verify Left Out + Undo works
      await page.getByRole('button', { name: /^Not now/ }).first().click();
      await expect(page.getByRole('heading', { name: 'Left Out' })).toBeVisible();
      await page.getByRole('button', { name: /^Undo/ }).first().click();
      await expect(page.getByRole('heading', { name: 'Left Out' })).toHaveCount(0);

      // Rotated CSRF 403 on finalize refreshes token in background without auto-retrying or losing snapshot
      let finalizeAttempts = 0;
      await page.route('**/api/openings/snapshots/*/finalize', async (route) => {
        finalizeAttempts += 1;
        if (finalizeAttempts === 1) {
          await route.fulfill({
            status: 403,
            contentType: 'application/json',
            body: JSON.stringify({ message: 'Invalid or missing CSRF token.' }),
          });
          return;
        }
        await route.continue();
      });
      await page.route('**/api/auth/session', async (route) => {
        const res = await route.fetch();
        const body = authSessionResponseSchema.parse(await res.json());
        if (body.authenticated) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ...body, csrfToken: 'rotated_openings_csrf_token_e2e' }),
          });
          return;
        }
        await route.fulfill({ response: res });
      });

      await page.getByRole('button', { name: /Continue with \d+ jobs/ }).click();
      await expect(page.getByRole('alert')).toContainText('Your security token was refreshed.');
      expect(finalizeAttempts).toBe(1);

      await page.unroute('**/api/auth/session');
      await page.unroute('**/api/openings/snapshots/*/finalize');
      // Reload to restore live CSRF token in authStore, then finalize cleanly
      await page.reload();
      await page.getByRole('button', { name: /Continue with \d+ jobs/ }).click();
      await expect(
        page.getByRole('heading', { level: 1, name: 'Reviewed Ready Set' }),
      ).toBeVisible();
      await expect(page.getByText('Handoff Bound to Selection')).toBeVisible();
      await expect(page.getByText('Not authorized by selection')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Copy' })).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // 11. Verify coherent shell navigation to Saved Answers & Home after Openings workflow
      await page.goto('/answers');
      await expect(
        page.getByLabel('Saved Answers list').getByText('Are you available to work Saturdays?'),
      ).toBeVisible();

      // Light mode remains default even when OS prefers dark
      await page.emulateMedia({ colorScheme: 'dark' });
      const bgWithOsDark = await page.evaluate(
        () => getComputedStyle(document.body).backgroundColor,
      );
      expect(bgWithOsDark).toBe('rgb(246, 243, 255)');

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
