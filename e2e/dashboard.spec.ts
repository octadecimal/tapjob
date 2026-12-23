import { expect, test, type Page } from '@playwright/test';
import { parseDashboardOverviewResponse } from '@tapjob/shared';

async function signInAsOperator(page: Page, targetPath = '/'): Promise<void> {
  await page.goto(targetPath);
  await expect(page.getByRole('heading', { level: 1, name: 'Sign In Required' })).toBeVisible();
  await page.getByRole('button', { name: 'Go to sign in' }).click();
  await expect(page).toHaveURL(/\/signin/);
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(page).toHaveURL(/\/api\/auth\/fake-google\/authorize/);
  await page.getByRole('button', { name: /Dana Whitfield \(Operator/ }).click();
  await expect(page).not.toHaveURL(/\/api\/auth\/|\/signin/);
}

test.describe('Tapjob Slice 4: Home, Needs You and application history (real Slice 3 sessions)', () => {
  test('requires auth on private routes, returns to validated deep link, enforces no-store and CSRF, and renders accessible Home in light/dark themes', async ({
    page,
  }, testInfo) => {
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

    await page.emulateMedia({ colorScheme: 'light' });

    // Unauthenticated / API call fails closed with 401
    const unauthRes = await page.request.get('/api/dashboard');
    expect(unauthRes.status()).toBe(401);

    // Sign in through real Slice 3 fake-Google OAuth flow
    await signInAsOperator(page, '/');
    await expect(page).toHaveURL(/\/$/);

    // Verify real session dashboard response has Cache-Control: no-store
    const authDashRes = await page.request.get('/api/dashboard');
    expect(authDashRes.status()).toBe(200);
    expect(authDashRes.headers()['cache-control']).toBe('no-store');
    const overview = parseDashboardOverviewResponse(await authDashRes.json());

    await expect(page.locator('h1')).toHaveCount(1);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Hello, Dana Whitfield' }),
    ).toBeVisible();

    await expect(page.getByTestId('stat-openings')).toHaveText(String(overview.summary.openingsSaved));
    await expect(page.getByTestId('stat-in-progress')).toHaveText(String(overview.summary.inProgress));
    await expect(page.getByTestId('stat-simulated')).toHaveText(String(overview.summary.simulated));
    await expect(page.getByTestId('stat-receipts')).toHaveText(
      String(overview.summary.receiptsTracked),
    );
    await expect(page.getByTestId('home-recent-activity')).toBeVisible();
    await expect(page.getByTestId('home-last-checked')).toBeVisible();

    // Missing CSRF header on write is denied with 403 even with a valid session cookie
    const anyNeedsYou = overview.needsYou[0];
    if (anyNeedsYou !== undefined) {
      const noCsrfRes = await page.request.post(
        `/api/dashboard/needs-you/${anyNeedsYou.recordId}/resolve`,
        {
          data: {
            expectedRevision: anyNeedsYou.revision,
            operationKey: `op_e2e_nocsrf_${String(Date.now())}`,
            resolution: 'return_to_openings',
          },
        },
      );
      expect(noCsrfRes.status()).toBe(403);
    }

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);

    const navLinks = page.locator('nav[aria-label="Main"] a');
    await expect(navLinks).toHaveCount(4);
    for (let i = 0; i < 4; i += 1) {
      const box = await navLinks.nth(i).boundingBox();
      expect(box).not.toBeNull();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    }

    const primaryCta = page.locator('.tapjob-actionbar a').first();
    await expect(primaryCta).toBeVisible();
    const ctaBox = await primaryCta.boundingBox();
    expect(ctaBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    const lightColors = await page.evaluate(() => {
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const cta = document.querySelector('.tapjob-actionbar a');
      const ctaStyle = cta ? getComputedStyle(cta) : null;
      return {
        bodyBg,
        ctaBg: ctaStyle?.backgroundColor ?? '',
        ctaColor: ctaStyle?.color ?? '',
      };
    });
    expect(lightColors.bodyBg).toBe('rgb(246, 243, 255)');
    expect(lightColors.ctaBg).toBe('rgb(139, 108, 255)');
    expect(lightColors.ctaColor).toBe('rgb(27, 21, 51)');

    // Page remains in light mode even when OS prefers dark
    await page.emulateMedia({ colorScheme: 'dark' });
    const bgWithOsDark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(bgWithOsDark).toBe('rgb(246, 243, 255)');

    if ((testInfo.project.use.viewport?.width ?? 0) >= 960) {
      const lightLogo = page.locator('.tapjob-nav-brand .tapjob-brand-light');
      const darkLogo = page.locator('.tapjob-nav-brand .tapjob-brand-dark');
      await expect(lightLogo).toBeVisible();
      await expect(darkLogo).toBeHidden();

      await page.getByTestId('theme-toggle').click();
      expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
        'rgb(27, 21, 51)',
      );
      await expect(darkLogo).toBeVisible();
      await expect(lightLogo).toBeHidden();

      await page.getByTestId('theme-toggle').click();
      expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
        'rgb(246, 243, 255)',
      );
      await expect(lightLogo).toBeVisible();
      await expect(darkLogo).toBeHidden();
    }

    // Home "in progress" stat card links coherently to non-empty applications list
    await page.emulateMedia({ colorScheme: 'light' });
    await page.getByTestId('stat-in-progress').click();
    await expect(page).toHaveURL(/\/applications/);
    await expect(page.getByTestId('applications-list')).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('handles load failure with retry, actionable empty state, and mixed-data stale notice', async ({
    page,
  }) => {
    await signInAsOperator(page, '/');
    await expect(page.getByTestId('home-progress-stats')).toBeVisible();

    let attempts = 0;
    await page.route('**/api/dashboard', async (route) => {
      attempts += 1;
      if (attempts === 1) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Temporary database unavailability' }),
        });
        return;
      }
      await route.continue();
    });

    await page.reload();
    await expect(page.getByTestId('home-error')).toBeVisible();
    await expect(page.getByText('Temporary database unavailability')).toBeVisible();

    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('home-progress-stats')).toBeVisible();
    await page.unroute('**/api/dashboard');

    // Empty state
    await page.route('**/api/dashboard', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          participant: { id: 'part_empty_test', displayName: 'Dana Whitfield', role: 'operator' },
          counts: {
            total: 0,
            checkFirst: 0,
            ready: 0,
            dismissed: 0,
            filling: 0,
            needsYou: 0,
            readyForReview: 0,
            simulated: 0,
          },
          summary: {
            openingsSaved: 0,
            inProgress: 0,
            simulated: 0,
            needsYou: 0,
            receiptsTracked: 0,
          },
          needsYou: [],
          recentActivity: [],
          lastCheckedAt: null,
          oldestCheckedAt: null,
          staleCount: 0,
          isStale: false,
          fetchedAt: new Date().toISOString(),
        }),
      });
    });

    await page.reload();
    await expect(page.getByTestId('home-empty')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Go to Openings' })).toBeVisible();
    await page.unroute('**/api/dashboard');

    // Mixed-data stale notice (1 stale record alongside fresh records)
    await page.route('**/api/dashboard', async (route) => {
      const response = await route.fetch();
      const json = parseDashboardOverviewResponse(await response.json());
      const oldIso = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...json,
          isStale: true,
          staleCount: 1,
          oldestCheckedAt: oldIso,
        }),
      });
    });

    await page.reload();
    await expect(page.getByTestId('home-stale-notice')).toBeVisible();
    await expect(page.getByText('1 item may be out of date')).toBeVisible();
  });

  test('supports deep-link sign-in return, shareable filters, visible selected filter/row styling, keyed filter error gating, refresh, Back, application reference, and simulation visibility', async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme: 'light' });

    // Deep-link sign-in return preserves /applications?group=simulated
    await signInAsOperator(page, '/applications?group=simulated');
    await expect(page).toHaveURL(/\/applications\?group=simulated/);
    await expect(page.getByText('Halden Home Goods')).toBeVisible();

    // Invalid filter recovers cleanly to All
    await page.goto('/applications?group=not_a_real_filter');
    await expect(page.getByRole('heading', { level: 1, name: 'Your Applications' })).toBeVisible();
    await expect(page.getByTestId('applications-list')).toBeVisible();

    const allFilter = page.getByRole('link', { name: 'All', exact: true });
    await expect(allFilter).toHaveAttribute('aria-current', 'page');
    await expect(allFilter).toHaveCSS('background-color', 'rgb(27, 21, 51)');
    await expect(allFilter).toHaveCSS('color', 'rgb(246, 243, 255)');

    const simFilter = page.getByRole('link', { name: 'Simulated', exact: true });
    await simFilter.click();
    await expect(page).toHaveURL(/\/applications\?group=simulated/);
    await expect(page.getByText('Halden Home Goods')).toBeVisible();
    await expect(simFilter).toHaveAttribute('aria-current', 'page');
    await expect(simFilter).toHaveCSS('background-color', 'rgb(27, 21, 51)');

    // Keyed fetch gating: failed filter fetch does not leak old Simulated rows
    await page.route('**/api/dashboard/applications?group=closed', async (route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Simulated filter fetch failure' }),
      });
    });
    await page.getByRole('link', { name: 'Closed', exact: true }).click();
    await expect(page.getByTestId('applications-error')).toBeVisible();
    await expect(page.getByTestId('applications-list')).toHaveCount(0);
    await page.unroute('**/api/dashboard/applications?group=closed');

    // Return to Simulated and open Halden Home Goods detail deep link
    await page.getByRole('link', { name: 'Simulated', exact: true }).click();
    await expect(page.getByText('Halden Home Goods')).toBeVisible();
    await page.getByRole('link', { name: /Stockroom Associate/i }).first().click();
    await expect(page).toHaveURL(/\/applications\/rec_/);
    const detailUrl = page.url();

    if (testInfo.project.name === 'desktop-1280') {
      const selectedRow = page
        .locator(
          '.tapjob-pane-list a.tapjob-row[aria-current="page"], .tapjob-pane-list a.tapjob-row[aria-current="true"]',
        )
        .first();
      await expect(selectedRow).toBeVisible();
      await expect(selectedRow).toHaveCSS('background-color', 'rgb(236, 232, 249)');
    }

    await expect(page.getByTestId('detail-application-reference')).toContainText('rec_');
    await expect(page.getByTestId('detail-simulation-badge')).toContainText(
      'Simulation only — not sent to a real employer',
    );
    await expect(page.getByTestId('detail-timeline')).toContainText(
      'Completed explicit simulation',
    );
    await expect(page.getByTestId('detail-timeline')).toContainText(
      'Tracked synthetic confirmation email',
    );

    await page.reload();
    expect(page.url()).toBe(detailUrl);
    await expect(page.getByTestId('detail-application-reference')).toContainText('rec_');

    await page.goBack();
    await expect(page).toHaveURL(/\/applications\?group=simulated/);
  });

  test('strips invitation/OAuth secrets and fragments from history, preserves /admin returnTo, and rejects external redirects', async ({
    page,
  }) => {
    await signInAsOperator(page, '/');

    await page.goto(
      '/?code=oauth_secret_123&state=csrf_456&invite=inv_789&token=tok_000#access_token=frag_leak',
    );
    await expect(
      page.getByRole('heading', { level: 1, name: 'Hello, Dana Whitfield' }),
    ).toBeVisible();
    const cleaned = await page.evaluate(() => ({
      search: window.location.search,
      hash: window.location.hash,
    }));
    expect(cleaned.search).toBe('');
    expect(cleaned.hash).toBe('');

    // External redirect on /signin is rejected back to /
    await page.goto('/signin?returnTo=https%3A%2F%2Fevil.example%2Fphish&token=secret_leak');
    const continueHref = await page.getByRole('link', { name: 'Continue to Tapjob' }).getAttribute('href');
    expect(continueHref).toBe('/');
    expect(await page.evaluate(() => window.location.search)).not.toContain('secret_leak');

    // Valid /admin returnTo is preserved on /signin
    await page.goto('/signin?returnTo=%2Fadmin');
    const adminReturnHref = await page.getByRole('link', { name: 'Continue to Tapjob' }).getAttribute('href');
    expect(adminReturnHref).toBe('/admin');
  });

  test('blocks resubmission on 409/5xx when readback fails, allows read-only retry, and surfaces page-level outcome when resolved card disappears', async ({
    page,
  }) => {
    await signInAsOperator(page, '/needs-you');
    await expect(page.getByRole('heading', { level: 1, name: 'Needs You' })).toBeVisible();

    const targetCard = page
      .locator('[data-testid^="needs-you-card-"]')
      .filter({ hasText: 'Kettle River Beverage' });
    await expect(targetCard).toBeVisible();

    // 1. 409 conflict + FAILED readback -> mutation disabled until read-only check succeeds
    await page.route('**/api/dashboard/needs-you/*/resolve', async (route) => {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'STALE_REVISION', message: 'Expected revision 3, found 4' }),
      });
    });
    let dashboardCalls = 0;
    await page.route('**/api/dashboard', async (route) => {
      dashboardCalls += 1;
      if (dashboardCalls === 1) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Readback temporarily unavailable' }),
        });
        return;
      }
      await route.continue();
    });

    const returnBtn = targetCard.getByRole('button', { name: 'Return to Openings' });
    await returnBtn.click();

    await expect(targetCard.locator('[data-testid^="needs-you-card-error-"]')).toContainText(
      'Could not read back the latest status',
    );
    await expect(returnBtn).toBeDisabled();

    await targetCard.getByTestId('needs-you-check-latest').click();
    await expect(returnBtn).toBeEnabled();
    await expect(targetCard.locator('[data-testid^="needs-you-card-error-"]')).toContainText(
      'Loaded the latest status from the server',
    );

    await page.unroute('**/api/dashboard');
    await page.unroute('**/api/dashboard/needs-you/*/resolve');

    // 2. Uncertain 500 + SUCCESSFUL readback where card disappeared -> page-level notice shown
    await page.route('**/api/dashboard/needs-you/*/resolve', async (route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Gateway timeout after write' }),
      });
    });
    await page.route('**/api/dashboard', async (route) => {
      const response = await route.fetch();
      const json = parseDashboardOverviewResponse(await response.json());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...json,
          needsYou: json.needsYou.filter((item) => item.employer !== 'Kettle River Beverage'),
        }),
      });
    });

    await returnBtn.click();
    await expect(targetCard).toHaveCount(0);
    await expect(page.getByTestId('needs-you-page-notice')).toContainText(
      'is no longer waiting in Needs You',
    );
  });

  test('handles Profile sign-out failure with inline Retry sign out before navigating', async ({
    page,
  }) => {
    await signInAsOperator(page, '/profile');
    await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible();

    let signOutCalls = 0;
    await page.route('**/api/auth/sign-out', async (route) => {
      signOutCalls += 1;
      if (signOutCalls === 1) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Sign-out service temporarily unavailable.' }),
        });
        return;
      }
      await route.continue();
    });

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByTestId('profile-signout-error')).toContainText(
      'Sign-out service temporarily unavailable.',
    );
    await expect(page).toHaveURL(/\/profile/);
    const retryBtn = page.getByRole('button', { name: 'Retry sign out' });
    await expect(retryBtn).toBeVisible();

    await retryBtn.click();
    await expect(page).toHaveURL(/\/signin/);
  });

  test('invalidates stale session on dashboard 401 with returnTo and refreshes rotated CSRF on 403 without auto-retrying mutation', async ({
    page,
  }) => {
    await signInAsOperator(page, '/needs-you');
    await expect(page.getByRole('heading', { level: 1, name: 'Needs You' })).toBeVisible();

    const targetCard = page
      .locator('[data-testid^="needs-you-card-"]')
      .filter({ hasText: 'Kettle River Beverage' });
    await expect(targetCard).toBeVisible();

    // 1. Rotated CSRF token on write -> background refresh without unmounting screen or auto-retrying POST
    const observedCsrfHeaders: (string | undefined)[] = [];
    await page.route('**/api/dashboard/needs-you/*/resolve', async (route) => {
      observedCsrfHeaders.push(route.request().headers()['x-tapjob-csrf']);
      if (observedCsrfHeaders.length === 1) {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Invalid or missing CSRF token.' }),
        });
        return;
      }
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'STALE_REVISION', message: 'Expected revision 3, found 4' }),
      });
    });

    await page.route('**/api/auth/session', async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as Record<string, unknown>;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...json,
          csrfToken: 'rotated_csrf_token_for_e2e_test_123456',
        }),
      });
    });

    const returnBtn = targetCard.getByRole('button', { name: 'Return to Openings' });
    await returnBtn.click();

    await expect(targetCard.locator('[data-testid^="needs-you-card-error-"]')).toContainText(
      'Your security token was refreshed',
    );
    // Must NOT have auto-retried the mutation
    expect(observedCsrfHeaders).toHaveLength(1);

    // Explicit user retry sends the refreshed CSRF token
    await returnBtn.click();
    expect(observedCsrfHeaders).toHaveLength(2);
    expect(observedCsrfHeaders[1]).toBe('rotated_csrf_token_for_e2e_test_123456');

    await page.unroute('**/api/auth/session');
    await page.unroute('**/api/dashboard/needs-you/*/resolve');

    // 2. Expired/revoked session (401 after load) clears private UI and shows Sign In Required with validated returnTo
    await page.goto('/applications?group=simulated');
    await expect(page.getByTestId('applications-list')).toBeVisible();

    await page.route('**/api/dashboard/applications*', async (route) => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Your session is no longer valid.' }),
      });
    });

    await page.getByRole('link', { name: 'Closed', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Sign In Required' })).toBeVisible();
    await expect(page.getByTestId('applications-list')).toHaveCount(0);

    await page.getByRole('button', { name: 'Go to sign in' }).click();
    await expect(page).toHaveURL(/\/signin\?returnTo=%2Fapplications%3Fgroup%3Dclosed/);
  });

  test('shows connected inline answer form without misleading one-off resume and resolves available Needs You actions with real CSRF without erasing history', async ({
    page,
  }, testInfo) => {
    await signInAsOperator(page, '/needs-you');
    await expect(page.getByRole('heading', { level: 1, name: 'Needs You' })).toBeVisible();

    const kettleCard = page
      .locator('[data-testid^="needs-you-card-"]')
      .filter({ hasText: 'Kettle River Beverage' });
    await expect(kettleCard).toBeVisible();
    await expect(kettleCard.getByLabel('Can you lift 50 pounds repeatedly?')).toBeVisible();
    await expect(kettleCard.getByRole('button', { name: 'Save answer' })).toBeVisible();
    await expect(kettleCard.locator('[data-testid^="needs-you-save-notice-"]')).toContainText(
      /Answering once without saving is not available until live form filling is connected/i,
    );
    await expect(kettleCard.getByLabel(/Don’t save this answer/i)).toHaveCount(0);

    if (testInfo.project.name === 'phone-320') {
      const millCard = page
        .locator('[data-testid^="needs-you-card-"]')
        .filter({ hasText: 'Mill Street Bakery' });
      await expect(millCard).toBeVisible();
      const refText = await millCard.getByText(/Ref: rec_/).textContent();
      const recordRef = refText?.match(/rec_[A-Za-z0-9]+/)?.[0];
      expect(recordRef).toMatch(/^rec_/);

      await millCard.getByRole('button', { name: 'Return to Openings' }).click();
      await expect(page.getByRole('status')).toContainText('Returned to Openings.');
      await expect(millCard).toHaveCount(0);

      await page.goto(`/applications/${recordRef ?? ''}`);
      await expect(page.getByTestId('detail-timeline')).toContainText(
        'Returned opening to Ready to apply',
      );
    } else {
      const riverbendCard = page
        .locator('[data-testid^="needs-you-card-"]')
        .filter({ hasText: 'Riverbend Community Co-op' });
      await expect(riverbendCard).toBeVisible();
      const refText = await riverbendCard.getByText(/Ref: rec_/).textContent();
      const recordRef = refText?.match(/rec_[A-Za-z0-9]+/)?.[0];
      expect(recordRef).toMatch(/^rec_/);

      await riverbendCard.getByRole('button', { name: 'Mark ready to continue' }).click();
      await expect(page.getByRole('status')).toContainText('Marked ready to continue.');
      await expect(riverbendCard).toHaveCount(0);

      await page.goto(`/applications/${recordRef ?? ''}`);
      await expect(page.getByTestId('detail-timeline')).toContainText(
        'Resumed application progress',
      );
    }
  });
});
