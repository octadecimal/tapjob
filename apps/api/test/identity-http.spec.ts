import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  authSessionResponseSchema,
  createInvitationResponseSchema,
  invitationPreviewResponseSchema,
  operatorAccountsListResponseSchema,
  operatorInvitationsListResponseSchema,
  parseOperationKey,
  parsePostingId,
  startGoogleSignInResponseSchema,
} from '@tapjob/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { resolveIdentityOptionsFromEnv } from '../src/identity/index.js';
import { RecordsService } from '../src/records/index.js';

function getOrigin(agentUrl: string): string {
  return new URL(agentUrl).origin;
}

describe('Identity HTTP routes, OAuth CSRF/callback security, and participant isolation', () => {
  const tempDirs: string[] = [];
  let app: NestExpressApplication | undefined;

  function createTempDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), 'tapjob-identity-http-'));
    tempDirs.push(dir);
    return join(dir, 'identity-http.sqlite');
  }

  afterEach(async () => {
    if (app !== undefined) {
      await app.close();
      app = undefined;
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  async function bootApp() {
    const dbPath = createTempDbPath();
    app = await createApp({
      dbPath,
      quiet: true,
      identity: {
        providerMode: 'fake',
        operatorBootstrap: {
          googleSub: 'fake-sub-operator-dana',
          email: 'dana.whitfield@example.com',
          displayName: 'Dana Whitfield',
        },
      },
    });
    await app.listen(0, '127.0.0.1');
    const baseUrl = await app.getUrl();
    return { app, baseUrl };
  }

  async function signInWithFakeGoogle(
    agent: ReturnType<typeof request.agent>,
    baseUrl: string,
    options: {
      googleSub: string;
      email: string;
      displayName: string;
      inviteToken?: string;
      returnTo?: string;
      cancel?: boolean;
    },
  ) {
    const origin = getOrigin(baseUrl);
    const startRes = await agent
      .post('/api/auth/google/start')
      .set('Origin', origin)
      .set('X-Tapjob-Requested-With', 'fetch')
      .send({
        ...(options.inviteToken !== undefined ? { inviteToken: options.inviteToken } : {}),
        ...(options.returnTo !== undefined ? { returnTo: options.returnTo } : {}),
      })
      .expect(200);

    const { authorizationUrl } = startGoogleSignInResponseSchema.parse(startRes.body);
    const parsedAuthUrl = new URL(authorizationUrl, baseUrl);
    const state = parsedAuthUrl.searchParams.get('state');
    expect(state).toBeTruthy();

    const completeRes = await agent
      .post('/api/auth/fake-google/complete')
      .set('Origin', origin)
      .set('X-Tapjob-Requested-With', 'fetch')
      .send({
        state,
        action: options.cancel ? 'cancel' : 'approve',
        googleSub: options.googleSub,
        email: options.email,
        displayName: options.displayName,
      })
      .expect(200);

    const callbackUrl = (completeRes.body as { callbackUrl: string }).callbackUrl;
    const parsedCb = new URL(callbackUrl, baseUrl);
    return agent.get(`${parsedCb.pathname}${parsedCb.search}`).redirects(0);
  }

  it('enforces operator bootstrap, invitation redemption, cancellation, forged callbacks, racing redemption, returning sign-in, CSRF, sign-out, and strict search-data isolation', async () => {
    const { app: liveApp, baseUrl } = await bootApp();
    const origin = getOrigin(baseUrl);
    const anon = request(baseUrl);

    // 1. Unauthenticated checks
    const anonSession = authSessionResponseSchema.parse(
      (await anon.get('/api/auth/session').expect(200)).body,
    );
    expect(anonSession.authenticated).toBe(false);
    await anon.get('/api/me/records').expect(401);
    await anon.get('/api/admin/accounts').expect(401);
    await anon.get('/api/admin/invitations').expect(401);

    // 2. Public signup denied for unknown Google identity
    const strangerAgent = request.agent(baseUrl);
    const strangerCb = await signInWithFakeGoogle(strangerAgent, baseUrl, {
      googleSub: 'fake-sub-stranger',
      email: 'stranger@example.com',
      displayName: 'Stranger',
    });
    expect(strangerCb.status).toBe(303);
    expect(strangerCb.headers.location).toBe('/signin?authError=no_account');
    expect(
      authSessionResponseSchema.parse(
        (await strangerAgent.get('/api/auth/session').expect(200)).body,
      ).authenticated,
    ).toBe(false);

    // 3. Operator signs in with Google (external return target sanitized!)
    const operatorAgent = request.agent(baseUrl);
    const opCb = await signInWithFakeGoogle(operatorAgent, baseUrl, {
      googleSub: 'fake-sub-operator-dana',
      email: 'dana.whitfield@example.com',
      displayName: 'Dana Whitfield',
      returnTo: 'https://evil.example/phish',
    });
    expect(opCb.status).toBe(303);
    expect(opCb.headers.location).toBe('/');
    const setCookies = opCb.headers['set-cookie'];
    expect(Array.isArray(setCookies) ? setCookies.join(';') : String(setCookies)).toMatch(
      /HttpOnly/i,
    );
    expect(Array.isArray(setCookies) ? setCookies.join(';') : String(setCookies)).toMatch(
      /SameSite=Lax/i,
    );

    const opSession = authSessionResponseSchema.parse(
      (await operatorAgent.get('/api/auth/session').expect(200)).body,
    );
    expect(opSession.authenticated).toBe(true);
    if (!opSession.authenticated) {
      throw new Error('Expected authenticated operator');
    }
    expect(opSession.participant.role).toBe('operator');

    // 4. CSRF & cross-site origin protection on operator mutation
    await operatorAgent
      .post('/api/admin/invitations')
      .set('Origin', origin)
      .send({ label: 'Missing CSRF' })
      .expect(403);

    await operatorAgent
      .post('/api/admin/invitations')
      .set('Origin', 'https://evil.example')
      .set('X-Tapjob-CSRF', opSession.csrfToken)
      .send({ label: 'Cross-site origin' })
      .expect(403);

    // 5. Operator creates an invitation
    const inviteRes = await operatorAgent
      .post('/api/admin/invitations')
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', opSession.csrfToken)
      .send({ label: 'Renee Calloway', expiresInHours: 72 })
      .expect(201);
    const createdInvite = createInvitationResponseSchema.parse(inviteRes.body);
    expect(createdInvite.invitePath).toMatch(/^\/invite\/[A-Za-z0-9_-]+$/);
    const rawInviteToken = createdInvite.invitePath.replace('/invite/', '');

    const preview = invitationPreviewResponseSchema.parse(
      (
        await anon
          .post('/api/auth/invitations/preview')
          .set('Origin', origin)
          .send({ token: rawInviteToken })
          .expect(200)
      ).body,
    );
    expect(preview.status).toBe('valid');
    expect(preview.inviterDisplayName).toBe('Dana Whitfield');

    // 6. Cancellation leaves invitation untouched
    const cancelAgent = request.agent(baseUrl);
    const cancelCb = await signInWithFakeGoogle(cancelAgent, baseUrl, {
      googleSub: 'fake-sub-renee',
      email: 'renee.calloway@example.com',
      displayName: 'Renee Calloway',
      inviteToken: rawInviteToken,
      cancel: true,
    });
    expect(cancelCb.status).toBe(303);
    expect(cancelCb.headers.location).toBe('/signin?authError=cancelled');
    expect(
      invitationPreviewResponseSchema.parse(
        (
          await anon
            .post('/api/auth/invitations/preview')
            .set('Origin', origin)
            .send({ token: rawInviteToken })
            .expect(200)
        ).body,
      ).status,
    ).toBe('valid');

    // 7. Forged callback (unknown state) & Login CSRF (valid state without browser's tx cookie)
    const forgedCb = await anon
      .get('/api/auth/google/callback?code=fake&state=forged-state-xyz')
      .redirects(0);
    expect(forgedCb.status).toBe(303);
    expect(forgedCb.headers.location).toBe('/signin?authError=invalid_callback');

    const attackerAgent = request.agent(baseUrl);
    const startForCsrf = startGoogleSignInResponseSchema.parse(
      (
        await attackerAgent
          .post('/api/auth/google/start')
          .set('Origin', origin)
          .set('X-Tapjob-Requested-With', 'fetch')
          .send({ inviteToken: rawInviteToken })
          .expect(200)
      ).body,
    );
    const attackerState = new URL(startForCsrf.authorizationUrl, baseUrl).searchParams.get('state');
    const attackerComplete = (
      await attackerAgent
        .post('/api/auth/fake-google/complete')
        .set('Origin', origin)
        .set('X-Tapjob-Requested-With', 'fetch')
        .send({
          state: attackerState,
          action: 'approve',
          googleSub: 'fake-sub-attacker',
          email: 'attacker@example.com',
          displayName: 'Attacker',
        })
        .expect(200)
    ).body as { callbackUrl: string };
    // Victim browser (no tx cookie!) visits attacker's callback URL -> rejected!
    const victimAgent = request.agent(baseUrl);
    const parsedAttackerCb = new URL(attackerComplete.callbackUrl, baseUrl);
    const loginCsrfRes = await victimAgent
      .get(`${parsedAttackerCb.pathname}${parsedAttackerCb.search}`)
      .redirects(0);
    expect(loginCsrfRes.status).toBe(303);
    expect(loginCsrfRes.headers.location).toBe('/signin?authError=invalid_callback');

    // 8. Racing HTTP redemptions on the same invitation
    const racer1 = request.agent(baseUrl);
    const racer2 = request.agent(baseUrl);
    const [raceStart1, raceStart2] = await Promise.all([
      racer1
        .post('/api/auth/google/start')
        .set('Origin', origin)
        .set('X-Tapjob-Requested-With', 'fetch')
        .send({ inviteToken: rawInviteToken, returnTo: '/openings?filter=ready&token=stripme' })
        .expect(200),
      racer2
        .post('/api/auth/google/start')
        .set('Origin', origin)
        .set('X-Tapjob-Requested-With', 'fetch')
        .send({ inviteToken: rawInviteToken })
        .expect(200),
    ]);
    const state1 = new URL(
      startGoogleSignInResponseSchema.parse(raceStart1.body).authorizationUrl,
      baseUrl,
    ).searchParams.get('state');
    const state2 = new URL(
      startGoogleSignInResponseSchema.parse(raceStart2.body).authorizationUrl,
      baseUrl,
    ).searchParams.get('state');
    const [comp1, comp2] = await Promise.all([
      racer1
        .post('/api/auth/fake-google/complete')
        .set('Origin', origin)
        .set('X-Tapjob-Requested-With', 'fetch')
        .send({
          state: state1,
          action: 'approve',
          googleSub: 'fake-sub-renee',
          email: 'renee.calloway@example.com',
          displayName: 'Renee Calloway',
        })
        .expect(200),
      racer2
        .post('/api/auth/fake-google/complete')
        .set('Origin', origin)
        .set('X-Tapjob-Requested-With', 'fetch')
        .send({
          state: state2,
          action: 'approve',
          googleSub: 'fake-sub-other',
          email: 'other@example.com',
          displayName: 'Other Person',
        })
        .expect(200),
    ]);
    const cb1Url = new URL((comp1.body as { callbackUrl: string }).callbackUrl, baseUrl);
    const cb2Url = new URL((comp2.body as { callbackUrl: string }).callbackUrl, baseUrl);
    const [cbRes1, cbRes2] = await Promise.all([
      racer1.get(`${cb1Url.pathname}${cb1Url.search}`).redirects(0),
      racer2.get(`${cb2Url.pathname}${cb2Url.search}`).redirects(0),
    ]);

    const raceLocations = [cbRes1.headers.location, cbRes2.headers.location];
    expect(raceLocations.filter((loc) => loc === '/signin?authError=invite_used')).toHaveLength(1);
    const winnerAgent = cbRes1.headers.location === '/signin?authError=invite_used' ? racer2 : racer1;
    const loserAgent = winnerAgent === racer1 ? racer2 : racer1;
    if (winnerAgent === racer1) {
      expect(cbRes1.headers.location).toBe('/openings?filter=ready');
    }

    const winnerSession = authSessionResponseSchema.parse(
      (await winnerAgent.get('/api/auth/session').expect(200)).body,
    );
    expect(winnerSession.authenticated).toBe(true);
    if (!winnerSession.authenticated) {
      throw new Error('Expected winner to be authenticated');
    }
    expect(winnerSession.participant.role).toBe('participant');
    expect(
      authSessionResponseSchema.parse(
        (await loserAgent.get('/api/auth/session').expect(200)).body,
      ).authenticated,
    ).toBe(false);

    // Callback replay fails
    const replayUrl = winnerAgent === racer1 ? cb1Url : cb2Url;
    const replayRes = await winnerAgent
      .get(`${replayUrl.pathname}${replayUrl.search}`)
      .redirects(0);
    expect(replayRes.headers.location).toBe('/signin?authError=invalid_callback');

    // 9. Role escalation denied for participant
    await winnerAgent.get('/api/admin/accounts').expect(403);
    await winnerAgent
      .post('/api/admin/invitations')
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', winnerSession.csrfToken)
      .send({ label: 'Escalation' })
      .expect(403);
    await operatorAgent
      .patch(`/api/admin/accounts/${winnerSession.participant.participantId}`)
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', opSession.csrfToken)
      .send({ status: 'active', role: 'operator' })
      .expect(400);

    // 10. Create a second participant and seed private search records for both
    const invite2 = createInvitationResponseSchema.parse(
      (
        await operatorAgent
          .post('/api/admin/invitations')
          .set('Origin', origin)
          .set('X-Tapjob-CSRF', opSession.csrfToken)
          .send({ label: 'Participant Two' })
          .expect(201)
      ).body,
    );
    const participant2Agent = request.agent(baseUrl);
    await signInWithFakeGoogle(participant2Agent, baseUrl, {
      googleSub: 'fake-sub-participant-two',
      email: 'alex.rivera@example.com',
      displayName: 'Alex Rivera',
      inviteToken: invite2.invitePath.replace('/invite/', ''),
    });
    const participant2Session = authSessionResponseSchema.parse(
      (await participant2Agent.get('/api/auth/session').expect(200)).body,
    );
    if (!participant2Session.authenticated) {
      throw new Error('Expected participant 2 authenticated');
    }

    const recordsService = liveApp.get(RecordsService);
    const recA = recordsService.saveLead({
      participantId: winnerSession.participant.participantId,
      postingId: parsePostingId('post_private_a'),
      postingVersion: 'v1',
      title: 'Stock Associate',
      employer: 'Larkspur Market',
      status: 'ready',
      source: 'controlled_catalog',
      operationKey: parseOperationKey('op_seed_a'),
    });
    const recB = recordsService.saveLead({
      participantId: participant2Session.participant.participantId,
      postingId: parsePostingId('post_private_b'),
      postingVersion: 'v1',
      title: 'Warehouse Associate',
      employer: 'Cascade Bottle Supply',
      status: 'ready',
      source: 'controlled_catalog',
      operationKey: parseOperationKey('op_seed_b'),
    });

    // Participant A reads ONLY A's record
    const aList = (await winnerAgent.get('/api/me/records').expect(200)).body as {
      records: { id: string }[];
    };
    expect(aList.records.map((r) => r.id)).toEqual([recA.record.id]);
    await winnerAgent.get(`/api/me/records/${recA.record.id}`).expect(200);
    await winnerAgent.get(`/api/me/records/${recB.record.id}`).expect(404);

    // Participant B cannot read A's record
    const bList = (await participant2Agent.get('/api/me/records').expect(200)).body as {
      records: { id: string }[];
    };
    expect(bList.records.map((r) => r.id)).toEqual([recB.record.id]);
    await participant2Agent.get(`/api/me/records/${recA.record.id}`).expect(404);

    // Operator cannot read ANY participant's search data
    const opRecords = (await operatorAgent.get('/api/me/records').expect(200)).body as {
      records: { id: string }[];
    };
    expect(opRecords.records).toEqual([]);
    await operatorAgent.get(`/api/me/records/${recA.record.id}`).expect(404);
    await operatorAgent.get(`/api/me/records/${recB.record.id}`).expect(404);

    // Operator admin endpoints contain only accounts and invitations
    const adminAccounts = operatorAccountsListResponseSchema.parse(
      (await operatorAgent.get('/api/admin/accounts').expect(200)).body,
    );
    expect(adminAccounts.accounts).toHaveLength(3);
    const adminInvites = operatorInvitationsListResponseSchema.parse(
      (await operatorAgent.get('/api/admin/invitations').expect(200)).body,
    );
    expect(adminInvites.invitations).toHaveLength(2);

    // 11. Sign-out invalidates session, then returning sign-in works without an invite
    await participant2Agent
      .post('/api/auth/sign-out')
      .set('Origin', origin)
      .set('X-Tapjob-CSRF', participant2Session.csrfToken)
      .expect(200);
    await participant2Agent.get('/api/me/records').expect(401);

    const returningCb = await signInWithFakeGoogle(participant2Agent, baseUrl, {
      googleSub: 'fake-sub-participant-two',
      email: 'alex.updated@example.com',
      displayName: 'Alex Rivera',
      returnTo: '/applications',
    });
    expect(returningCb.status).toBe(303);
    expect(returningCb.headers.location).toBe('/applications');
    const returningSession = authSessionResponseSchema.parse(
      (await participant2Agent.get('/api/auth/session').expect(200)).body,
    );
    expect(returningSession.authenticated).toBe(true);
    if (returningSession.authenticated) {
      expect(returningSession.participant.participantId).toBe(
        participant2Session.participant.participantId,
      );
    }
  });

  it('disables fake-google routes in real google provider mode and blocks unsafe env combinations', async () => {
    expect(() =>
      resolveIdentityOptionsFromEnv(undefined, {
        NODE_ENV: 'production',
        TAPJOB_AUTH_PROVIDER: 'fake',
      }),
    ).toThrow(/TAPJOB_ALLOW_FAKE_AUTH=true/);

    expect(() =>
      resolveIdentityOptionsFromEnv(undefined, {
        NODE_ENV: 'test',
        TAPJOB_AUTH_PROVIDER: 'fake',
        TAPJOB_GOOGLE_CLIENT_ID: 'real-id',
        TAPJOB_GOOGLE_CLIENT_SECRET: 'real-secret',
      }),
    ).toThrow(/real Google OIDC credentials/);

    const dbPath = createTempDbPath();
    app = await createApp({
      dbPath,
      quiet: true,
      identity: {
        providerMode: 'google',
      },
    });
    await app.listen(0, '127.0.0.1');
    const baseUrl = await app.getUrl();

    await request(baseUrl).get('/api/auth/fake-google/authorize?state=abc').expect(404);
    await request(baseUrl)
      .post('/api/auth/fake-google/complete')
      .set('Origin', getOrigin(baseUrl))
      .set('X-Tapjob-Requested-With', 'fetch')
      .send({ state: 'abc', action: 'cancel' })
      .expect(404);
  });
});
