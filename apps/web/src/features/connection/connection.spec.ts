import {
  buildCopyableConnectPrompt,
  CONNECTION_ROUTE_PATHS,
  sanitizeReturnTarget,
} from '@tapjob/shared';
import { describe, expect, it } from 'vitest';

describe('connection feature route and prompt invariants', () => {
  it('preserves opaque consent resume IDs through sanitizeReturnTarget while stripping OAuth secrets', () => {
    const safeConsent = `${CONNECTION_ROUTE_PATHS.consent}?resume=opaque_resume_id_123`;
    expect(sanitizeReturnTarget(safeConsent)).toBe(safeConsent);

    const pollutedConsent = `${CONNECTION_ROUTE_PATHS.consent}?resume=opaque_resume_id_123&state=secret_state&code=secret_code&scope=tapjob:account:read`;
    expect(sanitizeReturnTarget(pollutedConsent)).toBe(safeConsent);
  });

  it('keeps the copyable prompt completely free of setup codes and secrets', () => {
    const prompt = buildCopyableConnectPrompt();
    expect(prompt).not.toMatch(/SAMPLE-|secret|token|bearer|password/i);
  });
});
