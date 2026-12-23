import {
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  MAX_RESUME_PDF_BYTES,
  operationKeySchema,
  profileAccountSummarySchema,
  profileMutationResponseSchema,
  profileResponseSchema,
  profileWizardStepSchema,
  saveProfileStepInputSchema,
  type ApiProfileError,
  type ProfileErrorCode,
  type ProfileMutationResponse,
  type ProfileResponse,
} from '@tapjob/shared';
import type { Request } from 'express';
import { z } from 'zod';
import {
  CurrentWebSession,
  type VerifiedWebSession,
  WebSessionGuard,
} from '../identity/index.js';
import { normalizeContentType } from './pdf-validation.js';
import { ProfileStoreError } from './profile-store.js';
import { ProfileService } from './profile.service.js';

const HARD_STREAM_ABORT_BYTES = MAX_RESUME_PDF_BYTES * 2;

function toHttpStatus(code: ProfileErrorCode): HttpStatus {
  switch (code) {
    case 'UNAUTHORIZED':
      return HttpStatus.UNAUTHORIZED;
    case 'FORBIDDEN':
      return HttpStatus.FORBIDDEN;
    case 'NOT_FOUND':
      return HttpStatus.NOT_FOUND;
    case 'STALE_REVISION':
    case 'IDEMPOTENCY_CONFLICT':
    case 'RESUME_VERSION_MISMATCH':
      return HttpStatus.CONFLICT;
    case 'PDF_TOO_LARGE':
      return HttpStatus.PAYLOAD_TOO_LARGE;
    case 'VALIDATION_ERROR':
    case 'INVALID_PDF':
      return HttpStatus.BAD_REQUEST;
  }
}

function throwProfileHttpError(error: unknown): never {
  if (error instanceof HttpException) {
    throw error;
  }
  if (error instanceof ProfileStoreError) {
    const body: ApiProfileError = {
      code: error.code,
      message: error.message,
      ...(error.fieldErrors !== undefined ? { fieldErrors: { ...error.fieldErrors } } : {}),
    };
    throw new HttpException(body, toHttpStatus(error.code));
  }
  throw error;
}

function buildAccountSummary(session: VerifiedWebSession) {
  return profileAccountSummarySchema.parse({
    participantId: session.participant.participantId,
    email: session.email,
    displayName: session.participant.displayName ?? null,
  });
}

function parseOptionalExpectedRevision(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  if (!/^\d+$/.test(raw.trim())) {
    throw new ProfileStoreError('VALIDATION_ERROR', 'Invalid expected revision header.');
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ProfileStoreError('VALIDATION_ERROR', 'Invalid expected revision header.');
  }
  return value;
}

function decodeHeaderFilename(raw: string | undefined): string {
  if (raw === undefined || raw.trim().length === 0) {
    throw new ProfileStoreError('INVALID_PDF', 'Choose a PDF file with a valid file name.');
  }
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new ProfileStoreError('INVALID_PDF', 'The uploaded file name could not be read.');
  }
}

function readBoundedRawBody(req: Request, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let tooLarge = false;

    const declaredLength = req.header('content-length');
    if (declaredLength !== undefined && /^\d+$/.test(declaredLength.trim())) {
      const parsedLength = Number(declaredLength.trim());
      if (parsedLength > maxBytes) {
        tooLarge = true;
      }
    }

    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('close', onClose);
      req.off('aborted', onAborted);
      req.off('error', onError);
    };

    const settleReject = (error: ProfileStoreError) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(error);
    };

    const settleResolve = (buf: Buffer) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(buf);
    };

    const onData = (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (tooLarge || totalBytes > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        if (totalBytes > HARD_STREAM_ABORT_BYTES) {
          req.destroy();
          settleReject(
            new ProfileStoreError(
              'PDF_TOO_LARGE',
              'This PDF is too large. Choose a file that is 5 MB or smaller.',
            ),
          );
        }
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (tooLarge) {
        settleReject(
          new ProfileStoreError(
            'PDF_TOO_LARGE',
            'This PDF is too large. Choose a file that is 5 MB or smaller.',
          ),
        );
        return;
      }
      settleResolve(Buffer.concat(chunks, totalBytes));
    };

    const onAborted = () => {
      settleReject(new ProfileStoreError('INVALID_PDF', 'The upload was interrupted. Try again.'));
    };

    const onClose = () => {
      if (!req.complete) {
        settleReject(
          new ProfileStoreError('INVALID_PDF', 'The upload was interrupted. Try again.'),
        );
      }
    };

    const onError = () => {
      if (tooLarge) {
        settleReject(
          new ProfileStoreError(
            'PDF_TOO_LARGE',
            'This PDF is too large. Choose a file that is 5 MB or smaller.',
          ),
        );
        return;
      }
      settleReject(
        new ProfileStoreError('INVALID_PDF', 'Could not read the uploaded file. Try again.'),
      );
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('close', onClose);
    req.on('aborted', onAborted);
    req.on('error', onError);

    if (tooLarge) {
      req.resume();
    }
  });
}

