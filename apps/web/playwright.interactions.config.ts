import { defineConfig, devices } from '@playwright/test';

// Stubbed interaction suites (carrier catalog, branch activity, claim policies, address
// confirmation, admin MFA reset, user bulk status, support request): each serves its own HTML and
// API responses through page.route, so it needs no app server. The full a11y run
// (playwright.config.ts) keeps its server.
export default defineConfig({
  testDir: './e2e',
  testMatch:
    /(carrier-catalog|branch-activity(-session)?|claim-policies|claim-policies-errors|address-confirmation|admin-mfa-reset|user-bulk-status(-session)?|support-request)\.interactions\.spec\.ts$/,
  reporter: [['list']],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
