import { defineConfig } from '@playwright/test';

const origin = 'http://127.0.0.1:3110';

export default defineConfig({
  testDir: './e2e-visual',
  workers: 1,
  retries: 0,
  snapshotPathTemplate: '{testDir}/snapshots/{arg}{ext}',
  updateSnapshots: 'none',
  use: {
    baseURL: origin,
    browserName: 'chromium',
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    colorScheme: 'light',
    locale: 'vi-VN',
    timezoneId: 'Asia/Ho_Chi_Minh',
    reducedMotion: 'reduce',
    storageState: process.env.SHIPDE_VISUAL_STORAGE_STATE,
  },
  webServer: {
    command: 'pnpm exec next start -H 127.0.0.1 -p 3110',
    url: origin,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
