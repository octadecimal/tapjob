import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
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
  type DashboardOverviewResponse,
  type ResolveNeedsYouInput,
  type ResolveNeedsYouResponse,
} from '@tapjob/shared';
import type { Request } from 'express';
import { RecordStoreError } from '../records/index.js';
import { DashboardService } from './dashboard.service.js';
import {
  PARTICIPANT_CONTEXT_RESOLVER,
  type ParticipantContextResolver,
} from './participant-context.js';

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
export class DashboardController {
  public constructor(
    private readonly dashboardService: DashboardService,
    @Inject(PARTICIPANT_CONTEXT_RESOLVER)
    private readonly participantResolver: ParticipantContextResolver,
  ) {}

  @Get()
  public getOverview(@Req() req: Request): DashboardOverviewResponse {
    const participant = this.participantResolver.resolve(req);
    return parseDashboardOverviewResponse(this.dashboardService.getOverview(participant));
  }

  @Get('applications')
  public listApplications(
    @Req() req: Request,
    @Query('group') rawGroup?: string,
  ): ApplicationsListResponse {
    const participant = this.participantResolver.resolve(req);
    const { group } = applicationsFilterSchema.parse({ group: rawGroup });
    return parseApplicationsListResponse(
      this.dashboardService.listApplications(participant, group),
    );
  }

  @Get('applications/:recordId')
  public getApplicationDetail(
    @Req() req: Request,
    @Param('recordId') rawRecordId: string,
  ): ApplicationDetailResponse {
    const parsedId = recordIdSchema.safeParse(rawRecordId);
    if (!parsedId.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Invalid application reference',
      });
    }
    const participant = this.participantResolver.resolve(req);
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
  public resolveNeedsYou(
    @Req() req: Request,
    @Param('recordId') rawRecordId: string,
    @Body() body: ResolveNeedsYouInput,
  ): ResolveNeedsYouResponse {
    const parsedId = recordIdSchema.safeParse(rawRecordId);
    if (!parsedId.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Invalid application reference',
      });
    }
    const participant = this.participantResolver.resolve(req);
    try {
      const result = this.dashboardService.resolveNeedsYou(participant, parsedId.data, body);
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
