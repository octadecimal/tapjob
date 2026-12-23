import { describe, expect, it } from 'vitest';
import {
  buildFormHandoffPrompt,
  completeSimulationInputSchema,
  FORM_RECEIVER_MAX_PDF_BYTES,
  formOrdinaryFieldsSchema,
  parseFormAttemptId,
  startFormAttemptInputSchema,
  verifyFormReceiptInputSchema,
} from './forms.js';

describe('shared form attempt contracts', () => {
  it('validates ordinary fields strictly and trims values', () => {
    const parsed = formOrdinaryFieldsSchema.parse({
      fullName: '  Renee Calloway  ',
      email: 'renee.calloway@example.com',
      phone: '(509) 555-0142',
      location: 'Spokane, WA',
      workAuthorization: 'Yes',
      saturdayAvailability: 'Yes',
    });

    expect(parsed.fullName).toBe('Renee Calloway');
    expect(FORM_RECEIVER_MAX_PDF_BYTES).toBe(2 * 1024 * 1024);

    expect(() =>
      formOrdinaryFieldsSchema.parse({
        ...parsed,
        ssn: '123-45-6789',
      }),
    ).toThrow();
  });

  it('rejects unknown fields on strict completion and start inputs', () => {
    const validSha = 'a'.repeat(64);
    expect(
      completeSimulationInputSchema.parse({
        expectedRecordRevision: 3,
        contentHash: validSha,
        operationKey: 'op_complete_1',
      }),
    ).toEqual({
      expectedRecordRevision: 3,
      contentHash: validSha,
      operationKey: 'op_complete_1',
    });

    expect(() =>
      completeSimulationInputSchema.parse({
        expectedRecordRevision: 3,
        contentHash: validSha,
        operationKey: 'op_complete_1',
        approveFromMcp: true,
      }),
    ).toThrow();

    expect(() =>
      startFormAttemptInputSchema.parse({
        snapshotId: 'snap_1',
        snapshotVersion: 2,
        operationKey: 'op_start_1',
        autoComplete: true,
      }),
    ).toThrow();

    expect(() =>
      verifyFormReceiptInputSchema.parse({
        attemptRef: 'att_123',
        receiptId: 'rcpt_456',
        operationKey: 'op_verify_1',
        overrideExpectedFields: {},
      }),
    ).toThrow();
  });

  it('builds safe copyable prompts for normal, manual attachment, and paused states', () => {
    const attemptId = parseFormAttemptId('fatt_abc123');
    const manual = buildFormHandoffPrompt({
      title: 'Receiving Clerk',
      employer: 'Northgate Hardware',
      recordId: 'rec_1',
      attemptId,
      attemptRef: 'att_1',
      formUrl: 'http://127.0.0.1:4100/jobs/northgate-receiving-clerk/apply?attempt=att_1',
      pdfMode: 'manual_chat_attachment',
      resumeFilename: 'Renee-Calloway-Resume.pdf',
      pauseReason: null,
      missingQuestionPrompt: null,
    });
    expect(manual).toContain('Renee-Calloway-Resume.pdf');
    expect(manual).toContain('never submit or complete simulation');

    const unknown = buildFormHandoffPrompt({
      title: 'Receiving Clerk',
      employer: 'Northgate Hardware',
      recordId: 'rec_1',
      attemptId,
      attemptRef: null,
      formUrl: null,
      pdfMode: 'restricted_original_transfer',
      resumeFilename: null,
      pauseReason: 'unknown_outcome',
      missingQuestionPrompt: null,
    });
    expect(unknown).toContain('before taking any retry action');
  });
});
