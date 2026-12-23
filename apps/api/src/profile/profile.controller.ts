import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Param,
  Post,
  Put,
  Req,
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
import { normalizeContentType } from './pdf-validation.js';
import {
  PROFILE_IDENTITY_RESOLVER,
  type ProfileIdentityResolver,
  type ProfileRequestActor,
} from './profile-auth.js';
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

function buildAccountSummary(actor: ProfileRequestActor) {
  return profileAccountSummarySchema.parse({
    participantId: actor.participantId,
    email: actor.email ?? null,
    displayName: actor.displayName ?? null,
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
  const declaredLength = req.header('content-length');
  if (declaredLength !== undefined && /^\d+$/.test(declaredLength.trim())) {
    const parsedLength = Number(declaredLength.trim());
    if (parsedLength > maxBytes) {
      return new Promise((_, reject) => {
        let drained = 0;
        req.on('data', (chunk: Buffer) => {
          drained += chunk.byteLength;
          if (drained > HARD_STREAM_ABORT_BYTES) {
            req.destroy();
          }
        });
        req.on('end', () => {
          reject(
            new ProfileStoreError(
              'PDF_TOO_LARGE',
              'This PDF is too large. Choose a file that is 5 MB or smaller.',
            ),
          );
        });
        req.on('error', () => {
          reject(
            new ProfileStoreError(
              'PDF_TOO_LARGE',
              'This PDF is too large. Choose a file that is 5 MB or smaller.',
            ),
          );
        });
        req.resume();
      });
    }
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let tooLarge = false;

    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        if (totalBytes > HARD_STREAM_ABORT_BYTES) {
          req.destroy();
          reject(
            new ProfileStoreError(
              'PDF_TOO_LARGE',
              'This PDF is too large. Choose a file that is 5 MB or smaller.',
            ),
          );
        }
        return;
      }
      if (!tooLarge) {
        chunks.push(buf);
      }
    });

    req.on('end', () => {
      if (tooLarge) {
        reject(
          new ProfileStoreError(
            'PDF_TOO_LARGE',
            'This PDF is too large. Choose a file that is 5 MB or smaller.',
          ),
        );
        return;
      }
      resolve(Buffer.concat(chunks, totalBytes));
    });

    req.on('aborted', () => {
      reject(new ProfileStoreError('INVALID_PDF', 'The upload was interrupted. Try again.'));
    });

    req.on('error', () => {
      reject(new ProfileStoreError('INVALID_PDF', 'Could not read the uploaded file. Try again.'));
    });
  });
}

@Controller('profile')
export class ProfileController {
  public constructor(
    private readonly profileService: ProfileService,
    @Inject(PROFILE_IDENTITY_RESOLVER)
    private readonly identityResolver: ProfileIdentityResolver,
  ) {}

  private requireActor(req: Request): ProfileRequestActor {
    const actor = this.identityResolver.resolve(req);
    if (actor === null) {
      throwProfileHttpError(
        new ProfileStoreError('UNAUTHORIZED', 'Sign in to view or edit your profile.'),
      );
    }
    return actor;
  }

  @Get()
  public getProfile(@Req() req: Request): ProfileResponse {
    try {
      const actor = this.requireActor(req);
      const profile = this.profileService.getProfileOrDefault(actor.participantId);
      return profileResponseSchema.parse({
        profile,
        account: buildAccountSummary(actor),
      });
    } catch (error) {
      throwProfileHttpError(error);
    }
  }

  @Put('steps/:step')
  @HttpCode(HttpStatus.OK)
  public saveStep(
    @Req() req: Request,
    @Param('step') rawStep: string,
  ): ProfileMutationResponse {
    try {
      const actor = this.requireActor(req);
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

      const result = this.profileService.saveStep(actor.participantId, parsedInput.data);
      return profileMutationResponseSchema.parse({
        profile: result.profile,
        account: buildAccountSummary(actor),
        replayed: result.replayed,
      });
    } catch (error) {
      throwProfileHttpError(error);
    }
  }

  @Post('resume')
  @HttpCode(HttpStatus.OK)
  public async uploadResume(@Req() req: Request): Promise<ProfileMutationResponse> {
    try {
      const actor = this.requireActor(req);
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
      const result = this.profileService.uploadResumePdf(actor.participantId, {
        fileName,
        contentType,
        bytes,
        operationKey: parsedOpKey.data,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        mode,
      });

      return profileMutationResponseSchema.parse({
        profile: result.profile,
        account: buildAccountSummary(actor),
        replayed: result.replayed,
      });
    } catch (error) {
      throwProfileHttpError(error);
    }
  }

  @Delete('resume')
  @HttpCode(HttpStatus.OK)
  public deleteResume(@Req() req: Request): ProfileMutationResponse {
    try {
      const actor = this.requireActor(req);
      const rawOperationKey = req.header('x-tapjob-operation-key');
      const parsedOpKey = operationKeySchema.safeParse(rawOperationKey);
      if (!parsedOpKey.success) {
        throw new ProfileStoreError('VALIDATION_ERROR', 'Missing or invalid operation key.');
      }

      const expectedRevision = parseOptionalExpectedRevision(
        req.header('x-tapjob-expected-revision'),
      );

      const result = this.profileService.deleteResumePdf(actor.participantId, {
        operationKey: parsedOpKey.data,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      });

      return profileMutationResponseSchema.parse({
        profile: result.profile,
        account: buildAccountSummary(actor),
        replayed: result.replayed,
      });
    } catch (error) {
      throwProfileHttpError(error);
    }
  }
}
