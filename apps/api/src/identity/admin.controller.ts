import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  createInvitationInputSchema,
  createInvitationResponseSchema,
  operatorAccountsListResponseSchema,
  operatorAccountViewSchema,
  operatorInvitationsListResponseSchema,
  operatorInvitationViewSchema,
  parseInvitationId,
  parseParticipantId,
  updateAccountStatusInputSchema,
  type AuthenticatedParticipant,
  type CreateInvitationResponse,
  type OperatorAccountsListResponse,
  type OperatorAccountView,
  type OperatorInvitationsListResponse,
  type OperatorInvitationView,
} from '@tapjob/shared';
import type { Response } from 'express';
import { ZodError } from 'zod';
import { IdentityService } from './identity.service.js';
import { IdentityError } from './identity.types.js';
import { CurrentParticipant, OperatorGuard, WebSessionGuard } from './web-session.guard.js';

function mapAdminError(error: unknown): never {
  if (error instanceof ZodError) {
    throw new BadRequestException(error.message);
  }
  if (error instanceof IdentityError) {
    switch (error.code) {
      case 'VALIDATION_ERROR':
      case 'SELF_DISABLE_FORBIDDEN':
        throw new BadRequestException(error.message);
      case 'FORBIDDEN':
        throw new ForbiddenException(error.message);
      case 'NOT_FOUND':
        throw new NotFoundException(error.message);
      case 'INVITATION_USED':
        throw new ConflictException(error.message);
      default:
        throw new BadRequestException(error.message);
    }
  }
  throw error;
}

/**
 * Operator-only administration limited strictly to accounts and invitations
 * (Iteration 1 Decision 4). Exposes zero participant search, job, application,
 * or saved-answer data.
 */
@Controller('admin')
@UseGuards(WebSessionGuard, OperatorGuard)
export class AdminController {
  public constructor(
    @Inject(IdentityService)
    private readonly identityService: IdentityService,
  ) {}

  @Get('accounts')
  public listAccounts(
    @CurrentParticipant() actor: AuthenticatedParticipant,
    @Res({ passthrough: true }) res: Response,
  ): OperatorAccountsListResponse {
    res.setHeader('Cache-Control', 'no-store');
    try {
      return operatorAccountsListResponseSchema.parse({
        accounts: this.identityService.listAccounts(actor),
      });
    } catch (error) {
      mapAdminError(error);
    }
  }

  @Patch('accounts/:participantId')
  public updateAccountStatus(
    @CurrentParticipant() actor: AuthenticatedParticipant,
    @Param('participantId') rawParticipantId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): OperatorAccountView {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const participantId = parseParticipantId(rawParticipantId);
      const input = updateAccountStatusInputSchema.parse(body);
      return operatorAccountViewSchema.parse(
        this.identityService.setAccountStatus(actor, participantId, input.status),
      );
    } catch (error) {
      mapAdminError(error);
    }
  }

  @Get('invitations')
  public listInvitations(
    @CurrentParticipant() actor: AuthenticatedParticipant,
    @Res({ passthrough: true }) res: Response,
  ): OperatorInvitationsListResponse {
    res.setHeader('Cache-Control', 'no-store');
    try {
      return operatorInvitationsListResponseSchema.parse({
        invitations: this.identityService.listInvitations(actor),
      });
    } catch (error) {
      mapAdminError(error);
    }
  }

  @Post('invitations')
  public createInvitation(
    @CurrentParticipant() actor: AuthenticatedParticipant,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): CreateInvitationResponse {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const input = createInvitationInputSchema.parse(body ?? {});
      const created = this.identityService.createInvitation(actor, input);
      return createInvitationResponseSchema.parse({
        invitation: created.invitation,
        invitePath: created.rawToken !== null ? `/invite/${created.rawToken}` : null,
        replayed: created.replayed,
      });
    } catch (error) {
      mapAdminError(error);
    }
  }

  @Post('invitations/:invitationId/revoke')
  @HttpCode(200)
  public revokeInvitation(
    @CurrentParticipant() actor: AuthenticatedParticipant,
    @Param('invitationId') rawInvitationId: string,
    @Res({ passthrough: true }) res: Response,
  ): OperatorInvitationView {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const invitationId = parseInvitationId(rawInvitationId);
      return operatorInvitationViewSchema.parse(
        this.identityService.revokeInvitation(actor, invitationId),
      );
    } catch (error) {
      mapAdminError(error);
    }
  }
}
