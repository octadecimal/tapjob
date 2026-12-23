import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import {
  authSessionResponseSchema,
  IDENTITY_ROUTE_PATHS,
  invitationPreviewInputSchema,
  invitationPreviewResponseSchema,
  startGoogleSignInInputSchema,
  startGoogleSignInResponseSchema,
  type AuthSessionResponse,
  type InvitationPreviewResponse,
  type StartGoogleSignInResponse,
} from '@tapjob/shared';
import type { Request, Response } from 'express';
import { z, ZodError } from 'zod';
import {
  assertLoopbackHostIfFakeMode,
  clearHttpOnlyCookie,
  getRequestOrigin,
  INVITE_RESUME_COOKIE_NAME,
  isRequestSecure,
  isSameOriginRequest,
  OAUTH_TX_COOKIE_NAME,
  parseCookies,
  REQUESTED_WITH_HEADER_NAME,
  SESSION_COOKIE_NAME,
  setHttpOnlyCookie,
  type RequestOriginOptions,
} from './cookies-and-csrf.js';
import { IdentityService } from './identity.service.js';
import { IdentityError, type VerifiedWebSession } from './identity.types.js';
import { CurrentWebSession, WebSessionGuard } from './web-session.guard.js';

const fakeCompleteBodySchema = z
  .object({
    state: z.string().trim().min(1).max(256),
    action: z.enum(['approve', 'cancel']),
    googleSub: z.string().trim().min(1).max(255).optional(),
    email: z.email().max(320).optional(),
    displayName: z.string().trim().min(1).max(160).optional(),
  })
  .strict();

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderFakeGoogleChooserHtml(state: string): string {
  const safeState = escapeHtml(state);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Synthetic Google Sign-In (Test Provider)</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; margin: 0; background: #F6F3FF; color: #1B1533; padding: 20px 16px; }
  main { max-width: 28rem; margin: 4vh auto 0; background: #FFFFFF; border: 1px solid #DCD6EE; border-radius: 16px; padding: 20px; display: grid; gap: 16px; }
  h1 { margin: 0; font-size: 1.25rem; }
  p { margin: 0; font-size: 0.875rem; color: #645F78; }
  .note { background: #ECE8F9; border-radius: 10px; padding: 10px 12px; font-size: 0.8125rem; color: #1B1533; }
  .btn { width: 100%; min-height: 44px; padding: 10px 14px; border-radius: 12px; border: 1.5px solid #8E87A6; background: transparent; color: #1B1533; font: 600 0.9375rem/1.2 inherit; cursor: pointer; text-align: left; }
  .btn.primary { background: #8B6CFF; border-color: #8B6CFF; text-align: center; }
  .btn.cancel { border-color: #C2334D; color: #C2334D; text-align: center; }
  .stack { display: grid; gap: 8px; }
  label { display: grid; gap: 4px; font-size: 0.875rem; font-weight: 600; }
  input { min-height: 44px; padding: 8px 10px; border-radius: 10px; border: 1.5px solid #8E87A6; font: inherit; }
  .err { color: #C2334D; font-size: 0.875rem; font-weight: 600; }
</style>
</head>
<body>
<main>
  <h1>Synthetic Google Sign-In</h1>
  <div class="note">Local test identity provider only. Requested scopes: <strong>openid email profile</strong> (no Drive or Gmail access).</div>
  <div class="stack" aria-label="Synthetic accounts">
    <button type="button" class="btn" data-sub="fake-sub-operator-dana" data-email="dana.whitfield@example.com" data-name="Dana Whitfield">Dana Whitfield (Operator · dana.whitfield@example.com)</button>
    <button type="button" class="btn" data-sub="fake-sub-renee" data-email="renee.calloway@example.com" data-name="Renee Calloway">Renee Calloway (Participant · renee.calloway@example.com)</button>
    <button type="button" class="btn" data-sub="fake-sub-alex" data-email="alex.rivera@example.com" data-name="Alex Rivera">Alex Rivera (Participant · alex.rivera@example.com)</button>
    <button type="button" class="btn" data-sub="fake-sub-stranger" data-email="stranger@example.com" data-name="Uninvited Visitor">Uninvited Visitor (No account · stranger@example.com)</button>
  </div>
  <form id="custom-form" class="stack">
    <p>Or sign in with a custom synthetic identity:</p>
    <label>Google subject ID <input id="sub" name="sub" type="text" required value="fake-sub-custom"></label>
    <label>Email <input id="email" name="email" type="email" required value="custom@example.com"></label>
    <label>Display name <input id="name" name="name" type="text" required value="Custom Participant"></label>
    <button type="submit" class="btn primary">Continue with custom identity</button>
  </form>
  <button type="button" id="cancel-btn" class="btn cancel">Cancel sign-in</button>
  <p id="err" class="err" role="alert" hidden></p>
</main>
<script>
(() => {
  const state = ${JSON.stringify(safeState)};
  const errEl = document.getElementById('err');
  async function complete(payload) {
    errEl.hidden = true;
    const res = await fetch('/api/auth/fake-google/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tapjob-requested-with': 'fetch' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      errEl.textContent = 'Sign-in could not be completed.';
      errEl.hidden = false;
      return;
    }
    const data = await res.json();
    window.location.assign(data.callbackUrl);
  }
  document.querySelectorAll('button[data-sub]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void complete({
        state,
        action: 'approve',
        googleSub: btn.dataset.sub,
        email: btn.dataset.email,
        displayName: btn.dataset.name,
      });
    });
  });
  document.getElementById('custom-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    void complete({
      state,
      action: 'approve',
      googleSub: document.getElementById('sub').value,
      email: document.getElementById('email').value,
      displayName: document.getElementById('name').value,
    });
  });
  document.getElementById('cancel-btn').addEventListener('click', () => {
    void complete({ state, action: 'cancel' });
  });
})();
</script>
</body>
</html>`;
}

function mapIdentityErrorToHttpException(error: unknown): never {
  if (error instanceof ZodError) {
    throw new BadRequestException(error.message);
  }
  if (error instanceof IdentityError) {
    switch (error.code) {
      case 'VALIDATION_ERROR':
      case 'INVITATION_INVALID':
      case 'INVITATION_USED':
      case 'INVITATION_REVOKED':
      case 'INVITATION_EXPIRED':
      case 'INVALID_CALLBACK':
        throw new BadRequestException(error.message);
      case 'FORBIDDEN':
        throw new ForbiddenException(error.message);
      case 'NOT_FOUND':
        throw new NotFoundException(error.message);
      case 'PROVIDER_ERROR':
        throw new ServiceUnavailableException(error.message);
      default:
        throw new BadRequestException(error.message);
    }
  }
  throw error;
}

@Controller('auth')
export class AuthController {
  public constructor(
    @Inject(IdentityService)
    private readonly identityService: IdentityService,
  ) {}

  private originOptions(): RequestOriginOptions {
    return {
      providerMode: this.identityService.providerMode,
      ...(this.identityService.publicOrigin !== undefined
        ? { configuredOrigin: this.identityService.publicOrigin }
        : {}),
    };
  }

  private assertLoopbackInFakeMode(req: Request): void {
    try {
      assertLoopbackHostIfFakeMode(req, this.identityService.providerMode);
    } catch (error) {
      throw new ForbiddenException(
        error instanceof Error ? error.message : 'Fake authentication requires a loopback host.',
      );
    }
  }

  @Get('session')
  public getSession(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): AuthSessionResponse {
    res.setHeader('Cache-Control', 'no-store');
    this.assertLoopbackInFakeMode(req);

    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[SESSION_COOKIE_NAME];
    const verified =
      rawToken !== undefined && rawToken.length > 0
        ? this.identityService.verifyWebSession(rawToken)
        : null;

    if (verified === null) {
      if (rawToken !== undefined && rawToken.length > 0) {
        const secure = isRequestSecure(req, this.identityService.forceSecureCookies);
        clearHttpOnlyCookie(res, SESSION_COOKIE_NAME, { secure, path: '/' });
      }
      return authSessionResponseSchema.parse({
        authenticated: false,
        providerMode: this.identityService.providerMode,
      });
    }

    return authSessionResponseSchema.parse({
      authenticated: true,
      providerMode: this.identityService.providerMode,
      participant: verified.participant,
      email: verified.email,
      inviterDisplayName: verified.inviterDisplayName,
      csrfToken: verified.csrfToken,
      sessionExpiresAt: verified.expiresAt,
    });
  }

  @Post('invitations/preview')
  @HttpCode(200)
  public previewInvitation(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ): InvitationPreviewResponse {
    res.setHeader('Cache-Control', 'no-store');
    this.assertLoopbackInFakeMode(req);
    if (!isSameOriginRequest(req, this.originOptions())) {
      throw new ForbiddenException('Cross-site requests are not allowed.');
    }

    try {
      const input = invitationPreviewInputSchema.parse(body ?? {});
      const cookies = parseCookies(req.headers.cookie);
      const existingResumeHandle = cookies[INVITE_RESUME_COOKIE_NAME];
      const secure = isRequestSecure(req, this.identityService.forceSecureCookies);

      const result = this.identityService.previewInvitationWithResume({
        ...(input.token !== undefined ? { rawToken: input.token } : {}),
        ...(existingResumeHandle !== undefined ? { existingResumeHandle } : {}),
        ...(input.returnTo !== undefined ? { returnTo: input.returnTo } : {}),
      });

      if (result.resumeHandle !== null) {
        setHttpOnlyCookie(res, INVITE_RESUME_COOKIE_NAME, result.resumeHandle.rawHandle, {
          maxAgeSeconds: result.resumeHandle.maxAgeSeconds,
          secure,
          path: '/api/auth',
        });
      } else if (result.clearResumeCookie) {
        clearHttpOnlyCookie(res, INVITE_RESUME_COOKIE_NAME, {
          secure,
          path: '/api/auth',
        });
      }

      return invitationPreviewResponseSchema.parse(result.preview);
    } catch (error) {
      mapIdentityErrorToHttpException(error);
    }
  }

  @Post('google/start')
  @HttpCode(200)
  public async startGoogleSignIn(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ): Promise<StartGoogleSignInResponse> {
    res.setHeader('Cache-Control', 'no-store');
    this.assertLoopbackInFakeMode(req);
    if (
      !isSameOriginRequest(req, this.originOptions()) ||
      req.get(REQUESTED_WITH_HEADER_NAME) !== 'fetch'
    ) {
      throw new ForbiddenException('Cross-site requests are not allowed.');
    }

    let input;
    try {
      input = startGoogleSignInInputSchema.parse(body ?? {});
    } catch (error) {
      mapIdentityErrorToHttpException(error);
    }

    try {
      const cookies = parseCookies(req.headers.cookie);
      const existingResumeHandle = cookies[INVITE_RESUME_COOKIE_NAME];
      const origin = getRequestOrigin(req, this.originOptions());
      const started = await this.identityService.startGoogleSignIn({
        origin,
        ...(input.returnTo !== undefined ? { returnTo: input.returnTo } : {}),
        ...(input.inviteToken !== undefined ? { rawInviteToken: input.inviteToken } : {}),
        ...(input.useInviteResume !== undefined ? { useInviteResume: input.useInviteResume } : {}),
        ...(existingResumeHandle !== undefined ? { existingResumeHandle } : {}),
      });

      const secure = isRequestSecure(req, this.identityService.forceSecureCookies);
      setHttpOnlyCookie(res, OAUTH_TX_COOKIE_NAME, started.txCookie, {
        maxAgeSeconds: started.txMaxAgeSeconds,
        secure,
        path: '/api/auth/google',
      });

      return startGoogleSignInResponseSchema.parse({
        authorizationUrl: started.authorizationUrl,
      });
    } catch (error) {
      mapIdentityErrorToHttpException(error);
    }
  }

  @Get('google/callback')
  public async googleCallback(@Req() req: Request, @Res() res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    this.assertLoopbackInFakeMode(req);
    const secure = isRequestSecure(req, this.identityService.forceSecureCookies);
    const cookies = parseCookies(req.headers.cookie);
    const txCookie = cookies[OAUTH_TX_COOKIE_NAME];
    const existingResumeHandle = cookies[INVITE_RESUME_COOKIE_NAME];
    const priorSessionToken = cookies[SESSION_COOKIE_NAME];

    clearHttpOnlyCookie(res, OAUTH_TX_COOKIE_NAME, {
      secure,
      path: '/api/auth/google',
    });

    let origin: string;
    try {
      origin = getRequestOrigin(req, this.originOptions());
    } catch {
      res.redirect(303, `${IDENTITY_ROUTE_PATHS.signIn}?authError=provider_unavailable`);
      return;
    }

    const result = await this.identityService.completeGoogleCallback({
      origin,
      rawPathAndQuery: req.originalUrl,
      txCookie,
      ...(existingResumeHandle !== undefined ? { existingResumeHandle } : {}),
      ...(priorSessionToken !== undefined ? { priorSessionToken } : {}),
    });

    if (!result.ok) {
      if (result.resumeHandle !== null) {
        setHttpOnlyCookie(res, INVITE_RESUME_COOKIE_NAME, result.resumeHandle.rawHandle, {
          maxAgeSeconds: result.resumeHandle.maxAgeSeconds,
          secure,
          path: '/api/auth',
        });
      } else if (result.clearResumeCookie) {
        clearHttpOnlyCookie(res, INVITE_RESUME_COOKIE_NAME, {
          secure,
          path: '/api/auth',
        });
      }
      res.redirect(303, result.redirectPath);
      return;
    }

    if (result.clearResumeCookie) {
      clearHttpOnlyCookie(res, INVITE_RESUME_COOKIE_NAME, {
        secure,
        path: '/api/auth',
      });
    }

    setHttpOnlyCookie(res, SESSION_COOKIE_NAME, result.sessionResult.rawSessionToken, {
      maxAgeSeconds: this.identityService.sessionTtlSeconds,
      secure,
      path: '/',
    });
    res.redirect(303, result.returnTo);
  }

  @Post('sign-out')
  @HttpCode(200)
  @UseGuards(WebSessionGuard)
  public signOut(
    @CurrentWebSession() session: VerifiedWebSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): { readonly ok: true } {
    res.setHeader('Cache-Control', 'no-store');
    this.identityService.revokeSession(session.sessionId);
    const secure = isRequestSecure(req, this.identityService.forceSecureCookies);
    clearHttpOnlyCookie(res, SESSION_COOKIE_NAME, { secure, path: '/' });
    return { ok: true };
  }

  @Get('fake-google/authorize')
  public fakeGoogleAuthorize(@Req() req: Request, @Res() res: Response): void {
    const fakeProvider = this.identityService.getFakeProvider();
    if (fakeProvider === null) {
      throw new NotFoundException();
    }
    this.assertLoopbackInFakeMode(req);
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    if (state.length === 0 || !fakeProvider.hasPendingState(state)) {
      res.redirect(303, `${IDENTITY_ROUTE_PATHS.signIn}?authError=invalid_callback`);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(renderFakeGoogleChooserHtml(state));
  }

  @Post('fake-google/complete')
  @HttpCode(200)
  public fakeGoogleComplete(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ): { readonly callbackUrl: string } {
    if (this.identityService.getFakeProvider() === null) {
      throw new NotFoundException();
    }
    res.setHeader('Cache-Control', 'no-store');
    this.assertLoopbackInFakeMode(req);
    if (
      !isSameOriginRequest(req, this.originOptions()) ||
      req.get(REQUESTED_WITH_HEADER_NAME) !== 'fetch'
    ) {
      throw new ForbiddenException('Cross-site requests are not allowed.');
    }

    try {
      const parsed = fakeCompleteBodySchema.parse(body);
      const callbackUrl = this.identityService.completeFakeGoogleAction({
        state: parsed.state,
        action: parsed.action,
        ...(parsed.action === 'approve' &&
        parsed.googleSub !== undefined &&
        parsed.email !== undefined &&
        parsed.displayName !== undefined
          ? {
              account: {
                googleSub: parsed.googleSub,
                email: parsed.email,
                displayName: parsed.displayName,
              },
            }
          : {}),
      });
      return { callbackUrl };
    } catch (error) {
      mapIdentityErrorToHttpException(error);
    }
  }
}
