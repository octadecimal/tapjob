import { createHash } from 'node:crypto';
import {
  MAX_RESUME_PDF_BYTES,
  validateResumeFileName,
  type ProfileErrorCode,
} from '@tapjob/shared';

export interface ValidatedPdfUpload {
  readonly fileName: string;
  readonly contentType: 'application/pdf';
  readonly byteSize: number;
  readonly sha256: string;
  readonly bytes: Buffer;
}

export type PdfValidationResult =
  | { readonly ok: true; readonly value: ValidatedPdfUpload }
  | { readonly ok: false; readonly code: ProfileErrorCode; readonly message: string };

const PDF_HEADER_PATTERN = /^%PDF-(1\.[0-7]|2\.0)[\r\n]/;
const EOF_TAIL_SCAN_BYTES = 1024;

export function normalizeContentType(raw: string | undefined): string {
  if (raw === undefined) {
    return '';
  }
  const semicolonIndex = raw.indexOf(';');
  const mediaType = semicolonIndex >= 0 ? raw.slice(0, semicolonIndex) : raw;
  return mediaType.trim().toLowerCase();
}

export function validateOriginalPdfUpload(input: {
  readonly fileName: string;
  readonly contentType: string | undefined;
  readonly bytes: Buffer;
}): PdfValidationResult {
  const mediaType = normalizeContentType(input.contentType);
  if (mediaType !== 'application/pdf') {
    return {
      ok: false,
      code: 'INVALID_PDF',
      message: 'Choose a PDF file (.pdf). Other file types are not accepted.',
    };
  }

  const nameCheck = validateResumeFileName(input.fileName);
  if (!nameCheck.ok) {
    return {
      ok: false,
      code: 'INVALID_PDF',
      message: nameCheck.message,
    };
  }

  if (input.bytes.byteLength === 0) {
    return {
      ok: false,
      code: 'INVALID_PDF',
      message: 'This file is empty. Choose a valid PDF résumé.',
    };
  }

  if (input.bytes.byteLength > MAX_RESUME_PDF_BYTES) {
    return {
      ok: false,
      code: 'PDF_TOO_LARGE',
      message: 'This PDF is too large. Choose a file that is 5 MB or smaller.',
    };
  }

  // Validate header using latin1 (1:1 byte-to-char mapping, never corrupting binary bytes).
  const headerPrefix = input.bytes.subarray(0, Math.min(16, input.bytes.byteLength)).toString('latin1');
  if (!PDF_HEADER_PATTERN.test(headerPrefix)) {
    return {
      ok: false,
      code: 'INVALID_PDF',
      message: 'This file does not appear to be a valid PDF. Choose an original PDF file.',
    };
  }

  const tailStart = Math.max(0, input.bytes.byteLength - EOF_TAIL_SCAN_BYTES);
  const tailText = input.bytes.subarray(tailStart).toString('latin1');
  if (!tailText.includes('%%EOF')) {
    return {
      ok: false,
      code: 'INVALID_PDF',
      message: 'This PDF appears incomplete or damaged. Choose an original PDF file.',
    };
  }

  const immutableCopy = Buffer.from(input.bytes);
  const sha256 = createHash('sha256').update(immutableCopy).digest('hex');

  return {
    ok: true,
    value: {
      fileName: nameCheck.fileName,
      contentType: 'application/pdf',
      byteSize: immutableCopy.byteLength,
      sha256,
      bytes: immutableCopy,
    },
  };
}
