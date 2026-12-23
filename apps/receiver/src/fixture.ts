import { createHash } from 'node:crypto';
import {
  MAX_PDF_BYTES,
  ORDINARY_FIELD_NAMES,
  type ControlledPosting,
  type OrdinaryFields,
} from './contracts.js';

export const DEFAULT_POSTING_ID = 'northgate-receiving-clerk';
export const DEFAULT_POSTING_VERSION = 'v1';

export const SYNTHETIC_PARTICIPANT_DEFAULTS: Readonly<OrdinaryFields> = Object.freeze({
  fullName: 'Renee Calloway',
  email: 'renee.calloway@example.com',
  phone: '(509) 555-0142',
  location: 'Spokane, WA',
  workAuthorization: 'Yes',
  saturdayAvailability: 'Yes',
});

export const SYNTHETIC_RESUME_FILENAME = 'Renee-Calloway-Resume.pdf';

function escapePdfText(input: string): string {
  return input
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)')
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ');
}

/**
 * Generates a deterministic, valid minimal PDF 1.4 byte buffer for synthetic trial fixtures.
 */
export function createSyntheticPdfBytes(
  label = 'Renee Calloway - Synthetic Practice Resume (Tapjob Trial Fixture)',
): Buffer {
  const safeLabel = escapePdfText(label);
  const streamContent = `BT\n/F1 12 Tf\n72 720 Td\n(${safeLabel}) Tj\nET\n`;
  const streamByteLength = Buffer.byteLength(streamContent, 'utf8');

  const objects: readonly string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${String(streamByteLength)} >>\nstream\n${streamContent}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  const header = '%PDF-1.4\n';
  let body = header;
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'utf8'));
    body += obj;
  }

  const xrefOffset = Buffer.byteLength(body, 'utf8');
  let xref = `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    const offset = offsets[i] ?? 0;
    xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xrefOffset)}\n%%EOF\n`;
  return Buffer.from(body + xref + trailer, 'utf8');
}

export function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function isValidPdfBuffer(buffer: Buffer): boolean {
  if (buffer.byteLength < 16 || buffer.byteLength > MAX_PDF_BYTES) {
    return false;
  }
  const header = buffer.subarray(0, 5).toString('ascii');
  if (header !== '%PDF-') {
    return false;
  }
  const tailSliceStart = Math.max(0, buffer.byteLength - 1024);
  const tail = buffer.subarray(tailSliceStart).toString('latin1');
  return tail.includes('%%EOF');
}

export const SYNTHETIC_RESUME_PDF_BYTES: Buffer = createSyntheticPdfBytes();
export const SYNTHETIC_RESUME_SHA256: string = sha256Hex(SYNTHETIC_RESUME_PDF_BYTES);
export const SYNTHETIC_RESUME_BYTE_LENGTH: number = SYNTHETIC_RESUME_PDF_BYTES.byteLength;

export function createBaselinePosting(
  nowIso: string,
  postingRevision = 1,
  postingVersion = DEFAULT_POSTING_VERSION,
): ControlledPosting {
  return {
    postingId: DEFAULT_POSTING_ID,
    postingRevision,
    postingVersion,
    state: 'open',
    title: 'Receiving Clerk',
    employer: 'Northgate Hardware',
    location: 'Spokane, WA',
    paySummary: '$19 to $22 an hour',
    description:
      'Synthetic practice job opening for the Tapjob rehearsal. Unload morning deliveries, log inventory counts, and keep receiving shelves organized. Daytime schedule, no overnight shifts, closed Sundays.',
    facts: {
      hourlyPayMin: 19,
      hourlyPayMax: 22,
      workplaceType: 'in_person',
      schedule: 'Full-time',
      overnightShifts: false,
      sundayShifts: false,
      relocationRequired: false,
    },
    updatedAt: nowIso,
    syntheticOnly: true,
    formPath: `/jobs/${DEFAULT_POSTING_ID}/apply`,
    allowedFields: [...ORDINARY_FIELD_NAMES],
  };
}
