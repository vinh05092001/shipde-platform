import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { Route } from '@playwright/test';

// FEAT-COM-02 B3 fixtures for branch-list.interactions.spec.ts: rows, pages and stubbed replies.
export const ORIGIN = 'http://branches.test';
export const LIST = '/api/v1/branches';
export const SERVER_TEXT = 'SERVER-ONLY-TEXT';
export const id = (n: number) => `33333333-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`;
export const branch = (n: number, status = 'ACTIVE') => ({
  id: id(n),
  merchant_id: '44444444-aaaa-4bbb-8ccc-000000000001',
  name: `Chi nhánh số ${n}`,
  code: `BR-${n}`,
  address: `${n} Nguyễn Trãi, Quận 5, TP.HCM`,
  phone: '0901234567',
  is_default: n === 1,
  status,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
});
export type Query = Record<string, string>;
/** A well-formed page for the query, out of `total` rows. */
export const pageFor = (q: Query, total: number, status = 'ACTIVE', canEdit = true) => {
  const page = Number(q.page);
  const limit = Number(q.limit);
  const first = (page - 1) * limit + 1;
  const count = Math.max(0, Math.min(limit, total - first + 1));
  const branches = Array.from({ length: count }, (_, i) => branch(first + i, status));
  return {
    success: true,
    data: { branches, can_edit: canEdit },
    meta: { correlation_id: `corr-${page}`, total, page, limit },
  };
};

/** Bundles the real branches page with esbuild, so the suite needs no app server. */
export async function buildPageScript(): Promise<string> {
  const require = createRequire(resolve('package.json'));
  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import BranchesSettingsPage from './src/app/settings/branches/page';
        import { AuthProvider } from './src/context/AuthContext';
        createRoot(document.getElementById('root')).render(
          <AuthProvider><BranchesSettingsPage /></AuthProvider>);`,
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

export const hold = () => {
  const waiting: ((respond: (route: Route) => Promise<void>) => void)[] = [];
  return {
    handler: (route: Route) =>
      new Promise<void>((done) => waiting.push((respond) => void respond(route).then(done))),
    release: (index: number, respond: (route: Route) => Promise<void>) => waiting[index](respond),
    count: () => waiting.length,
  };
};
