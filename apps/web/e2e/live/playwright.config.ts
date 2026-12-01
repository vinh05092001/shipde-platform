import { defineConfig, devices } from '@playwright/test';

/**
 * FEAT-COM-09 live E2E: built web, API and worker on a private PostgreSQL and Redis. Nothing here
 * proxies or stubs the API, so CORS is tested as a browser sees it. The `*.live.ts` name keeps these
 * tests out of the default suite. After a build: `playwright test -c e2e/live/playwright.config.ts`.
 */
export default defineConfig({
  testDir: '.',
  testMatch: /\.live\.ts$/,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  outputDir: '../../test-results/live',
  reporter: [['list']],
  use: { baseURL: 'http://localhost:3000' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
