/**
 * Stand-in for the external chat client: a public OAuth 2.1 client that gets
 * consent in the participant's browser, then calls `/mcp` on its own HTTP
 * connection with only its bearer token. No ChatGPT or Gmail is involved.
 */
import { createHash, randomBytes } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { MCP_SCOPES } from '@tapjob/shared';
import { z } from 'zod';

const CLIENT_ID = 'tapjob-local-synthetic';
const REDIRECT_URI = 'http://127.0.0.1:48889/oauth/callback';

const rpcSchema = z.object({
  result: z.object({
    isError: z.boolean().optional(),
    content: z.array(z.object({ text: z.string() })).optional(),
    tools: z.array(z.object({ name: z.string() })).optional(),
  }),
});

export interface ToolResult {
  readonly isError: boolean;
  readonly data: unknown;
  readonly text: string;
}

export class ExternalClient {
  private constructor(
    public readonly origin: string,
    public readonly accessToken: string,
  ) {}

  /** A fresh authorization, so a fresh grant and session with no carried memory. */
  public static async connect(page: Page, origin: string): Promise<ExternalClient> {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(8).toString('hex');
    await page.route(`${REDIRECT_URI}**`, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<h1>Synthetic callback</h1>' }),
    );
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      code_challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url'),
      code_challenge_method: 'S256',
      scope: MCP_SCOPES.join(' '),
      state,
      resource: `${origin}/mcp`,
    });
    await page.goto(`${origin}/oauth/authorize?${query.toString()}`);
    await page.getByRole('button', { name: 'Allow access' }).click();
    await expect(page.getByRole('heading', { name: 'Synthetic callback' })).toBeVisible();
    const callback = new URL(page.url());
    expect(callback.searchParams.get('state')).toBe(state);

    const response = await fetch(`${origin}/oauth/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: CLIENT_ID,
        code: callback.searchParams.get('code') ?? '',
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
        resource: `${origin}/mcp`,
      }),
    });
    expect(response.status).toBe(200);
    const tokens = z.object({ access_token: z.string() }).parse(await response.json());
    return new ExternalClient(origin, tokens.access_token);
  }

  public async post(method: string, params: Record<string, unknown>): Promise<Response> {
    return await fetch(`${this.origin}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.accessToken}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  }

  private async rpc(method: string, params: Record<string, unknown>) {
    const response = await this.post(method, params);
    expect(response.status).toBe(200);
    return rpcSchema.parse(await response.json()).result;
  }

  public async toolNames(): Promise<string[]> {
    return (await this.rpc('tools/list', {})).tools?.map((tool) => tool.name) ?? [];
  }

  public async call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const result = await this.rpc('tools/call', { name, arguments: args });
    const text = result.content?.[0]?.text ?? '';
    let data: unknown = null;
    try {
      data = JSON.parse(text);
    } catch {
      // Argument-validation failures are plain text.
    }
    return { isError: result.isError === true, data, text };
  }

  /** Calls a tool that must succeed and validates the part of its result used next. */
  public async read<T>(
    schema: z.ZodType<T>,
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<T> {
    const result = await this.call(name, args);
    expect(result.isError, `${name}: ${result.text}`).toBe(false);
    return schema.parse(result.data);
  }
}
