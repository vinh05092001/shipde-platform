import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Page, type Route } from '@playwright/test';
import { contractErrors } from './openapi-response';
import { type ExtraStubs, extraFor } from './role-dashboard-extras';

// FEAT-DASH-01 Slice B harness for role-dashboard.interactions.spec.ts: renders the real
// RoleDashboardPage inside AuthProvider with GET /api/v1/reports/dashboard served via page.route
// and validated against docs/product-spec/contracts/openapi.yaml.
export const ORIGIN = 'http://role-dashboard.test';
export const PATH = '/api/v1/reports/dashboard';
export const OPERATION = 'getRoleDashboard';
export const SERVER_TEXT = 'SERVER-ONLY-SECRET-MESSAGE';
export const TOKEN = `e30.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64')}.x`;
export const NEWER_TOKEN = `e30.${Buffer.from(JSON.stringify({ exp: 4102448400, tab: 2 })).toString('base64')}.y`;

export interface Stub {
  status: number;
  json: unknown;
  /** Off-contract on purpose: skips OpenAPI response validation. */
  offContract?: boolean;
}

export type Answer = Stub | 'drop' | ((route: Route) => Promise<void>);

export interface Harness {
  answers: Answer[];
  requests: number;
  problems: string[];
}

export function dashboardOk(
  opts: {
    scope?: 'SHOP' | 'GRANTED';
    orders?: { created_today: number; created_last_7_days: number; created_by_day?: number[] };
    exceptions?: { open: number; overdue: number; due_soon: number; opened_today: number } | null;
    returns?: { expected: number; received_today: number } | null;
    cid?: string;
    business_date?: string;
    evaluated_at?: string;
  } = {}
): Stub {
  return {
    status: 200,
    json: {
      data: {
        business_date: opts.business_date ?? '2026-12-05',
        time_zone: 'Asia/Ho_Chi_Minh',
        scope: opts.scope ?? 'SHOP',
        orders: withDays(opts.orders ?? { created_today: 14, created_last_7_days: 120 }),
        exceptions:
          opts.exceptions === undefined
            ? { open: 6, overdue: 2, due_soon: 1, opened_today: 3 }
            : opts.exceptions,
        returns: opts.returns === undefined ? { expected: 4, received_today: 1 } : opts.returns,
      },
      meta: {
        correlation_id: opts.cid ?? 'corr-dash-ok-1',
        evaluated_at: opts.evaluated_at ?? '2026-12-05T05:30:00.000Z',
      },
    },
  };
}

/**
 * D21: a daily series consistent with the two totals (today last, the rest spread over the six
 * earlier days) unless the stub names its own.
 */
export function withDays(orders: {
  created_today: number;
  created_last_7_days: number;
  created_by_day?: number[];
}) {
  if (orders.created_by_day) return orders;
  const rest = orders.created_last_7_days - orders.created_today;
  const base = Math.floor(rest / 6);
  const days = Array.from({ length: 6 }, (_, i) => base + (i < rest - base * 6 ? 1 : 0));
  // A gentle shape so the chart is not flat: move a little from the first day to the fourth.
  const shift = Math.min(days[0], Math.floor(base / 3));
  days[0] -= shift;
  days[3] += shift;
  return { ...orders, created_by_day: [...days, orders.created_today] };
}

export function dashboardFailure(
  status: number,
  code: string,
  extra: Record<string, unknown> = {}
): Stub {
  return {
    status,
    json: {
      error: {
        code,
        message: SERVER_TEXT,
        retryable: status === 503,
        ...extra,
      },
      meta: { correlation_id: `corr-${status}` },
    },
  };
}

