import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-TRK-04 Slice B: the real SCR-TRACK-01 screen, AuthProvider and fetch decoding run in
// Chromium; only getTracking answers are stubbed through page.route (no app server, no database).
// The screen sits in a shell that swaps wrapped and bare children on the token, as AppShell does.
export const ORIGIN = 'http://tracking.test';
export const SHIPMENT = '00000000-0000-4000-8000-000000000001';
export const PATH = `/api/v1/shipments/${SHIPMENT}/tracking`;
export const SECRET = 'internal detail: relation shipment_events on db-host-7';

export const event = (n: number, extra: object = {}) => ({
  id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`,
  raw_status: 'delivering',
  normalized_status: 'OUT_FOR_DELIVERY',
  occurred_at: '2026-12-03T01:00:00Z',
  received_at: '2026-12-03T01:05:00Z',
  source: 'WEBHOOK',
  ...extra,
});

export const tracking = (extra: object = {}) => ({
  shipment_id: SHIPMENT,
  order_id: '00000000-0000-4000-8000-000000000002',
  carrier_code: 'GHN',
  tracking_code: 'GHNLM8X2K9',
  current_status: 'OUT_FOR_DELIVERY',
  current_status_source: 'EVENT',
  current_status_at: '2026-12-03T01:00:00Z',
  recorded_status: 'OUT_FOR_DELIVERY',
  freshness: { state: 'FRESH', last_received_at: '2026-12-03T01:05:00Z', stale_after_hours: 24 },
  events: [event(1)],
  events_total: 1,
  events_truncated: false,
  ...extra,
});

export const ok = (data: object = tracking(), correlation = 'corr-200') => ({
  status: 200,
  headers: { 'Cache-Control': 'private, no-store', 'x-correlation-id': correlation },
  json: { data, meta: { correlation_id: correlation, evaluated_at: '2026-12-03T03:00:00Z' } },
});

/** A failure whose body never parses: the screen must decide on the status line alone. */
export const failure = (status: number) => ({
  status,
  headers: { 'x-correlation-id': `corr-${status}` },
  contentType: 'application/json',
  body: `{"error":{"code":"X","message":"${SECRET}"`,
});

let script: string;

// Fails a test on a page error, console error, foreign request, undeclared 4xx/5xx or a failed
// request other than an abort the test expects.
export const problems = new WeakMap<Page, { list: string[]; allowed: number[]; aborts: boolean }>();
export function allow(page: Page, ...statuses: number[]) {
  problems.get(page)!.allowed.push(...statuses);
}
/** The test expects an abort (the screen unmounts on sign-out and drops the unread body). */
export function allowAbort(page: Page) {
  problems.get(page)!.aborts = true;
}

export function registerTrackingHarness() {
  test.beforeAll(async () => {
    const require = createRequire(resolve('package.json'));
    const { build } = require('esbuild');
    const bundle = await build({
      stdin: {
        contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ShipmentTrackingScreen } from './src/features/tracking/ShipmentTrackingScreen';
        import { AuthProvider, useAuth } from './src/context/AuthContext';
        import { ShellPermissions } from './src/components/shell/AppShell';
        import { ShopEntitlementsContext } from './src/features/shop-entitlements/shop-entitlements';
        // As AppShell: a session wraps the page, none leaves it bare, so logout remounts it.
        function Shell({ children }) {
          const { token } = useAuth();
          return token ? <div data-testid="shell-wrapped">{children}</div> : <>{children}</>;
        }
        window.mountTracking = ({ permissions = null, capability = null } = {}) => createRoot(document.getElementById('root')).render(
          <AuthProvider><Shell><ShellPermissions.Provider value={permissions}>
            <ShopEntitlementsContext.Provider value={{ capabilities: capability === null ? null : { CLAIMS: capability }, limits: null }}>
              <ShipmentTrackingScreen shipmentId="${SHIPMENT}" />
            </ShopEntitlementsContext.Provider>
          </ShellPermissions.Provider></Shell></AuthProvider>);`,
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
        body: '<!doctype html><html lang="vi"><head><title>Hành trình vận đơn</title></head><body><div id="root"></div></body></html>',
      })
    );
    await page.goto(`${ORIGIN}/`);
    await page.evaluate(() => {
      localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Vận hành' }));
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
      localStorage.setItem('shipde_token', 'session-token');
    });
  });

  test.afterEach(async ({ page }) => {
    expect(problems.get(page)!.list).toEqual([]);
  });
}

/**
 * Routes getTracking, mounts the screen and counts requests. `answer` gets the request number
 * (from 1) and may hold the route (return a promise) to keep a request pending.
 */
export async function serve(
  page: Page,
  answer: (n: number, route: Route) => unknown,
  options: { permissions?: string[]; capability?: boolean | null } = {}
) {
  const seen = { count: 0 };
  await page.route(`${ORIGIN}${PATH}`, async (route) => {
    seen.count += 1;
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    const reply = await answer(seen.count, route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(
    (settings) =>
      (window as unknown as { mountTracking: (value: typeof options) => void }).mountTracking(
        settings
      ),
    options
  );
  return seen;
}
