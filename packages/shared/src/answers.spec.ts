import { describe, expect, it } from 'vitest';
import {
  ANSWER_MEANING_KEYS,
  answerOperationStatusResponseSchema,
  classifyAnswerQuestion,
  deleteSavedAnswerInputSchema,
  detectSensitiveAnswerValue,
  ORDINARY_ANSWER_MEANINGS,
  submitAnswerInputSchema,
  submitAnswerResponseSchema,
} from './answers.js';

describe('@tapjob/shared saved answers classification and contracts', () => {
  it('defines the bounded ordinary trial meanings', () => {
    expect(ANSWER_MEANING_KEYS).toEqual([
      'saturday_availability',
      'start_date',
      'reliable_transportation',
      'referral_source',
      'lifting_50_lbs',
    ]);
    for (const key of ANSWER_MEANING_KEYS) {
      const def = ORDINARY_ANSWER_MEANINGS[key];
      expect(def.meaningKey).toBe(key);
      expect(def.canonicalQuestion.length).toBeGreaterThan(5);
      expect(def.shortLabel.length).toBeGreaterThan(2);
    }
  });

  it('matches only conservative whole-question allowlisted paraphrases', () => {
    const equivalentCases: readonly (readonly [string, (typeof ANSWER_MEANING_KEYS)[number]])[] = [
      ['Are you available to work Saturdays?', 'saturday_availability'],
      ['Can you work on Saturdays?', 'saturday_availability'],
      ['Available Saturdays?', 'saturday_availability'],
      ['Are you able to work Saturday shifts?', 'saturday_availability'],

      ['When can you start?', 'start_date'],
      ['What is your earliest start date?', 'start_date'],
      ['When are you available to start work?', 'start_date'],
      ['Earliest date you can begin?', 'start_date'],
      ['Available start date', 'start_date'],

      ['Do you have a reliable way to get to work?', 'reliable_transportation'],
      ['Do you have reliable transportation to work?', 'reliable_transportation'],
      ['Do you have reliable transportation?', 'reliable_transportation'],
      ['Can you reliably commute to work?', 'reliable_transportation'],

      ['How did you hear about this job?', 'referral_source'],
      ['How did you learn about this position?', 'referral_source'],
      ['Where did you find this job opening?', 'referral_source'],
      ['Referral source', 'referral_source'],

      ['Can you lift 50 pounds repeatedly?', 'lifting_50_lbs'],
      ['Are you able to lift 50 lbs repeatedly?', 'lifting_50_lbs'],
      ['Can you lift up to 50 lb on a regular basis?', 'lifting_50_lbs'],
      ['Able to lift 50-pound boxes repeatedly?', 'lifting_50_lbs'],
    ];

    for (const [question, expectedMeaning] of equivalentCases) {
      const result = classifyAnswerQuestion(question);
      expect(result, `Expected "${question}" to match ${expectedMeaning}`).toMatchObject({
        kind: 'matched',
        meaningKey: expectedMeaning,
      });
    }
  });

  it('asks instead of reusing on negations, unknown qualifiers, changed weekday/time/date/threshold, or extra intent', () => {
    const mustAskCases = [
      // Negations
      'Are you not available to work Saturdays?',
      "Aren't you available to work Saturdays?",
      'Are you unable to lift 50 pounds repeatedly?',
      'Do you not have reliable transportation to work?',
      // Unknown qualifiers & extra conditions
      'Are you available to work Saturdays except holidays?',
      'Are you available to work Saturdays if paid $22/hr?',
      'Are you available to work Saturdays from 5am to 1pm?',
      'Are you available to work Saturdays and Sundays?',
      'Are you available to work Fridays and Saturdays?',
      'Can you work weekends?',
      'Can you work Saturday overnight shifts?',
      'Can you work every Saturday?',
      'Can you work Saturday holidays?',
      'Can you start immediately?',
      'Can you start this Monday?',
      'Can you start on January 10?',
      'Start date',
      'Start date?',
      'When can you start full-time?',
      'When can you start if hired this week?',
      'How much notice must you give your current employer?',
      'Do you own a car to get to work?',
      'Do you have a valid driver license and reliable transportation?',
      'Do you have reliable transportation for overnight shifts?',
      'Were you referred by a current employee? Enter their name.',
      'How did you hear about this job and why do you want it?',
      'How did you hear about this job from a friend?',
      'Can you lift 75 pounds repeatedly?',
      'Can you lift 35 pounds repeatedly?',
      'Can you lift 25 pounds repeatedly?',
      'Can you lift 50 pounds repeatedly overhead?',
      'Can you lift 50 pounds repeatedly up stairs?',
      'Can you lift 50 pounds repeatedly without assistance?',
      'Can you lift 50 pounds overhead onto a ladder?',
    ];

    for (const question of mustAskCases) {
      const result = classifyAnswerQuestion(question);
      expect(result.kind, `Expected "${question}" to ask user instead of matching`).toBe(
        'ask_user',
      );
    }

    // Structured context overrides also force asking again
    expect(
      classifyAnswerQuestion('Are you available to work Saturdays?', {
        shiftCondition: 'overnight',
      }),
    ).toMatchObject({ kind: 'ask_user', reason: 'changed_condition' });

    expect(
      classifyAnswerQuestion('Can you lift 50 pounds repeatedly?', {
        weightLbs: 75,
      }),
    ).toMatchObject({ kind: 'ask_user', reason: 'changed_condition' });

    expect(
      classifyAnswerQuestion('Are you available to work Saturdays?', {
        missingContext: true,
      }),
    ).toMatchObject({ kind: 'ask_user', reason: 'missing_context' });

    // Missing context / deictic / vague / compound / unmapped ordinary questions
    expect(classifyAnswerQuestion('Availability?')).toMatchObject({
      kind: 'ask_user',
      reason: 'ambiguous',
    });
    expect(classifyAnswerQuestion('Can you work these hours?')).toMatchObject({
      kind: 'ask_user',
      reason: 'missing_context',
    });
    expect(classifyAnswerQuestion('When can you start and can you work Saturdays?')).toMatchObject({
      kind: 'ask_user',
      reason: 'ambiguous',
    });
    expect(classifyAnswerQuestion('Are you comfortable operating a pallet jack?')).toMatchObject({
      kind: 'ask_user',
      reason: 'unmapped_question',
    });
  });

  it('defensively rejects sensitive, plural, related, and embedded-identifier questions and values without echoing raw input', () => {
    const sensitiveQuestions: readonly (readonly [string, string])[] = [
      ['What is your Social Security number?', 'government_id'],
      ['Enter your SSNs or TINs', 'government_id'],
      ['What are your passport numbers?', 'government_id'],
      ['Driver licenses or state IDs', 'government_id'],
      ['Provide I-9 verification documents', 'government_id'],
      ['Bank accounts and routing numbers', 'financial'],
      ['Credit cards or debit cards on file', 'financial'],
      ['What are your account passwords or passcodes?', 'credentials'],
      ['Enter your verification codes', 'credentials'],
      ['What is your date of birth?', 'protected_demographic'],
      ['What is your race or ethnicities?', 'protected_demographic'],
      ['What are your pronouns and gender identity?', 'protected_demographic'],
      ['Are you a protected veteran?', 'protected_demographic'],
      ['List any disabilities or medical accommodations', 'health_medical'],
      ['Vaccination status and drug screen consent', 'health_medical'],
      ['Have you ever been convicted of felonies or misdemeanors?', 'criminal_background'],
      ['Criminal arrests or background checks', 'criminal_background'],
      ['What is your citizenship or visa status?', 'immigration_citizenship'],
      ['Do you require visas or work sponsorship?', 'immigration_citizenship'],
      ['What was your previous salary or hourly rate at your last job?', 'compensation_history'],
      ['Enter your Social Security number and when can you start?', 'government_id'],
      ['Can you confirm 123-45-6789 is yours?', 'government_id'],
    ];

    for (const [question, expectedCategory] of sensitiveQuestions) {
      const result = classifyAnswerQuestion(question);
      expect(result, `Expected "${question}" to be rejected as sensitive`).toMatchObject({
        kind: 'rejected_sensitive',
        category: expectedCategory,
      });
      if (result.kind === 'rejected_sensitive') {
        expect(result.message).not.toContain('123-45-6789');
      }
    }

    expect(detectSensitiveAnswerValue('123-45-6789')).toBe('government_id');
    expect(detectSensitiveAnswerValue('My SSN is 123 45 6789')).toBe('government_id');
    expect(detectSensitiveAnswerValue('SSN: 123456789')).toBe('government_id');
    expect(detectSensitiveAnswerValue('Card 4532 1234 5678 9012')).toBe('financial');
    expect(
      detectSensitiveAnswerValue('Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig'),
    ).toBe('credentials');
    expect(detectSensitiveAnswerValue('sk-live-secret1234567890abcdef')).toBe('credentials');
    expect(detectSensitiveAnswerValue('Yes, I take the bus')).toBeNull();
    expect(detectSensitiveAnswerValue('January 4')).toBeNull();
  });

  it('requires actual question on submit, allows one-off unmatched response with null meaningKey, and validates operation status readback', () => {
    expect(() =>
      deleteSavedAnswerInputSchema.parse({
        expectedRevision: 1,
        confirmed: false,
        operationKey: 'op_del_1',
      }),
    ).toThrow();

    // Missing actual question MUST fail even if meaningKey is supplied
    expect(() =>
      submitAnswerInputSchema.parse({
        meaningKey: 'saturday_availability',
        value: 'Yes',
        save: true,
        operationKey: 'op_missing_q',
      }),
    ).toThrow();

    expect(() =>
      submitAnswerInputSchema.parse({
        question: 'Are you available to work Saturdays?',
        value: '   ',
        save: true,
        operationKey: 'op_blank',
      }),
    ).toThrow();

    // One-off response for non-sensitive unmatched question has meaningKey: null
    const parsedOneOff = submitAnswerResponseSchema.parse({
      outcome: 'accepted_once',
      persisted: false,
      meaningKey: null,
      canonicalQuestion: null,
      shortLabel: null,
      question: 'Are you comfortable operating a pallet jack?',
      value: 'Yes, certified for 2 years',
      replayed: false,
      invalidatedRecordIds: [],
    });
    expect(parsedOneOff.outcome).toBe('accepted_once');
    if (parsedOneOff.outcome === 'accepted_once') {
      expect(parsedOneOff.meaningKey).toBeNull();
    }

    expect(
      answerOperationStatusResponseSchema.parse({
        status: 'not_found',
      }),
    ).toEqual({ status: 'not_found' });
  });
});
