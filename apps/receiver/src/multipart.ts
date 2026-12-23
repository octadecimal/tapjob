import busboy from 'busboy';
import { type Request as ExpressRequest } from 'express';
import { MAX_PDF_BYTES, ORDINARY_FIELD_NAMES, ReceiverError } from './contracts.js';
import { type UploadedPdfInput } from './store.js';

const ALLOWED_TEXT_FIELDS = new Set<string>(['attemptRef', ...ORDINARY_FIELD_NAMES]);

export interface ParsedMultipartApplication {
  readonly attemptRef: string;
  readonly fields: Record<string, string>;
  readonly file: UploadedPdfInput | undefined;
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
    let firstError: ReceiverError | undefined;
    let settled = false;

    const recordError = (err: ReceiverError): void => {
      firstError ??= err;
    };

    const failImmediately = (err: ReceiverError): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (uploadedFile !== undefined) {
        uploadedFile.bytes.fill(0);
        uploadedFile = undefined;
      }
      req.unpipe(bb);
      req.resume();
      reject(err);
    };

    let bb: ReturnType<typeof busboy>;
    try {
      bb = busboy({
        headers: req.headers,
        limits: {
          fieldNameSize: 64,
          fieldSize: 2048,
          // Busboy emits *Limit once the configured count is reached; allow +1 so exact-size
          // valid forms do not trigger *Limit while still capping abusive extra parts.
          fields: ALLOWED_TEXT_FIELDS.size + 1,
          files: 2,
          fileSize: MAX_PDF_BYTES,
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
      if (!ALLOWED_TEXT_FIELDS.has(name)) {
        recordError(
          new ReceiverError(
            'UNEXPECTED_FIELD',
            400,
            `Unexpected form field is not accepted by this practice form: ${name}`,
          ),
        );
        return;
      }
      if (seenFields.has(name)) {
        recordError(new ReceiverError('DUPLICATE_FIELD', 400, `Duplicate form field: ${name}`));
        return;
      }
      if (info.valueTruncated) {
        recordError(
          new ReceiverError('VALIDATION_ERROR', 400, `Field ${name} exceeds maximum allowed length.`),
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
      if (name !== 'resume') {
        recordError(
          new ReceiverError(
            'UNEXPECTED_FIELD',
            400,
            `Unexpected file upload field is not accepted: ${name}`,
          ),
        );
        fileStream.resume();
        return;
      }
      if (seenFields.has('resume')) {
        recordError(new ReceiverError('DUPLICATE_FIELD', 400, 'Duplicate resume file upload.'));
        fileStream.resume();
        return;
      }
      seenFields.add('resume');

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let truncated = false;

      fileStream.on('data', (chunk: Buffer) => {
        totalBytes += chunk.byteLength;
        chunks.push(chunk);
      });

      fileStream.on('limit', () => {
        truncated = true;
        for (const chunk of chunks) {
          chunk.fill(0);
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
        if (truncated || firstError !== undefined) {
          for (const chunk of chunks) {
            chunk.fill(0);
          }
          chunks.length = 0;
          return;
        }
        const combined = Buffer.concat(chunks, totalBytes);
        for (const chunk of chunks) {
          chunk.fill(0);
        }
        uploadedFile = {
          filename: info.filename.trim() || 'upload.pdf',
          contentType: info.mimeType || 'application/octet-stream',
          bytes: combined,
        };
      });
    });

    bb.on('fieldsLimit', () => {
      recordError(
        new ReceiverError('UNEXPECTED_FIELD', 400, 'Too many form fields submitted.'),
      );
    });

    bb.on('filesLimit', () => {
      recordError(
        new ReceiverError('UNEXPECTED_FIELD', 400, 'Only one synthetic PDF resume file is allowed.'),
      );
    });

    bb.on('partsLimit', () => {
      recordError(
        new ReceiverError('UNEXPECTED_FIELD', 400, 'Too many multipart parts submitted.'),
      );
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
        if (uploadedFile !== undefined) {
          uploadedFile.bytes.fill(0);
          uploadedFile = undefined;
        }
        reject(firstError);
        return;
      }
      resolve({
        attemptRef,
        fields,
        file: uploadedFile,
      });
    });

    req.pipe(bb);
  });
}
