import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';

const REDIRECT_URI = 'http://127.0.0.1:48889/oauth/callback';

// This journey writes receipts, so it owns a disposable server and database.
let server: ChildProcess;
let dir: string;
let origin: string;

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tapjob-e2e-tracking-'));
  server = spawn(process.execPath, [resolve('apps/api/dist/main.js')], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: '0',
      TAPJOB_DB_PATH: join(dir, 'tracking.sqlite'),
      TAPJOB_WEB_DIST_DIR: resolve('apps/web/dist'),
      TAPJOB_STOP_FILE: join(dir, 'stop.signal'),
      TAPJOB_AUTH_PROVIDER: 'fake',
      TAPJOB_ALLOW_FAKE_AUTH: 'true',
      TAPJOB_OPERATOR_GOOGLE_SUB: 'fake-sub-operator-dana',
      TAPJOB_OPERATOR_EMAIL: 'dana.whitfield@example.com',
      TAPJOB_OPERATOR_NAME: 'Dana Whitfield',
      TAPJOB_SEED_OPERATOR_DEMO: 'populated',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  origin = await new Promise<string>((ready, fail) => {
    let output = '';
    server.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      const match = /listening on (http:\/\/\S+?)\/?\s/.exec(output);
      if (match?.[1] !== undefined) {
        ready(match[1].replace('[::1]', '127.0.0.1'));
      }
    });
    server.once('exit', (code) => {
      fail(new Error(`Tracking server exited early (${String(code)})`));
    });
  });
});

test.afterAll(async () => {
  if (server.exitCode === null) {
    const exited = once(server, 'exit');
    writeFileSync(join(dir, 'stop.signal'), 'stop');
    await exited;
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function callTool(
  request: APIRequestContext,
  accessToken: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<string> {
  const response = await request.post(`${origin}/mcp`, {
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
    },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  });
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    result: { isError?: boolean; content: { text: string }[] };
  };
  expect(body.result.isError ?? false).toBe(false);
  return body.result.content[0]?.text ?? '';
}

test('a receipt recorded through MCP appears once in the application timeline', async ({
  page,
}) => {
  await page.route('http://127.0.0.1:48889/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Synthetic callback</h1>' }),
  );
  await page.goto(`${origin}/signin`);
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await page.getByRole('button', { name: /Dana Whitfield \(Operator/ }).click();
  await expect(page).not.toHaveURL(/\/api\/auth\/|\/signin/);

  const verifier = randomBytes(32).toString('base64url');
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: 'tapjob-local-synthetic',
    redirect_uri: REDIRECT_URI,
    code_challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url'),
    code_challenge_method: 'S256',
    scope: 'tapjob:guidance:read tapjob:account:read tapjob:records:write',
    state: 'tracking-state',
    resource: `${origin}/mcp`,
  });
  await page.goto(`${origin}/oauth/authorize?${params.toString()}`);
  await page.getByRole('button', { name: 'Allow access' }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic callback' })).toBeVisible();
  const tokenResponse = await page.request.post(`${origin}/oauth/token`, {
    form: {
      grant_type: 'authorization_code',
      client_id: 'tapjob-local-synthetic',
      code: new URL(page.url()).searchParams.get('code') ?? '',
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
      resource: `${origin}/mcp`,
    },
  });
  const { access_token: accessToken } = (await tokenResponse.json()) as { access_token: string };

  await callTool(page.request, accessToken, 'tapjob_get_guidance');
  const state = JSON.parse(
    await callTool(page.request, accessToken, 'tapjob_get_account_state', { limit: 50 }),
  ) as { records: { id: string; employer: string }[] };
  const reference = state.records.find((record) => record.employer === 'Halden Home Goods')?.id;
  expect(reference).toBeDefined();

  const update = {
    applicationReference: reference,
    receiptKind: 'interview_invitation',
    eventTime: new Date(Date.now() - 3_600_000).toISOString(),
  };
  expect(await callTool(page.request, accessToken, 'tapjob_record_receipt', update)).toContain(
    '"outcome":"recorded"',
  );
  expect(await callTool(page.request, accessToken, 'tapjob_record_receipt', update)).toContain(
    '"outcome":"already_tracked"',
  );

  await page.goto(`${origin}/applications/${String(reference)}`);
  const timeline = page.getByTestId('detail-timeline');
  await expect(
    timeline.getByText('Tracked synthetic interview invitation (simulation remains simulated)'),
  ).toHaveCount(1);
  await expect(page.getByTestId('detail-revision')).toContainText('2 synthetic receipts tracked');
  await expect(page.getByTestId('detail-simulation-badge')).toBeVisible();
  await expect(page.getByTestId('detail-application-reference')).toHaveText(String(reference));
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
