import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  applicationsFilterSchema,
  parseApplicationDetailResponse,
  parseApplicationsListResponse,
  parseDashboardOverviewResponse,
  parseResolveNeedsYouResponse,
  recordIdSchema,
  type ApplicationDetailResponse,
  type ApplicationsListResponse,
  type AuthenticatedParticipant,
  type DashboardOverviewResponse,
  type ResolveNeedsYouInput,
  type ResolveNeedsYouResponse,
} from '@tapjob/shared';
import type { Response } from 'express';
import { CurrentParticipant } from '../identity/index.js';
import { RecordStoreError } from '../records/index.js';
import { DashboardAuthGuard } from './dashboard-auth.guard.js';
import { DashboardService } from './dashboard.service.js';

function mapRecordError(error: unknown): never {
  if (error instanceof RecordStoreError) {
    switch (error.code) {
      case 'NOT_FOUND':
        throw new NotFoundException({ code: error.code, message: error.message });
      case 'VALIDATION_ERROR':
        throw new BadRequestException({ code: error.code, message: error.message });
      case 'STALE_REVISION':
      case 'INVALID_TRANSITION':
      case 'IDEMPOTENCY_CONFLICT':
      case 'DUPLICATE_POSTING':
      case 'DUPLICATE_EVENT_DEDUPE_KEY':
        throw new ConflictException({ code: error.code, message: error.message });
    }
  }
  throw error;
}

@Controller('dashboard')
@UseGuards(DashboardAuthGuard)
export class DashboardController {
  public constructor(private readonly dashboardService: DashboardService) {}

  @Get()
  public getOverview(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Res({ passthrough: true }) res: Response,
  ): DashboardOverviewResponse {
    res.setHeader('Cache-Control', 'no-store');
    return parseDashboardOverviewResponse(this.dashboardService.getOverview(participant));
  }

  @Get('applications')
  public listApplications(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Res({ passthrough: true }) res: Response,
    @Query('group') rawGroup?: string,
  ): ApplicationsListResponse {
    res.setHeader('Cache-Control', 'no-store');
    const { group } = applicationsFilterSchema.parse({ group: rawGroup });
    return parseApplicationsListResponse(
      this.dashboardService.listApplications(participant, group),
    );
  }

  @Get('applications/:recordId')
  public getApplicationDetail(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('recordId') rawRecordId: string,
    @Res({ passthrough: true }) res: Response,
  ): ApplicationDetailResponse {
    res.setHeader('Cache-Control', 'no-store');
    const parsedId = recordIdSchema.safeParse(rawRecordId);
    if (!parsedId.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Invalid application reference',
      });
    }
    try {
      return parseApplicationDetailResponse(
        this.dashboardService.getApplicationDetail(participant, parsedId.data),
      );
    } catch (error) {
      mapRecordError(error);
    }
  }

  @Post('needs-you/:recordId/resolve')
  @HttpCode(200)
  public async resolveNeedsYou(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('recordId') rawRecordId: string,
    @Body() body: ResolveNeedsYouInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ResolveNeedsYouResponse> {
    res.setHeader('Cache-Control', 'no-store');
    const parsedId = recordIdSchema.safeParse(rawRecordId);
    if (!parsedId.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Invalid application reference',
      });
    }
    try {
      const result = await this.dashboardService.resolveNeedsYou(participant, parsedId.data, body);
      return parseResolveNeedsYouResponse({
        record: result.record,
        event: result.event,
        replayed: result.replayed,
      });
    } catch (error) {
      mapRecordError(error);
    }
  }
}
