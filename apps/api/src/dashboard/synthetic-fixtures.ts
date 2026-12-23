import {
  parseOperationKey,
  parsePostingId,
  type ParticipantId,
} from '@tapjob/shared';
import type { RecordsPublicInterface } from '../records/index.js';

function hoursBefore(anchorMs: number, hours: number): string {
  return new Date(anchorMs - hours * 60 * 60 * 1000).toISOString();
}

/**
 * Seeds fictional synthetic fixture records through RecordsService.
 * Uses deterministic operation keys and hour-aligned timestamps so repeated calls are idempotent.
 */
export function seedSyntheticFixtureRecords(
  records: RecordsPublicInterface,
  participantId: ParticipantId,
  anchorMs: number = Math.floor(Date.now() / 3_600_000) * 3_600_000,
): void {
  const hoursAgo = (hours: number): string => hoursBefore(anchorMs, hours);
  // 1. Saved opening (ready)
  records.saveLead({
    participantId,
    postingId: parsePostingId('fixture_post_larkspur'),
    postingVersion: 'v1',
    title: 'Stock Associate',
    employer: 'Larkspur Market',
    status: 'ready',
    source: 'controlled-fixture',
    operationKey: parseOperationKey('fixture_op_larkspur_save'),
    fitSummary: 'Close to the stocking and receiving work on your resume.',
    lastCheckedAt: hoursAgo(2),
  });

  // 2. Saved opening (ready)
  records.saveLead({
    participantId,
    postingId: parsePostingId('fixture_post_cascade'),
    postingVersion: 'v1',
    title: 'Warehouse Associate',
    employer: 'Cascade Bottle Supply',
    status: 'ready',
    source: 'controlled-fixture',
    operationKey: parseOperationKey('fixture_op_cascade_save'),
    fitSummary: 'Uses your receiving and pallet jack experience.',
    lastCheckedAt: hoursAgo(2),
  });

  // 3. Saved opening (check_first)
  records.saveLead({
    participantId,
    postingId: parsePostingId('fixture_post_pine'),
    postingVersion: 'v1',
    title: 'Garden Center Cashier',
    employer: 'Pine & Petal Garden Center',
    status: 'check_first',
    source: 'controlled-fixture',
    operationKey: parseOperationKey('fixture_op_pine_save'),
    fitSummary: 'Posting does not say whether Sunday shifts are required.',
    lastCheckedAt: hoursAgo(3),
  });

  // 4. Needs You — inline question (Kettle River Beverage)
  const kettleSaved = records.saveLead({
    participantId,
    postingId: parsePostingId('fixture_post_kettle'),
    postingVersion: 'v1',
    title: 'Warehouse Associate',
    employer: 'Kettle River Beverage',
    status: 'ready',
    source: 'controlled-fixture',
    operationKey: parseOperationKey('fixture_op_kettle_save'),
    lastCheckedAt: hoursAgo(4),
  });
  const kettleFilling = records.transitionRecord({
    participantId,
    recordId: kettleSaved.record.id,
    expectedRevision: 1,
    eventType: 'attempt_started',
    toStatus: 'filling',
    operationKey: parseOperationKey('fixture_op_kettle_start'),
    occurredAt: hoursAgo(18),
  });
  records.transitionRecord({
    participantId,
    recordId: kettleFilling.record.id,
    expectedRevision: 2,
    eventType: 'attempt_paused',
    toStatus: 'needs_you',
    operationKey: parseOperationKey('fixture_op_kettle_pause'),
    occurredAt: hoursAgo(16),
    metadata: {
      whereToContinue: 'here',
      questionPrompt: 'Can you lift 50 pounds repeatedly?',
      detail: 'Paused. The form asks a question we do not have your answer to.',
    },
  });

  // 5. Needs You — ChatGPT sign-in handoff (Riverbend Community Co-op)
  const riverbendSaved = records.saveLead({
    participantId,
    postingId: parsePostingId('fixture_post_riverbend'),
    postingVersion: 'v1',
    title: 'Grocery Clerk',
    employer: 'Riverbend Community Co-op',
    status: 'ready',
    source: 'controlled-fixture',
    operationKey: parseOperationKey('fixture_op_riverbend_save'),
    lastCheckedAt: hoursAgo(5),
  });
  const riverbendFilling = records.transitionRecord({
    participantId,
    recordId: riverbendSaved.record.id,
    expectedRevision: 1,
    eventType: 'attempt_started',
    toStatus: 'filling',
    operationKey: parseOperationKey('fixture_op_riverbend_start'),
    occurredAt: hoursAgo(20),
  });
  records.transitionRecord({
    participantId,
    recordId: riverbendFilling.record.id,
    expectedRevision: 2,
    eventType: 'attempt_paused',
    toStatus: 'needs_you',
    operationKey: parseOperationKey('fixture_op_riverbend_pause'),
    occurredAt: hoursAgo(19),
    metadata: {
      whereToContinue: 'chatgpt',
      detail: 'Their site needs you to sign in before the form can be finished.',
      handoffPrompt: 'Continue my Riverbend Community Co-op application.',
    },
  });

  // 6. Ready for review (Mill Street Bakery)
  const millSaved = records.saveLead({
    participantId,
    postingId: parsePostingId('fixture_post_millstreet'),
    postingVersion: 'v1',
    title: 'Bakery Counter Associate',
    employer: 'Mill Street Bakery',
    status: 'ready',
    source: 'controlled-fixture',
    operationKey: parseOperationKey('fixture_op_mill_save'),
    lastCheckedAt: hoursAgo(3),
  });
  const millFilling = records.transitionRecord({
    participantId,
    recordId: millSaved.record.id,
    expectedRevision: 1,
    eventType: 'attempt_started',
    toStatus: 'filling',
    operationKey: parseOperationKey('fixture_op_mill_start'),
    occurredAt: hoursAgo(12),
  });
  records.transitionRecord({
    participantId,
    recordId: millFilling.record.id,
    expectedRevision: 2,
    eventType: 'review_ready',
    toStatus: 'ready_for_review',
    operationKey: parseOperationKey('fixture_op_mill_review'),
    occurredAt: hoursAgo(10),
    metadata: {
      whereToContinue: 'chatgpt',
      detail: 'Filled in and waiting for your review before explicit simulation.',
      handoffPrompt: 'Review my Mill Street Bakery form before simulation.',
    },
  });

  // 7. Simulated with tracked receipt (Halden Home Goods)
  const haldenSaved = records.saveLead({
    participantId,
    postingId: parsePostingId('fixture_post_halden'),
    postingVersion: 'v1',
    title: 'Stockroom Associate',
    employer: 'Halden Home Goods',
    status: 'ready',
    source: 'controlled-fixture',
    operationKey: parseOperationKey('fixture_op_halden_save'),
    lastCheckedAt: hoursAgo(2),
  });
  const haldenFilling = records.transitionRecord({
    participantId,
    recordId: haldenSaved.record.id,
    expectedRevision: 1,
    eventType: 'attempt_started',
    toStatus: 'filling',
    operationKey: parseOperationKey('fixture_op_halden_start'),
    occurredAt: hoursAgo(48),
  });
  const haldenReview = records.transitionRecord({
    participantId,
    recordId: haldenFilling.record.id,
    expectedRevision: 2,
    eventType: 'review_ready',
    toStatus: 'ready_for_review',
    operationKey: parseOperationKey('fixture_op_halden_review'),
    occurredAt: hoursAgo(46),
  });
  const haldenSim = records.transitionRecord({
    participantId,
    recordId: haldenReview.record.id,
    expectedRevision: 3,
    eventType: 'simulation_completed',
    toStatus: 'simulated',
    operationKey: parseOperationKey('fixture_op_halden_sim'),
    occurredAt: hoursAgo(44),
    metadata: { mode: 'explicit_simulation' },
  });
  records.transitionRecord({
    participantId,
    recordId: haldenSim.record.id,
    expectedRevision: 4,
    eventType: 'receipt_recorded',
    toStatus: 'simulated',
    operationKey: parseOperationKey('fixture_op_halden_receipt'),
    dedupeKey: 'fixture_receipt:confirmation_email',
    occurredAt: hoursAgo(40),
    metadata: { receiptKind: 'confirmation_email' },
  });

  // 8. Simulated with interview invite receipt (Greenleaf Grocers)
  const greenleafSaved = records.saveLead({
    participantId,
    postingId: parsePostingId('fixture_post_greenleaf'),
    postingVersion: 'v1',
    title: 'Produce Associate',
    employer: 'Greenleaf Grocers',
    status: 'ready',
    source: 'controlled-fixture',
    operationKey: parseOperationKey('fixture_op_greenleaf_save'),
    lastCheckedAt: hoursAgo(1),
  });
  const greenleafFilling = records.transitionRecord({
    participantId,
    recordId: greenleafSaved.record.id,
    expectedRevision: 1,
    eventType: 'attempt_started',
    toStatus: 'filling',
    operationKey: parseOperationKey('fixture_op_greenleaf_start'),
    occurredAt: hoursAgo(72),
  });
  const greenleafReview = records.transitionRecord({
    participantId,
    recordId: greenleafFilling.record.id,
    expectedRevision: 2,
    eventType: 'review_ready',
    toStatus: 'ready_for_review',
    operationKey: parseOperationKey('fixture_op_greenleaf_review'),
    occurredAt: hoursAgo(70),
  });
  const greenleafSim = records.transitionRecord({
    participantId,
    recordId: greenleafReview.record.id,
    expectedRevision: 3,
    eventType: 'simulation_completed',
    toStatus: 'simulated',
    operationKey: parseOperationKey('fixture_op_greenleaf_sim'),
    occurredAt: hoursAgo(68),
    metadata: { mode: 'explicit_simulation' },
  });
  records.transitionRecord({
    participantId,
    recordId: greenleafSim.record.id,
    expectedRevision: 4,
    eventType: 'receipt_recorded',
    toStatus: 'simulated',
    operationKey: parseOperationKey('fixture_op_greenleaf_receipt'),
    dedupeKey: 'fixture_receipt:interview_invitation',
    occurredAt: hoursAgo(6),
    metadata: { receiptKind: 'interview_invitation' },
  });
}
