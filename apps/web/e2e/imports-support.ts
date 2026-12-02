import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { ImportRow, ImportSummary } from '@shipde/contracts';

// Shared harness for FEAT-COM-04 Slice B1 (AC-COM-04-10a..10e): real esbuild-bundled
// ImportsScreen against stubbed /api/v1/imports* responses. Fails on page errors,
// console errors, foreign/failed requests, and undeclared HTTP 4xx/5xx responses.
export const ORIGIN = 'http://imports.test';
export const API_PREFIX = `${ORIGIN}/api/v1/imports`;
export const FULL_HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0';
export const SECRET_RAW_PHONE = '0909888777';
export const SECRET_RAW_ADDRESS = '123 Duong Bi Mat Quan 1';

export function makeSummary(overrides: Partial<ImportSummary> = {}): ImportSummary {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    merchant_id: '22222222-2222-4222-8222-222222222222',
    template_type: 'branches',
    file_name: 'chi-nhanh-thang-12.csv',
    file_size: 2048,
    file_hash: FULL_HASH,
    mime_type: 'text/csv',
    status: 'STAGED',
    revision: 2,
    total_rows: 10,
    valid_rows: 9,
    error_rows: 0,
    warning_rows: 1,
    created_at: '2026-12-02T09:30:00.000Z',
    updated_at: '2026-12-02T09:31:00.000Z',
    ...overrides,
  };
}

export function makeRow(overrides: Partial<ImportRow> = {}): ImportRow {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    import_id: '11111111-1111-4111-8111-111111111111',
    row_number: 1,
    raw_data: { contact_phone: SECRET_RAW_PHONE, address_line: SECRET_RAW_ADDRESS },
    normalized_data: { contact_phone: SECRET_RAW_PHONE, address_line: SECRET_RAW_ADDRESS },
    status: 'ERROR',
    scope_identifier: 'BR-HN-01',
    issues: [
      {
        field: 'branch_code',
        code: 'INVALID_BRANCH_CODE',
        severity: 'BLOCKING',
        message: 'Mã chi nhánh không đúng định dạng cho phép',
      },
    ],
    created_at: '2026-12-02T09:31:00.000Z',
    ...overrides,
  };
}

export const errorEnvelope = (
  status: number,
  code: string,
  correlationId: string,
  extra: Record<string, unknown> = {}
) => ({
  status,
  json: {
    error: {
      code,
      message: 'BACKEND_DIAGNOSTIC_SECRET_TEXT',
      ...extra,
    },
    meta: { correlation_id: correlationId },
  },
});

export const listEnvelope = (
  items: ImportSummary[],
  total = items.length,
  correlationId = 'corr-list'
) => ({
  status: 200,
  json: {
    success: true,
    data: items,
    meta: { correlation_id: correlationId, total },
  },
});

export const detailEnvelope = (
  imp: ImportSummary,
  revisions: ImportSummary[] = [imp],
  status = 200,
  correlationId = 'corr-detail'
) => ({
  status,
  json: {
    success: true,
    data: {
      import: imp,
      mapping: [],
      preview_rows: [],
      revisions,
    },
    meta: { correlation_id: correlationId },
  },
});

export const rowsEnvelope = (
  rows: ImportRow[],
  total = rows.length,
  page = 1,
  limit = 50,
  correlationId = 'corr-rows'
) => ({
  status: 200,
  json: {
    success: true,
    data: rows,
    meta: { correlation_id: correlationId, total, page, limit },
  },
});

let bundleScript: string | null = null;
let tokenCss: string | null = null;

async function ensureBundle(): Promise<{ bundleScript: string; tokenCss: string }> {
  if (bundleScript !== null && tokenCss !== null) {
    return { bundleScript, tokenCss };
  }
  const globalsRaw = readFileSync(resolve('src/app/globals.css'), 'utf8');
  const css = globalsRaw.replace(/@import[^;]+;/g, '');
  const require = createRequire(resolve('package.json'));
  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ImportsScreen } from './src/features/imports';
        const root = createRoot(document.getElementById('root'));
        root.render(<ImportsScreen />);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': `"${ORIGIN}"`,
    },
    tsconfig: resolve('tsconfig.json'),
  });
  const script: string = bundle.outputFiles[0].text;
  bundleScript = script;
  tokenCss = css;
  return { bundleScript: script, tokenCss: css };
}

interface PageTracker {
  problems: string[];
  allowedStatuses: number[];
}

const trackers = new WeakMap<Page, PageTracker>();

export function allowStatuses(page: Page, ...statuses: number[]): void {
  trackers.get(page)!.allowedStatuses.push(...statuses);
}

export async function mountScreen(page: Page, token = 'test-token'): Promise<void> {
  const { bundleScript: script } = await ensureBundle();
  await page.goto(`${ORIGIN}/`);
  await page.evaluate((t) => {
    localStorage.setItem('shipde_token', t);
    const origRevoke = URL.revokeObjectURL.bind(URL);
    (window as unknown as { __revokedUrls: string[] }).__revokedUrls = [];
    URL.revokeObjectURL = (url: string) => {
      (window as unknown as { __revokedUrls: string[] }).__revokedUrls.push(url);
      origRevoke(url);
    };
  }, token);
  await page.addScriptTag({ content: script });
}

export function registerImportsHarness(): void {
  test.beforeAll(async () => {
    await ensureBundle();
  });

  test.beforeEach(async ({ page }) => {
    const { tokenCss: css } = await ensureBundle();
    const tracker: PageTracker = { problems: [], allowedStatuses: [] };
    trackers.set(page, tracker);

    page.on('pageerror', (err) => tracker.problems.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
        tracker.problems.push(`console: ${msg.text()}`);
      }
    });
    page.on('request', (req) => {
      const url = req.url();
      if (!url.startsWith('blob:') && new URL(url).origin !== ORIGIN) {
        tracker.problems.push(`foreign: ${url}`);
      }
    });
    page.on('requestfailed', (req) => tracker.problems.push(`failed: ${req.url()}`));
    page.on('response', (res) => {
      if (res.status() >= 400 && !tracker.allowedStatuses.includes(res.status())) {
        tracker.problems.push(`HTTP ${res.status()}: ${res.url()}`);
      }
    });

    await page.route(`${ORIGIN}/`, (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>SCR-IMPORT-01</title><style>${css}</style></head><body><main id="root"></main></body></html>`,
      })
    );
  });

  test.afterEach(async ({ page }) => {
    expect(trackers.get(page)?.problems).toEqual([]);
  });
}
