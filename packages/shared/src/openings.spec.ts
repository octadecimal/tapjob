import { describe, expect, it } from 'vitest';
import {
  controlledCatalogPostingSchema,
  createReadySetSnapshotInputSchema,
  openingsFilterSchema,
  parseOperationKey,
  parsePostingId,
  parseRecordId,
  searchOpeningsInputSchema,
} from './index.js';

describe('@tapjob/shared openings contracts', () => {
  it('normalizes URL openings filters safely with fallback to all', () => {
    expect(openingsFilterSchema.parse({})).toEqual({ filter: 'all' });
    expect(openingsFilterSchema.parse({ filter: 'ready' })).toEqual({ filter: 'ready' });
    expect(openingsFilterSchema.parse({ filter: 'check_first' })).toEqual({
      filter: 'check_first',
    });
    expect(openingsFilterSchema.parse({ filter: 'check' })).toEqual({ filter: 'check_first' });
    expect(openingsFilterSchema.parse({ filter: 'malicious' })).toEqual({ filter: 'all' });
  });

  it('rejects unknown override fields on search input', () => {
    expect(() =>
      searchOpeningsInputSchema.parse({
        operationKey: parseOperationKey('op_search_1'),
        forceReady: true,
      }),
    ).toThrow();

    expect(() =>
      searchOpeningsInputSchema.parse({
        operationKey: parseOperationKey('op_search_2'),
        modelAssurance: 'I verified everything',
      }),
    ).toThrow();
  });

  it('enforces single vs batch snapshot input invariants', () => {
    expect(
      createReadySetSnapshotInputSchema.parse({
        scope: 'batch',
        operationKey: parseOperationKey('op_batch_1'),
      }),
    ).toMatchObject({ scope: 'batch' });

    expect(() =>
      createReadySetSnapshotInputSchema.parse({
        scope: 'single',
        operationKey: parseOperationKey('op_single_missing'),
      }),
    ).toThrow(/Single-job snapshot requires recordId/);

    expect(() =>
      createReadySetSnapshotInputSchema.parse({
        scope: 'batch',
        recordId: parseRecordId('rec_123'),
        operationKey: parseOperationKey('op_batch_extra'),
      }),
    ).toThrow(/Batch snapshot must not specify a single recordId/);
  });

  it('requires synthetic controlled catalog source on postings', () => {
    expect(() =>
      controlledCatalogPostingSchema.parse({
        postingId: parsePostingId('ext-1'),
        postingVersion: 'v1',
        state: 'open',
        title: 'Cashier',
        employer: 'External Employer',
        location: 'Spokane, WA',
        paySummary: '$20/hr',
        description: 'Live web posting',
        roleTags: ['cashier'],
        siteDisplay: 'external.com',
        formPath: '/apply',
        destinationUrl: 'https://external.com/apply',
        source: 'live_web',
        facts: {
          hourlyPayMin: 20,
          hourlyPayMax: 20,
          workplaceType: 'in_person',
          schedule: 'Days',
          overnightShifts: false,
          sundayShifts: false,
          relocationRequired: false,
        },
        updatedAt: '2026-12-22T20:00:00.000Z',
        lastVerifiedAt: '2026-12-22T20:00:00.000Z',
        syntheticOnly: false,
      }),
    ).toThrow();
  });
});
