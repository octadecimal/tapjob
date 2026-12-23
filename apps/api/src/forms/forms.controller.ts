import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  parseFormAttemptId,
  parseRecordId,
  type AuthenticatedParticipant,
  type CancelFormAttemptInput,
  type CompleteSimulationInput,
  type FormAttemptMutationResponse,
  type FormAttemptView,
  type PauseFormAttemptInput,
  type RecordFormStatusResponse,
  type RestartFormAttemptInput,
  type ResumeFormAttemptInput,
  type StartFormAttemptInput,
  type VerifyFormReceiptInput,
} from '@tapjob/shared';
import type { Response } from 'express';
import { ZodError } from 'zod';
import { CurrentParticipant, WebSessionGuard } from '../identity/index.js';
import { FormAttemptService } from './form-attempt.service.js';
import { FormAttemptError } from './forms.types.js';

function mapFormErrorToHttp(error: unknown): never {
  if (error instanceof HttpException) {
    throw error;
  }
  if (error instanceof FormAttemptError) {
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
        message: error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '),
      },
      400,
    );
  }
  throw new HttpException(
    {
      code: 'INTERNAL_ERROR',
      message: error instanceof Error ? error.message : 'Unexpected form request error.',
    },
    500,
  );
}

@Controller('forms')
@UseGuards(WebSessionGuard)
export class FormsController {
  public constructor(
    @Inject(FormAttemptService)
    private readonly forms: FormAttemptService,
  ) {}

  @Get('records/:recordId')
  public async getRecordFormStatus(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('recordId') rawRecordId: string,
  ): Promise<RecordFormStatusResponse> {
    try {
      const recordId = parseRecordId(rawRecordId);
      return await this.forms.getRecordFormStatus(participant, recordId);
    } catch (error) {
      mapFormErrorToHttp(error);
    }
  }

  @Get('attempts/:attemptId')
  public async getAttempt(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('attemptId') rawAttemptId: string,
  ): Promise<FormAttemptView> {
    try {
      const attemptId = parseFormAttemptId(rawAttemptId);
      return await this.forms.getAttemptView(participant, attemptId);
    } catch (error) {
      mapFormErrorToHttp(error);
    }
  }

  @Get('attempts/:attemptId/original-pdf')
  public async getAttemptOriginalPdf(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('attemptId') rawAttemptId: string,
    @Res() res: Response,
  ): Promise<void> {
    let bytes: Buffer | undefined;
    try {
      const attemptId = parseFormAttemptId(rawAttemptId);
      const pdf = await this.forms.releasePinnedOriginalPdfForAttempt(participant, attemptId);
      bytes = pdf.bytes;
      const asciiFallback =
        pdf.metadata.fileName
          .normalize('NFKD')
          .replace(/[^\x20-\x7E]/g, '_')
          .replace(/["\\;\r\n]/g, '_')
          .trim() || 'resume.pdf';
      const encodedFilename = encodeURIComponent(pdf.metadata.fileName);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedFilename}`,
      );
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Tapjob-Resume-Id', pdf.metadata.id);
      res.setHeader('X-Tapjob-Resume-Sha256', pdf.metadata.sha256);
      res.status(200).send(bytes);
    } catch (error) {
      mapFormErrorToHttp(error);
    } finally {
      bytes?.fill(0);
    }
  }

  @Post('records/:recordId/start')
  @HttpCode(201)
  public async startAttempt(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('recordId') rawRecordId: string,
    @Body() body: StartFormAttemptInput,
  ): Promise<FormAttemptMutationResponse> {
    try {
      const recordId = parseRecordId(rawRecordId);
      return await this.forms.startAttempt(participant, recordId, body);
    } catch (error) {
      mapFormErrorToHttp(error);
    }
  }

  @Post('attempts/:attemptId/pause')
  @HttpCode(200)
  public pauseAttempt(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('attemptId') rawAttemptId: string,
    @Body() body: PauseFormAttemptInput,
  ): FormAttemptMutationResponse {
    try {
      const attemptId = parseFormAttemptId(rawAttemptId);
      return this.forms.pauseAttempt(participant, attemptId, body);
    } catch (error) {
      mapFormErrorToHttp(error);
    }
  }

  @Post('attempts/:attemptId/resume')
  @HttpCode(200)
  public async resumeAttempt(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('attemptId') rawAttemptId: string,
    @Body() body: ResumeFormAttemptInput,
  ): Promise<FormAttemptMutationResponse> {
    try {
      const attemptId = parseFormAttemptId(rawAttemptId);
      return await this.forms.resumePausedAttempt(participant, attemptId, body);
    } catch (error) {
      mapFormErrorToHttp(error);
    }
  }

  @Post('attempts/:attemptId/verify-receipt')
  @HttpCode(200)
  public async verifyReceipt(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('attemptId') rawAttemptId: string,
    @Body() body: VerifyFormReceiptInput,
  ): Promise<FormAttemptMutationResponse> {
    try {
      const attemptId = parseFormAttemptId(rawAttemptId);
      return await this.forms.verifyReceipt(participant, attemptId, body);
    } catch (error) {
      mapFormErrorToHttp(error);
    }
  }

  @Post('attempts/:attemptId/complete-simulation')
  @HttpCode(200)
  public async completeSimulation(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('attemptId') rawAttemptId: string,
    @Body() body: CompleteSimulationInput,
  ): Promise<FormAttemptMutationResponse> {
    try {
      const attemptId = parseFormAttemptId(rawAttemptId);
      return await this.forms.completeSimulation(participant, attemptId, body);
    } catch (error) {
      mapFormErrorToHttp(error);
    }
  }

  @Post('attempts/:attemptId/restart')
  @HttpCode(201)
  public async restartAttempt(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('attemptId') rawAttemptId: string,
    @Body() body: RestartFormAttemptInput,
  ): Promise<FormAttemptMutationResponse> {
    try {
      const attemptId = parseFormAttemptId(rawAttemptId);
      return await this.forms.restartAttempt(participant, attemptId, body);
    } catch (error) {
      mapFormErrorToHttp(error);
    }
  }

  @Post('attempts/:attemptId/cancel')
  @HttpCode(200)
  public async cancelAttempt(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('attemptId') rawAttemptId: string,
    @Body() body: CancelFormAttemptInput,
  ): Promise<FormAttemptMutationResponse> {
    try {
      const attemptId = parseFormAttemptId(rawAttemptId);
      return await this.forms.cancelAttempt(participant, attemptId, body);
    } catch (error) {
      mapFormErrorToHttp(error);
    }
  }
}