export async function buildBundle(): Promise<string> {
  const webRoot = resolve(process.cwd());
  const cacheDir = resolve(webRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const entry = resolve(cacheDir, `role-dashboard-entry-${process.pid}-${Date.now()}.tsx`);
  writeFileSync(
    entry,
    `import React from 'react';
import { createRoot } from 'react-dom/client';
import { RoleDashboardPage } from '../../src/features/role-dashboard/RoleDashboardPage';
import { AuthProvider } from '../../src/context/AuthContext';
import { ShellPermissions } from '../../src/components/shell/AppShell';
const w = window as unknown as { __SHELL_PERMISSIONS__?: string[]; __START_URL__?: string };
window.history.replaceState(null, '', w.__START_URL__ ?? '/dashboard');
createRoot(document.getElementById('root')!).render(
  <ShellPermissions.Provider value={w.__SHELL_PERMISSIONS__ ?? null}>
    <AuthProvider><RoleDashboardPage /></AuthProvider>
  </ShellPermissions.Provider>
);
`,
    'utf8'
  );
  try {
    return execFileSync(
      'bun',
      [
        'build',
        entry,
        '--target=browser',
        '--define',
        'process.env={}',
        '--define',
        'process.env.NODE_ENV="test"',
        '--define',
        `process.env.NEXT_PUBLIC_API_URL=${JSON.stringify(ORIGIN)}`,
      ],
      { cwd: webRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
  } finally {
    rmSync(entry, { force: true });
  }
}

export async function openPage(
  page: Page,
  script: string,
  h: Harness,
  opts: {
    signedIn?: boolean;
    permissions?: string[];
    startUrl?: string;
    extras?: ExtraStubs;
    businessDate?: string;
  } = {}
) {
  const signedIn = opts.signedIn ?? true;
  page.on('pageerror', (e) => h.problems.push(`pageerror: ${e.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
      h.problems.push(`console.error: ${msg.text()}`);
    }
  });
  await page.route(
    (url) => url.origin === ORIGIN && !url.pathname.startsWith('/api/'),
    (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html lang="vi"><head><title>Tổng quan</title></head><body><div id="root"></div></body></html>',
      })
  );
  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const extra = extraFor(
      opts.extras ?? {},
      url.pathname,
      url.search,
      opts.businessDate ?? '2026-12-05'
    );
    if (extra === 'unexpected') {
      h.problems.push(`unexpected request: ${request.method()} ${url.pathname}${url.search}`);
      return route.fulfill({ status: 404, body: '{}' });
    }
    if (extra)
      return route.fulfill({
        status: extra.status,
        contentType: 'application/json',
        body: JSON.stringify(extra.json),
      });
    if (url.pathname !== PATH || request.method() !== 'GET' || url.search !== '') {
      h.problems.push(`unexpected request: ${request.method()} ${url.pathname}${url.search}`);
      return route.fulfill({ status: 404, body: '{}' });
    }
    expect(request.headers().authorization).toBe(`Bearer ${TOKEN}`);
    h.requests += 1;
    const answer = h.answers.length > 1 ? h.answers.shift()! : h.answers[0];
    if (!answer) {
      h.problems.push('unanswered request');
      return route.fulfill({ status: 500, body: '{}' });
    }
    if (answer === 'drop') return route.abort('connectionreset');
    if (typeof answer === 'function') return answer(route);
    if (!answer.offContract) {
      expect(contractErrors(OPERATION, answer.status, answer.json), OPERATION).toEqual([]);
    }
    return route.fulfill({
      status: answer.status,
      contentType: 'application/json',
      body: JSON.stringify(answer.json),
    });
  });

  await page.goto(`${ORIGIN}/dashboard`);
  if (signedIn) {
    await page.evaluate((token) => {
      localStorage.setItem('shipde_token', token);
      localStorage.setItem(
        'shipde_user',
        JSON.stringify({ id: 'u-1', role: 'OWNER', full_name: 'Chủ shop mẫu' })
      );
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm-1', name: 'Shop mẫu' }));
    }, TOKEN);
  }
  await page.evaluate(
    ({ permissions, startUrl }) => {
      const w = window as unknown as { __SHELL_PERMISSIONS__?: string[]; __START_URL__?: string };
      if (permissions) w.__SHELL_PERMISSIONS__ = permissions;
      if (startUrl) w.__START_URL__ = startUrl;
    },
    { permissions: opts.permissions, startUrl: opts.startUrl }
  );
  // A function scope keeps the bundle's top-level names off `window` (the COD reads define a
  // top-level `closed`, which as a global `var` would hit the read-only `window.closed`). It still
  // runs synchronously, as the session-race checks expect.
  await page.addScriptTag({
    content: `(() => {
${script}
})();`,
  });
}
