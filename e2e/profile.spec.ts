import { randomBytes } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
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

/**
 * Signs in a synthetic invited participant through the real Slice 3 identity flow
 * (operator creates one-time invitation -> participant redeems via fake Google OIDC),
 * returning an authenticated browser context with a real HttpOnly session cookie.
 */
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

test.describe('Editable profile wizard and original PDF (real WebSessionGuard + CSRF)', () => {
  test('enforces auth/CSRF, completes résumé path, resumes mid-setup, preserves draft on failure, edits from Profile, and clears cache on sign-out', async ({
    browser,
    baseURL,
  }, testInfo) => {
    const viewport = testInfo.project.use.viewport ?? { width: 1280, height: 800 };
    const suffix = `${testInfo.project.name.replace(/[^a-z0-9]/g, '')}-${randomBytes(4).toString('hex')}`;

    // 1. Unauthenticated /profile and /start/location fail closed and preserve canonical returnTo
    const anonCtx = await browser.newContext({
      ...(baseURL !== undefined ? { baseURL } : {}),
      viewport,
    });
    try {
      const anonPage = await anonCtx.newPage();
      const anonApi = await anonPage.request.get('/api/profile');
      expect(anonApi.status()).toBe(401);
      await anonPage.goto('/profile');
      await expect(
        anonPage.getByRole('heading', { level: 1, name: 'Sign In Required' }),
      ).toBeVisible();

      await anonPage.goto('/start/location');
      await expect(
        anonPage.getByRole('heading', { level: 1, name: 'Sign In Required' }),
      ).toBeVisible();
      await anonPage.getByRole('button', { name: 'Go to sign in' }).click();
      await expect(anonPage).toHaveURL(/\/signin\?returnTo=%2Fstart%2Flocation$/);
    } finally {
      await anonCtx.close();
    }

    // 2. Sign in Renee through real invitation redemption
    const { context, page } = await createSignedInParticipantContext(browser, {
      baseURL,
      viewport,
      googleSub: `fake-sub-renee-e2e-${suffix}`,
      email: `renee.${suffix}@example.com`,
      displayName: 'Renee Calloway',
    });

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

    try {
      // Missing CSRF header on a real signed-in session must be rejected with 403
      const missingCsrfRes = await page.request.put('/api/profile/steps/name', {
        headers: {
          Origin: baseURL ?? 'http://127.0.0.1:4173',
          'Content-Type': 'application/json',
        },
        data: { step: 'name', firstName: 'Blocked', operationKey: 'op_e2e_nocsrf' },
      });
      expect(missingCsrfRes.status()).toBe(403);

      // Step 1: /start redirects to /start/name in focused wizard chrome (outside main tab bar)
      await page.goto('/start');
      await expect(page).toHaveURL(/\/start\/name$/);
      await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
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

      // Verify Profile renders inside AppShell with active nav + Account controls (non-operator)
      const mainNav = page.getByRole('navigation', { name: 'Main' });
      await expect(mainNav).toBeVisible();
      await expect(mainNav.getByRole('link', { name: 'Profile' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      await expect(page.getByRole('link', { name: 'Service Status' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Accounts and Invitations' })).toHaveCount(0);

      // Verify Profile summary and that ordinary /api/profile excludes PDF bytes & sends no-store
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

      const apiRes = await page.request.get('/api/profile');
      expect(apiRes.status()).toBe(200);
      expect(apiRes.headers()['cache-control']).toBe('no-store');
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

      // Verify Profile Appearance selector switches light and dark modes with zero overflow
      const lightOption = page.getByTestId('theme-option-light');
      const darkOption = page.getByTestId('theme-option-dark');
      await expect(lightOption).toHaveAttribute('aria-pressed', 'true');
      await expect(darkOption).toHaveAttribute('aria-pressed', 'false');
      await darkOption.click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await expect(darkOption).toHaveAttribute('aria-pressed', 'true');
      expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
        'rgb(27, 21, 51)',
      );
      await assertNoHorizontalOverflow(page);
      await lightOption.click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
        'rgb(246, 243, 255)',
      );

      // Sign out directly from Profile -> clears cached profile state and blocks /profile & /api/profile
      await page.getByRole('button', { name: 'Sign out' }).click();
      await expect(page).toHaveURL(/\/signin$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Welcome back' })).toBeVisible();
      // Check dark theme toggle on sign-in screen renders cleanly without unexpected console/page errors
      await page.getByTestId('theme-toggle').click();
      const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      expect(darkBg).toBe('rgb(27, 21, 51)');
      await page.getByTestId('theme-toggle').click();

      const postSignOutApi = await page.request.get('/api/profile');
      expect(postSignOutApi.status()).toBe(401);
      await page.goto('/profile');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Sign In Required' }),
      ).toBeVisible();

      const unexpectedConsoleErrors = consoleErrors.filter(
        (msg) => !msg.includes('status of 503'),
      );
      expect(unexpectedConsoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('completes work-history-without-résumé path and enforces second-owner isolation', async ({
    browser,
    baseURL,
  }, testInfo) => {
    const viewport = testInfo.project.use.viewport ?? { width: 1280, height: 800 };
    const suffix = `${testInfo.project.name.replace(/[^a-z0-9]/g, '')}-${randomBytes(4).toString('hex')}`;

    const alex = await createSignedInParticipantContext(browser, {
      baseURL,
      viewport,
      googleSub: `fake-sub-alex-e2e-${suffix}`,
      email: `alex.${suffix}@example.com`,
      displayName: 'Alex Mercer',
    });

    const secondOwner = await createSignedInParticipantContext(browser, {
      baseURL,
      viewport,
      googleSub: `fake-sub-jordan-e2e-${suffix}`,
      email: `jordan.${suffix}@example.com`,
      displayName: 'Jordan Lee',
    });

    try {
      const { page } = alex;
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

      // Second signed-in participant sees clean empty state, never Alex's profile
      const otherRes = await secondOwner.page.request.get('/api/profile');
      expect(otherRes.status()).toBe(200);
      const otherData = profileResponseSchema.parse(await otherRes.json());
      expect(otherData.profile.firstName).toBe('');
      expect(otherData.profile.experienceSummary).toBe('');
    } finally {
      await alex.context.close();
      await secondOwner.context.close();
    }
  });

  test('never saves stale draft or obsolete skip on retry, blocks out-of-order completion, and surfaces 403 without retry', async ({
    browser,
    baseURL,
  }, testInfo) => {
    const viewport = testInfo.project.use.viewport ?? { width: 1280, height: 800 };
    const suffix = `${testInfo.project.name.replace(/[^a-z0-9]/g, '')}-${randomBytes(4).toString('hex')}`;

    const { context, page } = await createSignedInParticipantContext(browser, {
      baseURL,
      viewport,
      googleSub: `fake-sub-reg-e2e-${suffix}`,
      email: `reg.${suffix}@example.com`,
      displayName: 'Renee Regression',
    });

    try {
      // Direct/out-of-order jump to /start/musts must NOT mark setup complete
      await page.goto('/start/musts');
      await page.getByLabel('Your must-haves').fill('No Sundays');
      await page.getByRole('button', { name: 'Finish setup' }).click();
      await expect(page).toHaveURL(/\/start\/name$/);

      const midProfile = profileResponseSchema.parse(
        await (await page.request.get('/api/profile')).json(),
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

      // 2. On location: fail submit of draft A -> unchanged retry reuses opKey -> edit to draft B -> Try again uses new opKey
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

      // 3. Rotated CSRF 403 refreshes token in background without dropping draft or auto-writing
      await page.getByRole('link', { name: 'Edit Name' }).click();
      await expect(page).toHaveURL(/\/start\/name\?mode=edit$/);

      const observedCsrfTokens: (string | undefined)[] = [];
      await page.route('**/api/profile/steps/name', async (route) => {
        observedCsrfTokens.push(route.request().headers()['x-tapjob-csrf']);
        if (observedCsrfTokens.length === 1) {
          await route.fulfill({
            status: 403,
            contentType: 'application/json',
            body: JSON.stringify({
              statusCode: 403,
              message: 'Invalid or missing CSRF token.',
              error: 'Forbidden',
            }),
          });
          return;
        }
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 403,
            message: 'Cross-site requests are not allowed.',
            error: 'Forbidden',
          }),
        });
      });

      await page.route('**/api/auth/session', async (route) => {
        const res = await route.fetch();
        const json = (await res.json()) as Record<string, unknown>;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            ...json,
            csrfToken: 'rotated_profile_csrf_e2e_token_999',
          }),
        });
      });

      await page.getByLabel('First name').fill('Renee Rotated');
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page.getByRole('alert')).toContainText('Your security token was refreshed.');
      await expect(page.getByLabel('First name')).toHaveValue('Renee Rotated');
      // Must NOT auto-write after background CSRF refresh
      expect(observedCsrfTokens).toHaveLength(1);

      // Explicit retry sends the rotated CSRF token; persistent non-CSRF 403 shows NO retry button
      await page.getByRole('button', { name: 'Try again' }).click();
      expect(observedCsrfTokens).toHaveLength(2);
      expect(observedCsrfTokens[1]).toBe('rotated_profile_csrf_e2e_token_999');
      await expect(page.getByRole('alert')).toContainText('Cross-site requests are not allowed.');
      await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
      await expect(page.getByLabel('First name')).toHaveValue('Renee Rotated');

      await page.unroute('**/api/auth/session');
      await page.unroute('**/api/profile/steps/name');

      // 4. Revoked/expired session 401 on /api/profile clears cached profile and preserves returnTo
      await page.goto('/profile');
      await expect(page.getByTestId('profile-summary-name')).toHaveText('Renee');

      await page.route('**/api/profile', async (route) => {
        await route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({
            statusCode: 401,
            message: 'Your session is no longer valid.',
          }),
        });
      });

      await page.goto('/applications?group=all');
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Profile' }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Sign In Required' })).toBeVisible();
      await expect(page.getByTestId('profile-summary-name')).toHaveCount(0);
      await page.getByRole('button', { name: 'Go to sign in' }).click();
      await expect(page).toHaveURL(/\/signin\?returnTo=%2Fprofile$/);
      await page.unroute('**/api/profile');
    } finally {
      await context.close();
    }
  });

  test('locks editing without layout shift during delayed skip/save and binds expectedRevision to draft snapshot across background refresh conflicts', async ({
    browser,
    baseURL,
  }, testInfo) => {
    const viewport = testInfo.project.use.viewport ?? { width: 1280, height: 800 };
    const suffix = `${testInfo.project.name.replace(/[^a-z0-9]/g, '')}-${randomBytes(4).toString('hex')}`;

    const { context, page } = await createSignedInParticipantContext(browser, {
      baseURL,
      viewport,
      googleSub: `fake-sub-conflict-e2e-${suffix}`,
      email: `conflict.${suffix}@example.com`,
      displayName: 'Sam Rivera',
    });

    try {
      // Seed steps 1 and 2 so we land cleanly on /start/roles
      await page.goto('/start/name');
      await page.getByLabel('First name').fill('Sam');
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page).toHaveURL(/\/start\/resume$/);
      await page.getByRole('button', { name: 'Skip for now' }).click();
      await expect(page).toHaveURL(/\/start\/roles$/);

      // Case 1: Delayed skip pending -> input locks without dimension change -> attempted typing blocked -> failure -> edit invalidates obsolete skip
      const rolesInput = page.getByLabel('Jobs you’d like');
      const rolesBoxBefore = await rolesInput.boundingBox();
      expect(rolesBoxBefore).not.toBeNull();

      let releaseSkipRequest!: () => void;
      const skipInFlight = new Promise<void>((resolve) => {
        releaseSkipRequest = resolve;
      });
      let skipInterceptSeen!: () => void;
      const skipStarted = new Promise<void>((resolve) => {
        skipInterceptSeen = resolve;
      });
      const rolesPayloads: NormalizedSaveProfileStepInput[] = [];

      await page.route('**/api/profile/steps/roles', async (route) => {
        const body = saveProfileStepInputSchema.parse(route.request().postDataJSON());
        rolesPayloads.push(body);
        if (rolesPayloads.length === 1) {
          skipInterceptSeen();
          await skipInFlight;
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
      await skipStarted;

      // Input and actions are locked while skip is pending, with zero layout shift
      await expect(rolesInput).toBeDisabled();
      const rolesBoxPending = await rolesInput.boundingBox();
      expect(Math.abs((rolesBoxPending?.width ?? 0) - (rolesBoxBefore?.width ?? 0))).toBeLessThanOrEqual(1);
      expect(Math.abs((rolesBoxPending?.height ?? 0) - (rolesBoxBefore?.height ?? 0))).toBeLessThanOrEqual(1);

      // Attempted typing while locked must not alter the input or get lost silently
      await page.keyboard.type('Should not type while pending');
      await expect(rolesInput).toHaveValue('');

      // Release delayed skip failure -> input unlocks cleanly
      releaseSkipRequest();
      await expect(page.getByRole('alert')).toBeVisible();
      await expect(rolesInput).toBeEnabled();

      // Typing after failure invalidates obsolete skip retry and saves typed text
      await rolesInput.fill('Warehouse, stock associate');
      await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page).toHaveURL(/\/start\/location$/);
      expect(rolesPayloads).toHaveLength(2);
      const secondRolesPayload = rolesPayloads[1];
      expect(secondRolesPayload?.step).toBe('roles');
      if (secondRolesPayload?.step === 'roles') {
        expect(secondRolesPayload.skipped).toBe(false);
        expect(secondRolesPayload.desiredRoles).toBe('Warehouse, stock associate');
      }
      await page.unroute('**/api/profile/steps/roles');

      // Finish setup on location + musts
      await page.getByLabel('City or ZIP code').fill('Spokane, WA');
      await page.getByLabel('In person').check();
      await page.getByLabel('No', { exact: true }).check();
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page).toHaveURL(/\/start\/musts$/);
      await page.getByRole('button', { name: 'Skip for now' }).click();
      await expect(page).toHaveURL(/\/profile$/);
      await expect(page.getByTestId('profile-summary-location')).toHaveText(
        'Spokane, WA · In person · Not moving',
      );

      // Case 2: Delayed normal save pending -> input & primary button lock without dimension shift -> succeeds cleanly
      await page.getByRole('link', { name: 'Edit Name' }).click();
      await expect(page).toHaveURL(/\/start\/name\?mode=edit$/);

      const nameInput = page.getByLabel('First name');
      const saveBtn = page.locator('button[type="submit"]');
      const nameBoxBefore = await nameInput.boundingBox();
      const btnBoxBefore = await saveBtn.boundingBox();
      expect(nameBoxBefore).not.toBeNull();
      expect(btnBoxBefore).not.toBeNull();

      let releaseNameSave!: () => void;
      const nameSaveBarrier = new Promise<void>((resolve) => {
        releaseNameSave = resolve;
      });
      let nameSaveIntercepted!: () => void;
      const nameSaveStarted = new Promise<void>((resolve) => {
        nameSaveIntercepted = resolve;
      });

      await page.route('**/api/profile/steps/name', async (route) => {
        nameSaveIntercepted();
        await nameSaveBarrier;
        await route.continue();
      });

      await nameInput.fill('Sammy');
      await saveBtn.click();
      await nameSaveStarted;

      await expect(nameInput).toBeDisabled();
      const nameBoxPending = await nameInput.boundingBox();
      const btnBoxPending = await saveBtn.boundingBox();
      expect(Math.abs((nameBoxPending?.width ?? 0) - (nameBoxBefore?.width ?? 0))).toBeLessThanOrEqual(1);
      expect(Math.abs((nameBoxPending?.height ?? 0) - (nameBoxBefore?.height ?? 0))).toBeLessThanOrEqual(1);
      expect(Math.abs((btnBoxPending?.width ?? 0) - (btnBoxBefore?.width ?? 0))).toBeLessThanOrEqual(1);
      expect(Math.abs((btnBoxPending?.height ?? 0) - (btnBoxBefore?.height ?? 0))).toBeLessThanOrEqual(1);

      await page.keyboard.type('IGNORED');
      await expect(nameInput).toHaveValue('Sammy');

      releaseNameSave();
      await expect(page).toHaveURL(/\/profile$/);
      await expect(page.getByTestId('profile-summary-name')).toHaveText('Sammy');
      await page.unroute('**/api/profile/steps/name');

      // Case 3: Cached old profile -> open Edit Where -> other device changes workplace/relocation ->
      // background refresh delivers newer revision -> editing city alone sends bound old draftBaseRevision
      // -> 409 STALE_REVISION preserves city draft and does NOT clobber newer workplace/relocation ->
      // explicit Reload latest profile reconciles -> saving city preserves other device changes.
      const beforeSnapshot = profileResponseSchema.parse(
        await (await page.request.get('/api/profile')).json(),
      );
      const cachedRevision = beforeSnapshot.profile.revision;
      const sessionJson = (await (await page.request.get('/api/auth/session')).json()) as {
        readonly csrfToken: string;
      };

      // Hold the edit-mount background GET /api/profile until another device updates the server
      let releaseBgGet!: () => void;
      const bgGetBarrier = new Promise<void>((resolve) => {
        releaseBgGet = resolve;
      });
      let bgGetIntercepted!: () => void;
      const bgGetStarted = new Promise<void>((resolve) => {
        bgGetIntercepted = resolve;
      });
      let bgGetDone!: () => void;
      const bgGetCompleted = new Promise<void>((resolve) => {
        bgGetDone = resolve;
      });
      let bgGetCount = 0;

      await page.route('**/api/profile', async (route) => {
        if (route.request().method() === 'GET' && bgGetCount === 0) {
          bgGetCount += 1;
          bgGetIntercepted();
          await bgGetBarrier;
          const response = await route.fetch();
          await route.fulfill({ response });
          bgGetDone();
          return;
        }
        await route.continue();
      });

      await page.getByRole('link', { name: 'Edit Where' }).click();
      await expect(page).toHaveURL(/\/start\/location\?mode=edit$/);
      await bgGetStarted;

      // Draft initialized from cached revision (Spokane, WA / In person / No)
      await expect(page.getByLabel('City or ZIP code')).toHaveValue('Spokane, WA');
      await expect(page.getByLabel('In person')).toBeChecked();
      await expect(page.getByLabel('No', { exact: true })).toBeChecked();

      // Other device updates workplaceModes -> ['remote'] and relocation -> 'yes'
      const otherDeviceRes = await page.request.put('/api/profile/steps/location', {
        headers: {
          Origin: baseURL ?? 'http://127.0.0.1:4173',
          'x-tapjob-csrf': sessionJson.csrfToken,
          'Content-Type': 'application/json',
        },
        data: {
          step: 'location',
          location: 'Spokane, WA',
          workplaceModes: ['remote'],
          relocation: 'yes',
          expectedRevision: cachedRevision,
          operationKey: `op_other_device_${suffix}`,
          mode: 'edit',
        },
      });
      expect(otherDeviceRes.status()).toBe(200);

      // Release background refresh so the client store now holds rev cachedRevision + 1
      releaseBgGet();
      await bgGetCompleted;
      await page.unroute('**/api/profile');

      // Capture PUT payloads to verify bound expectedRevision
      const conflictPutPayloads: NormalizedSaveProfileStepInput[] = [];
      await page.route('**/api/profile/steps/location', async (route) => {
        conflictPutPayloads.push(saveProfileStepInputSchema.parse(route.request().postDataJSON()));
        await route.continue();
      });

      // Change ONLY city and click Save -> must send cachedRevision (NOT cachedRevision + 1!)
      await page.getByLabel('City or ZIP code').fill('Seattle, WA');
      await page.getByRole('button', { name: 'Save' }).click();

      // Must fail with 409 conflict, preserve Seattle draft, and offer Reload latest profile
      await expect(page.getByRole('alert')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Reload latest profile' })).toBeVisible();
      await expect(page.getByLabel('City or ZIP code')).toHaveValue('Seattle, WA');
      expect(conflictPutPayloads).toHaveLength(1);
      expect(conflictPutPayloads[0]?.expectedRevision).toBe(cachedRevision);

      // Verify server still holds the other device's Remote + Yes (not clobbered!)
      const midServerSnapshot = profileResponseSchema.parse(
        await (await page.request.get('/api/profile')).json(),
      );
      expect(midServerSnapshot.profile.revision).toBe(cachedRevision + 1);
      expect(midServerSnapshot.profile.workplaceModes).toEqual(['remote']);
      expect(midServerSnapshot.profile.relocation).toBe('yes');

      // Explicit Reload latest profile reconciles form fields and base revision to rev + 1
      await page.getByRole('button', { name: 'Reload latest profile' }).click();
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(page.getByLabel('Work from home')).toBeChecked();
      await expect(page.getByLabel('In person')).not.toBeChecked();
      await expect(page.getByLabel('Yes', { exact: true })).toBeChecked();

      // Re-apply city edit on top of reconciled snapshot and save -> succeeds without clobbering
      await page.getByLabel('City or ZIP code').fill('Seattle, WA');
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(page).toHaveURL(/\/profile$/);
      expect(conflictPutPayloads).toHaveLength(2);
      expect(conflictPutPayloads[1]?.expectedRevision).toBe(cachedRevision + 1);
      await expect(page.getByTestId('profile-summary-location')).toHaveText(
        'Seattle, WA · Work from home · Would move',
      );
      await page.unroute('**/api/profile/steps/location');
    } finally {
      await context.close();
    }
  });
});
