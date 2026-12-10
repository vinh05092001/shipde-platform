import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Locator, type Page, type Route } from '@playwright/test';
import type { SettlementPolicy } from '@shipde/contracts';

// FEAT-SET-01 Slice B1: the real page, AuthProvider and fetch decoding run in Chromium; only the
// HTTP answers are stubbed through page.route, so no app server or database is needed. Specs act
// again only after the previous answer has rendered (D17).
export const ORIGIN = 'http://settlement.test';
export const LIST = '/api/v1/policies/settlement';
export const SECRET = 'internal detail: relation settlement_policy_versions on db-host-7';
export const ACCOUNT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const ACCOUNT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const AUTHOR_ID = '11111111-1111-4111-8111-111111111111';
export const SUBMITTER_ID = '22222222-2222-4222-8222-222222222222';
/** The signed-in user; neither author nor submitter of the fixtures unless a spec says so. */
export const ME = '44444444-4444-4444-8444-444444444444';

export function policy(n: number, over: Partial<SettlementPolicy> = {}): SettlementPolicy {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    carrier_account_id: ACCOUNT_A,
    version: n,
    status: 'DRAFT',
    eligibility_days_after_delivery: 2,
    batch_weekdays: [1, 3, 5],
    batch_cutoff_time: '17:00',
    transfer_lag_business_days: 1,
    holidays: ['2026-12-25'],
    source_reference: 'Hợp đồng GHN 2026, Phụ lục 4, điều 2.1',
    effective_from: '2026-12-01',
    effective_to: null,
    created_by: AUTHOR_ID,
    created_at: '2026-12-02T03:00:00.000Z',
    submitted_by: null,
    submitted_at: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    ...over,
  };
}

export const list = (data: SettlementPolicy[], page = 1, correlation = 'corr-list') => ({
  json: { data, meta: { correlation_id: correlation, page, page_size: 50 } },
});
export const one = (data: SettlementPolicy) => ({
  json: { data, meta: { correlation_id: 'corr-review' } },
});
export const failure = (status: number, code: string) => ({
  status,
  json: {
    error: { code, message: SECRET, retryable: status >= 500, next_action: 'LOGIN' },
    meta: { correlation_id: `corr-${status}` },
  },
});

/** The /roles answer with the ACCOUNTANT system role holding the view grant and `codes`. */
export const roles = (...codes: string[]) => ({
  json: {
    data: {
      roles: [
        {
          id: 'role-accountant',
          code: 'ACCOUNTANT',
          is_system: true,
          permissions: ['reconciliation:view_contract_rates', ...codes].map((code) => ({ code })),
        },
      ],
    },
  },
});

/** A lookup code is reachable through its disclosure, never visible by default. */
export async function openTechnicalReference(panel: Locator, value: string) {
  const ref = panel.getByText(value, { exact: true });
  await expect(ref).toBeHidden();
  await panel.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(ref).toBeVisible();
}

let script: string;

export const problems = new WeakMap<Page, { list: string[]; allowed: number[]; aborts: boolean }>();
export function allow(page: Page, ...statuses: number[]) {
  problems.get(page)!.allowed.push(...statuses);
}

