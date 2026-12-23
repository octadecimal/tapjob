import { randomBytes } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { OAuthTokensSchema } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { z } from 'zod';
import { CSRF_HEADER_NAME, REQUESTED_WITH_HEADER_NAME } from '../../src/identity/index.js';
import { computePkceS256Challenge } from '../../src/mcp/index.js';

const SYNTHETIC_CLIENT_ID = 'tapjob-local-synthetic';
const SYNTHETIC_REDIRECT_URI = 'http://127.0.0.1:49999/oauth/callback';

export interface SignedInAccount {
  readonly agent: ReturnType<typeof request.agent>;
  readonly csrfToken: string;
  readonly participantId: string;
}

export async function signInFakeAccount(
  app: NestExpressApplication,
  origin: string,
  account: { readonly googleSub: string; readonly email: string; readonly displayName: string },
  inviteToken?: string,
): Promise<SignedInAccount> {
  const agent = request.agent(app.getHttpServer());
  const post = (path: string, body: object) =>
    agent
      .post(path)
      .set('origin', origin)
      .set(REQUESTED_WITH_HEADER_NAME, 'fetch')
      .send(body)
      .expect(200);

  const started = await post(
    '/api/auth/google/start',
    inviteToken === undefined ? {} : { inviteToken },
  );
  const authUrl = new URL(
    z.object({ authorizationUrl: z.string() }).parse(started.body).authorizationUrl,
    origin,
  );
  const completed = await post('/api/auth/fake-google/complete', {
    state: authUrl.searchParams.get('state') ?? '',
    action: 'approve',
    ...account,
  });
  const callback = new URL(
    z.object({ callbackUrl: z.string() }).parse(completed.body).callbackUrl,
    origin,
  );
  await agent.get(`${callback.pathname}${callback.search}`).expect(303);
  const session = z
    .object({ csrfToken: z.string(), participant: z.object({ participantId: z.string() }) })
    .parse((await agent.get('/api/auth/session').expect(200)).body);
  return {
    agent,
    csrfToken: session.csrfToken,
    participantId: session.participant.participantId,
  };
}

export async function authorizeSyntheticClient(
  app: NestExpressApplication,
  origin: string,
  account: SignedInAccount,
  scope: string,
): Promise<string> {
  const verifier = randomBytes(32).toString('base64url');
  const authorized = await request(app.getHttpServer())
    .get('/oauth/authorize')
    .query({
      response_type: 'code',
      client_id: SYNTHETIC_CLIENT_ID,
      redirect_uri: SYNTHETIC_REDIRECT_URI,
      code_challenge: computePkceS256Challenge(verifier),
      code_challenge_method: 'S256',
      scope,
      state: 'synthetic-state',
      resource: `${origin}/mcp`,
    })
    .expect(303);
  const resume =
    new URL(authorized.headers.location ?? '', origin).searchParams.get('resume') ?? '';
  const decision = await account.agent
    .post(`/api/mcp/oauth/consent/${encodeURIComponent(resume)}/decision`)
    .set('origin', origin)
    .set(CSRF_HEADER_NAME, account.csrfToken)
    .send({ decision: 'allow' })
    .expect(200);
  const code =
    new URL(z.object({ redirectUrl: z.string() }).parse(decision.body).redirectUrl).searchParams.get(
      'code',
    ) ?? '';
  const tokens = await request(app.getHttpServer())
    .post('/oauth/token')
    .type('form')
    .send({
      grant_type: 'authorization_code',
      client_id: SYNTHETIC_CLIENT_ID,
      code,
      redirect_uri: SYNTHETIC_REDIRECT_URI,
      code_verifier: verifier,
      resource: `${origin}/mcp`,
    })
    .expect(200);
  return OAuthTokensSchema.parse(tokens.body).access_token;
}

export interface SyntheticMcpClient {
  readonly client: Client;
  readonly call: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<{ readonly isError: boolean; readonly text: string }>;
  readonly close: () => Promise<void>;
}

export async function connectSyntheticMcpClient(
  origin: string,
  accessToken: string,
): Promise<SyntheticMcpClient> {
  const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
  const client = new Client({ name: 'tapjob-synthetic-test-client', version: '1.0.0' });
  await client.connect(transport);
  return {
    client,
    call: async (name, args = {}) => {
      const result = z
        .object({
          isError: z.boolean().optional(),
          content: z.array(z.object({ text: z.string() })).min(1),
        })
        .parse(await client.callTool({ name, arguments: args }));
      return { isError: result.isError === true, text: result.content[0]?.text ?? '' };
    },
    close: async () => {
      await client.close();
      await transport.close();
    },
  };
}
