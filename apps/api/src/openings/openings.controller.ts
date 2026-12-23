import {
  Body,
  Controller,
  Get,
  HttpException,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  openingsFilterSchema,
  parseRecordId,
  parseSnapshotId,
  type CreateReadySetSnapshotInput,
  type DismissedOpeningsResponse,
  type FinalizeReadySetSnapshotInput,
  type OpeningItem,
  type OpeningListResponse,
  type OpeningMutationInput,
  type ReadySetSnapshot,
  type SearchOpeningsInput,
  type SearchOpeningsResult,
  type UpdateSnapshotItemInput,
} from '@tapjob/shared';
import type { Request } from 'express';
import { ZodError } from 'zod';
import { OpeningsService } from './openings.service.js';
import {
  OPENINGS_IDENTITY_RESOLVER,
  OpeningsError,
  type OpeningsIdentityPort,
} from './ports.js';

function mapError(error: unknown): never {
  if (error instanceof OpeningsError) {
    throw new HttpException(
      {
        code: error.code,
        message: error.message,
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
      error.httpStatus,
    );
  }
  if (error instanceof ZodError) {
    throw new HttpException(
      {
        code: 'VALIDATION_ERROR',
        message: error.message,
      },
      400,
    );
  }
  throw error;
}

@Controller('openings')
export class OpeningsController {
  public constructor(
    private readonly openings: OpeningsService,
    @Inject(OPENINGS_IDENTITY_RESOLVER)
    private readonly identityResolver: OpeningsIdentityPort,
  ) {}

  @Get()
  public listOpenings(
    @Req() request: Request,
    @Query('filter') rawFilter?: string,
  ): OpeningListResponse {
    try {
      const participant = this.identityResolver.resolveParticipant(request);
      const { filter } = openingsFilterSchema.parse({ filter: rawFilter });
      return this.openings.listOpenings(participant, filter);
    } catch (error) {
      mapError(error);
    }
  }

  @Get('dismissed')
  public listDismissed(@Req() request: Request): DismissedOpeningsResponse {
    try {
      const participant = this.identityResolver.resolveParticipant(request);
      return this.openings.listDismissedOpenings(participant);
    } catch (error) {
      mapError(error);
    }
  }

  @Post('search')
  public searchOpenings(
    @Req() request: Request,
    @Body() body: SearchOpeningsInput,
  ): SearchOpeningsResult {
    try {
      const participant = this.identityResolver.resolveParticipant(request);
      return this.openings.searchAndSaveOpenings(participant, body);
    } catch (error) {
      mapError(error);
    }
  }

  @Post('snapshots')
  public createSnapshot(
    @Req() request: Request,
    @Body() body: CreateReadySetSnapshotInput,
  ): ReadySetSnapshot {
    try {
      const participant = this.identityResolver.resolveParticipant(request);
      return this.openings.createReadySetSnapshot(participant, body);
    } catch (error) {
      mapError(error);
    }
  }

  @Get('snapshots/:snapshotId')
  public getSnapshot(
    @Req() request: Request,
    @Param('snapshotId') rawSnapshotId: string,
  ): ReadySetSnapshot {
    try {
      const participant = this.identityResolver.resolveParticipant(request);
      const snapshotId = parseSnapshotId(rawSnapshotId);
      return this.openings.getReadySetSnapshot(participant, snapshotId);
    } catch (error) {
      mapError(error);
    }
  }

  @Post('snapshots/:snapshotId/items')
  public updateSnapshotItem(
    @Req() request: Request,
    @Param('snapshotId') rawSnapshotId: string,
    @Body() body: UpdateSnapshotItemInput,
  ): ReadySetSnapshot {
    try {
      const participant = this.identityResolver.resolveParticipant(request);
      const snapshotId = parseSnapshotId(rawSnapshotId);
      return this.openings.updateReadySetSnapshotItem(participant, snapshotId, body);
    } catch (error) {
      mapError(error);
    }
  }

  @Post('snapshots/:snapshotId/finalize')
  public finalizeSnapshot(
    @Req() request: Request,
    @Param('snapshotId') rawSnapshotId: string,
    @Body() body: FinalizeReadySetSnapshotInput,
  ): ReadySetSnapshot {
    try {
      const participant = this.identityResolver.resolveParticipant(request);
      const snapshotId = parseSnapshotId(rawSnapshotId);
      return this.openings.finalizeReadySetSnapshot(participant, snapshotId, body);
    } catch (error) {
      mapError(error);
    }
  }

  @Get(':recordId')
  public getDetail(
    @Req() request: Request,
    @Param('recordId') rawRecordId: string,
  ): OpeningItem {
    try {
      const participant = this.identityResolver.resolveParticipant(request);
      const recordId = parseRecordId(rawRecordId);
      return this.openings.getOpeningDetail(participant, recordId);
    } catch (error) {
      mapError(error);
    }
  }

  @Post(':recordId/recheck')
  public recheckOpening(
    @Req() request: Request,
    @Param('recordId') rawRecordId: string,
    @Body() body: OpeningMutationInput,
  ): OpeningItem {
    try {
      const participant = this.identityResolver.resolveParticipant(request);
      const recordId = parseRecordId(rawRecordId);
      return this.openings.recheckOpening(participant, recordId, body);
    } catch (error) {
      mapError(error);
    }
  }

  @Post(':recordId/dismiss')
  public dismissOpening(
    @Req() request: Request,
    @Param('recordId') rawRecordId: string,
    @Body() body: OpeningMutationInput,
  ): OpeningItem {
    try {
      const participant = this.identityResolver.resolveParticipant(request);
      const recordId = parseRecordId(rawRecordId);
      return this.openings.dismissOpening(participant, recordId, body);
    } catch (error) {
      mapError(error);
    }
  }

  @Post(':recordId/restore')
  public restoreOpening(
    @Req() request: Request,
    @Param('recordId') rawRecordId: string,
    @Body() body: OpeningMutationInput,
  ): OpeningItem {
    try {
      const participant = this.identityResolver.resolveParticipant(request);
      const recordId = parseRecordId(rawRecordId);
      return this.openings.restoreOpening(participant, recordId, body);
    } catch (error) {
      mapError(error);
    }
  }
}
