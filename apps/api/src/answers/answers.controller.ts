import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  answerMeaningKeySchema,
  type AnswerErrorCode,
  type AnswerMeaningKey,
  type AnswerOperationStatusResponse,
  type AuthenticatedParticipant,
  type DeleteSavedAnswerInput,
  type DeleteSavedAnswerResponse,
  type EditSavedAnswerInput,
  type EditSavedAnswerResponse,
  type ListSavedAnswersResponse,
  type ResolveAnswerInput,
  type ResolveAnswerResponse,
  type SavedAnswer,
  type SubmitAnswerInput,
  type SubmitAnswerResponse,
} from '@tapjob/shared';
import { CurrentParticipant, WebSessionGuard } from '../identity/index.js';
import { AnswerStoreError } from './answer-store.js';
import { AnswersService } from './answers.service.js';

function statusForErrorCode(code: AnswerErrorCode): HttpStatus {
  switch (code) {
    case 'UNAUTHORIZED':
      return HttpStatus.UNAUTHORIZED;
    case 'NOT_FOUND':
      return HttpStatus.NOT_FOUND;
    case 'STALE_REVISION':
    case 'STALE_REPLAY':
    case 'IDEMPOTENCY_CONFLICT':
      return HttpStatus.CONFLICT;
    case 'SENSITIVE_REJECTED':
    case 'QUESTION_REQUIRES_CLARIFICATION':
    case 'CONFIRMATION_REQUIRED':
      return HttpStatus.UNPROCESSABLE_ENTITY;
    case 'VALIDATION_ERROR':
      return HttpStatus.BAD_REQUEST;
  }
}

function toHttpException(error: unknown): HttpException {
  if (error instanceof HttpException) {
    return error;
  }
  if (error instanceof AnswerStoreError) {
    return new HttpException(
      {
        error: error.code,
        message: error.message,
      },
      statusForErrorCode(error.code),
    );
  }
  return new HttpException(
    {
      error: 'INTERNAL_ERROR',
      message: 'Unable to process saved answer request.',
    },
    HttpStatus.INTERNAL_SERVER_ERROR,
  );
}

function parseMeaningParam(raw: string): AnswerMeaningKey {
  const parsed = answerMeaningKeySchema.safeParse(raw);
  if (!parsed.success) {
    throw new AnswerStoreError('NOT_FOUND', 'Saved answer meaning was not found.');
  }
  return parsed.data;
}

@Controller('answers')
@UseGuards(WebSessionGuard)
export class AnswersController {
  public constructor(private readonly answersService: AnswersService) {}

  @Get()
  public listAnswers(
    @CurrentParticipant() participant: AuthenticatedParticipant,
  ): ListSavedAnswersResponse {
    try {
      return this.answersService.listSavedAnswers(participant.participantId);
    } catch (error) {
      throw toHttpException(error);
    }
  }

  @Get('operations/:operationKey')
  public getOperationStatus(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('operationKey') operationKey: string,
  ): AnswerOperationStatusResponse {
    try {
      return this.answersService.getOperationStatus(participant.participantId, operationKey);
    } catch (error) {
      throw toHttpException(error);
    }
  }

  @Get(':meaningKey')
  public getAnswer(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('meaningKey') rawMeaningKey: string,
  ): { readonly answer: SavedAnswer } {
    try {
      const meaningKey = parseMeaningParam(rawMeaningKey);
      const answer = this.answersService.getSavedAnswer(participant.participantId, meaningKey);
      if (answer === null) {
        throw new AnswerStoreError('NOT_FOUND', 'Saved answer was not found.');
      }
      return { answer };
    } catch (error) {
      throw toHttpException(error);
    }
  }

  @Post('resolve')
  @HttpCode(HttpStatus.OK)
  public resolveAnswer(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Body() body: ResolveAnswerInput,
  ): ResolveAnswerResponse {
    try {
      return this.answersService.resolveAnswerForQuestion(participant.participantId, body);
    } catch (error) {
      throw toHttpException(error);
    }
  }

  @Post('submit')
  @HttpCode(HttpStatus.OK)
  public submitAnswer(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Body() body: SubmitAnswerInput,
  ): SubmitAnswerResponse {
    try {
      return this.answersService.submitAnswer(participant.participantId, body);
    } catch (error) {
      throw toHttpException(error);
    }
  }

  @Patch(':meaningKey')
  public editAnswer(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('meaningKey') rawMeaningKey: string,
    @Body() body: EditSavedAnswerInput,
  ): EditSavedAnswerResponse {
    try {
      const meaningKey = parseMeaningParam(rawMeaningKey);
      return this.answersService.editSavedAnswer(participant.participantId, meaningKey, body);
    } catch (error) {
      throw toHttpException(error);
    }
  }

  @Delete(':meaningKey')
  public deleteAnswer(
    @CurrentParticipant() participant: AuthenticatedParticipant,
    @Param('meaningKey') rawMeaningKey: string,
    @Body() body: DeleteSavedAnswerInput,
  ): DeleteSavedAnswerResponse {
    try {
      const meaningKey = parseMeaningParam(rawMeaningKey);
      return this.answersService.deleteSavedAnswer(participant.participantId, meaningKey, body);
    } catch (error) {
      throw toHttpException(error);
    }
  }
}
