import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  parseRecordId,
  type ApplicationRecord,
  type AuthenticatedParticipant,
} from '@tapjob/shared';
import type { Response } from 'express';
import { ZodError } from 'zod';
import { RecordsService } from '../records/index.js';
import { CurrentParticipant, WebSessionGuard } from './web-session.guard.js';

/**
 * Private owner-scoped records read boundary backed by the verified session
 * participant. Even operators only ever see their own participantId scope,
 * never another participant's search data.
 */
@Controller('me/records')
@UseGuards(WebSessionGuard)
export class MeRecordsController {
  public constructor(
    @Inject(RecordsService)
    private readonly recordsService: RecordsService,
  ) {}

  @Get()
  public listMyRecords(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Res({ passthrough: true }) res: Response,
  ): { readonly records: ApplicationRecord[] } {
    res.setHeader('Cache-Control', 'no-store');
    return {
      records: this.recordsService.listRecords(participant.participantId),
    };
  }

  @Get(':recordId')
  public getMyRecord(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('recordId') rawRecordId: string,
    @Res({ passthrough: true }) res: Response,
  ): { readonly record: ApplicationRecord } {
    res.setHeader('Cache-Control', 'no-store');
    let recordId;
    try {
      recordId = parseRecordId(rawRecordId);
    } catch (error) {
      if (error instanceof ZodError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }

    const record = this.recordsService.getRecordById(participant.participantId, recordId);
    if (record === null) {
      throw new NotFoundException('Record was not found.');
    }
    return { record };
  }
}
