import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { parseHealthResponse } from '@tapjob/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { SQLITE_MIGRATIONS } from '../src/database/index.js';

describe('Same-origin NestJS health API and SPA static serving', () => {
  const tempDirs: string[] = [];
  let app: INestApplication | undefined;

  function createTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    if (app !== undefined) {
      await app.close();
      app = undefined;
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves validated health status at GET /api/health and returns 404 JSON for unknown /api routes', async () => {
    const dir = createTempDir('tapjob-health-');
    const webDir = createTempDir('tapjob-web-dist-');
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><body>Tapjob SPA</body></html>');

    app = await createApp({
      dbPath: join(dir, 'health.sqlite'),
      webDistDir: webDir,
    });
    await app.init();

    const httpServer = app.getHttpServer() as Parameters<typeof request>[0];
    const healthRes = await request(httpServer).get('/api/health').expect(200);
    const parsed = parseHealthResponse(healthRes.body);
    expect(parsed.status).toBe('ok');
    expect(parsed.service).toBe('tapjob-api');
    expect(parsed.database).toBe('ok');
    expect(parsed.schemaVersion).toBe(SQLITE_MIGRATIONS[SQLITE_MIGRATIONS.length - 1]?.version);

    // Unknown /api/* routes must return JSON 404, not SPA index.html
    const missingApi = await request(httpServer).get('/api/does-not-exist').expect(404);
    expect(missingApi.headers['content-type']).toMatch(/application\/json/);

    // Same-origin non-/api route serves SPA index.html
    const spaRes = await request(httpServer).get('/').expect(200);
    expect(spaRes.text).toContain('Tapjob SPA');
  });
});
