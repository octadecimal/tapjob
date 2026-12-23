import { describe, expect, it } from 'vitest';
import {
  isValidRecordTransition,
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

  it('enforces allowed record transitions', () => {
    expect(isValidRecordTransition('check_first', 'lead_verified', 'ready')).toBe(true);
    expect(isValidRecordTransition('ready_for_review', 'simulation_completed', 'simulated')).toBe(
      true,
    );
    expect(isValidRecordTransition('simulated', 'receipt_recorded', 'simulated')).toBe(true);
    expect(isValidRecordTransition('ready', 'receipt_recorded', 'simulated')).toBe(false);
    expect(isValidRecordTransition('ready', 'simulation_completed', 'simulated')).toBe(false);
    expect(isValidRecordTransition('simulated', 'attempt_started', 'filling')).toBe(false);
  });
});
