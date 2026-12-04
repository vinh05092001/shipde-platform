import { defineConfig, devices } from '@playwright/test';

// Stubbed interaction suites: every e2e/*.interactions.spec.ts serves its own HTML and API
// responses through page.route, so it needs no app server. New suites are picked up by name;
// a suite that needs a live server belongs in e2e/live instead. The full a11y run
// (playwright.config.ts) keeps its server.
export default defineConfig({
  testDir: './e2e',
  testMatch: /\.interactions\.spec\.ts$/,
  reporter: [['list']],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
