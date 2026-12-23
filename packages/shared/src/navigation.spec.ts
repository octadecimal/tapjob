import { describe, expect, it } from 'vitest';
import {
  applicationsFilterSchema,
  openingsFilterSchema,
  sanitizeReturnPath,
  sanitizeUrlForLogging,
  stripSensitiveParams,
} from './navigation.js';

describe('navigation contracts and secret sanitization', () => {
  it('accepts valid internal return paths and preserves safe filter params', () => {
    expect(sanitizeReturnPath('/')).toBe('/');
    expect(sanitizeReturnPath('/needs-you')).toBe('/needs-you');
    expect(sanitizeReturnPath('/applications?group=needs_you')).toBe(
      '/applications?group=needs_you',
    );
    expect(sanitizeReturnPath('/applications/rec_abc123')).toBe('/applications/rec_abc123');
    expect(sanitizeReturnPath('/openings?filter=ready')).toBe('/openings?filter=ready');
    expect(sanitizeReturnPath('/profile')).toBe('/profile');
  });

  it('rejects external URLs, protocol-relative URLs, and unsafe paths', () => {
    expect(sanitizeReturnPath('https://evil.example/phish')).toBe('/');
    expect(sanitizeReturnPath('http://evil.example')).toBe('/');
    expect(sanitizeReturnPath('//evil.example/applications')).toBe('/');
    expect(sanitizeReturnPath('/\\evil.example')).toBe('/');
    expect(sanitizeReturnPath('javascript:alert(1)')).toBe('/');
    expect(sanitizeReturnPath('data:text/html,hi')).toBe('/');
    expect(sanitizeReturnPath('/sign-in?returnTo=/home')).toBe('/');
    expect(sanitizeReturnPath('/unknown-external-path')).toBe('/');
    expect(sanitizeReturnPath(null)).toBe('/');
    expect(sanitizeReturnPath(undefined)).toBe('/');
  });

  it('strips invitation and OAuth secrets from return paths and URLs', () => {
    expect(
      sanitizeReturnPath(
        '/applications?group=simulated&code=oauth_code_123&state=csrf_456&invite=inv_789&token=tok_000',
      ),
    ).toBe('/applications?group=simulated');

    expect(
      stripSensitiveParams(
        '/needs-you?access_token=abc&id_token=def&refresh_token=ghi&session=jkl&nonce=mno',
      ),
    ).toBe('/needs-you');

    expect(
      sanitizeUrlForLogging(
        'https://tapjob.example/sign-in?code=secret123&state=abc&invite_token=inv999&returnTo=%2Fapplications',
      ),
    ).toBe('https://tapjob.example/sign-in?returnTo=%2Fapplications');
  });

  it('normalizes invalid URL filters safely', () => {
    expect(applicationsFilterSchema.parse({ group: 'simulated' })).toEqual({
      group: 'simulated',
    });
    expect(applicationsFilterSchema.parse({ group: 'bogus_value' })).toEqual({
      group: 'all',
    });
    expect(applicationsFilterSchema.parse({})).toEqual({
      group: 'all',
    });

    expect(openingsFilterSchema.parse({ filter: 'check_first' })).toEqual({
      filter: 'check_first',
    });
    expect(openingsFilterSchema.parse({ filter: 'invalid' })).toEqual({
      filter: 'all',
    });
  });
});
