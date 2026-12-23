import { describe, expect, it } from 'vitest';
import {
  deriveRoleInferenceMode,
  getNextMissingSetupStep,
  isProfileSetupComplete,
  MAX_RESUME_PDF_BYTES,
  parseMustHavesText,
  participantProfileSchema,
  resumeMetadataSchema,
  saveProfileStepInputSchema,
  scopedProfileSnapshotSchema,
  validateResumeFileName,
} from './profile.js';

describe('shared profile contracts', () => {
  it('validates ordinary profile payloads and rejects embedded pdfBytes fields', () => {
    const validProfile = {
      participantId: 'part_renee',
      firstName: 'Renee',
      experienceSummary: 'Three years stocking shelves and receiving deliveries.',
      desiredRoles: '',
      location: 'Spokane, WA',
      workplaceModes: ['in_person'],
      relocation: 'no',
      mustHaves: ['At least $19 an hour', 'No overnight shifts'],
      resume: {
        id: 'res_0123456789abcdef01234567',
        fileName: 'Renee-Calloway-Resume.pdf',
        contentType: 'application/pdf',
        byteSize: 2048,
        sha256: 'a'.repeat(64),
        uploadedAt: '2026-12-22T20:00:00.000Z',
      },
      currentStep: 'complete',
      completedSteps: ['name', 'resume', 'roles', 'location', 'musts'],
      setupCompletedAt: '2026-12-22T20:05:00.000Z',
      revision: 3,
      createdAt: '2026-12-22T19:55:00.000Z',
      updatedAt: '2026-12-22T20:05:00.000Z',
    };

    expect(participantProfileSchema.parse(validProfile).firstName).toBe('Renee');

    // Ordinary profile & resume metadata schemas must strictly reject leaked raw PDF bytes
    expect(() =>
      resumeMetadataSchema.parse({
        ...validProfile.resume,
        pdfBytes: 'JVBERi0xLjQ=',
      }),
    ).toThrow();

    expect(() =>
      participantProfileSchema.parse({
        ...validProfile,
        pdfBytes: 'JVBERi0xLjQ=',
      }),
    ).toThrow();

    expect(() =>
      scopedProfileSnapshotSchema.parse({
        participantId: 'part_renee',
        revision: 3,
        firstName: 'Renee',
        experienceSummary: 'Three years stocking shelves.',
        desiredRoles: '',
        roleInferenceMode: 'infer_from_experience',
        location: 'Spokane, WA',
        workplaceModes: ['in_person'],
        relocation: 'no',
        mustHaves: ['At least $19 an hour'],
        hasResume: true,
        resume: validProfile.resume,
        setupCompleted: true,
        updatedAt: '2026-12-22T20:05:00.000Z',
        pdfBytes: 'should-fail',
      }),
    ).toThrow();
  });

  it('validates step inputs, trims whitespace, and preserves participant wording in must-haves', () => {
    const parsedName = saveProfileStepInputSchema.parse({
      step: 'name',
      firstName: '  Renee  ',
      operationKey: 'op_name_1',
    });
    expect(parsedName.step).toBe('name');
    if (parsedName.step === 'name') {
      expect(parsedName.firstName).toBe('Renee');
    }

    expect(() =>
      saveProfileStepInputSchema.parse({
        step: 'name',
        firstName: '   ',
        operationKey: 'op_name_empty',
      }),
    ).toThrow(/Enter your first name/);

    expect(() =>
      saveProfileStepInputSchema.parse({
        step: 'location',
        location: 'Spokane, WA',
        workplaceModes: [],
        relocation: 'no',
        operationKey: 'op_loc_empty',
      }),
    ).toThrow(/Choose at least one kind of workplace/);

    const parsedLocation = saveProfileStepInputSchema.parse({
      step: 'location',
      location: 'Spokane, WA',
      workplaceModes: ['in_person', 'hybrid', 'in_person'],
      relocation: 'maybe',
      operationKey: 'op_loc_dedupe',
    });
    if (parsedLocation.step === 'location') {
      expect(parsedLocation.workplaceModes).toEqual(['in_person', 'hybrid']);
    }

    expect(
      parseMustHavesText('  At least $19 an hour \r\n\nNo OVERNIGHT shifts\n  No Sundays  '),
    ).toEqual(['At least $19 an hour', 'No OVERNIGHT shifts', 'No Sundays']);
  });

  it('sanitizes and validates PDF filenames and size bounds', () => {
    expect(validateResumeFileName('Renee-Calloway-Resume.pdf')).toEqual({
      ok: true,
      fileName: 'Renee-Calloway-Resume.pdf',
    });
    expect(validateResumeFileName('resume.PDF')).toEqual({
      ok: true,
      fileName: 'resume.PDF',
    });
    expect(validateResumeFileName('resume.docx').ok).toBe(false);
    expect(validateResumeFileName('../escape.pdf').ok).toBe(false);
    expect(validateResumeFileName('dir/nested.pdf').ok).toBe(false);
    expect(validateResumeFileName('dir\\nested.pdf').ok).toBe(false);
    expect(validateResumeFileName('bad\0name.pdf').ok).toBe(false);
    expect(validateResumeFileName('   ').ok).toBe(false);

    expect(() =>
      resumeMetadataSchema.parse({
        id: 'res_0123456789abcdef01234567',
        fileName: 'too-big.pdf',
        contentType: 'application/pdf',
        byteSize: MAX_RESUME_PDF_BYTES + 1,
        sha256: 'b'.repeat(64),
        uploadedAt: '2026-12-22T20:00:00.000Z',
      }),
    ).toThrow();
  });

  it('derives truthful roleInferenceMode and required setup completion steps', () => {
    expect(
      deriveRoleInferenceMode({
        desiredRoles: 'Cashier',
        experienceSummary: '',
        hasResume: false,
      }),
    ).toBe('explicit_roles');
    expect(
      deriveRoleInferenceMode({
        desiredRoles: '',
        experienceSummary: 'Stocked shelves for 3 years.',
        hasResume: false,
      }),
    ).toBe('infer_from_experience');
    expect(
      deriveRoleInferenceMode({
        desiredRoles: '',
        experienceSummary: '',
        hasResume: true,
      }),
    ).toBe('infer_from_resume');
    expect(
      deriveRoleInferenceMode({
        desiredRoles: '',
        experienceSummary: 'Stocked shelves for 3 years.',
        hasResume: true,
      }),
    ).toBe('infer_from_resume_and_experience');
    expect(
      deriveRoleInferenceMode({
        desiredRoles: '',
        experienceSummary: '',
        hasResume: false,
      }),
    ).toBe('insufficient_profile_context');

    // Out-of-order musts without name/location is NOT complete
    expect(
      getNextMissingSetupStep({
        firstName: '',
        experienceSummary: '',
        desiredRoles: '',
        location: '',
        workplaceModes: [],
        relocation: null,
        mustHaves: ['No Sundays'],
        resume: null,
        completedSteps: ['musts'],
      }),
    ).toBe('name');

    // Required name + location plus explicitly skipped optional steps IS complete
    const completeWithSkips = {
      firstName: 'Renee',
      experienceSummary: '',
      desiredRoles: '',
      location: 'Spokane, WA',
      workplaceModes: ['in_person'] as const,
      relocation: 'no' as const,
      mustHaves: [],
      resume: null,
      completedSteps: ['name', 'resume', 'roles', 'location', 'musts'] as const,
    };
    expect(getNextMissingSetupStep({ ...completeWithSkips, workplaceModes: ['in_person'], completedSteps: ['name', 'resume', 'roles', 'location', 'musts'] })).toBe('complete');
    expect(isProfileSetupComplete({ ...completeWithSkips, workplaceModes: ['in_person'], completedSteps: ['name', 'resume', 'roles', 'location', 'musts'] })).toBe(true);
  });
});
