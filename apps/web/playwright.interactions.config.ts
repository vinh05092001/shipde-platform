import { defineConfig, devices } from '@playwright/test';

// Stubbed interaction suites (carrier catalog, accounts, capabilities and connection test, branch
// activity, claim policies, address confirmation, admin MFA reset, return evidence, branch list,
// support request, branch CSV upload, shipment draft, shipment recovery, audit log): each serves its
// own HTML and API responses through page.route, so it needs no app server. The full a11y run
// (playwright.config.ts) keeps its server.
export default defineConfig({
  testDir: './e2e',
  testMatch:
    /(carrier-catalog|carrier-capabilities|branch-activity(-session)?|claim-policies|claim-policies-errors|address-confirmation|admin-mfa-reset|return-evidence|return-evidence-session|branch-list|branch-list-recovery|support-request|imports-upload|imports-session|login-form|carrier-connection-test|carrier-fallback|shipment-draft|shipment-draft-recovery|shipment-draft-storage|shipment-recovery|audit-log(-resubmit)?|carrier-accounts|carrier-accounts-recovery|claim-policies-create|claim-policies-session|claim-policies-held)\.interactions\.spec\.ts$/,
  reporter: [['list']],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