/** Registers the bundle, runtime guard and session for the calling spec file. */
export function registerSettlementHarness() {
  test.beforeAll(async () => {
    const require = createRequire(resolve('package.json'));
    const { build } = require('esbuild');
    const bundle = await build({
      stdin: {
        contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import Page from './src/app/reconciliation/rates/settlement/page';
        import { AuthProvider } from './src/context/AuthContext';
        window.mountSettlement = () => createRoot(document.getElementById('root')).render(
          <AuthProvider><Page /></AuthProvider>);`,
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
    script = bundle.outputFiles[0].text;
  });

  test.beforeEach(async ({ page }) => {
    const state = { list: [] as string[], allowed: [] as number[], aborts: false };
    problems.set(page, state);
    page.on('pageerror', (e) => state.list.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
        state.list.push(`console: ${m.text()}`);
    });
    page.on('request', (r) => {
      if (new URL(r.url()).origin !== ORIGIN) state.list.push(`foreign: ${r.url()}`);
    });
    page.on('requestfailed', (r) => {
      if (!(state.aborts && r.failure()?.errorText === 'net::ERR_ABORTED'))
        state.list.push(`failed: ${r.url()}`);
    });
    page.on('response', (r) => {
      if (r.status() >= 400 && !state.allowed.includes(r.status()))
        state.list.push(`HTTP ${r.status()}: ${r.url()}`);
    });
    await page.route(`${ORIGIN}/`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="vi"><head><title>Chính sách đối soát</title></head><body><div id="root"></div></body></html>',
      })
    );
    await page.route(`${ORIGIN}/api/v1/me`, (route) =>
      route.fulfill({ json: { data: { role: 'ACCOUNTANT', custom_role_id: null } } })
    );
    await page.route(`${ORIGIN}/api/v1/roles`, (route) => route.fulfill(roles()));
    // B2 (D18): no account names unless a spec serves them, so groups show ids as in B1.
    await serveNames(page, []);
    await page.goto(`${ORIGIN}/`);
    await page.evaluate((me) => {
      localStorage.setItem('shipde_user', JSON.stringify({ id: me, full_name: 'Kế toán' }));
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
      localStorage.setItem('shipde_token', 'session-token');
    }, ME);
  });

  test.afterEach(async ({ page }) => {
    expect(problems.get(page)!.list).toEqual([]);
  });
}

const isNames = (url: URL) =>
  url.origin === ORIGIN &&
  url.pathname === '/api/v1/carrier-accounts/options' &&
  url.search === '?page=1&page_size=200';

/** GET /carrier-accounts/options (B2 names) answers these rows, or `reply` when given. */
export async function serveNames(
  page: Page,
  rows: { id: string; carrier_code: string; alias: string }[],
  reply?: Parameters<Route['fulfill']>[0]
) {
  await page.unroute(isNames);
  await page.route(isNames, (route) =>
    route.fulfill(
      reply ?? {
        json: {
          data: rows.map((row) => ({
            ...row,
            environment: 'production',
            permission_profile: 'OBSERVE',
            status: 'ACTIVE',
            warehouse_id: null,
          })),
          meta: { correlation_id: 'corr-names', page: 1, page_size: 200 },
        },
      }
    )
  );
}

/** The role holds these permission codes besides the view grant (call before `serve`). */
export async function grant(page: Page, ...codes: string[]) {
  await page.route(`${ORIGIN}/api/v1/roles`, (route) => route.fulfill(roles(...codes)));
}

/** The list endpoint only, whatever its query; review routes have their own path. */
export const isList = (url: URL) => url.origin === ORIGIN && url.pathname === LIST;

/** Routes the list endpoint, mounts the page and records every list URL it receives. */
export async function serve(page: Page, answer: (url: URL, route: Route) => unknown) {
  const seen: URL[] = [];
  await page.route(isList, async (route) => {
    const url = new URL(route.request().url());
    seen.push(url);
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    const reply = await answer(url, route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() =>
    (window as unknown as { mountSettlement: () => void }).mountSettlement()
  );
  return seen;
}

/** Routes POST /policies/settlement/{id}/{action} and records each call with its JSON body. */
export async function serveReview(
  page: Page,
  answer: (action: string, body: unknown, route: Route) => unknown
) {
  const calls: { id: string; action: string; body: unknown }[] = [];
  await page.route(new RegExp(`${LIST}/[^/?]+/(submit|approve|reject)$`), async (route) => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    const [, id, action] = /settlement\/([^/]+)\/(\w+)$/.exec(request.url())!;
    const body = request.postDataJSON() as unknown;
    calls.push({ id, action, body });
    const reply = await answer(action, body, route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  return calls;
}
