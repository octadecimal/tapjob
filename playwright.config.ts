import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineConfig } from '@playwright/test';

const port = Number(process.env.PLAYWRIGHT_PORT ?? '4173');
const baseURL = `http://127.0.0.1:${String(port)}`;
const disposableDbPath =
  process.env.TAPJOB_E2E_DB_PATH ??
  join(tmpdir(), `tapjob-e2e-${String(process.pid)}-${String(Date.now())}.sqlite`);

export default defineConfig({
  testDir: './e2e',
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
      TAPJOB_DB_PATH: disposableDbPath,
      TAPJOB_WEB_DIST_DIR: resolve('apps/web/dist'),
    },
  },
});
