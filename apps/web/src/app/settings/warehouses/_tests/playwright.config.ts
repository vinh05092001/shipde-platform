import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';

// Run from apps/web. Both modes exercise the same page and warehouse/preview fixture.
const production = process.env.WAREHOUSE_PRODUCTION_PROOF === '1';
const origin = 'http://127.0.0.1:3172';

export default defineConfig({
  testDir: '.',
  testMatch: 'pickup.interactions.spec.ts',
  outputDir: resolve(
    'test-results',
    production ? 'warehouse-pickup-production' : 'warehouse-pickup'
  ),
  workers: 1,
  use: { baseURL: production ? origin : 'http://warehouses.test', serviceWorkers: 'block' },
  webServer: production
    ? {
        cwd: process.cwd(),
        command: 'bun run next start -H 127.0.0.1 -p 3172',
        url: origin,
        reuseExistingServer: false,
      }
    : undefined,
});
