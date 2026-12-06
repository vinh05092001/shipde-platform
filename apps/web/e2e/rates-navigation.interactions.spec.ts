import { expect, test } from '@playwright/test';
import { registerLedgerHarness, serve } from './cod-ledger-harness';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
import Documents from './src/app/reconciliation/rates/documents/page';
import EffectiveRate from './src/app/reconciliation/rates/effective/page';
import EffectiveClaims from './src/app/reconciliation/rates/claims/effective/page';
const routes = {
  '/reconciliation/rates/documents': Documents,
  '/reconciliation/rates/effective': EffectiveRate,
  '/reconciliation/rates/claims/effective': EffectiveClaims,
};
window.mountLedger = (path) => {
  window.history.replaceState({}, '', path);
  const Screen = routes[path];
  createRoot(document.getElementById('root')).render(
    React.createElement(AuthProvider, null,
      React.createElement(AppShell, { defaultOpen: true }, React.createElement(Screen))
    )
  );
};`;

registerLedgerHarness(APP);

const targets = [
  ['/reconciliation/rates/documents', 'Hợp đồng & phụ lục'],
  ['/reconciliation/rates/effective', 'Biểu giá hiệu lực'],
  ['/reconciliation/rates/claims/effective', 'Khiếu nại hiệu lực'],
] as const;

for (const [path, name] of targets) {
  test(`keeps all rate destinations reachable from ${path}`, async ({ page }) => {
    await serve(
      page,
      () => ({ status: 200, json: { data: [], meta: { correlation_id: 'fixture' } } }),
      {
        at: path,
        match: /\/api\/v1\/(?!me\b|roles\b)/,
      }
    );
    const nav = page.getByRole('navigation', { name: 'Biểu giá và chính sách' });
    await expect(nav.getByRole('link')).toHaveCount(7);
    await expect(nav.getByRole('link', { name, exact: true })).toHaveAttribute(
      'aria-current',
      'page'
    );
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  });
}
