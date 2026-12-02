import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, type Page, type Route } from '@playwright/test';
import type { ExportJobItem, ExportRowResult } from '@shipde/contracts';

// FEAT-COM-05 Slice B1 harness: the real WarehouseExportLauncher bundle on a stub origin. /me and
// /roles answer an owner whose stored login user has no permissions (as the login response does);
// every /api/v1/exports call is answered from a queue the test fills.
export const ORIGIN = 'http://exports.test';
export const JOB_ID = '7f0c2a1e-5b7d-4c11-9a3e-0d4f6b2c8e91';
export const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type Reply = Parameters<Route['fulfill']>[0] & { delayMs?: number };
export interface Seen {
  method: string;
  path: string;
  key?: string;
  auth?: string;
  body?: unknown;
}

const succeeded = (n: number): ExportRowResult[] =>
  Array.from({ length: n }, (_, i) => ({
    row_index: i,
    entity_id: `wh-${i}`,
    status: 'succeeded' as const,
  }));
const outOfScope = (n: number, from: number): ExportRowResult[] =>
  Array.from({ length: n }, (_, i) => ({
    row_index: from + i,
    status: 'skipped' as const,
    error_code: 'SCOPE_FORBIDDEN',
    error_message: 'Kho nằm ngoài phạm vi',
  }));

export function job(
  overrides: Partial<ExportJobItem> & { exported?: number; skipped?: number } = {}
): ExportJobItem {
  const { exported = 3, skipped = 0, ...rest } = overrides;
  return {
    id: JOB_ID,
    merchant_id: 'm-1',
    user_id: 'u-1',
    resource: 'warehouses',
    format: 'csv',
    status: 'completed',
    total_rows: exported + skipped,
    processed_rows: exported + skipped,
    succeeded_rows: exported,
    failed_rows: skipped,
    file_name: 'shipde_warehouses_7f0c2a1e.csv',
    rule_version: 'export-rules-v1',
    row_results: [...succeeded(exported), ...outOfScope(skipped, exported)],
    created_at: '2026-12-02T08:00:00.000Z',
    completed_at: '2026-12-02T08:00:01.000Z',
    ...rest,
  };
}

export const created = (data: ExportJobItem, status = 201): Reply => ({
  status,
  json: { data, meta: { correlation_id: 'corr-ok', timestamp: '2026-12-02T08:00:01.000Z' } },
});
export const failure = (status: number, code: string, extra: object = {}): Reply => ({
  status,
  json: {
    error: { code, message: 'backend diagnostic 0901234567', retryable: status >= 500, ...extra },
    meta: { correlation_id: `corr-${status}` },
  },
});
export const csv = (): Reply => ({
  status: 200,
  contentType: 'text/csv; charset=utf-8',
  body: '﻿Mã kho,Tên kho\nHCM-01,Kho Quận 1\n',
});

let script: string | undefined;
async function bundle(): Promise<string> {
  if (script) return script;
  const require = createRequire(resolve('package.json'));
  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const result = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { WarehouseExportLauncher } from './src/features/exports';
        createRoot(document.getElementById('root')).render(<WarehouseExportLauncher />);`,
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
  script = result.outputFiles[0].text as string;
  return script;
}

export interface Harness {
  replies: Reply[];
  seen: Seen[];
  problems: string[];
  allowed: number[];
  aborted: string[];
}

export const launcher = (page: Page) =>
  page.getByRole('button', { name: 'Xuất danh sách kho', exact: true });

/** Opens the dialog with a session token and records every request and unexpected problem. */
export async function openHarness(page: Page, role = 'OWNER', open = true): Promise<Harness> {
  const h: Harness = { replies: [], seen: [], problems: [], allowed: [], aborted: [] };
  page.on('requestfailed', (r) => h.aborted.push(new URL(r.url()).pathname));
  page.on('pageerror', (e) => h.problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      h.problems.push(`console: ${m.text()}`);
  });
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.protocol !== 'blob:' && url.origin !== ORIGIN) h.problems.push(`foreign: ${r.url()}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && !h.allowed.includes(r.status()))
      h.problems.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Kho hàng</title></head><body><main id="root"></main></body></html>',
    })
  );
  await page.route(`${ORIGIN}/api/v1/exports**`, async (route) => {
    const request = route.request();
    const headers = request.headers();
    h.seen.push({
      method: request.method(),
      path: new URL(request.url()).pathname,
      key: headers['idempotency-key'],
      auth: headers.authorization,
      body: request.method() === 'POST' ? request.postDataJSON() : undefined,
    });
    const reply = h.replies.shift() ?? failure(500, 'UNEXPECTED_CALL');
    const { delayMs, ...fulfill } = reply;
    if (delayMs) await new Promise((done) => setTimeout(done, delayMs));
    await route.fulfill(fulfill).catch(() => undefined);
  });
  await page.route(`${ORIGIN}/api/v1/me`, (route) =>
    route.fulfill({ json: { data: { id: 'u-1', role } } })
  );
  await page.route(`${ORIGIN}/api/v1/roles`, (route) =>
    route.fulfill({
      json: {
        data: {
          roles: [
            {
              id: 'r-o',
              code: 'OWNER',
              is_system: true,
              permissions: [{ code: 'iam:shop_config' }],
            },
            {
              id: 'r-f',
              code: 'FINANCE',
              is_system: true,
              permissions: [{ code: 'iam:shop_view' }],
            },
          ],
        },
      },
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_token', 'session-token-1');
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u-1', role: 'OWNER' }));
  });
  await page.addScriptTag({ content: await bundle() });
  if (!open) return h;
  await launcher(page).click();
  await expect(page.getByRole('dialog', { name: 'Xuất danh sách kho (CSV)' })).toBeVisible();
  return h;
}

/**
 * Answers the next fetch to `path` in the page with only a status line and headers: the body
 * starts but never finishes until the request is aborted, like a 403 whose body is still loading.
 * Returns a probe that counts how often the stalled answer was served.
 */
export async function stallNextResponse(page: Page, method: string, path: string, status: number) {
  await page.evaluate(
    ({ method, url, status }) => {
      const real = window.fetch;
      const w = window as unknown as { stalled: number };
      w.stalled = 0;
      window.fetch = (input, init) => {
        const same = String(input) === url && (init?.method ?? 'GET') === method;
        if (!same || w.stalled > 0) return real(input, init);
        w.stalled += 1;
        let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
            controller.enqueue(new TextEncoder().encode('{"error":{"code":"FORB'));
          },
        });
        init?.signal?.addEventListener('abort', () =>
          stream?.error(new DOMException('The operation was aborted.', 'AbortError'))
        );
        return Promise.resolve(
          new Response(body, { status, headers: { 'Content-Type': 'application/json' } })
        );
      };
    },
    { method, url: `${ORIGIN}${path}`, status }
  );
  return () => page.evaluate(() => (window as unknown as { stalled: number }).stalled);
}