@Controller('profile')
@UseGuards(WebSessionGuard)
export class ProfileController {
  public constructor(private readonly profileService: ProfileService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  public getProfile(@CurrentWebSession() session: VerifiedWebSession): ProfileResponse {
    try {
      const profile = this.profileService.getProfileOrDefault(session.participant.participantId);
      return profileResponseSchema.parse({
        profile,
        account: buildAccountSummary(session),
      });
    } catch (error) {
      throwProfileHttpError(error);
    }
  }

  @Put('steps/:step')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  public saveStep(
    @CurrentWebSession() session: VerifiedWebSession,
    @Req() req: Request,
    @Param('step') rawStep: string,
  ): ProfileMutationResponse {
    try {
      const parsedStep = profileWizardStepSchema.safeParse(rawStep);
      if (!parsedStep.success) {
        throw new ProfileStoreError('NOT_FOUND', `Unknown profile step: ${rawStep}`);
      }

      const parsedBody = z.record(z.string(), z.unknown()).safeParse(req.body);
      if (!parsedBody.success) {
        throw new ProfileStoreError('VALIDATION_ERROR', 'Request body must be a JSON object.');
      }

      if (parsedBody.data.step !== undefined && parsedBody.data.step !== parsedStep.data) {
        throw new ProfileStoreError('VALIDATION_ERROR', 'Step in request body must match URL.');
      }

      const parsedInput = saveProfileStepInputSchema.safeParse({
        ...parsedBody.data,
        step: parsedStep.data,
      });
      if (!parsedInput.success) {
        const fieldErrors: Record<string, string> = {};
        for (const issue of parsedInput.error.issues) {
          const key = issue.path.length > 0 ? String(issue.path[0]) : 'form';
          fieldErrors[key] ??= issue.message;
        }
        const firstMessage = Object.values(fieldErrors)[0] ?? 'Check the highlighted fields.';
        throw new ProfileStoreError('VALIDATION_ERROR', firstMessage, fieldErrors);
      }

      const result = this.profileService.saveStep(
        session.participant.participantId,
        parsedInput.data,
      );
      return profileMutationResponseSchema.parse({
        profile: result.profile,
        account: buildAccountSummary(session),
        replayed: result.replayed,
      });
    } catch (error) {
      throwProfileHttpError(error);
    }
  }

  @Post('resume')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  public async uploadResume(
    @CurrentWebSession() session: VerifiedWebSession,
    @Req() req: Request,
  ): Promise<ProfileMutationResponse> {
    try {
      const contentType = req.header('content-type');
      if (normalizeContentType(contentType) !== 'application/pdf') {
        throw new ProfileStoreError(
          'INVALID_PDF',
          'Choose a PDF file (.pdf). Other file types are not accepted.',
        );
      }

      const fileName = decodeHeaderFilename(req.header('x-tapjob-filename'));
      const rawOperationKey = req.header('x-tapjob-operation-key');
      const parsedOpKey = operationKeySchema.safeParse(rawOperationKey);
      if (!parsedOpKey.success) {
        throw new ProfileStoreError('VALIDATION_ERROR', 'Missing or invalid operation key.');
      }

      const expectedRevision = parseOptionalExpectedRevision(
        req.header('x-tapjob-expected-revision'),
      );
      const rawMode = req.header('x-tapjob-mode')?.trim();
      const mode: 'setup' | 'edit' =
        rawMode === undefined || rawMode.length === 0 || rawMode === 'setup'
          ? 'setup'
          : rawMode === 'edit'
            ? 'edit'
            : (() => {
                throw new ProfileStoreError('VALIDATION_ERROR', 'Invalid profile mode header.');
              })();

      const bytes = await readBoundedRawBody(req, MAX_RESUME_PDF_BYTES);
      const result = this.profileService.uploadResumePdf(session.participant.participantId, {
        fileName,
        contentType,
        bytes,
        operationKey: parsedOpKey.data,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        mode,
      });

      return profileMutationResponseSchema.parse({
        profile: result.profile,
        account: buildAccountSummary(session),
        replayed: result.replayed,
      });
    } catch (error) {
      throwProfileHttpError(error);
    }
  }

  @Delete('resume')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  public deleteResume(
    @CurrentWebSession() session: VerifiedWebSession,
    @Req() req: Request,
  ): ProfileMutationResponse {
    try {
      const rawOperationKey = req.header('x-tapjob-operation-key');
      const parsedOpKey = operationKeySchema.safeParse(rawOperationKey);
      if (!parsedOpKey.success) {
        throw new ProfileStoreError('VALIDATION_ERROR', 'Missing or invalid operation key.');
      }

      const expectedRevision = parseOptionalExpectedRevision(
        req.header('x-tapjob-expected-revision'),
      );

      const result = this.profileService.deleteResumePdf(session.participant.participantId, {
        operationKey: parsedOpKey.data,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      });

      return profileMutationResponseSchema.parse({
        profile: result.profile,
        account: buildAccountSummary(session),
        replayed: result.replayed,
      });
    } catch (error) {
      throwProfileHttpError(error);
    }
  }
}
