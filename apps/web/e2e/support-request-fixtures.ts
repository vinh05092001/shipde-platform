import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { Route } from '@playwright/test';

// FEAT-SUP-01 Slice B1 fixtures for support-request.interactions.spec.ts.
export const ORIGIN = 'http://support.test';
export const CREATE = '/api/v1/support/requests';
// Seeded and PostgreSQL ids are any canonical 8-4-4-4-12 hex UUID.
export const TICKET = 'c0000000-0000-0000-0000-00000000000a';
export const OTHER = 'c0000000-0000-0000-0000-00000000000b';
export const SERVER_TEXT = 'SERVER-ONLY-TEXT';
export const SUBJECT = 'Không in được nhãn GHN';
export const DESCRIPTION = 'Bấm in nhãn cho đơn GHN thì trang báo lỗi và không tải được tệp PDF.';

export const ticket = (over: Record<string, unknown> = {}) => ({
  data: {
    id: TICKET,
    merchant_id: '00000000-0000-4000-8000-0000000000aa',
    creator_id: '00000000-0000-4000-8000-000000000001',
    subject: SUBJECT,
    status: 'OPEN',
    version: 1,
    context_type: 'NONE',
    context_id: null,
    created_at: '2026-12-02T03:04:05.000Z',
    updated_at: '2026-12-02T03:04:05.000Z',
    description: DESCRIPTION,
    ...over,
  },
});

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
export const created = (route: Route, id = TICKET) =>
  reply(route, 201, { data: { id } }, { 'x-correlation-id': 'corr-created' });

/** The real support screens inside AuthProvider; `endSession` signs out like the account menu. */
export async function buildSupportBundle(): Promise<string> {
  const require = createRequire(resolve('package.json'));
  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { NewSupportRequest, SupportRequestPage } from './src/features/support';
        import { AuthProvider, useAuth } from './src/context/AuthContext';
        function SessionProbe() { window.endSession = useAuth().logout; return null; }
        const root = createRoot(document.getElementById('root'));
        window.renderNew = () => root.render(<AuthProvider><SessionProbe /><NewSupportRequest /></AuthProvider>);
        window.renderDetail = (id) => root.render(<AuthProvider><SupportRequestPage id={id} /></AuthProvider>);`,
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
  return bundle.outputFiles[0].text;
}
