import type { Page } from '@playwright/test';

/**
 * Shared pieces for the PermissionGate specs (event audit 08/12, P2): a screen the role's API would
 * refuse shows a clear state and sends no request.
 */
export const PLATFORM_ME = {
  id: 'pa1',
  role: 'PLATFORM_ADMIN',
  merchant_id: null,
  status: 'active',
  full_name: 'Quản trị nền tảng',
};

/** Bundled harness entry that mounts the page for `at` inside the real AuthProvider and AppShell. */
export function gatedPagesApp(pages: Record<string, string>, recordId?: string) {
  const imports = Object.entries(pages)
    .map(([, file], index) => `import Page${index} from '${file}';`)
    .join('\n');
  const table = Object.keys(pages)
    .map((at, index) =>
      recordId && pages[at].includes('[id]')
        ? `'${at}': () => Page${index}({ params: Promise.resolve({ id: '${recordId}' }), searchParams: Promise.resolve({}) }),`
        : `'${at}': () => <Page${index} />,`
    )
    .join('\n');
  return `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  ${imports}
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  const pages = { ${table} };
  window.mountLedger = async (at) => {
    window.history.replaceState(null, '', at);
    const screen = await pages[at]();
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen>{screen}</AppShell></AuthProvider>);
  };
`;
}

/**
 * Every API path the screen asked for, apart from the shell's own reads (/me, plus /roles for shop
 * roles; the Platform Admin shell never reads /roles, so there it counts).
 */
export function screenCalls(page: Page, shellPaths = ['/api/v1/me', '/api/v1/roles']) {
  const calls: string[] = [];
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    if (pathname.startsWith('/api/') && !shellPaths.includes(pathname)) {
      calls.push(`${r.method()} ${pathname}`);
    }
  });
  return calls;
}

export async function signInAsPlatformAdmin(page: Page) {
  await page.evaluate((me) => {
    localStorage.setItem('shipde_user', JSON.stringify(me));
  }, PLATFORM_ME);
}

/**
 * Resolves once the shell's failed /roles read (the 500 from `rolesFailures`) has finished
 * loading. The shell leaves that error body unread, and its "Thử lại" aborts the previous read;
 * clicking before Chromium finished the body would record an aborted /roles request. Call before
 * `serve` and await before the retry click.
 */
export function failedRolesSettled(page: Page) {
  return page.waitForEvent('requestfinished', {
    predicate: async (request) =>
      new URL(request.url()).pathname === '/api/v1/roles' &&
      (await request.response())?.status() === 500,
  });
}
