import busboy from 'busboy';
import { type Request as ExpressRequest } from 'express';
import {
  MAX_FIELD_BYTES,
  MAX_PDF_BYTES,
  ORDINARY_FIELD_NAMES,
  ReceiverError,
  type FormRetryDraft,
  type OrdinaryFields,
} from './contracts.js';
import { type UploadedPdfInput } from './store.js';

const ALLOWED_TEXT_FIELDS = new Set<string>(['attemptRef', ...ORDINARY_FIELD_NAMES]);

export interface ParsedMultipartApplication {
  readonly attemptRef: string;
  readonly fields: Record<string, string>;
  readonly file: UploadedPdfInput | undefined;
  readonly release: () => void;
}

export function extractPermittedDraft(fields: Record<string, string>): Partial<OrdinaryFields> {
  const draft: Partial<Record<keyof OrdinaryFields, string>> = {};
  for (const key of ORDINARY_FIELD_NAMES) {
    const val = fields[key];
    if (typeof val === 'string') {
      draft[key] = val;
    }
  }
  return draft;
}

function validateFilename(rawFilename: string | undefined):
  | { readonly ok: true; readonly filename: string }
  | { readonly ok: false; readonly error: ReceiverError } {
  if (typeof rawFilename !== 'string') {
    return {
      ok: false,
      error: new ReceiverError('MISSING_FILE', 400, 'Attach the synthetic PDF resume file.'),
    };
  }
  const trimmed = rawFilename.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: new ReceiverError('MISSING_FILE', 400, 'Attach the synthetic PDF resume file.'),
    };
  }
  if (trimmed.length > 180 || trimmed.includes('/') || trimmed.includes('\\')) {
    return {
      ok: false,
      error: new ReceiverError('VALIDATION_ERROR', 400, 'Resume filename is not valid.'),
    };
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return {
        ok: false,
        error: new ReceiverError('VALIDATION_ERROR', 400, 'Resume filename is not valid.'),
      };
    }
  }
  return { ok: true, filename: trimmed };
}

