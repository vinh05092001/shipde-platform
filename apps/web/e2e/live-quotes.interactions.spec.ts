import { expect, test } from '@playwright/test';
import { ORIGIN, registerLedgerHarness, serve } from './cod-ledger-harness';

registerLedgerHarness(`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import LegacyPage from './src/app/shipping-options/quotes/page';
  import {AuthProvider} from './src/context/AuthContext';
  import {AppShell} from './src/components/shell/AppShell';
  window.mountLedger = at => {history.replaceState(null,'',at);createRoot(document.querySelector('#root')).render(<AuthProvider><AppShell defaultOpen><LegacyPage/></AppShell></AuthProvider>);};
`);
test('legacy quote link preserves warehouse, destination and parcel on the comparison route', async ({
  page,
}) => {
  await page.route(ORIGIN + '/shipping-options/compare?**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<html lang="vi"></html>' })
  );
  const seen = await serve(page, () => ({ json: {} }), {
    at: '/shipping-options/quotes?warehouse_id=wh&destWard=00001&weightGram=850&codVnd=20000',
    list: '/api/v1/shipping-options/comparison',
    permissions: ['shipment:quote_carrier'],
  });
  await expect(page).toHaveURL(/\/shipping-options\/compare\?/);
  const url = new URL(page.url());
  for (const [key, value] of Object.entries({
    warehouse_id: 'wh',
    destWard: '00001',
    weightGram: '850',
    codVnd: '20000',
  }))
    expect(url.searchParams.get(key)).toBe(value);
  expect(seen).toHaveLength(0);
});
