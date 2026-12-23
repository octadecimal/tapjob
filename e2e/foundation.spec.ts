import { expect, test } from '@playwright/test';
import { parseHealthResponse } from '@tapjob/shared';

test.describe('Tapjob runnable foundation smoke', () => {
  test('serves UI and same-origin /api/health with accessible tokens and zero overflow', async ({
    page,
    request,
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

    const healthResponsePromise = page.waitForResponse(
      (res) => res.url().endsWith('/api/health') && res.request().method() === 'GET',
    );
    await page.goto('/status');

    const healthRes = await healthResponsePromise;
    expect(healthRes.status()).toBe(200);
    const parsedHealth = parseHealthResponse(await healthRes.json());
    expect(parsedHealth.status).toBe('ok');
    expect(parsedHealth.database).toBe('ok');
    expect(parsedHealth.schemaVersion).toBeGreaterThanOrEqual(2);

    // Single h1 and live health details rendered
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1, name: 'Service Status' })).toBeVisible();
    await expect(page.getByText('Healthy')).toBeVisible();
    await expect(page.getByTestId('health-service')).toHaveText('tapjob-api');
    await expect(page.getByTestId('health-database')).toHaveText('Connected');
    await expect(page.getByTestId('health-schema-version')).toHaveText(
      `v${String(parsedHealth.schemaVersion)}`,
    );

    // Fit without sideways scrolling (including at 320px phone width)
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);

    // Primary button dimensions (>= 44px) and Ink on Violet contrast tokens
    const button = page.getByRole('button', { name: 'Check connection again' });
    await expect(button).toBeVisible();
    const box = await button.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);

    const colors = await page.evaluate(() => {
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const btn = Array.from(document.querySelectorAll('button')).find((el) =>
        el.textContent.includes('Check connection again'),
      );
      const btnStyle = btn ? getComputedStyle(btn) : null;
      return {
        bodyBg,
        btnBg: btnStyle?.backgroundColor ?? '',
        btnColor: btnStyle?.color ?? '',
      };
    });
    expect(colors.bodyBg).toBe('rgb(246, 243, 255)');
    expect(colors.btnBg).toBe('rgb(139, 108, 255)');
    expect(colors.btnColor).toBe('rgb(27, 21, 51)');

    // Page defaults to light mode even when OS/browser prefers dark
    await page.emulateMedia({ colorScheme: 'dark' });
    const defaultWithOsDarkBg = await page.evaluate(
      () => getComputedStyle(document.body).backgroundColor,
    );
    expect(defaultWithOsDarkBg).toBe('rgb(246, 243, 255)');

    // Toggle to dark mode and verify persistence across reload
    const themeColorMeta = page.locator('meta[name="theme-color"]');
    await expect(themeColorMeta).toHaveAttribute('content', '#F6F3FF');

    const themeToggle = page.getByTestId('theme-toggle');
    await expect(themeToggle).toHaveAttribute('aria-label', 'Switch to dark mode');
    await themeToggle.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(themeColorMeta).toHaveAttribute('content', '#1B1533');
    await expect(themeToggle).toHaveAttribute('aria-label', 'Switch to light mode');
    const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(darkBg).toBe('rgb(27, 21, 51)');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(themeColorMeta).toHaveAttribute('content', '#1B1533');
    const persistedDarkBg = await page.evaluate(
      () => getComputedStyle(document.body).backgroundColor,
    );
    expect(persistedDarkBg).toBe('rgb(27, 21, 51)');

    // Toggle back to light mode and verify persistence across reload
    await page.getByTestId('theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(themeColorMeta).toHaveAttribute('content', '#F6F3FF');
    const lightAgainBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(lightAgainBg).toBe('rgb(246, 243, 255)');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(themeColorMeta).toHaveAttribute('content', '#F6F3FF');
    const persistedLightBg = await page.evaluate(
      () => getComputedStyle(document.body).backgroundColor,
    );
    expect(persistedLightBg).toBe('rgb(246, 243, 255)');

    // Web app manifest and PWA icons are served on same origin
    const manifestRes = await request.get('/manifest.webmanifest');
    expect(manifestRes.status()).toBe(200);
    const manifestJson = (await manifestRes.json()) as { display?: string; name?: string };
    expect(manifestJson.display).toBe('standalone');
    expect(manifestJson.name).toBe('Tapjob');

    for (const iconPath of [
      '/icons/tapjob-192.png',
      '/icons/tapjob-512.png',
      '/icons/tapjob-maskable-512.png',
      '/icons/tapjob-apple-touch-180.png',
    ]) {
      const iconRes = await request.get(iconPath);
      expect(iconRes.status()).toBe(200);
      expect(iconRes.headers()['content-type']).toContain('image/png');
    }

    // Recheck button hits same-origin /api/health and displays confirmation toast
    const recheckPromise = page.waitForResponse(
      (res) => res.url().endsWith('/api/health') && res.request().method() === 'GET',
    );
    await button.click();
    const recheckRes = await recheckPromise;
    expect(recheckRes.status()).toBe(200);
    await expect(page.getByRole('status')).toContainText('Connection checked.');

    // Unknown /api route stays JSON 404 on same origin
    const missingApi = await request.get('/api/not-found');
    expect(missingApi.status()).toBe(404);
    expect(missingApi.headers()['content-type']).toContain('application/json');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
