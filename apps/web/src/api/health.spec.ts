import { describe, expect, it } from 'vitest';
import { fetchSameOriginHealth } from './health';

describe('fetchSameOriginHealth', () => {
  it('requests relative /api/health and validates the response', async () => {
    let requestedUrl = '';
    const result = await fetchSameOriginHealth((url) => {
      requestedUrl = url;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            status: 'ok',
            service: 'tapjob-api',
            database: 'ok',
            schemaVersion: 2,
            timestamp: '2026-12-22T21:15:00.000Z',
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    });

    expect(requestedUrl).toBe('/api/health');
    expect(result.status).toBe('ok');
    expect(result.schemaVersion).toBe(2);
  });

  it('rejects non-2xx responses and malformed payloads', async () => {
    await expect(
      fetchSameOriginHealth(() => Promise.resolve(new Response('Server error', { status: 503 }))),
    ).rejects.toThrow('Health check failed with status 503');

    await expect(
      fetchSameOriginHealth(() =>
        Promise.resolve(
          new Response(JSON.stringify({ status: 'unknown' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        ),
      ),
    ).rejects.toThrow();
  });
});
