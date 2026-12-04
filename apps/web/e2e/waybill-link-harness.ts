import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { Page, Route } from '@playwright/test';

// FEAT-SHP-04 Slice B (AC-SHP-04-06) harness for waybill-link.interactions.spec.ts: the real
// WaybillLinkPage inside AuthProvider, with getShipmentDraft, getShipmentDraftRecovery and
// linkShipmentWaybill served by page.route.
export const ORIGIN = 'http://waybill-link.test';
export const DRAFT = '5a0e7c1d-3b2f-4a6e-9c8d-7f6e5d4c3b2a';
export const ACCOUNT = '7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';
export const USER = '11111111-2222-4333-8444-555555555555';
export const SHIPMENT = '22222222-3333-4444-8555-666666666666';
export const SERVER_TEXT = 'SERVER-ONLY-TEXT';
const at = '2026-12-04T02:15:00.000Z';

export interface Stub {
  status: number;
  json: unknown;
}
export const draft = (version: number, status = 'DRAFT'): Stub => ({
  status: 200,
  json: {
    data: {
      id: DRAFT,
      source_order_id: USER,
      status,
      version,
      weight_gram: 500,
      length_cm: null,
      width_cm: null,
      height_cm: null,
      declared_value_vnd: 300000,
      cod_vnd: 250000,
      fee_payer: 'RECIPIENT',
      note: null,
      created_by: USER,
      created_at: at,
      updated_by: USER,
      updated_at: at,
    },
    meta: { correlation_id: `corr-draft-${version}` },
  },
});
export const plan = (accounts = [ACCOUNT]): Stub => ({
  status: 200,
  json: {
    data: {
      draft_id: DRAFT,
      draft_version: 2,
      evidence_date: '2026-11-28',
      no_option: true,
      actions: ['KEEP_DRAFT', 'MANUAL_CARRIER'],
      editable: true,
      input_issues: [],
      accounts: accounts.map((account_id) => ({
        account_id,
        carrier_code: 'GHN',
        outcome: 'MANUAL_ONLY',
        reason: 'UNVERIFIED',
        actions: ['MANUAL_CARRIER'],
      })),
    },
    meta: { correlation_id: 'corr-plan' },
  },
});
export const linked = (status: number, version: number, waybill: string, source = 'MANUAL') => ({
  status,
  json: {
    data: {
      shipment_id: SHIPMENT,
      draft_id: DRAFT,
      source_order_id: USER,
      status: 'CREATED',
      draft_version: version,
      carrier_account_id: ACCOUNT,
      carrier_code: 'GHN',
      waybill_code: waybill.toUpperCase(),
      source,
      linked_by: USER,
      linked_at: at,
    },
    meta: { correlation_id: 'corr-link' },
  },
});
export const failure = (status: number, code = 'X', extra: object = {}): Stub => ({
  status,
  json: {
    error: { code, message: SERVER_TEXT, retryable: status >= 500, ...extra },
    meta: { correlation_id: `corr-${status}` },
  },
});

export type Answer = Stub | 'drop' | ((route: Route) => Promise<void>);
export interface Harness {
  draft: Answer[];
  plan: Answer[];
  link: Answer[];
  posts: unknown[];
  problems: string[];
}

export async function buildBundle(): Promise<string> {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { WaybillLinkPage } from './src/features/waybill-link';
        import { AuthProvider } from './src/context/AuthContext';
        window.history.replaceState(null, '', '/shipment-drafts/${DRAFT}/waybill-link');
        createRoot(document.getElementById('root')).render(
          <AuthProvider><WaybillLinkPage id="${DRAFT}" /></AuthProvider>);`,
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

/** Each list answers its calls in order; the last answer repeats. */
const next = (list: Answer[]) => (list.length > 1 ? list.shift()! : list[0]);

export async function openPage(page: Page, script: string, h: Harness) {
  page.on('pageerror', (e) => h.problems.push(`pageerror: ${e.message}`));
  await page.route(
    (url) => url.origin === ORIGIN && !url.pathname.startsWith('/api/'),
    (route) => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const base = `/api/v1/shipment-drafts/${DRAFT}`;
    let answer: Answer | undefined;
    if (path === base && request.method() === 'GET') answer = next(h.draft);
    if (path === `${base}/recovery`) answer = next(h.plan);
    if (path === `${base}/waybill-link` && request.method() === 'POST') {
      h.posts.push(request.postDataJSON());
      answer = next(h.link);
    }
    if (!answer) {
      h.problems.push(`no fixture: ${request.method()} ${path}`);
      return route.fulfill({ status: 404, body: '{}' });
    }
    if (answer === 'drop') return route.abort('connectionreset');
    if (typeof answer === 'function') return answer(route);
    return route.fulfill({
      status: answer.status,
      contentType: 'application/json',
      body: JSON.stringify(answer.json),
    });
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.x`);
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u', role: 'OWNER', full_name: 'A' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
  });
  await page.addScriptTag({ content: script });
}
