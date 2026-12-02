import { defineConfig, devices } from '@playwright/test';

// Stubbed interaction suites (carrier catalog, claim policies): they serve their own HTML and API
// responses through page.route, so they need no app server. The full a11y run
// (playwright.config.ts) keeps its server.
export default defineConfig({
  testDir: './e2e',
  testMatch: /(carrier-catalog|claim-policies|claim-policies-errors)\.interactions\.spec\.ts$/,
  reporter: [['list']],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
