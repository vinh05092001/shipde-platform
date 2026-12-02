import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { Route } from '@playwright/test';

// FEAT-COM-02 B1 fixtures for the warehouse-list interaction suites: rows, pages and replies.
export const ORIGIN = 'http://warehouses.test';
export const LIST = '/api/v1/warehouses';
export const SERVER_TEXT = 'SERVER-ONLY-TEXT';
export const id = (n: number) => `22222222-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`;
export const warehouse = (n: number, status = 'active') => ({
  id: id(n),
  merchant_id: '44444444-aaaa-4bbb-8ccc-000000000001',
  name: `Kho số ${n}`,
  code: `WH-${n}`,
  status,
  is_default: n === 1,
  contact_name: 'Nguyễn Văn Kho',
  contact_phone: '0901234567',
  contact_email: null,
  address_line: `${n} Nguyễn Trãi`,
  ward: 'Phường 3',
  district: 'Quận 5',
  city: 'Hồ Chí Minh',
  postal_code: null,
  address_json: {},
  use_different_return_address: false,
  operating_hours: null,
  cutoff_time: '16:00',
  schedule_notes: null,
  contacts_json: null,
  printer_paper_size: 'A6',
  printer_dpi: 203,
  printer_name: null,
  printer_auto_print: false,
  printer_config: null,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
});
export type Query = Record<string, string>;
/** A well-formed page for the query, out of `total` rows. */
export const pageFor = (q: Query, total: number, status = 'active') => {
  const page = Number(q.page);
  const limit = Number(q.limit);
  const first = (page - 1) * limit + 1;
  const count = Math.max(0, Math.min(limit, total - first + 1));
  const data: Record<string, unknown>[] = Array.from({ length: count }, (_, i) =>
    warehouse(first + i, status)
  );
  return { success: true, data, meta: { correlation_id: `corr-${page}`, total, page, limit } };
};

/** Bundles the real warehouses page with esbuild, so the suites need no app server. */
export async function buildPageScript(): Promise<string> {
  const require = createRequire(resolve('package.json'));
  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import WarehousesSettingsPage from './src/app/settings/warehouses/page';
        import { AuthProvider } from './src/context/AuthContext';
        createRoot(document.getElementById('root')).render(
          <AuthProvider><WarehousesSettingsPage /></AuthProvider>);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': JSON.stringify(ORIGIN),
    },
    tsconfig: resolve('tsconfig.json'),
  });
  return bundle.outputFiles[0].text as string;
}

export const reply = (
  route: Route,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
export const failure = (code: string) => ({
  error: { code, message: SERVER_TEXT, retryable: false },
  meta: { correlation_id: `corr-${code}` },
});

/** Holds each request until the test releases it with an answer. */
export const hold = () => {
  const waiting: ((respond: (route: Route) => Promise<void>) => void)[] = [];
  return {
    handler: (route: Route) =>
      new Promise<void>((done) => waiting.push((respond) => void respond(route).then(done))),
    release: (index: number, respond: (route: Route) => Promise<void>) => waiting[index](respond),
    count: () => waiting.length,
  };
};
