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

    // Single h1 and participant greeting
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1, name: 'Hello, Renee' })).toBeVisible();

    // Progress stat cards agree with API summary
    await expect(page.getByTestId('stat-openings')).toHaveText(String(overview.summary.openingsSaved));
    await expect(page.getByTestId('stat-in-progress')).toHaveText(String(overview.summary.inProgress));
    await expect(page.getByTestId('stat-simulated')).toHaveText(String(overview.summary.simulated));
    await expect(page.getByTestId('stat-receipts')).toHaveText(
      String(overview.summary.receiptsTracked),
    );
    await expect(page.getByTestId('home-recent-activity')).toBeVisible();
    await expect(page.getByTestId('home-last-checked')).toBeVisible();

    // Zero sideways scroll at both 320px and 1280px
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);

    // Touch targets >= 44px for nav links and primary CTA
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

    // Ink on Violet contrast tokens in light mode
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

    // Dark theme canvas follows prefers-color-scheme: dark
    await page.emulateMedia({ colorScheme: 'dark' });
    const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(darkBg).toBe('rgb(27, 21, 51)');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('handles load failure with retry, actionable empty state, and stale data notice', async ({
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
          isStale: false,
          fetchedAt: new Date().toISOString(),
        }),
      });
    });

    await page.goto('/');
    await expect(page.getByTestId('home-empty')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Go to Openings' })).toBeVisible();
    await page.unroute('**/api/dashboard');

    // Stale data notice
    await page.route('**/api/dashboard', async (route) => {
      const response = await route.fetch();
      const json = parseDashboardOverviewResponse(await response.json());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...json,
          isStale: true,
          lastCheckedAt: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(),
        }),
      });
    });

    await page.goto('/');
    await expect(page.getByTestId('home-stale-notice')).toBeVisible();
    await expect(page.getByText('Status may be out of date')).toBeVisible();
  });

  test('supports shareable filters, invalid filter recovery, deep links, refresh, Back, application reference, and simulation visibility', async ({
    page,
  }) => {
    // Invalid filter recovers cleanly to All
    await page.goto('/applications?group=not_a_real_filter');
    await expect(page.getByRole('heading', { level: 1, name: 'Your Applications' })).toBeVisible();
    await expect(page.getByTestId('applications-list')).toBeVisible();

    // Filter to Simulated applications
    await page.getByRole('link', { name: 'Simulated', exact: true }).click();
    await expect(page).toHaveURL(/\/applications\?group=simulated/);
    await expect(page.getByText('Halden Home Goods')).toBeVisible();

    // Open Halden Home Goods detail deep link
    await page.getByRole('link', { name: /Stockroom Associate/i }).first().click();
    await expect(page).toHaveURL(/\/applications\/rec_/);
    const detailUrl = page.url();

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

  test('strips invitation and OAuth secrets from history and rejects external sign-in redirects', async ({
    page,
  }) => {
    // Secrets on landing URL are stripped from location/history
    await page.goto('/?code=oauth_secret_123&state=csrf_456&invite=inv_789&token=tok_000');
    await expect(page.getByRole('heading', { level: 1, name: 'Hello, Renee' })).toBeVisible();
    const cleanedSearch = await page.evaluate(() => window.location.search);
    expect(cleanedSearch).toBe('');

    // External redirect is rejected back to /
    await page.goto('/sign-in?returnTo=https%3A%2F%2Fevil.example%2Fphish&token=secret_leak');
    await expect(page.getByTestId('signin-return-destination')).toHaveText('/');
    const signInSearch = await page.evaluate(() => window.location.search);
    expect(signInSearch).not.toContain('secret_leak');

    // Valid internal return path preserves safe filter and strips OAuth code
    await page.goto(
      '/sign-in?returnTo=%2Fapplications%3Fgroup%3Dsimulated%26code%3Dsecret_code_999',
    );
    await expect(page.getByTestId('signin-return-destination')).toHaveText(
      '/applications?group=simulated',
    );
    await page.getByRole('button', { name: 'Continue to Tapjob' }).click();
    await expect(page).toHaveURL(/\/applications\?group=simulated/);
    expect(page.url()).not.toContain('secret_code_999');
  });

  test('resolving a Needs You action clears it without erasing application history', async ({
    page,
  }, testInfo) => {
    await page.goto('/needs-you');
    await expect(page.getByRole('heading', { level: 1, name: 'Needs You' })).toBeVisible();

    if (testInfo.project.name === 'phone-320') {
      // Inline question resolution (Kettle River Beverage)
      const kettleCard = page
        .locator('[data-testid^="needs-you-card-"]')
        .filter({ hasText: 'Kettle River Beverage' });
      await expect(kettleCard).toBeVisible();
      const recordRef = (await kettleCard.getByText(/Ref: rec_/).textContent())?.replace(
        'Ref: ',
        '',
      ).trim();
      expect(recordRef).toMatch(/^rec_/);

      // Submitting empty shows inline validation error
      await kettleCard.getByRole('button', { name: 'Save answer' }).click();
      await expect(kettleCard.getByText('Type your answer.')).toBeVisible();

      // Fill and save answer
      await kettleCard.getByLabel('Can you lift 50 pounds repeatedly?').fill('Yes, comfortably.');
      await kettleCard.getByRole('button', { name: 'Save answer' }).click();
      await expect(page.getByRole('status')).toContainText('Answer saved.');
      await expect(kettleCard).toHaveCount(0);

      // Verify full history preserved on detail page
      await page.goto(`/applications/${recordRef ?? ''}`);
      await expect(page.getByTestId('detail-timeline')).toContainText('Paused for your answer');
      await expect(page.getByTestId('detail-timeline')).toContainText(
        'You answered the paused question',
      );
    } else {
      // ChatGPT handoff resolution (Riverbend Community Co-op)
      const riverbendCard = page
        .locator('[data-testid^="needs-you-card-"]')
        .filter({ hasText: 'Riverbend Community Co-op' });
      await expect(riverbendCard).toBeVisible();
      const recordRef = (await riverbendCard.getByText(/Ref: rec_/).textContent())?.replace(
        'Ref: ',
        '',
      ).trim();
      expect(recordRef).toMatch(/^rec_/);

      await riverbendCard.getByRole('button', { name: 'Mark ready to continue' }).click();
      await expect(page.getByRole('status')).toContainText('Marked ready to continue.');
      await expect(riverbendCard).toHaveCount(0);

      // Verify full history preserved on detail page
      await page.goto(`/applications/${recordRef ?? ''}`);
      await expect(page.getByTestId('detail-timeline')).toContainText(
        'Resumed application progress',
      );
    }
  });
});
