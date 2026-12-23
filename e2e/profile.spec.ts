import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  MAX_RESUME_PDF_BYTES,
  profileResponseSchema,
  saveProfileStepInputSchema,
  type NormalizedSaveProfileStepInput,
} from '@tapjob/shared';

function buildMinimalPdfBuffer(label: string): Buffer {
  const header = Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1');
  const body = Buffer.from(
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n` +
      `2 0 obj\n<< /Type /Pages /Kids [] /Count 0 /Info (${label}) >>\nendobj\n` +
      `trailer\n<< /Root 1 0 R >>\n%%EOF\n`,
    'utf8',
  );
  return Buffer.concat([header, body]);
}

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
}

test.describe('Editable profile wizard and original PDF', () => {
  test('completes résumé path, resumes mid-setup after refresh, preserves draft on failure, handles double-taps, and edits from Profile', async ({
    page,
  }, testInfo) => {
    const runId = `${testInfo.project.name.replace(/[^a-z0-9]/g, '')}-${randomBytes(4).toString('hex')}`;
    const reneeFixture = `renee:${runId}`;
    await page.setExtraHTTPHeaders({ 'x-tapjob-test-fixture': reneeFixture });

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

      // Unauthenticated requests still fail closed with 401
      const anonRes = await page.request.get('/api/profile', {
        headers: { 'x-tapjob-test-fixture': 'anonymous' },
      });
      expect(anonRes.status()).toBe(401);

      // Step 1: /start redirects to /start/name
      await page.goto('/start');
      await expect(page).toHaveURL(/\/start\/name$/);
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(
        page.getByRole('heading', { level: 1, name: 'What should we call you?' }),
      ).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // Empty submit shows inline field error
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByText('Enter your first name.')).toBeVisible();

      // Enter first name and continue
      await page.getByLabel('First name').fill('Renee');
      await page.getByRole('button', { name: 'Continue' }).click();

      // Step 2: Résumé step with benefits and validation
      await expect(page).toHaveURL(/\/start\/resume$/);
      await expect(page.getByText('A résumé saves you the most time.')).toBeVisible();
      await expect(page.getByText('Tapjob picks jobs that match your experience.')).toBeVisible();
      await assertNoHorizontalOverflow(page);

      // Reject non-PDF file cleanly
      await page.getByTestId('resume-file-input').setInputFiles({
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('plain text resume'),
      });
      await expect(page.getByRole('alert')).toContainText('Choose a PDF file');

      // Reject oversized PDF file cleanly
      await page.getByTestId('resume-file-input').setInputFiles({
        name: 'oversized.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.alloc(MAX_RESUME_PDF_BYTES + 128, 0x20),
      });
      await expect(page.getByRole('alert')).toContainText('5 MB or smaller');

      // Upload valid original PDF
      await page.getByTestId('resume-file-input').setInputFiles({
        name: 'Renee-Calloway-Resume.pdf',
        mimeType: 'application/pdf',
        buffer: buildMinimalPdfBuffer('Renee E2E Original'),
      });
      await expect(page).toHaveURL(/\/start\/roles$/);
      await expect(page.getByRole('status')).toContainText('Résumé saved.');

      // Refresh mid-setup: reloading /start resumes directly at /start/roles
      await page.goto('/start');
      await expect(page).toHaveURL(/\/start\/roles$/);
      await assertNoHorizontalOverflow(page);

      // Skip optional roles -> /start/location
      await page.getByRole('button', { name: 'Skip for now' }).click();
      await expect(page).toHaveURL(/\/start\/location$/);
      await assertNoHorizontalOverflow(page);

      // Submitting blank location step reports all field errors together
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByText('Enter your city or ZIP code.')).toBeVisible();
      await expect(page.getByText('Choose at least one kind of workplace.')).toBeVisible();
      await expect(page.getByText('Choose whether you would move for a job.')).toBeVisible();

      // Fill location, workplace, relocation -> /start/musts
      await page.getByLabel('City or ZIP code').fill('Spokane, WA');
      await page.getByLabel('In person').check();
      await page.getByLabel('No', { exact: true }).check();
      await page.getByRole('button', { name: 'Continue' }).click();

      await expect(page).toHaveURL(/\/start\/musts$/);
      await assertNoHorizontalOverflow(page);

      // Failed save retains draft and permits explicit retry; double-tap causes one change
      const draftMusts = 'At least $19 an hour\nNo overnight shifts\nNo Sundays';
      await page.getByLabel('Your must-haves').fill(draftMusts);

      let mustsPutCount = 0;
      await page.route('**/api/profile/steps/musts', async (route) => {
        mustsPutCount += 1;
        if (mustsPutCount === 1) {
          await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({
              code: 'UNKNOWN_ERROR',
              message: 'Temporary outage while saving.',
            }),
          });
          return;
        }
        await route.continue();
      });

      await page.getByRole('button', { name: 'Finish setup' }).click();
      await expect(page.getByRole('alert')).toContainText('Your text is still here');
      await expect(page.getByLabel('Your must-haves')).toHaveValue(draftMusts);

      // Explicit retry with rapid double click -> single mutation lands on /profile
      const retryButton = page.getByRole('button', { name: 'Try again' });
      await retryButton.dblclick();
      await expect(page).toHaveURL(/\/profile$/);
      await expect(page.getByRole('status')).toContainText('Profile saved.');
      expect(mustsPutCount).toBe(2);

      // Verify Profile summary and that ordinary /api/profile read excludes PDF bytes
      await expect(page.getByTestId('profile-summary-name')).toHaveText('Renee');
      await expect(page.getByTestId('profile-summary-resume')).toContainText(
        'Renee-Calloway-Resume.pdf',
      );
      await expect(page.getByTestId('profile-summary-roles')).toHaveText(
        'Matched to your experience',
      );
      await expect(page.getByTestId('profile-summary-location')).toHaveText(
        'Spokane, WA · In person · Not moving',
      );
      await expect(page.getByTestId('profile-summary-musts')).toHaveText(
        'At least $19 an hour · No overnight shifts · No Sundays',
      );
      await assertNoHorizontalOverflow(page);

      const apiRes = await page.request.get('/api/profile', {
        headers: { 'x-tapjob-test-fixture': reneeFixture },
      });
      expect(apiRes.status()).toBe(200);
      const rawJson = await apiRes.text();
      expect(rawJson).not.toContain('%PDF-');
      const parsedProfile = profileResponseSchema.parse(JSON.parse(rawJson));
      expect(parsedProfile.profile.revision).toBe(5);

      // Edit a saved step from Profile, reload, and verify persistence
      await page.getByRole('link', { name: 'Edit Jobs' }).click();
      await expect(page).toHaveURL(/\/start\/roles\?mode=edit$/);
      await expect(page.getByText('Editing your profile')).toBeVisible();
      await page.getByLabel('Jobs you’d like').fill('Stock associate, warehouse');
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page).toHaveURL(/\/profile$/);
      await expect(page.getByTestId('profile-summary-roles')).toHaveText(
        'Stock associate, warehouse',
      );

      await page.reload();
      await expect(page.getByTestId('profile-summary-roles')).toHaveText(
        'Stock associate, warehouse',
      );

      // Remove résumé with inline confirmation from Profile edit flow
      await page.getByRole('link', { name: 'Edit Résumé' }).click();
      await expect(page).toHaveURL(/\/start\/resume\?mode=edit$/);
      await page.getByRole('button', { name: 'Remove résumé' }).click();
      await expect(page.getByText('Remove this résumé?')).toBeVisible();
      await page.getByRole('button', { name: 'Remove résumé' }).click();
      await expect(page).toHaveURL(/\/profile$/);
      await expect(page.getByTestId('profile-summary-resume')).toHaveText('Not added yet');

      // Check both themes render cleanly without console/page errors
      await page.emulateMedia({ colorScheme: 'dark' });
      const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      expect(darkBg).toBe('rgb(27, 21, 51)');

      const unexpectedConsoleErrors = consoleErrors.filter(
        (msg) => !msg.includes('status of 503'),
      );
      expect(unexpectedConsoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
  });

  test('completes work-history-without-résumé path and enforces cross-user isolation', async ({
    page,
  }, testInfo) => {
    const runId = `${testInfo.project.name.replace(/[^a-z0-9]/g, '')}-${randomBytes(4).toString('hex')}`;
    await page.setExtraHTTPHeaders({ 'x-tapjob-test-fixture': `alex:${runId}` });

      await page.goto('/start');
      await expect(page).toHaveURL(/\/start\/name$/);
      await expect(page.getByLabel('First name')).toHaveValue('');

      await page.getByLabel('First name').fill('Alex');
      await page.getByRole('button', { name: 'Continue' }).click();

      await expect(page).toHaveURL(/\/start\/resume$/);
      await page.getByRole('link', { name: 'No résumé? Tell us about your work instead' }).click();

      await expect(page).toHaveURL(/\/start\/experience$/);
      await expect(
        page.getByRole('heading', { level: 1, name: 'Tell us about your work' }),
      ).toBeVisible();
      await assertNoHorizontalOverflow(page);

      const workHistory =
        'Three years stocking shelves and receiving deliveries at a grocery store.';
      await page.getByLabel('What work have you done?').fill(workHistory);
      await page.getByRole('button', { name: 'Continue' }).click();

      await expect(page).toHaveURL(/\/start\/roles$/);
      await page.getByLabel('Jobs you’d like').fill('Warehouse associate');
      await page.getByRole('button', { name: 'Continue' }).click();

      await expect(page).toHaveURL(/\/start\/location$/);
      await page.getByLabel('City or ZIP code').fill('Spokane Valley, WA');
      await page.getByLabel('Part at home').check();
      await page.getByLabel('Maybe', { exact: true }).check();
      await page.getByRole('button', { name: 'Continue' }).click();

      await expect(page).toHaveURL(/\/start\/musts$/);
      await page.getByRole('button', { name: 'Skip for now' }).click();

      await expect(page).toHaveURL(/\/profile$/);
      await expect(page.getByTestId('profile-summary-name')).toHaveText('Alex');
      await expect(page.getByTestId('profile-summary-resume')).toHaveText('Not added yet');
      await expect(page.getByTestId('profile-summary-experience')).toHaveText(workHistory);
      await expect(page.getByTestId('profile-summary-roles')).toHaveText('Warehouse associate');
      await expect(page.getByTestId('profile-summary-location')).toHaveText(
        'Spokane Valley, WA · Part at home · Might move',
      );
      await expect(page.getByTestId('profile-summary-musts')).toHaveText('None');

      // Reopen in fresh context for a different participant -> never sees Alex's data
      const reneeRes = await page.request.get('/api/profile', {
        headers: { 'x-tapjob-test-fixture': `renee:${runId}` },
      });
      expect(reneeRes.status()).toBe(200);
      const reneeData = profileResponseSchema.parse(await reneeRes.json());
      expect(reneeData.profile.firstName).toBe('');
      expect(reneeData.profile.experienceSummary).toBe('');
  });

  test('never saves stale draft or obsolete skip on retry, blocks out-of-order completion, and surfaces 403 without retry', async ({
    page,
  }, testInfo) => {
    const runId = `${testInfo.project.name.replace(/[^a-z0-9]/g, '')}-${randomBytes(4).toString('hex')}`;
    const fixture = `renee:reg-${runId}`;
    await page.setExtraHTTPHeaders({ 'x-tapjob-test-fixture': fixture });

    // Direct/out-of-order jump to /start/musts must NOT mark setup complete
    await page.goto('/start/musts');
    await page.getByLabel('Your must-haves').fill('No Sundays');
    await page.getByRole('button', { name: 'Finish setup' }).click();
    await expect(page).toHaveURL(/\/start\/name$/);

    const midProfile = profileResponseSchema.parse(
      await (
        await page.request.get('/api/profile', {
          headers: { 'x-tapjob-test-fixture': fixture },
        })
      ).json(),
    ).profile;
    expect(midProfile.setupCompletedAt).toBeNull();
    expect(midProfile.currentStep).toBe('name');
    expect(midProfile.mustHaves).toEqual(['No Sundays']);

    // Complete name and skip resume to reach roles
    await page.getByLabel('First name').fill('Renee');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/start\/resume$/);
    await page.getByRole('button', { name: 'Skip for now' }).click();
    await expect(page).toHaveURL(/\/start\/roles$/);

    // 1. Fail Skip -> edit input -> obsolete skip retry disappears and typed value saves
    let rolesAttempts = 0;
    const rolesPayloads: NormalizedSaveProfileStepInput[] = [];
    await page.route('**/api/profile/steps/roles', async (route) => {
      rolesAttempts += 1;
      const body = saveProfileStepInputSchema.parse(route.request().postDataJSON());
      rolesPayloads.push(body);
      if (rolesAttempts === 1) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'UNKNOWN_ERROR', message: 'Temporary outage' }),
        });
        return;
      }
      await route.continue();
    });

    await page.getByRole('button', { name: 'Skip for now' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await page.getByLabel('Jobs you’d like').fill('Receiving clerk');
    // Editing clears the obsolete skip error banner
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/start\/location$/);
    expect(rolesPayloads).toHaveLength(2);
    const firstRoles = rolesPayloads[0];
    const secondRoles = rolesPayloads[1];
    expect(firstRoles?.step).toBe('roles');
    expect(secondRoles?.step).toBe('roles');
    if (firstRoles?.step === 'roles' && secondRoles?.step === 'roles') {
      expect(firstRoles.skipped).toBe(true);
      expect(secondRoles.desiredRoles).toBe('Receiving clerk');
      expect(secondRoles.skipped).toBe(false);
      expect(secondRoles.operationKey).not.toBe(firstRoles.operationKey);
    }

    // 2. On location: fail submit of draft A -> edit to draft B -> click Try again -> sends draft B with new opKey
    let locAttempts = 0;
    const locPayloads: NormalizedSaveProfileStepInput[] = [];
    await page.route('**/api/profile/steps/location', async (route) => {
      locAttempts += 1;
      const body = saveProfileStepInputSchema.parse(route.request().postDataJSON());
      locPayloads.push(body);
      if (locAttempts === 1 || locAttempts === 2) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'UNKNOWN_ERROR', message: 'Temporary outage' }),
        });
        return;
      }
      await route.continue();
    });

    await page.getByLabel('City or ZIP code').fill('Old City, WA');
    await page.getByLabel('In person').check();
    await page.getByLabel('No', { exact: true }).check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('alert')).toBeVisible();

    // Unchanged retry reuses exact same operationKey
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    const loc0 = locPayloads[0];
    const loc1 = locPayloads[1];
    expect(loc0?.step).toBe('location');
    expect(loc1?.step).toBe('location');
    if (loc0?.step === 'location' && loc1?.step === 'location') {
      expect(loc1.location).toBe('Old City, WA');
      expect(loc1.operationKey).toBe(loc0.operationKey);
    }

    // Edit draft to New City, WA -> click Try again -> sends New City, WA with brand-new operationKey!
    await page.getByLabel('City or ZIP code').fill('Spokane, WA');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page).toHaveURL(/\/profile$/);
    const loc2 = locPayloads[2];
    expect(loc2?.step).toBe('location');
    if (loc1?.step === 'location' && loc2?.step === 'location') {
      expect(loc2.location).toBe('Spokane, WA');
      expect(loc2.operationKey).not.toBe(loc1.operationKey);
    }
    await expect(page.getByTestId('profile-summary-location')).toHaveText(
      'Spokane, WA · In person · Not moving',
    );

    // 3. 403 FORBIDDEN on edit surfaces error accurately with NO retry button
    await page.getByRole('link', { name: 'Edit Name' }).click();
    await expect(page).toHaveURL(/\/start\/name\?mode=edit$/);
    await page.route('**/api/profile/steps/name', async (route) => {
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 'FORBIDDEN',
          message: 'CSRF token missing or invalid for this session.',
        }),
      });
    });
    await page.getByLabel('First name').fill('Renee Updated');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('alert')).toContainText(
      'CSRF token missing or invalid for this session.',
    );
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await expect(page.getByLabel('First name')).toHaveValue('Renee Updated');
  });
});
