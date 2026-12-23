import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';
import { prepareE2eDatabase } from './e2e/disposable-db';

const port = Number(process.env.PLAYWRIGHT_PORT ?? '4173');
const baseURL = `http://127.0.0.1:${String(port)}`;
const preparedDb = prepareE2eDatabase();
const appDir = process.env.E2E_APP_DIR ? resolve(process.env.E2E_APP_DIR) : undefined;
const apiCwd = appDir ? resolve(appDir, 'api') : undefined;
const apiCommand = appDir ? 'node dist/main.js' : 'node apps/api/dist/main.js';
const webDistDir = appDir ? resolve(appDir, 'web/dist') : resolve('apps/web/dist');

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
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
    command: apiCommand,
    ...(apiCwd !== undefined ? { cwd: apiCwd } : {}),
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      HOST: '127.0.0.1',
      PORT: String(port),
      TAPJOB_DB_PATH: preparedDb.dbPath,
      TAPJOB_WEB_DIST_DIR: webDistDir,
      TAPJOB_AUTH_PROVIDER: 'fake',
      TAPJOB_ALLOW_FAKE_AUTH: 'true',
      TAPJOB_OPERATOR_GOOGLE_SUB: 'fake-sub-operator-dana',
      TAPJOB_OPERATOR_EMAIL: 'dana.whitfield@example.com',
      TAPJOB_OPERATOR_NAME: 'Dana Whitfield',
      TAPJOB_SEED_OPERATOR_DEMO: 'populated',
      ...(preparedDb.stopFile !== undefined ? { TAPJOB_STOP_FILE: preparedDb.stopFile } : {}),
    },
  },
});