export async function parseMultipartApplication(
  req: ExpressRequest,
): Promise<ParsedMultipartApplication> {
  const contentType = req.headers['content-type'];
  if (!contentType?.toLowerCase().startsWith('multipart/form-data')) {
    throw new ReceiverError(
      'INVALID_CONTENT_TYPE',
      400,
      'Form submissions must use multipart/form-data.',
    );
  }

  return await new Promise<ParsedMultipartApplication>((resolve, reject) => {
    const seenFields = new Set<string>();
    const fields: Record<string, string> = {};
    let attemptRef = '';
    let uploadedFile: UploadedPdfInput | undefined;
    let activeChunks: Buffer[] | undefined;
    let firstError: ReceiverError | undefined;
    let settled = false;

    const zeroBuffers = (): void => {
      if (activeChunks !== undefined) {
        for (const chunk of activeChunks) {
          chunk.fill(0);
        }
        activeChunks.length = 0;
        activeChunks = undefined;
      }
      if (uploadedFile !== undefined) {
        uploadedFile.bytes.fill(0);
        uploadedFile = undefined;
      }
    };

    const buildRetryDraft = (): FormRetryDraft => ({
      attemptRef,
      fields: extractPermittedDraft(fields),
    });

    const withDraft = (err: ReceiverError): ReceiverError =>
      new ReceiverError(err.code, err.statusCode, err.message, {
        ...(err.details !== undefined ? { details: err.details } : {}),
        ...(err.failureReasons !== undefined ? { failureReasons: err.failureReasons } : {}),
        retryDraft: buildRetryDraft(),
      });

    const recordError = (err: ReceiverError): void => {
      firstError ??= err;
    };

    const failImmediately = (err: ReceiverError): void => {
      if (settled) {
        return;
      }
      settled = true;
      zeroBuffers();
      req.unpipe(bb);
      req.resume();
      reject(withDraft(err));
    };

    let bb: ReturnType<typeof busboy>;
    try {
      bb = busboy({
        headers: req.headers,
        limits: {
          fieldNameSize: 64,
          fieldSize: MAX_FIELD_BYTES,
          // Busboy emits *Limit once the configured count is reached; allow +1 so exact-size
          // valid forms do not trigger *Limit while still capping abusive extra parts.
          // File size uses MAX_PDF_BYTES + 1 so an exact MAX_PDF_BYTES upload is accepted
          // and MAX_PDF_BYTES + 1 is rejected with 413 FILE_TOO_LARGE.
          fields: ALLOWED_TEXT_FIELDS.size + 1,
          files: 2,
          fileSize: MAX_PDF_BYTES + 1,
          parts: ALLOWED_TEXT_FIELDS.size + 2,
        },
      });
    } catch {
      reject(new ReceiverError('VALIDATION_ERROR', 400, 'Malformed multipart/form-data header.'));
      return;
    }

    bb.on('field', (name, value, info) => {
      if (info.nameTruncated) {
        recordError(new ReceiverError('UNEXPECTED_FIELD', 400, 'Form field name is too long.'));
        return;
      }
      if (name === 'resume') {
        recordError(new ReceiverError('MISSING_FILE', 400, 'Attach the synthetic PDF resume file.'));
        return;
      }
      if (!ALLOWED_TEXT_FIELDS.has(name)) {
        recordError(
          new ReceiverError(
            'UNEXPECTED_FIELD',
            400,
            'Unexpected form field is not accepted by this practice form.',
          ),
        );
        return;
      }
      if (seenFields.has(name)) {
        recordError(new ReceiverError('DUPLICATE_FIELD', 400, 'Duplicate form field submitted.'));
        return;
      }
      if (info.valueTruncated) {
        recordError(
          new ReceiverError('VALIDATION_ERROR', 400, 'A form field exceeds maximum allowed length.'),
        );
        return;
      }
      seenFields.add(name);
      if (name === 'attemptRef') {
        attemptRef = value.trim();
      } else {
        fields[name] = value;
      }
    });

    bb.on('file', (name, fileStream, info) => {
      // Attach error handling on EVERY file-stream branch so malformed/interrupted streams
      // never cause unhandled error crashes and always dispose buffers cleanly.
      const attachSafeErrorHandler = (): void => {
        fileStream.on('error', () => {
          failImmediately(
            new ReceiverError('VALIDATION_ERROR', 400, 'Interrupted or malformed file upload stream.'),
          );
        });
      };

      if (name !== 'resume') {
        attachSafeErrorHandler();
        recordError(
          new ReceiverError(
            'UNEXPECTED_FIELD',
            400,
            'Unexpected file upload field is not accepted by this practice form.',
          ),
        );
        fileStream.resume();
        return;
      }
      if (seenFields.has('resume')) {
        attachSafeErrorHandler();
        recordError(new ReceiverError('DUPLICATE_FIELD', 400, 'Duplicate resume file upload.'));
        fileStream.resume();
        return;
      }
      seenFields.add('resume');

      const filenameCheck = validateFilename(info.filename);
      if (!filenameCheck.ok) {
        attachSafeErrorHandler();
        recordError(filenameCheck.error);
        fileStream.resume();
        return;
      }

      const chunks: Buffer[] = [];
      activeChunks = chunks;
      let totalBytes = 0;
      let oversized = false;

      attachSafeErrorHandler();

      fileStream.on('data', (chunk: Buffer) => {
        totalBytes += chunk.byteLength;
        if (totalBytes > MAX_PDF_BYTES) {
          oversized = true;
          for (const buf of chunks) {
            buf.fill(0);
          }
          chunks.length = 0;
          recordError(
            new ReceiverError(
              'FILE_TOO_LARGE',
              413,
              `PDF upload exceeds the ${String(MAX_PDF_BYTES)} byte limit.`,
            ),
          );
          return;
        }
        chunks.push(chunk);
      });

      fileStream.on('limit', () => {
        oversized = true;
        for (const buf of chunks) {
          buf.fill(0);
        }
        chunks.length = 0;
        recordError(
          new ReceiverError(
            'FILE_TOO_LARGE',
            413,
            `PDF upload exceeds the ${String(MAX_PDF_BYTES)} byte limit.`,
          ),
        );
      });

      fileStream.on('end', () => {
        if (oversized || firstError !== undefined) {
          for (const buf of chunks) {
            buf.fill(0);
          }
          chunks.length = 0;
          activeChunks = undefined;
          return;
        }
        const combined = Buffer.concat(chunks, totalBytes);
        for (const buf of chunks) {
          buf.fill(0);
        }
        chunks.length = 0;
        activeChunks = undefined;
        uploadedFile = {
          filename: filenameCheck.filename,
          contentType: info.mimeType || 'application/octet-stream',
          bytes: combined,
        };
      });
    });

    bb.on('fieldsLimit', () => {
      recordError(new ReceiverError('UNEXPECTED_FIELD', 400, 'Too many form fields submitted.'));
    });

    bb.on('filesLimit', () => {
      recordError(
        new ReceiverError('UNEXPECTED_FIELD', 400, 'Only one synthetic PDF resume file is allowed.'),
      );
    });

    bb.on('partsLimit', () => {
      recordError(new ReceiverError('UNEXPECTED_FIELD', 400, 'Too many multipart parts submitted.'));
    });

    bb.on('error', () => {
      failImmediately(
        new ReceiverError('VALIDATION_ERROR', 400, 'Malformed multipart/form-data submission.'),
      );
    });

    req.on('error', () => {
      failImmediately(
        new ReceiverError('VALIDATION_ERROR', 400, 'Interrupted multipart upload stream.'),
      );
    });

    bb.on('close', () => {
      if (settled) {
        return;
      }
      settled = true;
      if (firstError !== undefined) {
        zeroBuffers();
        reject(withDraft(firstError));
        return;
      }
      const ownedFile = uploadedFile;
      const release = (): void => {
        if (ownedFile !== undefined) {
          ownedFile.bytes.fill(0);
        }
        uploadedFile = undefined;
      };
      resolve({
        attemptRef,
        fields,
        file: ownedFile,
        release,
      });
    });

    req.pipe(bb);
  });
}
