import { closeSync, openSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

async function withSharedFixtureLock<T>(lockName: string, fn: () => Promise<T>): Promise<T> {
  const lockPath = join(tmpdir(), `${lockName}.lock`);
  const deadline = Date.now() + 25_000;
  let fd: number | null = null;

  while (fd === null) {
    try {
      fd = openSync(lockPath, 'wx');
    } catch {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for shared fixture lock ${lockPath}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  try {
    return await fn();
  } finally {
    closeSync(fd);
    try {
      unlinkSync(lockPath);
    } catch {
      // Best-effort lock release
    }
  }
}

test.describe.serial('Openings and Ready-Set Review journey', () => {
  test('searches controlled catalog, inspects details, persists dismissal/restore, reviews ready-set snapshot, and enforces narrow single-job scope', async ({
    page,
  }) => {
    const portTag = process.env.PLAYWRIGHT_PORT ?? '4173';
    await withSharedFixtureLock(`tapjob-e2e-openings-${portTag}`, async () => {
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
    await page.goto('/openings');

    // Single h1 and zero horizontal overflow (including 320px phone width)
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1, name: 'Openings' })).toBeVisible();

    const checkNoOverflow = async () => {
      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
    };
    await checkNoOverflow();

    // Search controlled catalog (works whether DB starts empty or already populated across browser projects)
    const searchTrigger = page.getByRole('button', { name: 'Search controlled catalog' }).first();
    await expect(searchTrigger).toBeVisible();
    await searchTrigger.click();

    await expect(page.getByRole('button', { name: /Receiving Clerk/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Stock Associate/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Garden Center Cashier/ })).toBeVisible();
    await expect(page.getByText('Saving a job here does not apply to it.')).toBeVisible();
    await checkNoOverflow();

    // Filter pills update URL and survive reload
    await page.getByRole('button', { name: /^Check first/ }).click();
    await expect(page).toHaveURL(/filter=check_first/);
    await expect(page.getByRole('button', { name: /Garden Center Cashier/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Stock Associate/ })).toHaveCount(0);

    await page.reload();
    await expect(page.getByRole('button', { name: /Garden Center Cashier/ })).toBeVisible();

    await page.getByRole('button', { name: /^All/ }).click();
    await expect(page.getByRole('button', { name: /Courtesy Clerk/ })).toBeVisible();

    // Open Courtesy Clerk detail and dismiss it
    await page.getByRole('button', { name: /Courtesy Clerk/ }).click();
    await expect(page.getByRole('heading', { name: 'Courtesy Clerk' }).first()).toBeVisible();
    await expect(page.getByText('Your Must-Haves')).toBeVisible();
    await expect(page.getByText('Verified opening')).toBeVisible();
    await checkNoOverflow();

    await page.getByRole('button', { name: 'Not for me' }).click();
    await expect(page.getByRole('status')).toContainText('Moved to Dismissed.');
    await expect(page.getByRole('button', { name: /Courtesy Clerk/ })).toHaveCount(0);

    // Re-running search does NOT resurrect dismissed Courtesy Clerk
    await page.getByRole('button', { name: 'Search controlled catalog' }).first().click();
    await expect(page.getByRole('button', { name: /Courtesy Clerk/ })).toHaveCount(0);

    // Navigate to Dismissed, restore Courtesy Clerk -> returns as Check first until freshly rechecked
    await page.getByRole('link', { name: /Dismissed/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Dismissed' })).toBeVisible();
    await expect(page.getByText('Courtesy Clerk')).toBeVisible();
    await checkNoOverflow();

    await page.getByRole('button', { name: 'Put back' }).first().click();
    await expect(page.getByRole('status')).toContainText('Put back in Openings for a fresh check.');

    // Go back to Openings and verify Courtesy Clerk needs a fresh check before ready
    await page.getByRole('link', { name: 'Openings' }).first().click();
    await page.getByRole('button', { name: /Courtesy Clerk/ }).click();
    await expect(page.getByRole('button', { name: 'Check opening again' })).toBeVisible();
    await page.getByRole('button', { name: 'Check opening again' }).click();
    await expect(page.getByRole('status')).toContainText('Fresh check passed. Ready to apply.');
    await expect(page.getByRole('button', { name: 'Apply to this job' })).toBeVisible();

    // Test single-job scope stays narrow to only Courtesy Clerk
    await page.getByRole('button', { name: 'Apply to this job' }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Review Jobs to Apply To' }),
    ).toBeVisible();
    await expect(page.getByText('Single-job scope')).toBeVisible();
    await expect(page.getByText('This request covers only the single job you picked.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue with 1 job' })).toBeVisible();
    await checkNoOverflow();

    // Return to Openings and start full Batch Review
    await page.getByRole('link', { name: 'Openings' }).first().click();
    await expect(page.getByRole('button', { name: /Apply to \d+ ready jobs/ })).toBeVisible();
    await page.getByRole('button', { name: /Apply to \d+ ready jobs/ }).click();

    await expect(
      page.getByRole('heading', { level: 1, name: 'Review Jobs to Apply To' }),
    ).toBeVisible();
    await expect(page.getByText('Batch scope')).toBeVisible();
    await expect(page.getByText(/Excluded From This Snapshot/)).toBeVisible();
    await checkNoOverflow();

    // Mark one job Not now, verify Left Out + Undo works
    await page.getByRole('button', { name: /^Not now/ }).first().click();
    await expect(page.getByRole('heading', { name: 'Left Out' })).toBeVisible();
    await page.getByRole('button', { name: /^Undo/ }).first().click();
    await expect(page.getByRole('heading', { name: 'Left Out' })).toHaveCount(0);

    // Finalize the batch snapshot -> binds handoff prompt and never authorizes simulation
    await page.getByRole('button', { name: /Continue with \d+ jobs/ }).click();
    await expect(
      page.getByRole('heading', { level: 1, name: 'Reviewed Ready Set' }),
    ).toBeVisible();
    await expect(page.getByText('Handoff Bound to Selection')).toBeVisible();
    await expect(page.getByText('Not authorized by selection')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy' })).toBeVisible();
    await checkNoOverflow();

    // Dark theme check
    await page.emulateMedia({ colorScheme: 'dark' });
    const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(darkBg).toBe('rgb(27, 21, 51)');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    });
  });
});
