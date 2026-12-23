import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineConfig } from '@playwright/test';

const port = Number(process.env.PLAYWRIGHT_PORT ?? '4173');
const baseURL = `http://127.0.0.1:${String(port)}`;

const callerDbPath = process.env.TAPJOB_E2E_DB_PATH?.trim();
let ownedDbDir: string | undefined;
if (callerDbPath === undefined || callerDbPath.length === 0) {
  ownedDbDir = process.env.TAPJOB_E2E_OWNED_DB_DIR?.trim();
  if (ownedDbDir === undefined || ownedDbDir.length === 0) {
    ownedDbDir = mkdtempSync(join(tmpdir(), 'tapjob-e2e-'));
    process.env.TAPJOB_E2E_OWNED_DB_DIR = ownedDbDir;
  }
}

const dbPath =
  ownedDbDir !== undefined ? join(ownedDbDir, 'e2e.sqlite') : (callerDbPath ?? '');

export default defineConfig({
  testDir: './e2e',
  globalTeardown: './e2e/global-teardown.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'phone-320',
      use: {
        browserName: 'chromium',
        viewport: { width: 320, height: 667 },
      },
    },
    {
      name: 'desktop-1280',
      use: {
        browserName: 'chromium',
        viewport: { width: 1280, height: 800 },
      },
    },
  ],
  webServer: {
    command: 'node apps/api/dist/main.js',
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      HOST: '127.0.0.1',
      PORT: String(port),
      TAPJOB_DB_PATH: dbPath,
      TAPJOB_WEB_DIST_DIR: resolve('apps/web/dist'),
      ...(ownedDbDir !== undefined
        ? { TAPJOB_STOP_FILE: join(ownedDbDir, 'stop.signal') }
        : {}),
    },
  },
});
