import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  assertLoopbackHostIfFakeMode,
  getRequestOrigin,
  IdentityService,
  type RequestOriginOptions,
} from '../identity/index.js';
import { McpOAuthService } from './mcp-oauth.service.js';
import { McpError } from './mcp.types.js';

function toRecord(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

@Controller('oauth')
export class McpOAuthController {
  public constructor(
    @Inject(McpOAuthService)
    private readonly oauthService: McpOAuthService,
    @Inject(IdentityService)
    private readonly identityService: IdentityService,
  ) {}

  private resolveTrustedOrigin(req: Request): string {
    try {
      assertLoopbackHostIfFakeMode(req, this.identityService.providerMode);
    } catch (error) {
      throw new ForbiddenException(
        error instanceof Error ? error.message : 'Fake authentication requires a loopback host.',
      );
    }

    const originOptions: RequestOriginOptions = {
      providerMode: this.identityService.providerMode,
      ...(this.identityService.publicOrigin !== undefined
        ? { configuredOrigin: this.identityService.publicOrigin }
        : {}),
    };

    try {
      return getRequestOrigin(req, originOptions);
    } catch (error) {
      throw new ServiceUnavailableException(
        error instanceof Error ? error.message : 'Public origin is not configured.',
      );
    }
  }

  @Get('authorize')
  public authorize(@Req() req: Request, @Res() res: Response): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    const origin = this.resolveTrustedOrigin(req);

    try {
      const started = this.oauthService.startAuthorizationRequest(toRecord(req.query), origin);
      // Redirect only to internal consent UI with opaque server-side resume ID.
      res.redirect(303, started.consentPath);
    } catch (error) {
      // Redirect OAuth errors ONLY when errorRedirectUrl was constructed from a validated client + callback URI.
      if (error instanceof McpError) {
        if (error.errorRedirectUrl !== undefined) {
          res.redirect(303, error.errorRedirectUrl);
          return;
        }
        res.status(error.httpStatus).json({
          error: error.oauthError,
          error_description: error.message,
        });
        return;
      }
      res.status(400).json({
        error: 'invalid_request',
        error_description: 'Invalid authorization request.',
      });
    }
  }

  @Post('token')
  public token(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: unknown,
  ): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    const origin = this.resolveTrustedOrigin(req);

    try {
      const tokens = this.oauthService.handleTokenRequest(
        toRecord(body),
        req.get('authorization'),
        origin,
      );
      res.status(200).json(tokens);
    } catch (error) {
      if (error instanceof McpError) {
        if (error.httpStatus === 401) {
          res.setHeader('WWW-Authenticate', 'Basic realm="tapjob-oauth"');
        }
        res.status(error.httpStatus).json({
          error: error.oauthError,
          error_description: error.message,
        });
        return;
      }
      res.status(400).json({
        error: 'invalid_request',
        error_description: 'Token request failed.',
      });
    }
  }

  @Post('revoke')
  public revoke(
    @Req() req: Request,
    @Res() res: Response,
    @Body() body: unknown,
  ): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    this.resolveTrustedOrigin(req);

    try {
      this.oauthService.handleRevokeRequest(toRecord(body), req.get('authorization'));
      res.status(200).json({ revoked: true });
    } catch (error) {
      if (error instanceof McpError) {
        if (error.httpStatus === 401) {
          res.setHeader('WWW-Authenticate', 'Basic realm="tapjob-oauth"');
        }
        res.status(error.httpStatus).json({
          error: error.oauthError,
          error_description: error.message,
        });
        return;
      }
      res.status(400).json({
        error: 'invalid_request',
        error_description: 'Revocation request failed.',
      });
    }
  }
}
