import {
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type {
  OAuthMetadata,
  OAuthProtectedResourceMetadata,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Request, Response } from 'express';
import {
  assertLoopbackHostIfFakeMode,
  getRequestOrigin,
  IdentityService,
  type RequestOriginOptions,
} from '../identity/index.js';
import { McpOAuthService } from './mcp-oauth.service.js';

@Controller('.well-known')
export class McpWellKnownController {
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

  @Get('oauth-protected-resource')
  public getProtectedResourceMetadata(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): OAuthProtectedResourceMetadata {
    res.setHeader('Cache-Control', 'no-store');
    const origin = this.resolveTrustedOrigin(req);
    return this.oauthService.getProtectedResourceMetadata(origin);
  }

  @Get('oauth-protected-resource/mcp')
  public getProtectedResourceMcpMetadata(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): OAuthProtectedResourceMetadata {
    res.setHeader('Cache-Control', 'no-store');
    const origin = this.resolveTrustedOrigin(req);
    return this.oauthService.getProtectedResourceMetadata(origin);
  }

  @Get('oauth-authorization-server')
  public getAuthorizationServerMetadata(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): OAuthMetadata {
    res.setHeader('Cache-Control', 'no-store');
    const origin = this.resolveTrustedOrigin(req);
    return this.oauthService.getAuthorizationServerMetadata(origin);
  }
}
