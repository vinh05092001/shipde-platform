import { test, expect, type Page, type Route } from '@playwright/test';
import {
  LIST,
  ORIGIN,
  SERVER_TEXT,
  buildPageScript,
  pageFor,
  reply,
  type Query,
} from './warehouse-list-fixtures';

// FEAT-COM-02 B1 shared harness for the warehouse-list interaction suites: it serves the bundled
// real page, records every list request and write, and fails a test on console or page errors,
// foreign requests and HTTP errors the test did not declare.
export const SCREEN = '/settings/warehouses';

const LAUNCHER_READS: Record<string, unknown> = {
  '/api/v1/me': { id: 'u', role: 'WAREHOUSE' },
  '/api/v1/roles': {
    roles: [
      { id: 'r-w', code: 'WAREHOUSE', is_system: true, permissions: [{ code: 'iam:shop_view' }] },
    ],
  },
};

export interface WarehouseListHarness {
  lists: Query[];
  writes: string[];
  listHandler: (route: Route, q: Query) => Promise<void>;
  writeHandler: ((route: Route) => Promise<void>) | null;
  open: (page: Page) => Promise<unknown>;
  status: (page: Page) => ReturnType<Page['getByTestId']>;
  allow: (page: Page, ...codes: number[]) => void;
}

export function warehouseListHarness(): WarehouseListHarness {
  let script = '';
  const problems = new WeakMap<Page, string[]>();
  const allowed = new WeakMap<Page, number[]>();
  const h: WarehouseListHarness = {
    lists: [],
    writes: [],
    listHandler: (route, q) => reply(route, 200, pageFor(q, 45)),
    writeHandler: null,
    open: (page) => page.addScriptTag({ content: script }),
    status: (page) => page.getByTestId('warehouse-page-status'),
    allow: (page, ...codes) => allowed.get(page)!.push(...codes),
  };

  test.beforeAll(async () => {
    script = await buildPageScript();
  });

  test.beforeEach(async ({ page }) => {
    const seen: string[] = [];
    problems.set(page, seen);
    allowed.set(page, []);
    h.lists = [];
    h.writes = [];
    h.writeHandler = null;
    h.listHandler = (route, q) => reply(route, 200, pageFor(q, 45));
    page.on('pageerror', (error) => seen.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
        seen.push(`console.error: ${message.text()}`);
      }
    });
    page.on('request', (request) => {
      if (new URL(request.url()).origin !== ORIGIN) seen.push(`unexpected: ${request.url()}`);
    });
    page.on('response', (response) => {
      const ok = allowed.get(page)!.includes(response.status());
      if (response.status() >= 400 && !ok) {
        seen.push(`HTTP ${response.status()}: ${response.url()}`);
      }
    });
    // The screen opens at its own path, so a move to the login entry (`/`) shows in the URL.
    for (const path of ['/', SCREEN]) {
      await page.route(`${ORIGIN}${path}`, (route) =>
        route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
      );
    }
    await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname === LIST && request.method() === 'GET') {
        const q = Object.fromEntries(url.searchParams);
        h.lists.push(q);
        return h.listHandler(route, q);
      }
      // FEAT-COM-05 B1: the page's export launcher reads /me + /roles on mount; answer a role
      // without iam:shop_config so it stays hidden, and keep these reads out of `writes`.
      if (request.method() === 'GET' && url.pathname in LAUNCHER_READS) {
        return reply(route, 200, { data: LAUNCHER_READS[url.pathname] });
      }
      const body = request.postData();
      h.writes.push(`${request.method()} ${url.pathname}${body ? ` ${body}` : ''}`);
      if (h.writeHandler) return h.writeHandler(route);
      return reply(route, 200, { success: true, data: {}, meta: { correlation_id: 'w' } });
    });
    await page.goto(`${ORIGIN}${SCREEN}`);
    await page.evaluate(() => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.x`);
      localStorage.setItem(
        'shipde_user',
        JSON.stringify({ id: 'u', role: 'OWNER', permissions: ['iam:shop_config'] })
      );
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
    });
  });

  test.afterEach(async ({ page }) => {
    expect(problems.get(page)).toEqual([]);
    await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
  });

  return h;
}
