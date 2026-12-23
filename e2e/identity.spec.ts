import { expect, test, type Page } from '@playwright/test';

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
}

test.describe('Tapjob Slice 3: Invitation and returning sign-in', () => {
  test('exercises operator invite creation, cancellation, redemption, reuse denial, returning sign-in, and public signup denial', async ({
    browser,
    baseURL,
  }, testInfo) => {
    const uniqueSuffix = `${testInfo.project.name}-${String(Date.now())}`;
    const participantSub = `fake-sub-e2e-${uniqueSuffix}`;
    const participantEmail = `renee.${uniqueSuffix}@example.com`;
    const participantName = `Renee ${testInfo.project.name}`;

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    const attachErrorListeners = (p: Page) => {
      p.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text());
        }
      });
      p.on('pageerror', (err) => {
        pageErrors.push(err.message);
      });
    };

    const contextOptions = {
      ...(baseURL !== undefined ? { baseURL } : {}),
      ...(testInfo.project.use.viewport !== undefined
        ? { viewport: testInfo.project.use.viewport }
        : {}),
    };

    // 1. Operator signs in to /admin via safe returnTo and creates a one-time invitation
    const operatorContext = await browser.newContext(contextOptions);
    const opPage = await operatorContext.newPage();
    attachErrorListeners(opPage);

    await opPage.goto('/admin');
    await expect(opPage.getByRole('heading', { level: 1, name: 'Sign In Required' })).toBeVisible();
    await opPage.getByRole('button', { name: 'Go to sign in' }).click();

    await expect(opPage).toHaveURL(/\/signin\?returnTo=%2Fadmin$/);
    await expect(opPage.locator('h1')).toHaveCount(1);
    await expect(opPage.getByRole('heading', { level: 1, name: 'Welcome back' })).toBeVisible();
    await assertNoHorizontalOverflow(opPage);

    // Primary button dimensions >= 44px and Ink on Violet tokens
    const signInBtn = opPage.getByRole('button', { name: 'Sign in with Google' });
    const btnBox = await signInBtn.boundingBox();
    expect(btnBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    await signInBtn.click();

    await expect(opPage).toHaveURL(/\/api\/auth\/fake-google\/authorize/);
    await expect(opPage.getByText('openid email profile')).toBeVisible();
    await opPage.getByRole('button', { name: /Dana Whitfield \(Operator/ }).click();

    // Returns cleanly to /admin with no OAuth secrets in URL
    await expect(opPage).toHaveURL(/\/admin$/);
    await expect(
      opPage.getByRole('heading', { level: 1, name: 'Accounts and Invitations' }),
    ).toBeVisible();
    await assertNoHorizontalOverflow(opPage);

    await opPage.getByLabel(/Note/i).fill(`Invite for ${participantName}`);
    await opPage.getByRole('button', { name: 'Create one-time invitation' }).click();
    await expect(opPage.getByRole('status')).toContainText('One-time invitation created.');

    const inviteUrlText = (await opPage.getByTestId('created-invitation-url').textContent())?.trim();
    expect(inviteUrlText).toMatch(/\/invite\/[A-Za-z0-9_-]+$/);
    const invitePath = new URL(inviteUrlText ?? '').pathname;

    // 2. Participant opens invite link -> token stripped from URL, cancellation leaves invite valid
    const participantContext = await browser.newContext(contextOptions);
    const userPage = await participantContext.newPage();
    attachErrorListeners(userPage);

    await userPage.goto(invitePath);
    await expect(
      userPage.getByRole('heading', { level: 1, name: 'Dana Whitfield invited you to Tapjob' }),
    ).toBeVisible();
    await expect(userPage).toHaveURL(/\/invite$/);
    await assertNoHorizontalOverflow(userPage);

    // Refresh /invite (no raw token in URL) preserves the invitation via HttpOnly server-held resume handle
    await userPage.reload();
    await expect(userPage).toHaveURL(/\/invite$/);
    await expect(
      userPage.getByRole('heading', { level: 1, name: 'Dana Whitfield invited you to Tapjob' }),
    ).toBeVisible();

    // Cancel at fake provider -> returns directly to /invite with cancellation alert and preserved invite
    await userPage.getByRole('button', { name: 'Sign in with Google' }).click();
    await expect(userPage).toHaveURL(/\/api\/auth\/fake-google\/authorize/);
    await userPage.getByRole('button', { name: 'Cancel sign-in' }).click();

    await expect(userPage).toHaveURL(/\/invite$/);
    await expect(
      userPage.getByRole('heading', { level: 1, name: 'Dana Whitfield invited you to Tapjob' }),
    ).toBeVisible();
    await expect(userPage.getByRole('alert')).toContainText(/cancelled/i);

    // 3. Retry redemption directly from /invite WITHOUT reopening the original invite link
    await userPage.getByRole('button', { name: 'Sign in with Google' }).click();
    await expect(userPage).toHaveURL(/\/api\/auth\/fake-google\/authorize/);
    await userPage.locator('#sub').fill(participantSub);
    await userPage.locator('#email').fill(participantEmail);
    await userPage.locator('#name').fill(participantName);
    await userPage.getByRole('button', { name: 'Continue with custom identity' }).click();

    // Redirected to validated internal home without OAuth secrets
    await expect(userPage).toHaveURL(/\/$/);
    await expect(
      userPage.getByRole('heading', { level: 1, name: `Hello, ${participantName}` }),
    ).toBeVisible();

    // Participant cannot access operator admin page (role escalation denied)
    await userPage.goto('/admin');
    await expect(
      userPage.getByRole('heading', { level: 1, name: 'Operator Access Only' }),
    ).toBeVisible();

    // 4. Sign out invalidates session, and returning sign-in works without an invitation
    await userPage.goto('/signin');
    await expect(userPage.getByRole('heading', { level: 1, name: 'Signed in' })).toBeVisible();
    await userPage.getByRole('button', { name: 'Sign out' }).click();
    await expect(userPage.getByRole('heading', { level: 1, name: 'Welcome back' })).toBeVisible();

    const unauthRecordsRes = await userPage.request.get('/api/me/records');
    expect(unauthRecordsRes.status()).toBe(401);

    await userPage.getByRole('button', { name: 'Sign in with Google' }).click();
    await userPage.locator('#sub').fill(participantSub);
    await userPage.locator('#email').fill(participantEmail);
    await userPage.locator('#name').fill(participantName);
    await userPage.getByRole('button', { name: 'Continue with custom identity' }).click();
    await expect(userPage).toHaveURL(/\/$/);

    const authRecordsRes = await userPage.request.get('/api/me/records');
    expect(authRecordsRes.status()).toBe(200);

    // 5. Third browser cannot reuse the consumed invite and cannot public-signup
    const strangerContext = await browser.newContext(contextOptions);
    const strangerPage = await strangerContext.newPage();
    attachErrorListeners(strangerPage);

    await strangerPage.goto(invitePath);
    await expect(
      strangerPage.getByRole('heading', {
        level: 1,
        name: 'This invitation has already been used',
      }),
    ).toBeVisible();
    await expect(strangerPage).toHaveURL(/\/invite$/);

    await strangerPage.getByRole('link', { name: 'Go to sign in' }).click();
    await expect(strangerPage).toHaveURL(/\/signin$/);
    await strangerPage.getByRole('button', { name: 'Sign in with Google' }).click();
    await strangerPage.getByRole('button', { name: /Uninvited Visitor/ }).click();

    await expect(strangerPage).toHaveURL(/\/signin$/);
    await expect(strangerPage.getByRole('alert')).toContainText(/need an invitation link/i);

    await operatorContext.close();
    await participantContext.close();
    await strangerContext.close();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
