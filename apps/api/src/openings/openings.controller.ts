import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  openingsFilterSchema,
  parseRecordId,
  parseSnapshotId,
  type AuthenticatedParticipant,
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
import { ZodError } from 'zod';
import { CurrentParticipant, WebSessionGuard } from '../identity/index.js';
import { OpeningsService } from './openings.service.js';
import { OpeningsError } from './ports.js';

function toPlainValidationMessage(error: ZodError): string {
  const firstCustom = error.issues.find(
    (issue) =>
      issue.code === 'custom' &&
      issue.message.trim().length > 0 &&
      issue.message.length <= 200 &&
      !issue.message.includes('{') &&
      !issue.message.includes('['),
  );
  return firstCustom?.message ?? 'Check your request details and try again.';
}

function mapError(error: unknown): never {
  if (error instanceof HttpException) {
    throw error;
  }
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
        message: toPlainValidationMessage(error),
      },
      HttpStatus.BAD_REQUEST,
    );
  }
  throw error;
}

@Controller('openings')
@UseGuards(WebSessionGuard)
export class OpeningsController {
  public constructor(private readonly openings: OpeningsService) {}

  @Get()
  public listOpenings(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Query('filter') rawFilter?: string,
  ): OpeningListResponse {
    try {
      const { filter } = openingsFilterSchema.parse({ filter: rawFilter });
      return this.openings.listOpenings(participant, filter);
    } catch (error) {
      mapError(error);
    }
  }

  @Get('dismissed')
  public listDismissed(
    @CurrentParticipant() participant: AuthenticatedParticipant,
  ): DismissedOpeningsResponse {
    try {
      return this.openings.listDismissedOpenings(participant);
    } catch (error) {
      mapError(error);
    }
  }

  @Post('search')
  @HttpCode(HttpStatus.OK)
  public searchOpenings(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Body() body: SearchOpeningsInput,
  ): SearchOpeningsResult {
    try {
      return this.openings.searchAndSaveOpenings(participant, body);
    } catch (error) {
      mapError(error);
    }
  }

  @Post('snapshots')
  @HttpCode(HttpStatus.CREATED)
  public createSnapshot(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Body() body: CreateReadySetSnapshotInput,
  ): ReadySetSnapshot {
    try {
      return this.openings.createReadySetSnapshot(participant, body);
    } catch (error) {
      mapError(error);
    }
  }

  @Get('snapshots/:snapshotId')
  public getSnapshot(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('snapshotId') rawSnapshotId: string,
  ): ReadySetSnapshot {
    try {
      const snapshotId = parseSnapshotId(rawSnapshotId);
      return this.openings.getReadySetSnapshot(participant, snapshotId);
    } catch (error) {
      mapError(error);
    }
  }

  @Post('snapshots/:snapshotId/items')
  @HttpCode(HttpStatus.OK)
  public updateSnapshotItem(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('snapshotId') rawSnapshotId: string,
    @Body() body: UpdateSnapshotItemInput,
  ): ReadySetSnapshot {
    try {
      const snapshotId = parseSnapshotId(rawSnapshotId);
      return this.openings.updateReadySetSnapshotItem(participant, snapshotId, body);
    } catch (error) {
      mapError(error);
    }
  }

  @Post('snapshots/:snapshotId/finalize')
  @HttpCode(HttpStatus.OK)
  public finalizeSnapshot(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('snapshotId') rawSnapshotId: string,
    @Body() body: FinalizeReadySetSnapshotInput,
  ): ReadySetSnapshot {
    try {
      const snapshotId = parseSnapshotId(rawSnapshotId);
      return this.openings.finalizeReadySetSnapshot(participant, snapshotId, body);
    } catch (error) {
      mapError(error);
    }
  }

  @Get(':recordId')
  public getDetail(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('recordId') rawRecordId: string,
  ): OpeningItem {
    try {
      const recordId = parseRecordId(rawRecordId);
      return this.openings.getOpeningDetail(participant, recordId);
    } catch (error) {
      mapError(error);
    }
  }

  @Post(':recordId/recheck')
  @HttpCode(HttpStatus.OK)
  public recheckOpening(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('recordId') rawRecordId: string,
    @Body() body: OpeningMutationInput,
  ): OpeningItem {
    try {
      const recordId = parseRecordId(rawRecordId);
      return this.openings.recheckOpening(participant, recordId, body);
    } catch (error) {
      mapError(error);
    }
  }

  @Post(':recordId/dismiss')
  @HttpCode(HttpStatus.OK)
  public dismissOpening(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('recordId') rawRecordId: string,
    @Body() body: OpeningMutationInput,
  ): OpeningItem {
    try {
      const recordId = parseRecordId(rawRecordId);
      return this.openings.dismissOpening(participant, recordId, body);
    } catch (error) {
      mapError(error);
    }
  }

  @Post(':recordId/restore')
  @HttpCode(HttpStatus.OK)
  public restoreOpening(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('recordId') rawRecordId: string,
    @Body() body: OpeningMutationInput,
  ): OpeningItem {
    try {
      const recordId = parseRecordId(rawRecordId);
      return this.openings.restoreOpening(participant, recordId, body);
    } catch (error) {
      mapError(error);
    }
  }
}
