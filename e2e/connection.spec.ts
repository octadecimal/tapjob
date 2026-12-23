import { createHash, randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
}

function createPkcePair(): { readonly verifier: string; readonly challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return { verifier, challenge };
}

test.describe('Tapjob Slice 6: Private ChatGPT connection', () => {
  test('exercises manual config, secret-free prompt, skip, signed-out consent resume through sign-in, deny/allow, MCP readback, and revocation', async ({
    browser,
    baseURL,
  }, testInfo) => {
    if (baseURL === undefined) {
      throw new Error('Playwright baseURL is required');
    }

    const uniqueSuffix = `${testInfo.project.name}-${String(Date.now())}`;
    const participantSub = `fake-sub-mcp-${uniqueSuffix}`;
    const participantEmail = `renee.mcp.${uniqueSuffix}@example.com`;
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
      baseURL,
      ...(testInfo.project.use.viewport !== undefined
        ? { viewport: testInfo.project.use.viewport }
        : {}),
    };

    // 1. Operator signs in and creates a one-time invitation for the participant
    const operatorContext = await browser.newContext(contextOptions);
    const opPage = await operatorContext.newPage();
    attachErrorListeners(opPage);

    await opPage.goto('/admin');
    await opPage.getByRole('button', { name: 'Go to sign in' }).click();
    await opPage.getByRole('button', { name: 'Sign in with Google' }).click();
    await opPage.getByRole('button', { name: /Dana Whitfield \(Operator/ }).click();
    await expect(
      opPage.getByRole('heading', { level: 1, name: 'Accounts and Invitations' }),
    ).toBeVisible();

    await opPage.getByLabel(/Note/i).fill(`MCP invite ${participantName}`);
    await opPage.getByRole('button', { name: 'Create one-time invitation' }).click();
    const inviteUrlText = (await opPage.getByTestId('created-invitation-url').textContent())?.trim();
    const invitePath = new URL(inviteUrlText ?? '').pathname;
    await operatorContext.close();

    // 2. Participant redeems invite -> lands on Dashboard #8 Home -> visits /connect
    const participantContext = await browser.newContext(contextOptions);
    const page = await participantContext.newPage();
    attachErrorListeners(page);

    await page.goto(invitePath);
    await page.getByRole('button', { name: 'Sign in with Google' }).click();
    await page.locator('#sub').fill(participantSub);
    await page.locator('#email').fill(participantEmail);
    await page.locator('#name').fill(participantName);
    await page.getByRole('button', { name: 'Continue with custom identity' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1, name: /Hello,/i })).toBeVisible();

    // Verify well-known metadata and /mcp survive Dashboard #8 SPA fallback
    const wellKnownRes = await page.request.get('/.well-known/oauth-protected-resource/mcp');
    expect(wellKnownRes.status()).toBe(200);
    const wellKnownJson = (await wellKnownRes.json()) as { resource: string };
    expect(wellKnownJson.resource).toBe(`${baseURL}/mcp`);

    const unauthMcpRes = await page.request.get('/mcp');
    expect(unauthMcpRes.status()).toBe(401);

    await page.goto('/connect');
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1, name: 'Connect ChatGPT' })).toBeVisible();
    await assertNoHorizontalOverflow(page);

    // Primary button >= 44px touch target
    const checkBtn = page.getByRole('button', { name: 'Check connection' });
    const btnBox = await checkBtn.boundingBox();
    expect(btnBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    // Truthful manual config: server URL, pre-registered no-secret client ID, honest external note, secret-free prompt
    await expect(page.getByTestId('mcp-endpoint-url')).toHaveText(`${baseURL}/mcp`);
    await expect(page.getByTestId('mcp-client-id')).toHaveText('tapjob-chatgpt-private');
    await expect(page.getByTestId('external-compatibility-note')).toContainText(
      /remain unverified until/i,
    );
    const promptText = (await page.getByTestId('copyable-connect-prompt').textContent()) ?? '';
    expect(promptText).not.toMatch(/SAMPLE-|secret|token|bearer/i);

    // Laptop fallback help is available
    await page.getByText('Need help on your phone? Use a laptop').click();
    await expect(page.getByText(/easier to add the connection on a laptop/i)).toBeVisible();

    // Status is truthfully "Not connected yet"
    await expect(page.getByTestId('connection-status-panel')).toContainText('Not connected yet');

    // 3. Skip flow saves skipped status and does NOT mark connected
    await page.getByRole('button', { name: 'I’ll do this later' }).click();
    await expect(page).toHaveURL(/\/connect\/done$/);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.getByText('Not connected yet')).toBeVisible();
    await assertNoHorizontalOverflow(page);

    // 4. Signed-out OAuth consent resume through Dashboard #8 RootLayout + /signin!
    const syntheticRedirectUri = 'http://127.0.0.1:48888/oauth/callback';
    const signedOutContext = await browser.newContext(contextOptions);
    const signedOutPage = await signedOutContext.newPage();
    attachErrorListeners(signedOutPage);

    let signedOutRedirectUrl = '';
    await signedOutPage.route('http://127.0.0.1:48888/**', async (route) => {
      signedOutRedirectUrl = route.request().url();
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><html><body><h1>Signed-Out Resume Callback</h1></body></html>',
      });
    });

    const signedOutPkce = createPkcePair();
    const signedOutAuthParams = new URLSearchParams({
      response_type: 'code',
      client_id: 'tapjob-local-synthetic',
      redirect_uri: syntheticRedirectUri,
      code_challenge: signedOutPkce.challenge,
      code_challenge_method: 'S256',
      scope: 'tapjob:guidance:read tapjob:account:read',
      state: 'e2e-signed-out-resume-state',
      resource: `${baseURL}/mcp`,
    });
    await signedOutPage.goto(`/oauth/authorize?${signedOutAuthParams.toString()}`);

    // Unauthenticated user reaches /connect/consent?resume=<opaqueId> -> RequireAuth -> /signin?returnTo=...
    await expect(signedOutPage).toHaveURL(/\/connect\/consent\?resume=[A-Za-z0-9_-]+$/);
    expect(signedOutPage.url()).not.toContain('e2e-signed-out-resume-state');
    await expect(
      signedOutPage.getByRole('heading', { level: 1, name: 'Sign In Required' }),
    ).toBeVisible();
    await signedOutPage.getByRole('button', { name: 'Go to sign in' }).click();

    // Dashboard #8 RootLayout useSanitizeLocationSecrets MUST preserve /connect/consent?resume=...
    await expect(signedOutPage).toHaveURL(/\/signin\?returnTo=%2Fconnect%2Fconsent%3Fresume%3D/);
    await signedOutPage.getByRole('button', { name: 'Sign in with Google' }).click();
    await signedOutPage.locator('#sub').fill(participantSub);
    await signedOutPage.locator('#email').fill(participantEmail);
    await signedOutPage.locator('#name').fill(participantName);
    await signedOutPage.getByRole('button', { name: 'Continue with custom identity' }).click();

    // Returns directly to /connect/consent?resume=<opaqueId> with validated destination visible!
    await expect(signedOutPage).toHaveURL(/\/connect\/consent\?resume=[A-Za-z0-9_-]+$/);
    await expect(
      signedOutPage.getByRole('heading', {
        level: 1,
        name: /Allow Local Synthetic MCP Client to connect/,
      }),
    ).toBeVisible();
    await expect(signedOutPage.getByTestId('consent-validated-destination')).toContainText(
      syntheticRedirectUri,
    );
    await assertNoHorizontalOverflow(signedOutPage);

    // Deny first via signed-out resumed flow
    await signedOutPage.getByRole('button', { name: 'Deny' }).click();
    await expect(
      signedOutPage.getByRole('heading', { name: 'Signed-Out Resume Callback' }),
    ).toBeVisible();
    const denyParsed = new URL(signedOutRedirectUrl);
    expect(denyParsed.searchParams.get('error')).toBe('access_denied');
    expect(denyParsed.searchParams.get('state')).toBe('e2e-signed-out-resume-state');
    await signedOutContext.close();

    // 5. Allow consent -> exchange code -> verify Waiting for readback BEFORE readback -> MCP readback -> Connected!
    let interceptedRedirectUrl = '';
    await page.route('http://127.0.0.1:48888/**', async (route) => {
      interceptedRedirectUrl = route.request().url();
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><html><body><h1>Synthetic Callback Received</h1></body></html>',
      });
    });

    const allowPkce = createPkcePair();
    const allowAuthParams = new URLSearchParams({
      response_type: 'code',
      client_id: 'tapjob-local-synthetic',
      redirect_uri: syntheticRedirectUri,
      code_challenge: allowPkce.challenge,
      code_challenge_method: 'S256',
      scope: 'tapjob:guidance:read tapjob:account:read',
      state: 'e2e-allow-state',
      resource: `${baseURL}/mcp`,
    });
    await page.goto(`/oauth/authorize?${allowAuthParams.toString()}`);
    await expect(page).toHaveURL(/\/connect\/consent\?resume=[A-Za-z0-9_-]+$/);
    await expect(page.getByTestId('consent-validated-destination')).toContainText(
      syntheticRedirectUri,
    );
    await page.getByRole('button', { name: 'Allow access' }).click();
    await expect(page.getByRole('heading', { name: 'Synthetic Callback Received' })).toBeVisible();

    const allowParsed = new URL(interceptedRedirectUrl);
    expect(allowParsed.searchParams.get('state')).toBe('e2e-allow-state');
    const authCode = allowParsed.searchParams.get('code') ?? '';
    expect(authCode.length).toBeGreaterThan(20);

    // Exchange code via /oauth/token with PKCE verifier
    const tokenRes = await page.request.post('/oauth/token', {
      form: {
        grant_type: 'authorization_code',
        client_id: 'tapjob-local-synthetic',
        code: authCode,
        redirect_uri: syntheticRedirectUri,
        code_verifier: allowPkce.verifier,
        resource: `${baseURL}/mcp`,
      },
    });
    expect(tokenRes.status()).toBe(200);
    const tokenJson = (await tokenRes.json()) as { access_token: string };
    expect(tokenJson.access_token.length).toBeGreaterThan(20);

    // Before authenticated MCP readback, /connect MUST say "Waiting for readback", NOT "Connected"
    await page.goto('/connect');
    await expect(page.getByTestId('connection-status-panel')).toContainText(
      'Waiting for readback',
    );

    // Stateless MCP rejects GET with 405 + Allow: POST
    const mcpGetRes = await page.request.get('/mcp', {
      headers: { authorization: `Bearer ${tokenJson.access_token}` },
    });
    expect(mcpGetRes.status()).toBe(405);
    expect(mcpGetRes.headers().allow).toBe('POST');

    // Perform authenticated MCP readback against /mcp
    const mcpCallRes = await page.request.post('/mcp', {
      headers: {
        authorization: `Bearer ${tokenJson.access_token}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'tapjob_get_guidance',
          arguments: {},
        },
      },
    });
    expect(mcpCallRes.status()).toBe(200);
    const mcpBody = await mcpCallRes.text();
    expect(mcpBody).toContain('mcp_grant');

    // Click "Check connection" -> NOW shows Connected!
    await page.getByRole('button', { name: 'Check connection' }).click();
    await expect(page.getByTestId('connection-status-panel')).toContainText('Connected');

    // Summary screen confirms Connected
    await page.getByRole('link', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/connect\/done$/);
    await expect(page.getByText('Connected', { exact: true })).toBeVisible();

    // 6. Disconnect (revoke) from /connect with inline confirmation -> token immediately rejected
    await page.getByRole('link', { name: 'Manage ChatGPT connection' }).click();
    await expect(page).toHaveURL(/\/connect$/);
    await page.getByRole('button', { name: 'Disconnect' }).click();
    await page.getByRole('button', { name: 'Confirm disconnect' }).click();
    await expect(page.getByTestId('connection-status-panel')).toContainText(
      'Reconnection needed',
    );

    const revokedMcpRes = await page.request.post('/mcp', {
      headers: {
        authorization: `Bearer ${tokenJson.access_token}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      data: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      },
    });
    expect(revokedMcpRes.status()).toBe(401);

    await participantContext.close();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
