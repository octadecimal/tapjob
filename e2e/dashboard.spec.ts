import { expect, test } from '@playwright/test';
import { parseDashboardOverviewResponse } from '@tapjob/shared';

test.describe('Tapjob Slice 4: Home, Needs You and application history', () => {
  test('renders populated Home with accessible layout, zero 320px overflow, contrast tokens, and light/dark themes', async ({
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

    await page.emulateMedia({ colorScheme: 'light' });

    const overviewPromise = page.waitForResponse(
      (res) => res.url().endsWith('/api/dashboard') && res.request().method() === 'GET',
    );
    await page.goto('/');
    const overviewRes = await overviewPromise;
    expect(overviewRes.status()).toBe(200);
    const overview = parseDashboardOverviewResponse(await overviewRes.json());

    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1, name: 'Hello, Renee' })).toBeVisible();

    await expect(page.getByTestId('stat-openings')).toHaveText(String(overview.summary.openingsSaved));
    await expect(page.getByTestId('stat-in-progress')).toHaveText(String(overview.summary.inProgress));
    await expect(page.getByTestId('stat-simulated')).toHaveText(String(overview.summary.simulated));
    await expect(page.getByTestId('stat-receipts')).toHaveText(
      String(overview.summary.receiptsTracked),
    );
    await expect(page.getByTestId('home-recent-activity')).toBeVisible();
    await expect(page.getByTestId('home-last-checked')).toBeVisible();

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

    await page.emulateMedia({ colorScheme: 'dark' });
    const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(darkBg).toBe('rgb(27, 21, 51)');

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

    await page.goto('/');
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
          participant: { id: 'part_fixture_renee', displayName: 'Renee', role: 'participant' },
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

    await page.goto('/');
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

    await page.goto('/');
    await expect(page.getByTestId('home-stale-notice')).toBeVisible();
    await expect(page.getByText('1 item may be out of date')).toBeVisible();
  });

  test('supports shareable filters, visible selected filter/row styling, keyed filter error gating, deep links, refresh, Back, application reference, and simulation visibility', async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme: 'light' });

    // Invalid filter recovers cleanly to All
    await page.goto('/applications?group=not_a_real_filter');
    await expect(page.getByRole('heading', { level: 1, name: 'Your Applications' })).toBeVisible();
    await expect(page.getByTestId('applications-list')).toBeVisible();

    // Active filter pill has visible selected style (Ink background, Paper text in light mode)
    const allFilter = page.getByRole('link', { name: 'All', exact: true });
    await expect(allFilter).toHaveAttribute('aria-current', 'page');
    const allFilterColors = await allFilter.evaluate((el) => {
      const style = getComputedStyle(el);
      return { bg: style.backgroundColor, color: style.color };
    });
    expect(allFilterColors.bg).toBe('rgb(27, 21, 51)');
    expect(allFilterColors.color).toBe('rgb(246, 243, 255)');

    // Filter to Simulated applications and verify selected style switches cleanly
    const simFilter = page.getByRole('link', { name: 'Simulated', exact: true });
    await simFilter.click();
    await expect(page).toHaveURL(/\/applications\?group=simulated/);
    await expect(page.getByText('Halden Home Goods')).toBeVisible();
    await expect(simFilter).toHaveAttribute('aria-current', 'page');
    await expect(simFilter).toHaveCSS('background-color', 'rgb(27, 21, 51)');
    await expect(simFilter).toHaveCSS('color', 'rgb(246, 243, 255)');

    // Keyed fetch gating: if a new filter fetch fails, old rows from Simulated must NOT remain visible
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
      const selectedRow = page.locator('.tapjob-pane-list a.tapjob-row[aria-current="page"], .tapjob-pane-list a.tapjob-row[aria-current="true"]').first();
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

    // Refresh preserves the deep link
    await page.reload();
    expect(page.url()).toBe(detailUrl);
    await expect(page.getByTestId('detail-application-reference')).toContainText('rec_');

    // Browser Back returns to filtered applications list
    await page.goBack();
    await expect(page).toHaveURL(/\/applications\?group=simulated/);
  });

  test('strips invitation/OAuth secrets, fragments, and nested redirects from history and rejects external sign-in redirects', async ({
    page,
  }) => {
    // Secrets and sensitive fragments on landing URL are stripped from location/history
    await page.goto(
      '/?code=oauth_secret_123&state=csrf_456&invite=inv_789&token=tok_000#access_token=frag_leak',
    );
    await expect(page.getByRole('heading', { level: 1, name: 'Hello, Renee' })).toBeVisible();
    const cleaned = await page.evaluate(() => ({
      search: window.location.search,
      hash: window.location.hash,
    }));
    expect(cleaned.search).toBe('');
    expect(cleaned.hash).toBe('');

    // External redirect is rejected back to /
    await page.goto('/sign-in?returnTo=https%3A%2F%2Fevil.example%2Fphish&token=secret_leak');
    await expect(page.getByTestId('signin-return-destination')).toHaveText('/');
    const signInSearch = await page.evaluate(() => window.location.search);
    expect(signInSearch).not.toContain('secret_leak');

    // Valid internal return path preserves safe filter and strips nested redirect + OAuth code
    await page.goto(
      '/sign-in?returnTo=%2Fapplications%3Fgroup%3Dsimulated%26code%3Dsecret_code_999%26next%3Dhttps%3A%2F%2Fevil.example',
    );
    await expect(page.getByTestId('signin-return-destination')).toHaveText(
      '/applications?group=simulated',
    );
    await page.getByRole('button', { name: 'Continue to Tapjob' }).click();
    await expect(page).toHaveURL(/\/applications\?group=simulated/);
    expect(page.url()).not.toContain('secret_code_999');
    expect(page.url()).not.toContain('evil.example');
  });

  test('blocks resubmission on 409/5xx when readback fails, allows read-only retry, and surfaces page-level outcome when resolved card disappears', async ({
    page,
  }) => {
    await page.goto('/needs-you');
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

    // Read-only retry succeeds and re-enables the button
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

  test('keeps paused question open without fake save and resolves available Needs You actions without erasing history', async ({
    page,
  }, testInfo) => {
    await page.goto('/needs-you');
    await expect(page.getByRole('heading', { level: 1, name: 'Needs You' })).toBeVisible();

    // Paused question (Kettle River Beverage) stays open with accurate copy and NO fake inline save button
    const kettleCard = page
      .locator('[data-testid^="needs-you-card-"]')
      .filter({ hasText: 'Kettle River Beverage' });
    await expect(kettleCard).toBeVisible();
    await expect(kettleCard.locator('[data-testid^="needs-you-question-open-"]')).toContainText(
      'Can you lift 50 pounds repeatedly?',
    );
    await expect(kettleCard.getByText(/Inline answer saving is not connected yet/i)).toBeVisible();
    await expect(kettleCard.getByRole('button', { name: 'Save answer' })).toHaveCount(0);

    if (testInfo.project.name === 'phone-320') {
      // Return Mill Street Bakery (ready_for_review) to Openings and verify history preserved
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
      // ChatGPT handoff resolution (Riverbend Community Co-op)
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
