import { describe, expect, it } from 'vitest';
import {
  applicationsFilterSchema,
  isInviteConsumptionPath,
  openingsFilterSchema,
  sanitizeReturnPath,
  sanitizeUrlForLogging,
  stripSensitiveParams,
} from './navigation.js';

describe('navigation contracts and secret sanitization', () => {
  it('accepts valid internal return paths including /admin and preserves safe filter params', () => {
    expect(sanitizeReturnPath('/')).toBe('/');
    expect(sanitizeReturnPath('/admin')).toBe('/admin');
    expect(sanitizeReturnPath('/needs-you')).toBe('/needs-you');
    expect(sanitizeReturnPath('/applications?group=needs_you')).toBe(
      '/applications?group=needs_you',
    );
    expect(sanitizeReturnPath('/applications/rec_abc123')).toBe('/applications/rec_abc123');
    expect(sanitizeReturnPath('/openings?filter=ready')).toBe('/openings?filter=ready');
    expect(sanitizeReturnPath('/profile')).toBe('/profile');
    expect(sanitizeReturnPath('/answers')).toBe('/answers');
    expect(sanitizeReturnPath('/answers/saturday_availability')).toBe(
      '/answers/saturday_availability',
    );
    expect(sanitizeReturnPath('/answers/saturday_availability?token=secret&next=/admin')).toBe(
      '/answers/saturday_availability',
    );
    expect(sanitizeReturnPath('/start')).toBe('/start');
    expect(sanitizeReturnPath('/start/location')).toBe('/start/location');
    expect(sanitizeReturnPath('/start/roles?mode=edit')).toBe('/start/roles?mode=edit');
    expect(sanitizeReturnPath('/start/roles?mode=invalid')).toBe('/start/roles');
    expect(sanitizeReturnPath('/start/location?token=secret&next=/admin')).toBe('/start/location');
  });

  it('rejects external URLs, protocol-relative URLs, /signin, invite paths, and unsafe paths', () => {
    expect(sanitizeReturnPath('https://evil.example/phish')).toBe('/');
    expect(sanitizeReturnPath('http://evil.example')).toBe('/');
    expect(sanitizeReturnPath('//evil.example/applications')).toBe('/');
    expect(sanitizeReturnPath('/\\evil.example')).toBe('/');
    expect(sanitizeReturnPath('javascript:alert(1)')).toBe('/');
    expect(sanitizeReturnPath('data:text/html,hi')).toBe('/');
    expect(sanitizeReturnPath('/signin?returnTo=/admin')).toBe('/');
    expect(sanitizeReturnPath('/sign-in?returnTo=/home')).toBe('/');
    expect(sanitizeReturnPath('/invite/one-time-secret-token')).toBe('/');
    expect(sanitizeReturnPath('/invitations/one-time-secret-token')).toBe('/');
    expect(sanitizeReturnPath('/start/unknown-step')).toBe('/');
    expect(sanitizeReturnPath('/unknown-external-path')).toBe('/');
    expect(sanitizeReturnPath(null)).toBe('/');
    expect(sanitizeReturnPath(undefined)).toBe('/');
  });

  it('strips invitation/OAuth secrets, nested return links, and hash fragments from return paths', () => {
    expect(
      sanitizeReturnPath(
        '/applications?group=simulated&code=oauth_code_123&state=csrf_456&invite=inv_789&token=tok_000',
      ),
    ).toBe('/applications?group=simulated');

    expect(
      sanitizeReturnPath(
        '/applications?group=needs_you&returnTo=https%3A%2F%2Fevil.example&next=%2F%2Fevil.example#access_token=frag_secret',
      ),
    ).toBe('/applications?group=needs_you');

    expect(
      stripSensitiveParams(
        '/needs-you?access_token=abc&id_token=def&refresh_token=ghi&session=jkl&nonce=mno#token=frag',
      ),
    ).toBe('/needs-you');
  });

  it('redacts invitation paths, fragments, and nested secrets in logged URLs', () => {
    expect(
      sanitizeUrlForLogging(
        'https://tapjob.example/sign-in?code=secret123&state=abc&invite_token=inv999&returnTo=%2Fapplications%3Fgroup%3Dsimulated%26token%3Dnested_secret#id_token=frag_secret',
      ),
    ).toBe('https://tapjob.example/sign-in?returnTo=%2Fapplications%3Fgroup%3Dsimulated');

    expect(
      sanitizeUrlForLogging(
        'https://tapjob.example/invite/one-time-secret-xyz?returnTo=https%3A%2F%2Fevil.example#state=abc',
      ),
    ).toBe('https://tapjob.example/invite/[redacted]?returnTo=%2F');

    expect(sanitizeUrlForLogging('/invitations/abc123?invite=raw#access_token=xyz')).toBe(
      '/invitations/[redacted]',
    );
  });

  it('identifies invite consumption routes so tokens are cleared only after consumption', () => {
    expect(isInviteConsumptionPath('/invite')).toBe(true);
    expect(isInviteConsumptionPath('/invite/abc123')).toBe(true);
    expect(isInviteConsumptionPath('/invitations/abc123')).toBe(true);
    expect(isInviteConsumptionPath('/sign-in')).toBe(false);
    expect(isInviteConsumptionPath('/applications')).toBe(false);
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
