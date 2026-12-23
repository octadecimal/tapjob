import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import {
  consentDecisionInputSchema,
  parseMcpGrantId,
  type AuthenticatedParticipant,
  type ConnectionStatusResponse,
  type ConsentDecisionResponse,
  type ConsentPreviewResponse,
  type RevokeGrantResponse,
  type SkipConnectionResponse,
} from '@tapjob/shared';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import {
  CurrentParticipant,
  CurrentWebSession,
  getRequestOrigin,
  IdentityService,
  WebSessionGuard,
  type RequestOriginOptions,
  type VerifiedWebSession,
} from '../identity/index.js';
import { McpOAuthService } from './mcp-oauth.service.js';
import { McpError } from './mcp.types.js';

function mapMcpErrorToHttp(error: unknown): never {
  if (error instanceof ZodError) {
    throw new BadRequestException(error.message);
  }
  if (error instanceof McpError) {
    switch (error.httpStatus) {
      case 403:
        throw new ForbiddenException(error.message);
      case 404:
        throw new NotFoundException(error.message);
      default:
        throw new BadRequestException(error.message);
    }
  }
  throw error;
}

@Controller('mcp')
@UseGuards(WebSessionGuard)
export class McpConnectionController {
  public constructor(
    @Inject(McpOAuthService)
    private readonly oauthService: McpOAuthService,
    @Inject(IdentityService)
    private readonly identityService: IdentityService,
  ) {}

  private resolveTrustedOrigin(req: Request): string {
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

  @Get('connection')
  public getConnectionStatus(
    @CurrentWebSession() session: VerifiedWebSession,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): ConnectionStatusResponse {
    res.setHeader('Cache-Control', 'no-store');
    const origin = this.resolveTrustedOrigin(req);
    return this.oauthService.getConnectionStatus(session, origin);
  }

  @Post('connection/skip')
  @HttpCode(200)
  public skipConnection(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Res({ passthrough: true }) res: Response,
  ): SkipConnectionResponse {
    res.setHeader('Cache-Control', 'no-store');
    return this.oauthService.markConnectionSkipped(participant.participantId);
  }

  @Post('grants/:grantId/revoke')
  @HttpCode(200)
  public revokeGrant(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('grantId') rawGrantId: string,
    @Res({ passthrough: true }) res: Response,
  ): RevokeGrantResponse {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const grantId = parseMcpGrantId(rawGrantId);
      return this.oauthService.revokeGrantForParticipant(participant.participantId, grantId);
    } catch (error) {
      mapMcpErrorToHttp(error);
    }
  }

  @Get('oauth/consent/:resumeId')
  public previewConsent(
    @CurrentWebSession() session: VerifiedWebSession,
    @Param('resumeId') resumeId: string,
    @Res({ passthrough: true }) res: Response,
  ): ConsentPreviewResponse {
    res.setHeader('Cache-Control', 'no-store');
    try {
      return this.oauthService.previewConsentRequest(resumeId, session);
    } catch (error) {
      mapMcpErrorToHttp(error);
    }
  }

  @Post('oauth/consent/:resumeId/decision')
  @HttpCode(200)
  public submitConsentDecision(
    @CurrentWebSession() session: VerifiedWebSession,
    @Param('resumeId') resumeId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): ConsentDecisionResponse {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const parsed = consentDecisionInputSchema.parse(body);
      return this.oauthService.submitConsentDecision(resumeId, parsed.decision, session);
    } catch (error) {
      mapMcpErrorToHttp(error);
    }
  }
}
