import { describe, expect, it } from 'vitest';
import {
  canUpdatePostingFacts,
  isValidRecordTransition,
  normalizeIsoTimestamp,
  parseAuthenticatedParticipant,
  parseHealthResponse,
  parseParticipantId,
} from './index.js';

describe('@tapjob/shared contracts', () => {
  it('validates authenticated participants at runtime', () => {
    const parsed = parseAuthenticatedParticipant({
      participantId: 'part_demo_1',
      role: 'participant',
      authSource: 'web_session',
      subjectId: 'google:sub-123',
      displayName: 'Alex Rivera',
    });

    expect(parsed.participantId).toBe(parseParticipantId('part_demo_1'));
    expect(parsed.role).toBe('participant');
    expect(() =>
      parseAuthenticatedParticipant({
        participantId: 'bad id with spaces',
        role: 'participant',
        authSource: 'web_session',
        subjectId: 'sub-1',
      }),
    ).toThrow();
  });

  it('validates health responses', () => {
    const health = parseHealthResponse({
      status: 'ok',
      service: 'tapjob-api',
      database: 'ok',
      schemaVersion: 2,
      timestamp: '2026-12-22T21:00:00.000Z',
    });
    expect(health.status).toBe('ok');
    expect(health.schemaVersion).toBe(2);
  });

  it('enforces allowed record transitions, posting-fact update eligibility, and UTC timestamp normalization', () => {
    expect(isValidRecordTransition('check_first', 'lead_verified', 'ready')).toBe(true);
    expect(isValidRecordTransition('dismissed', 'lead_restored', 'check_first')).toBe(true);
    expect(isValidRecordTransition('dismissed', 'lead_restored', 'ready')).toBe(false);
    expect(isValidRecordTransition('ready_for_review', 'simulation_completed', 'simulated')).toBe(
      true,
    );
    expect(isValidRecordTransition('simulated', 'receipt_recorded', 'simulated')).toBe(true);
    expect(isValidRecordTransition('ready', 'receipt_recorded', 'simulated')).toBe(false);
    expect(isValidRecordTransition('ready', 'simulation_completed', 'simulated')).toBe(false);
    expect(isValidRecordTransition('simulated', 'attempt_started', 'filling')).toBe(false);

    expect(canUpdatePostingFacts('lead_verified')).toBe(true);
    expect(canUpdatePostingFacts('lead_rechecked')).toBe(true);
    expect(canUpdatePostingFacts('lead_restored')).toBe(false);
    expect(canUpdatePostingFacts('simulation_completed')).toBe(false);
    expect(canUpdatePostingFacts('receipt_recorded')).toBe(false);

    expect(normalizeIsoTimestamp('2026-12-22T12:00:00-08:00')).toBe('2026-12-22T20:00:00.000Z');
    expect(normalizeIsoTimestamp('2026-12-22T20:00:00.5Z')).toBe('2026-12-22T20:00:00.500Z');
    expect(() => normalizeIsoTimestamp('9999-12-31T23:30:00-08:00')).toThrow();
    expect(() => normalizeIsoTimestamp('0000-01-01T00:00:00+08:00')).toThrow();
  });
});
