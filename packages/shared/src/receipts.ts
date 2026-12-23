import { z } from 'zod';
import { recordIdSchema } from './identity.js';
import { isoTimestampInputSchema } from './records.js';

export const RECEIPT_KINDS = [
  'application_received',
  'confirmation_email',
  'interview_invitation',
] as const;
export type ReceiptKind = (typeof RECEIPT_KINDS)[number];
export const receiptKindSchema = z.enum(RECEIPT_KINDS);

export const recordReceiptInputShape = {
  applicationReference: recordIdSchema,
  receiptKind: receiptKindSchema,
  eventTime: isoTimestampInputSchema,
};
