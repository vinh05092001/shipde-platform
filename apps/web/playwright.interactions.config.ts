import { defineConfig, devices } from '@playwright/test';

// Stubbed carrier catalog and accounts interaction suites: each serves its own HTML and API
// responses through page.route, so it needs no app server. The full a11y run (playwright.config.ts) keeps its server.
export default defineConfig({
  testDir: './e2e',
  testMatch: /carrier-(catalog|accounts|accounts-recovery)\.interactions\.spec\.ts$/,
  reporter: [['list']],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
