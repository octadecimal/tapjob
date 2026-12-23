import {
  All,
  Controller,
  ForbiddenException,
  Inject,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import type { Request, Response } from 'express';
import {
  assertLoopbackHostIfFakeMode,
  getRequestOrigin,
  IdentityService,
  type RequestOriginOptions,
} from '../identity/index.js';
import { McpOAuthService } from './mcp-oauth.service.js';
import { McpServerService } from './mcp-server.service.js';

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (authorizationHeader === undefined) {
    return null;
  }
  const match = /^Bearer\s+([A-Za-z0-9._~+/-]+=*)$/i.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

@Controller('mcp')
export class McpEndpointController {
  public constructor(
    @Inject(McpOAuthService)
    private readonly oauthService: McpOAuthService,
    @Inject(McpServerService)
    private readonly mcpServerService: McpServerService,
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

  @All()
  public async handleMcp(@Req() req: Request, @Res() res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    const origin = this.resolveTrustedOrigin(req);
    const canonicalResource = this.oauthService.getCanonicalMcpResource(origin);
    const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(new URL(canonicalResource));

    // Reject tokens passed via query string (RFC 6750 / OAuth 2.1 security hygiene).
    if (typeof req.query.access_token === 'string' && req.query.access_token.length > 0) {
      res.setHeader(
        'WWW-Authenticate',
        `Bearer resource_metadata="${resourceMetadataUrl}", error="invalid_request", error_description="Bearer token must be sent in the Authorization header."`,
      );
      res.status(401).json({
        error: 'invalid_request',
        error_description: 'Bearer token must be sent in the Authorization header.',
      });
      return;
    }

    const rawToken = extractBearerToken(req.get('authorization'));
    if (rawToken === null) {
      res.setHeader(
        'WWW-Authenticate',
        `Bearer resource_metadata="${resourceMetadataUrl}", error="invalid_token", error_description="Missing Bearer access token."`,
      );
      res.status(401).json({
        error: 'invalid_token',
        error_description: 'Missing Bearer access token.',
      });
      return;
    }

    const verifiedGrant = this.oauthService.verifyAccessTokenForResource(
      rawToken,
      canonicalResource,
    );
    if (verifiedGrant === null) {
      res.setHeader(
        'WWW-Authenticate',
        `Bearer resource_metadata="${resourceMetadataUrl}", error="invalid_token", error_description="Access token is invalid, expired, revoked, or account is inactive."`,
      );
      res.status(401).json({
        error: 'invalid_token',
        error_description:
          'Access token is invalid, expired, revoked, or account is inactive.',
      });
      return;
    }

    // Stateless MCP endpoint accepts POST JSON-RPC requests only.
    // Explicitly reject GET and DELETE with 405 + Allow: POST so no idle SSE streams
    // or unbounded sessions can linger or hang shutdown.
    if (req.method.toUpperCase() !== 'POST') {
      res.setHeader('Allow', 'POST');
      res.status(405).json({
        error: 'method_not_allowed',
        error_description: 'Stateless MCP endpoint accepts POST requests only.',
      });
      return;
    }

    await this.mcpServerService.handleHttpRequest(req, res, verifiedGrant);
  }
}
